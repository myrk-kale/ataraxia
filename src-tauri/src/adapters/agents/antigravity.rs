//! Antigravity (Google's Gemini coding agent) through the Agent Client Protocol (`agy acp`,
//! JSON-RPC over stdio).
//!
//! The protocol work is the engine's in [`super::opencode`]. `agy acp` speaks plain ACP: models
//! (one option per model, with the thinking level as a separate `thought_level` option), the
//! modes `default`, `accept-edits`, `auto` and `plan`, and sessions it can resume. This file
//! only starts the CLI.
//!
//! The sign-in is the one `agy` keeps for itself (`~/.gemini`): Ataraxia neither stores nor
//! passes along any credential, and `GEMINI_API_KEY` and the other variables of the person's
//! shell reach `agy` untouched, as they do in a terminal.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use super::backend::{
    API_SESSION_ENV, AgentBackend, BackendContext, BackendEvent, BackendSession, Launch, api_env,
    compose_env, profile_args, profile_program,
};
use super::isolated_home;
use super::opencode::{Dialect, launch_acp};
use super::process::{ManagedProcess, SpawnSpec, resolve_binary};
use crate::domain::usage::{UsageGroup, UsageWindow, UsageWindowKind};
use crate::domain::{Error, ErrorCode, Result};

const MIN_USAGE_VERSION: (u32, u32, u32) = (1, 5, 22);
const USAGE_REFRESH: Duration = Duration::from_secs(60);

fn cli_version(line: &str) -> Option<(u32, u32, u32)> {
    let version = line.split_whitespace().last()?.trim_start_matches('v');
    let mut parts = version.split(['-', '+']).next()?.split('.');
    Some((
        parts.next()?.parse().ok()?,
        parts.next()?.parse().ok()?,
        parts.next()?.parse().ok()?,
    ))
}

fn usage_groups(stdout: &str) -> Vec<UsageGroup> {
    use serde_json::Value;
    let Some(groups) = stdout
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .find_map(|frame| {
            frame
                .pointer("/command/data/groups")
                .and_then(Value::as_array)
                .cloned()
        })
    else {
        return Vec::new();
    };
    groups
        .iter()
        .filter_map(|group| {
            let name = group.get("name")?.as_str()?.to_owned();
            let mut windows: Vec<_> = group
                .get("buckets")?
                .as_array()?
                .iter()
                .filter_map(|bucket| {
                    let kind = match bucket.get("window")?.as_str()? {
                        "5h" => UsageWindowKind::FiveHour,
                        "weekly" => UsageWindowKind::Weekly,
                        _ => return None,
                    };
                    let remaining = bucket.get("remaining_fraction")?.as_f64()?;
                    if !(0.0..=1.0).contains(&remaining) {
                        return None;
                    }
                    let resets_at =
                        bucket
                            .get("reset_time")
                            .and_then(Value::as_str)
                            .and_then(|reset| {
                                time::OffsetDateTime::parse(
                                    reset,
                                    &time::format_description::well_known::Rfc3339,
                                )
                                .ok()
                                .map(time::OffsetDateTime::unix_timestamp)
                            });
                    Some(UsageWindow::new(kind, (1.0 - remaining) * 100.0, resets_at))
                })
                .collect();
            windows.sort_by_key(|window| window.kind == UsageWindowKind::Weekly);
            (!windows.is_empty()).then_some(UsageGroup { name, windows })
        })
        .collect()
}

fn quota_command(spec: &SpawnSpec) -> Option<String> {
    let (finished, result) = std::sync::mpsc::channel();
    let stdout = Arc::new(parking_lot::Mutex::new(String::new()));
    let output = Arc::clone(&stdout);
    let process = ManagedProcess::spawn(
        spec,
        move |line| {
            let mut output = output.lock();
            if output.len() + line.len() < 256 * 1024 {
                output.push_str(&line);
                output.push('\n');
            }
        },
        move |exit| {
            let _ = finished.send(exit.code == Some(0));
        },
    )
    .ok()?;
    match result.recv_timeout(Duration::from_secs(20)) {
        Ok(true) => Some(std::mem::take(&mut *stdout.lock())),
        Ok(false) => None,
        Err(_) => {
            process.kill();
            None
        }
    }
}

