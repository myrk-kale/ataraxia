//! What the window is given: the runs of a workspace, and the one on screen read as a chat.

use serde::Serialize;

use super::watch::{FileRow, Severity};
use super::{Board, FEED, short};
use crate::app::engine::Engine;
use crate::domain::agent::ProviderKind;
use crate::domain::ids::{CrewId, SessionId, WorkspaceId};
use crate::domain::{Crew, Result, Role, SessionStatus, WorkbenchEntry};

/// Where a run stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum CrewState {
    /// Some worker has not reported, or there is none yet.
    Running,
    /// Every worker has reported: the manager joins their work.
    Finished,
    /// The developer ended it.
    Ended,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CrewSummary {
    pub id: CrewId,
    pub manager: SessionId,
    pub manager_title: String,
    pub goal: String,
    pub created_at: String,
    pub closed_at: Option<String>,
    pub workers: usize,
    pub state: CrewState,
}

/// A chat of the run.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemberView {
    pub session_id: SessionId,
    pub title: String,
    pub role: Role,
    pub provider: ProviderKind,
    pub status: SessionStatus,
    pub branch: Option<String>,
    pub worktree: Option<String>,
    pub files_changed: usize,
    pub additions: u32,
    pub deletions: u32,
    pub last_post_at: Option<String>,
    /// The newest entry its agent has been handed: what is past it, addressed to it, it has not read.
    pub read_seq: i64,
    /// A worker whose last word is `done`.
    pub reported: bool,
    pub problem: Option<String>,
}

