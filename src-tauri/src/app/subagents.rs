//! Subagents of other harnesses: the agent of a chat calls on an agent of another harness (or of
//! its own kind) the way a person would, with a task, and gets its answer back.
//!
//! A subagent is a hidden conversation on the harness asked for, in the checkout of the chat that
//! asked. It is listed among that chat's subagents (the developer can read it and talk to it) and
//! has a BTW task, which is where the developer answers its permission requests when it may edit.
//! It is read-only unless the agent asks for `edit`, and it cannot start subagents of its own.
//!
//! The answer comes back one of two ways: the call waits for it, up to a time the agent chooses, or
//! the subagent goes on in the background and, when it ends, its answer is queued for the chat as
//! a message, which wakes the agent if it is idle.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::{Condvar, Mutex};
use serde_json::{Value, json};

use super::engine::Engine;
use crate::domain::agent::ProviderKind;
use crate::domain::ids::SessionId;
use crate::domain::{
    ArtifactStatus, BtwMode, BtwTask, BtwTaskId, ChatSession, Error, ErrorCode, InsightEvent,
    Result, ReturnPolicy, SessionKind,
};

/// How many subagents one chat may have working at once.
pub(crate) const MAX_ACTIVE: usize = 4;
const DEFAULT_WAIT_SECONDS: u64 = 120;
const MAX_WAIT_SECONDS: u64 = 900;
/// A subagent still working after this long is stopped: nobody is watching a runaway.
const RUN_LIMIT: Duration = Duration::from_secs(45 * 60);
const MAX_TASK_CHARS: usize = 8_000;
/// How much of an answer goes back to the agent that asked.
const MAX_ANSWER_CHARS: usize = 20_000;
/// The header of the message that carries the answer of a subagent that ended in the background.
/// The window recognises it by its start (`subagentUpdate.ts`).
pub const UPDATE_HEADER: &str = "[Subagent update]";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Status {
    Running,
    Done,
    Failed,
    Stopped,
}

impl Status {
    fn as_str(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Done => "done",
            Self::Failed => "failed",
            Self::Stopped => "stopped",
        }
    }
}

struct Run {
    parent: SessionId,
    name: String,
    harness: ProviderKind,
    edit: bool,
    task: String,
    status: Status,
    answer: Option<String>,
    started: Instant,
    /// How many turns it has had: the task, then each follow-up.
    turns: u32,
    /// Nobody is waiting for it any more: its answer is queued for the chat when it ends.
    background: bool,
    /// The agent has been given the answer of the turn that ended last.
    collected: bool,
    /// The turn it is waited for on. `None` while the message is being handed to the harness: an
    /// end that comes then is kept in `seen`, since it may be the end of the turn before.
    turn: Option<String>,
    seen: HashMap<String, bool>,
}

/// What the engine keeps of its subagents between calls.
#[derive(Default)]
pub(crate) struct State {
    runs: Mutex<HashMap<SessionId, Run>>,
    changed: Condvar,
}

fn bad(message: impl Into<String>) -> Error {
    Error::new(ErrorCode::Invalid, message)
}

fn clip(text: &str, max: usize) -> String {
    let text = text.trim();
    if text.chars().count() <= max {
        text.to_string()
    } else {
        text.chars()
            .take(max)
            .collect::<String>()
            .trim_end()
            .to_string()
            + " …"
    }
}

fn wait_of(args: &Value, default: u64) -> Duration {
    Duration::from_secs(
        args.get("wait_seconds")
            .and_then(Value::as_u64)
            .unwrap_or(default)
            .min(MAX_WAIT_SECONDS),
    )
}

fn label(kind: ProviderKind) -> &'static str {
    match kind {
        ProviderKind::Fake => "Fake",
        ProviderKind::OpenCode => "OpenCode",
        ProviderKind::Claude => "Claude Code",
        ProviderKind::Codex => "Codex",
        ProviderKind::Cursor => "Grok Build",
        ProviderKind::Antigravity => "Antigravity",
    }
}

