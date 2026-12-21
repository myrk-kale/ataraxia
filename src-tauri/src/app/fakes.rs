//! Recording fakes for unit tests.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::domain::ids::{PtySessionId, RepositoryId, SessionId, WorkspaceId, WorktreeId};
use crate::domain::{
    ChatItem, ChatSession, Error, ErrorCode, RepoInfo, Repository, Result, Workspace, Worktree,
    WorktreeInfo,
};
use crate::ports::{FilesProbe, Fs, Git, PtyHost, Store};

#[derive(Debug, Default)]
pub struct FakeGit {
    pub calls: Mutex<Vec<String>>,
    pub repos: Mutex<HashMap<PathBuf, RepoInfo>>,
    pub worktrees: Mutex<HashMap<PathBuf, Vec<WorktreeInfo>>>,
    /// What the files of any worktree look like: the probe and the status stamp.
    pub files: Mutex<(FilesProbe, String)>,
}

impl FakeGit {
    /// How many times the status (the costly look) was read.
    pub fn status_reads(&self) -> usize {
        self.calls
            .lock()
            .expect("fake git lock")
            .iter()
            .filter(|call| call.as_str() == "status_stamp")
            .count()
    }
}

impl FakeGit {
    pub fn with_repo(root: PathBuf, worktrees: Vec<WorktreeInfo>) -> Self {
        let name = root
            .file_name()
            .map(|value| value.to_string_lossy().into_owned())
            .unwrap_or_else(|| root.display().to_string());
        let git = Self::default();
        git.repos.lock().expect("lock").insert(
            root.clone(),
            RepoInfo {
                root: root.clone(),
                name,
            },
        );
        git.worktrees.lock().expect("lock").insert(root, worktrees);
        git
    }
}

impl Git for FakeGit {
    fn discover(&self, path: &Path) -> Result<RepoInfo> {
        self.calls
            .lock()
            .expect("fake git lock")
            .push(format!("discover:{}", path.display()));
        let repos = self.repos.lock().expect("repos");
        repos
            .get(path)
            .cloned()
            .or_else(|| {
                repos.values().find_map(|repo| {
                    if path.starts_with(&repo.root) {
                        Some(repo.clone())
                    } else {
                        None
                    }
                })
            })
            .ok_or_else(|| Error::new(ErrorCode::NotARepo, "not a git repository"))
    }

    fn list_worktrees(&self, repo_root: &Path) -> Result<Vec<WorktreeInfo>> {
        self.calls
            .lock()
            .expect("fake git lock")
            .push(format!("list_worktrees:{}", repo_root.display()));
        self.worktrees
            .lock()
            .expect("worktrees")
            .get(repo_root)
            .cloned()
            .ok_or_else(|| Error::new(ErrorCode::NotARepo, "unknown repository"))
    }

    fn files_probe(&self, _worktree: &Path) -> Result<FilesProbe> {
        Ok(self.files.lock().expect("files").0.clone())
    }

    fn status_stamp(&self, _worktree: &Path) -> Result<String> {
        self.calls
            .lock()
            .expect("fake git lock")
            .push("status_stamp".into());
        Ok(self.files.lock().expect("files").1.clone())
    }
}

#[derive(Debug, Default)]
pub struct FakeFs;

impl Fs for FakeFs {
    fn exists(&self, path: &Path) -> Result<bool> {
        Ok(path.exists())
    }
}

#[derive(Debug, Default)]
pub struct FakeStore {
    pub healthy: bool,
    repositories: Mutex<Vec<Repository>>,
    worktrees: Mutex<Vec<Worktree>>,
    sessions: Mutex<Vec<ChatSession>>,
    workspaces: Mutex<Vec<Workspace>>,
    session_worktrees: Mutex<HashMap<SessionId, Vec<WorktreeId>>>,
    preferences: Mutex<HashMap<String, String>>,
    chat_items: Mutex<HashMap<SessionId, Vec<ChatItem>>>,
    agent_refs: Mutex<HashMap<SessionId, String>>,
    contexts: Mutex<Vec<crate::domain::ContextDoc>>,
}

impl FakeStore {
    pub fn healthy() -> Self {
        Self {
            healthy: true,
            ..Self::default()
        }
    }
}

impl Store for FakeStore {
    fn health_check(&self) -> Result<()> {
        if self.healthy {
            Ok(())
        } else {
            Err(Error::new(ErrorCode::Io, "store unavailable"))
        }
    }

    fn upsert_repository(&self, repo: &Repository) -> Result<()> {
        let mut repos = self.repositories.lock().expect("repos");
        if let Some(existing) = repos.iter_mut().find(|item| item.root == repo.root) {
            existing.name = repo.name.clone();
            existing.updated_at = repo.updated_at.clone();
        } else {
            repos.push(repo.clone());
        }
        Ok(())
    }

