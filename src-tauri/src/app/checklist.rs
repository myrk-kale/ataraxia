//! The checklist an agent keeps for its chat, and the reminder that goes with it.
//!
//! The agent writes the whole list through the `checklist_write` tool (what the developer asked
//! and the steps it will take). When a turn of the chat ends and items are still open, Ataraxia
//! tells the agent so with a message the developer is not shown, so a model that stops early
//! carries on without anybody having to say "continue". It is only a nudge: an item that needs
//! the developer is marked blocked, one that is no longer needed is dropped, and neither is
//! pressed again.

use std::collections::{HashMap, HashSet};
use std::hash::{Hash, Hasher};

use parking_lot::Mutex;
use serde_json::Value;

use super::engine::Engine;
use crate::domain::ids::SessionId;
use crate::domain::{
    ChecklistItem, ChecklistOrigin, ChecklistStatus, Error, ErrorCode, Result, Role,
};
use crate::ports::Database;

/// Items a chat's checklist holds.
pub const MAX_ITEMS: usize = 40;
/// Characters of an item's text.
pub const MAX_TEXT: usize = 200;
/// Characters of an item's id.
const MAX_ID: usize = 32;
/// Reminders in a row while the checklist stays as it was, after which the agent is left alone.
const MAX_REMINDERS: u32 = 3;
/// Items a reminder lists; the rest are counted.
const LISTED: usize = 12;
/// Characters of an item's text in a reminder.
const CLIPPED: usize = 140;

/// What the engine remembers about the reminders of each chat.
#[derive(Default)]
pub(crate) struct State {
    guards: Mutex<HashMap<SessionId, Guard>>,
}

#[derive(Default)]
struct Guard {
    /// The checklist the last reminder was about.
    seen: u64,
    /// Reminders sent in a row about that checklist.
    sent: u32,
    /// The developer stopped the chat: no reminder until they write again. A turn that failed on
    /// its own (a usage limit, say) is not a stop: the continuation that follows it is reminded.
    silenced: bool,
}

impl Guard {
    /// Whether another reminder may go about the checklist whose fingerprint is `seen`, counting it.
    /// A checklist that changed since the last reminder starts the count again.
    fn allows(&mut self, seen: u64) -> bool {
        if self.silenced {
            return false;
        }
        if self.seen != seen {
            self.seen = seen;
            self.sent = 0;
        }
        if self.sent >= MAX_REMINDERS {
            return false;
        }
        self.sent += 1;
        true
    }
}

fn key(session_id: SessionId) -> String {
    format!("checklist:{}", session_id.0)
}

/// The chat's checklist.
pub(crate) fn read(db: &dyn Database, session_id: SessionId) -> Result<Vec<ChecklistItem>> {
    let Some(raw) = db.get_preference(&key(session_id))? else {
        return Ok(Vec::new());
    };
    Ok(serde_json::from_str(&raw).unwrap_or_default())
}

/// Replaces the chat's checklist with the `items` the agent sent, and returns what was stored.
pub(crate) fn write(
    db: &dyn Database,
    session_id: SessionId,
    items: &Value,
) -> Result<Vec<ChecklistItem>> {
    let items = parse(items)?;
    let raw = serde_json::to_string(&items)
        .map_err(|error| Error::new(ErrorCode::Io, error.to_string()))?;
    db.set_preference(&key(session_id), &raw)?;
    Ok(items)
}

fn invalid(message: impl Into<String>) -> Error {
    Error::new(ErrorCode::Invalid, message)
}