/// What a subagent is told: who it is working for, what it may do, and what to hand back.
fn framing(parent: &ChatSession, edit: bool) -> String {
    let may = if edit {
        "You may change files in this checkout when the task needs it, asking for permission as \
         usual. The agent that called on you may be working in the same checkout: change only what \
         the task names, and say which files you changed."
    } else {
        "This is READ-ONLY: look at the code and answer, but never modify files or run anything that \
         writes."
    };
    format!(
        "You are a subagent called on by another agent ({}), working for a developer in Ataraxia. \
         You have not seen their conversation: the task below is all you have been told.\n\
         {may}\n\
         You cannot talk to the developer through the agent that called on you, and you cannot start \
         subagents of your own. Finish with a report that stands on its own: what you found or did, \
         the files and lines that matter, what you are unsure of. The agent that called on you reads \
         only your last message.",
        label(parent.provider)
    )
}

impl Engine {
    /// The chat a call is made for: a chat, not itself a subagent or a helper (one level only).
    fn subagent_parent(&self, session_id: SessionId) -> Result<ChatSession> {
        let session = self.session(session_id)?;
        if session.kind != SessionKind::Chat {
            return Err(bad(
                "a subagent cannot call on subagents; hand back what you found and let the chat that called on you decide",
            ));
        }
        Ok(session)
    }

    /// The subagents of `parent`, by the id they were given.
    fn subagent_of(&self, parent: SessionId, id: &str) -> Result<SessionId> {
        let runs = self.subagents.runs.lock();
        runs.iter()
            .find(|(child, run)| run.parent == parent && child.0.to_string() == id)
            .map(|(child, _)| *child)
            .ok_or_else(|| {
                bad(format!(
                    "you have no subagent \"{id}\" (one from before the app restarted is gone: start another)"
                ))
            })
    }

    fn subagent_view(&self, child: SessionId, run: &Run) -> Value {
        let mut view = json!({
            "id": child.0.to_string(),
            "name": run.name,
            "harness": run.harness.as_str(),
            "mode": if run.edit { "edit" } else { "read-only" },
            "status": run.status.as_str(),
            "turns": run.turns,
            "seconds": run.started.elapsed().as_secs(),
        });
        match run.status {
            Status::Running => {
                let asking = self
                    .runtime
                    .status(&child)
                    .is_ok_and(|status| status == crate::domain::SessionStatus::WaitingPermission);
                view["note"] = json!(if asking {
                    "It is waiting for the developer to allow something: they see it among this chat's subagents. Nothing to do but wait, or tell them."
                } else {
                    "Still working. Its answer reaches you when it ends (you are woken if you are idle); subagent_check shows how it stands."
                });
            }
            _ => {
                if let Some(answer) = &run.answer {
                    view["answer"] = json!(clip(answer, MAX_ANSWER_CHARS));
                }
            }
        }
        view
    }

    /// Waits until the subagent is not running, or `wait` is over. A subagent that ends is handed
    /// over at once; one that does not is left to answer in the background.
    fn subagent_wait(&self, child: SessionId, wait: Duration) -> Result<Value> {
        let deadline = Instant::now() + wait;
        let mut runs = self.subagents.runs.lock();
        // Somebody waits for it now: the answer is theirs, and the chat is not also sent it.
        if !wait.is_zero() {
            if let Some(run) = runs.get_mut(&child) {
                if run.status == Status::Running {
                    run.background = false;
                }
            }
        }
        loop {
            let Some(run) = runs.get_mut(&child) else {
                return Err(bad("that subagent is gone"));
            };
            if run.status != Status::Running {
                run.collected = true;
                run.background = false;
                let view = self.subagent_view(child, run);
                return Ok(view);
            }
            if Instant::now() >= deadline
                || self
                    .subagents
                    .changed
                    .wait_until(&mut runs, deadline)
                    .timed_out()
            {
                let Some(run) = runs.get_mut(&child) else {
                    return Err(bad("that subagent is gone"));
                };
                if run.status == Status::Running {
                    run.background = true;
                    return Ok(self.subagent_view(child, run));
                }
            }
        }
    }