fn report_usage(mut spec: SpawnSpec, emit: &dyn Fn(BackendEvent)) {
    spec.args.push("--version".into());
    let version = quota_command(&spec).and_then(|output| output.lines().find_map(cli_version));
    if let Some(version) = version
        && version < MIN_USAGE_VERSION
    {
        emit(BackendEvent::GroupedUsage {
            groups: Vec::new(),
            warning: Some(format!(
                "Antigravity CLI {}.{}.{} is installed. Update to 1.5.22 or later to see usage limits.",
                version.0, version.1, version.2
            )),
        });
        return;
    }
    spec.args.pop();
    spec.args.extend(["usage".into(), "--json".into()]);
    let groups = quota_command(&spec).map_or_else(Vec::new, |output| usage_groups(&output));
    if !groups.is_empty() || version.is_some() {
        emit(BackendEvent::GroupedUsage {
            groups,
            warning: None,
        });
    }
}

const BINARY_NAME: &str = "agy";
const OVERRIDE_ENV: &str = "ATARAXIA_ANTIGRAVITY_BIN";
/// A background update would replace the binary while a chat runs on it (and steals focus on
/// Windows), so Ataraxia's own processes never update it; the terminal's `agy` still does.
const NO_UPDATE_ENV: &str = "AGY_CLI_DISABLE_AUTO_UPDATE";

enum Launcher {
    Resolve,
    Fixed { program: PathBuf, args: Vec<String> },
}

pub struct AntigravityBackend {
    launcher: Launcher,
}

impl AntigravityBackend {
    pub fn new() -> Self {
        Self {
            launcher: Launcher::Resolve,
        }
    }

    /// Runs an arbitrary ACP-speaking program instead of `agy acp` (tests).
    pub fn with_command(program: PathBuf, args: Vec<String>) -> Self {
        Self {
            launcher: Launcher::Fixed { program, args },
        }
    }

    fn command(
        &self,
        launch: Option<&Launch>,
    ) -> std::result::Result<(PathBuf, Vec<String>), String> {
        match &self.launcher {
            Launcher::Fixed { program, args } => Ok((program.clone(), args.clone())),
            Launcher::Resolve => {
                profile_program(launch, || resolve_binary(BINARY_NAME, OVERRIDE_ENV))
                    .map(|program| (program, profile_args(launch, vec!["acp".to_string()])))
                    .ok_or_else(|| {
                        format!(
                            "agy (Antigravity) CLI not found. Install the Antigravity CLI or set {OVERRIDE_ENV} to its path."
                        )
                    })
            }
        }
    }
}

/// Commands inside Antigravity's sandbox run without asking; one that asks to leave it
/// (`BypassSandbox`) is put to Ataraxia, which refuses it, so the only way out is the
/// `run_outside_sandbox` MCP tool. Antigravity's `auto` mode would judge such a request itself.
const SETTINGS: &str = r#"{"toolPermission":"proceed-in-sandbox"}"#;

/// Antigravity's own terminal sandbox and the settings above, in every chat, unless the launch
/// profile chose otherwise.
fn confine(args: &mut Vec<String>) {
    let chosen = |args: &[String], names: &[&str]| {
        args.iter().any(|arg| {
            arg.trim_start_matches('-')
                .split('=')
                .next()
                .is_some_and(|name| names.contains(&name))
        })
    };
    if !chosen(
        args,
        &["sandbox", "no-sandbox", "dangerously-skip-permissions"],
    ) {
        args.push("--sandbox".into());
    }
    if !chosen(args, &["settings", "dangerously-skip-permissions"]) {
        let at = args
            .iter()
            .position(|arg| arg == "acp")
            .unwrap_or(args.len());
        args.splice(at..at, ["--settings".to_string(), SETTINGS.to_string()]);
    }
}

impl Default for AntigravityBackend {
    fn default() -> Self {
        Self::new()
    }
}

impl AgentBackend for AntigravityBackend {
    fn availability(&self) -> std::result::Result<(), String> {
        self.command(None).map(|_| ())
    }

