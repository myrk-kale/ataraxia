//! Runs one command or script inside Ataraxia's OS sandbox (network open, workspace-write, live
//! CLI whitelist, and credentials restricted to allowed CLIs).

use super::sandbox::{Confinement, filtered_path, policy, real};
use crate::domain::ids::SessionId;
use crate::domain::{Error, ErrorCode, Result};
use crate::evaluator::action::Action;
use crate::ports::{PermissionReviewer, ReviewOutcome};
use command_group::CommandGroup;
use serde_json::{Value, json};
use std::ffi::OsString;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const TIMEOUT_SECS: u64 = 120;
/// How long the host waits for a CLI to hand over its keychain token.
const TOKEN_TIMEOUT: Duration = Duration::from_secs(5);

const BASE_ENV_KEYS: &[&str] = &[
    "HOME",
    "USERPROFILE",
    "SystemRoot",
    "APPDATA",
    "LOCALAPPDATA",
    "TEMP",
    "TMP",
    "TMPDIR",
    "LANG",
    "LC_ALL",
    "USER",
    "SHELL",
    "TERM",
];

const BENIGN_ENV_KEYS: &[&str] = &[
    "CARGO_HOME",
    "RUSTUP_HOME",
    "GOPATH",
    "GOMODCACHE",
    "NVM_DIR",
    "PNPM_HOME",
    "BUN_INSTALL",
    "DENO_DIR",
    "VOLTA_HOME",
    "XDG_CACHE_HOME",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_STATE_HOME",
    "NO_COLOR",
    "CI",
];

fn failure(message: impl std::fmt::Display) -> Error {
    Error::new(ErrorCode::Agent, format!("Sandbox command: {message}"))
}

#[cfg(unix)]
pub(crate) fn shell_program(command: &str) -> Result<(PathBuf, Vec<String>)> {
    Ok((
        PathBuf::from("/bin/sh"),
        vec!["-c".to_string(), command.to_string()],
    ))
}

#[cfg(windows)]
pub(crate) fn shell_program(command: &str) -> Result<(PathBuf, Vec<String>)> {
    let root = std::env::var_os("SystemRoot").ok_or_else(|| failure("missing SystemRoot"))?;
    Ok((
        PathBuf::from(root).join("System32/cmd.exe"),
        vec!["/d".into(), "/s".into(), "/c".into(), command.to_string()],
    ))
}

/// Builds the sanitized environment map for Ataraxia's sandboxed shell (`run_outside_sandbox` and
/// `monitor_add`): base OS vars, benign runtime vars, and vars belonging to approved CLIs.
pub(crate) fn sanitized_env(
    clean_path: &str,
    allowed_clis: &[String],
) -> Vec<(OsString, OsString)> {
    let mut vars = vec![(OsString::from("PATH"), OsString::from(clean_path))];
    for key in BASE_ENV_KEYS {
        if let Some(value) = std::env::var_os(key) {
            vars.push((OsString::from(key), value));
        }
    }
    for (key, value) in std::env::vars_os() {
        let Some(name) = key.to_str() else {
            continue;
        };
        if name == "PATH"
            || BASE_ENV_KEYS.contains(&name)
            || name.starts_with("ATARAXIA_")
            || policy::env_var_blocked(name, allowed_clis)
        {
            continue;
        }
        if BENIGN_ENV_KEYS.contains(&name) || policy::env_var_for_allowed_cli(name, allowed_clis) {
            vars.push((key, value));
        }
    }
    let tokens = keychain_tokens(allowed_clis, &vars, host_token);
    vars.extend(tokens);
    vars
}

/// The keychain tokens of allowed CLIs (`policy::KEYCHAIN_TOKENS`) that the environment does not
/// carry already, each fetched with `fetch(cli, args)`.
fn keychain_tokens(
    allowed_clis: &[String],
    vars: &[(OsString, OsString)],
    fetch: impl Fn(&str, &[&str]) -> Option<String>,
) -> Vec<(OsString, OsString)> {
    policy::KEYCHAIN_TOKENS
        .iter()
        .filter(|rule| policy::is_allowed(allowed_clis, rule.cli))
        .filter(|rule| {
            !vars
                .iter()
                .any(|(key, _)| key.to_str().is_some_and(|key| rule.set_by.contains(&key)))
        })
        .filter_map(|rule| {
            fetch(rule.cli, rule.args)
                .map(|token| (OsString::from(rule.env), OsString::from(token)))
        })
        .collect()
}