/// Checks the list an agent sent. An item with no id is given one, no status means pending and no
/// origin means a step of the agent's plan.
fn parse(items: &Value) -> Result<Vec<ChecklistItem>> {
    let list = items
        .as_array()
        .ok_or_else(|| invalid("`items` is a list of {text, status, origin} objects"))?;
    if list.len() > MAX_ITEMS {
        return Err(invalid(format!(
            "at most {MAX_ITEMS} items: merge or drop some"
        )));
    }
    let mut taken: HashSet<String> = HashSet::new();
    for item in list {
        if let Some(id) = item.get("id").and_then(Value::as_str) {
            let id = id.trim();
            if id.is_empty() || id.chars().count() > MAX_ID {
                return Err(invalid(format!("an item id has 1 to {MAX_ID} characters")));
            }
            if !taken.insert(id.to_string()) {
                return Err(invalid(format!("two items have the id {id}")));
            }
        }
    }
    let mut next = 1;
    let mut parsed = Vec::with_capacity(list.len());
    for item in list {
        let text = item
            .get("text")
            .and_then(Value::as_str)
            .map(|text| text.split_whitespace().collect::<Vec<_>>().join(" "))
            .filter(|text| !text.is_empty())
            .ok_or_else(|| invalid("every item needs a `text`"))?;
        if text.chars().count() > MAX_TEXT {
            return Err(invalid(format!(
                "an item's text is one line of at most {MAX_TEXT} characters: shorten it"
            )));
        }
        let status = match item.get("status").and_then(Value::as_str) {
            None => ChecklistStatus::Pending,
            Some("pending") => ChecklistStatus::Pending,
            Some("in_progress") => ChecklistStatus::InProgress,
            Some("done") => ChecklistStatus::Done,
            Some("blocked") => ChecklistStatus::Blocked,
            Some("dropped") => ChecklistStatus::Dropped,
            Some(other) => {
                return Err(invalid(format!(
                    "status {other} is none of pending, in_progress, done, blocked, dropped"
                )));
            }
        };
        let origin = match item.get("origin").and_then(Value::as_str) {
            None | Some("plan") => ChecklistOrigin::Plan,
            Some("developer") => ChecklistOrigin::Developer,
            Some(other) => {
                return Err(invalid(format!(
                    "origin {other} is neither developer nor plan"
                )));
            }
        };
        let id = match item.get("id").and_then(Value::as_str) {
            Some(id) => id.trim().to_string(),
            None => loop {
                let id = format!("c{next}");
                next += 1;
                if taken.insert(id.clone()) {
                    break id;
                }
            },
        };
        parsed.push(ChecklistItem {
            id,
            text,
            status,
            origin,
        });
    }
    Ok(parsed)
}

/// How many items the agent still has to do.
pub fn open_count(items: &[ChecklistItem]) -> usize {
    items.iter().filter(|item| item.status.is_open()).count()
}

fn fingerprint(items: &[ChecklistItem]) -> u64 {
    let mut hasher = std::hash::DefaultHasher::new();
    items.hash(&mut hasher);
    hasher.finish()
}

fn clip(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let kept: String = text.chars().take(max.saturating_sub(1)).collect();
    format!("{}…", kept.trim_end())
}

fn reminder_text(items: &[ChecklistItem]) -> String {
    let open: Vec<&ChecklistItem> = items.iter().filter(|item| item.status.is_open()).collect();
    let mut text = String::from("[Checklist] Items are still open:\n");
    for item in open.iter().take(LISTED) {
        text.push_str(&format!(
            "- {} ({}): {}\n",
            item.id,
            item.status.as_str(),
            clip(&item.text, CLIPPED)
        ));
    }
    if open.len() > LISTED {
        text.push_str(&format!("- and {} more\n", open.len() - LISTED));
    }
    text.push_str("Continue with them now. If one needs the developer, mark it blocked with checklist_write and ask them. If one is no longer needed, mark it dropped. If everything is done, update the checklist.");
    text
}

/// Whether the agent's last answer is a question to the developer: it waits for them.
fn asks(answer: &str) -> bool {
    let answer = answer.trim_end();
    answer.ends_with('?') || answer.ends_with('？')
}

impl Engine {
    /// The chat's checklist, as its agent keeps it.
    pub fn checklist(&self, session_id: SessionId) -> Vec<ChecklistItem> {
        read(self.db.as_ref(), session_id).unwrap_or_default()
    }

    /// The developer wrote to the chat: the agent is reminded again from here on.
    pub(crate) fn checklist_developer_spoke(&self, session_id: SessionId) {
        self.checklist.guards.lock().remove(&session_id);
    }

    /// The developer stopped the chat (or its manager, which stops it too): what it left open
    /// waits for them.
    pub(crate) fn checklist_stopped(&self, session_id: SessionId) {
        self.checklist
            .guards
            .lock()
            .entry(session_id)
            .or_default()
            .silenced = true;
    }

    /// A turn of the chat ended: when the agent left items open and nothing says it is waiting for
    /// somebody, it is told so, without the developer seeing it.
    pub(crate) fn checklist_turn_finished(&self, session_id: SessionId, ok: bool) {
        if !ok {
            return;
        }
        if self.is_working(session_id)
            || !self.queue_is_clear(session_id)
            || self.rate_waits.lock().contains_key(&session_id)
        {
            return;
        }
        let items = self.checklist(session_id);
        if open_count(&items) == 0 {
            return;
        }
        // An agent that ended on a question is waiting for the developer.
        if self
            .last_answer(&session_id)
            .is_some_and(|answer| asks(&answer))
        {
            return;
        }
        // The manager of a run is woken when its workers finish: it has nothing to continue yet.
        if self.workbench_role(session_id) == Some(Role::Manager)
            && self.workers_working(session_id)
        {
            return;
        }
        {
            let mut guards = self.checklist.guards.lock();
            if !guards
                .entry(session_id)
                .or_default()
                .allows(fingerprint(&items))
            {
                return;
            }
        }
        if let Err(error) = self.enqueue_hidden_notice(session_id, &reminder_text(&items)) {
            eprintln!("ataraxia: could not remind an agent of its checklist: {error}");
        }
    }