    fn start(&self, mut ctx: BackendContext) -> Result<Arc<dyn BackendSession>> {
        let (program, mut args) = self
            .command(ctx.launch.as_ref())
            .map_err(|message| Error::new(ErrorCode::Unsupported, message))?;
        if matches!(self.launcher, Launcher::Resolve) {
            confine(&mut args);
        }
        let mut env = vec![(NO_UPDATE_ENV.to_string(), "true".to_string())];
        let mut base_env = api_env(ctx.session_id, ctx.api.as_ref());
        base_env.extend(super::backend::worktree_tmp_env(&ctx.cwd, ctx.read_only));
        env.extend(compose_env(base_env, ctx.launch.as_ref()));
        // Its own servers and skills (~/.gemini/config/mcp_config.json, ...) stay out: the chat's
        // are Ataraxia's. The sign-in is found through the home, so it gets one that links to
        // everything else.
        let launch_env = ctx
            .launch
            .as_ref()
            .map(|launch| launch.env.as_slice())
            .unwrap_or(&[]);
        if let Some(home) = isolated_home::for_chat(&ctx.config, ctx.session_id, launch_env) {
            env.push(("HOME".into(), home.to_string_lossy().into_owned()));
        } else if ctx.config.mcp_config_path.is_some() {
            return Err(Error::new(
                ErrorCode::Unsupported,
                "could not isolate Antigravity's configuration",
            ));
        }
        let refresh = if matches!(self.launcher, Launcher::Resolve) && !ctx.read_only {
            let spec = SpawnSpec {
                program: program.clone(),
                args: profile_args(ctx.launch.as_ref(), Vec::new()),
                cwd: ctx.cwd.clone(),
                env: env
                    .iter()
                    .filter(|(key, _)| key != API_SESSION_ENV)
                    .cloned()
                    .collect(),
                env_remove: vec![API_SESSION_ENV.to_owned()],
            };
            let emit = Arc::clone(&ctx.emit);
            let last = parking_lot::Mutex::new(None::<Instant>);
            let refresh = Arc::new(move || {
                let mut last = last.lock();
                if last.is_some_and(|time| time.elapsed() < USAGE_REFRESH) {
                    return;
                }
                *last = Some(Instant::now());
                let spec = SpawnSpec {
                    program: spec.program.clone(),
                    args: spec.args.clone(),
                    cwd: spec.cwd.clone(),
                    env: spec.env.clone(),
                    env_remove: spec.env_remove.clone(),
                };
                let emit = Arc::clone(&emit);
                std::thread::spawn(move || report_usage(spec, emit.as_ref()));
            });
            let after_turn = Arc::clone(&refresh);
            let emit = Arc::clone(&ctx.emit);
            ctx.emit = Arc::new(move |event| {
                let finished = matches!(event, BackendEvent::TurnDone { .. });
                emit(event);
                if finished {
                    after_turn();
                }
            });
            Some(refresh)
        } else {
            None
        };
        let session = launch_acp(
            Dialect::Antigravity,
            ctx,
            program,
            args,
            env,
            Vec::new(),
            None,
        )?;
        if let Some(refresh) = refresh {
            refresh();
        }
        Ok(session)
    }
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc::{self, Receiver};
    use std::time::{Duration, Instant};

    use parking_lot::Mutex;
    use serde_json::json;

    use super::*;

    #[test]
    fn reports_rolling_quotas_separately_for_each_model_group() {
        let output = json!({"command":{"data":{"groups":[
            {"name":"Gemini Models","buckets":[
                {"window":"weekly","remaining_fraction":0.98},
                {"window":"5h","remaining_fraction":0.94,"reset_time":"2026-12-13T20:10:53Z"}
            ]},
            {"name":"Claude and GPT models","buckets":[{"window":"5h","remaining_fraction":1.0}]}
        ]}}});
        let groups = usage_groups(&output.to_string());
        assert_eq!(groups.len(), 2);
        assert_eq!(groups[0].windows[0].kind, UsageWindowKind::FiveHour);
        assert_eq!(groups[0].windows[0].used_percent, 6);
        assert!(groups[0].windows[0].resets_at.is_some());
        assert_eq!(groups[0].windows[1].used_percent, 2);
        assert_eq!(groups[1].windows[0].used_percent, 0);
        assert!(cli_version("agy v1.5.21") < Some(MIN_USAGE_VERSION));
        assert_eq!(cli_version("1.5.22"), Some(MIN_USAGE_VERSION));
    }
    use crate::adapters::agents::backend::BackendEvent;
    use crate::domain::ids::{SessionId, TurnId};

