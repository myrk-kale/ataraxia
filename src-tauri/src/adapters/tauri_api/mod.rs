//! Tauri commands: the driving adapter at the UI edge.

mod autocomplete;
mod automations;
mod browser;
mod events;
mod harness_updates;
mod insights;
mod lsp;
mod memory;
pub mod menu;
pub mod pet;
mod plan_execute;
pub mod remote;
mod resources;
mod rules;
mod speech;
mod state;
mod tasks;
mod updater;
mod wake;
pub mod windows;
mod workbench;

use base64::Engine as _;

use crate::app::{self, WorkspaceService, WorkspaceSnapshot};
use crate::domain::agent::{
    ComposerResource, ComposerResourceKind, McpProcessInfo, ProviderDescriptor, ProviderKind,
    SessionOptions,
};
use crate::domain::ids::{PtySessionId, RepositoryId, SessionId, TurnId, WorkspaceId, WorktreeId};
use crate::domain::{
    ChatSession, ChatSnapshot, Error, ErrorCode, ImageUpload, MessageQueue, PermissionDecision,
    PermissionRequestId, Result,
};
use crate::ports::{PtyEnsureResponse, PtySpawnRequest};

pub use autocomplete::*;
pub use automations::*;
pub use browser::*;
pub use harness_updates::*;
pub use insights::*;
pub use lsp::*;
pub use memory::*;
pub use plan_execute::*;
pub use resources::*;
pub use rules::*;
pub use speech::*;
pub use state::{AppState, build_app_state, follow_git};
pub use tasks::*;
pub use updater::*;
pub use wake::*;
pub use workbench::*;

fn map_error(error: Error) -> String {
    error.to_string()
}

/// Desktop windows have a native label. A phone multiplexes its tabs through the hidden
/// window, whose host supplies a device-specific view key on every workspace command.
pub struct WorkspaceWindow(String);

impl<'a, R: tauri::Runtime> tauri::ipc::CommandArg<'a, R> for WorkspaceWindow {
    fn from_command(
        item: tauri::ipc::CommandItem<'a, R>,
    ) -> std::result::Result<Self, tauri::ipc::InvokeError> {
        let webview = item.message.webview();
        let label = webview.label();
        if label == remote::REMOTE_WINDOW {
            if let tauri::ipc::InvokeBody::Json(body) = item.message.payload() {
                if let Some(view) = body.get("remoteView").and_then(|v| v.as_str()) {
                    return Ok(Self(format!("remote-{view}")));
                }
            }
        }
        Ok(Self(label.to_owned()))
    }
}

