//! Commands for multitask: starting and ending a run from the chat, and the screen that follows
//! it. They run off the main thread: reading a run asks git. The developer does not write to the
//! workbench; they speak to the manager in its chat.

use super::{AppState, map_error};
use crate::app::workbench::{Cleanup, MultitaskState, RosterEntry, WorkbenchView, WorkerFate};
use crate::domain::ids::{CrewId, SessionId, WorkspaceId};

type Res<T> = std::result::Result<T, String>;

/// The runs of a chat, and one of them read as a chat: the one asked for, else the one that goes
/// on, else the latest.
#[tauri::command(async)]
pub fn workbench_view(
    state: tauri::State<'_, AppState>,
    workspace_id: WorkspaceId,
    session_id: Option<SessionId>,
    crew_id: Option<CrewId>,
) -> Res<WorkbenchView> {
    state
        .engine
        .workbench_view(workspace_id, session_id, crew_id)
        .map_err(map_error)
}

/// Wipes what the agents of a run said to each other, and says how many entries went.
#[tauri::command(async)]
pub fn workbench_clear(state: tauri::State<'_, AppState>, crew_id: CrewId) -> Res<usize> {
    state.engine.workbench_clear(crew_id).map_err(map_error)
}

/// Who is on the runs that go on in a workspace, so the list of chats can put a worker under its
/// manager.
#[tauri::command(async)]
pub fn multitask_roster(
    state: tauri::State<'_, AppState>,
    workspace_id: WorkspaceId,
) -> Res<Vec<RosterEntry>> {
    state
        .engine
        .multitask_roster(workspace_id)
        .map_err(map_error)
}

/// Multitask mode: the chat becomes the manager of a run. `goal` is the request that came with it, if any.
#[tauri::command(async)]
pub fn multitask_start(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
    goal: Option<String>,
) -> Res<MultitaskState> {
    state
        .engine
        .multitask_start(session_id, goal.as_deref())
        .map_err(map_error)
}

/// The manager ends its run, keeping everything.
#[tauri::command(async)]
pub fn multitask_stop(state: tauri::State<'_, AppState>, session_id: SessionId) -> Res<()> {
    state.engine.multitask_stop(session_id).map_err(map_error)
}

/// What ending the run would do with each worker: the ones that are merged go, the rest stay and
/// the reason is given. The window shows it before the developer decides.
#[tauri::command(async)]
pub fn multitask_cleanup_plan(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
) -> Res<Vec<WorkerFate>> {
    state
        .engine
        .multitask_cleanup_plan(session_id)
        .map_err(map_error)
}

/// The manager ends its run. With `cleanup`, the workers that are merged are cleared away (chat,
/// worktree and branch); the report says what went and what stayed.
#[tauri::command(async)]
pub fn multitask_end(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
    cleanup: bool,
) -> Res<Cleanup> {
    state
        .engine
        .multitask_end(session_id, cleanup)
        .map_err(map_error)
}

/// Where a chat stands on multitask: manager of a run, worker of one, or neither.
#[tauri::command(async)]
pub fn multitask_state(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
) -> Res<Option<MultitaskState>> {
    state.engine.multitask_state(session_id).map_err(map_error)
}
