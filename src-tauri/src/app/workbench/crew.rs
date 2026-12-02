//! Starting and ending a run, and making its workers.

use std::collections::BTreeMap;
use std::path::Path;

use serde::Serialize;
use serde_json::{Value, json};

use super::{Seat, blank_entry, clip, invalid, str_arg};
use crate::app::engine::Engine;
use crate::app::workspace::WorkspaceService;
use crate::app::worktrees::{branch_for, destination_for, explain, slug};
use crate::domain::ids::{CrewId, SessionId};
use crate::domain::time::now_rfc3339;
use crate::domain::workbench::{MAX_GOAL, MAX_TASK, MAX_WORKERS, clean_text};
use crate::domain::{
    ChatSession, Crew, EntryKind, Error, ErrorCode, InsightEvent, Result, Role, SessionKind,
    SessionStatus, WorkbenchMember,
};
use crate::ports::WorktreeRequest;

/// Where a chat stands on multitask, as the window shows it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MultitaskState {
    pub crew_id: CrewId,
    pub role: Role,
    /// The chat that started the run.
    pub manager: SessionId,
    pub goal: String,
    pub workers: usize,
}

/// A name for a worker: one line, not long.
fn clean_name(value: &str) -> Result<String> {
    let name = value.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() {
        return Err(invalid("`name` is required: a short name for the worker"));
    }
    if name.chars().count() > 40 || name.chars().any(char::is_control) {
        return Err(invalid("`name` is one short line, at most 40 characters"));
    }
    Ok(name)
}

/// A branch or a start point, as git takes it without surprises.
fn clean_ref(value: &str, what: &str) -> Result<String> {
    let value = value.trim();
    let fine = !value.is_empty()
        && value.len() <= 100
        && !value.starts_with(['-', '/'])
        && !value.ends_with(['/', '.'])
        && !value.contains("..")
        && !value.contains("//")
        && !value.ends_with(".lock")
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._/-".contains(c));
    if fine {
        Ok(value.to_string())
    } else {
        Err(invalid(format!(
            "`{what}` is a plain git name: letters, digits and . _ / -"
        )))
    }
}

fn same_place(a: &Path, b: &Path) -> bool {
    a == b
        || match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
            (Ok(a), Ok(b)) => a == b,
            _ => false,
        }
}

/// The first message of a worker: who it is, where it works, and its task.
fn worker_prompt(
    name: &str,
    manager: &str,
    path: &Path,
    branch: &str,
    copied: bool,
    task: &str,
) -> String {
    format!(
        "[Multitask] You are \"{name}\", one of the agents that \"{manager}\" started to work in parallel on what the developer asked. You work in {} on branch {branch}, a worktree of your own{}. The others work at the same time and may touch the same files.\n\nYour task:\n{task}",
        path.display(),
        if copied {
            ", with the dependencies and build output copied in: you can build and test at once"
        } else {
            ", made without the dependencies and build output: install them before you build"
        }
    )
}

impl Engine {
    /// Where the chat stands: the manager of a run, a worker of one, or neither. A run that ended
    /// does not count.
    pub fn multitask_state(&self, session_id: SessionId) -> Result<Option<MultitaskState>> {
        let Some(member) = self.db.workbench_member(session_id)? else {
            return Ok(None);
        };
        let Some(crew) = self.db.workbench_crew(member.crew_id)? else {
            return Ok(None);
        };
        if !crew.is_open() {
            return Ok(None);
        }
        let workers = self
            .db
            .workbench_members(crew.id)?
            .iter()
            .filter(|other| other.role == Role::Worker)
            .count();
        Ok(Some(MultitaskState {
            crew_id: crew.id,
            role: member.role,
            manager: crew.manager,
            goal: crew.goal,
            workers,
        }))
    }

