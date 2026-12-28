//! Runs shell commands for the monitors: in a process group of their own, so ending one ends what
//! it started, with the end of their output kept.

use std::io::Read;
use std::path::Path;
use std::process::{Child, Stdio};
use std::sync::Arc;

use parking_lot::Mutex;

use crate::domain::{Error, ErrorCode, Result};
use crate::ports::{Shell, ShellJob};
use crate::spawn;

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

impl Shell for StdShell {
    fn spawn(&self, command: &str, cwd: &Path) -> Result<Box<dyn ShellJob>> {
        #[cfg(unix)]
        let mut process = {
            use std::os::unix::process::CommandExt;
            let mut process = spawn::command("sh");
            process.args(["-c", command]).process_group(0);
            process
        };
        #[cfg(windows)]
        let mut process = {
            let mut process = spawn::command("cmd");
            process.args(["/C", command]);
            process
        };
        let mut child = process
            .current_dir(cwd)
            .env("PATH", super::agents::process::enriched_path())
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
            let _ = spawn::command("kill")
                .args(["-KILL", &format!("-{pid}")])
                .stderr(Stdio::null())
                .status();
        }
        #[cfg(windows)]
        {
            let _ = spawn::command("taskkill")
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
    use std::time::{Duration, Instant};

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
}
