//! Commands for the automation rules and CLI whitelist the developer edits in Settings.

use crate::adapters::agents::sandbox::policy::{
    AllowedClis, CliScope, DEFAULT_CLIS, first_disallowed_cli, normalize_list, save_scope,
};
use serde_json::Value;

use super::{AppState, map_error};
use crate::app::rules::{self, CommandOutcome};
use crate::app::workspace::session_roots;
use crate::domain::ids::{SessionId, WorkspaceId};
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
pub fn command_policy(
    state: tauri::State<'_, AppState>,
    workspace_id: Option<WorkspaceId>,
) -> Res<Value> {
    let clis = AllowedClis::load(state.store.as_ref(), workspace_id, None).map_err(map_error)?;
    Ok(serde_json::json!({
        "defaults": clis.defaults,
        "global": clis.global,
        "workspace": clis.workspace,
    }))
}

#[tauri::command]
pub fn command_policy_save(
    state: tauri::State<'_, AppState>,
    scope: String,
    workspace_id: Option<WorkspaceId>,
    clis: Vec<String>,
) -> Res<Vec<String>> {
    let target = match scope.as_str() {
        "global" => CliScope::Global,
        "workspace" => CliScope::Workspace(workspace_id.ok_or_else(|| {
            map_error(Error::new(
                ErrorCode::Invalid,
                "workspace scope requires an active workspace",
            ))
        })?),
        other => {
            return Err(map_error(Error::new(
                ErrorCode::Invalid,
                format!("unsupported scope: {other}"),
            )));
        }
    };
    save_scope(state.store.as_ref(), target, &clis).map_err(map_error)
}

#[tauri::command]
pub fn command_policy_check(clis: Vec<String>, command: String) -> Res<String> {
    let extra = normalize_list(&clis).map_err(map_error)?;
    let mut effective: Vec<String> = DEFAULT_CLIS.iter().map(|s| (*s).to_string()).collect();
    effective.extend(extra);
    Ok(match first_disallowed_cli(&command, &effective, &[]) {
        None => "Allowed in Ataraxia's sandbox.".into(),
        Some(cli) => format!(
            "Blocked. `{cli}` is not in the allowed CLI list (the agent can request access with `request_cli_access`)."
        ),
    })
}
