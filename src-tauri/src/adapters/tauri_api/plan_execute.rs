//! Tauri IPC commands for Plan & Execute mode.

use super::{AppState, map_error};
use crate::domain::PlanRun;
use crate::domain::ids::{SessionId, WorktreeId};

type Res<T> = std::result::Result<T, String>;

/// Every Plan & Execute run recorded for this chat, oldest first.
#[tauri::command(async)]
pub fn plan_execute_list(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
) -> Res<Vec<PlanRun>> {
    state
        .engine
        .plan_execute_runs(session_id)
        .map_err(map_error)
}

/// Activates Plan & Execute mode on this chat.
#[tauri::command(async)]
pub fn plan_execute_start(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
) -> Res<PlanRun> {
    state
        .engine
        .plan_execute_start(session_id)
        .map_err(map_error)
}

/// Exits Plan & Execute mode while keeping recorded plans and Virtual PRs visible.
#[tauri::command(async)]
pub fn plan_execute_end(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
) -> Res<Option<PlanRun>> {
    state.engine.plan_execute_end(session_id).map_err(map_error)
}

/// Marks the active plan validated and transitions the run to Execution, capturing base snapshots.
#[tauri::command(async)]
pub fn plan_execute_approve(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
    run_id: Option<String>,
) -> Res<PlanRun> {
    state
        .engine
        .plan_execute_approve(session_id, run_id.as_deref())
        .map_err(map_error)
}

/// Reads the isolated unified diff of one file inside a Virtual PR step.
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn plan_execute_diff(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
    run_id: String,
    step_id: String,
    worktree_id: WorktreeId,
    base_rev: String,
    head_rev: String,
    path: String,
) -> Res<String> {
    state
        .engine
        .plan_execute_diff(
            session_id,
            &run_id,
            &step_id,
            worktree_id,
            &base_rev,
            &head_rev,
            &path,
        )
        .map_err(map_error)
}