    pub(crate) fn subagent_harnesses_of(&self, session_id: SessionId) -> Result<Value> {
        let parent = self.subagent_parent(session_id)?;
        let harnesses: Vec<Value> = self
            .runtime
            .providers()
            .into_iter()
            .filter(|provider| provider.kind != ProviderKind::Fake)
            .map(|provider| {
                json!({
                    "harness": provider.kind.as_str(),
                    "label": provider.display_name,
                    "available": provider.available,
                    "detail": provider.detail,
                    "yours": provider.kind == parent.provider,
                })
            })
            .collect();
        Ok(json!({
            "harnesses": harnesses,
            "note": "Start one with subagent_run(harness, task). A harness that is not available cannot be started on this machine.",
        }))
    }

    pub(crate) fn subagent_run_by(
        self: &Arc<Self>,
        session_id: SessionId,
        args: &Value,
    ) -> Result<Value> {
        let parent = self.subagent_parent(session_id)?;
        let harness = args
            .get("harness")
            .and_then(Value::as_str)
            .map(|name| name.trim().to_ascii_lowercase())
            .unwrap_or_default();
        let provider = match harness.as_str() {
            "grok" | "grok build" => Some(ProviderKind::Cursor),
            "claude code" | "claude-code" => Some(ProviderKind::Claude),
            other => ProviderKind::parse(other),
        }
        .filter(|kind| *kind != ProviderKind::Fake || cfg!(test))
        .ok_or_else(|| {
            bad(format!(
                "there is no harness \"{harness}\": subagent_harnesses lists them"
            ))
        })?;
        let task = args
            .get("task")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if task.is_empty() {
            return Err(bad("say what the subagent is to do (`task`)"));
        }
        if task.chars().count() > MAX_TASK_CHARS {
            return Err(bad(format!("the task is over {MAX_TASK_CHARS} characters")));
        }
        let edit = match args
            .get("mode")
            .and_then(Value::as_str)
            .unwrap_or("read-only")
        {
            "read-only" => false,
            "edit" => true,
            other => return Err(bad(format!("mode is read-only or edit, not \"{other}\""))),
        };
        let model = args
            .get("model")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|model| !model.is_empty())
            .map(str::to_string);
        let name = args
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .map(|name| clip(name, 40))
            .unwrap_or_else(|| clip(task, 36));
        let wait = wait_of(args, DEFAULT_WAIT_SECONDS);

        if let Some(descriptor) = self
            .runtime
            .providers()
            .into_iter()
            .find(|descriptor| descriptor.kind == provider)
        {
            if !descriptor.available {
                return Err(bad(format!(
                    "{} cannot be started on this machine{}",
                    descriptor.display_name,
                    descriptor
                        .detail
                        .map(|detail| format!(": {detail}"))
                        .unwrap_or_default()
                )));
            }
        } else {
            return Err(bad(format!(
                "{} is not available in this app",
                label(provider)
            )));
        }