    /// Whether any worker of the run this chat manages is working.
    fn workers_working(&self, manager: SessionId) -> bool {
        let Ok(Some(member)) = self.db.workbench_member(manager) else {
            return false;
        };
        self.db
            .workbench_members(member.crew_id)
            .unwrap_or_default()
            .iter()
            .any(|member| member.role == Role::Worker && self.is_working(member.session_id))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn parsed(items: Value) -> Result<Vec<ChecklistItem>> {
        parse(&items)
    }

    #[test]
    fn items_without_an_id_get_one_that_no_other_item_has() {
        let items = parsed(json!([
            { "text": "first" },
            { "id": "c1", "text": "second", "status": "done", "origin": "developer" },
            { "text": "third" }
        ]))
        .unwrap();
        let ids: Vec<&str> = items.iter().map(|item| item.id.as_str()).collect();
        assert_eq!(ids, ["c2", "c1", "c3"]);
        assert_eq!(items[0].status, ChecklistStatus::Pending);
        assert_eq!(items[0].origin, ChecklistOrigin::Plan);
        assert_eq!(items[1].origin, ChecklistOrigin::Developer);
    }

    #[test]
    fn a_list_that_breaks_a_limit_is_refused() {
        let too_many: Vec<Value> = (0..=MAX_ITEMS).map(|_| json!({ "text": "x" })).collect();
        assert!(parsed(Value::Array(too_many)).is_err());
        let enough: Vec<Value> = (0..MAX_ITEMS).map(|_| json!({ "text": "x" })).collect();
        assert_eq!(parsed(Value::Array(enough)).unwrap().len(), MAX_ITEMS);

        assert!(parsed(json!([{ "text": "x".repeat(MAX_TEXT + 1) }])).is_err());
        assert!(parsed(json!([{ "text": "x".repeat(MAX_TEXT) }])).is_ok());
        assert!(parsed(json!([{ "text": "  " }])).is_err());
        assert!(parsed(json!([{ "status": "done" }])).is_err());
        assert!(parsed(json!([{ "text": "x", "status": "finished" }])).is_err());
        assert!(parsed(json!([{ "text": "x", "origin": "model" }])).is_err());
        assert!(parsed(json!([{ "id": "a", "text": "x" }, { "id": "a", "text": "y" }])).is_err());
        assert!(parsed(json!("not a list")).is_err());
    }

    #[test]
    fn the_text_of_an_item_is_one_line() {
        let items = parsed(json!([{ "text": "fix\n  the   build" }])).unwrap();
        assert_eq!(items[0].text, "fix the build");
    }

    #[test]
    fn only_pending_and_in_progress_items_are_open() {
        let items = parsed(json!([
            { "text": "a", "status": "pending" },
            { "text": "b", "status": "in_progress" },
            { "text": "c", "status": "done" },
            { "text": "d", "status": "blocked" },
            { "text": "e", "status": "dropped" }
        ]))
        .unwrap();
        assert_eq!(open_count(&items), 2);
        let text = reminder_text(&items);
        assert!(text.starts_with("[Checklist]"));
        assert!(text.contains("c1 (pending): a") && text.contains("c2 (in_progress): b"));
        assert!(!text.contains(": c") && !text.contains(": d"));
    }

    #[test]
    fn three_reminders_in_a_row_about_the_same_list_are_the_most() {
        let mut guard = Guard::default();
        assert!(guard.allows(7) && guard.allows(7) && guard.allows(7));
        assert!(!guard.allows(7), "the fourth is held back");
        assert!(guard.allows(8), "a list that changed is a new start");
        guard.silenced = true;
        assert!(
            !guard.allows(9),
            "a stopped turn silences until the developer writes"
        );
    }

    #[test]
    fn a_question_is_a_wait_for_the_developer() {
        assert!(asks("Which one do you want?\n"));
        assert!(asks("Qual delas？"));
        assert!(!asks("Done with the first step."));
    }
}