    fn mock(flag: Option<&str>) -> AntigravityBackend {
        let mut args =
            vec![concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/mock_agy.py").to_string()];
        args.extend(flag.map(str::to_string));
        AntigravityBackend::with_command(PathBuf::from("python3"), args)
    }

    struct Harness {
        session: Arc<dyn BackendSession>,
        events: Receiver<BackendEvent>,
    }

    impl Harness {
        fn until_done(&self, within: Duration) -> Vec<BackendEvent> {
            let deadline = Instant::now() + within;
            let mut seen = Vec::new();
            while Instant::now() < deadline {
                if let Ok(event) = self.events.recv_timeout(Duration::from_millis(50)) {
                    let stop = matches!(
                        event,
                        BackendEvent::TurnDone { .. } | BackendEvent::Error { .. }
                    );
                    seen.push(event);
                    if stop {
                        return seen;
                    }
                }
            }
            panic!("timed out waiting for the turn to end; saw {seen:?}");
        }

        fn say(&self, text: &str) -> String {
            self.say_within(text, Duration::from_secs(10))
        }

        fn say_within(&self, text: &str, within: Duration) -> String {
            self.session.prompt(TurnId::new(), text).expect("prompt");
            self.until_done(within)
                .iter()
                .filter_map(|event| match event {
                    BackendEvent::Delta { text, .. } => Some(text.as_str()),
                    _ => None,
                })
                .collect()
        }
    }

    struct Setup<'a> {
        backend: AntigravityBackend,
        read_only: bool,
        model: Option<&'a str>,
        effort: Option<&'a str>,
        agent: Option<&'a str>,
        resume: Option<&'a str>,
        servers: Option<serde_json::Value>,
        reviewer: Option<Arc<dyn crate::ports::PermissionReviewer>>,
    }

    impl<'a> Setup<'a> {
        fn new(backend: AntigravityBackend) -> Self {
            Self {
                backend,
                read_only: false,
                model: None,
                effort: None,
                agent: None,
                resume: None,
                servers: None,
                reviewer: None,
            }
        }

        fn start(self) -> Result<Harness> {
            let (sender, events) = mpsc::channel();
            let sender = Mutex::new(sender);
            let api = self.reviewer.as_ref().map(|_| crate::ports::ApiAccess {
                url: "http://127.0.0.1:1".into(),
                token: "mock".into(),
            });
            let session = self.backend.start(BackendContext {
                launch: None,
                reviewer: self.reviewer,
                read_only: self.read_only,
                session_id: SessionId::new(),
                cwd: std::env::temp_dir(),
                extra_dirs: Vec::new(),
                model: self.model.map(str::to_string),
                effort: self.effort.map(str::to_string),
                agent: self.agent.map(str::to_string),
                resume: self.resume.map(str::to_string),
                api,
                config: super::super::config::AgentConfiguration {
                    mcp_servers: self
                        .servers
                        .and_then(|servers| serde_json::from_value(servers).ok())
                        .unwrap_or_default(),
                    ..super::super::config::AgentConfiguration::default()
                },
                emit: Arc::new(move |event| {
                    let _ = sender.lock().send(event);
                }),
            })?;
            Ok(Harness { session, events })
        }
    }

    #[test]
    fn managed_agy_allows_app_mcp_and_rejects_unapproved_native_commands() {
        struct Reviewer;
        impl crate::ports::PermissionReviewer for Reviewer {
            fn review_action(
                &self,
                _: SessionId,
                _: &crate::evaluator::action::Action,
                _: Option<&std::path::Path>,
            ) -> crate::ports::ReviewOutcome {
                panic!("ACP layer must not run Ataraxia's evaluator on native commands");
            }
        }
        let reviewer = Arc::new(Reviewer);
        let mut setup = Setup::new(mock(None));
        setup.reviewer = Some(reviewer);
        setup.servers = Some(json!({"ataraxia":{"url":"http://127.0.0.1:1/mcp"}}));
        setup.agent = Some("plan");
        let harness = setup.start().expect("start");
        assert!(harness.session.options().agents.is_empty());
        assert!(harness.say("state").contains("mode=accept-edits"));
        assert!(
            harness
                .session
                .apply_settings(None, Some("low"), Some("default"))
        );
        assert!(
            harness
                .say("state")
                .contains("thinking=low mode=accept-edits")
        );
        harness
            .session
            .prompt(TurnId::new(), "permission-probe")
            .unwrap();
        let events = harness.until_done(Duration::from_secs(10));
        assert!(
            !events
                .iter()
                .any(|event| matches!(event, BackendEvent::Permission { .. }))
        );
        // ACP's rejection carries no reason: Ataraxia says why, once per refused command.
        let refused: Vec<&String> = events
            .iter()
            .filter_map(|event| match event {
                BackendEvent::Refused { reason, .. } => Some(reason),
                _ => None,
            })
            .collect();
        assert_eq!(refused.len(), 1, "{refused:?}");
        assert!(refused[0].starts_with("Refused: `gh pr create` asked to run outside the sandbox"));
        let replies: Vec<_> = events
            .into_iter()
            .filter_map(|event| match event {
                BackendEvent::Delta { text, .. } => Some(text),
                _ => None,
            })
            .collect();
        assert_eq!(
            replies,
            [
                "allow\n", "allow\n", "allow\n", "allow\n", "allow\n", "allow\n", "deny\n"
            ]
        );
    }

