//! What an agent waits on, run by the app instead of the agent: a command that has to end, or a
//! condition that has to come true. The same for every agent, because the app runs it and the
//! agents only register it through the local API.
//!
//! The one promise: when a monitor ends, whatever the reason (it finished, failed, timed out, was
//! cancelled, or was lost because the app restarted), its chat is sent a message and gets a turn.
//! The message is kept until the chat has it, so an ending is never lost with a restart either.
//! Monitors that were running when the app closed are not resumed: they end as "lost" at the next
//! start, and the agent is told so it can check by hand.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock, Weak};
use std::time::{Duration, Instant};

use parking_lot::Mutex;

use crate::adapters::agents::host_shell::protected_config_paths;
use crate::adapters::agents::sandbox::policy::{AllowedClis, first_disallowed_cli};
use crate::domain::ids::{SessionId, WorkspaceId};
use crate::domain::monitor::{Notice, StoredMonitor};
use crate::domain::{
    Error, ErrorCode, InsightEvent, Monitor, MonitorEnd, Result, SessionKind, SessionStatus,
};
use crate::ports::{Shell, ShellJob};

use super::engine::Engine;
use super::schedule::unix_now;

/// How many monitors one chat may have running.
pub const MAX_PER_CHAT: usize = 5;
/// The longest a monitor runs. A longer wait asks for more and gets this; when it times out, the
/// agent registers a new monitor if what it waits for is still on its way.
pub const MAX_TIMEOUT_SECS: i64 = 20 * 60;
/// The shortest and longest gap between two runs of a condition.
pub const MIN_INTERVAL_SECS: i64 = 2;
pub const MAX_INTERVAL_SECS: i64 = 3600;
const POLL: Duration = Duration::from_millis(250);

const RUNNING_KEY: &str = "monitors:running";
const NOTICES_KEY: &str = "monitors:notices";

/// What the engine keeps for monitors between calls.
#[derive(Default)]
pub(crate) struct State {
    /// Held while the stored monitors and notices are read, changed and written back.
    lock: Mutex<()>,
    /// Cancel flags of the monitors running now, by id.
    cancels: Mutex<HashMap<String, Arc<AtomicBool>>>,
    shell: OnceLock<Arc<dyn Shell>>,
    engine: OnceLock<Weak<Engine>>,
    /// How often a running monitor looks at its command (a test makes it quick).
    poll: Mutex<Option<Duration>>,
}

/// What an agent asks to wait on.
#[derive(Debug, Clone)]
pub struct NewMonitor {
    pub command: String,
    pub description: String,
    pub until: bool,
    pub interval_secs: i64,
    pub timeout_secs: i64,
}

fn invalid(message: impl Into<String>) -> Error {
    Error::new(ErrorCode::Invalid, message)
}

/// What came of waiting on one run of a command.
enum Waited {
    Exited(Option<i32>),
    TimedOut,
    Cancelled,
    Broke(String),
}

fn wait_job(
    job: &mut dyn ShellJob,
    deadline: Instant,
    cancel: &AtomicBool,
    poll: Duration,
) -> Waited {
    loop {
        match job.poll() {
            Ok(Some(code)) => return Waited::Exited(code),
            Ok(None) => {}
            Err(error) => {
                job.kill();
                return Waited::Broke(error.message);
            }
        }
        if cancel.load(Ordering::SeqCst) {
            job.kill();
            return Waited::Cancelled;
        }
        if Instant::now() >= deadline {
            job.kill();
            return Waited::TimedOut;
        }
        std::thread::sleep(poll);
    }
}

impl Engine {
    /// What runs the commands of the monitors.
    pub fn set_shell(&self, shell: Arc<dyn Shell>) {
        let _ = self.monitors.shell.set(shell);
    }

    /// Whether any monitor is running now: the machine must not sleep under it, or the command it
    /// watches is cut and nothing wakes the chat when it would have ended.
    pub(crate) fn monitors_running(&self) -> bool {
        !self.monitors.cancels.lock().is_empty()
    }

    /// Lets the monitors reach the engine from their own threads. `start_scheduler` does it.
    pub fn monitors_attach(self: &Arc<Self>) {
        let _ = self.monitors.engine.set(Arc::downgrade(self));
    }

    /// What a chat is waiting on, the oldest first.
    pub fn monitors(&self, session_id: SessionId) -> Vec<Monitor> {
        let mut items: Vec<Monitor> = self
            .monitors_read()
            .into_iter()
            .filter(|stored| stored.session_id == session_id)
            .map(|stored| stored.monitor)
            .collect();
        items.sort_by_key(|item| item.started_at);
        items
    }

