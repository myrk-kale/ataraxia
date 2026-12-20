//! The workbench: where a run of agents working side by side says what it decided, asks and
//! finished, and where the developer follows it.
//!
//! The developer picks the Multitask mode in a chat, and that chat becomes the manager of a run. It splits
//! the request and creates workers with `workbench_spawn`: each is a chat of its own, in a worktree
//! made with `git parhel`, and all of them work at the same time. They do not wait for one another.
//! They tell each other what they decided, ask and finished with `workbench_post`, and the app
//! wakes an agent that is not working when something is for it. The app also watches what each
//! worktree really changed, so two agents on the same lines show up without anybody reporting it.
//! The developer reads all of it as a chat and does not write to it: they speak to the manager.
//!
//! An agent works in turns and may not look at the board for a long time, so the app puts a short
//! digest in front of each message sent to a chat on a run, and every tool answers with what is
//! new.

mod cleanup;
mod crew;
mod pick;
mod talk;
mod tell;
mod view;
mod watch;

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, OnceLock, Weak};
use std::time::Instant;

use parking_lot::Mutex;
use serde_json::Value;
use uuid::Uuid;

use super::engine::Engine;
use crate::domain::ids::{CrewId, SessionId};
use crate::domain::time::now_rfc3339;
use crate::domain::workbench::{MAX_TOPIC, TO_MANAGER, clean_anchor, clean_paths, same_topic};
use crate::domain::{
    Anchor, ChatSession, Crew, EntryKind, EntryState, Error, ErrorCode, InsightEvent, Result, Role,
    SessionKind, WorkbenchEntry, WorkbenchMember,
};
use crate::ports::{PromptPreface, Worktrees};

pub use cleanup::{Cleanup, Fate, WorkerFate};
pub use crew::MultitaskState;
pub use view::{
    CrewDetail, CrewState, CrewSummary, EntryView, MemberView, RosterEntry, WorkbenchView,
};
pub use watch::{FileRow, Severity, Toucher};

use watch::Activity;

/// Entries sent to the window.
const FEED: usize = 600;
/// What an agent is told in one go, at most.
const DIGEST_CHARS: usize = 3_500;
const NEWS_LINES: usize = 10;
const LINE_CHARS: usize = 220;

#[derive(Default)]
pub(crate) struct State {
    /// Held across a read-then-write (a decision looks at what stands, then settles it).
    pub(super) write: Mutex<()>,
    /// Held while a worker is made: its worktree takes seconds, and two made at once would crowd git.
    pub(super) spawning: Mutex<()>,
    /// What each worktree last showed, for a few seconds.
    pub(super) activity: Mutex<HashMap<SessionId, (Instant, Arc<Activity>)>>,
    /// The newest entry an agent was woken for: it is not woken twice for the same news.
    pub(super) woken: Mutex<HashMap<SessionId, i64>>,
    /// The entry after which a worker was told it had said nothing: told once.
    pub(super) nudged: Mutex<HashMap<SessionId, i64>>,
    /// Managers that spawned or cleaned up since their last turn ended: they used their workers.
    pub(super) delegated: Mutex<HashSet<SessionId>>,
    /// How many times a manager was told, with nobody spawned in between, to hand the work to
    /// workers; per run.
    pub(super) reminded: Mutex<HashMap<CrewId, u8>>,
    /// Runs whose manager was told once that implementation belongs to the workers.
    pub(super) reminded_files: Mutex<HashSet<CrewId>>,
    /// The guide page the briefings point at.
    pub(super) guide: OnceLock<PathBuf>,
    /// Makes the workers' worktrees.
    pub(super) worktrees: OnceLock<Arc<dyn Worktrees>>,
}

fn invalid(message: impl Into<String>) -> Error {
    Error::new(ErrorCode::Invalid, message)
}

fn short(id: &str) -> &str {
    &id[..id.len().min(8)]
}

fn clip(text: &str, max: usize) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= max {
        return flat;
    }
    let mut cut: String = flat.chars().take(max.saturating_sub(1)).collect();
    cut.push('…');
    cut
}

/// What an agent wrote, as another agent is shown it: without square brackets, so it cannot pose
/// as one of the markers of a digest.
fn plain(text: &str) -> String {
    text.replace('[', "(").replace(']', ")")
}

// ---------------------------------------------------------------- the board, read once

#[derive(Debug, Clone)]
struct Seat {
    session: ChatSession,
    member: WorkbenchMember,
    /// The chat's title, made unique among the run.
    label: String,
}