fn with_workspace<T>(
    state: &AppState,
    window: &str,
    f: impl FnOnce(WorkspaceService<'_>) -> Result<T>,
) -> std::result::Result<T, String> {
    let service = WorkspaceService {
        window: Some(window),
        git: state.git.as_ref(),
        store: state.store.as_ref(),
    };
    f(service).map_err(map_error)
}

#[tauri::command]
pub fn core_status() -> String {
    app::core_status_message()
}

#[tauri::command(async)]
pub fn global_search(
    state: tauri::State<'_, AppState>,
    request: crate::adapters::sqlite::SearchRequest,
) -> std::result::Result<Vec<crate::adapters::sqlite::SearchResult>, String> {
    state.sqlite.search(&request).map_err(map_error)
}

#[tauri::command]
pub fn workspace_bootstrap(
    state: tauri::State<'_, AppState>,
    window: WorkspaceWindow,
) -> std::result::Result<WorkspaceSnapshot, String> {
    with_workspace(&state, &window.0, |workspace| workspace.bootstrap())
}

#[tauri::command]
pub fn workspace_open_repository(
    state: tauri::State<'_, AppState>,
    window: WorkspaceWindow,
    path: String,
) -> std::result::Result<WorkspaceSnapshot, String> {
    with_workspace(&state, &window.0, |workspace| {
        workspace.open_repository(path)
    })
}

/// Records the repository at a folder and reads its worktrees, selecting nothing: the workspace
/// dialog uses it to add a folder before the workspace is saved.
#[tauri::command(async)]
pub fn workspace_register_repository(
    state: tauri::State<'_, AppState>,
    window: WorkspaceWindow,
    path: String,
) -> std::result::Result<crate::domain::Repository, String> {
    with_workspace(&state, &window.0, |workspace| {
        workspace.register_repository(path)
    })
}

#[tauri::command]
pub fn workspace_select_workspace(
    state: tauri::State<'_, AppState>,
    window: WorkspaceWindow,
    workspace_id: WorkspaceId,
) -> std::result::Result<WorkspaceSnapshot, String> {
    with_workspace(&state, &window.0, |workspace| {
        workspace.select_workspace(workspace_id)
    })
}

#[tauri::command]
pub fn workspace_previous_workspace(
    state: tauri::State<'_, AppState>,
    window: WorkspaceWindow,
) -> std::result::Result<WorkspaceSnapshot, String> {
    with_workspace(&state, &window.0, |workspace| {
        workspace.previous_workspace()
    })
}

#[tauri::command]
pub fn workspace_create_workspace(
    state: tauri::State<'_, AppState>,
    window: WorkspaceWindow,
    name: String,
    repository_ids: Vec<RepositoryId>,
) -> std::result::Result<WorkspaceSnapshot, String> {
    with_workspace(&state, &window.0, |workspace| {
        workspace.create_workspace(&name, &repository_ids)
    })
}

#[tauri::command]
pub fn workspace_update_workspace(
    state: tauri::State<'_, AppState>,
    window: WorkspaceWindow,
    workspace_id: WorkspaceId,
    name: String,
    repository_ids: Vec<RepositoryId>,
) -> std::result::Result<WorkspaceSnapshot, String> {
    with_workspace(&state, &window.0, |workspace| {
        workspace.update_workspace(workspace_id, &name, &repository_ids)
    })
}

#[tauri::command]
pub fn workspace_delete_workspace(
    state: tauri::State<'_, AppState>,
    window: WorkspaceWindow,
    workspace_id: WorkspaceId,
) -> std::result::Result<WorkspaceSnapshot, String> {
    let snapshot = with_workspace(&state, &window.0, |workspace| {
        workspace.delete_workspace(workspace_id)
    })?;
    // What the agents kept in the workspace's folder goes with it.
    if let Some(root) = crate::adapters::agents::config::user_config_dir() {
        crate::adapters::agents::workspace_files::forget(&root, workspace_id);
    }
    Ok(snapshot)
}

#[tauri::command]
pub fn workspace_select_repository(
    state: tauri::State<'_, AppState>,
    window: WorkspaceWindow,
    repository_id: RepositoryId,
) -> std::result::Result<WorkspaceSnapshot, String> {
    with_workspace(&state, &window.0, |workspace| {
        workspace.select_repository(repository_id)
    })
}

#[tauri::command]
pub fn workspace_select_worktree(
    state: tauri::State<'_, AppState>,
    window: WorkspaceWindow,
    worktree_id: WorktreeId,
    session_id: Option<SessionId>,
) -> std::result::Result<WorkspaceSnapshot, String> {
    with_workspace(&state, &window.0, |workspace| match session_id {
        Some(sid) => workspace.switch_session_worktree(sid, worktree_id, true),
        None => workspace.select_worktree(worktree_id),
    })
}

/// Every local branch of the repository, refreshed from git each time the selector opens.
#[tauri::command(async)]
pub fn workspace_list_branches(
    state: tauri::State<'_, AppState>,
    window: WorkspaceWindow,
    worktree_id: WorktreeId,
) -> std::result::Result<crate::app::workspace::BranchList, String> {
    with_workspace(&state, &window.0, |workspace| {
        workspace.list_branches(worktree_id)
    })
}

/// Tries to move to a branch; when git refuses, the error says why and nothing changed.
#[tauri::command(async)]
pub fn workspace_select_branch(
    state: tauri::State<'_, AppState>,
    window: WorkspaceWindow,
    worktree_id: WorktreeId,
    name: String,
    session_id: Option<SessionId>,
) -> std::result::Result<WorkspaceSnapshot, String> {
    with_workspace(&state, &window.0, |workspace| {
        workspace.select_branch_for(worktree_id, &name, session_id, true)
    })
}

/// Goes to a branch by name: local, or on the remote (fetched for if need be). `repository` names
/// the member of the workspace it is in, when the caller knows.
#[tauri::command(async)]
pub fn workspace_go_to_branch(
    state: tauri::State<'_, AppState>,
    window: WorkspaceWindow,
    worktree_id: WorktreeId,
    name: String,
    repository: Option<String>,
    session_id: Option<SessionId>,
) -> std::result::Result<WorkspaceSnapshot, String> {
    with_workspace(&state, &window.0, |workspace| {
        workspace.go_to_branch_for(worktree_id, &name, repository.as_deref(), session_id)
    })
}

/// Brings the remotes up to date and lists the branches again.
#[tauri::command(async)]
pub fn workspace_fetch_branches(
    state: tauri::State<'_, AppState>,
    window: WorkspaceWindow,
    worktree_id: WorktreeId,
) -> std::result::Result<crate::app::workspace::BranchList, String> {
    with_workspace(&state, &window.0, |workspace| {
        workspace.fetch_branches(worktree_id)
    })
}

/// Checks out a remote branch (`origin/feature`), as a local branch that tracks it.
#[tauri::command(async)]
pub fn workspace_checkout_remote_branch(
    state: tauri::State<'_, AppState>,
    window: WorkspaceWindow,
    worktree_id: WorktreeId,
    remote: String,
    session_id: Option<SessionId>,
) -> std::result::Result<WorkspaceSnapshot, String> {
    with_workspace(&state, &window.0, |workspace| {
        workspace.checkout_remote_branch_for(worktree_id, &remote, session_id)
    })
}

/// Makes a branch from another branch, a remote one, a tag or a commit, and moves to it.
#[tauri::command(async)]
pub fn workspace_create_branch(
    state: tauri::State<'_, AppState>,
    window: WorkspaceWindow,
    worktree_id: WorktreeId,
    name: String,
    base: String,
    session_id: Option<SessionId>,
) -> std::result::Result<WorkspaceSnapshot, String> {
    with_workspace(&state, &window.0, |workspace| {
        workspace.open_branch_worktree_for(worktree_id, &name, Some(&base), session_id)
    })
}

#[tauri::command]
pub fn workspace_create_session(
    state: tauri::State<'_, AppState>,
    window: WorkspaceWindow,
    repository_id: RepositoryId,
    worktree_id: WorktreeId,
    title: Option<String>,
    provider: Option<ProviderKind>,
    like: Option<SessionId>,
) -> std::result::Result<WorkspaceSnapshot, String> {
    with_workspace(&state, &window.0, |workspace| {
        let provider = provider.unwrap_or(ProviderKind::Fake);
        // The chat on screen, when it runs the same harness: the new one keeps its model and
        // effort (another harness has other models).
        let settings = like
            .and_then(|id| workspace.store.get_session(id).ok().flatten())
            .filter(|session| session.provider == provider)
            .map(|session| (session.model, session.effort));
        workspace.create_session_with(repository_id, worktree_id, title, provider, settings)
    })
}

/// A new chat that goes on from one reply of a chat, in any harness.
#[tauri::command]
pub fn workspace_fork_session(
    state: tauri::State<'_, AppState>,
    window: WorkspaceWindow,
    session_id: SessionId,
    message_id: String,
) -> std::result::Result<WorkspaceSnapshot, String> {
    // The live conversation first: the store only has what was saved when the last turn ended.
    let live = state
        .agent_runtime()
        .snapshot(&session_id)
        .map(|snapshot| snapshot.items)
        .unwrap_or_default();
    let items = if live.is_empty() {
        state.store.list_chat_items(session_id).map_err(map_error)?
    } else {
        live
    };
    with_workspace(&state, &window.0, |workspace| {
        workspace.fork_session(session_id, &message_id, &items)
    })
}

#[tauri::command]
pub fn workspace_open_session(
    state: tauri::State<'_, AppState>,
    window: WorkspaceWindow,
    session_id: SessionId,
) -> std::result::Result<WorkspaceSnapshot, String> {
    with_workspace(&state, &window.0, |workspace| {
        workspace.open_session(session_id)
    })
}

/// Deletes a chat for good: its agent is stopped first (a running turn ends with it), then its
/// messages, checkpoints, decisions and diagrams go. The code and git are untouched.
#[tauri::command(async)]
pub fn workspace_delete_session(
    state: tauri::State<'_, AppState>,
    window: WorkspaceWindow,
    session_id: SessionId,
) -> std::result::Result<WorkspaceSnapshot, String> {
    state.engine.stop_session_for_delete(session_id);
    with_workspace(&state, &window.0, |workspace| {
        workspace.delete_session(session_id)
    })
}

#[tauri::command]
pub fn terminal_tabs(
    state: tauri::State<'_, AppState>,
    workspace_id: WorkspaceId,
    worktree_id: WorktreeId,
) -> Vec<u32> {
    state.pty_host().tabs(workspace_id, worktree_id)
}

/// Opens a terminal tab, or finds it open. It is the workspace's: its shell runs in the
/// workspace sandbox, where the developer logs in to the CLIs the agents' commands then use.
#[tauri::command]
pub fn terminal_ensure(
    tab: u32,
    state: tauri::State<'_, AppState>,
    worktree_id: WorktreeId,
    workspace_id: WorkspaceId,
    cwd: String,
    cols: u16,
    rows: u16,
) -> std::result::Result<PtyEnsureResponse, String> {
    use crate::ports::AgentRuntime as _;
    let cwd = std::path::PathBuf::from(cwd);
    let sandbox = crate::adapters::agents::workspace_sandbox::for_workspace(
        state.store.as_ref(),
        state.agents.config_dir().as_deref(),
        workspace_id,
    )
    .map_err(map_error)?;
    let real = crate::adapters::agents::sandbox::real;
    if !sandbox
        .folders
        .iter()
        .any(|folder| real(&cwd).starts_with(real(folder)))
    {
        return Err(map_error(Error::new(
            crate::domain::ErrorCode::Invalid,
            "that folder is not in this workspace",
        )));
    }
    state
        .pty_host()
        .ensure_session(PtySpawnRequest {
            tab,
            workspace_id,
            worktree_id,
            cwd,
            cols,
            rows,
            sandbox,
        })
        .map_err(map_error)
}

#[tauri::command(async)]
pub fn terminal_write(
    state: tauri::State<'_, AppState>,
    session_id: PtySessionId,
    data: String,
) -> std::result::Result<(), String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|error| Error::new(crate::domain::ErrorCode::Invalid, error.to_string()))
        .map_err(map_error)?;
    state
        .pty_host()
        .write(&session_id, &bytes)
        .map_err(map_error)
}

