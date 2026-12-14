//! Remote mode, the computer's side.
//!
//! Remote mode lets a paired phone follow and steer the chats of this computer. The long-term
//! identity keys (ECDSA P-256, ML-DSA-65, and the signaling room HMAC secret) and the paired
//! device registry live exclusively in Rust (`adapters::remote_keys`, backed by the OS credential
//! store). The transport (signaling WebSocket + WebRTC data channel) runs in a dedicated hidden
//! webview (`index.html?remote`) with background throttling disabled and macOS App Nap inhibited,
//! so phones can connect and interact even when no chat is running on the desktop.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use serde_json::{Value, json};
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

use super::{AppState, map_error, windows};
use crate::adapters::remote_keys::{DeviceRegistry, HandshakeSignatures, HostPublicKeys};
use crate::app::WorkspaceService;
use crate::domain::agent::ProviderKind;
use crate::domain::ids::{RepositoryId, SessionId, WorkspaceId, WorktreeId};
use crate::domain::{Error, ErrorCode, InsightEvent, Result, SessionKind, SessionStatus};

/// The label of the window that keeps the connection.
pub const REMOTE_WINDOW: &str = "remote";

/// Periodic wakeup sent to the hidden remote window so WebSocket heartbeats and reconnects run
/// reliably even when the computer is idle and no chat is active.
pub const KEEPALIVE_EVENT: &str = "remote://keepalive";

const PREF_ENABLED: &str = "remote_enabled";
const KEEPALIVE_INTERVAL: Duration = Duration::from_secs(20);

/// Monotonic generation for the Rust keepalive thread; bumping it stops any previous loop.
static KEEPALIVE_GEN: AtomicU64 = AtomicU64::new(0);

fn io(error: impl ToString) -> Error {
    Error::new(ErrorCode::Io, error.to_string())
}

fn forbidden(msg: &str) -> String {
    Error::new(ErrorCode::Invalid, msg).to_string()
}

fn require_remote_window(window: &tauri::Window) -> std::result::Result<(), String> {
    if window.label() == REMOTE_WINDOW {
        Ok(())
    } else {
        Err(forbidden("only the remote host may call this command"))
    }
}

fn require_app_window(window: &tauri::Window) -> std::result::Result<(), String> {
    if windows::is_app_window(window.label()) {
        Ok(())
    } else {
        Err(forbidden("only an app window may call this command"))
    }
}

fn require_remote_or_app_window(window: &tauri::Window) -> std::result::Result<(), String> {
    if window.label() == REMOTE_WINDOW || windows::is_app_window(window.label()) {
        Ok(())
    } else {
        Err(forbidden("this window may not access remote mode"))
    }
}

/// Prevents macOS App Nap from throttling or suspending the app and its hidden WKWebView
/// `WebContent` process when no chat is running or the app is in the background.
#[cfg(target_os = "macos")]
mod app_nap {
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    use objc2_foundation::NSString;
    use parking_lot::Mutex;

    /// `NSActivityUserInitiatedAllowingIdleSystemSleep | NSActivityLatencyCritical`.
    const ACTIVITY_OPTIONS: u64 = 0x00FF_FFFF | 0xFF_0000_0000;

    struct Token(Retained<AnyObject>);
    // SAFETY: The opaque NSProcessInfo activity token is only held and passed back to
    // `endActivity:` under the mutex.
    unsafe impl Send for Token {}

    static HELD: Mutex<Option<Token>> = Mutex::new(None);

    pub fn hold() {
        let mut guard = HELD.lock();
        if guard.is_some() {
            return;
        }
        let reason = NSString::from_str("Ataraxia remote access is waiting for paired phones");
        // SAFETY: `NSProcessInfo.processInfo` and `beginActivityWithOptions:reason:` are standard
        // Foundation APIs returning a retained opaque activity token.
        let token: Option<Retained<AnyObject>> = unsafe {
            let info: *mut AnyObject = msg_send![class!(NSProcessInfo), processInfo];
            msg_send![info, beginActivityWithOptions: ACTIVITY_OPTIONS, reason: &*reason]
        };
        if let Some(token) = token {
            *guard = Some(Token(token));
        }
    }

