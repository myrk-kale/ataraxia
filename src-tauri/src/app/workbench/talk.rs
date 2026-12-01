//! What the agents say to each other, and how an agent that is not working finds out that
//! something is for it.

use serde_json::{Value, json};
use uuid::Uuid;

use super::{
    Board, Seat, anchor_arg, blank_entry, clip, invalid, paths_arg, plain, short, str_arg,
};
use crate::app::engine::Engine;
use crate::domain::ids::SessionId;
use crate::domain::time::{minutes_since, now_rfc3339};
use crate::domain::workbench::{
    MAX_TEXT, MAX_WHY, POSTS_PER_MINUTE, clean_optional, clean_text, clean_topic, same_topic,
};
use crate::domain::{EntryKind, EntryState, Result, Role, WorkbenchEntry};

/// Said to a worker whose turn ended with nothing on the board since it was given work.
const NUDGE: &str = "\
[Workbench] Your turn ended and you have posted nothing to the workbench since you were given work. If your part is finished, commit it on your branch and post kind=done with the branch and the commit. If someone asked you something, answer it with workbench_post. If you are blocked, ask the manager with `to: manager`.";

impl Engine {
    pub fn workbench_post_by(&self, session_id: SessionId, args: &Value) -> Result<Value> {
        let (board, stored, reply) = {
            let _write = self.workbench.write.lock();
            let (board, index) = self.seated(session_id)?;
            let me = &board.seats[index];
            let now = now_rfc3339()?;

            let kind = match str_arg(args, "kind").and_then(EntryKind::parse) {
                Some(
                    kind @ (EntryKind::Decision
                    | EntryKind::Question
                    | EntryKind::Done
                    | EntryKind::Note),
                ) => kind,
                _ => {
                    return Err(invalid(
                        "`kind` is decision, question, done or note (the manager gives work with workbench_spawn)",
                    ));
                }
            };
            if kind == EntryKind::Done && me.is_manager() {
                return Err(invalid(
                    "the manager does not post `done`: it reports to the developer in its own chat",
                ));
            }
            let recent = board
                .entries
                .iter()
                .filter(|entry| entry.written_by(session_id))
                .filter(|entry| minutes_since(&entry.created_at).is_some_and(|age| age <= 0))
                .count();
            if recent >= POSTS_PER_MINUTE {
                return Err(invalid(
                    "too many posts in a minute: wait, and say it in fewer, shorter entries",
                ));
            }

            let text = clean_text(
                str_arg(args, "text").ok_or_else(|| invalid("`text` is required"))?,
                MAX_TEXT,
                "text",
            )?;
            let why = clean_optional(str_arg(args, "why"), MAX_WHY, "why")?;
            let mut topic = str_arg(args, "topic")
                .map(clean_topic)
                .transpose()?
                .flatten();
            let paths = paths_arg(args)?;
            let anchor = anchor_arg(args)?;
            let to = str_arg(args, "to")
                .filter(|to| !to.trim().is_empty() && !to.trim().eq_ignore_ascii_case("everyone"))
                .map(|to| board.addressee(to, session_id))
                .transpose()?;
            let replied = str_arg(args, "reply_to")
                .filter(|reference| !reference.trim().is_empty())
                .map(|reference| board.find(reference))
                .transpose()?;
            if let Some(replied) = replied {
                topic = topic.or_else(|| replied.topic.clone());
            }

            let mut entry = blank_entry(board.crew.id, Some(me), kind, text)?;
            entry.why = why;
            entry.topic = topic.clone();
            entry.paths = paths;
            entry.anchor = anchor;
            entry.to = to;
            entry.reply_to = replied.map(|replied| replied.id.clone());
            // An answer is for whoever asked.
            if let Some(replied) = replied
                && entry.to.is_none()
                && let Some(asker) = replied.author
                && asker != session_id
            {
                entry.to = Some(asker.0.to_string());
            }

            let mut standing: Option<&WorkbenchEntry> = None;
            if kind == EntryKind::Decision {
                let topic = topic.as_deref().ok_or_else(|| {
                    invalid("a decision needs a `topic`: a short key such as type:UserDTO or route:/users")
                })?;
                let on_topic = |older: &&WorkbenchEntry| {
                    older.kind == EntryKind::Decision
                        && older.topic.as_deref().is_some_and(|t| same_topic(t, topic))
                };
                if me.is_manager() {
                    // The manager's word settles the topic: what stood, and what was proposed
                    // against it, gives way.
                    for older in board.entries.iter().filter(on_topic).filter(|older| {
                        matches!(older.state, EntryState::Active | EntryState::Contested)
                    }) {
                        self.set_state(older, EntryState::Superseded, &now)?;
                    }
                } else {
                    match board.standing(topic) {
                        Some(found) if found.written_by(session_id) => {
                            self.set_state(found, EntryState::Superseded, &now)?;
                        }
                        Some(found) => {
                            entry.state = EntryState::Contested;
                            standing = Some(found);
                            // A new proposal replaces this agent's older one on the same topic.
                            for older in board.entries.iter().filter(on_topic).filter(|older| {
                                older.written_by(session_id) && older.state == EntryState::Contested
                            }) {
                                self.set_state(older, EntryState::Superseded, &now)?;
                            }
                        }
                        None => {}
                    }
                }
            }
            // An answer settles the question it answers (not an answer by the one who asked).
            if let Some(replied) = replied
                && replied.kind == EntryKind::Question
                && replied.state == EntryState::Active
                && !replied.written_by(session_id)
            {
                self.set_state(replied, EntryState::Answered, &now)?;
            }

            let stored = self.db.workbench_entry_add(&entry)?;
            let mut reply = json!({
                "posted": true,
                "id": short(&stored.id),
                "kind": stored.kind.as_str(),
                "state": stored.state.as_str(),
            });
            if let Some(found) = standing {
                reply["standing"] = json!(board.line(found));
                reply["advice"] = json!(
                    "Recorded as a proposal. The decision on this topic stands until the manager settles it: follow it, or ask its author with workbench_post kind=question."
                );
            }
            if let Some(news) = self.news_for_reply(&board, me) {
                reply["news"] = json!(news);
            }
            (board, stored, reply)
        };
        self.emit_workbench(&board.crew);
        self.after_post(&board, &stored);
        Ok(reply)
    }