impl Seat {
    fn is_manager(&self) -> bool {
        self.member.role == Role::Manager
    }
}

struct Board {
    crew: Crew,
    entries: Vec<WorkbenchEntry>,
    seats: Vec<Seat>,
}

impl Board {
    fn seat(&self, session: SessionId) -> Option<&Seat> {
        self.seats.iter().find(|seat| seat.session.id == session)
    }

    fn manager(&self) -> Option<&Seat> {
        self.seats.iter().find(|seat| seat.is_manager())
    }

    fn workers(&self) -> impl Iterator<Item = &Seat> {
        self.seats.iter().filter(|seat| !seat.is_manager())
    }

    fn name_of(&self, session: SessionId) -> String {
        self.seat(session)
            .map_or_else(|| "another chat".to_string(), |seat| seat.label.clone())
    }

    fn author_of(&self, entry: &WorkbenchEntry) -> String {
        match entry.author {
            None => "Ataraxia".to_string(),
            Some(id) => self
                .seat(id)
                .map_or_else(|| entry.author_label.clone(), |seat| seat.label.clone()),
        }
    }

    fn to_label(&self, entry: &WorkbenchEntry) -> Option<String> {
        let id = Uuid::parse_str(entry.to.as_deref()?).ok().map(SessionId)?;
        Some(self.name_of(id))
    }

    fn newest_seq(&self) -> i64 {
        self.entries
            .iter()
            .map(|entry| entry.seq)
            .max()
            .unwrap_or(0)
    }

