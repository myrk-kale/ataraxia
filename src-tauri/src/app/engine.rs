//! The engine: turns what agents do into checkpoints and artifacts, and runs the hidden
//! sessions (analysis, decision discussions, BTW) that produce them.
//!
//! Work is driven by runtime events, never by prompts: when a chat turn finishes, a checkpoint
//! is recorded and the specialised tasks are scheduled on their own threads, so the chat is
//! never blocked and a retry never duplicates an artifact.

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::mpsc;
use std::time::Duration;

use parking_lot::Mutex;
use serde_json::{Value, json};

use crate::domain::ids::{CheckpointId, RepositoryId, SessionId, WorktreeId};
use crate::domain::time::now_rfc3339;
use crate::domain::{
    AgentEvent, Artifact, ArtifactId, ArtifactKind, ArtifactStatus, ChatItem, ChatRole,
    ChatSession, Checkpoint, CheckpointSource, Error, ErrorCode, InsightEvent, Result, SessionKind,
    SessionStatus,
};
use crate::ports::{AgentRuntime, Database, Fs, Git, InsightSink, Syntax};

use super::review::prioritize;

/// How long a hidden session may take to answer before the task is declared failed.
pub const TASK_TIMEOUT: Duration = Duration::from_secs(15 * 60);

pub struct Engine {
    pub(crate) git: Arc<dyn Git>,
    pub(crate) fs: Arc<dyn Fs>,
    pub(crate) syntax: Arc<dyn Syntax>,
    pub(crate) code_index: super::code_graph::CodeIndex,
    pub(crate) db: Arc<dyn Database>,
    pub(crate) runtime: Arc<dyn AgentRuntime>,
    pub(crate) sink: Arc<dyn InsightSink>,
    /// Hidden sessions somebody is waiting on, woken when their turn ends.
    pub(crate) waiters: Mutex<HashMap<SessionId, mpsc::Sender<bool>>>,
    /// Review triages running now, by checkpoint: the hidden session that does the work, and
    /// whether the developer cancelled it.
    pub(crate) triages: Mutex<HashMap<crate::domain::ids::CheckpointId, (SessionId, bool)>>,
    /// Discussions currently waiting for the agent, so a second question cannot overlap.
    pub(crate) busy: Mutex<std::collections::HashSet<String>>,
    /// Messages waiting for the agent of each chat to finish.
    pub(crate) queues: Mutex<HashMap<SessionId, super::queue::QueueState>>,
    pub(crate) rate_waits: Mutex<HashMap<SessionId, (String, i64, bool)>>,
    /// Held while the first queued message is read and handed to the agent, so two ends of turn
    /// (or an end and a "send now") cannot both take the same message.
    pub(crate) sending: Mutex<()>,
    /// Held while a chat's schedules are read, changed and written back.
    pub(crate) schedule_lock: Mutex<()>,
    /// What the agents are waiting on, run by the app (see [`super::monitor`]).
    pub(crate) monitors: super::monitor::State,
    pub(crate) automation_lock: Mutex<()>,
    pub(crate) autocomplete: super::autocomplete::AutocompleteState,
    /// The helper chat that reviews permission requests, one per chat, kept running.
    pub(crate) review_helpers: Mutex<HashMap<SessionId, Arc<super::permission_review::Helper>>>,
    /// What the workbench keeps between calls: its write lock and what each worktree last showed.
    pub(crate) workbench: super::workbench::State,
    /// The subagents of other harnesses that the chats' agents called on (see [`super::subagents`]).
    pub(crate) subagents: super::subagents::State,
    /// What the checks of `.agents/` keep between turns (see [`super::checks`]).
    pub(crate) checks: super::checks::State,
    /// What the reminders about the chats' checklists remember (see [`super::checklist`]).
    pub(crate) checklist: super::checklist::State,
    /// Plan & Execute mode state (see [`super::plan_execute`]).
    pub(crate) plan_execute: super::plan_execute::State,
    /// Consecutive automatic continuations issued when a harness (such as `agy`) ended a turn
    /// right after a refusal without answering the developer.
    pub(crate) refusal_continuations: Mutex<HashMap<SessionId, u8>>,
    task_timeout: Duration,
}

/// Version of the scoring model that wrote a stored review queue; an older one is recomputed.
pub(crate) const PRIORITY_VERSION: u32 = 4;

fn turn_base_key(session_id: SessionId, repository_id: RepositoryId) -> String {
    format!("turn_base:{}:{}", session_id.0, repository_id.0)
}

/// One repository of a chat's workspace, as the chat sees it.
#[derive(Debug, Clone)]
pub(crate) struct Target {
    pub repository_id: RepositoryId,
    pub worktree_id: WorktreeId,
    pub path: std::path::PathBuf,
}

