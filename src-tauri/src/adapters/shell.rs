//! Runs shell commands for the monitors: in a process group of their own, so ending one ends what
//! it started, with the end of their output kept.

use std::io::Read;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::Arc;

use parking_lot::Mutex;

use crate::adapters::agents::host_shell::shell_program;
use crate::adapters::agents::workspace_sandbox;
use crate::domain::{Error, ErrorCode, Result};
use crate::ports::{Shell, ShellJob, WorkspaceSandbox};

/// How much output is kept: the end of it.
const KEEP: usize = 16 * 1024;

pub struct StdShell;

struct Job {
    child: Child,
    output: Arc<Mutex<Vec<u8>>>,
    readers: Vec<std::thread::JoinHandle<()>>,
}

fn drain(
    mut pipe: impl Read + Send + 'static,
    into: Arc<Mutex<Vec<u8>>>,
) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let mut chunk = [0u8; 4096];
        while let Ok(read) = pipe.read(&mut chunk) {
            if read == 0 {
                break;
            }
            let mut kept = into.lock();
            kept.extend_from_slice(&chunk[..read]);
            if kept.len() > KEEP {
                let excess = kept.len() - KEEP;
                kept.drain(..excess);
            }
        }
    })
}

fn finish_spawn(mut process: Command) -> Result<Box<dyn ShellJob>> {
    let mut child = process
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| Error::new(ErrorCode::Io, format!("could not start it: {error}")))?;
    let output = Arc::new(Mutex::new(Vec::new()));
    let mut readers = Vec::new();
    if let Some(stdout) = child.stdout.take() {
        readers.push(drain(stdout, Arc::clone(&output)));
    }
    if let Some(stderr) = child.stderr.take() {
        readers.push(drain(stderr, Arc::clone(&output)));
    }
    Ok(Box::new(Job {
        child,
        output,
        readers,
    }))
}

impl Shell for StdShell {
    fn spawn(&self, command: &str, cwd: &Path) -> Result<Box<dyn ShellJob>> {
        #[cfg(unix)]
        let mut process = {
            use std::os::unix::process::CommandExt;
            let mut process = Command::new("sh");
            process.args(["-c", command]).process_group(0);
            process
        };
        #[cfg(windows)]
        let mut process = {
            let mut process = Command::new("cmd");
            process.args(["/C", command]);
            process
        };
        process
            .current_dir(cwd)
            .env("PATH", super::agents::process::enriched_path());
        finish_spawn(process)
    }

    fn spawn_confined(
        &self,
        command: &str,
        cwd: &Path,
        sandbox: &WorkspaceSandbox,
    ) -> Result<Box<dyn ShellJob>> {
        let (shell_bin, shell_args) = shell_program(command)?;
        let env_vars = workspace_sandbox::environment_for(sandbox, Some(cwd));
        let home = workspace_sandbox::real_home().unwrap_or_default();
        let confinement = workspace_sandbox::confinement(sandbox, &home, cwd, &env_vars);
        let (wrapped_program, wrapped_args) = confinement.wrap(shell_bin, shell_args)?;
        let mut process = Command::new(&wrapped_program);
        process.args(&wrapped_args).current_dir(cwd).env_clear();
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            process.process_group(0);
        }
        for (key, value) in &env_vars {
            process.env(key, value);
        }
        finish_spawn(process)
    }
}

impl ShellJob for Job {
    fn poll(&mut self) -> Result<Option<Option<i32>>> {
        let ended = self
            .child
            .try_wait()
            .map(|status| status.map(|status| status.code()))
            .map_err(|error| Error::new(ErrorCode::Io, error.to_string()))?;
        if ended.is_some() {
            // What it wrote last is in the output before the end is reported (a child that kept
            // the pipe open is not waited for beyond a moment).
            for _ in 0..20 {
                if self.readers.iter().all(|reader| reader.is_finished()) {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
        }
        Ok(ended)
    }

    fn output(&self) -> String {
        String::from_utf8_lossy(&self.output.lock()).into_owned()
    }

    fn kill(&mut self) {
        let pid = self.child.id().to_string();
        #[cfg(unix)]
        {
            // The whole group: the shell and whatever it started.
            let _ = Command::new("kill")
                .args(["-KILL", &format!("-{pid}")])
                .stderr(Stdio::null())
                .status();
        }
        #[cfg(windows)]
        {
            let _ = Command::new("taskkill")
                .args(["/PID", &pid, "/T", "/F"])
                .stderr(Stdio::null())
                .status();
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::time::{Duration, Instant};

    fn outside_temp() -> PathBuf {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("target/sandbox-tests");
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn finish(job: &mut dyn ShellJob) -> Option<i32> {
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            if let Some(code) = job.poll().unwrap() {
                std::thread::sleep(Duration::from_millis(50));
                return code;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        panic!("did not end");
    }

    #[test]
    fn it_reports_the_exit_code_and_what_was_written() {
        let mut job = StdShell
            .spawn("echo out; echo err 1>&2; exit 3", Path::new("/tmp"))
            .unwrap();
        assert_eq!(finish(job.as_mut()), Some(3));
        let output = job.output();
        assert!(output.contains("out") && output.contains("err"), "{output}");
    }

    #[test]
    fn killing_a_job_ends_what_it_started_too() {
        let mut job = StdShell
            .spawn("sleep 30 & wait", Path::new("/tmp"))
            .unwrap();
        assert!(job.poll().unwrap().is_none());
        let started = Instant::now();
        job.kill();
        assert!(started.elapsed() < Duration::from_secs(5));
        assert!(job.poll().unwrap().is_some());
    }

    #[test]
    fn confined_monitor_job_blocks_writes_outside_workspace_and_denied_secrets() {
        let root = tempfile::Builder::new()
            .prefix("monitor-confined")
            .tempdir_in(outside_temp())
            .unwrap();
        let root_path = root.path().canonicalize().unwrap();
        let project = root_path.join("project");
        let secret_dir = root_path.join("secret");
        std::fs::create_dir_all(&project).unwrap();
        std::fs::create_dir_all(&secret_dir).unwrap();
        std::fs::write(secret_dir.join("token"), "top-secret").unwrap();
        let sandbox_home = root_path.join("sandbox-home");
        std::fs::create_dir_all(&sandbox_home).unwrap();
        let sandbox = WorkspaceSandbox {
            folders: vec![project.clone()],
            home: sandbox_home,
            denied_read: vec![secret_dir.clone()],
        };

        let mut ok_job = StdShell
            .spawn_confined(
                "echo monitor-ok > ran.txt && cat ran.txt",
                &project,
                &sandbox,
            )
            .unwrap();
        assert_eq!(finish(ok_job.as_mut()), Some(0));
        assert!(ok_job.output().contains("monitor-ok"));

        let mut blocked_secret = StdShell
            .spawn_confined(
                &format!("cat {}/token", secret_dir.display()),
                &project,
                &sandbox,
            )
            .unwrap();
        assert_ne!(finish(blocked_secret.as_mut()), Some(0));

        let mut blocked_write = StdShell
            .spawn_confined(
                &format!("echo leak > {}/leak.txt", root_path.display()),
                &project,
                &sandbox,
            )
            .unwrap();
        let write_outcome = finish(blocked_write.as_mut());
        // Seatbelt refuses the write; bwrap lets it land on the sandbox's own tmpfs, which is gone
        // with the process, so on Linux only the host matters.
        #[cfg(target_os = "macos")]
        assert_ne!(write_outcome, Some(0));
        let _ = write_outcome;
        assert!(!root_path.join("leak.txt").exists());
    }
}
