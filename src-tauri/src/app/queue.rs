//! The message queue of a chat: what the user typed while the agent was working.
//!
//! The queue lives here, not in the window, so it keeps going when the user looks at another
//! chat. When a turn ends well the next message goes out; when it was stopped or failed the
//! queue waits, because whoever pressed Stop did not mean "and carry on with the rest".
//! "Send now" is the way past that: it stops the running turn and puts that message first.

use std::collections::VecDeque;
use std::time::{SystemTime, UNIX_EPOCH};

use parking_lot::Mutex;

use crate::domain::ids::SessionId;
use crate::domain::image::decode_uploads;
use crate::domain::{
    Error, ErrorCode, ImageUpload, InsightEvent, MessageQueue, PermissionRequestId, QueuedMessage,
    Result, SessionKind, SessionStatus,
};

use super::engine::Engine;

/// What the engine keeps for one chat.
#[derive(Default)]
pub(crate) struct QueueState {
    items: VecDeque<Entry>,
    paused: bool,
    /// The agent said something is left undone: hold the queue when this turn ends, whatever
    /// the user queued meanwhile. The reason is shown with the pause.
    hold: bool,
    reason: Option<String>,
    /// The person pressed Pause: nothing goes out by itself, whatever ends well, until they
    /// resume or ask for one by name.
    user_hold: bool,
    /// The first message was asked for by name: it goes out when the running turn ends, however
    /// that turn ends.
    force: bool,
    /// What the queue was before the app put a message of its own first: it is as it was once that
    /// message is sent, instead of the clean state "send now" leaves.
    restore: Option<(bool, bool, Option<String>)>,
}

/// A queued message with its pictures, which the window sent once and does not hold.
#[derive(Clone)]
struct Entry {
    id: String,
    text: String,
    images: Vec<ImageUpload>,
    human: bool,
    /// Goes to the agent and is not shown, in the transcript or in the queue.
    hidden: bool,
}

impl Entry {
    fn view(&self) -> QueuedMessage {
        QueuedMessage {
            id: self.id.clone(),
            text: self.text.clone(),
            images: self.images.iter().map(|image| image.name.clone()).collect(),
        }
    }
}

impl QueueState {
    pub(crate) fn view(&self) -> MessageQueue {
        MessageQueue {
            items: self
                .items
                .iter()
                .filter(|entry| !entry.hidden)
                .map(Entry::view)
                .collect(),
            // What the person held shows at once; what the agent asked to hold only when its
            // turn has ended.
            paused: self.paused || self.user_hold,
            reason: self.paused.then(|| self.reason.clone()).flatten(),
            revision: next_revision(),
        }
    }
}

/// The last number given to a view of any queue.
static REVISION: Mutex<u64> = Mutex::new(0);

/// Numbers each view of a queue, taken while the queues are locked, so a later state always has
/// a higher number. A window gets the same state twice, as an event and as the answer to its own
/// request, and these can arrive in either order: with the number it keeps the newer one instead
/// of bringing back a message that already went out. Counting from the clock keeps it rising
/// when the app restarts while a phone stays connected.
fn next_revision() -> u64 {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| {
            u64::try_from(since.as_micros()).unwrap_or(u64::MAX)
        });
    let mut last = REVISION.lock();
    *last = last.saturating_add(1).max(now);
    *last
}

/// A chat with nothing queued.
fn empty_view() -> MessageQueue {
    MessageQueue {
        revision: next_revision(),
        ..MessageQueue::default()
    }
}

/// What happened when a queued message was handed to the agent.
enum Dispatch {
    Sent,
    /// The agent started something else first (a BTW update, say); the next turn end retries.
    Busy,
}

impl Engine {
    pub fn cancel_rate_wait(&self, session_id: SessionId) {
        self.rate_waits.lock().remove(&session_id);
    }

    pub(crate) fn rate_limit_tick(&self, now: i64) {
        let due: Vec<_> = self
            .rate_waits
            .lock()
            .iter()
            .filter_map(|(id, (_, at, ready))| (*ready && *at <= now).then_some(*id))
            .collect();
        for session_id in due {
            if self.is_working(session_id) {
                continue;
            }
            let _sending = self.sending.lock();
            if self.is_working(session_id) {
                continue;
            }
            {
                let mut waits = self.rate_waits.lock();
                if !waits
                    .get(&session_id)
                    .is_some_and(|(_, at, ready)| *ready && *at <= now)
                {
                    continue;
                }
                waits.remove(&session_id);
            }
            self.turn_started(session_id);
            if let Err(error) = self.runtime.prompt(&session_id, "Continue the task interrupted by the usage limit. Inspect the current state and continue from where you stopped, without repeating completed actions.") {
                eprintln!("ataraxia: could not resume after the usage limit: {error}");
            }
        }
    }