impl Engine {
    pub fn new(
        git: Arc<dyn Git>,
        fs: Arc<dyn Fs>,
        syntax: Arc<dyn Syntax>,
        db: Arc<dyn Database>,
        runtime: Arc<dyn AgentRuntime>,
        sink: Arc<dyn InsightSink>,
    ) -> Arc<Self> {
        Arc::new(Self {
            git,
            fs,
            syntax,
            code_index: Default::default(),
            db,
            runtime,
            sink,
            waiters: Mutex::new(HashMap::new()),
            triages: Mutex::new(HashMap::new()),
            busy: Mutex::new(std::collections::HashSet::new()),
            queues: Mutex::new(HashMap::new()),
            rate_waits: Mutex::new(HashMap::new()),
            sending: Mutex::new(()),
            schedule_lock: Mutex::new(()),
            monitors: Default::default(),
            automation_lock: Mutex::new(()),
            autocomplete: Default::default(),
            review_helpers: Mutex::new(HashMap::new()),
            workbench: Default::default(),
            subagents: Default::default(),
            checks: Default::default(),
            checklist: Default::default(),
            plan_execute: Default::default(),
            refusal_continuations: Mutex::new(HashMap::new()),
            task_timeout: TASK_TIMEOUT,
        })
    }

    #[cfg(test)]
    pub fn with_timeout(self: Arc<Self>, timeout: Duration) -> Arc<Self> {
        let mut engine = Arc::try_unwrap(self).unwrap_or_else(|_| panic!("engine is shared"));
        engine.task_timeout = timeout;
        Arc::new(engine)
    }

    pub(crate) fn now(&self) -> String {
        now_rfc3339().unwrap_or_default()
    }