/// Asks the CLI on the host, outside any sandbox, for its token. Nothing when it fails, says
/// nothing usable, or takes longer than `TOKEN_TIMEOUT`.
fn host_token(cli: &str, args: &[&str]) -> Option<String> {
    let program = super::process::resolve_program(cli)?;
    let mut child = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let deadline = Instant::now() + TOKEN_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => {
                let mut out = String::new();
                child.stdout.take()?.read_to_string(&mut out).ok()?;
                let token = out.trim();
                return (!token.is_empty() && !token.contains(char::is_whitespace))
                    .then(|| token.to_string());
            }
            Ok(Some(_)) => return None,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

/// Returns the Ataraxia internal paths that must stay unreadable from sandboxed shell commands
/// without ever accidentally hiding one of the chat's own workspace folders.
pub(crate) fn protected_config_paths(
    config_dir: Option<&Path>,
    folders: &[PathBuf],
) -> Vec<PathBuf> {
    let Some(root) = config_dir else {
        return Vec::new();
    };
    let root = real(root);
    let mut denied = vec![root.join("agent-config"), root.join("mcp-oauth")];
    if !folders.iter().any(|folder| real(folder).starts_with(&root)) {
        denied.push(root);
    }
    denied
}

fn directory_allowed(cwd: &Path, folders: &[PathBuf]) -> bool {
    let tmp = real(&std::env::temp_dir());
    cwd.starts_with(&tmp) || folders.iter().any(|folder| cwd.starts_with(real(folder)))
}

#[allow(clippy::too_many_arguments)]
pub(super) fn run(
    session: SessionId,
    folders: &[PathBuf],
    home: &Path,
    allowed_clis: &[String],
    denied_read_paths: &[PathBuf],
    reviewer: Option<&dyn PermissionReviewer>,
    command: &str,
    directory: &Path,
    current: impl Fn() -> bool,
) -> Result<Value> {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return Err(failure("command must not be empty"));
    }
    if let Some(cli) = policy::first_disallowed_cli(trimmed, allowed_clis, folders) {
        return Err(failure(format!(
            "CLI `{cli}` is not in the allowed list for this chat. Call `request_cli_access` with cli=\"{cli}\" and a brief reason so the developer can allow it (conversation, workspace, or global)."
        )));
    }
    if !directory.is_absolute() || !directory.is_dir() {
        return Err(failure(
            "an absolute existing working directory is required",
        ));
    }
    let cwd = directory.canonicalize().map_err(failure)?;
    if !directory_allowed(&cwd, folders) {
        return Err(failure(
            "working directory must be inside one of the chat's workspace folders or temp",
        ));
    }

    if let Some(reviewer) = reviewer {
        let action = Action::from_tool_call(
            "run_outside_sandbox",
            json!({
                "command": trimmed,
                "directory": cwd,
                "allowed_clis": allowed_clis,
            }),
        );
        match reviewer.review_action(session, &action, Some(&cwd)) {
            ReviewOutcome::Allow => {}
            ReviewOutcome::Ask(reason) | ReviewOutcome::Block(reason) => {
                return Err(failure(reason));
            }
        }
    }
    if !current() || directory.canonicalize().map_err(failure)? != cwd {
        return Err(failure("the turn or directory changed during review"));
    }

    let (shell_bin, shell_args) = shell_program(trimmed)?;
    let (path_guard, clean_path) = filtered_path(allowed_clis)?;
    let env_vars = sanitized_env(&clean_path, allowed_clis);

    let mut confinement_folders = folders.to_vec();
    let tmp = real(&std::env::temp_dir());
    if cwd.starts_with(&tmp)
        && cwd != tmp
        && !confinement_folders.iter().any(|folder| real(folder) == cwd)
    {
        confinement_folders.push(cwd.clone());
    }
    let confinement = Confinement {
        folders: confinement_folders,
        own: Vec::new(),
        home: home.to_path_buf(),
        read_only: Vec::new(),
        extra_ro_binds: vec![path_guard.path().to_path_buf()],
        denied_read_paths: denied_read_paths.to_vec(),
        allowed_clis: allowed_clis.to_vec(),
        extra_exec: Vec::new(),
        extra_denied_exec: Vec::new(),
        network: true,
        #[cfg(windows)]
        profile_env: env_vars
            .iter()
            .filter_map(|(k, _)| k.to_str().map(str::to_owned))
            .collect(),
    };
    let (wrapped_program, wrapped_args) = confinement.wrap(shell_bin, shell_args)?;

    let mut cmd = Command::new(&wrapped_program);
    cmd.args(&wrapped_args).current_dir(&cwd).env_clear();
    for (key, value) in &env_vars {
        cmd.env(key, value);
    }

    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .group_spawn()
        .map_err(failure)?;
    let stdout = capture(child.inner().stdout.take().unwrap());
    let stderr = capture(child.inner().stderr.take().unwrap());
    let start = Instant::now();
    let status = loop {
        if !current() || start.elapsed() >= Duration::from_secs(TIMEOUT_SECS) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(failure(format!(
                "turn ended or command exceeded {TIMEOUT_SECS} seconds"
            )));
        }
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(failure(error));
            }
        }
    };
    drop(path_guard);
    let output = |rx: std::sync::mpsc::Receiver<String>| {
        rx.recv_timeout(Duration::from_secs(1))
            .unwrap_or_else(|_| "[output pipe still open]".into())
    };
    let stdout_text = output(stdout);
    let stderr_text = output(stderr);
    let mut payload = json!({
        "exitCode": status.code(),
        "stdout": stdout_text,
        "stderr": stderr_text,
    });
    if !status.success() {
        payload["hint"] = json!(
            "If this command failed because a CLI or its credentials are restricted, check `list_allowed_clis` and call `request_cli_access`."
        );
    }
    Ok(payload)
}