    /// Starts waiting. The chat is sent a message when it ends.
    pub fn monitor_add(&self, session_id: SessionId, spec: NewMonitor) -> Result<Monitor> {
        let command = spec.command.trim();
        if command.is_empty() {
            return Err(invalid("`command` is empty"));
        }
        if spec.timeout_secs < 1 {
            return Err(invalid("the timeout must be at least 1 second"));
        }
        if spec.until && !(MIN_INTERVAL_SECS..=MAX_INTERVAL_SECS).contains(&spec.interval_secs) {
            return Err(invalid(format!(
                "the interval must be between {MIN_INTERVAL_SECS} seconds and {} minutes",
                MAX_INTERVAL_SECS / 60
            )));
        }
        let session = self.session(session_id)?;
        if session.kind != SessionKind::Chat {
            return Err(invalid("only chats can register a monitor"));
        }
        let shell =
            self.monitors.shell.get().cloned().ok_or_else(|| {
                Error::new(ErrorCode::Unsupported, "monitors are not available here")
            })?;
        let engine = self
            .monitors
            .engine
            .get()
            .and_then(Weak::upgrade)
            .ok_or_else(|| Error::new(ErrorCode::Unsupported, "monitors are not available here"))?;
        let cwd = self.worktree_path(&session)?;
        let workspace_id = match (session.workspace_id, session.parent_session_id) {
            (Some(workspace_id), _) => Some(workspace_id),
            (None, Some(parent_id)) => self
                .db
                .get_session(parent_id)?
                .and_then(|parent| parent.workspace_id),
            (None, None) => None,
        };
        let mut folders: Vec<PathBuf> =
            crate::app::workspace::session_roots(self.db.as_ref(), &session)
                .unwrap_or_default()
                .into_iter()
                .map(|(_, path)| path)
                .collect();
        if !folders.contains(&cwd) {
            folders.insert(0, cwd.clone());
        }
        let allowed =
            AllowedClis::load(self.db.as_ref(), workspace_id, Some(session_id))?.effective();
        if let Some(cli) = first_disallowed_cli(command, &allowed, &folders) {
            return Err(Error::new(
                ErrorCode::Agent,
                format!(
                    "CLI `{cli}` is not in the allowed list for this chat. Call `request_cli_access` with cli=\"{cli}\" and a brief reason so the developer can allow it (conversation, workspace, or global)."
                ),
            ));
        }
        let denied_read = protected_config_paths(self.runtime.config_dir().as_deref(), &folders);
        let description = match spec.description.trim() {
            "" => command.chars().take(120).collect(),
            text => text.to_string(),
        };
        let monitor = Monitor {
            id: uuid::Uuid::new_v4().to_string(),
            description,
            command: command.to_string(),
            until: spec.until,
            interval_secs: spec.interval_secs,
            timeout_secs: spec.timeout_secs.min(MAX_TIMEOUT_SECS),
            started_at: unix_now(),
        };
        let cancel = Arc::new(AtomicBool::new(false));
        let items = {
            let _held = self.monitors.lock.lock();
            let mut stored = self.monitors_read();
            if stored
                .iter()
                .filter(|item| item.session_id == session_id)
                .count()
                >= MAX_PER_CHAT
            {
                return Err(invalid(format!(
                    "a chat may have {MAX_PER_CHAT} monitors running; cancel one or wait for it"
                )));
            }
            stored.push(StoredMonitor {
                session_id,
                monitor: monitor.clone(),
            });
            self.monitors_write(&stored)?;
            self.monitors
                .cancels
                .lock()
                .insert(monitor.id.clone(), Arc::clone(&cancel));
            stored
        };
        self.emit_monitors(session_id, &items);
        let running = StoredMonitor {
            session_id,
            monitor: monitor.clone(),
        };
        let spawned = std::thread::Builder::new()
            .name("monitor".into())
            .spawn(move || {
                run(
                    &engine,
                    shell.as_ref(),
                    &running,
                    &cwd,
                    workspace_id,
                    &folders,
                    &denied_read,
                    &cancel,
                )
            });
        if let Err(error) = spawned {
            // It cannot run: it ends at once, and the chat is told.
            self.monitor_end(
                session_id,
                &monitor,
                &MonitorEnd::Lost(format!("It could not be started: {error}.")),
                "",
            );
        }
        Ok(monitor)
    }