    fn list_repositories(&self) -> Result<Vec<Repository>> {
        Ok(self.repositories.lock().expect("repos").clone())
    }

    fn get_repository(&self, id: RepositoryId) -> Result<Option<Repository>> {
        Ok(self
            .repositories
            .lock()
            .expect("repos")
            .iter()
            .find(|item| item.id == id)
            .cloned())
    }

    fn find_repository_by_root(&self, root: &Path) -> Result<Option<Repository>> {
        Ok(self
            .repositories
            .lock()
            .expect("repos")
            .iter()
            .find(|item| item.root == root)
            .cloned())
    }

    fn upsert_worktree(&self, worktree: &Worktree) -> Result<()> {
        let mut worktrees = self.worktrees.lock().expect("worktrees");
        if let Some(existing) = worktrees
            .iter_mut()
            .find(|item| item.repository_id == worktree.repository_id && item.path == worktree.path)
        {
            existing.branch = worktree.branch.clone();
            existing.head = worktree.head.clone();
            existing.updated_at = worktree.updated_at.clone();
        } else {
            worktrees.push(worktree.clone());
        }
        Ok(())
    }

    fn delete_worktree(&self, id: WorktreeId) -> Result<()> {
        self.worktrees
            .lock()
            .expect("worktrees")
            .retain(|item| item.id != id);
        Ok(())
    }

    fn list_worktrees(&self, repository_id: RepositoryId) -> Result<Vec<Worktree>> {
        Ok(self
            .worktrees
            .lock()
            .expect("worktrees")
            .iter()
            .filter(|item| item.repository_id == repository_id)
            .cloned()
            .collect())
    }

    fn get_worktree(&self, id: WorktreeId) -> Result<Option<Worktree>> {
        Ok(self
            .worktrees
            .lock()
            .expect("worktrees")
            .iter()
            .find(|item| item.id == id)
            .cloned())
    }

    fn find_worktree_by_path(
        &self,
        repository_id: RepositoryId,
        path: &Path,
    ) -> Result<Option<Worktree>> {
        Ok(self
            .worktrees
            .lock()
            .expect("worktrees")
            .iter()
            .find(|item| item.repository_id == repository_id && item.path == path)
            .cloned())
    }

    fn upsert_workspace(&self, workspace: &Workspace) -> Result<()> {
        let mut workspaces = self.workspaces.lock().expect("workspaces");
        match workspaces.iter_mut().find(|item| item.id == workspace.id) {
            Some(existing) => *existing = workspace.clone(),
            None => workspaces.push(workspace.clone()),
        }
        Ok(())
    }

    fn list_workspaces(&self) -> Result<Vec<Workspace>> {
        let mut all = self.workspaces.lock().expect("workspaces").clone();
        all.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        Ok(all)
    }

    fn get_workspace(&self, id: WorkspaceId) -> Result<Option<Workspace>> {
        Ok(self
            .workspaces
            .lock()
            .expect("workspaces")
            .iter()
            .find(|item| item.id == id)
            .cloned())
    }

    fn delete_workspace(&self, id: WorkspaceId) -> Result<()> {
        self.workspaces
            .lock()
            .expect("workspaces")
            .retain(|item| item.id != id);
        Ok(())
    }

    fn list_workspace_sessions(&self, workspace_id: WorkspaceId) -> Result<Vec<ChatSession>> {
        Ok(self
            .sessions
            .lock()
            .expect("sessions")
            .iter()
            .filter(|item| {
                item.workspace_id == Some(workspace_id)
                    && item.kind == crate::domain::SessionKind::Chat
            })
            .cloned()
            .collect())
    }

    fn set_session_worktrees(&self, id: SessionId, worktrees: &[WorktreeId]) -> Result<()> {
        self.session_worktrees
            .lock()
            .expect("session worktrees")
            .insert(id, worktrees.to_vec());
        Ok(())
    }

    fn session_worktrees(&self, id: SessionId) -> Result<Vec<WorktreeId>> {
        Ok(self
            .session_worktrees
            .lock()
            .expect("session worktrees")
            .get(&id)
            .cloned()
            .unwrap_or_default())
    }

    fn create_session(&self, session: &ChatSession) -> Result<()> {
        self.sessions
            .lock()
            .expect("sessions")
            .push(session.clone());
        Ok(())
    }

    fn list_sessions(&self, repository_id: RepositoryId) -> Result<Vec<ChatSession>> {
        Ok(self
            .sessions
            .lock()
            .expect("sessions")
            .iter()
            .filter(|item| item.repository_id == repository_id)
            .cloned()
            .collect())
    }

    fn get_session(&self, id: SessionId) -> Result<Option<ChatSession>> {
        Ok(self
            .sessions
            .lock()
            .expect("sessions")
            .iter()
            .find(|item| item.id == id)
            .cloned())
    }

