//! Workspace use-cases: repositories, worktrees, chat sessions.

use std::collections::HashMap;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::domain::agent::ProviderKind;
use crate::domain::ids::{RepositoryId, SessionId, WorkspaceId, WorktreeId};
use crate::domain::time::now_rfc3339;
use crate::domain::{
    ChatItem, ChatRole, ChatSession, Error, ErrorCode, RepoInfo, Repository, Result, SessionKind,
    SessionStatus, Workspace, Worktree, WorktreeInfo,
};
use crate::ports::{FilesProbe, Git, Store};

const PREF_SELECTED_REPO: &str = "selected_repository_id";
const PREF_SELECTED_WORKTREE: &str = "selected_worktree_id";
const PREF_SELECTED_SESSION: &str = "selected_session_id";
const PREF_SELECTED_WORKSPACE: &str = "selected_workspace_id";
const PREF_PREVIOUS_WORKSPACE: &str = "previous_workspace_id";

/// The repository a workspace was last looking at.
/// A folder used as a project without git: its name is the folder's.
fn plain_folder(root: std::path::PathBuf) -> RepoInfo {
    let name = root
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| root.display().to_string());
    RepoInfo { root, name }
}

/// `key` as `window` keeps it: the plain key for the first window, a prefixed one for the others.
fn scoped_key(window: Option<&str>, key: &str) -> String {
    match window {
        None | Some(MAIN_WINDOW) => key.to_string(),
        Some(window) => format!("window:{window}:{key}"),
    }
}

fn focus_key(workspace_id: WorkspaceId) -> String {
    format!("focus_repository:{}", workspace_id.0)
}

/// The chat last opened in a workspace.
fn session_key(workspace_id: WorkspaceId) -> String {
    format!("selected_session:{}", workspace_id.0)
}

/// The worktree of a repository the user last had selected.
fn worktree_key(repository_id: RepositoryId) -> String {
    format!("worktree_of:{}", repository_id.0)
}

const MAX_WORKSPACE_NAME: usize = 60;
const MAX_FORK_TITLE: usize = 80;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkspaceSnapshot {
    pub repositories: Vec<Repository>,
    pub workspaces: Vec<Workspace>,
    pub selected_workspace_id: Option<WorkspaceId>,
    /// The repository in focus: the one Code, the terminal and the branch selector show. It is
    /// always a member of the selected workspace.
    pub selected_repository_id: Option<RepositoryId>,
    /// The worktrees of every repository of the selected workspace, the one in focus first.
    pub worktrees: Vec<Worktree>,
    pub selected_worktree_id: Option<WorktreeId>,
    /// The chats of the selected workspace. A chat belongs to its workspace, whichever of its
    /// repositories it started in.
    pub sessions: Vec<ChatSession>,
    pub selected_session_id: Option<SessionId>,
    /// The chats of every other workspace, so the list can show them all, grouped by workspace.
    #[serde(default)]
    pub other_sessions: Vec<ChatSession>,
}

/// A branch as the selector shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BranchView {
    pub name: String,
    pub current: bool,
    /// The worktree that already has it checked out, when it is one of the repository's.
    pub worktree_id: Option<WorktreeId>,
}

/// Every local branch, plus the workspace as it is now (the worktree list is refreshed first).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BranchList {
    pub branches: Vec<BranchView>,
    /// Remote branches (`origin/feature`) that have no local branch of the same name yet.
    #[serde(default)]
    pub remotes: Vec<String>,
    pub workspace: WorkspaceSnapshot,
}

/// What the files of a worktree looked like the last time [`WorkspaceService::follow_files`]
/// looked.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FilesSeen {
    probe: FilesProbe,
    status: String,
}

/// The repositories a chat sees as (name, folder): its own first, then one worktree of every
/// other member of its workspace.
pub fn session_roots(
    store: &dyn Store,
    session: &ChatSession,
) -> Result<Vec<(String, std::path::PathBuf)>> {
    let mut ids = vec![session.worktree_id];
    ids.extend(store.session_worktrees(session.id)?);
    let mut roots: Vec<(RepositoryId, String, std::path::PathBuf)> = Vec::new();
    for id in ids {
        let Some(worktree) = store.get_worktree(id)? else {
            continue;
        };
        if roots
            .iter()
            .any(|(repo, _, _)| *repo == worktree.repository_id)
        {
            continue;
        }
        let name = store
            .get_repository(worktree.repository_id)?
            .map(|repository| repository.name)
            .unwrap_or_default();
        roots.push((worktree.repository_id, name, worktree.path));
    }
    Ok(roots
        .into_iter()
        .map(|(_, name, path)| (name, path))
        .collect())
}

/// The files a chat can name to Ataraxia: those of its own repository as they are, and those of
/// every other repository of the workspace as `<repository>/<path>`.
pub fn known_files(
    store: &dyn Store,
    git: &dyn Git,
    session: &ChatSession,
) -> Result<std::collections::HashSet<String>> {
    let mut known = std::collections::HashSet::new();
    for (index, (name, path)) in session_roots(store, session)?.into_iter().enumerate() {
        let files = match git.list_files(&path) {
            Ok(files) => files,
            // The first one is the chat's own and has to be readable; another may be gone.
            Err(error) if index == 0 => return Err(error),
            Err(_) => continue,
        };
        if index == 0 {
            known.extend(files);
        } else {
            known.extend(files.into_iter().map(|file| format!("{name}/{file}")));
        }
    }
    Ok(known)
}

/// A branch name as git knows it, from what a person pasted: `refs/heads/` and `refs/remotes/`
/// prefixes and stray whitespace or quotes go. `origin/x` stays as it is (it names a remote branch).
pub fn clean_branch_name(input: &str) -> Result<String> {
    let name = input
        .trim()
        .trim_matches(|c| c == '"' || c == '\'' || c == '`');
    let name = name
        .strip_prefix("refs/heads/")
        .or_else(|| name.strip_prefix("refs/remotes/"))
        .unwrap_or(name)
        .trim();
    if name.is_empty()
        || name.starts_with('-')
        || name.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(Error::new(
            ErrorCode::Invalid,
            format!("`{}` is not a branch name", input.trim()),
        ));
    }
    Ok(name.to_string())
}

pub struct WorkspaceService<'a> {
    pub git: &'a dyn Git,
    pub store: &'a dyn Store,
    /// The window this service speaks for. What a window has on screen (workspace, repository,
    /// worktree, chat) is its own, kept under keys named after it; `None`, and the first window
    /// (`main`), use the plain keys, so a database from before windows opens just as it was.
    pub window: Option<&'a str>,
}

/// The first window: its selection lives under the plain keys.
pub const MAIN_WINDOW: &str = "main";

impl<'a> WorkspaceService<'a> {
    pub fn bootstrap(&self) -> Result<WorkspaceSnapshot> {
        let repositories = self.store.list_repositories()?;
        let workspaces = self.store.list_workspaces()?;
        let selected = self.resolve_workspace(&workspaces)?;
        let selected_workspace_id = selected.map(|workspace| workspace.id);
        let selected_repository_id = match selected {
            Some(workspace) => self.resolve_focus(workspace, &repositories)?,
            None => None,
        };

        let (worktrees, sessions, selected_worktree_id, selected_session_id) =
            if let (Some(workspace), Some(repository_id)) = (selected, selected_repository_id) {
                let focus_worktrees = self.store.list_worktrees(repository_id)?;
                let sessions = self.store.list_workspace_sessions(workspace.id)?;
                let remembered = |key: &str| -> Result<Option<WorktreeId>> {
                    Ok(self.preference_id(key)?.and_then(|id| {
                        focus_worktrees
                            .iter()
                            .find(|item| item.id.0.to_string() == id)
                            .map(|item| item.id)
                    }))
                };
                let selected_worktree_id = match remembered(PREF_SELECTED_WORKTREE)? {
                    Some(id) => Some(id),
                    None => match remembered(&worktree_key(repository_id))? {
                        Some(id) => Some(id),
                        None => focus_worktrees.first().map(|item| item.id),
                    },
                };
                // The worktrees of every member, the one in focus first: the sessions list names the
                // worktree each chat runs in, and that may be in another member.
                let mut worktrees = focus_worktrees.clone();
                for member in &workspace.repository_ids {
                    if *member != repository_id {
                        worktrees.extend(self.store.list_worktrees(*member)?);
                    }
                }
                let remembered_session = self
                    .preference_id(&session_key(workspace.id))?
                    .or(self.preference_id(PREF_SELECTED_SESSION)?);
                let selected_session_id = remembered_session
                    .and_then(|id| {
                        sessions
                            .iter()
                            .find(|item| item.id.0.to_string() == id)
                            .map(|item| item.id)
                    })
                    .or_else(|| {
                        sessions
                            .iter()
                            .max_by(|a, b| {
                                a.last_opened_at
                                    .as_deref()
                                    .unwrap_or(&a.updated_at)
                                    .cmp(b.last_opened_at.as_deref().unwrap_or(&b.updated_at))
                                    .then_with(|| a.created_at.cmp(&b.created_at))
                            })
                            .map(|item| item.id)
                    });
                (
                    worktrees,
                    sessions,
                    selected_worktree_id,
                    selected_session_id,
                )
            } else {
                (Vec::new(), Vec::new(), None, None)
            };

        let mut other_sessions = Vec::new();
        for other in &workspaces {
            if Some(other.id) != selected_workspace_id {
                other_sessions.extend(self.store.list_workspace_sessions(other.id)?);
            }
        }

        Ok(WorkspaceSnapshot {
            repositories,
            workspaces,
            selected_workspace_id,
            selected_repository_id,
            worktrees,
            selected_worktree_id,
            sessions,
            selected_session_id,
            other_sessions,
        })
    }