#[tauri::command]
pub fn terminal_resize(
    state: tauri::State<'_, AppState>,
    session_id: PtySessionId,
    cols: u16,
    rows: u16,
) -> std::result::Result<(), String> {
    state
        .pty_host()
        .resize(&session_id, cols, rows)
        .map_err(map_error)
}

#[tauri::command(async)]
pub fn terminal_kill(
    state: tauri::State<'_, AppState>,
    session_id: PtySessionId,
) -> std::result::Result<(), String> {
    state.pty_host().kill(&session_id).map_err(map_error)
}

/// Where each provider's five-hour and weekly limits stand, as far as the providers have said.
#[tauri::command]
pub fn agent_usage(state: tauri::State<'_, AppState>) -> Vec<crate::domain::ProviderUsage> {
    state.agent_runtime().usage()
}

/// Serialises the read-change-write of the stored profiles.
static PROFILES_LOCK: parking_lot::Mutex<()> = parking_lot::Mutex::new(());

fn change_profiles(
    state: &AppState,
    change: impl FnOnce(&mut crate::domain::Profiles) -> Result<()>,
) -> std::result::Result<crate::domain::Profiles, String> {
    let _guard = PROFILES_LOCK.lock();
    let stored = state
        .store
        .get_preference(crate::domain::PROFILES_KEY)
        .map_err(map_error)?;
    let mut profiles = crate::domain::Profiles::parse(stored.as_deref());
    change(&mut profiles).map_err(map_error)?;
    let json = profiles.to_json().map_err(map_error)?;
    state
        .store
        .set_preference(crate::domain::PROFILES_KEY, &json)
        .map_err(map_error)?;
    Ok(profiles)
}