    fn delete_session(&self, id: SessionId) -> Result<()> {
        let mut sessions = self.sessions.lock().expect("sessions");
        let before = sessions.len();
        sessions.retain(|item| item.id != id && item.parent_session_id != Some(id));
        if sessions.len() == before {
            return Err(Error::new(ErrorCode::NotFound, "session not found"));
        }
        Ok(())
    }

    fn touch_session(&self, id: SessionId, opened_at: &str) -> Result<()> {
        let mut sessions = self.sessions.lock().expect("sessions");
        let session = sessions
            .iter_mut()
            .find(|item| item.id == id)
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "session not found"))?;
        session.last_opened_at = Some(opened_at.to_string());
        session.updated_at = opened_at.to_string();
        Ok(())
    }

    fn update_session_worktree(
        &self,
        id: SessionId,
        repository_id: RepositoryId,
        worktree_id: WorktreeId,
        updated_at: &str,
    ) -> Result<()> {
        let mut sessions = self.sessions.lock().expect("sessions");
        let session = sessions
            .iter_mut()
            .find(|item| item.id == id)
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "session not found"))?;
        session.repository_id = repository_id;
        session.worktree_id = worktree_id;
        session.updated_at = updated_at.to_string();
        Ok(())
    }

    fn update_session_title(&self, id: SessionId, title: &str) -> Result<()> {
        let mut sessions = self.sessions.lock().expect("sessions");
        let session = sessions
            .iter_mut()
            .find(|item| item.id == id)
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "session not found"))?;
        session.title = title.to_string();
        Ok(())
    }

    fn update_session_settings(
        &self,
        id: SessionId,
        model: Option<&str>,
        effort: Option<&str>,
        agent: Option<&str>,
        updated_at: &str,
    ) -> Result<()> {
        let mut sessions = self.sessions.lock().expect("sessions");
        let session = sessions
            .iter_mut()
            .find(|item| item.id == id)
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "session not found"))?;
        session.model = model.map(str::to_string);
        session.effort = effort.map(str::to_string);
        session.agent = agent.map(str::to_string);
        session.updated_at = updated_at.to_string();
        Ok(())
    }

    fn set_session_profile(
        &self,
        id: SessionId,
        profile: Option<&str>,
        updated_at: &str,
    ) -> Result<()> {
        let mut sessions = self.sessions.lock().expect("sessions");
        let session = sessions
            .iter_mut()
            .find(|item| item.id == id)
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "session not found"))?;
        session.profile = profile.map(str::to_string);
        session.updated_at = updated_at.to_string();
        Ok(())
    }

    fn session_agent_ref(&self, id: SessionId) -> Result<Option<String>> {
        Ok(self.agent_refs.lock().expect("refs").get(&id).cloned())
    }

    fn set_session_agent_ref(&self, id: SessionId, agent_ref: Option<&str>) -> Result<()> {
        let mut refs = self.agent_refs.lock().expect("refs");
        match agent_ref {
            Some(value) => refs.insert(id, value.to_string()),
            None => refs.remove(&id),
        };
        Ok(())
    }

    fn update_session_provider(
        &self,
        id: SessionId,
        provider: crate::domain::agent::ProviderKind,
        updated_at: &str,
    ) -> Result<()> {
        let mut sessions = self.sessions.lock().expect("sessions");
        let session = sessions
            .iter_mut()
            .find(|item| item.id == id)
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "session not found"))?;
        session.provider = provider;
        self.agent_refs.lock().expect("refs").remove(&id);
        session.model = None;
        session.effort = None;
        session.agent = None;
        session.profile = None;
        session.updated_at = updated_at.to_string();
        Ok(())
    }

    fn update_session_status(
        &self,
        id: SessionId,
        status: crate::domain::SessionStatus,
        updated_at: &str,
    ) -> Result<()> {
        let mut sessions = self.sessions.lock().expect("sessions");
        let session = sessions
            .iter_mut()
            .find(|item| item.id == id)
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "session not found"))?;
        session.status = status;
        session.updated_at = updated_at.to_string();
        Ok(())
    }

    fn replace_chat_items(&self, id: SessionId, items: &[ChatItem]) -> Result<()> {
        self.chat_items
            .lock()
            .expect("chat items")
            .insert(id, items.to_vec());
        Ok(())
    }

    fn list_chat_items(&self, id: SessionId) -> Result<Vec<ChatItem>> {
        Ok(self
            .chat_items
            .lock()
            .expect("chat items")
            .get(&id)
            .cloned()
            .unwrap_or_default())
    }

    fn context_head(
        &self,
        kind: crate::domain::ContextKind,
        workspace: Option<crate::domain::ids::WorkspaceId>,
    ) -> Result<Option<crate::domain::ContextDoc>> {
        Ok(self.context_versions(kind, workspace)?.into_iter().next())
    }

    fn context_versions(
        &self,
        kind: crate::domain::ContextKind,
        workspace: Option<crate::domain::ids::WorkspaceId>,
    ) -> Result<Vec<crate::domain::ContextDoc>> {
        let mut docs: Vec<_> = self
            .contexts
            .lock()
            .expect("contexts")
            .iter()
            .filter(|doc| doc.kind == kind && doc.workspace_id == workspace)
            .cloned()
            .collect();
        docs.sort_by_key(|doc| std::cmp::Reverse(doc.version));
        Ok(docs)
    }

    fn context_write(
        &self,
        kind: crate::domain::ContextKind,
        workspace: Option<crate::domain::ids::WorkspaceId>,
        base_version: i64,
        body: &str,
        by: crate::domain::MemoryAuthor,
        now: &str,
        keep: usize,
    ) -> Result<crate::domain::ContextWrite> {
        let current = self.context_head(kind, workspace)?;
        let version = current.as_ref().map_or(0, |doc| doc.version);
        if version != base_version {
            return Ok(crate::domain::ContextWrite::Stale(current.unwrap_or_else(
                || crate::domain::ContextDoc::empty(kind, workspace),
            )));
        }
        let doc = crate::domain::ContextDoc {
            kind,
            workspace_id: workspace,
            body: body.to_string(),
            version: version + 1,
            updated_at: now.to_string(),
            updated_by: by,
        };
        let mut all = self.contexts.lock().expect("contexts");
        all.push(doc.clone());
        let floor = doc.version - i64::try_from(keep).unwrap_or(i64::MAX);
        all.retain(|item| {
            !(item.kind == kind && item.workspace_id == workspace && item.version <= floor)
        });
        Ok(crate::domain::ContextWrite::Written(doc))
    }

    fn get_preference(&self, key: &str) -> Result<Option<String>> {
        Ok(self.preferences.lock().expect("prefs").get(key).cloned())
    }

    fn set_preference(&self, key: &str, value: &str) -> Result<()> {
        self.preferences
            .lock()
            .expect("prefs")
            .insert(key.to_string(), value.to_string());
        Ok(())
    }
}

