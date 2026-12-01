//! Commands for multitask: starting and ending a run from the chat, and the screen that follows
//! it. They run off the main thread: reading a run asks git. The developer does not write to the
//! workbench; they speak to the manager in its chat.

use super::{AppState, map_error};
use crate::app::workbench::{MultitaskState, WorkbenchView};
use crate::domain::ids::{CrewId, SessionId, WorkspaceId};

type Res<T> = std::result::Result<T, String>;

/// The runs of a workspace, and one of them read as a chat: the one asked for, else the one that
/// goes on, else the latest.
#[tauri::command(async)]
pub fn workbench_view(
    state: tauri::State<'_, AppState>,
    workspace_id: WorkspaceId,
    crew_id: Option<CrewId>,
) -> Res<WorkbenchView> {
    state
        .engine
        .workbench_view(workspace_id, crew_id)
        .map_err(map_error)
}

/// `/multitask`: the chat becomes the manager of a run. `goal` is what was typed after the command.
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

/// `/multitask off`: the manager ends its run.
#[tauri::command(async)]
pub fn multitask_stop(state: tauri::State<'_, AppState>, session_id: SessionId) -> Res<()> {
    state.engine.multitask_stop(session_id).map_err(map_error)
}

/// Where a chat stands on multitask: manager of a run, worker of one, or neither.
#[tauri::command(async)]
pub fn multitask_state(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
) -> Res<Option<MultitaskState>> {
    state.engine.multitask_state(session_id).map_err(map_error)
}