/// Every launch profile, and the one new chats of each harness start with.
#[tauri::command]
pub fn profiles_list(state: tauri::State<'_, AppState>) -> crate::domain::Profiles {
    let stored = state
        .store
        .get_preference(crate::domain::PROFILES_KEY)
        .ok()
        .flatten();
    crate::domain::Profiles::parse(stored.as_deref())
}

/// Adds a profile, or changes the one with the same id.
#[tauri::command]
pub fn profile_save(
    state: tauri::State<'_, AppState>,
    profile: crate::domain::HarnessProfile,
) -> std::result::Result<crate::domain::Profiles, String> {
    change_profiles(&state, |profiles| profiles.save(profile).map(|_| ()))
}

#[tauri::command]
pub fn profile_delete(
    state: tauri::State<'_, AppState>,
    id: String,
) -> std::result::Result<crate::domain::Profiles, String> {
    change_profiles(&state, |profiles| {
        profiles.delete(&id);
        Ok(())
    })
}

/// Chooses the profile (account) one chat starts its harness with (`None`: the default way).
/// The chat switches at its next message.
#[tauri::command(async)]
pub fn agent_set_profile(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
    profile: Option<String>,
) -> std::result::Result<ChatSession, String> {
    state
        .agent_runtime()
        .set_profile(&session_id, profile)
        .map_err(map_error)
}