fn capture(mut pipe: impl Read + Send + 'static) -> std::sync::mpsc::Receiver<String> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = pipe.by_ref().take(65537).read_to_end(&mut bytes);
        if bytes.len() > 65536 {
            bytes.truncate(65536);
            bytes.extend_from_slice(b"\n[output truncated]");
            let _ = std::io::copy(&mut pipe, &mut std::io::sink());
        }
        let _ = tx.send(String::from_utf8_lossy(&bytes).into_owned());
    });
    rx
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::evaluator::{
        action::Context,
        config::Config,
        tiers::{Precheck, precheck},
    };
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn an_allowed_cli_hands_over_its_keychain_token_unless_the_environment_has_one() {
        let fetch = |cli: &str, args: &[&str]| {
            assert_eq!((cli, args), ("gh", &["auth", "token"][..]));
            Some("token-from-keychain".to_string())
        };
        let gh = vec!["gh".to_string()];
        assert_eq!(
            keychain_tokens(&gh, &[], fetch),
            vec![(
                OsString::from("GH_TOKEN"),
                OsString::from("token-from-keychain")
            )]
        );
        let already = vec![(OsString::from("GITHUB_TOKEN"), OsString::from("own"))];
        assert!(keychain_tokens(&gh, &already, fetch).is_empty());
        let not_allowed =
            |_: &str, _: &[&str]| -> Option<String> { panic!("asked an unapproved CLI") };
        assert!(keychain_tokens(&["git".to_string()], &[], not_allowed).is_empty());
        assert!(keychain_tokens(&gh, &[], |_, _| None).is_empty());
    }

    fn outside_temp() -> PathBuf {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("target/sandbox-tests");
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    struct Reviewer(ReviewOutcome, AtomicUsize);
    impl PermissionReviewer for Reviewer {
        fn review_action(
            &self,
            _: SessionId,
            action: &Action,
            cwd: Option<&Path>,
        ) -> ReviewOutcome {
            assert!(cwd.is_some());
            assert_eq!(action.tool, "run_outside_sandbox");
            assert!(action.command.is_some());
            assert_eq!(
                precheck(action, &Context::default(), &Config::default()),
                Precheck::Classify
            );
            self.1.fetch_add(1, Ordering::Relaxed);
            self.0.clone()
        }
    }

    #[test]
    fn directory_check_fails_closed_when_workspace_list_is_empty() {
        let root = tempfile::Builder::new()
            .prefix("dir-check")
            .tempdir_in(outside_temp())
            .unwrap();
        let outside = root.path().canonicalize().unwrap();
        assert!(!directory_allowed(&outside, &[]));
        let in_tmp = real(&std::env::temp_dir());
        assert!(directory_allowed(&in_tmp, &[]));
    }

    #[test]
    fn enforces_cli_whitelist_reviewer_and_sandbox_boundaries() {
        let root = tempfile::Builder::new()
            .prefix("host-shell-test")
            .tempdir_in(outside_temp())
            .unwrap();
        let root_path = root.path().canonicalize().unwrap();
        let project = root_path.join("project");
        let home = root_path.join("home");
        let app_config = root_path.join("app-config");
        std::fs::create_dir_all(&project).unwrap();
        std::fs::create_dir_all(home.join(".azure")).unwrap();
        std::fs::write(home.join(".azure/token"), "secret-az").unwrap();
        std::fs::create_dir_all(app_config.join("agent-config")).unwrap();
        std::fs::write(
            app_config.join("agent-config/session.mcp.json"),
            r#"{"token":"bearer-secret"}"#,
        )
        .unwrap();

        let allowed: Vec<String> = policy::DEFAULT_CLIS.iter().map(|s| (*s).into()).collect();
        let denied_read = protected_config_paths(Some(&app_config), std::slice::from_ref(&project));
        let mut reviewer = Reviewer(
            ReviewOutcome::Ask("missing verdict".into()),
            AtomicUsize::new(0),
        );
        let session = SessionId::new();

        // Disallowed CLI is rejected before the reviewer even runs, pointing to request_cli_access.
        let err = run(
            session,
            std::slice::from_ref(&project),
            &home,
            &allowed,
            &denied_read,
            Some(&reviewer),
            "az group list",
            &project,
            || true,
        )
        .unwrap_err();
        assert!(err.message.contains("request_cli_access"), "{err}");
        assert_eq!(reviewer.1.load(Ordering::Relaxed), 0);

        // Reviewer Ask/Block still stops allowed commands.
        for verdict in [
            ReviewOutcome::Ask("no verdict".into()),
            ReviewOutcome::Block("denied".into()),
        ] {
            reviewer.0 = verdict;
            assert!(
                run(
                    session,
                    std::slice::from_ref(&project),
                    &home,
                    &allowed,
                    &denied_read,
                    Some(&reviewer),
                    "pwd && echo ok",
                    &project,
                    || true,
                )
                .is_err()
            );
        }

        // Reviewer Allow + compound command runs inside Ataraxia's OS sandbox.
        reviewer.0 = ReviewOutcome::Allow;
        assert!(
            run(
                session,
                std::slice::from_ref(&project),
                &home,
                &allowed,
                &denied_read,
                Some(&reviewer),
                "echo ok",
                &project,
                || false,
            )
            .is_err()
        );

        #[cfg(any(target_os = "macos", target_os = "linux"))]
        {
            let result = run(
                session,
                std::slice::from_ref(&project),
                &home,
                &allowed,
                &denied_read,
                Some(&reviewer),
                "echo hello > out.txt && cat out.txt",
                &project,
                || true,
            )
            .unwrap();
            assert_eq!(result["exitCode"], 0, "{result}");
            assert_eq!(result["stdout"].as_str().unwrap().trim(), "hello");
            assert_eq!(reviewer.1.load(Ordering::Relaxed), 4);

            // Sandbox blocks reading unapproved ~/.azure credentials, reading Ataraxia's MCP
            // config bearer tokens, and writing outside workspace.
            let escape = run(
                session,
                std::slice::from_ref(&project),
                &home,
                &allowed,
                &denied_read,
                None,
                &format!("cat {}/.azure/token", home.display()),
                &project,
                || true,
            )
            .unwrap();
            assert_ne!(escape["exitCode"], 0, "should not read .azure: {escape}");
            assert!(escape.get("hint").is_some());

            let mcp_leak = run(
                session,
                std::slice::from_ref(&project),
                &home,
                &allowed,
                &denied_read,
                None,
                &format!("cat {}/agent-config/session.mcp.json", app_config.display()),
                &project,
                || true,
            )
            .unwrap();
            assert_ne!(
                mcp_leak["exitCode"], 0,
                "should not read Ataraxia MCP config tokens: {mcp_leak}"
            );

            let outside_write = run(
                session,
                std::slice::from_ref(&project),
                &home,
                &allowed,
                &denied_read,
                None,
                &format!("echo leak > {}/leak.txt", root_path.display()),
                &project,
                || true,
            )
            .unwrap();
            assert_ne!(outside_write["exitCode"], 0);
            assert!(!root_path.join("leak.txt").exists());
        }
    }
}
