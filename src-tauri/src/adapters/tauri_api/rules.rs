//! Commands for the automation rules the developer writes in Settings.

use crate::adapters::agents::gateway::Settings;
use crate::evaluator::allowed::{DEFAULTS, Policy};
use serde_json::Value;
use tauri::Manager;

use super::{AppState, map_error};
use crate::app::rules::{self, CommandOutcome};
use crate::app::workspace::session_roots;
use crate::domain::ids::SessionId;
use crate::domain::{Error, ErrorCode};

type Res<T> = std::result::Result<T, String>;

#[tauri::command]
pub fn rules_list(state: tauri::State<'_, AppState>) -> Res<Vec<Value>> {
    rules::list(state.store.as_ref()).map_err(map_error)
}

#[tauri::command]
pub fn rules_save(state: tauri::State<'_, AppState>, rules: Vec<Value>) -> Res<Vec<Value>> {
    rules::save(state.store.as_ref(), rules).map_err(map_error)
}

/// Runs the shell command of action `index` of the saved rule `rule_id`, in the folder of the
/// chat the rule fired for. The command is read from the saved rule, never taken from the caller.
#[tauri::command(async)]
pub fn rules_run_command(
    state: tauri::State<'_, AppState>,
    rule_id: String,
    index: usize,
    session_id: SessionId,
) -> Res<CommandOutcome> {
    let store = state.store.as_ref();
    let command = rules::saved_command(store, &rule_id, index).map_err(map_error)?;
    let session = store
        .get_session(session_id)
        .map_err(map_error)?
        .ok_or_else(|| map_error(Error::new(ErrorCode::NotFound, "that chat does not exist")))?;
    let roots = session_roots(store, &session).map_err(map_error)?;
    let (_, folder) = roots
        .first()
        .ok_or_else(|| map_error(Error::new(ErrorCode::NotFound, "that chat has no folder")))?;
    rules::run_shell(&command, folder, &session_id.0.to_string(), &rule_id).map_err(map_error)
}

#[tauri::command]
pub fn command_policy(state: tauri::State<'_, AppState>) -> Res<Value> {
    let settings = Settings::load(state.store.as_ref()).map_err(map_error)?;
    Ok(serde_json::json!({"settings":settings,"defaults":DEFAULTS}))
}

#[tauri::command(async)]
pub fn command_policy_save(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    settings: Settings,
) -> Res<()> {
    let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
    settings
        .save(state.store.as_ref(), &root)
        .map_err(map_error)
}

#[tauri::command]
pub fn command_policy_check(rules: Vec<String>, command: String) -> Res<String> {
    let policy = Policy::compile(&rules)?;
    Ok(match policy.check(&command) {
        Ok(matched) => format!("Allowed by {}.", matched.join(", ")),
        Err(reason) => format!("Blocked. {reason}"),
    })
}
