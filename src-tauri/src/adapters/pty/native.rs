//! portable-pty backed host: one session per terminal tab.

use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use base64::Engine as _;
use parking_lot::Mutex;
use portable_pty::{CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::domain::ids::{PtySessionId, WorktreeId};
use crate::domain::{Error, ErrorCode, Result};
use crate::ports::{PtyEnsureResponse, PtyHost, PtySpawnRequest};

type TerminalKey = (WorktreeId, u32);

const REPLAY_CAPACITY: usize = 64 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalOutputEvent {
    pub sequence: u64,
    pub worktree_id: WorktreeId,
    pub session_id: PtySessionId,
    pub data: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalExitEvent {
    pub worktree_id: WorktreeId,
    pub session_id: PtySessionId,
    pub code: Option<u32>,
}

struct LiveSession {
    session_id: PtySessionId,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    master: Box<dyn MasterPty + Send>,
    sequence: u64,
    waiter: JoinHandle<()>,
    stop: Arc<AtomicBool>,
    replay: VecDeque<u8>,
}

struct Inner {
    sessions: HashMap<TerminalKey, LiveSession>,
    by_session: HashMap<PtySessionId, TerminalKey>,
}

pub struct NativePtyHost {
    app: AppHandle,
    inner: Arc<Mutex<Inner>>,
}

impl NativePtyHost {
    pub fn new(app: AppHandle) -> Self {
        Self {
            app,
            inner: Arc::new(Mutex::new(Inner {
                sessions: HashMap::new(),
                by_session: HashMap::new(),
            })),
        }
    }

    pub fn shutdown_all(&self) {
        let ids: Vec<PtySessionId> = self.inner.lock().by_session.keys().copied().collect();
        for id in ids {
            let _ = self.kill(&id);
        }
    }

    fn push_replay(replay: &mut VecDeque<u8>, bytes: &[u8]) {
        for byte in bytes {
            if replay.len() >= REPLAY_CAPACITY {
                replay.pop_front();
            }
            replay.push_back(*byte);
        }
    }

    fn spawn_shell(
        cwd: &PathBuf,
        cols: u16,
        rows: u16,
        mut cmd: CommandBuilder,
    ) -> Result<(
        Box<dyn MasterPty + Send>,
        Box<dyn Write + Send>,
        Box<dyn portable_pty::Child + Send + Sync>,
        Box<dyn Read + Send>,
    )> {
        let system = native_pty_system();
        let pair = system
            .openpty(PtySize {
                rows: rows.max(1),
                cols: cols.max(1),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|error| Error::new(ErrorCode::Io, error.to_string()))?;

        cmd.cwd(cwd);

        let child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|error| Error::new(ErrorCode::Io, error.to_string()))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|error| Error::new(ErrorCode::Io, error.to_string()))?;
        let reader = pair
            .master
            .try_clone_reader()
            .map_err(|error| Error::new(ErrorCode::Io, error.to_string()))?;

        Ok((pair.master, writer, child, reader))
    }
}

impl PtyHost for NativePtyHost {
    fn supported(&self) -> bool {
        true
    }

    fn tabs(&self, worktree: WorktreeId) -> Vec<u32> {
        let mut tabs: Vec<_> = self
            .inner
            .lock()
            .sessions
            .keys()
            .filter_map(|&(tree, tab)| (tree == worktree).then_some(tab))
            .collect();
        tabs.sort_unstable();
        tabs
    }

    fn ensure_session(&self, req: PtySpawnRequest) -> Result<PtyEnsureResponse> {
        if !req.cwd.is_dir() {
            return Err(Error::new(
                ErrorCode::Invalid,
                format!("cwd is not a directory: {}", req.cwd.display()),
            ));
        }

        let key: TerminalKey = (req.worktree_id, req.tab);
        // Register the shell before its first output or exit can reach the registry.
        let mut registry = self.inner.lock();
        if let Some(existing) = registry.sessions.get(&key) {
            return Ok(PtyEnsureResponse {
                sequence: existing.sequence,
                session_id: existing.session_id,
                created: false,
                replay: existing.replay.iter().copied().collect(),
            });
        }

        let session_id = PtySessionId::new();
        let mut cmd = default_shell_command();
        #[cfg(unix)]
        cmd.env("PATH", crate::adapters::agents::process::enriched_path());
        let (master, writer, mut child, mut reader) =
            Self::spawn_shell(&req.cwd, req.cols, req.rows, cmd)?;
        let stop = Arc::new(AtomicBool::new(false));

        let inner = Arc::clone(&self.inner);
        let app = self.app.clone();
        let worktree_id = req.worktree_id;
        let stop_reader = Arc::clone(&stop);
        thread::spawn(move || {
            let mut buf = [0_u8; 4096];
            while !stop_reader.load(Ordering::SeqCst) {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        let chunk = &buf[..n];
                        let sequence = {
                            let mut guard = inner.lock();
                            let Some(session) = guard.sessions.get_mut(&key) else {
                                break;
                            };
                            if session.session_id != session_id {
                                break;
                            }
                            NativePtyHost::push_replay(&mut session.replay, chunk);
                            session.sequence += 1;
                            session.sequence
                        };
                        let data = base64::engine::general_purpose::STANDARD.encode(chunk);
                        let _ = app.emit(
                            "terminal://output",
                            TerminalOutputEvent {
                                sequence,
                                worktree_id,
                                session_id,
                                data,
                            },
                        );
                    }
                    Err(_) => break,
                }
            }
        });

        let app = self.app.clone();
        let stop_waiter = Arc::clone(&stop);
        let inner = Arc::clone(&self.inner);
        let waiter = thread::spawn(move || {
            let code = wait_for_shell(child.as_mut(), &stop_waiter);
            {
                let mut registry = inner.lock();
                if registry.by_session.remove(&session_id).is_some() {
                    registry.sessions.remove(&key);
                }
            }
            let _ = app.emit(
                "terminal://exit",
                TerminalExitEvent {
                    worktree_id,
                    session_id,
                    code,
                },
            );
        });

        let live = LiveSession {
            session_id,
            writer: Arc::new(Mutex::new(writer)),
            master,
            sequence: 0,
            waiter,
            stop,
            replay: VecDeque::new(),
        };

        registry.by_session.insert(session_id, key);
        registry.sessions.insert(key, live);

        Ok(PtyEnsureResponse {
            sequence: 0,
            session_id,
            created: true,
            replay: Vec::new(),
        })
    }

    fn write(&self, id: &PtySessionId, bytes: &[u8]) -> Result<()> {
        let mut inner = self.inner.lock();
        let key = *inner
            .by_session
            .get(id)
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "terminal session not found"))?;
        let session = inner
            .sessions
            .get_mut(&key)
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "terminal session not found"))?;
        let writer = Arc::clone(&session.writer);
        drop(inner);
        let mut writer = writer.lock();
        writer
            .write_all(bytes)
            .and_then(|()| writer.flush())
            .map_err(|error| Error::new(ErrorCode::Io, error.to_string()))
    }

    fn resize(&self, id: &PtySessionId, cols: u16, rows: u16) -> Result<()> {
        let inner = self.inner.lock();
        let key = *inner
            .by_session
            .get(id)
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "terminal session not found"))?;
        let session = inner
            .sessions
            .get(&key)
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "terminal session not found"))?;
        session
            .master
            .resize(PtySize {
                rows: rows.max(1),
                cols: cols.max(1),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|error| Error::new(ErrorCode::Io, error.to_string()))
    }

    fn kill(&self, id: &PtySessionId) -> Result<()> {
        let session = {
            let mut inner = self.inner.lock();
            let Some(key) = inner.by_session.remove(id) else {
                return Ok(());
            };
            let Some(session) = inner.sessions.remove(&key) else {
                return Ok(());
            };
            session
        };
        // The waiter owns the child and can escalate past SIGHUP and reap it. A reader
        // may still be blocked on a descendant's PTY, so never join it on the UI thread.
        session.stop.store(true, Ordering::SeqCst);
        drop(session.writer);
        drop(session.master);
        let _ = session.waiter.join();
        Ok(())
    }
}