    pub fn release() {
        let token = HELD.lock().take();
        if let Some(Token(obj)) = token {
            // SAFETY: `obj` came from `beginActivityWithOptions:reason:` and is ended once.
            unsafe {
                let info: *mut AnyObject = msg_send![class!(NSProcessInfo), processInfo];
                let _: () = msg_send![info, endActivity: &*obj];
            }
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod app_nap {
    pub fn hold() {}
    pub fn release() {}
}

fn start_keepalive(app: &AppHandle) {
    let generation = KEEPALIVE_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let handle = app.clone();
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(KEEPALIVE_INTERVAL);
            if KEEPALIVE_GEN.load(Ordering::SeqCst) != generation {
                return;
            }
            if handle.get_webview_window(REMOTE_WINDOW).is_none() {
                return;
            }
            let _ = handle.emit_to(REMOTE_WINDOW, KEEPALIVE_EVENT, ());
        }
    });
}

fn stop_keepalive() {
    KEEPALIVE_GEN.fetch_add(1, Ordering::SeqCst);
}

pub fn enabled(state: &AppState) -> bool {
    state
        .store
        .get_preference(PREF_ENABLED)
        .ok()
        .flatten()
        .is_some_and(|value| value == "1")
}

fn open(app: &AppHandle, state: &AppState) -> Result<()> {
    app_nap::hold();
    state.sleep_guard.set_remote_standby(true);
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
    // Critical: a hidden WebView is permanently occluded; without this, WKWebView on macOS and
    // WebView2 on Windows throttle timers/WebSockets and suspend the WebContent process whenever
    // no desktop chat is emitting events to wake it.
    .background_throttling(BackgroundThrottlingPolicy::Disabled)
    .build()
    .map(|_| ())
    .map_err(io)?;
    start_keepalive(app);
    Ok(())
}

fn close(app: &AppHandle, state: Option<&AppState>) {
    stop_keepalive();
    app_nap::release();
    if let Some(state) = state {
        state.sleep_guard.set_remote_standby(false);
    }
    if let Some(window) = app.get_webview_window(REMOTE_WINDOW) {
        let _ = window.destroy();
    }
}

/// Brings the connection up at start-up, when remote mode was left on.
pub fn start(app: &AppHandle, state: &AppState) {
    if enabled(state) {
        if let Err(error) = open(app, state) {
            eprintln!("ataraxia: could not start remote mode: {error}");
        }
    }
}

/// The last window of the app is closing: the hidden one goes too, or it would keep the app running.
pub fn close_when_alone(app: &AppHandle, closing: &str) {
    let others = windows::labels(app)
        .into_iter()
        .any(|label| label != closing);
    if !others {
        let state = app.try_state::<AppState>();
        close(app, state.as_deref());
    }
}

#[tauri::command(async)]
pub fn remote_enabled(state: tauri::State<'_, AppState>) -> bool {
    enabled(&state)
}

#[tauri::command(async)]
pub fn remote_set_enabled(
    app: AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    on: bool,
) -> std::result::Result<(), String> {
    require_app_window(&window)?;
    state
        .store
        .set_preference(PREF_ENABLED, if on { "1" } else { "0" })
        .map_err(map_error)?;
    if on {
        open(&app, &state).map_err(map_error)
    } else {
        close(&app, Some(&state));
        Ok(())
    }
}

#[tauri::command(async)]
pub fn remote_host_public(
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
) -> std::result::Result<HostPublicKeys, String> {
    require_remote_or_app_window(&window)?;
    state.remote_keys.public_keys().map_err(map_error)
}

#[tauri::command(async)]
pub fn remote_host_sign_handshake(
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    transcript_hash: String,
) -> std::result::Result<HandshakeSignatures, String> {
    require_remote_window(&window)?;
    state
        .remote_keys
        .sign_handshake(&transcript_hash)
        .map_err(map_error)
}

#[tauri::command(async)]
pub fn remote_room_token(
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    room: String,
) -> std::result::Result<String, String> {
    require_remote_window(&window)?;
    state.remote_keys.room_token(&room).map_err(map_error)
}

#[tauri::command(async)]
pub fn remote_registry_load(
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
) -> std::result::Result<DeviceRegistry, String> {
    require_remote_window(&window)?;
    state.remote_keys.load_registry().map_err(map_error)
}

