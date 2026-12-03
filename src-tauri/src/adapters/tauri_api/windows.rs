//! More than one window of the app.
//!
//! Every window is the whole app on its own: it has its own workspace, worktree and chat on screen
//! (kept under its name, see `WorkspaceService::window`), and the work behind them (agents,
//! terminals, git) is shared. A chat can be open in two windows, and both follow it.
//!
//! The first window is `main`; the others are `w-2`, `w-3`, and so on. The ones left open when the
//! app quits come back the next time, each where it was.

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{AppHandle, Manager, WebviewWindowBuilder, WindowEvent};

use super::{AppState, map_error};
use crate::app::workspace::{MAIN_WINDOW, WorkspaceService};
use crate::domain::ids::{SessionId, WorkspaceId};
use crate::domain::{Error, ErrorCode, Result};

/// The windows to bring back, as a JSON list of labels (the first window is not in it).
const PREF_OPEN_WINDOWS: &str = "open_windows";
const EXTRA_PREFIX: &str = "w-";

/// Set when the app is quitting, so that the windows closed by it are not forgotten.
static QUITTING: AtomicBool = AtomicBool::new(false);

/// Whether `label` is a window of the app (and not a page of the built-in browser).
pub fn is_app_window(label: &str) -> bool {
    label == MAIN_WINDOW || label.starts_with(EXTRA_PREFIX)
}

/// The labels of the open windows, the first one first.
pub fn labels(app: &AppHandle) -> Vec<String> {
    let mut found: Vec<String> = app
        .windows()
        .into_keys()
        .filter(|label| is_app_window(label))
        .collect();
    found.sort_by_key(|label| (label != MAIN_WINDOW, number(label), label.clone()));
    found
}

fn number(label: &str) -> u32 {
    label
        .strip_prefix(EXTRA_PREFIX)
        .and_then(|rest| rest.parse().ok())
        .unwrap_or(0)
}

/// The window that hosts the built-in browser's pages: the first one, or the next while it is
/// closed.
pub fn host(app: &AppHandle) -> Option<tauri::Window> {
    labels(app)
        .into_iter()
        .find_map(|label| app.get_window(&label))
}

/// Whether any window is on screen to be shown what changes.
pub fn any_shown(app: &AppHandle) -> bool {
    let windows: Vec<_> = labels(app)
        .into_iter()
        .filter_map(|label| app.get_window(&label))
        .collect();
    windows.is_empty()
        || windows.iter().any(|window| {
            window.is_visible().unwrap_or(true) && !window.is_minimized().unwrap_or(false)
        })
}

fn service<'a>(state: &'a AppState, window: &'a str) -> WorkspaceService<'a> {
    WorkspaceService {
        window: Some(window),
        git: state.git.as_ref(),
        store: state.store.as_ref(),
    }
}

fn remember_open(app: &AppHandle, state: &AppState) {
    let extra: Vec<String> = labels(app)
        .into_iter()
        .filter(|label| label != MAIN_WINDOW)
        .collect();
    if let Ok(json) = serde_json::to_string(&extra) {
        let _ = state.store.set_preference(PREF_OPEN_WINDOWS, &json);
    }
}

fn create(app: &AppHandle, label: &str, offset: usize) -> Result<()> {
    let mut config = app
        .config()
        .app
        .windows
        .first()
        .cloned()
        .ok_or_else(|| Error::new(ErrorCode::Io, "the app has no window to copy"))?;
    config.label = label.to_string();
    config.create = true;
    let builder = WebviewWindowBuilder::from_config(app, &config)
        .map_err(|error| Error::new(ErrorCode::Io, error.to_string()))?;
    // A window made while another is on screen steps aside so both can be seen.
    let step = 28.0 * offset.clamp(1, 8) as f64;
    let first = app.get_window(MAIN_WINDOW).and_then(|first| {
        let scale = first.scale_factor().ok()?;
        first
            .outer_position()
            .ok()
            .map(|at| at.to_logical::<f64>(scale))
    });
    let builder = match first {
        Some(at) => builder.position(at.x + step, at.y + step),
        None => builder,
    };
    builder
        .build()
        .map(|_| ())
        .map_err(|error| Error::new(ErrorCode::Io, error.to_string()))
}

