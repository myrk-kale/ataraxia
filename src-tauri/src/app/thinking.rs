//! A model that thinks for too long.
//!
//! A turn can sit in reasoning for many minutes with nothing to show for it, and the person is left
//! waiting on something that may never come out. After [`THINKING_LIMIT`] of reasoning with nothing
//! else said, the app stops the turn and tells the agent to carry on.

use std::time::Duration;

use crate::domain::SessionKind;

use super::engine::Engine;

/// How long a stretch of reasoning may last before the app steps in.
pub const THINKING_LIMIT: Duration = Duration::from_secs(5 * 60);

const CONTINUE: &str = "Ataraxia stopped your last turn: you had been thinking for more than five minutes without an answer. Continue the task from where you were. Look at the current state, then act, and keep any further reasoning short.";

impl Engine {
    /// Stops the turn of every chat that has been thinking for longer than `limit` and sends it
    /// the order to continue, ahead of what was queued.
    pub(crate) fn thinking_tick(&self, limit: Duration) {
        for session_id in self.runtime.stuck_thinking(limit) {
            if !matches!(self.session(session_id), Ok(session) if session.kind == SessionKind::Chat)
            {
                continue;
            }
            if let Err(error) = self.interrupt_and_continue(session_id, CONTINUE) {
                eprintln!("ataraxia: could not stop a turn that thought for too long: {error}");
            }
        }
    }
}