    /// The chat becomes the manager of a new run, or already is of one that goes on. `goal` is what
    /// the developer asked for with the command, if they said.
    pub fn multitask_start(
        &self,
        session_id: SessionId,
        goal: Option<&str>,
    ) -> Result<MultitaskState> {
        let session = self.session(session_id)?;
        if session.kind != SessionKind::Chat {
            return Err(invalid("only a chat can start a multitask run"));
        }
        let workspace_id = session
            .workspace_id
            .ok_or_else(|| invalid("this chat is not in a workspace"))?;
        let goal = goal
            .map(str::trim)
            .filter(|goal| !goal.is_empty())
            .map(|goal| clip(goal, MAX_GOAL))
            .unwrap_or_default();
        let crew = {
            let _write = self.workbench.write.lock();
            if let Some(state) = self.multitask_state(session_id)? {
                if state.role == Role::Worker {
                    return Err(invalid(
                        "this chat is a worker of a multitask run: it cannot start another",
                    ));
                }
                return Ok(state);
            }
            let now = now_rfc3339()?;
            let mut base = BTreeMap::new();
            for target in self.session_targets(&session)? {
                if let Ok(rev) = self.git.head_rev(&target.path) {
                    base.insert(target.repository_id.0.to_string(), rev.trim().to_string());
                }
            }
            let crew = Crew {
                id: CrewId::new(),
                workspace_id,
                manager: session_id,
                goal: goal.clone(),
                created_at: now.clone(),
                closed_at: None,
            };
            self.db.workbench_crew_put(&crew)?;
            // The row of a chat that managed an earlier run moves on to this one.
            self.db.workbench_member_put(&WorkbenchMember {
                session_id,
                crew_id: crew.id,
                role: Role::Manager,
                joined_at: now,
                base,
                cursor: 0,
                seen_at: None,
                briefed: false,
                branch: None,
                worktree: None,
            })?;
            self.workbench.woken.lock().remove(&session_id);
            let text = if goal.is_empty() {
                "Multitask started".to_string()
            } else {
                format!("Multitask started: {}", clip(&goal, 280))
            };
            let entry = blank_entry(crew.id, None, EntryKind::Event, text)?;
            self.db.workbench_entry_add(&entry)?;
            crew
        };
        self.emit_workbench(&crew);
        self.multitask_state(session_id)?
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "the run was not kept"))
    }

    /// The manager ends its run: the chats leave the board, which stays to be read. The workers
    /// that are working finish what they are doing as ordinary chats.
    pub fn multitask_stop(&self, session_id: SessionId) -> Result<()> {
        let Some(state) = self.multitask_state(session_id)? else {
            return Ok(());
        };
        if state.role != Role::Manager {
            return Err(invalid(
                "only the chat that started the run can end it: this one is a worker",
            ));
        }
        let crew = {
            let _write = self.workbench.write.lock();
            let mut crew = self
                .db
                .workbench_crew(state.crew_id)?
                .ok_or_else(|| Error::new(ErrorCode::NotFound, "that run is gone"))?;
            crew.closed_at = Some(now_rfc3339()?);
            self.db.workbench_crew_put(&crew)?;
            let entry = blank_entry(
                crew.id,
                None,
                EntryKind::Event,
                "Multitask ended".to_string(),
            )?;
            self.db.workbench_entry_add(&entry)?;
            crew
        };
        self.emit_workbench(&crew);
        Ok(())
    }

    /// The manager makes a worker: a worktree made with `git parhel`, a chat in it, and the task as
    /// its first message.
    pub fn workbench_spawn_by(&self, manager_id: SessionId, args: &Value) -> Result<Value> {
        // One at a time: the manager may ask for several in one go, and git takes its locks per
        // worktree made.
        let _one_at_a_time = self.workbench.spawning.lock();
        let name = clean_name(str_arg(args, "name").ok_or_else(|| invalid("`name` is required"))?)?;
        let task = clean_text(
            str_arg(args, "task").ok_or_else(|| invalid("`task` is required"))?,
            MAX_TASK,
            "task",
        )?;
        let branch_wanted = str_arg(args, "branch")
            .filter(|branch| !branch.trim().is_empty())
            .map(|branch| clean_ref(branch, "branch"))
            .transpose()?;
        let start = str_arg(args, "start")
            .filter(|start| !start.trim().is_empty())
            .map(|start| clean_ref(start, "start"))
            .transpose()?;
        let allow_dirty = args
            .get("allow_dirty")
            .and_then(Value::as_bool)
            .unwrap_or(false);

        let (board, index) = self.seated(manager_id)?;
        let manager: &Seat = &board.seats[index];
        if !manager.is_manager() {
            return Err(invalid(
                "only the manager creates workers: this chat is a worker of the run",
            ));
        }
        let workers = board.workers().count();
        if workers >= MAX_WORKERS {
            return Err(invalid(format!(
                "a run has at most {MAX_WORKERS} workers: wait for one to finish and give it more to do"
            )));
        }
        if board
            .seats
            .iter()
            .any(|seat| seat.label.eq_ignore_ascii_case(&name))
        {
            return Err(invalid(format!(
                "there is an agent called \"{name}\" on this run already: choose another name"
            )));
        }
        let worktrees =
            self.workbench.worktrees.get().ok_or_else(|| {
                Error::new(ErrorCode::Unsupported, "worktrees cannot be made here")
            })?;

        let session = &manager.session;
        let repository = self
            .db
            .get_repository(session.repository_id)?
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "repository not found"))?;
        let source = self.worktree_path(session)?;
        let slug = slug(&name);
        let branch = branch_wanted.unwrap_or_else(|| branch_for(&slug));
        let destination = destination_for(&source, &slug, |path| path.exists());
        let made = worktrees
            .add(&WorktreeRequest {
                source: source.clone(),
                destination,
                branch: branch.clone(),
                start,
                allow_dirty,
            })
            .map_err(|error| Error::new(error.code, explain(&error.message)))?;

        // From here on the worktree exists: whatever fails is said with where it is.
        let made_path = made.path.display().to_string();
        let finish = || -> Result<(ChatSession, String)> {
            let service = WorkspaceService {
                window: None,
                git: self.git.as_ref(),
                store: self.db.as_ref(),
            };
            let known = service.sync_worktrees(repository.id, &repository.root, &self.now())?;
            let worktree = known
                .into_iter()
                .find(|worktree| same_place(&worktree.path, &made.path))
                .ok_or_else(|| {
                    Error::new(ErrorCode::NotFound, "git does not list the new worktree")
                })?;
            let now = self.now();
            let worker = ChatSession {
                id: SessionId::new(),
                workspace_id: session.workspace_id,
                repository_id: repository.id,
                worktree_id: worktree.id,
                provider: session.provider,
                title: name.clone(),
                status: SessionStatus::Idle,
                model: session.model.clone(),
                effort: session.effort.clone(),
                agent: None,
                profile: session.profile.clone(),
                kind: SessionKind::Chat,
                parent_session_id: None,
                created_at: now.clone(),
                updated_at: now.clone(),
                last_opened_at: None,
            };
            self.db.create_session(&worker)?;
            // The worker looks at the same other repositories its manager does.
            let others = self.db.session_worktrees(session.id)?;
            if !others.is_empty() {
                self.db.set_session_worktrees(worker.id, &others)?;
            }
            let head = self
                .git
                .head_rev(&made.path)
                .map(|rev| rev.trim().to_string())
                .unwrap_or_default();
            let _write = self.workbench.write.lock();
            let mut base = BTreeMap::new();
            if !head.is_empty() {
                base.insert(repository.id.0.to_string(), head);
            }
            self.db.workbench_member_put(&WorkbenchMember {
                session_id: worker.id,
                crew_id: board.crew.id,
                role: Role::Worker,
                joined_at: now,
                base,
                cursor: 0,
                seen_at: None,
                briefed: false,
                branch: Some(branch.clone()),
                worktree: Some(made_path.clone()),
            })?;
            let mut assigned = blank_entry(
                board.crew.id,
                Some(manager),
                EntryKind::Assign,
                task.clone(),
            )?;
            assigned.to = Some(worker.id.0.to_string());
            assigned.paths = Vec::new();
            self.db.workbench_entry_add(&assigned)?;
            let prompt = worker_prompt(
                &name,
                &manager.label,
                &made.path,
                &branch,
                made.copied_ignored,
                &task,
            );
            Ok((worker, prompt))
        };
        let (worker, prompt) = finish().map_err(|error| {
            Error::new(
                error.code,
                format!(
                    "the worktree {made_path} was made on branch {branch}, but the worker could not be set up: {}",
                    error.message
                ),
            )
        })?;
        self.emit_workbench(&board.crew);
        self.sink.emit_insight(InsightEvent::Sessions {
            workspace_id: board.crew.workspace_id,
        });
        self.enqueue(worker.id, &prompt, Vec::new()).map_err(|error| {
            Error::new(
                error.code,
                format!(
                    "the worker \"{name}\" was set up in {made_path} but could not be started: {}",
                    error.message
                ),
            )
        })?;
        let mut reply = json!({
            "spawned": name,
            "branch": branch,
            "worktree": made_path,
            "dependencies_copied": made.copied_ignored,
            "workers": workers + 1,
            "next": "It is working now. Spawn the others, tell the developer who does what, and end your turn: you are woken when a worker finishes or asks you something.",
        });
        if !made.warnings.is_empty() {
            reply["warnings"] = json!(made.warnings);
        }
        Ok(reply)
    }
}
