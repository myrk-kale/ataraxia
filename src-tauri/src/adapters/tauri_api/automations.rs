use super::{AppState, map_error};
use crate::app::automations::{Job, JobDraft};
use crate::domain::ids::SessionId;

type Res<T> = std::result::Result<T, String>;

#[tauri::command]
pub fn automations_list(state: tauri::State<'_, AppState>) -> Res<Vec<Job>> {
    state.engine.automations().map_err(map_error)
}

#[tauri::command]
pub fn automation_save(
    state: tauri::State<'_, AppState>,
    id: Option<String>,
    draft: JobDraft,
) -> Res<Job> {
    state
        .engine
        .automation_save(id.as_deref(), draft)
        .map_err(map_error)
}

#[tauri::command]
pub fn automation_delete(state: tauri::State<'_, AppState>, id: String) -> Res<()> {
    state.engine.automation_delete(&id).map_err(map_error)
}

#[tauri::command(async)]
pub fn automation_run(state: tauri::State<'_, AppState>, id: String) -> Res<SessionId> {
    state.engine.automation_run(&id).map_err(map_error)
}

#[tauri::command(async)]
pub fn automation_stop(state: tauri::State<'_, AppState>, id: String) -> Res<()> {
    state.engine.automation_stop(&id).map_err(map_error)
}