fn focus(app: &AppHandle, label: &str) {
    if let Some(window) = app.get_window(label) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Opens a window where `from` is, then on the chat or workspace asked for. A chat that another
/// window already has open is not opened twice: that window comes forward. Returns the label of
/// the window that now shows it.
fn open(
    app: &AppHandle,
    state: &AppState,
    from: &str,
    session: Option<SessionId>,
    workspace: Option<WorkspaceId>,
) -> Result<String> {
    let open_now = labels(app);
    if let Some(session) = session {
        for label in &open_now {
            if service(state, label).open_chat()? == Some(session) {
                focus(app, label);
                return Ok(label.clone());
            }
        }
    }
    let mut next = 2;
    while open_now.iter().any(|label| number(label) == next) {
        next += 1;
    }
    let label = format!("{EXTRA_PREFIX}{next}");
    service(state, from).copy_view_to(&label)?;
    let fresh = service(state, &label);
    if let Some(session) = session {
        fresh.open_session(session)?;
    } else if let Some(workspace) = workspace {
        fresh.select_workspace(workspace)?;
    }
    if let Err(error) = create(app, &label, open_now.len()) {
        let _ = fresh.clear_view();
        return Err(error);
    }
    remember_open(app, state);
    Ok(label)
}

/// Opens another window where the focused one is (the first, when none is): for the app menu,
/// which belongs to no window.
pub fn open_from_focus(app: &AppHandle) -> Result<String> {
    let state = app
        .try_state::<AppState>()
        .ok_or_else(|| Error::new(ErrorCode::Io, "the app is not ready yet"))?;
    let all = labels(app);
    let focused = all
        .iter()
        .find(|label| {
            app.get_window(label)
                .is_some_and(|window| window.is_focused().unwrap_or(false))
        })
        .or_else(|| all.first())
        .cloned()
        .unwrap_or_else(|| MAIN_WINDOW.to_string());
    open(app, &state, &focused, None, None)
}

/// Opens another window, on the chat or the workspace given, or where this one is.
#[tauri::command(async)]
pub fn window_open(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    window: tauri::Window,
    session_id: Option<SessionId>,
    workspace_id: Option<WorkspaceId>,
) -> std::result::Result<String, String> {
    open(&app, &state, window.label(), session_id, workspace_id).map_err(map_error)
}

/// The label of this window; the first is `main`.
#[tauri::command]
pub fn window_label(window: tauri::Window) -> String {
    window.label().to_string()
}

/// Brings back the windows that were open when the app last quit.
pub fn restore(app: &AppHandle, state: &AppState) {
    let Some(json) = state.store.get_preference(PREF_OPEN_WINDOWS).ok().flatten() else {
        return;
    };
    let Ok(saved) = serde_json::from_str::<Vec<String>>(&json) else {
        return;
    };
    for (index, label) in saved.iter().enumerate() {
        if label.starts_with(EXTRA_PREFIX) && app.get_window(label).is_none() {
            if let Err(error) = create(app, label, index + 1) {
                eprintln!("ataraxia: could not bring back window {label}: {error}");
            }
        }
    }
}

/// A closed window is forgotten, unless the whole app is closing: then it returns next time.
pub fn on_window_event(window: &tauri::Window, event: &WindowEvent) {
    if !matches!(event, WindowEvent::Destroyed) {
        return;
    }
    let label = window.label();
    if is_app_window(label) {
        super::pet::close_when_alone(window.app_handle(), label);
    }
    if label == MAIN_WINDOW || !label.starts_with(EXTRA_PREFIX) || QUITTING.load(Ordering::SeqCst) {
        return;
    }
    let app = window.app_handle();
    if let Some(state) = app.try_state::<AppState>() {
        let _ = service(&state, label).clear_view();
        remember_open(app, &state);
    }
}

/// The app is quitting: from now on a window that goes is kept for the next run.
pub fn quitting() {
    QUITTING.store(true, Ordering::SeqCst);
}