        let title = format!("Subagent · {}: {}", label(provider), clip(&name, 40));
        // Counted and registered under one lock, so calls at once cannot go over the limit.
        let child = {
            let mut runs = self.subagents.runs.lock();
            let active = runs
                .values()
                .filter(|run| run.parent == parent.id && run.status == Status::Running)
                .count();
            if active >= MAX_ACTIVE {
                return Err(bad(format!(
                    "{MAX_ACTIVE} subagents are working already: wait for one (subagent_check) or stop one"
                )));
            }
            let child = self.hidden_session_with(
                &parent,
                if edit {
                    SessionKind::Delegate
                } else {
                    SessionKind::Btw
                },
                &title,
                Some(provider),
                model,
            )?;
            runs.insert(
                child.id,
                Run {
                    parent: parent.id,
                    name: name.clone(),
                    harness: provider,
                    edit,
                    task: task.to_string(),
                    status: Status::Running,
                    answer: None,
                    started: Instant::now(),
                    turns: 1,
                    background: wait.is_zero(),
                    collected: false,
                    turn: None,
                    seen: HashMap::new(),
                },
            );
            child
        };
        if let Err(error) = self.subagent_launch(&parent, &child, task, edit) {
            // The call says why it failed itself: nothing is left to be woken for.
            self.subagents.runs.lock().remove(&child.id);
            self.runtime.stop_session(&child.id);
            return Err(error);
        }
        // A runaway is stopped, whoever is or is not watching.
        let engine = Arc::clone(self);
        let id = child.id;
        std::thread::spawn(move || {
            std::thread::sleep(RUN_LIMIT);
            let running = engine
                .subagents
                .runs
                .lock()
                .get(&id)
                .is_some_and(|run| run.status == Status::Running);
            if running {
                engine.subagent_end(
                    id,
                    Status::Stopped,
                    Some("stopped: it was still working after 45 minutes".into()),
                    true,
                );
                let _ = engine.runtime.cancel(&id, None);
            }
        });
        self.subagent_wait(child.id, wait)
    }

    /// Starts the conversation: the session, its place among the chat's subagents, its BTW task
    /// (where the developer answers its permission requests) and its first message.
    fn subagent_launch(
        &self,
        parent: &ChatSession,
        child: &ChatSession,
        task: &str,
        edit: bool,
    ) -> Result<()> {
        let now = self.now();
        let record = BtwTask {
            id: BtwTaskId::new(),
            parent_session_id: parent.id,
            session_id: child.id,
            mode: if edit { BtwMode::Change } else { BtwMode::Ask },
            question: task.to_string(),
            context: Value::Null,
            context_text: String::new(),
            // What it says comes back through the call, not as a note the main agent only acknowledges.
            return_policy: ReturnPolicy::Manual,
            summary: None,
            returned_at: None,
            status: ArtifactStatus::Running,
            created_at: now.clone(),
            updated_at: now,
        };
        self.db.insert_btw_task(&record)?;
        self.runtime.start_session(child)?;
        if let Err(error) = self
            .runtime
            .link_subagent(&child.id, &parent.id, &child.title, task)
        {
            eprintln!("ataraxia: could not list the subagent among the chat's: {error}");
        }
        if edit {
            self.turn_started(child.id);
        }
        let prompt = format!("{}\n\nTask:\n{task}", framing(parent, edit));
        let prompted = self.runtime.prompt(&child.id, &prompt);
        if let Ok(turn) = &prompted {
            self.subagent_note_turn(child.id, &turn.0.to_string());
        }
        if let Err(error) = prompted {
            let _ = self.db.update_btw_task(
                record.id,
                ArtifactStatus::Failed,
                Some(&error.message),
                None,
                &self.now(),
            );
            return Err(error);
        }
        self.sink.emit_insight(InsightEvent::Btw {
            task_id: record.id,
            parent_session_id: parent.id,
            status: ArtifactStatus::Running,
        });
        Ok(())
    }

    pub(crate) fn subagent_check_by(&self, session_id: SessionId, args: &Value) -> Result<Value> {
        self.subagent_parent(session_id)?;
        if let Some(id) = args.get("id").and_then(Value::as_str) {
            let child = self.subagent_of(session_id, id)?;
            return self.subagent_wait(child, wait_of(args, 0));
        }
        let runs = self.subagents.runs.lock();
        let mut mine: Vec<(&SessionId, &Run)> = runs
            .iter()
            .filter(|(_, run)| run.parent == session_id)
            .collect();
        mine.sort_by_key(|(_, run)| run.started);
        Ok(json!({
            "subagents": mine
                .into_iter()
                .map(|(child, run)| self.subagent_view(*child, run))
                .collect::<Vec<_>>(),
        }))
    }

    pub(crate) fn subagent_message_by(&self, session_id: SessionId, args: &Value) -> Result<Value> {
        let parent = self.subagent_parent(session_id)?;
        let id = args.get("id").and_then(Value::as_str).unwrap_or("");
        let child = self.subagent_of(session_id, id)?;
        let text = args
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if text.is_empty() {
            return Err(bad("say what to ask it (`text`)"));
        }
        if text.chars().count() > MAX_TASK_CHARS {
            return Err(bad(format!(
                "the message is over {MAX_TASK_CHARS} characters"
            )));
        }
        let wait = wait_of(args, DEFAULT_WAIT_SECONDS);
        let edit = {
            let mut runs = self.subagents.runs.lock();
            let run = runs
                .get_mut(&child)
                .ok_or_else(|| bad("that subagent is gone"))?;
            if run.status == Status::Running {
                return Err(bad("it is still working: wait for its answer, or stop it"));
            }
            if self.runtime.status(&child).is_ok_and(|status| {
                matches!(
                    status,
                    crate::domain::SessionStatus::Working
                        | crate::domain::SessionStatus::WaitingPermission
                )
            }) {
                return Err(bad("it is still working: wait for its answer, or stop it"));
            }
            run.status = Status::Running;
            run.answer = None;
            run.turns += 1;
            run.turn = None;
            run.seen.clear();
            run.collected = false;
            run.background = wait.is_zero();
            run.edit
        };
        self.runtime.start_session(&self.session(child)?)?;
        if edit {
            self.turn_started(child);
        }
        match self.runtime.prompt(&child, text) {
            Ok(turn) => self.subagent_note_turn(child, &turn.0.to_string()),
            Err(error) => {
                self.subagent_end(child, Status::Failed, Some(error.message.clone()), false);
                return Err(error);
            }
        }
        let _ = parent;
        self.subagent_wait(child, wait)
    }

    pub(crate) fn subagent_stop_by(&self, session_id: SessionId, args: &Value) -> Result<Value> {
        self.subagent_parent(session_id)?;
        let id = args.get("id").and_then(Value::as_str).unwrap_or("");
        let child = self.subagent_of(session_id, id)?;
        let running = self
            .subagents
            .runs
            .lock()
            .get(&child)
            .is_some_and(|run| run.status == Status::Running);
        if !running {
            return self.subagent_wait(child, Duration::ZERO);
        }
        // Marked first: the turn that ends because of the cancel must not decide how it ended.
        self.subagent_end(
            child,
            Status::Stopped,
            Some("stopped by the agent that called on it".into()),
            false,
        );
        let _ = self.runtime.cancel(&child, None);
        self.subagent_wait(child, Duration::ZERO)
    }

    /// The subagents of a chat that are working stop with it: a chat that is stopped (by the
    /// developer, or because a usage limit was reached) must not leave agents running behind it.
    pub fn cancel_subagents(&self, parent: SessionId) {
        let running: Vec<SessionId> = self
            .subagents
            .runs
            .lock()
            .iter()
            .filter(|(_, run)| run.parent == parent && run.status == Status::Running)
            .map(|(child, _)| *child)
            .collect();
        for child in running {
            self.subagent_end(
                child,
                Status::Stopped,
                Some("stopped with the chat that called on it".into()),
                false,
            );
            let _ = self.runtime.cancel(&child, None);
        }
    }

    /// Records how a subagent ended and wakes whoever waits for it. A subagent that ended in the
    /// background has its answer queued for the chat, which wakes the agent when it is idle.
    fn subagent_end(&self, child: SessionId, status: Status, answer: Option<String>, wake: bool) {
        let wake = {
            let mut runs = self.subagents.runs.lock();
            let Some(run) = runs.get_mut(&child) else {
                return;
            };
            // What was decided first stands: a stop is not undone by the turn that ends because of it.
            if run.status != Status::Running {
                return;
            }
            run.status = status;
            run.answer = answer.or_else(|| run.answer.take());
            let deliver = wake && run.background;
            // Somebody who waits picks the answer up; one who does not has it delivered now.
            run.collected = deliver;
            run.background = false;
            self.subagents.changed.notify_all();
            deliver.then(|| (run.parent, update_message(run)))
        };
        if let Some((parent, text)) = wake {
            if let Err(error) = self.enqueue(parent, &text, Vec::new()) {
                eprintln!("ataraxia: could not hand a subagent's answer to its chat: {error}");
            }
        }
    }

    /// Remembers which turn a subagent is waited for on, and applies an end that came before it was
    /// known.
    fn subagent_note_turn(&self, child: SessionId, turn: &str) {
        let early = {
            let mut runs = self.subagents.runs.lock();
            let Some(run) = runs.get_mut(&child) else {
                return;
            };
            if run.status != Status::Running {
                return;
            }
            run.turn = Some(turn.to_string());
            run.seen.remove(turn)
        };
        if let Some(ok) = early {
            self.subagent_conclude(child, ok);
        }
    }

    /// Called when any turn ends: if it ended a subagent's turn, its answer is read and recorded.
    /// The end of a turn it is no longer waited for on (the one a stop cut short) is not its end.
    pub(crate) fn subagent_turn_finished(&self, session_id: SessionId, turn_id: &str, ok: bool) {
        {
            let mut runs = self.subagents.runs.lock();
            let Some(run) = runs.get_mut(&session_id) else {
                return;
            };
            if run.status != Status::Running {
                return;
            }
            match run.turn.as_deref() {
                Some(waited) if waited != turn_id => return,
                Some(_) => {}
                None => {
                    run.seen.insert(turn_id.to_string(), ok);
                    return;
                }
            }
        }
        self.subagent_conclude(session_id, ok);
    }

    fn subagent_conclude(&self, session_id: SessionId, ok: bool) {
        let answer = self
            .last_answer(&session_id)
            .filter(|text| !text.trim().is_empty());
        let (status, answer) = if ok {
            (
                Status::Done,
                answer.or_else(|| Some("(it ended without saying anything)".into())),
            )
        } else {
            (
                Status::Failed,
                Some(match answer {
                    Some(partial) => format!("It did not finish. What it had said:\n{partial}"),
                    None => "It did not finish, and had said nothing.".into(),
                }),
            )
        };
        self.subagent_end(session_id, status, answer, true);
    }

    /// The part of a subagent's state a test can see.
    #[cfg(test)]
    pub(crate) fn subagent_status(&self, child: SessionId) -> Option<&'static str> {
        self.subagents
            .runs
            .lock()
            .get(&child)
            .map(|run| run.status.as_str())
    }
}