/// A chat that is on a run that goes on, for the list of chats to show a worker under its manager.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RosterEntry {
    pub session_id: SessionId,
    pub crew_id: CrewId,
    /// The chat that started the run.
    pub manager: SessionId,
    pub role: Role,
    /// A worker whose last word is `done`.
    pub reported: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryView {
    #[serde(flatten)]
    pub entry: WorkbenchEntry,
    pub short_id: String,
    pub to_label: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CrewDetail {
    #[serde(flatten)]
    pub summary: CrewSummary,
    pub members: Vec<MemberView>,
    /// Oldest first: it is read as a chat.
    pub entries: Vec<EntryView>,
    /// Files more than one worker changed.
    pub shared: Vec<FileRow>,
    pub latest_seq: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkbenchView {
    pub workspace_id: WorkspaceId,
    /// Every run of the chat, the newest first.
    pub crews: Vec<CrewSummary>,
    /// The one asked for, else the one that goes on, else the latest.
    pub crew: Option<CrewDetail>,
}

impl Engine {
    fn crew_summary(&self, crew: &Crew, board: Option<&Board>) -> CrewSummary {
        let manager_title = self
            .session(crew.manager)
            .map(|session| session.title)
            .unwrap_or_default();
        let workers = match board {
            Some(board) => board.workers().count(),
            None => self
                .db
                .workbench_members(crew.id)
                .map(|members| members.iter().filter(|m| m.role == Role::Worker).count())
                .unwrap_or_default(),
        };
        let state = if !crew.is_open() {
            CrewState::Ended
        } else if board.is_some_and(Board::all_reported) {
            CrewState::Finished
        } else {
            CrewState::Running
        };
        CrewSummary {
            id: crew.id,
            manager: crew.manager,
            manager_title,
            goal: crew.goal.clone(),
            created_at: crew.created_at.clone(),
            closed_at: crew.closed_at.clone(),
            workers,
            state,
        }
    }

    /// Who is on a run that goes on in the workspace. Cheap: it reads the board, not the worktrees.
    pub fn multitask_roster(&self, workspace_id: WorkspaceId) -> Result<Vec<RosterEntry>> {
        let mut roster = Vec::new();
        for crew in self
            .db
            .workbench_crews(workspace_id)?
            .into_iter()
            .filter(Crew::is_open)
        {
            let board = self.board(crew.id)?;
            for seat in &board.seats {
                roster.push(RosterEntry {
                    session_id: seat.session.id,
                    crew_id: crew.id,
                    manager: crew.manager,
                    role: seat.member.role,
                    reported: !seat.is_manager() && board.reported(seat.session.id),
                });
            }
        }
        Ok(roster)
    }

    /// The runs of a chat (the ones it started, and the one it is a worker of) and the one on
    /// screen. With no chat, every run of the workspace.
    pub fn workbench_view(
        &self,
        workspace_id: WorkspaceId,
        session: Option<SessionId>,
        wanted: Option<CrewId>,
    ) -> Result<WorkbenchView> {
        let mut crews = self.db.workbench_crews(workspace_id)?;
        if let Some(session) = session {
            let member_of = self.db.workbench_member(session)?.map(|m| m.crew_id);
            crews.retain(|crew| crew.manager == session || member_of == Some(crew.id));
        }
        let shown = wanted
            .and_then(|id| crews.iter().find(|crew| crew.id == id))
            .or_else(|| crews.iter().find(|crew| crew.is_open()))
            .or_else(|| crews.first())
            .cloned();
        let mut summaries = Vec::with_capacity(crews.len());
        let mut detail = None;
        for crew in &crews {
            if shown.as_ref().is_some_and(|shown| shown.id == crew.id) {
                let board = self.board(crew.id)?;
                let summary = self.crew_summary(crew, Some(&board));
                detail = Some(self.crew_detail(&board, summary.clone()));
                summaries.push(summary);
            } else {
                summaries.push(self.crew_summary(crew, None));
            }
        }
        Ok(WorkbenchView {
            workspace_id,
            crews: summaries,
            crew: detail,
        })
    }

    fn crew_detail(&self, board: &Board, summary: CrewSummary) -> CrewDetail {
        let open = board.crew.is_open();
        let rows = if open {
            self.file_rows(board)
        } else {
            Vec::new()
        };
        let mut members: Vec<MemberView> = Vec::new();
        for seat in &board.seats {
            let id = seat.session.id;
            let activity = (open && !seat.is_manager()).then(|| self.activity_of(seat));
            let last = board
                .entries
                .iter()
                .rev()
                .find(|entry| entry.written_by(id));
            members.push(MemberView {
                session_id: id,
                title: seat.label.clone(),
                role: seat.member.role,
                provider: seat.session.provider,
                status: self.runtime.status(&id).unwrap_or(SessionStatus::Idle),
                branch: seat
                    .member
                    .branch
                    .clone()
                    .or_else(|| activity.as_ref().and_then(|a| a.branch.clone())),
                worktree: seat.member.worktree.clone(),
                files_changed: activity.as_ref().map_or(0, |a| a.files.len()),
                additions: activity
                    .as_ref()
                    .map_or(0, |a| a.files.iter().map(|file| file.additions).sum()),
                deletions: activity
                    .as_ref()
                    .map_or(0, |a| a.files.iter().map(|file| file.deletions).sum()),
                last_post_at: last.map(|entry| entry.created_at.clone()),
                read_seq: seat.member.cursor,
                reported: !seat.is_manager() && board.reported(id),
                problem: activity.and_then(|a| a.problem.clone()),
            });
        }
        let skip = board.entries.len().saturating_sub(FEED);
        let entries = board
            .entries
            .iter()
            .skip(skip)
            .map(|entry| {
                let mut shown = entry.clone();
                if shown.author.is_some() {
                    shown.author_label = board.author_of(entry);
                }
                EntryView {
                    short_id: short(&entry.id).to_string(),
                    to_label: board.to_label(entry),
                    entry: shown,
                }
            })
            .collect();
        CrewDetail {
            summary,
            members,
            entries,
            shared: rows
                .into_iter()
                .filter(|row| row.severity != Severity::Clear)
                .collect(),
            latest_seq: board.newest_seq(),
        }
    }
}
