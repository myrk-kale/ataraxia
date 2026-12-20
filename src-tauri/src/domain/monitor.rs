//! What an agent waits on: a command that has to end, or a condition that has to come true. The
//! app runs it outside the agent's turn, so it is the same for every agent, and when it ends,
//! whatever the reason, the chat that made it is sent a message and gets a turn. A monitor never
//! ends silently.

use serde::{Deserialize, Serialize};

use super::ids::SessionId;

/// One thing being waited on, as the agent registered it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Monitor {
    pub id: String,
    /// What it waits for, in the agent's words: shown as "Waiting on: ...".
    pub description: String,
    pub command: String,
    /// `false`: the command is run once and the monitor ends when it does. `true`: the command is
    /// a check, run again every `interval_secs`, and the monitor ends when it exits 0.
    pub until: bool,
    pub interval_secs: i64,
    /// It ends by itself after this long, so a condition that can never come true still wakes the
    /// agent.
    pub timeout_secs: i64,
    /// Seconds since the Unix epoch.
    pub started_at: i64,
}

/// A monitor and the chat it belongs to, as it is kept on disk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoredMonitor {
    pub session_id: SessionId,
    pub monitor: Monitor,
}

/// A message that is owed to a chat because a monitor ended, until the chat has it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Notice {
    pub session_id: SessionId,
    pub message: String,
}

/// How a monitor ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MonitorEnd {
    /// The command exited 0, or the condition came true.
    Succeeded,
    /// The command exited with another code (`None`: it was ended by a signal).
    Failed(Option<i32>),
    TimedOut,
    /// The agent or the developer cancelled it.
    Cancelled,
    /// It could not be followed to its end: the app restarted, or it could not be started.
    Lost(String),
}

/// The start of every message a monitor sends, which is how the agent and the screen tell it from
/// something the developer typed.
pub const MONITOR_PREFIX: &str = "[Monitor ";

/// The most lines of output a message carries (the end of it).
pub const TAIL_LINES: usize = 40;
/// The most characters of output a message carries.
pub const TAIL_CHARS: usize = 4_000;

impl Monitor {
    pub fn short_id(&self) -> &str {
        self.id.get(..8).unwrap_or(&self.id)
    }

    /// The message the agent is sent when this monitor ends.
    pub fn message(&self, end: &MonitorEnd, output: &str) -> String {
        let (status, advice) = match end {
            MonitorEnd::Succeeded if self.until => (
                "condition met".to_string(),
                "What you waited for happened: carry on with it.".to_string(),
            ),
            MonitorEnd::Succeeded => (
                "finished, exit code 0".to_string(),
                "It ended successfully: carry on with what depended on it.".to_string(),
            ),
            MonitorEnd::Failed(Some(code)) => (
                format!("failed, exit code {code}"),
                "Read the output below, and tell the developer what went wrong or fix it.".to_string(),
            ),
            MonitorEnd::Failed(None) => (
                "failed, ended by a signal".to_string(),
                "It was killed from outside. Read the output below and decide what to do.".to_string(),
            ),
            MonitorEnd::TimedOut => (
                format!("timed out after {} min", (self.timeout_secs + 59) / 60),
                "It did not end in time, and it was stopped. If what it waits for is still on its way (a long CI run or deploy), register a new monitor with the same command to keep waiting. If it may be stuck, or the condition can never come true, check by hand and tell the developer.".to_string(),
            ),
            MonitorEnd::Cancelled => (
                "cancelled".to_string(),
                "It was cancelled, so what it waited for was not confirmed.".to_string(),
            ),
            MonitorEnd::Lost(why) => (
                "lost".to_string(),
                format!("{why} Check by hand whether what it waited for happened, and register a monitor again if you still need to wait."),
            ),
        };
        let mut text = format!(
            "{MONITOR_PREFIX}{}] {status}. Waiting on: {}\nCommand: {}\n",
            self.short_id(),
            self.description,
            self.command
        );
        let output = tail(output);
        if !output.is_empty() {
            text.push_str("Output (the end of it):\n```\n");
            text.push_str(&output);
            text.push_str("\n```\n");
        }
        text.push_str(&advice);
        text
    }
}

/// The end of `output`: its last lines, within a size.
pub fn tail(output: &str) -> String {
    let output = output.trim_end();
    let lines: Vec<&str> = output.lines().collect();
    let kept = lines[lines.len().saturating_sub(TAIL_LINES)..].join("\n");
    let count = kept.chars().count();
    if count > TAIL_CHARS {
        let cut: String = kept.chars().skip(count - TAIL_CHARS).collect();
        format!("…{cut}")
    } else {
        kept
    }
}

/// Whether a message was sent by a monitor rather than typed.
pub fn is_monitor_message(text: &str) -> bool {
    text.starts_with(MONITOR_PREFIX)
}