/// The message that carries the answer of a subagent that ended in the background.
fn update_message(run: &Run) -> String {
    let ended = match run.status {
        Status::Done => "finished",
        Status::Failed => "failed",
        Status::Stopped => "was stopped",
        Status::Running => "is still working",
    };
    format!(
        "{UPDATE_HEADER} {name} ({harness}) {ended}.\nTask: {task}\nAnswer:\n{answer}\n\n\
         This is a report from a subagent you started, not a message from the developer. Use it for \
         what you were doing; do not answer it as if the developer had written it.",
        name = run.name,
        harness = label(run.harness),
        task = clip(&run.task, 300),
        answer = clip(run.answer.as_deref().unwrap_or(""), MAX_ANSWER_CHARS),
    )
}

impl crate::api::Subagents for Arc<Engine> {
    fn available(&self, session_id: SessionId) -> bool {
        self.session(session_id)
            .is_ok_and(|session| session.kind == SessionKind::Chat)
    }

    fn harnesses(&self, session_id: SessionId) -> Result<Value> {
        self.subagent_harnesses_of(session_id)
    }

    fn run(&self, session_id: SessionId, args: &Value) -> Result<Value> {
        Engine::subagent_run_by(self, session_id, args)
    }

    fn check(&self, session_id: SessionId, args: &Value) -> Result<Value> {
        self.subagent_check_by(session_id, args)
    }