/// What a profile's command would run, so the form can say so before anything is saved.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileCheck {
    pub ok: bool,
    pub message: String,
}

#[tauri::command]
pub fn profile_check(command: String) -> ProfileCheck {
    use crate::adapters::agents::process::resolve_program;
    let home = std::env::var_os("HOME").map(std::path::PathBuf::from);
    let parsed = match crate::domain::parse_command(&command, home.as_deref()) {
        Ok(parsed) => parsed,
        Err(error) => {
            return ProfileCheck {
                ok: false,
                message: error.message,
            };
        }
    };
    let settings = match parsed.env.len() {
        0 => String::new(),
        1 => " with 1 setting".to_string(),
        n => format!(" with {n} settings"),
    };
    match parsed.program {
        None => ProfileCheck {
            ok: true,
            message: format!("Starts the usual program{settings}."),
        },
        Some(word) => match resolve_program(&word) {
            Some(path) => ProfileCheck {
                ok: true,
                message: format!("Runs {}{settings}.", path.display()),
            },
            None => ProfileCheck {
                ok: false,
                message: format!("{word} was not found."),
            },
        },
    }
}

#[tauri::command]
pub fn agent_list_providers(state: tauri::State<'_, AppState>) -> Vec<ProviderDescriptor> {
    state.agent_runtime().providers()
}

#[tauri::command]
pub fn agent_list_mcp_processes(
    state: tauri::State<'_, AppState>,
) -> std::result::Result<Vec<McpProcessInfo>, String> {
    state.agent_runtime().mcp_processes().map_err(map_error)
}