    #[test]
    fn managed_agy_falls_back_to_default_mode_without_accept_edits() {
        struct Reviewer;
        impl crate::ports::PermissionReviewer for Reviewer {
            fn review_action(
                &self,
                _: SessionId,
                _: &crate::evaluator::action::Action,
                _: Option<&std::path::Path>,
            ) -> crate::ports::ReviewOutcome {
                crate::ports::ReviewOutcome::Ask("no verdict".into())
            }
        }
        let mut setup = Setup::new(mock(Some("--no-accept-edits")));
        setup.reviewer = Some(Arc::new(Reviewer));
        setup.agent = Some("plan");
        let harness = setup.start().expect("start");
        assert!(harness.say("state").contains("mode=default"));
        harness.session.shutdown();
    }

    #[test]
    fn agy_runs_in_its_sandbox_and_asks_before_leaving_it_unless_the_profile_chose() {
        let mut args = vec!["acp".to_string()];
        confine(&mut args);
        assert_eq!(args, ["--settings", SETTINGS, "acp", "--sandbox"]);
        assert!(SETTINGS.contains("proceed-in-sandbox"));

        let mut own = vec!["--settings={}".to_string(), "acp".to_string()];
        confine(&mut own);
        assert_eq!(own, ["--settings={}", "acp", "--sandbox"]);

        let mut skip = vec![
            "--dangerously-skip-permissions".to_string(),
            "acp".to_string(),
        ];
        confine(&mut skip);
        assert_eq!(skip, ["--dangerously-skip-permissions", "acp"]);
    }

    #[test]
    fn a_fixed_command_is_used_as_given() {
        let backend = AntigravityBackend::with_command(PathBuf::from("/bin/sh"), vec!["-c".into()]);
        let (program, args) = backend.command(None).expect("command");
        assert_eq!(program, PathBuf::from("/bin/sh"));
        assert_eq!(args, vec!["-c".to_string()]);
        assert!(backend.availability().is_ok());
    }

    #[test]
    fn a_profile_program_and_arguments_come_before_acp() {
        let launch = Launch {
            program: Some(PathBuf::from("/usr/bin/env")),
            args: vec!["--example".into()],
            env: Vec::new(),
        };
        let (program, args) = AntigravityBackend::new()
            .command(Some(&launch))
            .expect("command");
        assert_eq!(program, PathBuf::from("/usr/bin/env"));
        assert_eq!(args, vec!["--example", "acp"]);
    }

    #[test]
    fn the_session_lists_the_models_thinking_levels_and_modes_agy_offers() {
        let h = Setup::new(mock(None)).start().expect("start");
        let options = h.session.options();
        h.session.shutdown();
        assert_eq!(options.models.len(), 1);
        assert_eq!(options.models[0].id, "gemini-4-hydrogen");
        assert_eq!(options.models[0].label, "Gemini 4 Hydrogen");
        assert_eq!(options.default_model.as_deref(), Some("gemini-4-hydrogen"));
        assert_eq!(options.efforts, vec!["low", "medium", "high", "xhigh"]);
        let agents: Vec<_> = options
            .agents
            .iter()
            .map(|agent| agent.id.as_str())
            .collect();
        assert_eq!(agents, vec!["default", "accept-edits", "auto", "plan"]);
    }

    #[test]
    fn a_prompt_streams_the_answer_and_ends_the_turn() {
        let h = Setup::new(mock(None)).start().expect("start");
        assert_eq!(h.say("hello"), "pong");
        h.session.shutdown();
    }

    #[test]
    fn the_saved_thinking_level_and_mode_are_applied_when_the_session_opens() {
        let mut setup = Setup::new(mock(None));
        setup.effort = Some("low");
        setup.agent = Some("accept-edits");
        let h = setup.start().expect("start");
        assert_eq!(
            h.say("state"),
            "model=gemini-4-hydrogen thinking=low mode=accept-edits"
        );
        h.session.shutdown();
    }

