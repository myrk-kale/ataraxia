//! The skills and MCP servers manager: what exists in each scope, what is switched on, and the
//! files that define them. Changes reach an agent the next time its session starts.

use std::sync::Arc;

use serde_json::Value;
use tauri_plugin_opener::OpenerExt;

use super::{AppState, map_error};
use crate::adapters::agents::mcp_hub::ToolRule;
use crate::adapters::agents::resources::{
    Context, Kind, ResourceList, ResourceManager, SkillText, ToolRules,
};
use crate::domain::{Error, ErrorCode};

type Res<T> = std::result::Result<T, String>;

fn manager(state: &AppState) -> Res<ResourceManager> {
    let data_dir = state
        .db_path
        .parent()
        .ok_or_else(|| "error[io]: the app has no data folder".to_string())?
        .to_path_buf();
    Ok(ResourceManager::new(Arc::clone(&state.store), data_dir))
}

#[tauri::command(async)]
pub fn resources_list(state: tauri::State<'_, AppState>, context: Context) -> Res<ResourceList> {
    manager(&state)?.list(context).map_err(map_error)
}

#[tauri::command(async)]
pub fn resources_set_state(
    state: tauri::State<'_, AppState>,
    context: Context,
    kind: Kind,
    id: String,
    mark: String,
) -> Res<()> {
    manager(&state)?
        .set_state(context, kind, &id, &mark)
        .map_err(map_error)
}

#[tauri::command(async)]
pub fn resources_read_skill(
    state: tauri::State<'_, AppState>,
    context: Context,
    id: String,
) -> Res<SkillText> {
    manager(&state)?.read_skill(context, &id).map_err(map_error)
}

#[tauri::command(async)]
pub fn resources_save_skill(
    state: tauri::State<'_, AppState>,
    context: Context,
    id: String,
    description: String,
    body: String,
    replace: bool,
) -> Res<()> {
    manager(&state)?
        .save_skill(context, &id, &description, &body, replace)
        .map_err(map_error)
}

#[tauri::command(async)]
pub fn resources_delete_skill(
    state: tauri::State<'_, AppState>,
    context: Context,
    id: String,
) -> Res<()> {
    manager(&state)?
        .delete_skill(context, &id)
        .map_err(map_error)
}

#[tauri::command(async)]
pub fn resources_read_mcp(
    state: tauri::State<'_, AppState>,
    context: Context,
    name: String,
) -> Res<Value> {
    manager(&state)?.read_mcp(context, &name).map_err(map_error)
}

#[tauri::command]
pub async fn resources_sign_in_mcp(
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
    context: Context,
    name: String,
) -> Res<()> {
    let manager = manager(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        manager
            .sign_in_mcp(context, &name, |url| {
                app.opener()
                    .open_url(url, None::<&str>)
                    .map_err(|_| Error::new(ErrorCode::Io, "Could not open the MCP sign-in page"))
            })
            .map_err(map_error)
    })
    .await
    .map_err(|_| "MCP sign-in was interrupted".to_string())?
}

#[tauri::command(async)]
pub fn resources_save_mcp(
    state: tauri::State<'_, AppState>,
    context: Context,
    name: String,
    config: Value,
    replace: bool,
) -> Res<()> {
    manager(&state)?
        .save_mcp(context, &name, config, replace)
        .map_err(map_error)
}

#[tauri::command(async)]
pub fn resources_delete_mcp(
    state: tauri::State<'_, AppState>,
    context: Context,
    name: String,
) -> Res<()> {
    manager(&state)?
        .delete_mcp(context, &name)
        .map_err(map_error)
}

/// What the agent may use of an MCP server at this scope.
#[tauri::command(async)]
pub fn resources_read_tool_rule(
    state: tauri::State<'_, AppState>,
    context: Context,
    name: String,
) -> Res<ToolRules> {
    manager(&state)?
        .read_tool_rule(context, &name)
        .map_err(map_error)
}

#[tauri::command(async)]
pub fn resources_set_tool_rule(
    state: tauri::State<'_, AppState>,
    context: Context,
    name: String,
    rule: ToolRule,
) -> Res<()> {
    manager(&state)?
        .set_tool_rule(context, &name, rule)
        .map_err(map_error)
}

/// The tools of an MCP server, name and description, to choose among. Read from what was saved
/// the last time it ran unless `fresh`, which starts it for the occasion (an `npx` may take a while).
#[tauri::command]
pub async fn resources_discover_mcp_tools(
    state: tauri::State<'_, AppState>,
    context: Context,
    name: String,
    fresh: bool,
) -> Res<Vec<Value>> {
    let manager = manager(&state)?;
    let hub = state
        .agents
        .mcp_hub()
        .ok_or_else(|| "error[unsupported]: the app is not running MCP servers".to_string())?;
    let config = manager.read_mcp(context, &name).map_err(map_error)?;
    let folder = state
        .db_path
        .parent()
        .map(std::path::Path::to_path_buf)
        .unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        hub.discover(&name, &config, &folder, fresh).map(|tools| {
            tools
                .into_iter()
                .map(|tool| {
                    serde_json::json!({
                        "name": tool.get("name").cloned().unwrap_or(Value::Null),
                        "description": tool.get("description").cloned().unwrap_or(Value::Null),
                    })
                })
                .collect()
        })
    })
    .await
    .map_err(|_| "listing the tools was interrupted".to_string())?
}