#[tauri::command]
pub fn agent_stop_mcp_process(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
    server_name: String,
    pid: u32,
    process_started_at: u64,
) -> std::result::Result<(), String> {
    state
        .agent_runtime()
        .stop_mcp_process(&session_id, &server_name, pid, process_started_at)
        .map_err(map_error)
}

#[tauri::command]
pub fn agent_repository_mcp_approval(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
) -> std::result::Result<Option<crate::domain::agent::RepositoryMcpApproval>, String> {
    state
        .agent_runtime()
        .repository_mcp_approval(&session_id)
        .map_err(map_error)
}

#[tauri::command]
pub fn agent_trust_repository_mcp(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
    fingerprint: String,
) -> std::result::Result<(), String> {
    state
        .agent_runtime()
        .trust_repository_mcp(&session_id, &fingerprint)
        .map_err(map_error)
}

#[tauri::command(async)]
pub fn agent_start_session(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
) -> std::result::Result<(), String> {
    use tauri::Emitter;
    if state
        .engine
        .ensure_chat_worktree(session_id)
        .map_err(map_error)?
    {
        let _ = app.emit(events::WORKSPACE_EVENT, ());
    }
    let session = state
        .store
        .get_session(session_id)
        .map_err(map_error)?
        .ok_or_else(|| Error::new(ErrorCode::NotFound, "session not found"))
        .map_err(map_error)?;
    state
        .agent_runtime()
        .start_session(&session)
        .map_err(map_error)
}

#[tauri::command(async)]
pub fn agent_configure_session(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
    model: Option<String>,
    effort: Option<String>,
    agent: Option<String>,
) -> std::result::Result<ChatSession, String> {
    state
        .agent_runtime()
        .configure_session(&session_id, model, effort, agent)
        .map_err(map_error)
}

#[tauri::command(async)]
pub fn agent_switch_provider(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
    provider: ProviderKind,
) -> std::result::Result<ChatSession, String> {
    state
        .engine
        .multitask_check_provider_switch(session_id)
        .map_err(map_error)?;
    state
        .agent_runtime()
        .switch_provider(&session_id, provider)
        .map_err(map_error)
}

#[tauri::command(async)]
pub fn agent_message_subagent(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
    subagent_id: String,
    text: String,
) -> std::result::Result<(), String> {
    autocomplete::learn(&state, session_id, &text);
    // A change delegated through BTW is watched from the message that asks for it.
    if let Ok(child) = subagent_id.parse::<uuid::Uuid>() {
        state.engine.turn_started(SessionId(child));
    }
    state
        .agent_runtime()
        .message_subagent(&session_id, &subagent_id, &text)
        .map_err(map_error)
}

/// What `/` offers in a chat: Ataraxia commands and the live harness resources.
#[tauri::command(async)]
pub fn agent_list_composer_resources(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
) -> std::result::Result<Vec<ComposerResource>, String> {
    let session = state
        .store
        .get_session(session_id)
        .map_err(map_error)?
        .ok_or_else(|| "session not found".to_string())?;
    let capabilities = state
        .agent_runtime()
        .capabilities(session.provider)
        .map_err(map_error)?;
    let mut resources: Vec<ComposerResource> = crate::domain::agent::ataraxia_commands()
        .into_iter()
        .map(|command| ComposerResource {
            kind: ComposerResourceKind::Command,
            name: command.name,
            description: command.description,
            hint: command.hint,
            source: command.source,
        })
        .collect();
    if let Some(compact) = resources.iter_mut().find(|item| item.name == "compact") {
        if !capabilities.compact {
            compact.description = "Unavailable for this session".into();
        }
        compact.hint = capabilities
            .compact_instructions
            .then(|| "[instructions]".to_string());
    }
    let mut names: std::collections::HashSet<String> =
        resources.iter().map(|item| item.name.clone()).collect();
    resources.extend(
        state
            .agent_runtime()
            .session_composer_resources(&session_id)
            .map_err(map_error)?
            .into_iter()
            .filter(|resource| names.insert(resource.name.clone())),
    );
    Ok(resources)
}