    #[test]
    fn a_read_only_session_runs_in_plan_mode() {
        let mut setup = Setup::new(mock(None));
        setup.read_only = true;
        let h = setup.start().expect("start");
        assert_eq!(
            h.say("state"),
            "model=gemini-4-hydrogen thinking=high mode=plan"
        );
        h.session.shutdown();
    }

    #[test]
    fn a_read_only_session_refuses_to_start_when_agy_offers_no_plan_mode() {
        let mut setup = Setup::new(mock(Some("--no-plan")));
        setup.read_only = true;
        let error = setup.start().err().expect("refused");
        assert_eq!(error.code, ErrorCode::Unsupported);
        assert!(error.message.contains("agy offers no read-only mode"));
    }

    #[test]
    fn a_session_agy_still_has_is_picked_up_again_and_a_lost_one_begins_anew() {
        let mut setup = Setup::new(mock(None));
        setup.resume = Some("agy-mock-session");
        let h = setup.start().expect("start");
        assert!(h.session.resumed());
        h.session.shutdown();

        let mut setup = Setup::new(mock(None));
        setup.resume = Some("lost");
        let h = setup.start().expect("start");
        assert!(!h.session.resumed());
        assert_eq!(
            h.session.conversation().as_deref(),
            Some("agy-mock-session")
        );
        h.session.shutdown();
    }

    #[test]
    fn agy_is_started_with_its_own_updater_off() {
        let h = Setup::new(mock(None)).start().expect("start");
        assert_eq!(h.say("env"), "updater_off=true");
        h.session.shutdown();
    }

    #[test]
    fn http_mcp_servers_reach_agy_although_it_does_not_announce_them() {
        // Every chat has the app's own `ataraxia` server, which is an HTTP one; agy's `initialize`
        // has no `mcpCapabilities`, and it takes such a server anyway.
        let mut setup = Setup::new(mock(None));
        setup.servers = Some(json!({
            "ataraxia": { "url": "http://127.0.0.1:9/mcp", "headers": { "Authorization": "Bearer x" } }
        }));
        let h = setup
            .start()
            .expect("an Antigravity chat starts with an HTTP MCP server");
        assert_eq!(h.say("mcp"), "mcp=ataraxia:http");
        h.session.shutdown();
    }

    #[test]
    fn a_signed_out_agy_says_how_to_sign_in() {
        let error = Setup::new(mock(Some("--signed-out")))
            .start()
            .err()
            .expect("refused");
        assert_eq!(error.code, ErrorCode::Agent);
        assert!(error.message.contains("Authentication required"));
        assert!(error.message.contains("agy acp --login"));
    }

    /// Only a prompt that costs a few tokens: the shapes were checked against agy 1.5.20.
    #[test]
    #[ignore = "needs the agy CLI and a login"]
    fn the_real_agy_lists_models_and_modes_and_answers_a_prompt() {
        let dir = tempfile::tempdir().unwrap();
        let (sender, events) = mpsc::channel();
        let sender = Mutex::new(sender);
        let session = AntigravityBackend::new()
            .start(BackendContext {
                launch: None,
                reviewer: None,
                read_only: true,
                session_id: SessionId::new(),
                cwd: dir.path().canonicalize().unwrap(),
                extra_dirs: Vec::new(),
                model: None,
                effort: Some("low".into()),
                agent: None,
                resume: None,
                api: None,
                config: super::super::config::AgentConfiguration::default(),
                emit: Arc::new(move |event| {
                    let _ = sender.lock().send(event);
                }),
            })
            .expect("start the real agy");
        let h = Harness { session, events };
        let options = h.session.options();
        eprintln!(
            "models: {:?}, default: {:?}, efforts: {:?}, agents: {:?}",
            options.models.iter().map(|m| &m.id).collect::<Vec<_>>(),
            options.default_model,
            options.efforts,
            options.agents.iter().map(|a| &a.id).collect::<Vec<_>>()
        );
        assert!(
            !options.models.is_empty(),
            "no models once the session opened"
        );
        assert!(options.agents.iter().any(|agent| agent.id == "plan"));
        let answer = h.say_within(
            "Reply with exactly the word: pong",
            Duration::from_secs(120),
        );
        h.session.shutdown();
        eprintln!("answer: {answer:?}");
        assert!(answer.to_lowercase().contains("pong"));
    }
}