    /// An entry by its id, or by the start of it (four characters or more, a leading `#` allowed).
    fn find(&self, reference: &str) -> Result<&WorkbenchEntry> {
        let wanted = reference.trim().trim_start_matches('#').to_lowercase();
        if wanted.len() < 4 {
            return Err(invalid(
                "name an entry by its id (at least four characters)",
            ));
        }
        let mut matches = self
            .entries
            .iter()
            .filter(|entry| entry.id.to_lowercase().starts_with(&wanted));
        let first = matches
            .next()
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "no such entry on the workbench"))?;
        if matches.next().is_some() {
            return Err(invalid(
                "that id matches more than one entry: give more of it",
            ));
        }
        Ok(first)
    }

    /// The decision that stands on a topic: the newest.
    fn standing(&self, topic: &str) -> Option<&WorkbenchEntry> {
        self.entries.iter().rev().find(|entry| {
            entry.stands() && entry.topic.as_deref().is_some_and(|t| same_topic(t, topic))
        })
    }

    /// Who the agent means by a name: `manager`, a chat's label, its id, or a unique part of its
    /// label.
    fn addressee(&self, wanted: &str, me: SessionId) -> Result<String> {
        let wanted = wanted.trim();
        let others: Vec<&Seat> = self
            .seats
            .iter()
            .filter(|seat| seat.session.id != me)
            .collect();
        if wanted.eq_ignore_ascii_case(TO_MANAGER) || wanted.eq_ignore_ascii_case("the manager") {
            return match self.manager() {
                Some(manager) if manager.session.id != me => Ok(manager.session.id.0.to_string()),
                Some(_) => Err(invalid("you are the manager")),
                None => Err(invalid("this run has no manager")),
            };
        }
        // The developer is reached through the manager: they do not read the board to answer it.
        if wanted.eq_ignore_ascii_case("developer") || wanted.eq_ignore_ascii_case("the developer")
        {
            return Err(invalid(
                "the developer does not write on the workbench: ask the manager (`to: manager`), who talks to them",
            ));
        }
        let lower = wanted.to_lowercase();
        let pick = |matching: Vec<&Seat>| -> Option<String> {
            (matching.len() == 1).then(|| matching[0].session.id.0.to_string())
        };
        let exact: Vec<&Seat> = others
            .iter()
            .copied()
            .filter(|seat| {
                seat.label.to_lowercase() == lower || seat.session.id.0.to_string() == lower
            })
            .collect();
        if let Some(found) = pick(exact) {
            return Ok(found);
        }
        let part: Vec<&Seat> = others
            .iter()
            .copied()
            .filter(|seat| seat.label.to_lowercase().contains(&lower))
            .collect();
        if let Some(found) = pick(part) {
            return Ok(found);
        }
        let names: Vec<String> = others
            .iter()
            .map(|seat| format!("\"{}\"", seat.label))
            .collect();
        Err(invalid(format!(
            "`to` is `manager` or the name of another agent of this run ({})",
            if names.is_empty() {
                "nobody else is on it yet".to_string()
            } else {
                names.join(", ")
            }
        )))
    }

    /// One entry as a line of a digest.
    fn line(&self, entry: &WorkbenchEntry) -> String {
        let kind = match entry.kind {
            EntryKind::Note if entry.reply_to.is_some() => "answer",
            other => other.as_str(),
        };
        let said = |text: &str, max: usize| clip(&plain(text), max);
        let mut out = format!("- [{kind}]");
        if let Some(topic) = &entry.topic {
            out.push_str(&format!(" {}", said(topic, MAX_TOPIC)));
        }
        out.push_str(&format!(" · {}", plain(&self.author_of(entry))));
        out.push_str(&format!(": {}", said(&entry.text, LINE_CHARS)));
        if let Some(why) = &entry.why {
            out.push_str(&format!(" (why: {})", said(why, 120)));
        }
        if let Some(anchor) = &entry.anchor {
            out.push_str(&format!(" @ {}", said(&anchor_text(anchor), 200)));
        } else if !entry.paths.is_empty() {
            out.push_str(&format!(" @ {}", said(&entry.paths.join(", "), 200)));
        }
        if entry.kind == EntryKind::Question {
            out.push_str(&format!(" [answer with reply_to #{}]", short(&entry.id)));
        }
        out
    }

    /// What is new to an agent: posted since it was last handed the board, not its own, and
    /// something to act on.
    fn news(&self, me: &Seat) -> Vec<&WorkbenchEntry> {
        let id = me.session.id;
        let mut items: Vec<&WorkbenchEntry> = self
            .entries
            .iter()
            .filter(|entry| entry.seq > me.member.cursor && !entry.written_by(id))
            .filter(|entry| {
                let for_me = entry.to.is_none() || entry.is_for(id);
                match entry.kind {
                    // The first message of a worker is its task, and the app's lines are for the
                    // developer.
                    EntryKind::Assign | EntryKind::Event => false,
                    EntryKind::Decision | EntryKind::Done => entry.state == EntryState::Active,
                    EntryKind::Question | EntryKind::Note => {
                        entry.state == EntryState::Active && for_me
                    }
                }
            })
            .collect();
        // What is for this agent comes first, then what binds, then the rest.
        items.sort_by_key(|entry| {
            let rank = match entry.kind {
                EntryKind::Question if entry.is_for(id) => 0,
                EntryKind::Note if entry.is_for(id) => 1,
                EntryKind::Done => 2,
                EntryKind::Decision => 3,
                EntryKind::Question => 4,
                _ => 5,
            };
            (rank, entry.seq)
        });
        items
    }

    /// What an agent that is not working has to be told about now: what was written to it that it
    /// has not been handed, and, for the manager, what the workers finished and what they disagree
    /// on.
    fn waiting_for(&self, me: &Seat) -> Vec<&WorkbenchEntry> {
        let id = me.session.id;
        self.entries
            .iter()
            .filter(|entry| entry.seq > me.member.cursor && !entry.written_by(id))
            .filter(|entry| match entry.kind {
                EntryKind::Assign | EntryKind::Event => false,
                EntryKind::Done => me.is_manager() && entry.state == EntryState::Active,
                EntryKind::Decision => me.is_manager() && entry.state == EntryState::Contested,
                EntryKind::Question | EntryKind::Note => {
                    entry.is_for(id) && entry.state == EntryState::Active
                }
            })
            .collect()
    }

    /// Decisions that disagree with the one that stands: the manager settles them.
    fn contested(&self) -> Vec<&WorkbenchEntry> {
        self.entries
            .iter()
            .filter(|entry| {
                entry.kind == EntryKind::Decision && entry.state == EntryState::Contested
            })
            .collect()
    }

    /// Whether a worker has reported its part: its last word is a `done`, and nobody has written
    /// to it since (which would give it more to do).
    fn reported(&self, worker: SessionId) -> bool {
        let Some(last) = self
            .entries
            .iter()
            .rev()
            .find(|entry| entry.written_by(worker))
        else {
            return false;
        };
        last.kind == EntryKind::Done
            && !self.entries.iter().any(|entry| {
                entry.seq > last.seq
                    && !entry.by_app()
                    && entry.is_for(worker)
                    && entry.kind != EntryKind::Assign
            })
    }

    /// Every worker has reported, and there is at least one.
    fn all_reported(&self) -> bool {
        let mut any = false;
        for worker in self.workers() {
            any = true;
            if !self.reported(worker.session.id) {
                return false;
            }
        }
        any
    }
}

