//! Commands for the memory screens: Settings and the graph. They act as the developer, who sees
//! every memory, global and of every workspace.

use serde::{Deserialize, Deserializer, Serialize};

use super::{AppState, map_error};
use crate::app::memory::{self, NewMemory, Patch, Viewer};
use crate::app::memory_context::{self, Refusal};
use crate::domain::ids::WorkspaceId;
use crate::domain::{
    ContextDoc, ContextKind, Memory, MemoryAuthor, MemoryKind, MemoryLink, MemorySource, Relation,
};

type Res<T> = std::result::Result<T, String>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemorySnapshot {
    pub enabled: bool,
    pub memories: Vec<Memory>,
    pub links: Vec<MemoryLink>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryInput {
    pub kind: MemoryKind,
    /// `None` is the developer's global memory.
    pub workspace_id: Option<WorkspaceId>,
    pub title: String,
    pub body: String,
    #[serde(default)]
    pub tags: Vec<String>,
    pub expires_at: Option<String>,
}

/// Tells "not given" from "given as null": a patch that names `workspaceId: null` moves the
/// memory to the global scope, and one that leaves it out leaves it where it is.
fn given<'de, D, T>(deserializer: D) -> std::result::Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryChange {
    pub kind: Option<MemoryKind>,
    #[serde(default, deserialize_with = "given")]
    pub workspace_id: Option<Option<WorkspaceId>>,
    pub title: Option<String>,
    pub body: Option<String>,
    pub tags: Option<Vec<String>>,
    pub source: Option<MemorySource>,
    #[serde(default, deserialize_with = "given")]
    pub expires_at: Option<Option<String>>,
}

#[tauri::command]
pub fn memory_snapshot(state: tauri::State<'_, AppState>) -> Res<MemorySnapshot> {
    let store = state.store.as_ref();
    let graph = memory::graph(store, Viewer::developer()).map_err(map_error)?;
    Ok(MemorySnapshot {
        enabled: memory::enabled(store),
        memories: graph.memories,
        links: graph.links,
    })
}

#[tauri::command]
pub fn memory_set_enabled(state: tauri::State<'_, AppState>, enabled: bool) -> Res<()> {
    memory::set_enabled(state.store.as_ref(), enabled).map_err(map_error)
}

#[tauri::command]
pub fn memory_create(state: tauri::State<'_, AppState>, input: MemoryInput) -> Res<Memory> {
    memory::create(
        state.store.as_ref(),
        Viewer::developer(),
        NewMemory {
            kind: input.kind,
            workspace_id: input.workspace_id,
            title: input.title,
            body: input.body,
            tags: input.tags,
            // Written by the developer, so it is their word.
            source: MemorySource::User,
            expires_at: input.expires_at,
            links: Vec::new(),
        },
    )
    .map(|created| created.memory)
    .map_err(map_error)
}

#[tauri::command]
pub fn memory_update(
    state: tauri::State<'_, AppState>,
    id: String,
    change: MemoryChange,
) -> Res<Memory> {
    memory::update(
        state.store.as_ref(),
        Viewer::developer(),
        &id,
        Patch {
            kind: change.kind,
            workspace_id: change.workspace_id,
            title: change.title,
            body: change.body,
            tags: change.tags,
            source: change.source,
            expires_at: change.expires_at,
        },
    )
    .map_err(map_error)
}

#[tauri::command]
pub fn memory_delete(state: tauri::State<'_, AppState>, id: String) -> Res<()> {
    memory::delete(state.store.as_ref(), Viewer::developer(), &id).map_err(map_error)
}

#[tauri::command]
pub fn memory_link(
    state: tauri::State<'_, AppState>,
    from: String,
    to: String,
    relation: Relation,
) -> Res<MemoryLink> {
    memory::link(
        state.store.as_ref(),
        Viewer::developer(),
        &from,
        &to,
        relation,
    )
    .map_err(map_error)
}

#[tauri::command]
pub fn memory_unlink(
    state: tauri::State<'_, AppState>,
    from: String,
    to: String,
    relation: Relation,
) -> Res<()> {
    memory::unlink(
        state.store.as_ref(),
        Viewer::developer(),
        &from,
        &to,
        relation,
    )
    .map_err(map_error)
}

/// A contextual document as Settings shows it: the text, its size against its limit, whether it is
/// put in front of the agents, and the earlier versions that can be restored.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextView {
    #[serde(flatten)]
    pub doc: ContextDoc,
    pub tokens: usize,
    pub max_tokens: usize,
    pub enabled: bool,
    pub history: Vec<ContextDoc>,
}

fn context_view(
    store: &dyn crate::ports::Store,
    kind: ContextKind,
    workspace: Option<WorkspaceId>,
) -> Res<ContextView> {
    let doc = memory_context::read(store, kind, workspace).map_err(map_error)?;
    let history = memory_context::history(store, kind, workspace)
        .map_err(map_error)?
        .into_iter()
        .filter(|earlier| earlier.version != doc.version)
        .collect();
    Ok(ContextView {
        tokens: doc.tokens(),
        max_tokens: kind.max_tokens(),
        enabled: memory_context::enabled(store, kind),
        history,
        doc,
    })
}

/// The User document and the Journal of `workspace_id` (none when no workspace is open).
#[tauri::command]
pub fn memory_context_snapshot(
    state: tauri::State<'_, AppState>,
    workspace_id: Option<WorkspaceId>,
) -> Res<Vec<ContextView>> {
    let store = state.store.as_ref();
    let mut views = vec![context_view(store, ContextKind::User, None)?];
    if workspace_id.is_some() {
        views.push(context_view(store, ContextKind::Journal, workspace_id)?);
    }
    Ok(views)
}

/// The developer replaces a document by hand. A document that changed since it was read is
/// refused with the words to show, so what an agent just wrote is not lost.
#[tauri::command]
pub fn memory_context_write(
    state: tauri::State<'_, AppState>,
    kind: ContextKind,
    workspace_id: Option<WorkspaceId>,
    base_version: i64,
    body: String,
) -> Res<ContextView> {
    let store = state.store.as_ref();
    memory_context::write(
        store,
        kind,
        workspace_id,
        base_version,
        &body,
        MemoryAuthor::Developer,
    )
    .map_err(|refusal| match refusal {
        Refusal::Stale(_) => {
            "An agent changed this document while you were editing. Reload it and apply your edit again.".to_string()
        }
        Refusal::Invalid(message) => message,
    })?;
    context_view(store, kind, workspace_id)
}

#[tauri::command]
pub fn memory_context_restore(
    state: tauri::State<'_, AppState>,
    kind: ContextKind,
    workspace_id: Option<WorkspaceId>,
    version: i64,
) -> Res<ContextView> {
    let store = state.store.as_ref();
    memory_context::restore(store, kind, workspace_id, version).map_err(map_error)?;
    context_view(store, kind, workspace_id)
}

#[tauri::command]
pub fn memory_context_set_enabled(
    state: tauri::State<'_, AppState>,
    kind: ContextKind,
    enabled: bool,
) -> Res<()> {
    memory_context::set_enabled(state.store.as_ref(), kind, enabled).map_err(map_error)
}
