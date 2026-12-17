//! Ending a run, and clearing away what it left behind.
//!
//! A run leaves a chat, a worktree (a folder as big as the project, dependencies and all) and a
//! branch for each worker, and once the manager has merged what they made, none of it is worth
//! keeping. Nobody wants to remove it by hand, and the app had no way to: the chats stayed in the
//! list for good.
//!
//! When a run ends, each worker is looked at. Only one whose branch is inside the manager's and
//! whose folder has nothing uncommitted goes (its agent stops, then the worktree, the chat and the
//! branch are removed, and git is the one that refuses if it disagrees). Anything else stays as it
//! is, and the report says why, so nothing a person did not merge is ever thrown away.

use std::path::Path;

use serde::Serialize;
use serde_json::{Value, json};

use super::{Board, Seat, blank_entry, clip, invalid};
use crate::app::engine::Engine;
use crate::domain::ids::SessionId;
use crate::domain::{EntryKind, InsightEvent, Result, SessionKind, SessionStatus};

/// What becomes of one worker when its run ends.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Fate {
    /// Its branch is inside the manager's and its folder has nothing to commit: it can go.
    Merged,
    /// Its agent is in the middle of a turn.
    Working,
    /// Its branch has commits the manager's does not have.
    Unmerged,
    /// Its folder has changes nobody committed.
    Uncommitted,
    /// Left as it is for another reason: see `note`.
    Kept,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkerFate {
    pub session_id: SessionId,
    pub name: String,
    pub branch: Option<String>,
    pub fate: Fate,
    /// Why it stays, in a few words, when it does.
    pub note: Option<String>,
}

/// What ending a run took away and what it left.
#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Cleanup {
    /// The names of the workers whose chat, worktree and branch are gone.
    pub removed: Vec<String>,
    pub kept: Vec<WorkerFate>,
}

impl Cleanup {
    /// One line for the board: what went and what stayed.
    fn line(&self) -> String {
        let mut parts = Vec::new();
        if !self.removed.is_empty() {
            parts.push(format!(
                "Cleaned up {} (chat, worktree and branch): {}",
                count(self.removed.len()),
                self.removed.join(", ")
            ));
        }
        if !self.kept.is_empty() {
            let kept: Vec<String> = self
                .kept
                .iter()
                .map(|worker| match &worker.note {
                    Some(note) => format!("{} ({note})", worker.name),
                    None => worker.name.clone(),
                })
                .collect();
            parts.push(format!("Kept: {}", kept.join("; ")));
        }
        clip(&parts.join(". "), 580)
    }

    /// What the manager is told when it cleans up. The run stays open.
    fn to_json(&self) -> Value {
        json!({
            "run_open": true,
            "removed": self.removed,
            "kept": self.kept.iter().map(|worker| json!({
                "name": worker.name,
                "branch": worker.branch,
                "why": worker.note,
            })).collect::<Vec<_>>(),
            "next": if self.kept.is_empty() {
                "Everything the workers made is merged and cleared away. The run stays open until the developer ends it. Tell the developer what was done, what the checks said and what is left."
            } else {
                "What is listed under `kept` stays as it is. Merge it or ask its worker to finish, then clean up again, or tell the developer. The run stays open until they end it."
            },
        })
    }
}

fn count(workers: usize) -> String {
    if workers == 1 {
        "1 worker".to_string()
    } else {
        format!("{workers} workers")
    }
}

fn busy(status: SessionStatus) -> bool {
    matches!(
        status,
        SessionStatus::Working | SessionStatus::Starting | SessionStatus::WaitingPermission
    )
}

impl Engine {
    /// What would become of each worker if the run ended now. Only the manager may ask.
    pub fn multitask_cleanup_plan(&self, session_id: SessionId) -> Result<Vec<WorkerFate>> {
        let (board, index) = self.seated(session_id)?;
        let manager = &board.seats[index];
        if !manager.is_manager() {
            return Err(invalid(
                "only the chat that started the run can end it: this one is a worker",
            ));
        }
        Ok(self.fates(&board, manager))
    }

    fn fates(&self, board: &Board, manager: &Seat) -> Vec<WorkerFate> {
        let Ok(manager_path) = self.worktree_path(&manager.session) else {
            return Vec::new();
        };
        let manager_branch = self
            .db
            .get_worktree(manager.session.worktree_id)
            .ok()
            .flatten()
            .and_then(|worktree| worktree.branch);
        board
            .workers()
            .map(|worker| self.fate_of(&manager_path, manager_branch.as_deref(), worker))
            .collect()
    }