    pub fn queue(&self, session_id: SessionId) -> MessageQueue {
        self.queues
            .lock()
            .get(&session_id)
            .map(QueueState::view)
            .unwrap_or_else(empty_view)
    }

    /// Whether nothing is queued for the chat, not even a message the window does not show, and
    /// the queue is not held, so a message sent now goes out at once.
    pub(crate) fn queue_is_clear(&self, session_id: SessionId) -> bool {
        self.queues
            .lock()
            .get(&session_id)
            .is_none_or(|state| state.items.is_empty() && !state.paused && !state.user_hold)
    }

    /// Adds a message to the end of the queue. If the agent turned out to be free already, it
    /// goes out at once.
    pub fn enqueue(
        &self,
        session_id: SessionId,
        text: &str,
        images: Vec<ImageUpload>,
    ) -> Result<MessageQueue> {
        self.enqueue_entry(session_id, text, images, true, false)
    }

    pub(crate) fn enqueue_notice(&self, session_id: SessionId, text: &str) -> Result<MessageQueue> {
        self.enqueue_entry(session_id, text, Vec::new(), false, false)
    }

    /// Like [`Self::enqueue_notice`], for a message the developer is not shown.
    pub(crate) fn enqueue_hidden_notice(
        &self,
        session_id: SessionId,
        text: &str,
    ) -> Result<MessageQueue> {
        self.enqueue_entry(session_id, text, Vec::new(), false, true)
    }

    /// Puts the app's own message first in the queue, to go out when the running turn ends (or
    /// at once when none runs). The queue keeps its state: a queue the person paused waits.
    pub(crate) fn queue_notice_first(&self, session_id: SessionId, text: &str) {
        let view = {
            let mut queues = self.queues.lock();
            let state = queues.entry(session_id).or_default();
            state.items.push_front(Entry {
                id: uuid::Uuid::new_v4().to_string(),
                text: text.to_string(),
                images: Vec::new(),
                human: false,
                hidden: false,
            });
            state.view()
        };
        self.emit_queue(session_id, view);
    }

    fn enqueue_entry(
        &self,
        session_id: SessionId,
        text: &str,
        images: Vec<ImageUpload>,
        human: bool,
        hidden: bool,
    ) -> Result<MessageQueue> {
        let text = self.checked_message(session_id, text, &images)?;
        let view = {
            let mut queues = self.queues.lock();
            let state = queues.entry(session_id).or_default();
            state.items.push_back(Entry {
                id: uuid::Uuid::new_v4().to_string(),
                text: text.to_string(),
                images,
                human,
                hidden,
            });
            state.view()
        };
        self.emit_queue(session_id, view);
        if !self.is_working(session_id) && !self.rate_waits.lock().contains_key(&session_id) {
            self.queue_advance(session_id, true);
        }
        Ok(self.queue(session_id))
    }