#[tauri::command(async)]
pub fn agent_list_mcp_composer_items(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
    mentions: bool,
) -> Vec<ComposerResource> {
    state
        .agent_runtime()
        .mcp_composer_items(session_id, mentions)
}

#[tauri::command(async)]
pub fn agent_get_options(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
) -> std::result::Result<SessionOptions, String> {
    state
        .agent_runtime()
        .session_options(&session_id)
        .map_err(map_error)
}

#[tauri::command(async)]
pub fn agent_prompt(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
    text: String,
    images: Option<Vec<ImageUpload>>,
) -> std::result::Result<TurnId, String> {
    use tauri::Emitter;
    if state
        .engine
        .ensure_chat_worktree(session_id)
        .map_err(map_error)?
    {
        let _ = app.emit(events::WORKSPACE_EVENT, ());
    }
    // A new manual message supersedes an automatic continuation.
    state.engine.cancel_rate_wait(session_id);
    state.engine.reset_refusal_continuations(session_id);
    state.engine.checklist_developer_spoke(session_id);
    autocomplete::learn(&state, session_id, &text);
    // Marks where the working tree stands, so this turn's changes become a checkpoint.
    state.engine.turn_started(session_id);
    state
        .agent_runtime()
        .prompt_with_images(&session_id, &text, images.unwrap_or_default())
        .map_err(map_error)
}

/// A picture attached to a message, as a `data:` URL the window can show.
#[tauri::command]
pub fn agent_attachment(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
    id: String,
) -> std::result::Result<String, String> {
    state
        .agent_runtime()
        .attachment(&session_id, &id)
        .map_err(map_error)
}

/// What the chat has waiting for the agent to finish.
#[tauri::command]
pub fn agent_queue(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
) -> std::result::Result<MessageQueue, String> {
    Ok(state.engine.queue(session_id))
}

/// Queues a message to go out when the agent is done, one after another.
#[tauri::command(async)]
pub fn agent_enqueue(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
    text: String,
    images: Option<Vec<ImageUpload>>,
) -> std::result::Result<MessageQueue, String> {
    autocomplete::learn(&state, session_id, &text);
    state
        .engine
        .enqueue(session_id, &text, images.unwrap_or_default())
        .map_err(map_error)
}

#[tauri::command]
pub fn agent_queue_remove(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
    id: String,
) -> std::result::Result<MessageQueue, String> {
    Ok(state.engine.queue_remove(session_id, &id))
}

/// Moves a queued message to another place in the line; 0 is the next one to go out.
#[tauri::command]
pub fn agent_queue_move(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
    id: String,
    to: usize,
) -> std::result::Result<MessageQueue, String> {
    Ok(state.engine.queue_move(session_id, &id, to))
}

/// Holds the chat's queue so it does not go on by itself, or lets it go on again.
#[tauri::command(async)]
pub fn agent_queue_set_paused(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
    paused: bool,
) -> std::result::Result<MessageQueue, String> {
    state
        .engine
        .queue_set_paused(session_id, paused)
        .map_err(map_error)
}

/// What the chat has scheduled to be sent to the agent later, soonest first.
#[tauri::command]
pub fn schedule_list(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
) -> std::result::Result<Vec<crate::domain::Schedule>, String> {
    Ok(state.engine.schedules(session_id))
}

/// What the chat is waiting on through monitors, oldest first.
#[tauri::command]
pub fn monitor_list(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
) -> std::result::Result<Vec<crate::domain::Monitor>, String> {
    Ok(state.engine.monitors(session_id))
}

/// The checklist the chat's agent keeps, in the order it wrote it.
#[tauri::command]
pub fn checklist_list(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
) -> std::result::Result<Vec<crate::domain::ChecklistItem>, String> {
    Ok(state.engine.checklist(session_id))
}