    fn fate_of(
        &self,
        manager_path: &Path,
        manager_branch: Option<&str>,
        worker: &Seat,
    ) -> WorkerFate {
        let fate = |kind: Fate, note: Option<String>| WorkerFate {
            session_id: worker.session.id,
            name: worker.label.clone(),
            branch: worker.member.branch.clone(),
            fate: kind,
            note,
        };
        if busy(worker.session.status) {
            return fate(Fate::Working, Some("still working".into()));
        }
        let Ok(path) = self.worktree_path(&worker.session) else {
            return fate(Fate::Kept, Some("its folder is not known".into()));
        };
        // Another chat in the same folder would go with it.
        let shared = self
            .db
            .list_sessions(worker.session.repository_id)
            .unwrap_or_default()
            .iter()
            .any(|other| {
                other.id != worker.session.id
                    && other.worktree_id == worker.session.worktree_id
                    && other.kind == SessionKind::Chat
            });
        if shared {
            return fate(Fate::Kept, Some("another chat works in its folder".into()));
        }
        // A folder that is already gone has nothing left to lose.
        if !path.exists() {
            return fate(Fate::Merged, None);
        }
        match self.git.is_clean(&path) {
            Ok(true) => {}
            Ok(false) => {
                return fate(Fate::Uncommitted, Some("changes nobody committed".into()));
            }
            Err(error) => {
                return fate(
                    Fate::Kept,
                    Some(format!(
                        "git could not read its folder: {}",
                        clip(&error.message, 80)
                    )),
                );
            }
        }
        // What the folder stands on, and the branch it was made for, must both be inside the
        // manager's branch. A branch that no longer exists has nothing to merge.
        let mut tips = vec![self.git.head_rev(&path)];
        if let Some(branch) = &worker.member.branch {
            tips.push(self.git.resolve_rev(manager_path, branch));
        }
        for tip in tips.into_iter().flatten() {
            match self.git.is_ancestor(manager_path, &tip, "HEAD") {
                Ok(true) => {}
                Ok(false) => {
                    return fate(
                        Fate::Unmerged,
                        Some(match manager_branch {
                            Some(branch) => format!("commits not in {branch}"),
                            None => "commits that are not merged".into(),
                        }),
                    );
                }
                Err(error) => {
                    return fate(
                        Fate::Kept,
                        Some(format!(
                            "git could not compare its branch: {}",
                            clip(&error.message, 80)
                        )),
                    );
                }
            }
        }
        fate(Fate::Merged, None)
    }

    /// Takes a worker that is merged away: its agent, its worktree, its chat and its branch. The
    /// worktree goes first, since git is the one that may refuse; `Err` says why, with the chat and
    /// the branch still there.
    fn remove_worker(&self, manager_path: &Path, worker: &Seat) -> std::result::Result<(), String> {
        self.stop_session_for_delete(worker.session.id);
        if let Ok(path) = self.worktree_path(&worker.session) {
            if path.exists() {
                self.git
                    .remove_worktree(manager_path, &path)
                    .map_err(|error| clip(&error.message, 120))?;
            }
        }
        self.db
            .delete_session(worker.session.id)
            .map_err(|error| error.message)?;
        // The chats in it went with it (the check above made sure there were none but this one).
        let _ = self.db.delete_worktree(worker.session.worktree_id);
        if let Some(branch) = &worker.member.branch {
            // Git deletes a merged branch only, and says no otherwise: then it simply stays.
            let _ = self.git.delete_merged_branch(manager_path, branch);
        }
        {
            let id = worker.session.id;
            self.workbench.woken.lock().remove(&id);
            self.workbench.nudged.lock().remove(&id);
            self.workbench.activity.lock().remove(&id);
        }
        Ok(())
    }

    /// Removes the workers of the plan that are merged and reports what went and what stayed. The
    /// run is not touched: the caller decides whether it goes on.
    fn clear_merged(&self, board: &Board, manager: &Seat, fates: Vec<WorkerFate>) -> Cleanup {
        let mut report = Cleanup::default();
        let manager_path = self.worktree_path(&manager.session).ok();
        for worker in fates {
            let seat = board.seat(worker.session_id);
            match (worker.fate, seat, &manager_path) {
                (Fate::Merged, Some(seat), Some(manager_path)) => {
                    match self.remove_worker(manager_path, seat) {
                        Ok(()) => report.removed.push(worker.name),
                        Err(why) => report.kept.push(WorkerFate {
                            fate: Fate::Kept,
                            note: Some(format!("git would not remove it: {why}")),
                            ..worker
                        }),
                    }
                }
                _ => report.kept.push(worker),
            }
        }
        if (!report.removed.is_empty() || !report.kept.is_empty())
            && let Ok(entry) = blank_entry(board.crew.id, None, EntryKind::Event, report.line())
        {
            let _ = self.db.workbench_entry_add(&entry);
        }
        self.sink.emit_insight(InsightEvent::Sessions {
            workspace_id: board.crew.workspace_id,
        });
        report
    }

    /// Ends the run of the chat. With `cleanup`, the workers that are merged go (see the module);
    /// the rest stay, and the report says why. The chat must be the manager.
    pub fn multitask_end(&self, session_id: SessionId, cleanup: bool) -> Result<Cleanup> {
        let (board, index) = self.seated(session_id)?;
        let manager = board.seats[index].clone();
        if !manager.is_manager() {
            return Err(invalid(
                "only the chat that started the run can end it: this one is a worker",
            ));
        }
        let fates = if cleanup {
            self.fates(&board, &manager)
        } else {
            Vec::new()
        };
        // Closed first, so nobody is woken for a run that is ending while its workers go.
        self.multitask_stop(session_id)?;
        let report = if cleanup {
            self.clear_merged(&board, &manager, fates)
        } else {
            Cleanup::default()
        };
        self.emit_workbench(&board.crew);
        Ok(report)
    }

    /// The manager has merged and checked: the workers that are merged are cleared away and the run
    /// goes on, so it can start new workers. Only the developer ends a run. Refused while a worker
    /// is in the middle of a turn: the manager waits and asks again.
    pub fn workbench_cleanup_by(&self, manager_id: SessionId) -> Result<Value> {
        let (board, index) = self.seated(manager_id)?;
        let manager = board.seats[index].clone();
        if !manager.is_manager() {
            return Err(invalid(
                "only the chat that started the run can clear it: this one is a worker",
            ));
        }
        let fates = self.fates(&board, &manager);
        if let Some(working) = fates.iter().find(|worker| worker.fate == Fate::Working) {
            return Err(invalid(format!(
                "\"{}\" is still working: wait until it reports done (you are woken), then clean up",
                working.name
            )));
        }
        self.workbench.delegated.lock().insert(manager_id);
        let report = self.clear_merged(&board, &manager, fates);
        self.emit_workbench(&board.crew);
        Ok(report.to_json())
    }
}
