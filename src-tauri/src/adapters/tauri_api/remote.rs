//! Remote mode, the computer's side.
//!
//! Remote mode lets a paired phone follow and steer the chats of this computer. The connection
//! itself (pairing, the encrypted session, WebRTC) is made by a web page, because a webview
//! already has a complete WebRTC stack and the same WebCrypto the phone has: it is the app's own
//! page opened with `?remote`, in a window of its own that is never shown (see
//! `apps/desktop/src/remote`). This module owns what a page cannot: whether remote mode is on,
//! that window, and the two reads that are not a window's own view of the workspace.
//!
//! The window is made when remote mode is turned on, and again at start-up when it was left on;
//! it is closed when it is turned off, or when the last window of the app goes (so that it never
//! keeps the app alive).

use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

use super::{AppState, map_error};
use crate::app::WorkspaceService;
use crate::domain::agent::ProviderKind;
use crate::domain::ids::{RepositoryId, SessionId, WorktreeId};
use crate::domain::{Error, ErrorCode, InsightEvent, Result, SessionKind, SessionStatus};

/// The label of the window that keeps the connection.
pub const REMOTE_WINDOW: &str = "remote";

const PREF_ENABLED: &str = "remote_enabled";

fn io(error: impl ToString) -> Error {
    Error::new(ErrorCode::Io, error.to_string())
}

pub fn enabled(state: &AppState) -> bool {
    state
        .store
        .get_preference(PREF_ENABLED)
        .ok()
        .flatten()
        .is_some_and(|value| value == "1")
}

fn open(app: &AppHandle) -> Result<()> {
    if app.get_webview_window(REMOTE_WINDOW).is_some() {
        return Ok(());
    }
    WebviewWindowBuilder::new(
        app,
        REMOTE_WINDOW,
        WebviewUrl::App("index.html?remote".into()),
    )
    .title("Ataraxia remote")
    .inner_size(320.0, 200.0)
    .visible(false)
    .focused(false)
    .skip_taskbar(true)
    .decorations(false)
    .build()
    .map(|_| ())
    .map_err(io)
}

fn close(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(REMOTE_WINDOW) {
        let _ = window.destroy();
    }
}

/// Brings the connection up at start-up, when remote mode was left on.
pub fn start(app: &AppHandle, state: &AppState) {
    if enabled(state) {
        if let Err(error) = open(app) {
            eprintln!("ataraxia: could not start remote mode: {error}");
        }
    }
}

/// The last window of the app is closing: the hidden one goes too, or it would keep the app running.
pub fn close_when_alone(app: &AppHandle, closing: &str) {
    let others = super::windows::labels(app)
        .into_iter()
        .any(|label| label != closing);
    if !others {
        close(app);
    }
}

#[tauri::command(async)]
pub fn remote_enabled(state: tauri::State<'_, AppState>) -> bool {
    enabled(&state)
}

#[tauri::command(async)]
pub fn remote_set_enabled(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    on: bool,
) -> std::result::Result<(), String> {
    state
        .store
        .set_preference(PREF_ENABLED, if on { "1" } else { "0" })
        .map_err(map_error)?;
    if on {
        open(&app).map_err(map_error)
    } else {
        close(&app);
        Ok(())
    }
}

fn status_name(status: SessionStatus) -> &'static str {
    status.as_str()
}

/// What a phone needs to list the chats: the projects, the workspaces and every chat with its
/// status as it is now. A chat nobody is running reads as ready, whatever it was when the app
/// last closed.
#[tauri::command(async)]
pub fn remote_overview(state: tauri::State<'_, AppState>) -> std::result::Result<Value, String> {
    let store = &state.store;
    let repositories = store.list_repositories().map_err(map_error)?;
    let workspaces = store.list_workspaces().map_err(map_error)?;
    let mut worktrees = Vec::new();
    for repository in &repositories {
        worktrees.extend(store.list_worktrees(repository.id).map_err(map_error)?);
    }
    let mut chats = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for workspace in &workspaces {
        for session in store
            .list_workspace_sessions(workspace.id)
            .map_err(map_error)?
        {
            if session.kind != SessionKind::Chat || !seen.insert(session.id) {
                continue;
            }
            let live = state
                .agent_runtime()
                .snapshot(&session.id)
                .map(|snapshot| snapshot.status)
                .unwrap_or(SessionStatus::Idle);
            let status = match (live, session.status) {
                (live, _) if live != SessionStatus::Idle => live,
                (
                    _,
                    SessionStatus::Working
                    | SessionStatus::Starting
                    | SessionStatus::WaitingPermission
                    | SessionStatus::Stopping,
                ) => SessionStatus::Ready,
                (_, stored) => stored,
            };
            chats.push(json!({
                "id": session.id,
                "title": session.title,
                "provider": session.provider,
                "status": status_name(status),
                "model": session.model,
                "workspaceId": session.workspace_id,
                "repositoryId": session.repository_id,
                "worktreeId": session.worktree_id,
                "updatedAt": session.updated_at,
                "lastOpenedAt": session.last_opened_at,
            }));
        }
    }
    Ok(json!({
        "host": {
            "name": sysinfo::System::host_name().unwrap_or_else(|| "This computer".into()),
            "version": env!("CARGO_PKG_VERSION"),
        },
        "repositories": repositories
            .iter()
            .map(|repository| json!({ "id": repository.id, "name": repository.name }))
            .collect::<Vec<_>>(),
        "workspaces": workspaces
            .iter()
            .map(|workspace| json!({
                "id": workspace.id,
                "name": workspace.name,
                "repositoryIds": workspace.repository_ids,
            }))
            .collect::<Vec<_>>(),
        "worktrees": worktrees
            .iter()
            .map(|worktree| json!({
                "id": worktree.id,
                "repositoryId": worktree.repository_id,
                "branch": worktree.branch,
            }))
            .collect::<Vec<_>>(),
        "chats": chats,
    }))
}

/// A new chat started from a phone. It is made as the hidden window would make it, so it does
/// not move what any window of the app has selected; the app's windows are told to read their
/// list of chats again.
#[tauri::command(async)]
pub fn remote_create_session(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    repository_id: RepositoryId,
    worktree_id: WorktreeId,
    provider: ProviderKind,
    title: Option<String>,
) -> std::result::Result<SessionId, String> {
    let service = WorkspaceService {
        window: Some(REMOTE_WINDOW),
        git: state.git.as_ref(),
        store: state.store.as_ref(),
    };
    let snapshot = service
        .create_session_with(repository_id, worktree_id, title, provider, None)
        .map_err(map_error)?;
    let id = snapshot
        .selected_session_id
        .ok_or_else(|| "the chat was not made".to_string())?;
    if let Some(workspace_id) = state
        .store
        .get_session(id)
        .ok()
        .flatten()
        .and_then(|session| session.workspace_id)
    {
        let _ = app.emit(
            super::events::INSIGHT_EVENT,
            InsightEvent::Sessions { workspace_id },
        );
    }
    Ok(id)
}