fn wait_for_shell(child: &mut dyn portable_pty::Child, stop: &AtomicBool) -> Option<u32> {
    loop {
        if stop.load(Ordering::SeqCst) {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
        match child.try_wait() {
            Ok(Some(status)) => return Some(status.exit_code()),
            Err(_) => return None,
            Ok(None) => thread::sleep(Duration::from_millis(50)),
        }
    }
}

fn default_shell_command() -> CommandBuilder {
    #[cfg(windows)]
    {
        return CommandBuilder::new_default_prog();
    }
    #[cfg(not(windows))]
    {
        let shell = std::env::var("SHELL")
            .ok()
            .filter(|shell| !shell.trim().is_empty())
            .unwrap_or_else(|| "zsh".to_string());
        let mut cmd = CommandBuilder::new(shell);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        cmd
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn stopping_one_pty_leaves_the_other_interactive() {
        let dir = tempfile::tempdir().unwrap();
        let start = || {
            let mut cmd = CommandBuilder::new("/bin/sh");
            cmd.env_clear();
            cmd.env("HOME", dir.path());
            cmd.args(["-c", "read answer && test \"$answer\" = second && exit 17"]);
            NativePtyHost::spawn_shell(&dir.path().to_owned(), 80, 24, cmd).unwrap()
        };
        let (_master, _writer, mut first, _reader) = start();
        let (_other_master, mut writer, mut second, mut other_reader) = start();
        // An exiting shell waits for its terminal output to be read, as the reader thread does.
        thread::spawn(move || std::io::copy(&mut other_reader, &mut std::io::sink()));
        assert!(first.try_wait().unwrap().is_none());
        assert!(second.try_wait().unwrap().is_none());
        assert_eq!(wait_for_shell(first.as_mut(), &AtomicBool::new(true)), None);
        assert!(first.try_wait().unwrap().is_some());
        assert!(second.try_wait().unwrap().is_none());
        writer.write_all(b"second\n").unwrap();
        writer.flush().unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        let status = loop {
            if let Some(status) = second.try_wait().unwrap() {
                break status;
            }
            assert!(std::time::Instant::now() < deadline, "shell did not exit");
            thread::sleep(Duration::from_millis(50));
        };
        assert_eq!(status.exit_code(), 17);
    }
}