    fn set_state(&self, entry: &WorkbenchEntry, state: EntryState, now: &str) -> Result<()> {
        let mut changed = entry.clone();
        changed.state = state;
        changed.updated_at = now.to_string();
        self.db.workbench_entry_update(&changed)
    }

    /// Whoever an entry is for, and the manager when a worker has finished or two disagree, is
    /// asked to go and read it, if they are not working: the ones that are will find it on their
    /// own.
    fn after_post(&self, board: &Board, entry: &WorkbenchEntry) {
        let mut recipients: Vec<SessionId> = entry
            .to
            .as_deref()
            .and_then(|to| Uuid::parse_str(to).ok())
            .map(SessionId)
            .into_iter()
            .collect();
        if (entry.kind == EntryKind::Done || entry.state == EntryState::Contested)
            && let Some(manager) = board.manager()
        {
            recipients.push(manager.session.id);
        }
        recipients.retain(|id| Some(*id) != entry.author);
        recipients.dedup();
        for recipient in recipients {
            self.wake(recipient);
        }
    }

    /// Sends an agent that is not working a short message that there is something for it, when
    /// there is something it has not been handed. What there is goes in front of that message (see
    /// `workbench_preface`). An agent that is working finds it on its own, and when its turn ends
    /// (see `workbench_turn_finished`).
    pub(super) fn wake(&self, session_id: SessionId) {
        if self.is_working(session_id) {
            return;
        }
        let Ok((board, index)) = self.seated(session_id) else {
            return;
        };
        let me = &board.seats[index];
        let waiting = board.waiting_for(me);
        let Some(newest) = waiting.iter().map(|entry| entry.seq).max() else {
            return;
        };
        {
            let mut woken = self.workbench.woken.lock();
            if woken.get(&session_id).is_some_and(|seq| *seq >= newest) {
                return;
            }
            woken.insert(session_id, newest);
        }
        let text = wake_text(&board, me, &waiting);
        if let Err(error) = self.enqueue(session_id, &text, Vec::new()) {
            eprintln!("ataraxia: could not wake {}: {error}", me.label);
            self.workbench.woken.lock().remove(&session_id);
        }
    }

    /// A chat's turn ended: the news that came while it worked reaches it now, and a worker that
    /// said nothing is asked once to say where it stands.
    pub(crate) fn workbench_turn_finished(&self, session_id: SessionId, ok: bool) {
        let Some(role) = self.workbench_role(session_id) else {
            return;
        };
        // What is for it first: a worker that is told something has something to do, and is not
        // asked where it stands until that turn ends too.
        self.wake(session_id);
        if ok && role == Role::Worker {
            self.nudge_silent(session_id);
        }
    }

    /// A worker whose turn ended with nothing posted since it was given work is asked, once, to
    /// say where it stands: a worker that forgot to report would leave the manager waiting for
    /// ever. A worker that ended on a question to the developer is left alone.
    fn nudge_silent(&self, worker: SessionId) {
        if self.is_working(worker) {
            return;
        }
        let Ok((board, _)) = self.seated(worker) else {
            return;
        };
        // The last thing that gave it work: its task, or something written to it.
        let marker = board
            .entries
            .iter()
            .filter(|entry| !entry.by_app() && !entry.written_by(worker) && entry.is_for(worker))
            .map(|entry| entry.seq)
            .max()
            .unwrap_or(0);
        if board
            .entries
            .iter()
            .any(|entry| entry.written_by(worker) && entry.seq > marker)
        {
            return;
        }
        if self.last_answer(&worker).is_some_and(|answer| {
            let answer = answer.trim_end();
            answer.ends_with('?') || answer.ends_with('？')
        }) {
            return;
        }
        {
            let mut nudged = self.workbench.nudged.lock();
            if nudged.get(&worker).is_some_and(|seq| *seq >= marker) {
                return;
            }
            nudged.insert(worker, marker);
        }
        if let Err(error) = self.enqueue(worker, NUDGE, Vec::new()) {
            eprintln!("ataraxia: could not ask a worker where it stands: {error}");
        }
    }
}

/// The message that wakes an agent: short, since the news itself goes in front of it.
fn wake_text(board: &Board, me: &Seat, waiting: &[&WorkbenchEntry]) -> String {
    if me.is_manager() && board.all_reported() {
        return "[Workbench] Every worker has reported done. Join their work now: merge their branches into your checkout one at a time, resolve the conflicts, run the project's checks, then report to the developer.".to_string();
    }
    let mut names: Vec<String> = Vec::new();
    for entry in waiting {
        let name = plain(&board.author_of(entry));
        if !names.contains(&name) {
            names.push(name);
        }
    }
    let what = if me.is_manager()
        && waiting
            .iter()
            .any(|entry| entry.state == EntryState::Contested)
    {
        "disagreements for you to settle"
    } else if waiting.iter().all(|entry| entry.kind == EntryKind::Done) {
        "a report of finished work"
    } else {
        "something for you"
    };
    format!(
        "[Workbench] On the workbench, from {}: {what}.",
        clip(&names.join(", "), 120)
    )
}