fn anchor_text(anchor: &Anchor) -> String {
    let mut out = anchor.path.clone();
    match (anchor.start_line, anchor.end_line) {
        (Some(a), Some(b)) if b != a => out.push_str(&format!(":{a}-{b}")),
        (Some(a), _) => out.push_str(&format!(":{a}")),
        _ => {}
    }
    if let Some(rev) = &anchor.rev {
        out.push_str(&format!(" ({rev})"));
    }
    out
}

// ---------------------------------------------------------------- reading arguments

fn str_arg<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key).and_then(Value::as_str)
}

fn paths_arg(args: &Value) -> Result<Vec<String>> {
    match args.get("paths") {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(Value::String(path)) => clean_paths(std::slice::from_ref(path)),
        Some(Value::Array(items)) => {
            let mut paths = Vec::new();
            for item in items {
                paths.push(
                    item.as_str()
                        .ok_or_else(|| invalid("`paths` is a list of file or folder paths"))?
                        .to_string(),
                );
            }
            clean_paths(&paths)
        }
        Some(_) => Err(invalid("`paths` is a list of file or folder paths")),
    }
}

fn anchor_arg(args: &Value) -> Result<Option<Anchor>> {
    let line = |value: &Value, key: &str| {
        value
            .get(key)
            .and_then(Value::as_u64)
            .map(|n| n.min(u64::from(u32::MAX)) as u32)
    };
    match args.get("anchor") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(path)) => clean_anchor(Anchor {
            path: path.clone(),
            rev: None,
            start_line: None,
            end_line: None,
        })
        .map(Some),
        Some(value @ Value::Object(_)) => clean_anchor(Anchor {
            path: value
                .get("path")
                .and_then(Value::as_str)
                .ok_or_else(|| invalid("`anchor` needs a `path`"))?
                .to_string(),
            rev: value.get("rev").and_then(Value::as_str).map(str::to_string),
            start_line: line(value, "start_line"),
            end_line: line(value, "end_line"),
        })
        .map(Some),
        Some(_) => Err(invalid("`anchor` is {path, rev?, start_line?, end_line?}")),
    }
}

/// A new entry: not stored yet, `seq` not known. `author` is `None` for the app's own lines.
fn blank_entry(
    crew_id: CrewId,
    author: Option<&Seat>,
    kind: EntryKind,
    text: String,
) -> Result<WorkbenchEntry> {
    let now = now_rfc3339()?;
    Ok(WorkbenchEntry {
        id: Uuid::new_v4().to_string(),
        seq: 0,
        crew_id,
        author: author.map(|seat| seat.session.id),
        author_label: author.map_or_else(|| "Ataraxia".to_string(), |seat| seat.label.clone()),
        kind,
        state: EntryState::Active,
        topic: None,
        text,
        why: None,
        paths: Vec::new(),
        anchor: None,
        to: None,
        reply_to: None,
        created_at: now.clone(),
        updated_at: now,
    })
}

// ---------------------------------------------------------------- the engine's part

impl Engine {
    /// Where the guide's pages are, so the briefings can point at one.
    pub fn set_workbench_guide(&self, index: PathBuf) {
        let _ = self.workbench.guide.set(index);
    }

    /// What makes the workers' worktrees.
    pub fn set_worktrees(&self, worktrees: Arc<dyn Worktrees>) {
        let _ = self.workbench.worktrees.set(worktrees);
    }

    fn emit_workbench(&self, crew: &Crew) {
        self.sink.emit_insight(InsightEvent::Workbench {
            workspace_id: crew.workspace_id,
        });
    }

    /// Wipes what the run's agents said to each other. On a run that goes on, the last `done` of a
    /// worker that has reported stays, so the run does not look unfinished. Returns how many went.
    pub fn workbench_clear(&self, crew_id: CrewId) -> Result<usize> {
        let board = self.board(crew_id)?;
        let mut keep = Vec::new();
        if board.crew.is_open() {
            for worker in board.workers() {
                let id = worker.session.id;
                if !board.reported(id) {
                    continue;
                }
                if let Some(last) = board.entries.iter().rev().find(|e| e.written_by(id)) {
                    keep.push(last.id.clone());
                }
            }
        }
        let removed = self.db.workbench_entries_remove(crew_id, &keep)?;
        self.emit_workbench(&board.crew);
        Ok(removed)
    }