    /// Cancels a monitor by its id, or the first characters of it. It ends, and the chat is told.
    pub fn monitor_cancel(&self, session_id: SessionId, id: &str) -> Result<()> {
        let id = id.trim();
        let found: Vec<Monitor> = self
            .monitors(session_id)
            .into_iter()
            .filter(|item| !id.is_empty() && item.id.starts_with(id))
            .collect();
        let monitor = match found.as_slice() {
            [one] => one.clone(),
            [] => return Err(Error::new(ErrorCode::NotFound, "no such monitor")),
            _ => return Err(invalid("that id matches more than one monitor")),
        };
        let flag = self.monitors.cancels.lock().get(&monitor.id).cloned();
        match flag {
            Some(flag) => flag.store(true, Ordering::SeqCst),
            // Nothing runs it any more: end it here.
            None => self.monitor_end(session_id, &monitor, &MonitorEnd::Cancelled, ""),
        }
        Ok(())
    }

    /// A monitor ended: it is taken off the list, and its message is owed to the chat until the
    /// chat has it.
    pub(crate) fn monitor_end(
        &self,
        session_id: SessionId,
        monitor: &Monitor,
        end: &MonitorEnd,
        output: &str,
    ) {
        let items = {
            let _held = self.monitors.lock.lock();
            let mut stored = self.monitors_read();
            let before = stored.len();
            stored.retain(|item| item.monitor.id != monitor.id);
            if stored.len() == before {
                // Ended already (a cancel and a finish together): it is told once.
                return;
            }
            let mut notices = self.notices_read();
            notices.push(Notice {
                session_id,
                message: monitor.message(end, output),
            });
            // Written together: a monitor is never off the list without its message being owed.
            if let Err(error) = self
                .notices_write(&notices)
                .and_then(|()| self.monitors_write(&stored))
            {
                eprintln!("ataraxia: could not record the end of a monitor: {error}");
            }
            self.monitors.cancels.lock().remove(&monitor.id);
            stored
        };
        self.emit_monitors(session_id, &items);
        self.monitors_deliver();
    }

    /// At start: what was running when the app closed is not running now. Each of those ends as
    /// lost, and its chat is told when it is running again.
    pub(crate) fn monitors_recover(&self) {
        let touched = {
            let _held = self.monitors.lock.lock();
            let stored = self.monitors_read();
            if stored.is_empty() {
                return;
            }
            let mut notices = self.notices_read();
            let mut touched = Vec::new();
            for item in &stored {
                notices.push(Notice {
                    session_id: item.session_id,
                    message: item.monitor.message(
                        &MonitorEnd::Lost(
                            "Ataraxia was closed while it ran, and it is not resumed.".into(),
                        ),
                        "",
                    ),
                });
                touched.push(item.session_id);
            }
            if self
                .notices_write(&notices)
                .and_then(|()| self.monitors_write(&[]))
                .is_err()
            {
                return;
            }
            touched
        };
        for session_id in touched {
            self.emit_monitors(session_id, &[]);
        }
    }

    /// Hands the chats the messages they are owed, those whose agent is running. One whose chat is
    /// gone is dropped.
    pub(crate) fn monitors_deliver(&self) {
        let due = {
            let _held = self.monitors.lock.lock();
            let notices = self.notices_read();
            if notices.is_empty() {
                return;
            }
            let owed = notices.len();
            let mut due = Vec::new();
            let mut keep = Vec::new();
            for notice in notices {
                match self.session(notice.session_id) {
                    Err(error) if error.code == ErrorCode::NotFound => {}
                    Ok(_) if self.chat_is_live(notice.session_id) => due.push(notice),
                    _ => keep.push(notice),
                }
            }
            if keep.len() == owed {
                return;
            }
            if self.notices_write(&keep).is_err() {
                // Not saved, so not sent: the next tick tries again rather than sending twice.
                return;
            }
            due
        };
        for notice in due {
            if let Err(error) = self.enqueue_notice(notice.session_id, &notice.message) {
                eprintln!("ataraxia: could not send what a monitor found: {error}");
                // It is still owed.
                let _held = self.monitors.lock.lock();
                let mut notices = self.notices_read();
                notices.push(notice);
                let _ = self.notices_write(&notices);
            }
        }
    }