    /// The text of a message that can be queued for this chat, or why it cannot.
    fn checked_message<'a>(
        &self,
        session_id: SessionId,
        text: &'a str,
        images: &[ImageUpload],
    ) -> Result<&'a str> {
        let text = text.trim();
        if text.is_empty() && images.is_empty() {
            return Err(Error::new(ErrorCode::Invalid, "message is empty"));
        }
        // A picture that cannot be sent is refused now, not when its turn comes.
        decode_uploads(images)?;
        if self.session(session_id)?.kind != SessionKind::Chat {
            return Err(Error::new(ErrorCode::Invalid, "only chats have a queue"));
        }
        Ok(text)
    }

    pub fn queue_remove(&self, session_id: SessionId, id: &str) -> MessageQueue {
        let view = {
            let mut queues = self.queues.lock();
            let Some(state) = queues.get_mut(&session_id) else {
                return empty_view();
            };
            state.items.retain(|item| item.id != id);
            if state.items.is_empty() {
                queues.remove(&session_id);
                empty_view()
            } else {
                state.view()
            }
        };
        self.emit_queue(session_id, view.clone());
        view
    }

    /// Moves a queued message to `to` (0 is the next to go out). A message asked for by name is
    /// first and stays first; a message that is gone, or already where it is asked to be, changes
    /// nothing.
    pub fn queue_move(&self, session_id: SessionId, id: &str, to: usize) -> MessageQueue {
        let view = {
            let mut queues = self.queues.lock();
            let Some(state) = queues.get_mut(&session_id) else {
                return empty_view();
            };
            let locked = usize::from(state.force);
            let from = state.items.iter().position(|item| item.id == id);
            let to = to.clamp(locked, state.items.len().saturating_sub(1));
            let Some(from) = from.filter(|from| *from >= locked && *from != to) else {
                return state.view();
            };
            if let Some(item) = state.items.remove(from) {
                state.items.insert(to, item);
            }
            state.view()
        };
        self.emit_queue(session_id, view.clone());
        view
    }

    pub fn redirect_permission(
        &self,
        session_id: SessionId,
        request_id: PermissionRequestId,
        instruction: &str,
    ) -> Result<()> {
        let instruction = instruction.trim();
        if instruction.is_empty() || self.session(session_id)?.kind != SessionKind::Chat {
            return Err(Error::new(
                ErrorCode::Invalid,
                "a chat instruction is required",
            ));
        }
        {
            // A turn may finish as it is cancelled. Hold dispatch until the instruction is first.
            let _sending = self.sending.lock();
            self.runtime.cancel_permission(&session_id, request_id)?;
            let view = {
                let mut queues = self.queues.lock();
                let state = queues.entry(session_id).or_default();
                state.items.push_front(Entry {
                    id: uuid::Uuid::new_v4().to_string(),
                    text: format!("I declined the last permission request. {instruction}"),
                    images: Vec::new(),
                    human: true,
                    hidden: false,
                });
                state.force = true;
                state.view()
            };
            self.emit_queue(session_id, view);
        }
        if !self.is_working(session_id) {
            self.queue_advance(session_id, true);
        }
        Ok(())
    }

    /// The agent says something it was asked to do is left undone: what is queued must not run on
    /// top of it. The queue is held when the turn that said so ends (at once when no turn is
    /// running) and stays held until the user sends a message or presses Send now.
    pub fn queue_pause(&self, session_id: SessionId, reason: Option<&str>) -> Result<MessageQueue> {
        if self.session(session_id)?.kind != SessionKind::Chat {
            return Err(Error::new(ErrorCode::Invalid, "only chats have a queue"));
        }
        let reason = reason
            .map(|text| text.split_whitespace().collect::<Vec<_>>().join(" "))
            .filter(|text| !text.is_empty())
            .map(|text| text.chars().take(300).collect::<String>());
        let working = self.is_working(session_id);
        let view = {
            let mut queues = self.queues.lock();
            let state = queues.entry(session_id).or_default();
            state.reason = reason;
            if working {
                state.hold = true;
            } else {
                state.paused = true;
            }
            state.view()
        };
        self.emit_queue(session_id, view);
        Ok(self.queue(session_id))
    }

    /// The person stops the queue from going on by itself, or lets it go on again. Held, the
    /// messages wait (also after a /compact or any other turn that ends well) until it is
    /// resumed, a message is sent, or one is sent now. Resuming sends the next message at once
    /// when the agent is free, else when the running turn ends.
    pub fn queue_set_paused(&self, session_id: SessionId, paused: bool) -> Result<MessageQueue> {
        if self.session(session_id)?.kind != SessionKind::Chat {
            return Err(Error::new(ErrorCode::Invalid, "only chats have a queue"));
        }
        if paused {
            let view = {
                let mut queues = self.queues.lock();
                let state = queues.entry(session_id).or_default();
                state.user_hold = true;
                state.view()
            };
            self.emit_queue(session_id, view);
            return Ok(self.queue(session_id));
        }
        let view = {
            let mut queues = self.queues.lock();
            let Some(state) = queues.get_mut(&session_id) else {
                return Ok(empty_view());
            };
            state.user_hold = false;
            state.paused = false;
            state.hold = false;
            state.reason = None;
            state.view()
        };
        self.emit_queue(session_id, view);
        if !self.is_working(session_id) && !self.rate_waits.lock().contains_key(&session_id) {
            self.queue_advance(session_id, true);
        }
        Ok(self.queue(session_id))
    }

    /// Sends one queued message now: the running turn is stopped and this message goes next,
    /// ahead of the rest. With no turn running it simply goes out.
    pub fn queue_send_now(&self, session_id: SessionId, id: &str) -> Result<MessageQueue> {
        self.cancel_rate_wait(session_id);
        let working = self.is_working(session_id);
        let view = {
            let mut queues = self.queues.lock();
            let state = queues
                .get_mut(&session_id)
                .ok_or_else(|| Error::new(ErrorCode::NotFound, "that message is not queued"))?;
            let position = state
                .items
                .iter()
                .position(|item| item.id == id)
                .ok_or_else(|| Error::new(ErrorCode::NotFound, "that message is not queued"))?;
            if let Some(item) = state.items.remove(position) {
                state.items.push_front(item);
            }
            state.force = true;
            state.paused = false;
            state.hold = false;
            state.user_hold = false;
            state.reason = None;
            state.view()
        };
        self.emit_queue(session_id, view);

        if working {
            self.runtime.cancel(&session_id, None)?;
        }
        // Either nothing was running, or the turn ended between the check and the stop and no
        // end is coming to wake the queue.
        if !self.is_working(session_id) {
            self.queue_send_next(session_id)?;
        }
        Ok(self.queue(session_id))
    }

    /// Sends a message at once instead of lining it up: a running turn is stopped and this one
    /// goes next, ahead of the queue. What was queued, paused or held stays that way.
    pub fn enqueue_now(
        &self,
        session_id: SessionId,
        text: &str,
        images: Vec<ImageUpload>,
    ) -> Result<MessageQueue> {
        let text = self.checked_message(session_id, text, &images)?;
        self.send_first(session_id, text, images, true)?;
        Ok(self.queue(session_id))
    }

    /// Stops the running turn and sends `text` next, ahead of the queue, as the app's own message.
    /// Unlike "send now" the queue stays as the person had it: a queue they paused is still paused.
    pub(crate) fn interrupt_and_continue(&self, session_id: SessionId, text: &str) -> Result<()> {
        self.send_first(session_id, text, Vec::new(), false)
    }

    /// Puts a message first, stops the running turn if there is one and sends it, leaving the
    /// rest of the queue as it was.
    fn send_first(
        &self,
        session_id: SessionId,
        text: &str,
        images: Vec<ImageUpload>,
        human: bool,
    ) -> Result<()> {
        let id = uuid::Uuid::new_v4().to_string();
        let view = {
            let mut queues = self.queues.lock();
            let state = queues.entry(session_id).or_default();
            if state.restore.is_none() {
                let held = state.paused || state.hold;
                state.restore = Some((held, state.user_hold, state.reason.clone()));
            }
            state.items.push_front(Entry {
                id: id.clone(),
                text: text.to_string(),
                images,
                human,
                hidden: false,
            });
            state.force = true;
            state.view()
        };
        self.emit_queue(session_id, view);
        if self.is_working(session_id) {
            if let Err(error) = self.runtime.cancel(&session_id, None) {
                let view = {
                    let mut queues = self.queues.lock();
                    queues.get_mut(&session_id).map(|state| {
                        state.items.retain(|item| item.id != id);
                        state.force = false;
                        state.restore = None;
                        state.view()
                    })
                };
                if let Some(view) = view {
                    self.emit_queue(session_id, view);
                }
                return Err(error);
            }
        }
        // Either nothing was running, or the turn ended between the check and the stop and no
        // end is coming to wake the queue.
        if !self.is_working(session_id) {
            self.queue_send_next(session_id)?;
        }
        Ok(())
    }

    /// A chat's turn ended: send the next message, or hold the queue if the turn did not end
    /// well.
    pub(crate) fn queue_advance(&self, session_id: SessionId, ok: bool) {
        if ok && self.rate_waits.lock().contains_key(&session_id) {
            return;
        }
        // A turn that failed or was stopped holds the queue, unless it is an old end that reaches
        // here after another turn has begun (a forced message): that one is running, and its own
        // end decides.
        if !ok && self.is_working(session_id) {
            return;
        }
        {
            let mut queues = self.queues.lock();
            let Some(state) = queues.get_mut(&session_id) else {
                return;
            };
            if state.items.is_empty() {
                queues.remove(&session_id);
                return;
            }
            // The person held the queue: whatever ended, it waits for them.
            if state.user_hold && !state.force {
                return;
            }
            // The agent said something is left undone: the turn that said it ends here, and what
            // was queued waits for the user. A message asked for by name still goes.
            if ok && state.hold && !state.force {
                state.hold = false;
                state.paused = true;
                let view = state.view();
                drop(queues);
                self.emit_queue(session_id, view);
                return;
            }
            if !ok && !state.force {
                if state.paused {
                    return;
                }
                state.paused = true;
                let view = state.view();
                drop(queues);
                self.emit_queue(session_id, view);
                return;
            }
        }
        if let Err(error) = self.queue_send_next(session_id) {
            eprintln!("ataraxia: could not send the next queued message: {error}");
        }
    }

    /// Hands the first message to the agent. On failure the message stays and the queue holds.
    fn queue_send_next(&self, session_id: SessionId) -> Result<()> {
        // What is first in the queue is read, sent and taken out as one step: another caller
        // waits here and then finds the next message (or the agent busy), never the same one.
        let _sending = self.sending.lock();
        let Some(item) = self
            .queues
            .lock()
            .get(&session_id)
            .and_then(|state| state.items.front().cloned())
        else {
            return Ok(());
        };
        match self.dispatch(session_id, &item) {
            Ok(Dispatch::Sent) => {
                let view = {
                    let mut queues = self.queues.lock();
                    let Some(state) = queues.get_mut(&session_id) else {
                        return Ok(());
                    };
                    state.items.retain(|queued| queued.id != item.id);
                    let restore = state.restore.take();
                    state.force = false;
                    state.paused = false;
                    state.hold = false;
                    state.user_hold = false;
                    state.reason = None;
                    if let Some((held, user_hold, reason)) = restore {
                        // Held again when the turn of the message just sent ends.
                        state.paused = held;
                        state.hold = held;
                        state.user_hold = user_hold;
                        state.reason = reason;
                    }
                    if state.items.is_empty() {
                        queues.remove(&session_id);
                        empty_view()
                    } else {
                        state.view()
                    }
                };
                self.emit_queue(session_id, view);
                Ok(())
            }
            Ok(Dispatch::Busy) => Ok(()),
            Err(error) => {
                let view = {
                    let mut queues = self.queues.lock();
                    queues.get_mut(&session_id).map(|state| {
                        state.force = false;
                        state.paused = true;
                        state.view()
                    })
                };
                if let Some(view) = view {
                    self.emit_queue(session_id, view);
                }
                Err(error)
            }
        }
    }

    fn dispatch(&self, session_id: SessionId, item: &Entry) -> Result<Dispatch> {
        // Marking the turn start while another turn runs would blur what each one changed.
        if self.is_working(session_id) {
            return Ok(Dispatch::Busy);
        }
        self.turn_started(session_id);
        if item.human {
            self.checks_person_spoke(session_id);
        }
        let sent = if item.human {
            self.checklist_developer_spoke(session_id);
            self.runtime
                .prompt_with_images(&session_id, &item.text, item.images.clone())
        } else if item.hidden {
            self.runtime.prompt_hidden(&session_id, &item.text)
        } else {
            self.runtime.prompt(&session_id, &item.text)
        };
        match sent {
            Ok(_) => Ok(Dispatch::Sent),
            Err(error) if error.message.contains("already running") => Ok(Dispatch::Busy),
            Err(error) => Err(error),
        }
    }

    pub(crate) fn is_working(&self, session_id: SessionId) -> bool {
        matches!(
            self.runtime.status(&session_id),
            Ok(SessionStatus::Working | SessionStatus::WaitingPermission)
        )
    }

    fn emit_queue(&self, session_id: SessionId, queue: MessageQueue) {
        self.sink
            .emit_insight(InsightEvent::Queue { session_id, queue });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_later_view_of_a_queue_has_a_higher_revision() {
        let mut state = QueueState::default();
        state.items.push_back(Entry {
            id: "1".into(),
            text: "next".into(),
            images: Vec::new(),
            human: true,
            hidden: false,
        });
        let queued = state.view();
        // The message went out: the empty queue that follows must win over the copy above,
        // whichever reaches the window last.
        let sent = empty_view();
        let read_again = state.view();
        assert!(queued.revision > 0);
        assert!(sent.revision > queued.revision);
        assert!(read_again.revision > sent.revision);
    }

    #[test]
    fn a_message_for_the_agent_alone_is_not_in_the_view_of_the_queue() {
        let mut state = QueueState::default();
        for (id, hidden) in [("1", true), ("2", false)] {
            state.items.push_back(Entry {
                id: id.into(),
                text: id.into(),
                images: Vec::new(),
                human: !hidden,
                hidden,
            });
        }
        let ids: Vec<String> = state.view().items.into_iter().map(|item| item.id).collect();
        assert_eq!(ids, ["2"]);
    }
}