    pub(crate) fn session(&self, id: SessionId) -> Result<ChatSession> {
        self.db
            .get_session(id)?
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "session not found"))
    }

    /// The repositories a chat sees: its own first, then one worktree of every other member.
    pub(crate) fn session_targets(&self, session: &ChatSession) -> Result<Vec<Target>> {
        let mut ids = vec![session.worktree_id];
        ids.extend(self.db.session_worktrees(session.id)?);
        let mut targets: Vec<Target> = Vec::new();
        for id in ids {
            let Some(worktree) = self.db.get_worktree(id)? else {
                continue;
            };
            if targets
                .iter()
                .any(|item| item.repository_id == worktree.repository_id)
            {
                continue;
            }
            targets.push(Target {
                repository_id: worktree.repository_id,
                worktree_id: worktree.id,
                path: worktree.path,
            });
        }
        if targets.is_empty() {
            return Err(Error::new(ErrorCode::NotFound, "worktree not found"));
        }
        Ok(targets)
    }

    /// One repository of the chat: `None` is its own.
    pub(crate) fn target_of(
        &self,
        session: &ChatSession,
        repository: Option<RepositoryId>,
    ) -> Result<Target> {
        let wanted = repository.unwrap_or(session.repository_id);
        self.session_targets(session)?
            .into_iter()
            .find(|item| item.repository_id == wanted)
            .ok_or_else(|| {
                Error::new(
                    ErrorCode::NotFound,
                    "this chat was started before that repository joined the workspace: start a new chat to include it",
                )
            })
    }

    pub(crate) fn worktree_path(&self, session: &ChatSession) -> Result<std::path::PathBuf> {
        Ok(self
            .db
            .get_worktree(session.worktree_id)?
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "worktree not found"))?
            .path)
    }

    /// Ensures a writable chat has its own linked `parhel` worktree (never the main checkout).
    /// Returns `true` when the chat was moved to a newly created worktree.
    pub fn ensure_chat_worktree(&self, session_id: SessionId) -> Result<bool> {
        let service = crate::app::workspace::WorkspaceService {
            window: None,
            git: self.git.as_ref(),
            store: self.db.as_ref(),
        };
        let (session, _, changed) = service.ensure_isolated_worktree(session_id)?;
        if changed && let Some(workspace_id) = session.workspace_id {
            self.sink
                .emit_insight(InsightEvent::Sessions { workspace_id });
        }
        Ok(changed)
    }

    fn resolve_mcp_repository(
        &self,
        session: &ChatSession,
        repository: Option<&str>,
    ) -> Result<(crate::domain::Repository, crate::domain::Worktree)> {
        let wanted = repository.map(str::trim).filter(|name| !name.is_empty());
        let target_repo_id = if let Some(name) = wanted {
            let workspace_id = session.workspace_id;
            let mut candidate = None;
            if let Some(ws_id) = workspace_id
                && let Some(ws) = self.db.get_workspace(ws_id)?
            {
                for repo_id in &ws.repository_ids {
                    if let Some(repo) = self.db.get_repository(*repo_id)?
                        && repo.name.eq_ignore_ascii_case(name)
                    {
                        candidate = Some(repo.id);
                        break;
                    }
                }
            }
            candidate.ok_or_else(|| {
                Error::new(
                    ErrorCode::NotFound,
                    format!("repository `{name}` is not in this workspace"),
                )
            })?
        } else {
            session.repository_id
        };
        let repo = self
            .db
            .get_repository(target_repo_id)?
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "repository not found"))?;
        let active_wt_id = if target_repo_id == session.repository_id {
            session.worktree_id
        } else {
            self.db
                .session_worktrees(session.id)?
                .into_iter()
                .find(|wt_id| {
                    self.db
                        .get_worktree(*wt_id)
                        .ok()
                        .flatten()
                        .is_some_and(|wt| wt.repository_id == target_repo_id)
                })
                .or_else(|| {
                    self.db
                        .list_worktrees(target_repo_id)
                        .ok()
                        .and_then(|list| list.into_iter().next().map(|w| w.id))
                })
                .ok_or_else(|| Error::new(ErrorCode::NotFound, "worktree not found"))?
        };
        let worktree = self
            .db
            .get_worktree(active_wt_id)?
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "worktree not found"))?;
        Ok((repo, worktree))
    }

    /// Before a chat is deleted: its agent and those of the helper sessions under it end, and
    /// what it had queued is dropped.
    pub fn stop_session_for_delete(&self, session_id: SessionId) {
        let mut pending = vec![session_id];
        let mut sessions = Vec::new();
        while let Some(parent) = pending.pop() {
            sessions.push(parent);
            pending.extend(
                self.db
                    .list_child_sessions(parent)
                    .unwrap_or_default()
                    .into_iter()
                    .map(|child| child.id),
            );
        }
        for id in sessions.into_iter().rev() {
            self.runtime.stop_session(&id);
            self.runtime.forget_session(&id);
        }
        self.queues.lock().remove(&session_id);
        self.rate_waits.lock().remove(&session_id);
    }

    /// Called on startup: work a previous run left half done cannot continue.
    pub fn recover(&self) {
        let now = self.now();
        match self.db.interrupted_artifacts() {
            Ok(artifacts) => {
                for artifact in artifacts {
                    let _ = self.db.update_artifact(
                        artifact.id,
                        ArtifactStatus::Failed,
                        None,
                        None,
                        Some("Interrupted: the app closed while this was running. Retry it."),
                        &now,
                    );
                }
            }
            Err(error) => eprintln!("ataraxia: could not recover artifacts: {error}"),
        }
    }

    // ---------------------------------------------------------------- runtime events

    /// Feed with every agent event. Cheap and non-blocking: heavy work moves to a thread.
    pub fn on_agent_event(self: &Arc<Self>, event: &AgentEvent) {
        match event {
            AgentEvent::RateLimited {
                session_id,
                turn_id,
                resets_at,
            } => {
                if self
                    .session(*session_id)
                    .is_ok_and(|session| session.kind == SessionKind::Chat)
                {
                    self.rate_waits
                        .lock()
                        .insert(*session_id, (turn_id.0.to_string(), *resets_at, false));
                }
            }
            AgentEvent::TurnDone {
                session_id,
                turn_id,
                ok,
            } => {
                if let Some(waiter) = self.waiters.lock().remove(session_id) {
                    let _ = waiter.send(*ok);
                    return;
                }
                let engine = Arc::clone(self);
                let (session_id, turn_id, ok) = (*session_id, turn_id.0.to_string(), *ok);
                std::thread::spawn(move || engine.turn_finished(session_id, &turn_id, ok));
            }
            AgentEvent::Error { session_id, .. } => {
                if let Some(waiter) = self.waiters.lock().remove(session_id) {
                    let _ = waiter.send(false);
                }
            }
            _ => {}
        }
    }

    /// Records where the working tree stands when a turn begins, so its changes can be told
    /// apart from whatever the user did between turns.
    pub fn turn_started(&self, session_id: SessionId) {
        let result = (|| -> Result<()> {
            let session = self.session(session_id)?;
            // A change delegated through BTW is the chat's work too: its edits are watched
            // from here, and become a checkpoint of the chat that asked for them.
            let owner = match (session.kind, session.parent_session_id) {
                (SessionKind::Chat, _) => session.clone(),
                (SessionKind::Delegate, Some(parent)) => self.session(parent)?,
                _ => return Ok(()),
            };
            // Every repository of the workspace: the agent may change any of them.
            for target in self.session_targets(&owner)? {
                let rev = match self
                    .git
                    .snapshot(&target.path, &format!("turn-base/{}", session_id.0))
                {
                    Ok(rev) => rev,
                    Err(error) => {
                        eprintln!("ataraxia: could not mark the turn start: {error}");
                        continue;
                    }
                };
                self.db
                    .set_preference(&turn_base_key(session_id, target.repository_id), &rev)?;
            }
            Ok(())
        })();
        if let Err(error) = result {
            eprintln!("ataraxia: could not mark the turn start: {error}");
        }
    }

    /// Resets the refusal auto-continuation counter when the developer speaks.
    pub fn reset_refusal_continuations(&self, session_id: SessionId) {
        self.refusal_continuations.lock().remove(&session_id);
    }

    /// When a harness (notably `agy` over ACP) terminates the turn immediately after a refusal
    /// without producing a reply, enqueue a hidden continuation so the loop does not stall.
    fn continue_after_refusal(&self, session: &ChatSession, turn_id: &str, ok: bool) -> bool {
        if !ok || !self.queue(session.id).items.is_empty() {
            return false;
        }
        let items = self
            .runtime
            .snapshot(&session.id)
            .map(|snap| snap.items)
            .ok()
            .filter(|items| !items.is_empty())
            .or_else(|| self.db.list_chat_items(session.id).ok())
            .unwrap_or_default();
        let last_refusal = items.iter().rposition(|item| {
            matches!(
                item,
                ChatItem::Message(message)
                    if message.role == ChatRole::System
                        && message.turn_id.map(|id| id.0.to_string()).as_deref() == Some(turn_id)
                        && message.text.starts_with("Refused:")
            )
        });
        let Some(refusal_at) = last_refusal else {
            self.refusal_continuations.lock().remove(&session.id);
            return false;
        };
        let answered_after = items[refusal_at + 1..].iter().any(|item| {
            matches!(
                item,
                ChatItem::Message(message)
                    if message.role == ChatRole::Assistant && !message.text.trim().is_empty()
            )
        });
        if answered_after {
            self.refusal_continuations.lock().remove(&session.id);
            return false;
        }
        const MAX_REFUSAL_CONTINUATIONS: u8 = 3;
        let mut counts = self.refusal_continuations.lock();
        let count = counts.entry(session.id).or_insert(0);
        if *count >= MAX_REFUSAL_CONTINUATIONS {
            return false;
        }
        *count += 1;
        drop(counts);
        self.enqueue_hidden_notice(
            session.id,
            "The previous action was refused as noted above. Do not stop: continue your task with a safe alternative or `run_outside_sandbox` if needed, and list any refusals at the end of your reply.",
        )
        .is_ok()
    }

    fn turn_finished(self: &Arc<Self>, session_id: SessionId, turn_id: &str, ok: bool) {
        self.automation_turn_done(session_id, turn_id, ok);
        let Ok(session) = self.session(session_id) else {
            return;
        };

        match session.kind {
            SessionKind::Chat => {
                if let Err(error) = self.record_turn_checkpoint(&session, turn_id) {
                    eprintln!("ataraxia: checkpoint failed: {error}");
                }
                if ok {
                    let mut waits = self.rate_waits.lock();
                    if waits.get(&session_id).is_some_and(|wait| wait.0 == turn_id) {
                        waits.remove(&session_id);
                    }
                }
                // The linters of `.agents/` read what the turn changed; what they find goes first
                // in the queue, so the work is not over yet.
                if ok {
                    if let Err(error) = self.lint_turn(&session, turn_id) {
                        eprintln!("ataraxia: could not run the linters: {error}");
                    }
                }
                // If the harness ended the turn right after a refusal without answering (e.g. agy
                // aborting on ACP `reject_once`), queue a hidden continuation so the loop goes on.
                let continued_refusal = self.continue_after_refusal(&session, turn_id, ok);
                // With nothing queued behind it, the end of the work is where the list of the
                // files it changed goes (a limit that will continue the work is not the end).
                let last_of_the_work = !continued_refusal
                    && self.queue(session_id).items.is_empty()
                    && !self.rate_waits.lock().contains_key(&session_id);
                // The next message waits behind a continuation when a limit stopped this turn.
                self.queue_advance(session_id, ok);
                if last_of_the_work {
                    if self.plan_execute_suppresses_changes(session_id, turn_id) {
                        if let Err(error) = self.advance_changes_marker(session_id) {
                            eprintln!("ataraxia: could not advance changes marker: {error}");
                        }
                    } else {
                        if let Err(error) = self.summarize_changes(session_id, turn_id) {
                            eprintln!(
                                "ataraxia: could not list the files the agent changed: {error}"
                            );
                        }
                        // The judges read the whole change once it is over.
                        if ok {
                            self.judge_work(&session, turn_id);
                        }
                    }
                }
                // On a multitask run, what came for this agent while it worked reaches it now.
                self.workbench_turn_finished(session_id, turn_id, ok);
                self.checklist_turn_finished(session_id, ok);
                if ok {
                    self.title_chat(&session);
                }
                if !ok {
                    let mut waits = self.rate_waits.lock();
                    if let Some(wait) = waits.get_mut(&session_id) {
                        if wait.0 == turn_id {
                            wait.2 = true;
                        }
                    }
                }
            }
            SessionKind::Btw => self.btw_turn_finished(session_id, ok),
            SessionKind::Delegate => {
                if let Some(parent) = session
                    .parent_session_id
                    .and_then(|parent| self.session(parent).ok())
                {
                    if let Err(error) = self.record_checkpoint_of(&parent, session_id, turn_id) {
                        eprintln!("ataraxia: checkpoint of a delegated change failed: {error}");
                    }
                }
                self.btw_turn_finished(session_id, ok)
            }
            _ => {}
        }
        // After what the kind of session does with its turn, so a delegated change is a checkpoint
        // before the agent that asked for it is told it is done.
        self.subagent_turn_finished(session_id, turn_id, ok);
    }

    // ---------------------------------------------------------------- checkpoints

    /// One checkpoint for every repository of the workspace the turn changed.
    fn record_turn_checkpoint(
        self: &Arc<Self>,
        session: &ChatSession,
        turn_id: &str,
    ) -> Result<()> {
        self.record_checkpoint_of(session, session.id, turn_id)
    }

    /// Like [`Self::record_turn_checkpoint`], for the turn of `worker` (a chat, or a change it
    /// delegated) whose changes belong to the checkpoints of `session`.
    fn record_checkpoint_of(
        self: &Arc<Self>,
        session: &ChatSession,
        worker: SessionId,
        turn_id: &str,
    ) -> Result<()> {
        for target in self.session_targets(session)? {
            let key = turn_base_key(worker, target.repository_id);
            let Some(base) = self
                .db
                .get_preference(&key)?
                .filter(|value| !value.is_empty())
            else {
                continue;
            };
            // A turn ends once: forget the base so a stray event cannot record it twice.
            self.db.set_preference(&key, "")?;
            let head = match self
                .git
                .snapshot(&target.path, &format!("turn-head/{}/{turn_id}", worker.0))
            {
                Ok(head) => head,
                Err(error) => {
                    eprintln!("ataraxia: could not read a repository after the turn: {error}");
                    continue;
                }
            };
            if self.git.tree_id(&target.path, &base)? == self.git.tree_id(&target.path, &head)? {
                continue;
            }
            let checkpoint = self.create_checkpoint(
                session,
                &target,
                base,
                head,
                CheckpointSource::Turn,
                Some(turn_id),
            )?;
            self.process_checkpoint(&checkpoint);
        }
        Ok(())
    }

    pub(crate) fn create_checkpoint(
        &self,
        session: &ChatSession,
        target: &Target,
        base: String,
        head: String,
        source: CheckpointSource,
        turn_id: Option<&str>,
    ) -> Result<Checkpoint> {
        self.create_checkpoint_labeled(
            session, target, base, head, source, turn_id, None, None, true,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn create_checkpoint_labeled(
        &self,
        session: &ChatSession,
        target: &Target,
        base: String,
        head: String,
        source: CheckpointSource,
        turn_id: Option<&str>,
        base_label: Option<String>,
        head_label: Option<String>,
        head_live: bool,
    ) -> Result<Checkpoint> {
        let files = self.git.changed_files(&target.path, &base, &head)?;
        let seq = self
            .db
            .latest_checkpoint(session.id)?
            .map_or(1, |latest| latest.seq + 1);
        let checkpoint = Checkpoint {
            id: CheckpointId::new(),
            session_id: session.id,
            repository_id: target.repository_id,
            worktree_id: target.worktree_id,
            seq,
            base_rev: base,
            head_rev: head,
            source,
            turn_id: turn_id.map(str::to_string),
            files,
            status: ArtifactStatus::Running,
            created_at: self.now(),
            base_label,
            head_label,
            head_live,
        };
        self.db.create_checkpoint(&checkpoint)?;
        self.sink.emit_insight(InsightEvent::Checkpoint {
            session_id: session.id,
            checkpoint_id: checkpoint.id,
        });
        Ok(checkpoint)
    }

    /// The syntax-aware, fact-based review priority of a checkpoint.
    pub(crate) fn static_priority(&self, checkpoint: &Checkpoint) -> super::review::ReviewPriority {
        let root = self
            .db
            .get_worktree(checkpoint.worktree_id)
            .ok()
            .flatten()
            .map(|worktree| worktree.path);
        match root {
            Some(root) => {
                super::units::compute(self.git.as_ref(), self.syntax.as_ref(), &root, checkpoint)
            }
            None => prioritize(&checkpoint.files),
        }
    }

    /// What a new checkpoint gets without anyone asking: the review queue, which is computed from
    /// the code in an instant. Decisions are never generated
    /// here: the reviewer asks for them (or the agent records them in the chat).
    pub(crate) fn process_checkpoint(self: &Arc<Self>, checkpoint: &Checkpoint) {
        let now = self.now();
        let priority = self.static_priority(checkpoint);
        let review = Artifact {
            id: ArtifactId::new(),
            session_id: checkpoint.session_id,
            checkpoint_id: checkpoint.id,
            kind: ArtifactKind::ReviewPriority,
            dedupe_key: String::new(),
            version: 1,
            status: ArtifactStatus::Ready,
            content: serde_json::to_value(&priority).unwrap_or(Value::Null),
            provenance: json!({ "generator": "tree-sitter+heuristics", "version": PRIORITY_VERSION }),
            error: None,
            created_at: now.clone(),
            updated_at: now.clone(),
        };
        if let Ok((stored, _)) = self.db.ensure_artifact(&review) {
            self.emit_artifact(&stored);
        }
        let _ = self
            .db
            .update_checkpoint_status(checkpoint.id, ArtifactStatus::Ready);
    }

    pub(crate) fn emit_artifact(&self, artifact: &Artifact) {
        self.sink.emit_insight(InsightEvent::Artifact {
            session_id: artifact.session_id,
            artifact_id: artifact.id,
            kind: artifact.kind,
            status: artifact.status,
        });
    }

    pub(crate) fn set_artifact(
        &self,
        id: ArtifactId,
        status: ArtifactStatus,
        content: Option<&Value>,
        provenance: Option<&Value>,
        error: Option<&str>,
    ) -> Result<Artifact> {
        self.db
            .update_artifact(id, status, content, provenance, error, &self.now())?;
        let artifact = self
            .db
            .get_artifact(id)?
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "artifact not found"))?;
        self.emit_artifact(&artifact);
        Ok(artifact)
    }

    // ---------------------------------------------------------------- hidden sessions

    /// Creates the hidden child of `parent` that runs a task.
    pub(crate) fn hidden_session(
        &self,
        parent: &ChatSession,
        kind: SessionKind,
        title: &str,
    ) -> Result<ChatSession> {
        self.hidden_session_with(parent, kind, title, None, None)
    }

    /// Like [`Self::hidden_session`], on another provider and model than the parent's.
    pub(crate) fn hidden_session_with(
        &self,
        parent: &ChatSession,
        kind: SessionKind,
        title: &str,
        provider: Option<crate::domain::agent::ProviderKind>,
        model: Option<String>,
    ) -> Result<ChatSession> {
        let now = self.now();
        let session = ChatSession {
            id: SessionId::new(),
            workspace_id: parent.workspace_id,
            repository_id: parent.repository_id,
            worktree_id: parent.worktree_id,
            provider: provider.unwrap_or(parent.provider),
            title: title.to_string(),
            status: SessionStatus::Idle,
            model,
            effort: None,
            agent: None,
            // A helper runs under the account of its chat, unless it is on another harness.
            profile: match provider {
                Some(other) if other != parent.provider => None,
                _ => parent.profile.clone(),
            },
            kind,
            parent_session_id: Some(parent.id),
            created_at: now.clone(),
            updated_at: now,
            last_opened_at: None,
        };
        self.db.create_session(&session)?;
        // A hidden helper looks at the same repositories its chat does.
        let others = self.db.session_worktrees(parent.id)?;
        if !others.is_empty() {
            self.db.set_session_worktrees(session.id, &others)?;
        }
        Ok(session)
    }

    /// Sends one prompt to a hidden session and waits for its answer text.
    pub(crate) fn ask_and_wait(&self, session: &ChatSession, prompt: &str) -> Result<String> {
        self.ask_and_wait_within(session, prompt, self.task_timeout)
    }

    /// Like [`Self::ask_and_wait`], giving up after `timeout`.
    pub(crate) fn ask_and_wait_within(
        &self,
        session: &ChatSession,
        prompt: &str,
        timeout: Duration,
    ) -> Result<String> {
        self.ask_session(session, prompt, timeout, false)
    }

    /// Asks a hidden session and leaves its process running for the next question, unless this
    /// one failed. `keep` says whether the session outlives the answer.
    pub(crate) fn ask_session(
        &self,
        session: &ChatSession,
        prompt: &str,
        timeout: Duration,
        keep: bool,
    ) -> Result<String> {
        let (sender, receiver) = mpsc::channel();
        self.waiters.lock().insert(session.id, sender);
        let outcome = (|| -> Result<bool> {
            self.runtime.start_session(session)?;
            self.runtime.prompt(&session.id, prompt)?;
            receiver
                .recv_timeout(timeout)
                .map_err(|_| Error::new(ErrorCode::Agent, "the agent took too long to answer"))
        })();
        self.waiters.lock().remove(&session.id);
        let answer = self.last_answer(&session.id);
        // A session that did not answer cleanly is not trusted with the next question.
        if !keep || !matches!(outcome, Ok(true)) {
            self.runtime.stop_session(&session.id);
        }
        match outcome? {
            true => answer
                .filter(|text| !text.trim().is_empty())
                .ok_or_else(|| Error::new(ErrorCode::Agent, "the agent returned no answer")),
            false => Err(Error::new(
                ErrorCode::Agent,
                "the agent could not finish the task",
            )),
        }
    }

    /// The assistant text of the last turn of a session.
    pub(crate) fn last_answer(&self, session_id: &SessionId) -> Option<String> {
        self.last_interaction(session_id).map(|(_, answer)| answer)
    }

    /// The developer's latest message and the assistant text that answers it.
    pub(crate) fn last_interaction(&self, session_id: &SessionId) -> Option<(String, String)> {
        let items = self
            .runtime
            .snapshot(session_id)
            .map(|snapshot| snapshot.items)
            .ok()
            .filter(|items| !items.is_empty())
            .or_else(|| self.db.list_chat_items(*session_id).ok())?;
        let last_user = items.iter().rposition(
            |item| matches!(item, ChatItem::Message(message) if message.role == ChatRole::User),
        )?;
        let question = match &items[last_user] {
            ChatItem::Message(message) => message.text.clone(),
            _ => return None,
        };
        let answer = items[last_user + 1..]
            .iter()
            .filter_map(|item| match item {
                ChatItem::Message(message) if message.role == ChatRole::Assistant => {
                    Some(message.text.clone())
                }
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("\n\n");
        Some((question, answer))
    }
}

impl crate::api::WorktreeControl for Engine {
    fn list(&self, session_id: SessionId, args: &Value) -> Result<Value> {
        let session = self.session(session_id)?;
        let repo_arg = args.get("repository").and_then(Value::as_str);
        let (repo, active_wt) = self.resolve_mcp_repository(&session, repo_arg)?;
        let service = crate::app::workspace::WorkspaceService {
            window: None,
            git: self.git.as_ref(),
            store: self.db.as_ref(),
        };
        let worktrees = service.sync_worktrees(repo.id, &repo.root, &self.now())?;
        let branches = self.git.list_branches(&active_wt.path).unwrap_or_default();
        let all_chats = session
            .workspace_id
            .and_then(|ws| self.db.list_workspace_sessions(ws).ok())
            .unwrap_or_default();
        let wt_rows: Vec<Value> = worktrees
            .iter()
            .map(|wt| {
                let is_main = crate::app::worktrees::is_main_worktree(&repo.root, &wt.path);
                let owner = all_chats.iter().find(|chat| {
                    chat.id != session.id
                        && (chat.worktree_id == wt.id
                            || self
                                .db
                                .session_worktrees(chat.id)
                                .unwrap_or_default()
                                .contains(&wt.id))
                });
                json!({
                    "id": wt.id.0.to_string(),
                    "path": wt.path.display().to_string(),
                    "branch": wt.branch,
                    "is_main": is_main,
                    "active_for_this_chat": wt.id == active_wt.id,
                    "used_by_chat": owner.map(|c| c.title.clone()),
                })
            })
            .collect();
        let branch_rows: Vec<Value> = branches
            .iter()
            .map(|branch| {
                let wt_id = branch.worktree_path.as_ref().and_then(|path| {
                    worktrees
                        .iter()
                        .find(|w| w.path == *path)
                        .map(|w| w.id.0.to_string())
                });
                json!({
                    "name": branch.name,
                    "current": branch.current,
                    "worktree_id": wt_id,
                })
            })
            .collect();
        Ok(json!({
            "repository": repo.name,
            "active_worktree_id": active_wt.id.0.to_string(),
            "active_path": active_wt.path.display().to_string(),
            "active_branch": active_wt.branch,
            "tmp_dir": crate::app::worktrees::tmp_dir(&active_wt.path).display().to_string(),
            "worktrees": wt_rows,
            "branches": branch_rows,
        }))
    }

    fn create(&self, session_id: SessionId, args: &Value) -> Result<Value> {
        let session = self.session(session_id)?;
        let branch = args
            .get("branch")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .ok_or_else(|| Error::new(ErrorCode::Invalid, "`branch` is required"))?;
        let base = args
            .get("base")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|v| !v.is_empty());
        let repo_arg = args.get("repository").and_then(Value::as_str);
        let switch = args.get("switch").and_then(Value::as_bool).unwrap_or(true);
        let (repo, active_wt) = self.resolve_mcp_repository(&session, repo_arg)?;
        let resolved_base = base
            .map(str::to_string)
            .or_else(|| active_wt.branch.clone())
            .or_else(|| self.git.default_branch(&repo.root))
            .unwrap_or_else(|| "HEAD".to_string());
        let service = crate::app::workspace::WorkspaceService {
            window: None,
            git: self.git.as_ref(),
            store: self.db.as_ref(),
        };
        let snapshot = service.open_branch_worktree_for(
            active_wt.id,
            branch,
            Some(&resolved_base),
            switch.then_some(session_id),
        )?;
        let created = snapshot
            .selected_worktree_id
            .and_then(|id| self.db.get_worktree(id).ok().flatten())
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "created worktree not found"))?;
        let tmp = crate::app::worktrees::ensure_tmp_dir(&created.path)
            .unwrap_or_else(|_| crate::app::worktrees::tmp_dir(&created.path));
        if let Some(workspace_id) = session.workspace_id {
            self.sink
                .emit_insight(InsightEvent::Sessions { workspace_id });
        }
        Ok(json!({
            "repository": repo.name,
            "worktree_id": created.id.0.to_string(),
            "path": created.path.display().to_string(),
            "branch": created.branch,
            "tmp_dir": tmp.display().to_string(),
            "switched": switch,
            "note": if switch {
                "This chat is now bound to the new worktree (already writable inside the sandbox). The harness process will restart in this working directory on the next turn."
            } else {
                "Worktree created inside the sandbox without switching this chat."
            }
        }))
    }

    fn switch(&self, session_id: SessionId, args: &Value) -> Result<Value> {
        let session = self.session(session_id)?;
        let worktree_id_arg = args
            .get("worktree_id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|v| !v.is_empty());
        let branch_arg = args
            .get("branch")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|v| !v.is_empty());
        let repo_arg = args.get("repository").and_then(Value::as_str);
        if worktree_id_arg.is_none() && branch_arg.is_none() {
            return Err(Error::new(
                ErrorCode::Invalid,
                "provide `worktree_id` or `branch`",
            ));
        }
        let service = crate::app::workspace::WorkspaceService {
            window: None,
            git: self.git.as_ref(),
            store: self.db.as_ref(),
        };
        let snapshot = if let Some(raw_id) = worktree_id_arg {
            let id = WorktreeId(
                uuid::Uuid::parse_str(raw_id)
                    .map_err(|_| Error::new(ErrorCode::Invalid, "invalid `worktree_id`"))?,
            );
            service.switch_session_worktree(session_id, id, false)?
        } else {
            let branch = branch_arg.unwrap();
            let (_, active_wt) = self.resolve_mcp_repository(&session, repo_arg)?;
            service.select_branch_for(active_wt.id, branch, Some(session_id), false)?
        };
        let target = snapshot
            .selected_worktree_id
            .and_then(|id| self.db.get_worktree(id).ok().flatten())
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "target worktree not found"))?;
        let repo = self
            .db
            .get_repository(target.repository_id)?
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "repository not found"))?;
        let tmp = crate::app::worktrees::ensure_tmp_dir(&target.path)
            .unwrap_or_else(|_| crate::app::worktrees::tmp_dir(&target.path));
        if let Some(workspace_id) = session.workspace_id {
            self.sink
                .emit_insight(InsightEvent::Sessions { workspace_id });
        }
        Ok(json!({
            "repository": repo.name,
            "worktree_id": target.id.0.to_string(),
            "path": target.path.display().to_string(),
            "branch": target.branch,
            "tmp_dir": tmp.display().to_string(),
            "note": "Active worktree switched for this chat only. The harness process will restart in this working directory on the next turn."
        }))
    }
}

/// Forwards agent events to the UI and lets the engine react to them. The engine is attached
/// afterwards because it needs the agent host, which needs this sink.
pub struct TeeEventSink {
    inner: Arc<dyn crate::ports::EventSink>,
    engine: std::sync::OnceLock<std::sync::Weak<Engine>>,
}

impl TeeEventSink {
    pub fn new(inner: Arc<dyn crate::ports::EventSink>) -> Self {
        Self {
            inner,
            engine: std::sync::OnceLock::new(),
        }
    }

    pub fn attach(&self, engine: &Arc<Engine>) {
        let _ = self.engine.set(Arc::downgrade(engine));
    }
}

impl crate::ports::EventSink for TeeEventSink {
    fn emit_agent(&self, event: AgentEvent) {
        if let Some(engine) = self.engine.get().and_then(std::sync::Weak::upgrade) {
            engine.on_agent_event(&event);
        }
        self.inner.emit_agent(event);
    }
}