#[tauri::command(async)]
pub fn remote_registry_save(
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    registry: DeviceRegistry,
) -> std::result::Result<(), String> {
    require_remote_window(&window)?;
    state.remote_keys.save_registry(registry).map_err(map_error)
}

fn status_name(status: SessionStatus) -> &'static str {
    status.as_str()
}

/// What a phone needs to list the chats: the projects, the workspaces and every chat with its
/// status as it is now. A chat nobody is running reads as ready, whatever it was when the app
/// last closed.
#[tauri::command(async)]
pub fn remote_overview(
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
) -> std::result::Result<Value, String> {
    require_remote_or_app_window(&window)?;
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
                "effort": session.effort,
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
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    repository_id: RepositoryId,
    worktree_id: WorktreeId,
    provider: ProviderKind,
    title: Option<String>,
    workspace_id: Option<WorkspaceId>,
) -> std::result::Result<SessionId, String> {
    require_remote_window(&window)?;
    // Verify the worktree belongs to the requested repository.
    let worktree = state
        .store
        .get_worktree(worktree_id)
        .map_err(map_error)?
        .ok_or_else(|| forbidden("worktree not found"))?;
    if worktree.repository_id != repository_id {
        return Err(forbidden("worktree does not belong to that repository"));
    }
    let service = WorkspaceService {
        window: Some(REMOTE_WINDOW),
        git: state.git.as_ref(),
        store: state.store.as_ref(),
    };
    let snapshot = service
        .create_session_in_workspace(
            repository_id,
            worktree_id,
            title,
            provider,
            None,
            workspace_id,
        )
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

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PageAction {
    Click,
    Fill,
    Up,
    Down,
}

#[derive(serde::Deserialize, serde::Serialize)]
pub struct PageInput {
    url: String,
    action: PageAction,
    x: f64,
    y: f64,
    text: String,
}

#[tauri::command(async)]
pub fn remote_page_input(
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    id: crate::domain::browser::TabId,
    input: PageInput,
) -> std::result::Result<String, String> {
    require_remote_window(&window)?;
    if !(0.0..1.0).contains(&input.x)
        || !(0.0..1.0).contains(&input.y)
        || input.text.len() > 65536
        || !state
            .browser
            .tabs()
            .iter()
            .any(|tab| tab.id == id && !tab.loading && tab.url == input.url)
    {
        return Err("Invalid input or the page has changed.".into());
    }
    let script = format!("({})({})", include_str!("remote_page.js"), json!(input));
    let reply = state.browser.eval_text(id, &script).map_err(map_error)?;
    match reply.as_str() {
        "" | "field" | "password" => Ok(reply),
        _ => Err(reply),
    }
}

#[tauri::command(async)]
pub fn remote_view_open(
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    remote_view: String,
    target_view: String,
    session_id: Option<SessionId>,
    workspace_id: Option<crate::domain::ids::WorkspaceId>,
) -> std::result::Result<(), String> {
    require_remote_window(&window)?;
    let target = format!("remote-{target_view}");
    super::with_workspace(&state, &target, |ws| ws.clear_view())?;
    super::with_workspace(&state, &format!("remote-{remote_view}"), |ws| {
        ws.copy_view_to(&target)
    })?;
    super::with_workspace(&state, &target, |ws| {
        if let Some(id) = session_id {
            ws.open_session(id)?;
        } else if let Some(id) = workspace_id {
            ws.select_workspace(id)?;
        }
        Ok(())
    })
}

#[tauri::command(async)]
pub fn remote_folders(
    window: tauri::Window,
    app: AppHandle,
    path: Option<String>,
) -> std::result::Result<Value, String> {
    require_remote_window(&window)?;
    let path = match path {
        Some(value) => std::path::PathBuf::from(value),
        None => app.path().home_dir().map_err(|e| e.to_string())?,
    };
    if !path.is_absolute() {
        return Err("Enter an absolute folder path.".into());
    }
    let mut folders = Vec::new();
    for entry in std::fs::read_dir(&path)
        .map_err(|e| e.to_string())?
        .flatten()
    {
        if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            folders.push(entry.file_name().to_string_lossy().into_owned());
        }
    }
    folders.sort_by_cached_key(|name| name.to_lowercase());
    Ok(json!({
        "path": path,
        "parent": path.parent(),
        "separator": std::path::MAIN_SEPARATOR_STR,
        "folders": folders,
    }))
}