    fn chat_is_live(&self, session_id: SessionId) -> bool {
        matches!(
            self.runtime.status(&session_id),
            Ok(SessionStatus::Ready | SessionStatus::Working | SessionStatus::WaitingPermission)
        )
    }

    fn monitors_read(&self) -> Vec<StoredMonitor> {
        read(self, RUNNING_KEY)
    }

    fn notices_read(&self) -> Vec<Notice> {
        read(self, NOTICES_KEY)
    }

    fn monitors_write(&self, items: &[StoredMonitor]) -> Result<()> {
        write(self, RUNNING_KEY, items)
    }

    fn notices_write(&self, items: &[Notice]) -> Result<()> {
        write(self, NOTICES_KEY, items)
    }

    fn emit_monitors(&self, session_id: SessionId, stored: &[StoredMonitor]) {
        let mut monitors: Vec<Monitor> = stored
            .iter()
            .filter(|item| item.session_id == session_id)
            .map(|item| item.monitor.clone())
            .collect();
        monitors.sort_by_key(|item| item.started_at);
        self.sink.emit_insight(InsightEvent::Monitors {
            session_id,
            monitors,
        });
    }

    #[cfg(test)]
    pub(crate) fn monitors_poll_every(&self, poll: Duration) {
        *self.monitors.poll.lock() = Some(poll);
    }
}

fn read<T: serde::de::DeserializeOwned>(engine: &Engine, key: &str) -> Vec<T> {
    engine
        .db
        .get_preference(key)
        .ok()
        .flatten()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn write<T: serde::Serialize>(engine: &Engine, key: &str, items: &[T]) -> Result<()> {
    let text = serde_json::to_string(items)
        .map_err(|error| Error::new(ErrorCode::Io, error.to_string()))?;
    engine.db.set_preference(key, &text)
}

/// Runs one monitor to its end and says how it ended.
#[allow(clippy::too_many_arguments)]
fn run(
    engine: &Arc<Engine>,
    shell: &dyn Shell,
    stored: &StoredMonitor,
    cwd: &std::path::Path,
    workspace_id: Option<WorkspaceId>,
    folders: &[PathBuf],
    denied_read_paths: &[PathBuf],
    cancel: &AtomicBool,
) {
    let monitor = &stored.monitor;
    let poll = engine.monitors.poll.lock().unwrap_or(POLL);
    let deadline = Instant::now() + Duration::from_secs(monitor.timeout_secs.max(1) as u64);
    let mut output = String::new();
    let end = loop {
        let allowed =
            match AllowedClis::load(engine.db.as_ref(), workspace_id, Some(stored.session_id)) {
                Ok(list) => list.effective(),
                Err(error) => {
                    break MonitorEnd::Lost(format!(
                        "Could not read the allowed CLI list: {}.",
                        error.message
                    ));
                }
            };
        if let Some(cli) = first_disallowed_cli(&monitor.command, &allowed, folders) {
            break MonitorEnd::Lost(format!(
                "CLI `{cli}` is no longer in the allowed list for this chat."
            ));
        }
        let mut job =
            match shell.spawn_confined(&monitor.command, cwd, folders, &allowed, denied_read_paths)
            {
                Ok(job) => job,
                Err(error) => {
                    break MonitorEnd::Lost(format!("It could not be started: {}.", error.message));
                }
            };
        let waited = wait_job(job.as_mut(), deadline, cancel, poll);
        output = job.output();
        match waited {
            Waited::Exited(Some(0)) => break MonitorEnd::Succeeded,
            Waited::Exited(code) if !monitor.until => break MonitorEnd::Failed(code),
            Waited::Exited(_) => {}
            Waited::TimedOut => break MonitorEnd::TimedOut,
            Waited::Cancelled => break MonitorEnd::Cancelled,
            Waited::Broke(why) => {
                break MonitorEnd::Lost(format!("It could not be followed: {why}."));
            }
        }
        // The condition is not true yet: look again after the interval, or stop if told to.
        let next = Instant::now() + Duration::from_secs(monitor.interval_secs.max(1) as u64);
        let stop = loop {
            if cancel.load(Ordering::SeqCst) {
                break Some(MonitorEnd::Cancelled);
            }
            if Instant::now() >= deadline {
                break Some(MonitorEnd::TimedOut);
            }
            if Instant::now() >= next {
                break None;
            }
            std::thread::sleep(poll);
        };
        if let Some(end) = stop {
            break end;
        }
    };
    engine.monitor_end(stored.session_id, monitor, &end, &output);
}