#[derive(Debug, Default)]
pub struct FakePty {
    sessions: Mutex<HashMap<(WorkspaceId, WorktreeId, u32), PtySessionId>>,
    writers: Mutex<HashMap<PtySessionId, Vec<u8>>>,
}

impl PtyHost for FakePty {
    fn supported(&self) -> bool {
        true
    }

    fn tabs(&self, workspace: WorkspaceId, worktree: WorktreeId) -> Vec<u32> {
        let mut tabs: Vec<_> = self
            .sessions
            .lock()
            .expect("sessions")
            .keys()
            .filter_map(|&(ws, tree, tab)| (ws == workspace && tree == worktree).then_some(tab))
            .collect();
        tabs.sort_unstable();
        tabs
    }

    fn ensure_session(
        &self,
        req: crate::ports::PtySpawnRequest,
    ) -> Result<crate::ports::PtyEnsureResponse> {
        let mut sessions = self.sessions.lock().expect("sessions");
        let key = (req.workspace_id, req.worktree_id, req.tab);
        if let Some(existing) = sessions.get(&key) {
            return Ok(crate::ports::PtyEnsureResponse {
                sequence: 0,
                session_id: *existing,
                created: false,
                replay: Vec::new(),
            });
        }
        let session_id = PtySessionId::new();
        sessions.insert(key, session_id);
        self.writers
            .lock()
            .expect("writers")
            .insert(session_id, Vec::new());
        Ok(crate::ports::PtyEnsureResponse {
            sequence: 0,
            session_id,
            created: true,
            replay: Vec::new(),
        })
    }

    fn write(&self, id: &PtySessionId, bytes: &[u8]) -> Result<()> {
        let mut writers = self.writers.lock().expect("writers");
        let buf = writers
            .get_mut(id)
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "terminal session not found"))?;
        buf.extend_from_slice(bytes);
        Ok(())
    }

    fn resize(&self, id: &PtySessionId, _cols: u16, _rows: u16) -> Result<()> {
        if self.writers.lock().expect("writers").contains_key(id) {
            Ok(())
        } else {
            Err(Error::new(
                ErrorCode::NotFound,
                "terminal session not found",
            ))
        }
    }

    fn kill(&self, id: &PtySessionId) -> Result<()> {
        let mut writers = self.writers.lock().expect("writers");
        if writers.remove(id).is_none() {
            return Err(Error::new(
                ErrorCode::NotFound,
                "terminal session not found",
            ));
        }
        let mut sessions = self.sessions.lock().expect("sessions");
        sessions.retain(|_, session_id| session_id != id);
        Ok(())
    }
}