const MAX_REMOTE_SHARE_BYTES: usize = 10 * 1024 * 1024;

#[tauri::command(async)]
pub fn remote_read_share(
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    id: String,
) -> std::result::Result<Value, String> {
    use base64::Engine as _;
    require_remote_window(&window)?;
    if id.len() != 64 || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("That file reference is not valid.".into());
    }
    let files = state
        .files
        .as_ref()
        .ok_or_else(|| "The local file server is not running.".to_string())?;
    let (name, mime, bytes) = files
        .read_share(&id, MAX_REMOTE_SHARE_BYTES)
        .map_err(map_error)?;
    Ok(json!({
        "name": name,
        "mime": mime,
        "data": base64::engine::general_purpose::STANDARD.encode(bytes),
    }))
}

#[tauri::command]
pub fn remote_push_vapid_public(
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
) -> std::result::Result<String, String> {
    require_remote_window(&window)?;
    state.remote_keys.vapid_public_key().map_err(map_error)
}

#[tauri::command]
pub fn remote_push_has(
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    device_id: String,
) -> std::result::Result<bool, String> {
    require_remote_window(&window)?;
    state.remote_keys.has_push(&device_id).map_err(map_error)
}

#[tauri::command]
pub fn remote_push_save(
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    device_id: String,
    endpoint: String,
    p256dh: String,
    auth: String,
) -> std::result::Result<(), String> {
    require_remote_window(&window)?;
    state
        .remote_keys
        .save_push(&device_id, &endpoint, &p256dh, &auth)
        .map_err(map_error)
}

#[tauri::command]
pub fn remote_push_remove(
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    device_id: String,
) -> std::result::Result<(), String> {
    require_remote_window(&window)?;
    state.remote_keys.remove_push(&device_id).map_err(map_error)
}

#[tauri::command]
pub fn remote_push_list(
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
) -> std::result::Result<Vec<crate::adapters::remote_keys::StoredPushSubscription>, String> {
    require_remote_window(&window)?;
    state.remote_keys.list_pushes().map_err(map_error)
}

#[tauri::command(async)]
pub fn remote_push_send(
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    device_id: String,
    endpoint: String,
    body_base64: String,
    ttl: Option<u32>,
    urgency: Option<String>,
) -> std::result::Result<Value, String> {
    use base64::Engine as _;
    require_remote_window(&window)?;
    let origin =
        crate::adapters::remote_keys::validate_push_endpoint(&endpoint).map_err(map_error)?;
    let auth_header = state
        .remote_keys
        .vapid_authorization(&origin)
        .map_err(map_error)?;
    let body = base64::engine::general_purpose::STANDARD
        .decode(body_base64.as_bytes())
        .map_err(|_| "Push body is not valid base64.".to_string())?;
    if body.len() > 8192 {
        return Err("Push body is too large.".into());
    }
    let urgency_value = match urgency.as_deref() {
        Some("very-low" | "low" | "normal" | "high") => urgency.unwrap_or_else(|| "high".into()),
        _ => "high".to_string(),
    };
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .max_redirects(0)
        .http_status_as_error(false)
        .timeout_global(Some(std::time::Duration::from_secs(10)))
        .build()
        .into();
    let response = agent
        .post(&endpoint)
        .header("Authorization", &auth_header)
        .header("Content-Encoding", "aes128gcm")
        .header("Content-Type", "application/octet-stream")
        .header("TTL", &ttl.unwrap_or(86_400).min(2_419_200).to_string())
        .header("Urgency", &urgency_value)
        .send(&body[..])
        .map_err(|e| format!("Could not reach push service: {e}"))?;
    let status = response.status().as_u16();
    if status == 404 || status == 410 {
        let _ = state.remote_keys.remove_push(&device_id);
    }
    Ok(json!({
        "ok": (200..300).contains(&status),
        "status": status,
    }))
}