    fn message(&self, session_id: SessionId, args: &Value) -> Result<Value> {
        self.subagent_message_by(session_id, args)
    }

    fn stop(&self, session_id: SessionId, args: &Value) -> Result<Value> {
        self.subagent_stop_by(session_id, args)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(status: Status, answer: &str) -> Run {
        Run {
            parent: SessionId::new(),
            name: "opinion".into(),
            harness: ProviderKind::Codex,
            edit: false,
            task: "look at the parser".into(),
            status,
            answer: Some(answer.into()),
            started: Instant::now(),
            turns: 1,
            background: true,
            collected: false,
            turn: None,
            seen: HashMap::new(),
        }
    }

    #[test]
    fn the_wait_is_what_was_asked_up_to_fifteen_minutes() {
        assert_eq!(wait_of(&json!({}), 120), Duration::from_secs(120));
        assert_eq!(wait_of(&json!({ "wait_seconds": 0 }), 120), Duration::ZERO);
        assert_eq!(
            wait_of(&json!({ "wait_seconds": 30 }), 120),
            Duration::from_secs(30)
        );
        assert_eq!(
            wait_of(&json!({ "wait_seconds": 99_999 }), 120),
            Duration::from_secs(900)
        );
        // Something that is not a number is the default, not a wait of nothing.
        assert_eq!(
            wait_of(&json!({ "wait_seconds": "soon" }), 120),
            Duration::from_secs(120)
        );
        assert_eq!(
            wait_of(&json!({ "wait_seconds": -5 }), 120),
            Duration::from_secs(120)
        );
    }

    #[test]
    fn the_message_for_the_chat_says_who_answered_how_it_ended_and_that_it_is_not_the_developer() {
        let finished = update_message(&run(Status::Done, "the parser is fine"));
        assert!(finished.starts_with("[Subagent update] opinion (Codex) finished.\nTask: look at the parser\nAnswer:\nthe parser is fine"));
        assert!(finished.contains("not a message from the developer"));
        assert!(update_message(&run(Status::Failed, "x")).contains(") failed."));
        assert!(update_message(&run(Status::Stopped, "x")).contains(") was stopped."));
        // A long answer or task is cut, so one message never fills the chat.
        let long = update_message(&run(Status::Done, &"z".repeat(50_000)));
        assert!(long.chars().count() < 21_000);
        let mut wordy = run(Status::Done, "x");
        wordy.task = "t".repeat(2_000);
        assert!(update_message(&wordy).chars().count() < 1_000);
    }

    #[test]
    fn what_a_subagent_is_told_depends_on_whether_it_may_edit() {
        let session = ChatSession {
            id: SessionId::new(),
            workspace_id: None,
            repository_id: crate::domain::ids::RepositoryId::new(),
            worktree_id: crate::domain::ids::WorktreeId::new(),
            provider: ProviderKind::Claude,
            title: "Chat".into(),
            status: crate::domain::SessionStatus::Idle,
            model: None,
            effort: None,
            agent: None,
            profile: None,
            kind: SessionKind::Chat,
            parent_session_id: None,
            created_at: String::new(),
            updated_at: String::new(),
            last_opened_at: None,
        };
        let read = framing(&session, false);
        assert!(read.contains("READ-ONLY") && read.contains("never modify files"));
        assert!(!read.contains("may change files"));
        let edit = framing(&session, true);
        assert!(edit.contains("may change files") && edit.contains("say which files you changed"));
        assert!(!edit.contains("READ-ONLY"));
        for text in [&read, &edit] {
            assert!(text.contains("Claude Code"), "it is told who called on it");
            assert!(text.contains("have not seen their conversation"));
            assert!(
                text.contains("cannot talk to the developer")
                    && text.contains("cannot start subagents")
            );
            assert!(text.contains("reads only your last message"));
        }
    }

    #[test]
    fn harnesses_are_named_for_people_and_the_limits_are_what_the_tools_say() {
        assert_eq!(label(ProviderKind::Claude), "Claude Code");
        assert_eq!(label(ProviderKind::Cursor), "Grok Build");
        assert_eq!(MAX_ACTIVE, 4);
        assert_eq!(clip("  short  ", 10), "short");
        assert_eq!(clip("é".repeat(50).as_str(), 10).chars().count(), 12);
        // An answer over the limit is cut and says so, so one call never fills the agent's context.
        let cut = clip(&"y".repeat(30_000), MAX_ANSWER_CHARS);
        assert!(cut.chars().count() <= MAX_ANSWER_CHARS + 2 && cut.ends_with(" …"));
    }
}