    fn board(&self, crew_id: CrewId) -> Result<Board> {
        let crew = self
            .db
            .workbench_crew(crew_id)?
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "that run is gone"))?;
        let entries = self.db.workbench_entries(crew_id)?;
        let mut members = self.db.workbench_members(crew_id)?;
        // The manager's own row moves on to its next run, so a run that ended is read with the
        // manager the run remembers.
        if !members
            .iter()
            .any(|member| member.session_id == crew.manager)
        {
            members.insert(
                0,
                WorkbenchMember {
                    session_id: crew.manager,
                    crew_id,
                    role: Role::Manager,
                    joined_at: crew.created_at.clone(),
                    base: Default::default(),
                    cursor: 0,
                    seen_at: None,
                    briefed: true,
                    branch: None,
                    worktree: None,
                },
            );
        }
        let mut seats: Vec<Seat> = Vec::new();
        for member in members {
            // A chat that is gone leaves the run with it.
            if let Ok(session) = self.session(member.session_id) {
                seats.push(Seat {
                    session,
                    member,
                    label: String::new(),
                });
            }
        }
        let mut counts: HashMap<String, usize> = HashMap::new();
        for seat in &mut seats {
            let title = clip(&seat.session.title, 40);
            let title = if title.is_empty() {
                "Untitled chat".to_string()
            } else {
                title
            };
            let count = counts.entry(title.to_lowercase()).or_insert(0);
            *count += 1;
            seat.label = if *count == 1 {
                title
            } else {
                format!("{title} ({count})")
            };
        }
        Ok(Board {
            crew,
            entries,
            seats,
        })
    }

    /// The run a chat is on while it is open, and the chat's place in it.
    fn seated(&self, session_id: SessionId) -> Result<(Board, usize)> {
        let member = self.db.workbench_member(session_id)?.ok_or_else(|| {
            invalid(
                "this chat is not on a multitask run: the developer starts one by choosing the Multitask mode in a chat",
            )
        })?;
        let board = self.board(member.crew_id)?;
        if !board.crew.is_open() {
            return Err(invalid(
                "that multitask run has ended: the developer starts a new one by choosing the Multitask mode in a chat",
            ));
        }
        let index = board
            .seats
            .iter()
            .position(|seat| seat.session.id == session_id)
            .ok_or_else(|| invalid("this chat is not on the run"))?;
        Ok((board, index))
    }

    /// Whether the chat is on a run that has not ended.
    pub(crate) fn workbench_role(&self, session_id: SessionId) -> Option<Role> {
        let member = self.db.workbench_member(session_id).ok().flatten()?;
        self.db
            .workbench_crew(member.crew_id)
            .ok()
            .flatten()
            .filter(Crew::is_open)
            .map(|_| member.role)
    }
}

// ---------------------------------------------------------------- how the rest of the app reaches it

/// What the agent host asks of the engine: the digest to put in front of a message. Weak, since
/// the engine owns the host.
pub struct EngineWorkbench(Weak<Engine>);

impl EngineWorkbench {
    pub fn new(engine: &Arc<Engine>) -> Self {
        Self(Arc::downgrade(engine))
    }
}

impl PromptPreface for EngineWorkbench {
    fn preface(&self, session_id: SessionId) -> Option<String> {
        let engine = self.0.upgrade()?;
        let mut out = String::new();
        if let Some(wb) = engine.workbench_preface(session_id) {
            out.push_str(&wb);
        }
        if let Some(pe) = engine.plan_execute_preface(session_id) {
            out.push_str(&pe);
        }
        if out.is_empty() { None } else { Some(out) }
    }
}

impl crate::api::Workbench for Engine {
    fn available(&self, session_id: SessionId) -> bool {
        self.db
            .get_session(session_id)
            .ok()
            .flatten()
            .is_some_and(|session| {
                session.workspace_id.is_some() && session.kind == SessionKind::Chat
            })
    }

    fn role(&self, session_id: SessionId) -> Option<Role> {
        self.workbench_role(session_id)
    }

    fn check(&self, session_id: SessionId, args: &Value) -> Result<Value> {
        self.workbench_check_by(session_id, args)
    }

    fn post(&self, session_id: SessionId, args: &Value) -> Result<Value> {
        self.workbench_post_by(session_id, args)
    }

    fn spawn(&self, session_id: SessionId, args: &Value) -> Result<Value> {
        self.workbench_spawn_by(session_id, args)
    }

    fn cleanup(&self, session_id: SessionId, _args: &Value) -> Result<Value> {
        self.workbench_cleanup_by(session_id)
    }
}