    /// The workspace on screen: the one chosen last, else the one that holds the repository that
    /// was selected before workspaces existed, else the first.
    fn resolve_workspace<'w>(&self, workspaces: &'w [Workspace]) -> Result<Option<&'w Workspace>> {
        if let Some(id) = self.preference_id(PREF_SELECTED_WORKSPACE)? {
            if let Some(found) = workspaces.iter().find(|item| item.id.0.to_string() == id) {
                return Ok(Some(found));
            }
        }
        if let Some(id) = self.preference_id(PREF_SELECTED_REPO)? {
            let holding =
                |item: &&Workspace| item.repository_ids.iter().any(|r| r.0.to_string() == id);
            let alone = |item: &&Workspace| item.repository_ids.len() == 1;
            if let Some(found) = workspaces
                .iter()
                .find(|item| holding(item) && alone(item))
                .or_else(|| workspaces.iter().find(holding))
            {
                return Ok(Some(found));
            }
        }
        Ok(workspaces.first())
    }

    /// The member of `workspace` that is in focus: the one it looked at last, else the repository
    /// that was selected, else its first member.
    fn resolve_focus(
        &self,
        workspace: &Workspace,
        repositories: &[Repository],
    ) -> Result<Option<RepositoryId>> {
        let member = |id: &str| {
            workspace
                .repository_ids
                .iter()
                .copied()
                .find(|item| item.0.to_string() == id)
                .filter(|item| repositories.iter().any(|repo| repo.id == *item))
        };
        for key in [focus_key(workspace.id), PREF_SELECTED_REPO.to_string()] {
            if let Some(found) = self.preference_id(&key)?.and_then(|id| member(&id)) {
                return Ok(Some(found));
            }
        }
        Ok(workspace
            .repository_ids
            .iter()
            .copied()
            .find(|item| repositories.iter().any(|repo| repo.id == *item)))
    }

    /// Makes `workspace` the one on screen. Another workspace has other chats, so the chat that
    /// was open is left.
    fn show_workspace(&self, workspace_id: WorkspaceId) -> Result<()> {
        let current = self.preference_id(PREF_SELECTED_WORKSPACE)?;
        let changed = current.as_deref() != Some(workspace_id.0.to_string().as_str());
        if changed {
            if let Some(current) = current {
                self.set_pref(PREF_PREVIOUS_WORKSPACE, &current)?;
            }
            self.set_pref(PREF_SELECTED_SESSION, "")?;
        }
        self.set_pref(PREF_SELECTED_WORKSPACE, &workspace_id.0.to_string())?;
        Ok(())
    }

    /// Puts `repository_id` in focus inside `workspace_id`.
    fn focus(&self, workspace_id: WorkspaceId, repository_id: RepositoryId) -> Result<()> {
        let id = repository_id.0.to_string();
        self.set_pref(&focus_key(workspace_id), &id)?;
        self.set_pref(PREF_SELECTED_REPO, &id)
    }

    fn remember_worktree(&self, worktree: &Worktree) -> Result<()> {
        let id = worktree.id.0.to_string();
        self.set_pref(&worktree_key(worktree.repository_id), &id)?;
        self.set_pref(PREF_SELECTED_WORKTREE, &id)
    }

    /// The worktree of a repository the user last had selected there, else its main checkout.
    fn default_worktree(&self, repository: &Repository) -> Result<Option<Worktree>> {
        let worktrees = self.store.list_worktrees(repository.id)?;
        if let Some(id) = self.preference_id(&worktree_key(repository.id))? {
            if let Some(found) = worktrees.iter().find(|item| item.id.0.to_string() == id) {
                return Ok(Some(found.clone()));
            }
        }
        Ok(worktrees
            .iter()
            .find(|item| item.path == repository.root)
            .or_else(|| worktrees.first())
            .cloned())
    }

    /// A workspace to show a repository in: the selected one when it is a member, else a
    /// workspace of that repository alone, else any that holds it.
    fn workspace_for(&self, repository_id: RepositoryId) -> Result<Option<Workspace>> {
        let workspaces = self.store.list_workspaces()?;
        if let Some(selected) = self.resolve_workspace(&workspaces)? {
            if selected.repository_ids.contains(&repository_id) {
                return Ok(Some(selected.clone()));
            }
        }
        Ok(workspaces
            .iter()
            .find(|item| item.repository_ids == [repository_id])
            .or_else(|| {
                workspaces
                    .iter()
                    .find(|item| item.repository_ids.contains(&repository_id))
            })
            .cloned())
    }

    /// Finds or records the repository at `path` and reads its worktrees, selecting nothing.
    pub fn register_repository(&self, path: impl AsRef<Path>) -> Result<Repository> {
        let info = self.discover_or_make(path.as_ref())?;
        let now = now_rfc3339()?;
        let repository = match self.store.find_repository_by_root(&info.root)? {
            Some(mut existing) => {
                existing.name = info.name;
                existing.updated_at = now.clone();
                self.store.upsert_repository(&existing)?;
                existing
            }
            None => {
                let repository = Repository {
                    id: RepositoryId::new(),
                    root: info.root.clone(),
                    name: info.name,
                    created_at: now.clone(),
                    updated_at: now.clone(),
                };
                self.store.upsert_repository(&repository)?;
                repository
            }
        };
        self.sync_worktrees(repository.id, &repository.root, &now)?;
        Ok(repository)
    }

    /// The repository a folder belongs to. A folder with none gets one (`git init`); when git is
    /// not there or the folder cannot take it, the folder is used as it is, a project without
    /// version control.
    fn discover_or_make(&self, path: &Path) -> Result<RepoInfo> {
        let error = match self.git.discover(path) {
            Ok(info) => return Ok(info),
            Err(error) if error.code == ErrorCode::Io || error.code == ErrorCode::NotARepo => {
                Error::new(ErrorCode::NotARepo, error.message)
            }
            Err(error) => return Err(error),
        };
        if !path.is_dir() {
            return Err(error);
        }
        let root = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
        // Never a repository of a whole home folder or disk: every file in it would be untracked.
        if root.parent().is_none()
            || std::env::var_os("HOME").is_some_and(|home| root == Path::new(&home))
        {
            return Ok(plain_folder(root));
        }
        Ok(self.git.init(&root).unwrap_or_else(|_| plain_folder(root)))
    }

    /// Opens a folder: its repository becomes a workspace of one (or that workspace is shown
    /// again) with the repository in focus.
    pub fn open_repository(&self, path: impl AsRef<Path>) -> Result<WorkspaceSnapshot> {
        let repository = self.register_repository(path.as_ref())?;
        let alone = self
            .store
            .list_workspaces()?
            .into_iter()
            .find(|item| item.repository_ids == [repository.id]);
        let workspace = match alone {
            Some(found) => found,
            None => {
                let now = now_rfc3339()?;
                let workspace = Workspace {
                    id: WorkspaceId::new(),
                    name: self.free_workspace_name(&repository.name, None)?,
                    repository_ids: vec![repository.id],
                    created_at: now.clone(),
                    updated_at: now,
                };
                self.store.upsert_workspace(&workspace)?;
                workspace
            }
        };
        self.show_workspace(workspace.id)?;
        self.focus(workspace.id, repository.id)?;
        // The folder that was opened is the checkout to show, even when the repository has more.
        let worktrees = self.store.list_worktrees(repository.id)?;
        let opened = worktrees
            .iter()
            .find(|item| item.path == repository.root)
            .or_else(|| worktrees.first());
        if let Some(worktree) = opened {
            self.remember_worktree(worktree)?;
        }
        self.bootstrap()
    }

    /// Shows a workspace, with the repository it was looking at last in focus.
    pub fn select_workspace(&self, workspace_id: WorkspaceId) -> Result<WorkspaceSnapshot> {
        let workspace = self
            .store
            .get_workspace(workspace_id)?
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "workspace not found"))?;
        self.show_workspace(workspace.id)?;
        let repositories = self.store.list_repositories()?;
        if let Some(repository_id) = self.resolve_focus(&workspace, &repositories)? {
            self.focus(workspace.id, repository_id)?;
            if let Some(repository) = repositories.iter().find(|item| item.id == repository_id) {
                let _ = self.sync_worktrees(repository.id, &repository.root, &now_rfc3339()?);
                self.set_pref(PREF_SELECTED_WORKTREE, "")?;
            }
        }
        self.bootstrap()
    }

    /// Returns to the previously active workspace, if it still exists.
    pub fn previous_workspace(&self) -> Result<WorkspaceSnapshot> {
        let previous = self.preference_id(PREF_PREVIOUS_WORKSPACE)?;
        let workspaces = self.store.list_workspaces()?;
        let target = previous.and_then(|id| {
            workspaces
                .iter()
                .find(|workspace| workspace.id.0.to_string() == id)
        });
        match target {
            Some(workspace) => self.select_workspace(workspace.id),
            None => Err(Error::new(
                ErrorCode::NotFound,
                "No previous workspace is available",
            )),
        }
    }

    /// Puts a repository in focus. Inside the workspace on screen the chat stays open, because
    /// the chat belongs to the workspace and not to the repository being looked at.
    pub fn select_repository(&self, repository_id: RepositoryId) -> Result<WorkspaceSnapshot> {
        let repository = self
            .store
            .get_repository(repository_id)?
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "repository not found"))?;
        let workspace = self
            .workspace_for(repository.id)?
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "that repository is in no workspace"))?;
        self.show_workspace(workspace.id)?;
        self.focus(workspace.id, repository.id)?;
        let _ = self.sync_worktrees(repository.id, &repository.root, &now_rfc3339()?);
        if let Some(worktree) = self.default_worktree(&repository)? {
            self.remember_worktree(&worktree)?;
        }
        self.bootstrap()
    }

    pub fn select_worktree(&self, worktree_id: WorktreeId) -> Result<WorkspaceSnapshot> {
        let worktree = self
            .store
            .get_worktree(worktree_id)?
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "worktree not found"))?;
        let workspace = self
            .workspace_for(worktree.repository_id)?
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "that repository is in no workspace"))?;
        self.show_workspace(workspace.id)?;
        self.focus(workspace.id, worktree.repository_id)?;
        self.remember_worktree(&worktree)?;
        self.bootstrap()
    }

    fn clean_workspace_input(
        &self,
        id: Option<WorkspaceId>,
        name: &str,
        repository_ids: &[RepositoryId],
    ) -> Result<(String, Vec<RepositoryId>)> {
        let name = name.trim();
        if name.is_empty() {
            return Err(Error::new(ErrorCode::Invalid, "a workspace needs a name"));
        }
        if name.chars().count() > MAX_WORKSPACE_NAME {
            return Err(Error::new(
                ErrorCode::Invalid,
                format!("a workspace name has at most {MAX_WORKSPACE_NAME} characters"),
            ));
        }
        let taken =
            self.store.list_workspaces()?.into_iter().any(|other| {
                Some(other.id) != id && other.name.to_lowercase() == name.to_lowercase()
            });
        if taken {
            return Err(Error::new(
                ErrorCode::Invalid,
                format!("a workspace named `{name}` already exists"),
            ));
        }
        let mut members: Vec<RepositoryId> = Vec::new();
        for repository_id in repository_ids {
            if members.contains(repository_id) {
                continue;
            }
            if self.store.get_repository(*repository_id)?.is_none() {
                return Err(Error::new(ErrorCode::NotFound, "repository not found"));
            }
            members.push(*repository_id);
        }
        if members.is_empty() {
            return Err(Error::new(
                ErrorCode::Invalid,
                "a workspace needs at least one repository",
            ));
        }
        Ok((name.to_string(), members))
    }

    /// A name no other workspace has, for the one made when a folder is opened.
    fn free_workspace_name(&self, wanted: &str, id: Option<WorkspaceId>) -> Result<String> {
        let names: Vec<String> = self
            .store
            .list_workspaces()?
            .into_iter()
            .filter(|item| Some(item.id) != id)
            .map(|item| item.name.to_lowercase())
            .collect();
        let mut name = wanted.to_string();
        let mut n = 2;
        while names.contains(&name.to_lowercase()) {
            name = format!("{wanted} {n}");
            n += 1;
        }
        Ok(name)
    }

    pub fn create_workspace(
        &self,
        name: &str,
        repository_ids: &[RepositoryId],
    ) -> Result<WorkspaceSnapshot> {
        let (name, members) = self.clean_workspace_input(None, name, repository_ids)?;
        let now = now_rfc3339()?;
        let workspace = Workspace {
            id: WorkspaceId::new(),
            name,
            repository_ids: members,
            created_at: now.clone(),
            updated_at: now,
        };
        self.store.upsert_workspace(&workspace)?;
        // A new workspace starts on its first member.
        self.set_pref(
            &focus_key(workspace.id),
            &workspace.repository_ids[0].0.to_string(),
        )?;
        self.select_workspace(workspace.id)
    }

    pub fn update_workspace(
        &self,
        workspace_id: WorkspaceId,
        name: &str,
        repository_ids: &[RepositoryId],
    ) -> Result<WorkspaceSnapshot> {
        let existing = self
            .store
            .get_workspace(workspace_id)?
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "workspace not found"))?;
        let (name, members) =
            self.clean_workspace_input(Some(workspace_id), name, repository_ids)?;
        self.store.upsert_workspace(&Workspace {
            name,
            repository_ids: members,
            updated_at: now_rfc3339()?,
            ..existing
        })?;
        self.bootstrap()
    }

    /// Removes a workspace that has no chats. Its repositories stay known.
    pub fn delete_workspace(&self, workspace_id: WorkspaceId) -> Result<WorkspaceSnapshot> {
        let chats = self.store.list_workspace_sessions(workspace_id)?.len();
        if chats > 0 {
            return Err(Error::new(
                ErrorCode::Invalid,
                format!(
                    "this workspace still has {chats} chat{}: delete them first",
                    if chats == 1 { "" } else { "s" }
                ),
            ));
        }
        self.store.delete_workspace(workspace_id)?;
        if self.preference_id(PREF_SELECTED_WORKSPACE)?.as_deref()
            == Some(workspace_id.0.to_string().as_str())
        {
            self.set_pref(PREF_SELECTED_WORKSPACE, "")?;
            self.set_pref(PREF_SELECTED_SESSION, "")?;
        }
        self.bootstrap()
    }

    /// Deletes a chat. The agent process of the chat is the caller's to stop first.
    pub fn delete_session(&self, session_id: SessionId) -> Result<WorkspaceSnapshot> {
        let session = self
            .store
            .get_session(session_id)?
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "session not found"))?;
        if session.kind != SessionKind::Chat {
            return Err(Error::new(ErrorCode::Invalid, "only chats can be deleted"));
        }
        self.store.delete_session(session_id)?;
        // A selection that points at a chat that is gone reads as no selection.
        self.bootstrap()
    }

    fn worktree_of(&self, worktree_id: WorktreeId) -> Result<(Repository, Worktree)> {
        let worktree = self
            .store
            .get_worktree(worktree_id)?
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "worktree not found"))?;
        let repository = self
            .store
            .get_repository(worktree.repository_id)?
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "repository not found"))?;
        Ok((repository, worktree))
    }

    /// All local branches of the repository `worktree_id` belongs to. The worktrees are read
    /// again from git first, so a branch checked out or created outside the app shows up.
    pub fn list_branches(&self, worktree_id: WorktreeId) -> Result<BranchList> {
        let (repository, worktree) = self.worktree_of(worktree_id)?;
        let now = now_rfc3339()?;
        let worktrees = self.sync_worktrees(repository.id, &repository.root, &now)?;
        let branches: Vec<BranchView> = self
            .git
            .list_branches(&worktree.path)?
            .into_iter()
            .map(|branch| BranchView {
                worktree_id: branch.worktree_path.as_ref().and_then(|path| {
                    worktrees
                        .iter()
                        .find(|item| &item.path == path)
                        .map(|item| item.id)
                }),
                name: branch.name,
                current: branch.current,
            })
            .collect();
        let remotes = self
            .git
            .list_remote_branches(&worktree.path)
            .unwrap_or_default()
            .into_iter()
            .filter(|remote| {
                let local = remote
                    .split_once('/')
                    .map_or(remote.as_str(), |(_, name)| name);
                !branches
                    .iter()
                    .any(|branch: &BranchView| branch.name == local)
            })
            .collect();
        Ok(BranchList {
            branches,
            remotes,
            workspace: self.bootstrap()?,
        })
    }

    /// Brings the remotes up to date and lists the branches again.
    pub fn fetch_branches(&self, worktree_id: WorktreeId) -> Result<BranchList> {
        let (_, worktree) = self.worktree_of(worktree_id)?;
        self.git.fetch(&worktree.path)?;
        self.list_branches(worktree_id)
    }

    /// Checks out a branch of a remote: the local branch of the same name when there is one,
    /// otherwise a new one that tracks it.
    pub fn checkout_remote_branch(
        &self,
        worktree_id: WorktreeId,
        remote: &str,
    ) -> Result<WorkspaceSnapshot> {
        let local = remote
            .split_once('/')
            .map(|(_, name)| name)
            .filter(|name| !name.is_empty())
            .ok_or_else(|| {
                Error::new(
                    ErrorCode::Invalid,
                    format!("`{remote}` is not a remote branch"),
                )
            })?;
        let (_, worktree) = self.worktree_of(worktree_id)?;
        let exists = self
            .git
            .list_branches(&worktree.path)?
            .iter()
            .any(|branch| branch.name == local);
        if exists {
            return self.select_branch(worktree_id, local);
        }
        self.create_branch(worktree_id, local, remote)
    }

    /// Goes to a branch by its name, whichever way it is found: a local branch is switched to, a
    /// branch only the remote has is checked out as a local one that tracks it, and one the remote
    /// has not told us about yet is fetched for first. `repository` is the name of the repository
    /// the branch is in when it is known (an Azure DevOps link names it): in a workspace of several,
    /// that member is switched, not the one in focus.
    pub fn go_to_branch(
        &self,
        worktree_id: WorktreeId,
        name: &str,
        repository: Option<&str>,
    ) -> Result<WorkspaceSnapshot> {
        let wanted = clean_branch_name(name)?;
        let worktree_id = self.worktree_for_repository_named(worktree_id, repository)?;
        let (_, worktree) = self.worktree_of(worktree_id)?;
        let local_exists = |this: &Self| -> Result<bool> {
            Ok(this
                .git
                .list_branches(&worktree.path)?
                .iter()
                .any(|branch| branch.name == wanted))
        };
        if local_exists(self)? {
            return self.select_branch(worktree_id, &wanted);
        }
        let remote_of = |this: &Self| -> Option<String> {
            let remotes = this.git.list_remote_branches(&worktree.path).ok()?;
            remotes
                .iter()
                .find(|remote| **remote == wanted)
                .or_else(|| {
                    remotes.iter().find(|remote| {
                        remote
                            .split_once('/')
                            .is_some_and(|(_, local)| local == wanted)
                    })
                })
                .cloned()
        };
        if let Some(remote) = remote_of(self) {
            return self.checkout_remote_branch(worktree_id, &remote);
        }
        // Not known yet: it may be new on the remote.
        let fetched = self.git.fetch(&worktree.path);
        if local_exists(self)? {
            return self.select_branch(worktree_id, &wanted);
        }
        if let Some(remote) = remote_of(self) {
            return self.checkout_remote_branch(worktree_id, &remote);
        }
        Err(Error::new(
            ErrorCode::NotFound,
            match fetched {
                Ok(()) => format!("there is no branch `{wanted}`, here or on the remote"),
                Err(error) => format!(
                    "there is no branch `{wanted}` here, and the remote could not be fetched: {}",
                    error.message
                ),
            },
        ))
    }

    /// The worktree to switch: the one given, or, when `repository` names another member of its
    /// workspace, the checkout of that member the app would show.
    fn worktree_for_repository_named(
        &self,
        worktree_id: WorktreeId,
        repository: Option<&str>,
    ) -> Result<WorktreeId> {
        let Some(wanted) = repository.map(str::trim).filter(|name| !name.is_empty()) else {
            return Ok(worktree_id);
        };
        let (current, _) = self.worktree_of(worktree_id)?;
        if current.name.eq_ignore_ascii_case(wanted) {
            return Ok(worktree_id);
        }
        let Some(workspace) = self.workspace_for(current.id)? else {
            return Ok(worktree_id);
        };
        for member in &workspace.repository_ids {
            let Some(member) = self.store.get_repository(*member)? else {
                continue;
            };
            if member.name.eq_ignore_ascii_case(wanted) {
                let _ = self.sync_worktrees(member.id, &member.root, &now_rfc3339()?);
                if let Some(found) = self.default_worktree(&member)? {
                    return Ok(found.id);
                }
            }
        }
        Ok(worktree_id)
    }

    /// Switches the active worktree of `session_id` to `worktree_id` (and selects it in the
    /// window). Enforces per-chat isolation: a linked worktree already bound to another chat is
    /// refused, and when `allow_main` is false (agent MCP calls) the main worktree is refused too.
    pub fn switch_session_worktree(
        &self,
        session_id: SessionId,
        worktree_id: WorktreeId,
        allow_main: bool,
    ) -> Result<WorkspaceSnapshot> {
        let session = self
            .store
            .get_session(session_id)?
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "session not found"))?;
        let (repository, worktree) = self.worktree_of(worktree_id)?;
        let is_git = repository.root.join(".git").exists();
        let is_main =
            is_git && crate::app::worktrees::is_main_worktree(&repository.root, &worktree.path);
        if is_main && !allow_main {
            return Err(Error::new(
                ErrorCode::Invalid,
                "agents never work in the main worktree; create or switch to a parhel worktree instead",
            ));
        }
        if !is_main
            && let Some(other) =
                self.other_chat_using_worktree(&repository, worktree.id, Some(session_id))?
        {
            return Err(Error::new(
                ErrorCode::Conflict,
                format!("that worktree is already used by chat \"{}\"", other.title),
            ));
        }
        let now = now_rfc3339()?;
        if session.repository_id == repository.id {
            self.store
                .update_session_worktree(session.id, repository.id, worktree.id, &now)?;
        } else {
            // Secondary repository of a multi-repo workspace: update its slot in `session_worktrees`.
            let mut others = self.store.session_worktrees(session.id)?;
            others.retain(|id| {
                self.store
                    .get_worktree(*id)
                    .ok()
                    .flatten()
                    .is_none_or(|wt| wt.repository_id != repository.id)
            });
            others.push(worktree.id);
            self.store.set_session_worktrees(session.id, &others)?;
        }
        self.select_worktree(worktree.id)
    }

    /// Ensures a writable chat runs in an isolated linked worktree created with `git parhel`,
    /// never in the main worktree and never colliding with another chat. Returns `(session,
    /// worktree, changed)`.
    pub fn ensure_isolated_worktree(
        &self,
        session_id: SessionId,
    ) -> Result<(ChatSession, Worktree, bool)> {
        let session = self
            .store
            .get_session(session_id)?
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "session not found"))?;
        if session.kind.read_only() {
            let (_, wt) = self.worktree_of(session.worktree_id)?;
            return Ok((session, wt, false));
        }
        let (repository, current) = self.worktree_of(session.worktree_id)?;
        if !repository.root.join(".git").exists() {
            return Ok((session, current, false));
        }
        let is_main = crate::app::worktrees::is_main_worktree(&repository.root, &current.path);
        let missing = !current.path.is_dir();
        let conflict = !is_main
            && self
                .other_chat_using_worktree(&repository, current.id, Some(session.id))?
                .is_some();
        if !is_main && !missing && !conflict {
            return Ok((session, current, false));
        }
        let source_path = if missing {
            repository.root.clone()
        } else {
            current.path.clone()
        };
        let base = if missing {
            self.git
                .default_branch(&repository.root)
                .unwrap_or_else(|| "HEAD".to_string())
        } else {
            current
                .branch
                .clone()
                .or_else(|| self.git.default_branch(&source_path))
                .unwrap_or_else(|| "HEAD".to_string())
        };
        let short = &session.id.0.simple().to_string()[..8];
        let mut branch = format!("chat/{short}");
        let existing_branches = self.git.list_branches(&source_path).unwrap_or_default();
        if existing_branches.iter().any(|b| b.name == branch) {
            let suffix = &uuid::Uuid::new_v4().simple().to_string()[..6];
            branch = format!("chat/{short}-{suffix}");
        }
        let path = self
            .git
            .branch_worktree(&source_path, &branch, Some(&base))?;
        let now = now_rfc3339()?;
        self.sync_worktrees(repository.id, &repository.root, &now)?;
        let created = self
            .store
            .find_worktree_by_path(repository.id, &path)?
            .ok_or_else(|| {
                Error::new(
                    ErrorCode::NotFound,
                    format!("worktree not found at {}", path.display()),
                )
            })?;
        self.store
            .update_session_worktree(session.id, repository.id, created.id, &now)?;
        self.remember_worktree(&created)?;
        let updated = self
            .store
            .get_session(session.id)?
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "session not found"))?;
        Ok((updated, created, true))
    }

    pub fn open_branch_worktree(
        &self,
        id: WorktreeId,
        name: &str,
        start: Option<&str>,
    ) -> Result<WorkspaceSnapshot> {
        self.open_branch_worktree_for(id, name, start, None)
    }

    pub fn open_branch_worktree_for(
        &self,
        id: WorktreeId,
        name: &str,
        start: Option<&str>,
        session_id: Option<SessionId>,
    ) -> Result<WorkspaceSnapshot> {
        let (repository, source) = self.worktree_of(id)?;
        let path = self
            .git
            .branch_worktree(&source.path, name.trim(), start.map(str::trim))?;
        self.sync_worktrees(repository.id, &repository.root, &now_rfc3339()?)?;
        let opened = self
            .store
            .find_worktree_by_path(repository.id, &path)?
            .ok_or_else(|| {
                Error::new(
                    ErrorCode::NotFound,
                    format!("worktree not found at {}", path.display()),
                )
            })?;
        if let Some(sid) = session_id {
            self.switch_session_worktree(sid, opened.id, false)
        } else {
            self.select_worktree(opened.id)
        }
    }

    /// Checks out a branch of a remote for a specific chat (always creating a parhel worktree).
    pub fn checkout_remote_branch_for(
        &self,
        worktree_id: WorktreeId,
        remote: &str,
        session_id: Option<SessionId>,
    ) -> Result<WorkspaceSnapshot> {
        let local = remote
            .split_once('/')
            .map(|(_, name)| name)
            .filter(|name| !name.is_empty())
            .ok_or_else(|| {
                Error::new(
                    ErrorCode::Invalid,
                    format!("`{remote}` is not a remote branch"),
                )
            })?;
        let (_, worktree) = self.worktree_of(worktree_id)?;
        let exists = self
            .git
            .list_branches(&worktree.path)?
            .iter()
            .any(|branch| branch.name == local);
        if exists {
            return self.select_branch_for(worktree_id, local, session_id, true);
        }
        self.create_branch_for(worktree_id, local, remote, session_id)
    }

    /// Goes to a branch by name, binding it to `session_id` when given.
    pub fn go_to_branch_for(
        &self,
        worktree_id: WorktreeId,
        name: &str,
        repository: Option<&str>,
        session_id: Option<SessionId>,
    ) -> Result<WorkspaceSnapshot> {
        let wanted = clean_branch_name(name)?;
        let worktree_id = self.worktree_for_repository_named(worktree_id, repository)?;
        let (_, worktree) = self.worktree_of(worktree_id)?;
        let local_exists = |this: &Self| -> Result<bool> {
            Ok(this
                .git
                .list_branches(&worktree.path)?
                .iter()
                .any(|branch| branch.name == wanted))
        };
        if local_exists(self)? {
            return self.select_branch_for(worktree_id, &wanted, session_id, true);
        }
        let remote_of = |this: &Self| -> Option<String> {
            let remotes = this.git.list_remote_branches(&worktree.path).ok()?;
            remotes
                .iter()
                .find(|remote| **remote == wanted)
                .or_else(|| {
                    remotes.iter().find(|remote| {
                        remote
                            .split_once('/')
                            .is_some_and(|(_, local)| local == wanted)
                    })
                })
                .cloned()
        };
        if let Some(remote) = remote_of(self) {
            return self.checkout_remote_branch_for(worktree_id, &remote, session_id);
        }
        let fetched = self.git.fetch(&worktree.path);
        if local_exists(self)? {
            return self.select_branch_for(worktree_id, &wanted, session_id, true);
        }
        if let Some(remote) = remote_of(self) {
            return self.checkout_remote_branch_for(worktree_id, &remote, session_id);
        }
        Err(Error::new(
            ErrorCode::NotFound,
            match fetched {
                Ok(()) => format!("there is no branch `{wanted}`, here or on the remote"),
                Err(error) => format!(
                    "there is no branch `{wanted}` here, and the remote could not be fetched: {}",
                    error.message
                ),
            },
        ))
    }

    /// Makes a branch that starts at `base` in a new parhel worktree and binds it to `session_id`.
    pub fn create_branch_for(
        &self,
        worktree_id: WorktreeId,
        name: &str,
        base: &str,
        session_id: Option<SessionId>,
    ) -> Result<WorkspaceSnapshot> {
        let (repository, worktree) = self.worktree_of(worktree_id)?;
        let name = name.trim();
        if name.is_empty() {
            return Err(Error::new(ErrorCode::Invalid, "give the new branch a name"));
        }
        let base = base.trim();
        if base.is_empty() {
            return Err(Error::new(
                ErrorCode::Invalid,
                "choose what the new branch starts from",
            ));
        }
        if self
            .git
            .list_branches(&worktree.path)?
            .iter()
            .any(|branch| branch.name == name)
        {
            return Err(Error::new(
                ErrorCode::Invalid,
                format!("there is already a branch `{name}`"),
            ));
        }
        self.git.resolve_rev(&worktree.path, base)?;
        if session_id.is_some() || self.chat_uses_worktree(&repository, worktree_id)? {
            return self.open_branch_worktree_for(worktree_id, name, Some(base), session_id);
        }
        self.git
            .create_branch(&worktree.path, name, base)
            .map_err(|error| {
                Error::new(
                    ErrorCode::Invalid,
                    format!("could not create `{name}`: {}", error.message),
                )
            })?;
        self.sync_worktrees(repository.id, &repository.root, &now_rfc3339()?)?;
        self.select_worktree(worktree_id)
    }

    /// Selects branch `name` for `session_id` (when given) without disturbing other chats or
    /// mutating the main worktree.
    pub fn select_branch_for(
        &self,
        worktree_id: WorktreeId,
        name: &str,
        session_id: Option<SessionId>,
        allow_main: bool,
    ) -> Result<WorkspaceSnapshot> {
        let (repository, worktree) = self.worktree_of(worktree_id)?;
        let now = now_rfc3339()?;
        self.sync_worktrees(repository.id, &repository.root, &now)?;
        let branch = self
            .git
            .list_branches(&worktree.path)?
            .into_iter()
            .find(|branch| branch.name == name)
            .ok_or_else(|| {
                Error::new(ErrorCode::NotFound, format!("there is no branch `{name}`"))
            })?;
        if branch.current {
            return if let Some(sid) = session_id {
                self.switch_session_worktree(sid, worktree_id, allow_main)
            } else {
                self.select_worktree(worktree_id)
            };
        }
        if let Some(path) = &branch.worktree_path {
            if let Some(open) = self.store.find_worktree_by_path(repository.id, path)? {
                return if let Some(sid) = session_id {
                    self.switch_session_worktree(sid, open.id, allow_main)
                } else {
                    self.select_worktree(open.id)
                };
            }
        }
        if session_id.is_some()
            || self.chat_uses_worktree(&repository, worktree_id)?
            || crate::app::worktrees::is_main_worktree(&repository.root, &worktree.path)
        {
            return self.open_branch_worktree_for(worktree_id, name, None, session_id);
        }
        self.git
            .switch_branch(&worktree.path, name)
            .map_err(|error| {
                Error::new(
                    ErrorCode::Invalid,
                    format!("could not switch to `{name}`: {}", error.message),
                )
            })?;
        self.sync_worktrees(repository.id, &repository.root, &now_rfc3339()?)?;
        self.select_worktree(worktree_id)
    }

    /// Makes a branch that starts at `base` (a branch, remote branch, tag or commit) and moves
    /// to it. Chats keep their original checkout, even while idle.
    pub fn create_branch(
        &self,
        worktree_id: WorktreeId,
        name: &str,
        base: &str,
    ) -> Result<WorkspaceSnapshot> {
        let (repository, worktree) = self.worktree_of(worktree_id)?;
        let name = name.trim();
        if name.is_empty() {
            return Err(Error::new(ErrorCode::Invalid, "give the new branch a name"));
        }
        let base = base.trim();
        if base.is_empty() {
            return Err(Error::new(
                ErrorCode::Invalid,
                "choose what the new branch starts from",
            ));
        }
        if self
            .git
            .list_branches(&worktree.path)?
            .iter()
            .any(|branch| branch.name == name)
        {
            return Err(Error::new(
                ErrorCode::Invalid,
                format!("there is already a branch `{name}`"),
            ));
        }
        self.git.resolve_rev(&worktree.path, base)?;
        if self.chat_uses_worktree(&repository, worktree_id)? {
            return self.open_branch_worktree(worktree_id, name, Some(base));
        }
        self.git
            .create_branch(&worktree.path, name, base)
            .map_err(|error| {
                Error::new(
                    ErrorCode::Invalid,
                    format!("could not create `{name}`: {}", error.message),
                )
            })?;
        self.sync_worktrees(repository.id, &repository.root, &now_rfc3339()?)?;
        self.select_worktree(worktree_id)
    }

    /// Reuse a checkout of the branch. A checkout pinned by any chat keeps its HEAD.
    pub fn select_branch(&self, worktree_id: WorktreeId, name: &str) -> Result<WorkspaceSnapshot> {
        let (repository, worktree) = self.worktree_of(worktree_id)?;
        let now = now_rfc3339()?;
        self.sync_worktrees(repository.id, &repository.root, &now)?;
        let branch = self
            .git
            .list_branches(&worktree.path)?
            .into_iter()
            .find(|branch| branch.name == name)
            .ok_or_else(|| {
                Error::new(ErrorCode::NotFound, format!("there is no branch `{name}`"))
            })?;
        if branch.current {
            return self.select_worktree(worktree_id);
        }
        if let Some(path) = &branch.worktree_path {
            if let Some(open) = self.store.find_worktree_by_path(repository.id, path)? {
                return self.select_worktree(open.id);
            }
        }
        if self.chat_uses_worktree(&repository, worktree_id)? {
            return self.open_branch_worktree(worktree_id, name, None);
        }
        self.git
            .switch_branch(&worktree.path, name)
            .map_err(|error| {
                Error::new(
                    ErrorCode::Invalid,
                    format!("could not switch to `{name}`: {}", error.message),
                )
            })?;
        self.sync_worktrees(repository.id, &repository.root, &now_rfc3339()?)?;
        self.select_worktree(worktree_id)
    }

    /// Follows git: notices when a worktree's `HEAD` moved (a checkout in a terminal, a branch
    /// switch by another tool) and, now and then, when worktrees were added or removed. `seen`
    /// holds what each worktree's `HEAD` said last time; the first call only fills it. Returns
    /// whether what the app shows (worktrees and their branches) changed and was updated.
    pub fn follow_git(
        &self,
        seen: &mut std::collections::HashMap<WorktreeId, String>,
        rediscover: bool,
    ) -> Result<bool> {
        let first = seen.is_empty();
        let mut moved = false;
        let mut repositories = Vec::new();
        for repository in self.store.list_repositories()? {
            let worktrees = self.store.list_worktrees(repository.id)?;
            for worktree in &worktrees {
                if !worktree.path.exists()
                    && !crate::app::worktrees::is_main_worktree(&repository.root, &worktree.path)
                {
                    moved = true;
                    continue;
                }
                if let Ok(marker) = self.git.head_marker(&worktree.path) {
                    if seen.insert(worktree.id, marker.clone()) != Some(marker) {
                        moved = true;
                    }
                }
            }
            repositories.push((repository, worktrees));
        }
        if first || !(moved || rediscover) {
            return Ok(false);
        }
        let shape = |worktrees: &[Worktree]| -> Vec<(WorktreeId, Option<String>, Option<String>)> {
            worktrees
                .iter()
                .map(|item| (item.id, item.branch.clone(), item.head.clone()))
                .collect()
        };
        let now = now_rfc3339()?;
        let mut changed = false;
        for (repository, before) in repositories {
            let Ok(after) = self.sync_worktrees(repository.id, &repository.root, &now) else {
                continue;
            };
            changed |= shape(&before) != shape(&after);
        }
        Ok(changed)
    }

    /// Follows the files of the selected worktree: notices when they changed under the app (a
    /// `git rm`, `checkout`, `stash` or `pull` in a terminal, or a file made or deleted by
    /// another program) and returns that worktree.
    ///
    /// Each call reads the probe (file reads only). The status, which costs a git process, is
    /// read when the probe moved, when `check_status` says it is time, and the first time a
    /// worktree is seen, which only fills `seen`. The index moving on its own (another tool
    /// refreshing it) is not news: what counts is `HEAD`, or the status, differing from last time.
    pub fn follow_files(
        &self,
        seen: &mut HashMap<WorktreeId, FilesSeen>,
        check_status: bool,
    ) -> Result<Option<WorktreeId>> {
        let selected = self
            .preference_id(PREF_SELECTED_WORKTREE)?
            .and_then(|id| uuid::Uuid::parse_str(&id).ok())
            .map(WorktreeId);
        let worktree = match selected {
            Some(id) => self.store.get_worktree(id)?,
            None => None,
        };
        let Some(worktree) = worktree else {
            seen.clear();
            return Ok(None);
        };
        // Only the worktree on screen is watched; coming back to another one reads it fresh.
        seen.retain(|id, _| *id == worktree.id);
        // A worktree whose folder is gone or unreadable is left as it is.
        let Ok(probe) = self.git.files_probe(&worktree.path) else {
            return Ok(None);
        };
        let Some(before) = seen.get_mut(&worktree.id) else {
            let status = self.git.status_stamp(&worktree.path).unwrap_or_default();
            seen.insert(worktree.id, FilesSeen { probe, status });
            return Ok(None);
        };
        let moved = before.probe != probe;
        let head_moved = before.probe.head != probe.head;
        before.probe = probe;
        let mut changed = head_moved;
        if moved || check_status {
            if let Ok(status) = self.git.status_stamp(&worktree.path) {
                changed |= before.status != status;
                before.status = status;
            }
        }
        Ok(changed.then_some(worktree.id))
    }

    fn other_chat_using_worktree(
        &self,
        repository: &Repository,
        id: WorktreeId,
        exclude: Option<SessionId>,
    ) -> Result<Option<ChatSession>> {
        for workspace in self.store.list_workspaces()? {
            if workspace.repository_ids.contains(&repository.id) {
                for chat in self.store.list_workspace_sessions(workspace.id)? {
                    if Some(chat.id) == exclude {
                        continue;
                    }
                    if chat.worktree_id == id
                        || self.store.session_worktrees(chat.id)?.contains(&id)
                    {
                        return Ok(Some(chat));
                    }
                }
            }
        }
        Ok(None)
    }

    fn chat_uses_worktree(&self, repository: &Repository, id: WorktreeId) -> Result<bool> {
        Ok(self
            .other_chat_using_worktree(repository, id, None)?
            .is_some())
    }

    /// A saved model or effort; empty or unreadable means none.
    fn remembered_setting(&self, key: &str) -> Option<String> {
        self.store
            .get_preference(key)
            .ok()
            .flatten()
            .filter(|value| !value.trim().is_empty())
    }

    pub fn create_session(
        &self,
        repository_id: RepositoryId,
        worktree_id: WorktreeId,
        title: Option<String>,
        provider: ProviderKind,
    ) -> Result<WorkspaceSnapshot> {
        self.create_session_with(repository_id, worktree_id, title, provider, None)
    }

    /// Like [`Self::create_session`], starting on the `(model, effort)` of the chat the developer
    /// was in, so a new chat keeps what is on screen. `None` starts on what was last chosen for the
    /// harness.
    pub fn create_session_with(
        &self,
        repository_id: RepositoryId,
        worktree_id: WorktreeId,
        title: Option<String>,
        provider: ProviderKind,
        settings: Option<(Option<String>, Option<String>)>,
    ) -> Result<WorkspaceSnapshot> {
        self.create_session_in_workspace(
            repository_id,
            worktree_id,
            title,
            provider,
            settings,
            None,
        )
    }

    pub fn create_session_in_workspace(
        &self,
        repository_id: RepositoryId,
        worktree_id: WorktreeId,
        title: Option<String>,
        provider: ProviderKind,
        settings: Option<(Option<String>, Option<String>)>,
        workspace_id: Option<WorkspaceId>,
    ) -> Result<WorkspaceSnapshot> {
        let repository = self
            .store
            .get_repository(repository_id)?
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "repository not found"))?;
        let worktree = self
            .store
            .get_worktree(worktree_id)?
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "worktree not found"))?;
        if worktree.repository_id != repository.id {
            return Err(Error::new(
                ErrorCode::Invalid,
                "worktree does not belong to repository",
            ));
        }
        let workspace = match workspace_id {
            Some(id) => {
                let workspace = self
                    .store
                    .get_workspace(id)?
                    .ok_or_else(|| Error::new(ErrorCode::NotFound, "workspace not found"))?;
                if !workspace.repository_ids.contains(&repository.id) {
                    return Err(Error::new(
                        ErrorCode::Invalid,
                        "repository does not belong to workspace",
                    ));
                }
                workspace
            }
            None => self.workspace_for(repository.id)?.ok_or_else(|| {
                Error::new(ErrorCode::NotFound, "that repository is in no workspace")
            })?,
        };

        // The chat sees one worktree of every other member, fixed now: the one selected there,
        // else its main checkout.
        let mut others = Vec::new();
        for member in &workspace.repository_ids {
            if *member == repository.id {
                continue;
            }
            let Some(member) = self.store.get_repository(*member)? else {
                continue;
            };
            let _ = self.sync_worktrees(member.id, &member.root, &now_rfc3339()?);
            if let Some(found) = self.default_worktree(&member)? {
                others.push(found.id);
            }
        }

        let now = now_rfc3339()?;
        let count = self.store.list_workspace_sessions(workspace.id)?.len() + 1;
        // A new chat starts with the model and effort of the chat it was made from, else with
        // the ones last chosen for its harness.
        let clean = |value: Option<String>| {
            value
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
        };
        let (model, effort) = match settings {
            Some((model, effort)) => (clean(model), clean(effort)),
            None => (
                self.remembered_setting(&provider.model_preference_key()),
                self.remembered_setting(&provider.effort_preference_key()),
            ),
        };
        // And the account last chosen for its harness, if that profile still exists.
        let profile = crate::domain::Profiles::parse(
            self.store
                .get_preference(crate::domain::PROFILES_KEY)
                .ok()
                .flatten()
                .as_deref(),
        )
        .active_for(provider)
        .map(|found| found.id.clone());
        // A chat that was given a title keeps it; the others are named once they have begun.
        let named = title
            .as_deref()
            .is_some_and(|value| !value.trim().is_empty());
        let session = ChatSession {
            id: SessionId::new(),
            workspace_id: Some(workspace.id),
            repository_id: repository.id,
            worktree_id: worktree.id,
            provider,
            title: title
                .filter(|value| !value.trim().is_empty())
                .unwrap_or_else(|| format!("Chat {count}")),
            status: SessionStatus::Idle,
            model,
            effort,
            agent: None,
            profile,
            kind: SessionKind::Chat,
            parent_session_id: None,
            created_at: now.clone(),
            updated_at: now.clone(),
            last_opened_at: Some(now.clone()),
        };
        self.store.create_session(&session)?;
        if !named {
            super::titles::mark_for_title(self.store, session.id)?;
        }
        self.store.set_session_worktrees(session.id, &others)?;
        self.show_workspace(workspace.id)?;
        self.focus(workspace.id, repository.id)?;
        self.remember_worktree(&worktree)?;
        self.set_pref(PREF_SELECTED_SESSION, &session.id.0.to_string())?;
        self.set_pref(&session_key(workspace.id), &session.id.0.to_string())?;
        self.bootstrap()
    }

    /// A new chat that goes on from one reply of `session_id`: the same repository, worktrees,
    /// harness, model, effort and account, and the conversation as it stood at that reply. The
    /// agent of the new chat starts without a memory of it, so its first message points it at a
    /// record of what was said, which is how any harness takes a conversation over.
    ///
    /// `items` is the conversation as the chat has it now (the live one, which the store may not
    /// have yet); the fork keeps everything up to and including the reply `message_id`.
    pub fn fork_session(
        &self,
        session_id: SessionId,
        message_id: &str,
        items: &[ChatItem],
    ) -> Result<WorkspaceSnapshot> {
        let parent = self
            .store
            .get_session(session_id)?
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "session not found"))?;
        if parent.kind != SessionKind::Chat {
            return Err(Error::new(ErrorCode::Invalid, "only chats can be forked"));
        }
        let end = items
            .iter()
            .position(|item| {
                matches!(item, ChatItem::Message(message)
                    if message.id == message_id && message.role == ChatRole::Assistant)
            })
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "that reply is not in the chat"))?;
        let mut kept = items[..=end].to_vec();
        // Attachments are kept per chat: the fork cannot show or read the ones of the original.
        for item in &mut kept {
            if let ChatItem::Message(message) = item
                && !message.images.is_empty()
            {
                let count = message.images.len();
                message.images.clear();
                message.text.push_str(&format!(
                    "\n\n[{count} attachment{} left out of the fork]",
                    if count == 1 { "" } else { "s" }
                ));
            }
        }
        let title: String = format!("Fork of {}", parent.title)
            .chars()
            .take(MAX_FORK_TITLE)
            .collect();
        let snapshot = self.create_session_with(
            parent.repository_id,
            parent.worktree_id,
            Some(title),
            parent.provider,
            Some((parent.model.clone(), parent.effort.clone())),
        )?;
        let fork = snapshot
            .selected_session_id
            .ok_or_else(|| Error::new(ErrorCode::Invalid, "the fork was not made"))?;
        let now = now_rfc3339()?;
        self.store.update_session_settings(
            fork,
            parent.model.as_deref(),
            parent.effort.as_deref(),
            parent.agent.as_deref(),
            &now,
        )?;
        self.store
            .set_session_profile(fork, parent.profile.as_deref(), &now)?;
        self.store
            .set_session_worktrees(fork, &self.store.session_worktrees(session_id)?)?;
        self.store.replace_chat_items(fork, &kept)?;
        self.bootstrap()
    }

    pub fn open_session(&self, session_id: SessionId) -> Result<WorkspaceSnapshot> {
        let session = self
            .store
            .get_session(session_id)?
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "session not found"))?;
        let worktree = self
            .store
            .get_worktree(session.worktree_id)?
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "worktree not found"))?;
        let now = now_rfc3339()?;
        self.store.touch_session(session.id, &now)?;
        let workspace = match session.workspace_id {
            Some(id) => self.store.get_workspace(id)?,
            None => None,
        };
        let workspace = match workspace {
            Some(found) => found,
            None => self
                .workspace_for(session.repository_id)?
                .ok_or_else(|| Error::new(ErrorCode::NotFound, "that chat's workspace is gone"))?,
        };
        self.show_workspace(workspace.id)?;
        self.focus(workspace.id, session.repository_id)?;
        self.remember_worktree(&worktree)?;
        self.set_pref(PREF_SELECTED_SESSION, &session.id.0.to_string())?;
        self.set_pref(&session_key(workspace.id), &session.id.0.to_string())?;
        self.bootstrap()
    }

    pub(crate) fn sync_worktrees(
        &self,
        repository_id: RepositoryId,
        repo_root: &Path,
        now: &str,
    ) -> Result<Vec<Worktree>> {
        let before = self.store.list_worktrees(repository_id)?;
        let discovered = match self.git.list_worktrees(repo_root) {
            Ok(found) => found,
            // A folder without git is its own single checkout.
            Err(_) if repo_root.is_dir() && !repo_root.join(".git").exists() => {
                vec![WorktreeInfo {
                    path: repo_root.to_path_buf(),
                    branch: None,
                    head: None,
                }]
            }
            Err(error) => return Err(error),
        };
        let mut active_ids = Vec::new();
        let mut detached_linked = Vec::new();
        for info in &discovered {
            if let Some(mut existing) = self
                .store
                .find_worktree_by_path(repository_id, &info.path)?
            {
                let lost_branch = existing.branch.is_some()
                    && info.branch.is_none()
                    && !crate::app::worktrees::is_main_worktree(repo_root, &existing.path);
                existing.branch = info.branch.clone();
                existing.head = info.head.clone();
                existing.updated_at = now.to_string();
                self.store.upsert_worktree(&existing)?;
                active_ids.push(existing.id);
                if lost_branch {
                    detached_linked.push(existing.id);
                }
            } else {
                let worktree = Worktree {
                    id: WorktreeId::new(),
                    repository_id,
                    path: info.path.clone(),
                    branch: info.branch.clone(),
                    head: info.head.clone(),
                    created_at: now.to_string(),
                    updated_at: now.to_string(),
                };
                self.store.upsert_worktree(&worktree)?;
                active_ids.push(worktree.id);
            }
        }
        let current = self.store.list_worktrees(repository_id)?;
        let main_wt = current
            .iter()
            .find(|item| crate::app::worktrees::is_main_worktree(repo_root, &item.path))
            .or_else(|| current.iter().find(|item| active_ids.contains(&item.id)))
            .cloned();
        let gone: Vec<Worktree> = before
            .into_iter()
            .filter(|item| {
                !active_ids.contains(&item.id)
                    && !crate::app::worktrees::is_main_worktree(repo_root, &item.path)
            })
            .collect();
        let mut fell_back = false;
        if let Some(main) = &main_wt {
            for target_id in gone
                .iter()
                .map(|w| w.id)
                .chain(detached_linked.iter().copied())
            {
                if target_id == main.id {
                    continue;
                }
                if self.reassign_worktree(repository_id, target_id, main.id, now)? {
                    fell_back = true;
                }
            }
            for removed in &gone {
                if removed.id != main.id {
                    let _ = self.store.delete_worktree(removed.id);
                }
            }
            if fell_back && repo_root.join(".git").exists() {
                if let Some(default_branch) = self.git.default_branch(&main.path)
                    && main.branch.as_deref() != Some(default_branch.as_str())
                    && self.git.is_clean(&main.path).unwrap_or(false)
                    && self.git.switch_branch(&main.path, &default_branch).is_ok()
                {
                    let mut updated_main = main.clone();
                    updated_main.branch = Some(default_branch);
                    updated_main.head = self.git.head_rev(&main.path).ok();
                    updated_main.updated_at = now.to_string();
                    let _ = self.store.upsert_worktree(&updated_main);
                }
            }
        }
        self.store.list_worktrees(repository_id)
    }

    /// Reassigns sessions, secondary workspace worktrees and window preferences from `from_id` to
    /// `to_id` (used when a worktree or its branch is deleted so everything falls back to `main`).
    fn reassign_worktree(
        &self,
        repository_id: RepositoryId,
        from_id: WorktreeId,
        to_id: WorktreeId,
        now: &str,
    ) -> Result<bool> {
        let mut changed = false;
        for session in self.store.list_sessions(repository_id)? {
            if session.worktree_id == from_id {
                self.store
                    .update_session_worktree(session.id, repository_id, to_id, now)?;
                changed = true;
            }
        }
        for workspace in self.store.list_workspaces()? {
            if !workspace.repository_ids.contains(&repository_id) {
                continue;
            }
            for chat in self.store.list_workspace_sessions(workspace.id)? {
                let mut others = self.store.session_worktrees(chat.id)?;
                if others.contains(&from_id) {
                    for slot in &mut others {
                        if *slot == from_id {
                            *slot = to_id;
                        }
                    }
                    others.dedup();
                    self.store.set_session_worktrees(chat.id, &others)?;
                    changed = true;
                }
            }
        }
        let from_str = from_id.0.to_string();
        let to_str = to_id.0.to_string();
        for key in [
            PREF_SELECTED_WORKTREE.to_string(),
            worktree_key(repository_id),
        ] {
            if self.preference_id(&key)?.as_deref() == Some(from_str.as_str()) {
                self.set_pref(&key, &to_str)?;
                changed = true;
            }
        }
        Ok(changed)
    }

    /// The keys that make up what a window has on screen: the choices it made and, per workspace
    /// and repository, what it last looked at there.
    fn view_keys(&self) -> Result<Vec<String>> {
        let mut keys: Vec<String> = [
            PREF_SELECTED_WORKSPACE,
            PREF_SELECTED_REPO,
            PREF_SELECTED_WORKTREE,
            PREF_SELECTED_SESSION,
            PREF_PREVIOUS_WORKSPACE,
        ]
        .iter()
        .map(|key| key.to_string())
        .collect();
        for workspace in self.store.list_workspaces()? {
            keys.push(focus_key(workspace.id));
            keys.push(session_key(workspace.id));
        }
        for repository in self.store.list_repositories()? {
            keys.push(worktree_key(repository.id));
        }
        Ok(keys)
    }

    /// Makes `target` start where this window is: the same workspace, repository, worktree and chat.
    pub fn copy_view_to(&self, target: &str) -> Result<()> {
        for key in self.view_keys()? {
            if let Some(value) = self.preference_id(&key)? {
                self.store
                    .set_preference(&scoped_key(Some(target), &key), &value)?;
            }
        }
        Ok(())
    }

    /// Forgets what this window had on screen, once it is closed for good.
    pub fn clear_view(&self) -> Result<()> {
        for key in self.view_keys()? {
            if self.preference_id(&key)?.is_some() {
                self.set_pref(&key, "")?;
            }
        }
        Ok(())
    }

    /// The chat this window has open, if any.
    pub fn open_chat(&self) -> Result<Option<SessionId>> {
        Ok(self
            .preference_id(PREF_SELECTED_SESSION)?
            .and_then(|id| uuid::Uuid::parse_str(&id).ok())
            .map(SessionId))
    }

    /// The name a window's own selection is kept under.
    fn scoped(&self, key: &str) -> String {
        scoped_key(self.window, key)
    }

    fn preference_id(&self, key: &str) -> Result<Option<String>> {
        Ok(self
            .store
            .get_preference(&self.scoped(key))?
            .filter(|value| !value.is_empty()))
    }

    fn set_pref(&self, key: &str, value: &str) -> Result<()> {
        self.store.set_preference(&self.scoped(key), value)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::fakes::{FakeGit, FakeStore};
    use crate::domain::WorktreeInfo;
    use crate::ports::Store;
    use std::path::PathBuf;

    #[test]
    fn open_repository_creates_session_provenance() {
        let root = PathBuf::from("/tmp/ataraxia-demo");
        let git = FakeGit::with_repo(
            root.clone(),
            vec![WorktreeInfo {
                path: root.clone(),
                branch: Some("main".into()),
                head: Some("abc".into()),
            }],
        );
        let mut store = FakeStore::default();
        store.healthy = true;
        let service = WorkspaceService {
            window: None,
            git: &git,
            store: &store,
        };

        let snapshot = service.open_repository(&root).expect("open");
        assert_eq!(snapshot.repositories.len(), 1);
        assert_eq!(snapshot.worktrees.len(), 1);

        let repo_id = snapshot.repositories[0].id;
        let worktree_id = snapshot.worktrees[0].id;
        let snapshot = service
            .create_session(repo_id, worktree_id, None, ProviderKind::Fake)
            .expect("create");
        assert_eq!(snapshot.sessions.len(), 1);
        assert_eq!(snapshot.sessions[0].provider, ProviderKind::Fake);

        // reopen same path is idempotent
        let snapshot = service.open_repository(&root).expect("reopen");
        assert_eq!(snapshot.repositories.len(), 1);
        assert_eq!(store.list_repositories().unwrap().len(), 1);
    }

    #[test]
    fn a_fork_goes_on_from_a_reply_with_the_same_settings_and_the_conversation_up_to_it() {
        use crate::domain::{ChatMessage, ImageAttachment};
        let root = PathBuf::from("/tmp/ataraxia-demo");
        let git = FakeGit::with_repo(
            root.clone(),
            vec![WorktreeInfo {
                path: root.clone(),
                branch: Some("main".into()),
                head: Some("abc".into()),
            }],
        );
        let mut store = FakeStore::default();
        store.healthy = true;
        let service = WorkspaceService {
            window: None,
            git: &git,
            store: &store,
        };
        let snapshot = service.open_repository(&root).expect("open");
        let (repo_id, worktree_id) = (snapshot.repositories[0].id, snapshot.worktrees[0].id);
        let snapshot = service
            .create_session_with(
                repo_id,
                worktree_id,
                Some("Auth work".into()),
                ProviderKind::Fake,
                Some((Some("opus".into()), Some("xhigh".into()))),
            )
            .expect("create");
        let parent = snapshot.selected_session_id.expect("parent");
        let message = |id: &str, role: ChatRole, text: &str| {
            ChatItem::Message(ChatMessage {
                developer_authored: false,
                id: id.into(),
                role,
                text: text.into(),
                turn_id: None,
                images: Vec::new(),
            })
        };
        let mut first = message("u1", ChatRole::User, "hash the tokens");
        if let ChatItem::Message(item) = &mut first {
            item.images.push(ImageAttachment {
                id: "img".into(),
                name: "shot.png".into(),
                mime: "image/png".into(),
            });
        }
        let items = vec![
            first,
            message("a1", ChatRole::Assistant, "Done, with SHA-256."),
            message("u2", ChatRole::User, "now rotate them"),
            message("a2", ChatRole::Assistant, "Rotation added."),
        ];

        let snapshot = service.fork_session(parent, "a1", &items).expect("fork");
        let fork = snapshot.selected_session_id.expect("fork selected");
        assert_ne!(fork, parent);
        let made = snapshot
            .sessions
            .iter()
            .find(|item| item.id == fork)
            .unwrap();
        assert_eq!(made.title, "Fork of Auth work");
        assert_eq!(made.provider, ProviderKind::Fake);
        assert_eq!(made.model.as_deref(), Some("opus"));
        assert_eq!(made.effort.as_deref(), Some("xhigh"));
        assert_eq!(made.worktree_id, worktree_id);
        // The original is untouched, and the fork has no conversation of the harness to pick up.
        assert!(snapshot.sessions.iter().any(|item| item.id == parent));
        assert_eq!(store.session_agent_ref(fork).unwrap(), None);

        let kept = store.list_chat_items(fork).unwrap();
        assert_eq!(kept.len(), 2, "up to and including the chosen reply");
        let ChatItem::Message(first) = &kept[0] else {
            panic!("a message")
        };
        assert!(first.images.is_empty());
        assert!(first.text.contains("1 attachment left out"));
        assert!(store.list_chat_items(parent).unwrap().is_empty());

        // Only a reply of the agent can be forked from.
        assert!(service.fork_session(parent, "u2", &items).is_err());
        assert!(service.fork_session(parent, "missing", &items).is_err());
    }

    #[test]
    fn a_new_chat_keeps_the_model_and_effort_of_the_chat_it_was_made_from() {
        let root = PathBuf::from("/tmp/ataraxia-demo");
        let git = FakeGit::with_repo(
            root.clone(),
            vec![WorktreeInfo {
                path: root.clone(),
                branch: Some("main".into()),
                head: Some("abc".into()),
            }],
        );
        let mut store = FakeStore::default();
        store.healthy = true;
        let service = WorkspaceService {
            window: None,
            git: &git,
            store: &store,
        };
        let snapshot = service.open_repository(&root).expect("open");
        let (repo_id, worktree_id) = (snapshot.repositories[0].id, snapshot.worktrees[0].id);
        // What was chosen last elsewhere does not win over the chat on screen.
        store
            .set_preference(&ProviderKind::Fake.model_preference_key(), "haiku")
            .unwrap();
        let snapshot = service
            .create_session_with(
                repo_id,
                worktree_id,
                None,
                ProviderKind::Fake,
                Some((Some("opus".into()), Some("xhigh".into()))),
            )
            .expect("create");
        let newest = snapshot
            .sessions
            .iter()
            .find(|session| Some(session.id) == snapshot.selected_session_id)
            .expect("selected");
        assert_eq!(newest.model.as_deref(), Some("opus"));
        assert_eq!(newest.effort.as_deref(), Some("xhigh"));
    }

    #[test]
    fn a_new_chat_starts_with_the_model_and_effort_last_chosen_for_its_harness() {
        let root = PathBuf::from("/tmp/ataraxia-demo");
        let git = FakeGit::with_repo(
            root.clone(),
            vec![WorktreeInfo {
                path: root.clone(),
                branch: Some("main".into()),
                head: Some("abc".into()),
            }],
        );
        let mut store = FakeStore::default();
        store.healthy = true;
        let service = WorkspaceService {
            window: None,
            git: &git,
            store: &store,
        };
        let snapshot = service.open_repository(&root).expect("open");
        let (repo_id, worktree_id) = (snapshot.repositories[0].id, snapshot.worktrees[0].id);

        let first = service
            .create_session(repo_id, worktree_id, None, ProviderKind::Fake)
            .expect("create");
        assert_eq!(first.sessions[0].model, None);

        store
            .set_preference(&ProviderKind::Fake.model_preference_key(), "opus")
            .unwrap();
        store
            .set_preference(&ProviderKind::Fake.effort_preference_key(), "high")
            .unwrap();
        let snapshot = service
            .create_session(repo_id, worktree_id, None, ProviderKind::Fake)
            .expect("create");
        let newest = snapshot
            .sessions
            .iter()
            .find(|session| Some(session.id) == snapshot.selected_session_id)
            .expect("selected");
        assert_eq!(newest.model.as_deref(), Some("opus"));
        assert_eq!(newest.effort.as_deref(), Some("high"));

        // Another harness has its own choice, and a cleared one means the default again.
        let other = service
            .create_session(repo_id, worktree_id, None, ProviderKind::Codex)
            .expect("create");
        let selected = other.selected_session_id;
        assert_eq!(
            other
                .sessions
                .iter()
                .find(|s| Some(s.id) == selected)
                .unwrap()
                .model,
            None
        );
        store
            .set_preference(&ProviderKind::Fake.model_preference_key(), "")
            .unwrap();
        let cleared = service
            .create_session(repo_id, worktree_id, None, ProviderKind::Fake)
            .expect("create");
        let selected = cleared.selected_session_id;
        assert_eq!(
            cleared
                .sessions
                .iter()
                .find(|s| Some(s.id) == selected)
                .unwrap()
                .model,
            None
        );
    }

    /// A fake git with several repositories, one checkout each, named after their folders.
    fn git_with(roots: &[&str]) -> FakeGit {
        let git = FakeGit::default();
        for root in roots {
            let root = PathBuf::from(root);
            let name = root.file_name().unwrap().to_string_lossy().into_owned();
            git.repos.lock().unwrap().insert(
                root.clone(),
                crate::domain::RepoInfo {
                    root: root.clone(),
                    name,
                },
            );
            git.worktrees.lock().unwrap().insert(
                root.clone(),
                vec![WorktreeInfo {
                    path: root,
                    branch: Some("main".into()),
                    head: Some("abc".into()),
                }],
            );
        }
        git
    }

    fn repo_named(snapshot: &WorkspaceSnapshot, name: &str) -> RepositoryId {
        snapshot
            .repositories
            .iter()
            .find(|item| item.name == name)
            .unwrap_or_else(|| panic!("no repository {name}"))
            .id
    }

    #[test]
    fn opening_folders_makes_a_workspace_of_one_each_and_reopening_reuses_it() {
        let git = git_with(&["/w/api", "/w/web"]);
        let store = FakeStore::healthy();
        let service = WorkspaceService {
            window: None,
            git: &git,
            store: &store,
        };

        let first = service.open_repository("/w/api").unwrap();
        assert_eq!(first.workspaces.len(), 1);
        assert_eq!(first.workspaces[0].name, "api");
        let second = service.open_repository("/w/web").unwrap();
        assert_eq!(second.workspaces.len(), 2);
        assert_eq!(
            second.selected_repository_id,
            Some(repo_named(&second, "web"))
        );
        let again = service.open_repository("/w/api").unwrap();
        assert_eq!(again.workspaces.len(), 2);
        let selected = again.selected_workspace_id.unwrap();
        let workspace = again
            .workspaces
            .iter()
            .find(|item| item.id == selected)
            .unwrap();
        assert_eq!(workspace.name, "api");
    }

    #[test]
    fn new_chat_uses_explicit_workspace_and_rejects_non_members() {
        let git = git_with(&["/w/api", "/w/web"]);
        let store = FakeStore::healthy();
        let service = WorkspaceService {
            window: None,
            git: &git,
            store: &store,
        };
        service.open_repository("/w/api").unwrap();
        let snapshot = service.open_repository("/w/web").unwrap();
        let api = repo_named(&snapshot, "api");
        let web = repo_named(&snapshot, "web");
        let combined = service.create_workspace("both", &[api, web]).unwrap();
        let combined_id = combined.selected_workspace_id.unwrap();
        let api_tree = combined
            .worktrees
            .iter()
            .find(|tree| tree.repository_id == api)
            .unwrap()
            .id;
        let web_workspace = combined
            .workspaces
            .iter()
            .find(|w| w.repository_ids == [web])
            .unwrap()
            .id;
        let result = service.create_session_in_workspace(
            api,
            api_tree,
            None,
            ProviderKind::Fake,
            None,
            Some(web_workspace),
        );
        assert_eq!(result.unwrap_err().code, ErrorCode::Invalid);
        service.select_workspace(web_workspace).unwrap();
        let result = service
            .create_session_in_workspace(
                api,
                api_tree,
                None,
                ProviderKind::Fake,
                None,
                Some(combined_id),
            )
            .unwrap();
        assert_eq!(result.selected_workspace_id, Some(combined_id));
        assert_eq!(result.sessions[0].workspace_id, Some(combined_id));
    }

    #[test]
    fn a_workspace_groups_repositories_and_rejects_bad_input() {
        let git = git_with(&["/w/api", "/w/web"]);
        let store = FakeStore::healthy();
        let service = WorkspaceService {
            window: None,
            git: &git,
            store: &store,
        };
        service.open_repository("/w/api").unwrap();
        let snapshot = service.open_repository("/w/web").unwrap();
        let (api, web) = (repo_named(&snapshot, "api"), repo_named(&snapshot, "web"));

        let made = service
            .create_workspace("  acme  ", &[api, web, api])
            .unwrap();
        let acme = made
            .workspaces
            .iter()
            .find(|item| item.name == "acme")
            .unwrap();
        assert_eq!(
            acme.repository_ids,
            vec![api, web],
            "no duplicates, order kept"
        );
        assert_eq!(made.selected_workspace_id, Some(acme.id));
        assert_eq!(
            made.selected_repository_id,
            Some(api),
            "the first member is in focus"
        );

        let empty = service.create_workspace("none", &[]).unwrap_err();
        assert!(empty.message.contains("at least one"), "{}", empty.message);
        let blank = service.create_workspace("   ", &[api]).unwrap_err();
        assert!(blank.message.contains("needs a name"));
        let taken = service.create_workspace("ACME", &[api]).unwrap_err();
        assert!(taken.message.contains("already exists"));
        let missing = service
            .create_workspace("ghost", &[RepositoryId::new()])
            .unwrap_err();
        assert_eq!(missing.code, ErrorCode::NotFound);

        let renamed = service
            .update_workspace(acme.id, "acme web", &[web])
            .unwrap();
        let acme = renamed
            .workspaces
            .iter()
            .find(|item| item.id == acme.id)
            .unwrap();
        assert_eq!(
            (acme.name.as_str(), acme.repository_ids.clone()),
            ("acme web", vec![web])
        );
        assert_eq!(
            renamed.selected_repository_id,
            Some(web),
            "a focus that left the workspace falls back to a member"
        );
    }

    #[test]
    fn looking_at_another_repository_keeps_the_chat_and_another_workspace_leaves_it() {
        let git = git_with(&["/w/api", "/w/web", "/w/solo"]);
        let store = FakeStore::healthy();
        let service = WorkspaceService {
            window: None,
            git: &git,
            store: &store,
        };
        service.open_repository("/w/api").unwrap();
        service.open_repository("/w/web").unwrap();
        let snapshot = service.open_repository("/w/solo").unwrap();
        let (api, web, solo) = (
            repo_named(&snapshot, "api"),
            repo_named(&snapshot, "web"),
            repo_named(&snapshot, "solo"),
        );
        let snapshot = service.create_workspace("acme", &[api, web]).unwrap();
        let acme = snapshot.selected_workspace_id.unwrap();
        let worktree = snapshot.selected_worktree_id.unwrap();
        let snapshot = service
            .create_session(api, worktree, None, ProviderKind::Fake)
            .unwrap();
        let chat = snapshot.selected_session_id.unwrap();
        assert_eq!(snapshot.sessions[0].workspace_id, Some(acme));

        let looking = service.select_repository(web).unwrap();
        assert_eq!(looking.selected_repository_id, Some(web));
        assert_eq!(looking.selected_workspace_id, Some(acme));
        assert_eq!(
            looking.selected_session_id,
            Some(chat),
            "the chat stays open"
        );
        assert_eq!(
            looking.sessions.len(),
            1,
            "the chat belongs to the workspace"
        );
        assert_eq!(looking.worktrees[0].repository_id, web);

        let back = service.select_workspace(acme).unwrap();
        assert_eq!(
            back.selected_repository_id,
            Some(web),
            "the workspace remembers its focus"
        );

        let other = service.select_repository(solo).unwrap();
        assert_ne!(other.selected_workspace_id, Some(acme));
        assert!(other.sessions.is_empty());
        assert_eq!(
            other.selected_session_id, None,
            "another workspace has other chats"
        );
    }

    #[test]
    fn each_window_keeps_its_own_workspace_worktree_and_chat() {
        let git = git_with(&["/w/one", "/w/two"]);
        let store = FakeStore::healthy();
        let first = WorkspaceService {
            window: Some("main"),
            git: &git,
            store: &store,
        };
        let second = WorkspaceService {
            window: Some("w-2"),
            git: &git,
            store: &store,
        };
        let one = first.open_repository("/w/one").unwrap();
        let (repo, tree) = (
            one.selected_repository_id.unwrap(),
            one.selected_worktree_id.unwrap(),
        );
        let chat_a = first
            .create_session(repo, tree, None, ProviderKind::Fake)
            .unwrap()
            .selected_session_id
            .unwrap();
        let chat_b = first
            .create_session(repo, tree, None, ProviderKind::Fake)
            .unwrap()
            .selected_session_id
            .unwrap();

        // A new window starts where the first is, and then goes its own way.
        first.copy_view_to("w-2").unwrap();
        let started = second.bootstrap().unwrap();
        assert_eq!(started.selected_workspace_id, one.selected_workspace_id);
        assert_eq!(started.selected_session_id, Some(chat_b));
        second.open_session(chat_a).unwrap();
        assert_eq!(second.open_chat().unwrap(), Some(chat_a));
        assert_eq!(
            first.open_chat().unwrap(),
            Some(chat_b),
            "the first window did not move"
        );

        // Another workspace in the second window leaves the first where it was.
        let two = second.open_repository("/w/two").unwrap();
        assert_ne!(two.selected_workspace_id, one.selected_workspace_id);
        assert_eq!(two.selected_session_id, None);
        let again = first.bootstrap().unwrap();
        assert_eq!(again.selected_workspace_id, one.selected_workspace_id);
        assert_eq!(again.selected_session_id, Some(chat_b));
        assert_eq!(
            again.other_sessions.len(),
            0,
            "the second workspace has no chats yet"
        );
    }

    #[test]
    fn a_closed_window_forgets_its_view_and_leaves_the_others_alone() {
        let git = git_with(&["/w/one"]);
        let store = FakeStore::healthy();
        let first = WorkspaceService {
            window: Some("main"),
            git: &git,
            store: &store,
        };
        let extra = WorkspaceService {
            window: Some("w-2"),
            git: &git,
            store: &store,
        };
        let one = first.open_repository("/w/one").unwrap();
        let chat = first
            .create_session(
                one.selected_repository_id.unwrap(),
                one.selected_worktree_id.unwrap(),
                None,
                ProviderKind::Fake,
            )
            .unwrap()
            .selected_session_id
            .unwrap();
        first.copy_view_to("w-2").unwrap();
        assert_eq!(extra.open_chat().unwrap(), Some(chat));
        extra.clear_view().unwrap();
        assert_eq!(extra.open_chat().unwrap(), None);
        assert_eq!(first.open_chat().unwrap(), Some(chat));
    }

    #[test]
    fn the_first_window_keeps_the_plain_keys_a_database_from_before_windows_has() {
        let git = git_with(&["/w/one"]);
        let store = FakeStore::healthy();
        let plain = WorkspaceService {
            window: None,
            git: &git,
            store: &store,
        };
        let named = WorkspaceService {
            window: Some("main"),
            git: &git,
            store: &store,
        };
        let one = plain.open_repository("/w/one").unwrap();
        assert_eq!(named.bootstrap().unwrap(), one);
        assert_eq!(
            scoped_key(Some("w-3"), "selected_session_id"),
            "window:w-3:selected_session_id"
        );
    }

    #[test]
    fn previous_workspace_toggles_the_last_two_and_keeps_their_chats() {
        let git = git_with(&["/w/one", "/w/two", "/w/three"]);
        let store = FakeStore::healthy();
        let service = WorkspaceService {
            window: None,
            git: &git,
            store: &store,
        };
        let one = service.open_repository("/w/one").unwrap();
        assert!(service.previous_workspace().is_err());
        let one_id = one.selected_workspace_id.unwrap();
        let one_chat = service
            .create_session(
                one.selected_repository_id.unwrap(),
                one.selected_worktree_id.unwrap(),
                None,
                ProviderKind::Fake,
            )
            .unwrap()
            .selected_session_id
            .unwrap();
        let two = service.open_repository("/w/two").unwrap();
        let two_id = two.selected_workspace_id.unwrap();
        let two_chat = service
            .create_session(
                two.selected_repository_id.unwrap(),
                two.selected_worktree_id.unwrap(),
                None,
                ProviderKind::Fake,
            )
            .unwrap()
            .selected_session_id
            .unwrap();
        let back = service.previous_workspace().unwrap();
        assert_eq!(
            (back.selected_workspace_id, back.selected_session_id),
            (Some(one_id), Some(one_chat))
        );
        // The chats of the other workspace are listed too, to be grouped by workspace.
        assert_eq!(back.sessions.len(), 1);
        assert_eq!(
            back.other_sessions
                .iter()
                .map(|item| (item.id, item.workspace_id))
                .collect::<Vec<_>>(),
            vec![(two_chat, Some(two_id))]
        );
        let forward = service.previous_workspace().unwrap();
        assert_eq!(
            (forward.selected_workspace_id, forward.selected_session_id),
            (Some(two_id), Some(two_chat))
        );
        service.open_repository("/w/three").unwrap();
        assert_eq!(
            service.previous_workspace().unwrap().selected_workspace_id,
            Some(two_id)
        );
    }

    #[test]
    fn each_workspace_restores_its_last_open_chat_and_falls_back_after_deletion() {
        let git = git_with(&["/w/one", "/w/two"]);
        let store = FakeStore::healthy();
        let service = WorkspaceService {
            window: None,
            git: &git,
            store: &store,
        };
        let first = service.open_repository("/w/one").unwrap();
        let workspace_one = first.selected_workspace_id.unwrap();
        let repo_one = first.selected_repository_id.unwrap();
        let tree_one = first.selected_worktree_id.unwrap();
        let first_chat = service
            .create_session(repo_one, tree_one, None, ProviderKind::Fake)
            .unwrap()
            .selected_session_id
            .unwrap();
        let second_chat = service
            .create_session(repo_one, tree_one, None, ProviderKind::Fake)
            .unwrap()
            .selected_session_id
            .unwrap();
        service.open_session(first_chat).unwrap();

        let second = service.open_repository("/w/two").unwrap();
        let workspace_two = second.selected_workspace_id.unwrap();
        let other_chat = service
            .create_session(
                second.selected_repository_id.unwrap(),
                second.selected_worktree_id.unwrap(),
                None,
                ProviderKind::Fake,
            )
            .unwrap()
            .selected_session_id
            .unwrap();
        assert_eq!(
            service
                .select_workspace(workspace_one)
                .unwrap()
                .selected_session_id,
            Some(first_chat)
        );
        assert_eq!(
            service
                .select_workspace(workspace_two)
                .unwrap()
                .selected_session_id,
            Some(other_chat)
        );
        assert_eq!(
            service
                .select_workspace(workspace_one)
                .unwrap()
                .selected_session_id,
            Some(first_chat)
        );
        assert_eq!(
            service.bootstrap().unwrap().selected_session_id,
            Some(first_chat)
        );
        assert_eq!(
            service
                .delete_session(first_chat)
                .unwrap()
                .selected_session_id,
            Some(second_chat)
        );
        assert_eq!(
            service
                .delete_session(second_chat)
                .unwrap()
                .selected_session_id,
            None
        );
    }

    #[test]
    fn a_chat_remembers_one_worktree_of_every_other_member() {
        let git = git_with(&["/w/api", "/w/web"]);
        let store = FakeStore::healthy();
        let service = WorkspaceService {
            window: None,
            git: &git,
            store: &store,
        };
        service.open_repository("/w/api").unwrap();
        let snapshot = service.open_repository("/w/web").unwrap();
        let (api, web) = (repo_named(&snapshot, "api"), repo_named(&snapshot, "web"));
        let snapshot = service.create_workspace("acme", &[api, web]).unwrap();
        let worktree = snapshot.selected_worktree_id.unwrap();
        let snapshot = service
            .create_session(api, worktree, None, ProviderKind::Fake)
            .unwrap();
        let session = snapshot.selected_session_id.unwrap();
        let others = store.session_worktrees(session).unwrap();
        assert_eq!(others.len(), 1);
        assert_eq!(
            store
                .get_worktree(others[0])
                .unwrap()
                .unwrap()
                .repository_id,
            web
        );

        let roots = session_roots(&store, &snapshot.sessions[0]).unwrap();
        let names: Vec<&str> = roots.iter().map(|(name, _)| name.as_str()).collect();
        assert_eq!(
            names,
            ["api", "web"],
            "the chat's own repository comes first"
        );
    }

    #[test]
    fn a_workspace_with_chats_is_not_deleted_and_an_empty_one_is() {
        let git = git_with(&["/w/api", "/w/web"]);
        let store = FakeStore::healthy();
        let service = WorkspaceService {
            window: None,
            git: &git,
            store: &store,
        };
        service.open_repository("/w/api").unwrap();
        let snapshot = service.open_repository("/w/web").unwrap();
        let (api, web) = (repo_named(&snapshot, "api"), repo_named(&snapshot, "web"));
        let snapshot = service.create_workspace("acme", &[api, web]).unwrap();
        let acme = snapshot.selected_workspace_id.unwrap();
        let worktree = snapshot.selected_worktree_id.unwrap();
        service
            .create_session(api, worktree, None, ProviderKind::Fake)
            .unwrap();
        let refused = service.delete_workspace(acme).unwrap_err();
        assert!(refused.message.contains("1 chat"), "{}", refused.message);

        let empty = service.create_workspace("temp", &[web]).unwrap();
        let temp = empty.selected_workspace_id.unwrap();
        let after = service.delete_workspace(temp).unwrap();
        assert!(after.workspaces.iter().all(|item| item.id != temp));
        assert_ne!(after.selected_workspace_id, Some(temp));
        assert_eq!(after.repositories.len(), 2, "the repositories stay known");
    }

    fn probe(head: &str, index: &str) -> FilesProbe {
        FilesProbe {
            head: head.into(),
            index: index.into(),
        }
    }

    #[test]
    fn the_status_is_read_only_when_something_moved_or_it_is_time_and_only_news_is_reported() {
        let root = PathBuf::from("/tmp/ataraxia-files");
        let git = FakeGit::with_repo(
            root.clone(),
            vec![WorktreeInfo {
                path: root.clone(),
                branch: Some("main".into()),
                head: None,
            }],
        );
        let mut store = FakeStore::default();
        store.healthy = true;
        let service = WorkspaceService {
            window: None,
            git: &git,
            store: &store,
        };
        let id = service.open_repository(&root).unwrap().selected_worktree_id;
        let id = id.unwrap();
        *git.files.lock().unwrap() = (probe("main c1", "i1"), "s1".into());
        let mut seen = HashMap::new();

        // The first look only learns.
        assert_eq!(service.follow_files(&mut seen, false).unwrap(), None);
        let learned = git.status_reads();

        // Nothing moved and it is not time: no process, no news.
        assert_eq!(service.follow_files(&mut seen, false).unwrap(), None);
        assert_eq!(git.status_reads(), learned);
        // It is time and nothing changed: the status is read, and it says nothing new.
        assert_eq!(service.follow_files(&mut seen, true).unwrap(), None);
        assert_eq!(git.status_reads(), learned + 1);

        // The index moved (`git rm`, `stash`): the status is read at once and it differs.
        *git.files.lock().unwrap() = (probe("main c1", "i2"), "s2".into());
        assert_eq!(service.follow_files(&mut seen, false).unwrap(), Some(id));
        assert_eq!(git.status_reads(), learned + 2);
        assert_eq!(service.follow_files(&mut seen, true).unwrap(), None);

        // The index touched by another tool (a refresh) with the same status is not news.
        *git.files.lock().unwrap() = (probe("main c1", "i3"), "s2".into());
        assert_eq!(service.follow_files(&mut seen, false).unwrap(), None);

        // A commit that moved HEAD (a `pull`) is news even when the status stays clean.
        *git.files.lock().unwrap() = (probe("main c2", "i3"), "s2".into());
        assert_eq!(service.follow_files(&mut seen, false).unwrap(), Some(id));
        assert_eq!(service.follow_files(&mut seen, false).unwrap(), None);

        // A file changed by a program that never touches git shows on the next status read.
        *git.files.lock().unwrap() = (probe("main c2", "i3"), "s3".into());
        assert_eq!(service.follow_files(&mut seen, false).unwrap(), None);
        assert_eq!(service.follow_files(&mut seen, true).unwrap(), Some(id));

        // Only the worktree on screen is watched: with none selected, nothing is kept.
        store.set_preference(PREF_SELECTED_WORKTREE, "").unwrap();
        assert_eq!(service.follow_files(&mut seen, true).unwrap(), None);
        assert!(seen.is_empty());
    }

    mod real_git {
        use super::*;
        use crate::adapters::git::GitCli;
        use crate::adapters::sqlite::SqliteStore;
        use std::process::Command;

        fn git(repo: &std::path::Path, args: &[&str]) {
            let out = Command::new("git")
                .args(args)
                .current_dir(repo)
                .output()
                .unwrap();
            assert!(
                out.status.success(),
                "{args:?}: {}",
                String::from_utf8_lossy(&out.stderr)
            );
        }

        fn head_name(repo: &std::path::Path) -> String {
            let out = Command::new("git")
                .args(["rev-parse", "--abbrev-ref", "HEAD"])
                .current_dir(repo)
                .output()
                .unwrap();
            String::from_utf8_lossy(&out.stdout).trim().to_string()
        }

        /// A repository on `main` with branches `feature/a`, `feature/b`, `fix/c`, where
        /// `fix/c` is also open in a second worktree.
        fn setup() -> (PathBuf, PathBuf, SqliteStore) {
            let base =
                std::env::temp_dir().join(format!("ataraxia-branches-{}", uuid::Uuid::new_v4()));
            let repo = base.join("repo");
            std::fs::create_dir_all(&repo).unwrap();
            git(&repo, &["init", "-q", "-b", "main"]);
            git(&repo, &["config", "user.email", "a@b.c"]);
            git(&repo, &["config", "user.name", "t"]);
            git(&repo, &["config", "commit.gpgsign", "false"]);
            std::fs::write(repo.join("a.txt"), "base\n").unwrap();
            git(&repo, &["add", "."]);
            git(&repo, &["commit", "-q", "-m", "init"]);
            for name in ["feature/a", "feature/b", "fix/c"] {
                git(&repo, &["branch", name]);
            }
            git(&repo, &["checkout", "-q", "feature/b"]);
            std::fs::write(repo.join("a.txt"), "changed on b\n").unwrap();
            git(&repo, &["commit", "-qam", "b edits a"]);
            git(&repo, &["checkout", "-q", "main"]);
            let other = base.join("fix-c");
            git(
                &repo,
                &["worktree", "add", "-q", other.to_str().unwrap(), "fix/c"],
            );
            (repo, other, SqliteStore::open_in_memory().unwrap())
        }

        #[test]
        fn every_local_branch_is_listed_and_the_list_is_read_from_git_each_time() {
            let (repo, other, store) = setup();
            let service = WorkspaceService {
                window: None,
                git: &GitCli,
                store: &store,
            };
            let snapshot = service.open_repository(&repo).unwrap();
            let id = snapshot.selected_worktree_id.unwrap();

            let list = service.list_branches(id).unwrap();
            let names: Vec<&str> = list.branches.iter().map(|b| b.name.as_str()).collect();
            for expected in ["main", "feature/a", "feature/b", "fix/c"] {
                assert!(names.contains(&expected), "{expected} in {names:?}");
            }
            assert!(
                list.branches
                    .iter()
                    .find(|b| b.name == "main")
                    .unwrap()
                    .current
            );
            // A branch another worktree holds points at that worktree; a free one at none.
            let fix = list.branches.iter().find(|b| b.name == "fix/c").unwrap();
            assert!(fix.worktree_id.is_some());
            assert!(
                list.branches
                    .iter()
                    .find(|b| b.name == "feature/a")
                    .unwrap()
                    .worktree_id
                    .is_none()
            );

            // A branch made outside the app shows up the next time the selector opens.
            git(&repo, &["branch", "made-later"]);
            let again = service.list_branches(id).unwrap();
            assert!(again.branches.iter().any(|b| b.name == "made-later"));
            let _ = other;
            let _ = std::fs::remove_dir_all(repo.parent().unwrap());
        }

        #[test]
        fn a_branch_is_reached_by_name_local_remote_or_new_on_the_remote() {
            let (repo, _other, store) = setup();
            let base = repo.parent().unwrap().to_path_buf();
            let origin = base.join("origin.git");
            git(&base, &["init", "-q", "--bare", origin.to_str().unwrap()]);
            git(
                &repo,
                &["remote", "add", "origin", origin.to_str().unwrap()],
            );
            git(&repo, &["push", "-q", "origin", "main", "feature/a"]);
            // Another clone publishes a branch this one has never heard of.
            let clone = base.join("clone");
            git(
                &base,
                &[
                    "clone",
                    "-q",
                    origin.to_str().unwrap(),
                    clone.to_str().unwrap(),
                ],
            );
            git(&clone, &["config", "user.email", "a@b.c"]);
            git(&clone, &["config", "user.name", "t"]);
            git(&clone, &["config", "commit.gpgsign", "false"]);
            git(&clone, &["checkout", "-q", "-b", "from-azure"]);
            std::fs::write(clone.join("b.txt"), "new\n").unwrap();
            git(&clone, &["add", "."]);
            git(&clone, &["commit", "-q", "-m", "work"]);
            git(&clone, &["push", "-q", "origin", "from-azure"]);

            let service = WorkspaceService {
                window: None,
                git: &GitCli,
                store: &store,
            };
            let id = service
                .open_repository(&repo)
                .unwrap()
                .selected_worktree_id
                .unwrap();

            // A local branch, written the way a ref is.
            service
                .go_to_branch(id, " refs/heads/feature/a ", None)
                .unwrap();
            assert_eq!(head_name(&repo), "feature/a");
            // One only the remote has: fetched for, then checked out tracking it.
            service
                .go_to_branch(id, "from-azure", Some("repo"))
                .unwrap();
            assert_eq!(head_name(&repo), "from-azure");
            assert!(repo.join("b.txt").exists());
            // Naming it as a remote branch works too, and one nobody has is a plain error.
            service.go_to_branch(id, "main", None).unwrap();
            service.go_to_branch(id, "origin/from-azure", None).unwrap();
            assert_eq!(head_name(&repo), "from-azure");
            let error = service.go_to_branch(id, "nope/never", None).unwrap_err();
            assert_eq!(error.code, ErrorCode::NotFound);
            assert!(service.go_to_branch(id, "  ", None).is_err());
            let _ = std::fs::remove_dir_all(base);
        }

        #[test]
        fn pasted_branch_names_are_cleaned_and_odd_ones_refused() {
            assert_eq!(
                clean_branch_name(" refs/heads/feature/x ").unwrap(),
                "feature/x"
            );
            assert_eq!(clean_branch_name("\"origin/main\"").unwrap(), "origin/main");
            assert!(clean_branch_name("two words").is_err());
            assert!(clean_branch_name("--force").is_err());
            assert!(clean_branch_name("").is_err());
        }

        #[test]
        fn choosing_a_free_branch_switches_to_it_and_one_open_elsewhere_selects_that_worktree() {
            let (repo, other, store) = setup();
            let service = WorkspaceService {
                window: None,
                git: &GitCli,
                store: &store,
            };
            let id = service
                .open_repository(&repo)
                .unwrap()
                .selected_worktree_id
                .unwrap();

            let snapshot = service.select_branch(id, "feature/a").unwrap();
            assert_eq!(head_name(&repo), "feature/a");
            let selected = snapshot
                .worktrees
                .iter()
                .find(|w| Some(w.id) == snapshot.selected_worktree_id)
                .unwrap();
            assert_eq!(selected.id, id);
            assert_eq!(selected.branch.as_deref(), Some("feature/a"));

            // fix/c lives in its own worktree: that one is selected and the first stays put.
            let snapshot = service.select_branch(id, "fix/c").unwrap();
            let selected = snapshot
                .worktrees
                .iter()
                .find(|w| Some(w.id) == snapshot.selected_worktree_id)
                .unwrap();
            assert_eq!(
                selected.path.canonicalize().unwrap(),
                other.canonicalize().unwrap()
            );
            assert_eq!(head_name(&repo), "feature/a");
            // The branch already open is a no-op, not an error.
            assert!(service.select_branch(id, "feature/a").is_ok());
            let _ = std::fs::remove_dir_all(repo.parent().unwrap());
        }

        #[test]
        fn a_switch_git_refuses_is_reported_with_its_reason_and_changes_nothing() {
            let (repo, _other, store) = setup();
            let service = WorkspaceService {
                window: None,
                git: &GitCli,
                store: &store,
            };
            let id = service
                .open_repository(&repo)
                .unwrap()
                .selected_worktree_id
                .unwrap();

            // Local edits that feature/b would overwrite.
            std::fs::write(repo.join("a.txt"), "my unsaved work\n").unwrap();
            let error = service.select_branch(id, "feature/b").unwrap_err();
            assert!(
                error
                    .message
                    .starts_with("could not switch to `feature/b`:"),
                "{}",
                error.message
            );
            assert!(error.message.contains("a.txt"), "{}", error.message);
            assert_eq!(head_name(&repo), "main");
            assert_eq!(
                std::fs::read_to_string(repo.join("a.txt")).unwrap(),
                "my unsaved work\n"
            );

            // A name that is not a local branch is refused before git is asked.
            assert_eq!(
                service.select_branch(id, "origin/nope").unwrap_err().code,
                ErrorCode::NotFound
            );
            assert!(service.select_branch(id, "--detach").is_err());
            let _ = std::fs::remove_dir_all(repo.parent().unwrap());
        }

        #[test]
        fn a_marker_left_by_a_stopped_revert_does_not_stand_in_the_way() {
            let (repo, _other, store) = setup();
            let service = WorkspaceService {
                window: None,
                git: &GitCli,
                store: &store,
            };
            let id = service
                .open_repository(&repo)
                .unwrap()
                .selected_worktree_id
                .unwrap();
            // What a stopped `git revert` leaves behind: `git switch` refuses on it alone.
            let head = Command::new("git")
                .args(["rev-parse", "HEAD"])
                .current_dir(&repo)
                .output()
                .unwrap();
            std::fs::write(repo.join(".git/REVERT_HEAD"), head.stdout).unwrap();

            let snapshot = service.select_branch(id, "feature/a").unwrap();
            assert_eq!(head_name(&repo), "feature/a");
            let selected = snapshot.worktrees.iter().find(|w| w.id == id).unwrap();
            assert_eq!(selected.branch.as_deref(), Some("feature/a"));

            // A file with the same name as a branch does not confuse it.
            std::fs::write(repo.join("feature"), "a file").unwrap();
            git(&repo, &["add", "feature"]);
            git(
                &repo,
                &["commit", "-qm", "a file named like a branch prefix"],
            );
            assert!(service.select_branch(id, "main").is_ok());
            assert_eq!(head_name(&repo), "main");
            let _ = std::fs::remove_dir_all(repo.parent().unwrap());
        }

        #[test]
        fn unmerged_paths_still_stop_a_switch_with_gits_reason() {
            let (repo, _other, store) = setup();
            let service = WorkspaceService {
                window: None,
                git: &GitCli,
                store: &store,
            };
            let id = service
                .open_repository(&repo)
                .unwrap()
                .selected_worktree_id
                .unwrap();
            // A merge that conflicts: this is a real impediment.
            git(&repo, &["checkout", "-q", "feature/b"]);
            std::fs::write(repo.join("a.txt"), "feature side\n").unwrap();
            git(&repo, &["commit", "-qam", "feature side"]);
            git(&repo, &["checkout", "-q", "main"]);
            std::fs::write(repo.join("a.txt"), "main side\n").unwrap();
            git(&repo, &["commit", "-qam", "main side"]);
            let _ = Command::new("git")
                .args(["merge", "feature/b"])
                .current_dir(&repo)
                .output()
                .unwrap();
            let error = service.select_branch(id, "feature/a").unwrap_err();
            assert!(
                error
                    .message
                    .starts_with("could not switch to `feature/a`:"),
                "{}",
                error.message
            );
            assert_eq!(head_name(&repo), "main");
            let _ = std::fs::remove_dir_all(repo.parent().unwrap());
        }

        #[test]
        fn a_branch_switched_in_a_terminal_is_followed_and_so_is_a_new_worktree() {
            let (repo, _other, store) = setup();
            let service = WorkspaceService {
                window: None,
                git: &GitCli,
                store: &store,
            };
            let snapshot = service.open_repository(&repo).unwrap();
            let id = snapshot.selected_worktree_id.unwrap();
            let mut seen = std::collections::HashMap::new();

            // The first look only learns where every HEAD is, and nothing has moved since.
            assert!(!service.follow_git(&mut seen, false).unwrap());
            assert!(!service.follow_git(&mut seen, false).unwrap());
            assert!(!service.follow_git(&mut seen, true).unwrap());

            // `git checkout` in a terminal: the app follows without being asked.
            git(&repo, &["checkout", "-q", "feature/a"]);
            assert!(service.follow_git(&mut seen, false).unwrap());
            let branch = |service: &WorkspaceService| {
                service
                    .bootstrap()
                    .unwrap()
                    .worktrees
                    .into_iter()
                    .find(|w| w.id == id)
                    .unwrap()
                    .branch
            };
            assert_eq!(branch(&service).as_deref(), Some("feature/a"));
            // And only once: the same HEAD is not news again.
            assert!(!service.follow_git(&mut seen, false).unwrap());

            // A branch created and checked out, and a detached HEAD, are followed the same way.
            git(&repo, &["checkout", "-q", "-b", "made/in-terminal"]);
            assert!(service.follow_git(&mut seen, false).unwrap());
            assert_eq!(branch(&service).as_deref(), Some("made/in-terminal"));
            git(&repo, &["checkout", "-q", "--detach"]);
            assert!(service.follow_git(&mut seen, false).unwrap());
            assert_eq!(branch(&service), None);

            // A worktree added outside the app shows up when the list is read again.
            let added = repo.parent().unwrap().join("added-later");
            git(
                &repo,
                &[
                    "worktree",
                    "add",
                    "-q",
                    "-b",
                    "later",
                    added.to_str().unwrap(),
                ],
            );
            assert!(
                !service.follow_git(&mut seen, false).unwrap(),
                "the list is only re-read now and then"
            );
            assert!(service.follow_git(&mut seen, true).unwrap());
            assert!(
                service
                    .bootstrap()
                    .unwrap()
                    .worktrees
                    .iter()
                    .any(|w| w.branch.as_deref() == Some("later"))
            );
            // The switch made in the app and the one made in the terminal agree.
            service.select_branch(id, "main").unwrap();
            assert_eq!(head_name(&repo), "main");
            let _ = service.follow_git(&mut seen, false);
            assert!(!service.follow_git(&mut seen, false).unwrap());
            let _ = std::fs::remove_dir_all(repo.parent().unwrap());
        }

        #[test]
        fn files_removed_added_renamed_or_changed_outside_the_app_are_followed() {
            let (repo, other, store) = setup();
            let service = WorkspaceService {
                window: None,
                git: &GitCli,
                store: &store,
            };
            let id = service
                .open_repository(&repo)
                .unwrap()
                .selected_worktree_id
                .unwrap();
            let mut seen = HashMap::new();
            // Every look reads the status here, as the app does every few seconds.
            let news = |seen: &mut HashMap<WorktreeId, FilesSeen>| {
                service.follow_files(seen, true).unwrap() == Some(id)
            };

            // Learning, then quiet.
            assert!(!news(&mut seen));
            assert!(!news(&mut seen));

            // `git rm` in a terminal.
            git(&repo, &["rm", "-q", "a.txt"]);
            assert!(news(&mut seen));
            assert!(!news(&mut seen));
            // `git stash` brings it back.
            git(&repo, &["stash", "-q"]);
            assert!(news(&mut seen));
            assert!(repo.join("a.txt").exists());
            // `git checkout` of another branch: files and HEAD both move.
            git(&repo, &["checkout", "-q", "feature/b"]);
            assert!(news(&mut seen));
            assert!(!news(&mut seen));
            // A fast-forward `pull`: the status stays clean, only HEAD moves.
            git(&repo, &["checkout", "-q", "main"]);
            assert!(news(&mut seen));
            git(&repo, &["merge", "-q", "--ff-only", "feature/b"]);
            assert!(news(&mut seen), "a fast-forward changes the files");
            assert_eq!(
                std::fs::read_to_string(repo.join("a.txt")).unwrap(),
                "changed on b\n"
            );
            // A plain file made, renamed and deleted with no git at all.
            std::fs::write(repo.join("new.txt"), "x\n").unwrap();
            assert!(news(&mut seen));
            std::fs::rename(repo.join("new.txt"), repo.join("renamed.txt")).unwrap();
            assert!(news(&mut seen));
            std::fs::remove_file(repo.join("renamed.txt")).unwrap();
            assert!(news(&mut seen));
            // Editing a file that was already modified still counts.
            std::fs::write(repo.join("a.txt"), "first edit\n").unwrap();
            assert!(news(&mut seen));
            std::thread::sleep(std::time::Duration::from_millis(20));
            std::fs::write(repo.join("a.txt"), "second edit\n").unwrap();
            assert!(news(&mut seen));
            assert!(!news(&mut seen));
            // The worktree of another branch is followed as well once it is the one on screen,
            // through its own `.git` file.
            let other_id = service
                .bootstrap()
                .unwrap()
                .worktrees
                .into_iter()
                .find(|w| w.path.canonicalize().ok() == other.canonicalize().ok())
                .unwrap()
                .id;
            service.select_worktree(other_id).unwrap();
            assert_eq!(service.follow_files(&mut seen, true).unwrap(), None);
            std::fs::write(other.join("a.txt"), "edited over there\n").unwrap();
            assert_eq!(
                service.follow_files(&mut seen, true).unwrap(),
                Some(other_id)
            );
            let _ = std::fs::remove_dir_all(repo.parent().unwrap());
        }

        #[test]
        fn looking_at_the_files_never_rewrites_the_index() {
            let (repo, _other, store) = setup();
            let service = WorkspaceService {
                window: None,
                git: &GitCli,
                store: &store,
            };
            service.open_repository(&repo).unwrap();
            let mut seen = HashMap::new();
            // A touched file makes the index stale, which a plain `git status` would refresh.
            std::thread::sleep(std::time::Duration::from_millis(20));
            std::fs::write(repo.join("a.txt"), "base\n").unwrap();
            let index = repo.join(".git/index");
            let before = std::fs::metadata(&index).unwrap().modified().unwrap();
            for _ in 0..3 {
                service.follow_files(&mut seen, true).unwrap();
            }
            assert_eq!(
                std::fs::metadata(&index).unwrap().modified().unwrap(),
                before
            );
            let _ = std::fs::remove_dir_all(repo.parent().unwrap());
        }

        #[test]
        fn selecting_an_open_branch_keeps_the_original_chat_checkout() {
            let (repo, _, store) = setup();
            let service = WorkspaceService {
                window: None,
                git: &GitCli,
                store: &store,
            };
            let snapshot = service.open_repository(&repo).unwrap();
            let id = snapshot.selected_worktree_id.unwrap();
            let chat = service
                .create_session(snapshot.repositories[0].id, id, None, ProviderKind::Fake)
                .unwrap()
                .selected_session_id
                .unwrap();
            assert_ne!(
                service
                    .select_branch(id, "fix/c")
                    .unwrap()
                    .selected_worktree_id,
                Some(id)
            );
            assert_eq!(
                service.open_session(chat).unwrap().selected_worktree_id,
                Some(id)
            );
            assert_eq!(head_name(&repo), "main");
            let _ = std::fs::remove_dir_all(repo.parent().unwrap());
        }

        #[test]
        #[ignore = "requires git parhel on a copy-on-write volume"]
        fn nothing_is_switched_while_an_agent_works_in_the_worktree() {
            let (repo, _other, store) = setup();
            let service = WorkspaceService {
                window: None,
                git: &GitCli,
                store: &store,
            };
            let snapshot = service.open_repository(&repo).unwrap();
            let (repository, id) = (
                snapshot.repositories[0].id,
                snapshot.selected_worktree_id.unwrap(),
            );
            let snapshot = service
                .create_session(repository, id, None, ProviderKind::Fake)
                .unwrap();
            let session = snapshot.sessions[0].id;
            store
                .update_session_status(session, SessionStatus::Working, "2026-01-01T00:00:00Z")
                .unwrap();

            let next = service.select_branch(id, "feature/a").unwrap();
            let second = next.selected_worktree_id.unwrap();
            assert_ne!(second, id);
            assert_eq!(head_name(&repo), "main");
            let next = service
                .create_session(repository, second, None, ProviderKind::Fake)
                .unwrap();
            let other_chat = next.selected_session_id.unwrap();
            assert_eq!(
                service.open_session(session).unwrap().selected_worktree_id,
                Some(id)
            );
            assert_eq!(
                service
                    .open_session(other_chat)
                    .unwrap()
                    .selected_worktree_id,
                Some(second)
            );
            let created = service
                .create_branch(second, "new/test", "feature/a")
                .unwrap();
            assert_ne!(created.selected_worktree_id, Some(second));
            assert_eq!(
                service
                    .select_branch(id, "feature/a")
                    .unwrap()
                    .selected_worktree_id,
                Some(second)
            );
            let _ = std::fs::remove_dir_all(repo.parent().unwrap());
        }

        fn plain_dir() -> PathBuf {
            let dir = std::env::temp_dir().join(format!("ataraxia-plain-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(dir.join("src")).unwrap();
            std::fs::write(dir.join("src/main.txt"), "hello\n").unwrap();
            std::fs::create_dir_all(dir.join("node_modules/dep")).unwrap();
            std::fs::write(dir.join("node_modules/dep/x.txt"), "x").unwrap();
            dir
        }

        #[test]
        fn a_folder_without_git_becomes_a_repository_when_opened() {
            let dir = plain_dir();
            let store = SqliteStore::open_in_memory().unwrap();
            let service = WorkspaceService {
                window: None,
                git: &GitCli,
                store: &store,
            };
            let snapshot = service.open_repository(&dir).unwrap();
            assert!(dir.join(".git").exists());
            assert_eq!(snapshot.repositories.len(), 1);
            assert!(snapshot.selected_worktree_id.is_some());
            // The repository has no commit yet; what the agent writes still has a starting point.
            let rev = GitCli.head_rev(&dir).unwrap();
            let snap = GitCli.snapshot(&dir, "t/plain").unwrap();
            let changed = GitCli.changed_files(&dir, &rev, &snap).unwrap();
            assert!(changed.iter().any(|file| file.path == "src/main.txt"));
            let _ = std::fs::remove_dir_all(&dir);
        }

        #[test]
        fn a_folder_inside_a_repository_still_opens_that_repository() {
            let (repo, _other, store) = setup();
            let inner = repo.join("sub");
            std::fs::create_dir_all(&inner).unwrap();
            let service = WorkspaceService {
                window: None,
                git: &GitCli,
                store: &store,
            };
            service.open_repository(&inner).unwrap();
            assert!(!inner.join(".git").exists());
            let _ = std::fs::remove_dir_all(repo.parent().unwrap());
        }

        #[test]
        fn a_folder_that_git_cannot_take_opens_as_a_plain_project() {
            // `FakeGit` cannot make repositories, as when git is not installed.
            let dir = plain_dir();
            let git = FakeGit::default();
            let store = FakeStore::default();
            let service = WorkspaceService {
                window: None,
                git: &git,
                store: &store,
            };
            let snapshot = service.open_repository(&dir).unwrap();
            let root = dir.canonicalize().unwrap();
            assert_eq!(snapshot.repositories[0].root, root);
            assert_eq!(
                store.list_worktrees(snapshot.repositories[0].id).unwrap()[0].path,
                root
            );
            assert!(!dir.join(".git").exists());
            assert_eq!(
                GitCli.list_files(&dir).unwrap(),
                vec!["src/main.txt".to_string()]
            );
            let _ = std::fs::remove_dir_all(&dir);
        }

        #[test]
        fn a_path_that_is_not_a_folder_is_still_refused() {
            let store = SqliteStore::open_in_memory().unwrap();
            let service = WorkspaceService {
                window: None,
                git: &GitCli,
                store: &store,
            };
            let missing =
                std::env::temp_dir().join(format!("ataraxia-gone-{}", uuid::Uuid::new_v4()));
            assert!(service.open_repository(&missing).is_err());
        }

        #[test]
        fn deleted_worktree_falls_back_to_main_worktree_and_default_branch() {
            let (root, _other, store) = setup();
            let linked = root.join(".ataraxia/worktrees/feat-x");
            std::fs::create_dir_all(linked.parent().unwrap()).unwrap();
            git(
                &root,
                &["worktree", "add", "-b", "feat/x", linked.to_str().unwrap()],
            );
            let linked_canon = linked.canonicalize().unwrap();

            let service = WorkspaceService {
                window: None,
                git: &GitCli,
                store: &store,
            };
            let snap = service.open_repository(&root).unwrap();
            let repo_id = snap.repositories[0].id;
            let main_wt = snap
                .worktrees
                .iter()
                .find(|w| crate::app::worktrees::is_main_worktree(&root, &w.path))
                .unwrap()
                .id;
            let linked_wt = snap
                .worktrees
                .iter()
                .find(|w| w.path == linked_canon)
                .unwrap()
                .id;

            let snap = service
                .create_session(
                    repo_id,
                    linked_wt,
                    Some("Chat X".into()),
                    ProviderKind::Fake,
                )
                .unwrap();
            let chat_id = snap.selected_session_id.unwrap();
            assert_eq!(snap.selected_worktree_id, Some(linked_wt));

            // Remove the linked worktree and its branch outside the app.
            git(
                &root,
                &[
                    "worktree",
                    "remove",
                    "--force",
                    linked_canon.to_str().unwrap(),
                ],
            );
            git(&root, &["branch", "-D", "feat/x"]);

            let after = service
                .sync_worktrees(
                    repo_id,
                    &root.canonicalize().unwrap(),
                    "2026-12-21T00:00:00Z",
                )
                .unwrap();
            assert!(after.iter().all(|w| w.id != linked_wt));
            let chat = store.get_session(chat_id).unwrap().expect("chat survives");
            assert_eq!(chat.worktree_id, main_wt);
            let boot = service.bootstrap().unwrap();
            assert_eq!(boot.selected_worktree_id, Some(main_wt));
            let main_after = boot.worktrees.iter().find(|w| w.id == main_wt).unwrap();
            assert_eq!(main_after.branch.as_deref(), Some("main"));
            let _ = std::fs::remove_dir_all(root.parent().unwrap());
        }

        #[test]
        fn switch_session_worktree_isolates_chats_and_blocks_main_for_agents() {
            let (root, _other, store) = setup();
            let wt_a = root.join(".ataraxia/worktrees/a");
            let wt_b = root.join(".ataraxia/worktrees/b");
            std::fs::create_dir_all(wt_a.parent().unwrap()).unwrap();
            git(
                &root,
                &["worktree", "add", "-b", "feat/a", wt_a.to_str().unwrap()],
            );
            git(
                &root,
                &["worktree", "add", "-b", "feat/b", wt_b.to_str().unwrap()],
            );
            let wt_a_canon = wt_a.canonicalize().unwrap();
            let wt_b_canon = wt_b.canonicalize().unwrap();

            let service = WorkspaceService {
                window: None,
                git: &GitCli,
                store: &store,
            };
            let snap = service.open_repository(&root).unwrap();
            let repo_id = snap.repositories[0].id;
            let main_id = snap
                .worktrees
                .iter()
                .find(|w| crate::app::worktrees::is_main_worktree(&root, &w.path))
                .unwrap()
                .id;
            let id_a = snap
                .worktrees
                .iter()
                .find(|w| w.path == wt_a_canon)
                .unwrap()
                .id;
            let id_b = snap
                .worktrees
                .iter()
                .find(|w| w.path == wt_b_canon)
                .unwrap()
                .id;

            let snap1 = service
                .create_session(repo_id, id_a, Some("Chat 1".into()), ProviderKind::Fake)
                .unwrap();
            let chat1 = snap1.selected_session_id.unwrap();
            let snap2 = service
                .create_session(repo_id, id_b, Some("Chat 2".into()), ProviderKind::Fake)
                .unwrap();
            let chat2 = snap2.selected_session_id.unwrap();

            // Agents cannot switch to the main worktree.
            assert!(
                service
                    .switch_session_worktree(chat1, main_id, false)
                    .is_err()
            );
            // Chat 2 cannot steal Chat 1's worktree.
            assert!(service.switch_session_worktree(chat2, id_a, false).is_err());
            // UI can inspect the main worktree without stealing Chat 1's worktree.
            let ui_main = service
                .switch_session_worktree(chat2, main_id, true)
                .unwrap();
            assert_eq!(ui_main.selected_worktree_id, Some(main_id));
            // Now id_b is free, so Chat 1 can switch to it without conflict.
            let moved = service.switch_session_worktree(chat1, id_b, false).unwrap();
            assert_eq!(moved.selected_worktree_id, Some(id_b));
            assert_eq!(store.get_session(chat1).unwrap().unwrap().worktree_id, id_b);
            let _ = std::fs::remove_dir_all(root.parent().unwrap());
        }
    }
}
