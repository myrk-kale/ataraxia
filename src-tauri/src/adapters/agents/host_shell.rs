//! Runs one command or script in the workspace sandbox (network open, workspace-write, any CLI,
//! and the workspace's own CLI logins) once Ataraxia's reviewer allows it.

use super::sandbox::real;
use super::workspace_sandbox;
use crate::domain::ids::SessionId;
use crate::domain::{Error, ErrorCode, Result};
use crate::evaluator::action::Action;
use crate::ports::{PermissionReviewer, ReviewOutcome, WorkspaceSandbox};
use command_group::CommandGroup;
use serde_json::{Value, json};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const TIMEOUT_SECS: u64 = 120;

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

fn directory_allowed(cwd: &Path, folders: &[PathBuf]) -> bool {
    let tmp = real(&std::env::temp_dir());
    cwd.starts_with(&tmp) || folders.iter().any(|folder| cwd.starts_with(real(folder)))
}

/// Runs `command` in `directory` inside `sandbox`; `home` is the developer's own, whose
/// credentials stay hidden.
pub(super) fn run(
    session: SessionId,
    sandbox: &WorkspaceSandbox,
    home: &Path,
    reviewer: Option<&dyn PermissionReviewer>,
    command: &str,
    directory: &Path,
    current: impl Fn() -> bool,
) -> Result<Value> {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return Err(failure("command must not be empty"));
    }
    if !directory.is_absolute() || !directory.is_dir() {
        return Err(failure(
            "an absolute existing working directory is required",
        ));
    }
    let cwd = directory.canonicalize().map_err(failure)?;
    if !directory_allowed(&cwd, &sandbox.folders) {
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
    let env_vars = workspace_sandbox::environment_for(sandbox, Some(&cwd));
    let confinement = workspace_sandbox::confinement(sandbox, home, &cwd, &env_vars);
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
        payload["hint"] = json!(workspace_sandbox::failure_hint(
            trimmed,
            &format!("{stdout_text}\n{stderr_text}")
        ));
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
            assert!(matches!(
                precheck(action, &Context::default(), &Config::default()),
                Precheck::Classify | Precheck::Allow(crate::evaluator::tiers::AllowedBy::ReadOnly)
            ));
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
    fn any_cli_runs_after_review_inside_the_workspace_sandbox() {
        let root = tempfile::Builder::new()
            .prefix("host-shell-test")
            .tempdir_in(outside_temp())
            .unwrap();
        let root_path = root.path().canonicalize().unwrap();
        let project = root_path.join("project");
        let home = root_path.join("home");
        let app_config = root_path.join("app-config");
        let sandbox_home = app_config.join("sandbox-homes/w1");
        std::fs::create_dir_all(&project).unwrap();
        std::fs::create_dir_all(home.join(".azure")).unwrap();
        std::fs::create_dir_all(&sandbox_home).unwrap();
        std::fs::write(home.join(".azure/token"), "secret-az").unwrap();
        std::fs::create_dir_all(app_config.join("agent-config")).unwrap();
        std::fs::write(
            app_config.join("agent-config/session.mcp.json"),
            r#"{"token":"bearer-secret"}"#,
        )
        .unwrap();
        let sandbox = WorkspaceSandbox {
            folders: vec![project.clone()],
            home: sandbox_home.clone(),
            denied_read: workspace_sandbox::protected_paths(
                Some(&app_config),
                std::slice::from_ref(&project),
                &sandbox_home,
            ),
        };
        let mut reviewer = Reviewer(
            ReviewOutcome::Ask("missing verdict".into()),
            AtomicUsize::new(0),
        );
        let session = SessionId::new();
        let sh = |reviewer: Option<&dyn PermissionReviewer>, command: &str, current: bool| {
            run(
                session,
                &sandbox,
                &home,
                reviewer,
                command,
                &project,
                || current,
            )
        };

        // No list of CLIs stands before the reviewer: its Ask or Block is what stops a command.
        for verdict in [
            ReviewOutcome::Ask("no verdict".into()),
            ReviewOutcome::Block("denied".into()),
        ] {
            reviewer.0 = verdict;
            let err = sh(Some(&reviewer), "az group list", true).unwrap_err();
            assert!(!err.message.contains("allowed"), "{err}");
        }
        assert_eq!(reviewer.1.load(Ordering::Relaxed), 2);

        reviewer.0 = ReviewOutcome::Allow;
        assert!(sh(Some(&reviewer), "echo ok", false).is_err());

        #[cfg(any(target_os = "macos", target_os = "linux"))]
        {
            let result = sh(Some(&reviewer), "echo hello > out.txt && cat out.txt", true).unwrap();
            assert_eq!(result["exitCode"], 0, "{result}");
            assert_eq!(result["stdout"].as_str().unwrap().trim(), "hello");
            assert_eq!(reviewer.1.load(Ordering::Relaxed), 4);

            // The sandbox's home is `HOME`, and what a login writes there stays.
            let login = sh(
                None,
                "echo token > \"$HOME/login\" && cat \"$HOME/login\"",
                true,
            )
            .unwrap();
            assert_eq!(login["exitCode"], 0, "{login}");
            assert_eq!(
                std::fs::read_to_string(sandbox_home.join("login"))
                    .unwrap()
                    .trim(),
                "token"
            );

            // The developer's own credentials, Ataraxia's MCP tokens and what lies outside the
            // workspace stay out of reach.
            let escape = sh(None, &format!("cat {}/.azure/token", home.display()), true).unwrap();
            assert_ne!(escape["exitCode"], 0, "should not read .azure: {escape}");
            assert!(escape["hint"].as_str().unwrap().contains("terminal"));

            let mcp_leak = sh(
                None,
                &format!("cat {}/agent-config/session.mcp.json", app_config.display()),
                true,
            )
            .unwrap();
            assert_ne!(
                mcp_leak["exitCode"], 0,
                "should not read Ataraxia MCP config tokens: {mcp_leak}"
            );

            let outside_write = sh(
                None,
                &format!("echo leak > {}/leak.txt", root_path.display()),
                true,
            )
            .unwrap();
            assert_ne!(outside_write["exitCode"], 0);
            assert!(!root_path.join("leak.txt").exists());
        }
    }
}