/// Cancels a monitor: it ends, and the agent is sent the message of its ending.
#[tauri::command]
pub fn monitor_cancel(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
    id: String,
) -> std::result::Result<(), String> {
    state
        .engine
        .monitor_cancel(session_id, &id)
        .map_err(map_error)
}

/// Cancels one scheduled message.
#[tauri::command]
pub fn schedule_cancel(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
    id: String,
) -> std::result::Result<Vec<crate::domain::Schedule>, String> {
    state
        .engine
        .schedule_cancel(session_id, &id)
        .map_err(map_error)
}

/// Stops the running turn and sends this queued message next, ahead of the others.
#[tauri::command(async)]
pub fn agent_queue_send_now(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
    id: String,
) -> std::result::Result<MessageQueue, String> {
    state
        .engine
        .queue_send_now(session_id, &id)
        .map_err(map_error)
}

/// What the handoff of a chat came to: written by its model, or made by the app.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HandoffOutcome {
    pub by_model: bool,
}

/// Has the chat's own model write the handoff of its conversation, keeps it for the next message
/// of the chat, and puts a line in its history. `summary` is the note the app made, which stands
/// in when the model cannot write one.
#[tauri::command(async)]
pub fn agent_write_handoff(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
    reason: String,
    summary: String,
) -> std::result::Result<HandoffOutcome, String> {
    let written = state
        .engine
        .write_handoff(session_id, &reason, &summary)
        .map_err(map_error)?;
    state
        .agents
        .save_handoff(&session_id, &written.text, written.by_model)
        .map_err(map_error)?;
    state.agents.note(
        &session_id,
        if written.by_model {
            "Handoff saved."
        } else {
            "Handoff saved, made from the conversation: the model could not write it."
        },
    );
    Ok(HandoffOutcome {
        by_model: written.by_model,
    })
}

#[tauri::command(async)]
pub fn agent_cancel(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
    turn_id: Option<TurnId>,
) -> std::result::Result<(), String> {
    state.engine.cancel_rate_wait(session_id);
    // What the agent left open on its checklist waits for the developer now.
    state.engine.checklist_stopped(session_id);
    // The agents it called on stop with it.
    state.engine.cancel_subagents(session_id);
    // A manager that is stopped (its usage ran out, say) takes its workers with it.
    state.engine.multitask_cancel_workers(session_id);
    state
        .agent_runtime()
        .cancel(&session_id, turn_id.as_ref())
        .map_err(map_error)
}

#[tauri::command(async)]
pub fn agent_resolve_permission(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
    request_id: PermissionRequestId,
    allow: bool,
    answers: Option<std::collections::BTreeMap<String, String>>,
    remember: Option<bool>,
    instruction: Option<String>,
) -> std::result::Result<(), String> {
    if let Some(instruction) = instruction {
        return state
            .engine
            .redirect_permission(session_id, request_id, &instruction)
            .map_err(map_error);
    }
    state
        .agent_runtime()
        .resolve_permission(
            &session_id,
            PermissionDecision {
                request_id,
                allow,
                remember: remember.unwrap_or(false),
                answers: answers.unwrap_or_default(),
            },
        )
        .map_err(map_error)
}

#[tauri::command]
pub fn agent_get_snapshot(
    state: tauri::State<'_, AppState>,
    session_id: SessionId,
) -> std::result::Result<ChatSnapshot, String> {
    let mut snapshot = state
        .agent_runtime()
        .snapshot(&session_id)
        .map_err(map_error)?;
    snapshot.rate_limit_at = state
        .engine
        .rate_waits
        .lock()
        .get(&session_id)
        .map(|wait| wait.1);
    Ok(snapshot)
}

#[tauri::command]
pub fn agent_cancel_rate_wait(state: tauri::State<'_, AppState>, session_id: SessionId) {
    state.engine.cancel_rate_wait(session_id);
}
