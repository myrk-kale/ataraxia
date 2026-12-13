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

use super::backend::{
    AgentBackend, BackendContext, BackendSession, Launch, api_env, compose_env, profile_args,
    profile_program,
};
use super::isolated_home;
use super::opencode::{Dialect, launch_acp};
use super::process::resolve_binary;
use crate::domain::{Error, ErrorCode, Result};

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

impl Default for AntigravityBackend {
    fn default() -> Self {
        Self::new()
    }
}

impl AgentBackend for AntigravityBackend {
    fn availability(&self) -> std::result::Result<(), String> {
        self.command(None).map(|_| ())
    }

    fn start(&self, ctx: BackendContext) -> Result<Arc<dyn BackendSession>> {
        let (program, mut args) = self
            .command(ctx.launch.as_ref())
            .map_err(|message| Error::new(ErrorCode::Unsupported, message))?;
        if ctx.reviewer.is_some() && !ctx.read_only && matches!(self.launcher, Launcher::Resolve) {
            if args.iter().any(|arg| {
                arg.trim_start_matches('-').split('=').next()
                    == Some("dangerously-skip-permissions")
            }) {
                return Err(Error::new(
                    ErrorCode::Unsupported,
                    "Antigravity cannot forward approvals with permission bypass enabled.",
                ));
            }
            let acp = args.len() - 1;
            args.splice(
                acp..acp,
                [
                    "--settings".to_owned(),
                    r#"{"toolPermission":"strict"}"#.to_owned(),
                ],
            );
            args.push("--sandbox".into());
        }
        let mut env = vec![(NO_UPDATE_ENV.to_string(), "true".to_string())];
        env.extend(compose_env(
            api_env(ctx.session_id, ctx.api.as_ref()),
            ctx.launch.as_ref(),
        ));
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
        launch_acp(
            Dialect::Antigravity,
            ctx,
            program,
            args,
            env,
            Vec::new(),
            None,
        )
    }
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc::{self, Receiver};
    use std::time::{Duration, Instant};

    use parking_lot::Mutex;
    use serde_json::json;

    use super::*;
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
    fn managed_agy_forwards_app_calls_and_returns_denials_without_a_modal() {
        #[derive(Default)]
        struct Reviewer(Mutex<Vec<crate::evaluator::action::Action>>);
        impl crate::ports::PermissionReviewer for Reviewer {
            fn review(&self, _: SessionId, _: &str) -> bool {
                panic!("Antigravity must use the contextual reviewer");
            }
            fn review_action(
                &self,
                _: SessionId,
                action: &crate::evaluator::action::Action,
                _: Option<&std::path::Path>,
            ) -> std::result::Result<(), String> {
                self.0.lock().push(action.clone());
                Err("Probe denied".into())
            }
        }
        let reviewer = Arc::new(Reviewer::default());
        let mut setup = Setup::new(mock(None));
        setup.reviewer = Some(reviewer.clone());
        setup.agent = Some("plan");
        let harness = setup.start().expect("start");
        assert!(harness.session.options().agents.is_empty());
        assert!(harness.say("state").contains("mode=default"));
        assert!(
            harness
                .session
                .apply_settings(None, Some("low"), Some("auto"))
        );
        assert!(harness.say("state").contains("thinking=low mode=default"));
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
        let replies: Vec<_> = events
            .iter()
            .filter_map(|event| match event {
                BackendEvent::Delta { text, .. } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(replies, ["allow\n", "deny\n"]);
        let calls = reviewer.0.lock();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].command.as_deref(), Some("printf probe"));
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
