//! Side-effect ports. Application depends on these traits; adapters implement them.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::domain::agent::{
    CapabilityMatrix, ComposerResource, McpProcessInfo, ProviderDescriptor, ProviderKind,
    SessionOptions, SlashCommand,
};
use crate::domain::ids::{
    CheckpointId, PtySessionId, RepositoryId, SessionId, TurnId, WorkspaceId, WorktreeId,
};
use crate::domain::{
    AgentEvent, ChatItem, ChatSession, ChatSnapshot, Error, ErrorCode, ImageUpload,
    PermissionDecision, ProviderUsage, RepoInfo, Repository, Result, SessionKind, SessionStatus,
    Task, TaskPatch, Workspace, Worktree, WorktreeInfo,
};

/// What an agent process needs to reach Ataraxia's local API: the address and its own token.
#[derive(Clone, PartialEq, Eq)]
pub struct ApiAccess {
    pub url: String,
    pub token: String,
}

impl std::fmt::Debug for ApiAccess {
    // The token never reaches a log.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ApiAccess")
            .field("url", &self.url)
            .field("token", &"<redacted>")
            .finish()
    }
}

/// What Ataraxia's contextual evaluator decided for an action.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReviewOutcome {
    /// Safe to run without asking the developer.
    Allow,
    /// Refused by a deny rule or by the classifier, with the reason.
    Block(String),
    /// Needs the developer (an ask rule, no verdict, or reviewer unavailable).
    Ask(String),
}

/// Evaluates an agent action when the harness has no native evaluator for it (Cursor/Grok Build
/// and OpenCode commands outside the sandbox, and external MCP calls for Antigravity, Cursor and
/// OpenCode).
pub trait PermissionReviewer: Send + Sync {
    fn review_action(
        &self,
        session_id: SessionId,
        action: &crate::evaluator::action::Action,
        cwd: Option<&std::path::Path>,
    ) -> ReviewOutcome;
    /// Gets the reviewer helper of a chat ready, so its first request does not pay startup time.
    fn warm(&self, _session_id: SessionId) {}
    /// The chat's agent is gone: the reviewer helper of that chat goes with it.
    fn close(&self, _session_id: SessionId) {}
}

/// What goes in front of a message on its way to a chat's agent: news the agent could not have
/// read for itself (what the other agents on the workbench have done since it last looked).
pub trait PromptPreface: Send + Sync {
    /// The text to put before the message, or `None` for nothing. It is not part of what the
    /// chat shows as the user's message.
    fn preface(&self, session_id: SessionId) -> Option<String>;
}

/// A new git worktree an agent is to work in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorktreeRequest {
    /// Any folder of the worktree to copy: the new one starts from what is checked out there.
    pub source: PathBuf,
    /// Where the new worktree goes. Its parent folder exists and nothing is there yet.
    pub destination: PathBuf,
    /// The branch the new worktree creates and checks out.
    pub branch: String,
    /// A commit, tag or branch to start from; `None` is the commit `source` is on.
    pub start: Option<String>,
    /// Carry the source's uncommitted changes along. Only the developer decides that.
    pub allow_dirty: bool,
}

/// What came of a [`WorktreeRequest`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorktreeMade {
    /// The worktree, as git has it registered.
    pub path: PathBuf,
    /// What the tool said was wrong without failing: files that still name the source path.
    pub warnings: Vec<String>,
    /// Whether the repository's ignored files (dependencies, build output) came along.
    pub copied_ignored: bool,
}

/// Makes the worktrees of the agents that work side by side. The real one is `git parhel`, built
/// into the app: it copies what the repository ignores the cheap way the filesystem allows, so a
/// new worktree can build and test at once.
pub trait Worktrees: Send + Sync {
    fn add(&self, request: &WorktreeRequest) -> Result<WorktreeMade>;
    /// Whether the worktrees it makes carry the repository's ignored files.
    fn copies_ignored(&self) -> bool;
}

/// Hands out the tokens agent processes use against the local API, one per process.
pub trait ApiGateway: Send + Sync {
    /// A fresh token bound to one chat session, read-write or read-only.
    fn issue(&self, session_id: SessionId, write: bool) -> ApiAccess;
    /// Makes a token stop working. Unknown tokens are ignored.
    fn revoke(&self, token: &str);
}

/// Uniform agent surface for Claude / Codex / OpenCode / fakes.
pub trait AgentRuntime: Send + Sync {
    fn providers(&self) -> Vec<ProviderDescriptor>;
    fn capabilities(&self, provider: ProviderKind) -> Result<CapabilityMatrix>;

    fn run_outside_sandbox(
        &self,
        _session: SessionId,
        _command: &str,
        _directory: &Path,
    ) -> Result<serde_json::Value> {
        Err(Error::new(
            ErrorCode::Unsupported,
            "Sandbox command unavailable",
        ))
    }

    /// Ataraxia's own data/config folder, kept unreadable inside sandboxed commands.
    fn config_dir(&self) -> Option<PathBuf> {
        None
    }

    /// Local and remote MCP servers attached to live agent processes.
    fn mcp_processes(&self) -> Result<Vec<McpProcessInfo>> {
        Ok(Vec::new())
    }
    /// Stops a local MCP process only when it is still an identified descendant of its harness.
    fn stop_mcp_process(
        &self,
        _session_id: &SessionId,
        _server_name: &str,
        _pid: u32,
        _process_started_at: u64,
    ) -> Result<()> {
        unsupported("stop_mcp_process")
    }

    /// Repository MCP servers that have not been approved for this repository's current config.
    fn repository_mcp_approval(
        &self,
        _session_id: &SessionId,
    ) -> Result<Option<crate::domain::agent::RepositoryMcpApproval>> {
        Ok(None)
    }
    /// Approves the exact repository MCP config the user reviewed.
    fn trust_repository_mcp(&self, _session_id: &SessionId, _fingerprint: &str) -> Result<()> {
        unsupported("trust_repository_mcp")
    }
    fn start_session(&self, session: &ChatSession) -> Result<()>;
    fn prompt(&self, session_id: &SessionId, text: &str) -> Result<TurnId>;
    /// A message from the app that the agent gets as any other and the chat does not show.
    fn prompt_hidden(&self, session_id: &SessionId, text: &str) -> Result<TurnId>;
    /// A message with pictures. Runtimes that cannot take them refuse.
    fn prompt_with_images(
        &self,
        session_id: &SessionId,
        text: &str,
        images: Vec<ImageUpload>,
    ) -> Result<TurnId> {
        if images.is_empty() {
            self.prompt(session_id, text)
        } else {
            Err(Error::new(
                ErrorCode::Invalid,
                "this agent cannot take images",
            ))
        }
    }
    /// An attached picture as a `data:` URL, for showing it.
    fn attachment(&self, session_id: &SessionId, id: &str) -> Result<String> {
        let _ = (session_id, id);
        Err(Error::new(ErrorCode::NotFound, "image not found"))
    }
    /// Where each provider's limits stand, as far as the providers have said.
    fn usage(&self) -> Vec<ProviderUsage> {
        Vec::new()
    }
    /// A chat is being deleted: whatever the runtime keeps for it goes too.
    fn forget_session(&self, session_id: &SessionId) {
        let _ = session_id;
    }
    fn cancel(&self, session_id: &SessionId, turn_id: Option<&TurnId>) -> Result<()>;
    fn cancel_permission(
        &self,
        _session_id: &SessionId,
        _request_id: crate::domain::PermissionRequestId,
    ) -> Result<()> {
        unsupported("cancel_permission")
    }
    fn resolve_permission(
        &self,
        session_id: &SessionId,
        decision: PermissionDecision,
    ) -> Result<()>;
    fn ask_user(
        &self,
        _session_id: SessionId,
        _question: crate::domain::PermissionQuestion,
    ) -> Result<Option<String>> {
        unsupported("ask_user")
    }
    fn snapshot(&self, session_id: &SessionId) -> Result<ChatSnapshot>;
    /// Whether the agent is at work. Cheaper than a snapshot where the runtime can tell.
    fn status(&self, session_id: &SessionId) -> Result<SessionStatus> {
        Ok(self.snapshot(session_id)?.status)
    }
    /// The chats whose model has been reasoning for longer than `longer_than` without saying or
    /// doing anything else. Each is reported once for the stretch it is in.
    fn stuck_thinking(&self, longer_than: std::time::Duration) -> Vec<SessionId> {
        let _ = longer_than;
        Vec::new()
    }
    /// The status of every agent process that is alive, helpers included.
    fn live_statuses(&self) -> Vec<SessionStatus> {
        Vec::new()
    }
    /// Whether any live agent left a command, watch or subagent running in the background (the
    /// "Waiting on" chips). The agent is `Ready` meanwhile, but it will come back when one ends.
    fn has_background_work(&self) -> bool {
        false
    }
    /// Stores a new model/effort for the chat and applies it. Providers that cannot switch on a
    /// live process restart the session (the transcript stays, the agent starts fresh).
    fn configure_session(
        &self,
        session_id: &SessionId,
        model: Option<String>,
        effort: Option<String>,
        agent: Option<String>,
    ) -> Result<ChatSession>;
    /// Chooses the profile (account) a chat starts its harness with (`None`: the default way). A
    /// running process is replaced by one under the new profile at the next message.
    fn set_profile(
        &self,
        _session_id: &SessionId,
        _profile: Option<String>,
    ) -> Result<ChatSession> {
        Err(Error::new(
            ErrorCode::Unsupported,
            "this runtime does not start harnesses under a profile",
        ))
    }
    /// Moves a chat to another harness. The transcript stays; the agent starts fresh.
    fn switch_provider(
        &self,
        session_id: &SessionId,
        provider: ProviderKind,
    ) -> Result<ChatSession>;
    /// Sends a message to one of the chat's subagents (shown in its own conversation).
    fn message_subagent(&self, session_id: &SessionId, subagent_id: &str, text: &str)
    -> Result<()>;
    /// Makes `child` (a BTW conversation) a subagent of `parent`: it is listed among the chat's
    /// subagents with its own conversation, which follows the child's events from now on. Runtimes
    /// without subagent lists leave this as it is.
    fn link_subagent(
        &self,
        child: &SessionId,
        parent: &SessionId,
        title: &str,
        question: &str,
    ) -> Result<()> {
        let _ = (child, parent, title, question);
        Ok(())
    }
    /// Ends the live agent process of a session, keeping its saved transcript.
    fn stop_session(&self, session_id: &SessionId);
    /// Models, efforts and agents the live session offers.
    fn session_options(&self, session_id: &SessionId) -> Result<SessionOptions>;
    /// The commands and skills the live session's harness runs from a `/name` message.
    fn session_commands(&self, session_id: &SessionId) -> Result<Vec<SlashCommand>> {
        let _ = session_id;
        Ok(Vec::new())
    }
    fn mcp_composer_items(&self, _session: SessionId, _mentions: bool) -> Vec<ComposerResource> {
        Vec::new()
    }

    /// Provider commands, Ataraxia skills and MCP servers available to the chat composer.
    fn session_composer_resources(&self, session_id: &SessionId) -> Result<Vec<ComposerResource>> {
        let _ = session_id;
        Ok(Vec::new())
    }
}

/// Outbound channel for agent events (Tauri `emit` in production, a recorder in tests).
pub trait EventSink: Send + Sync {
    fn emit_agent(&self, event: AgentEvent);
}

fn unsupported<T>(what: &str) -> Result<T> {
    Err(crate::domain::Error::new(
        crate::domain::ErrorCode::Unsupported,
        format!("{what} is not supported by this adapter"),
    ))
}

/// Outbound channel for derived-work changes (Tauri `emit` in production).
pub trait InsightSink: Send + Sync {
    fn emit_insight(&self, event: crate::domain::InsightEvent);
}

/// Everything the engine persists, behind one handle.
/// One learned step of the autocomplete: `(context, word, count)`.
pub type GramRow = (String, String, i64);

pub trait Database: Store + InsightStore {}
impl<T: Store + InsightStore> Database for T {}

/// Structure of source code, so changes can be attributed to functions and classes.
pub trait Syntax: Send + Sync {
    /// Name of the language when the file is one this parser knows.
    fn language_of(&self, path: &str) -> Option<&'static str>;
    /// Symbols of a file, outermost first; `None` for languages without a grammar.
    fn symbols(&self, path: &str, text: &str) -> Option<Vec<crate::domain::Symbol>>;

    fn code_structure(&self, path: &str, text: &str) -> Option<CodeStructure> {
        Some(CodeStructure {
            symbols: self.symbols(path, text)?,
            references: Vec::new(),
        })
    }

    /// Runs linter rules over files. `linters` are the files of `.agents/linters` (path and
    /// YAML, ast-grep's rule format, several rules apart by `---`), `files` the files to check
    /// (path relative to the repository and text). The findings come without a repository.
    fn run_linters(
        &self,
        _linters: &[(String, String)],
        _files: &[(String, String)],
    ) -> crate::domain::LinterRun {
        crate::domain::LinterRun::default()
    }
}

pub struct CodeStructure {
    pub symbols: Vec<crate::domain::Symbol>,
    pub references: Vec<CodeReference>,
}

pub struct CodeReference {
    pub kind: &'static str,
    pub target: String,
    pub line: u32,
    pub owner: Option<usize>,
}

/// See [`Git::files_probe`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FilesProbe {
    /// `HEAD` as written, and the commit it resolves to when that can be told from the files.
    pub head: String,
    /// Size and modification time of the index.
    pub index: String,
}

pub trait Git: Send + Sync {
    fn discover(&self, path: &Path) -> Result<RepoInfo>;

    /// Makes `path` a repository (`git init`) and says where it is. An error means the folder
    /// stays as it was: git is not installed, or the folder cannot be written.
    fn init(&self, _path: &Path) -> Result<RepoInfo> {
        unsupported("init")
    }

    fn list_worktrees(&self, repo_root: &Path) -> Result<Vec<WorktreeInfo>>;

    /// What `HEAD` says right now (`ref: refs/heads/main`, or a commit id when detached), read
    /// without running git, so it is cheap enough to ask every second.
    fn head_marker(&self, _worktree: &Path) -> Result<String> {
        unsupported("head_marker")
    }

    /// What `HEAD` and the index look like right now, read without running git: the commit
    /// `HEAD` resolves to, and the size and time of the index file. Cheap enough to ask every
    /// second.
    fn files_probe(&self, _worktree: &Path) -> Result<FilesProbe> {
        unsupported("files_probe")
    }

    /// A fingerprint of the files of a worktree as git sees them: its `status` (tracked changes
    /// and untracked files) together with the size and time of every file listed. It costs one
    /// git process, so it is asked when the probe moved and now and then.
    fn status_stamp(&self, _worktree: &Path) -> Result<String> {
        unsupported("status_stamp")
    }

    /// Every local branch, newest first, with where each one is checked out.
    fn list_branches(&self, _worktree: &Path) -> Result<Vec<crate::domain::BranchInfo>> {
        unsupported("list_branches")
    }

    /// Branches of the remotes as last fetched (`origin/feature`), without the `HEAD` pointers.
    fn list_remote_branches(&self, _worktree: &Path) -> Result<Vec<String>> {
        unsupported("list_remote_branches")
    }

    /// Every URL each remote fetches from or pushes to, as `(remote, url)` pairs.
    fn remote_urls(&self, _worktree: &Path) -> Result<Vec<(String, String)>> {
        unsupported("remote_urls")
    }

    /// Brings the branches of every remote up to date. Never asks for a password: one that is
    /// needed is an error.
    fn fetch(&self, _worktree: &Path) -> Result<()> {
        unsupported("fetch")
    }

    /// The repository's default branch (`main`, `master`, or the first local branch).
    fn default_branch(&self, worktree: &Path) -> Option<String> {
        let branches = self.list_branches(worktree).ok()?;
        for preferred in ["main", "master"] {
            if branches.iter().any(|b| b.name == preferred) {
                return Some(preferred.to_string());
            }
        }
        branches.into_iter().next().map(|b| b.name)
    }

    /// Open an existing branch, or create one at start, in a separate checkout.
    fn branch_worktree(
        &self,
        _source: &Path,
        _name: &str,
        _start: Option<&str>,
    ) -> Result<PathBuf> {
        unsupported("branch_worktree")
    }

    /// Makes a branch `name` that starts at `start` (a branch, remote branch, tag or commit) and
    /// checks it out in `worktree`. Never forced.
    fn create_branch(&self, _worktree: &Path, _name: &str, _start: &str) -> Result<()> {
        unsupported("create_branch")
    }

    /// Checks a local branch out in `worktree`. Never forced: a dirty tree that would be
    /// overwritten, or a branch another worktree holds, is an error carrying git's own words.
    fn switch_branch(&self, _worktree: &Path, _name: &str) -> Result<()> {
        unsupported("switch_branch")
    }

    /// Commit id `HEAD` points at.
    fn head_rev(&self, _worktree: &Path) -> Result<String> {
        unsupported("head_rev")
    }

    /// Whether everything in `ancestor` (a branch, tag or commit) is in the history of `rev`: a
    /// branch that was merged into `rev` is, and so is one that never got a commit of its own.
    fn is_ancestor(&self, _worktree: &Path, _ancestor: &str, _rev: &str) -> Result<bool> {
        unsupported("is_ancestor")
    }

    /// Whether the worktree has nothing to commit: no change to a tracked file and no file git
    /// does not know of yet. Files `.gitignore` leaves out do not count.
    fn is_clean(&self, _worktree: &Path) -> Result<bool> {
        unsupported("is_clean")
    }

    /// Removes the linked worktree at `path` of the repository `worktree` belongs to, with its
    /// folder. Never forced: git refuses one with changes, and says so.
    fn remove_worktree(&self, _worktree: &Path, _path: &Path) -> Result<()> {
        unsupported("remove_worktree")
    }

    /// Deletes a local branch that is merged. Never forced: git refuses one that is not.
    fn delete_merged_branch(&self, _worktree: &Path, _name: &str) -> Result<()> {
        unsupported("delete_merged_branch")
    }

    /// Records the working tree (tracked and untracked, ignoring `.gitignore`d files) as a
    /// commit without touching the index, the branch or the files. The commit is kept alive
    /// under `refs/ataraxia/<keep>`.
    fn snapshot(&self, _worktree: &Path, _keep: &str) -> Result<String> {
        unsupported("snapshot")
    }

    /// Tree id of a revision, so two snapshots can be compared for equality.
    fn tree_id(&self, _worktree: &Path, _rev: &str) -> Result<String> {
        unsupported("tree_id")
    }

    fn changed_files(
        &self,
        _worktree: &Path,
        _base: &str,
        _head: &str,
    ) -> Result<Vec<crate::domain::ChangedFile>> {
        unsupported("changed_files")
    }

    /// Text of `path` at `rev`; `None` when it does not exist there or is binary.
    fn file_at(&self, _worktree: &Path, _rev: &str, _path: &str) -> Result<Option<String>> {
        unsupported("file_at")
    }

    /// Unified diff of one file between two revisions.
    fn diff_file(&self, _worktree: &Path, _base: &str, _head: &str, _path: &str) -> Result<String> {
        unsupported("diff_file")
    }

    /// Commit a user-typed revision (branch, tag, sha, `HEAD~2`...) points at.
    fn resolve_rev(&self, _worktree: &Path, _spec: &str) -> Result<String> {
        unsupported("resolve_rev")
    }

    fn merge_base(&self, _worktree: &Path, _a: &str, _b: &str) -> Result<String> {
        unsupported("merge_base")
    }

    /// Branches, tags and recent commits the diff can be taken against.
    fn list_refs(&self, _worktree: &Path) -> Result<crate::domain::GitRefs> {
        unsupported("list_refs")
    }

    /// One commit by branch, tag, abbreviated or full id.
    fn commit_info(&self, _worktree: &Path, _rev: &str) -> Result<crate::domain::CommitInfo> {
        unsupported("commit_info")
    }

    /// The newest commits that touched any of `paths`.
    fn commits_touching(
        &self,
        _worktree: &Path,
        _paths: &[String],
        _limit: usize,
    ) -> Result<Vec<crate::domain::CommitInfo>> {
        unsupported("commits_touching")
    }

    /// Where the change is in a file: the blocks of a zero-context diff.
    fn changed_ranges(
        &self,
        _worktree: &Path,
        _base: &str,
        _head: &str,
        _paths: &[String],
    ) -> Result<Vec<crate::domain::Hunk>> {
        unsupported("changed_ranges")
    }

    /// Files at `rev` that mention `name` as a whole word.
    fn files_mentioning(&self, _worktree: &Path, _rev: &str, _name: &str) -> Result<Vec<String>> {
        unsupported("files_mentioning")
    }

    /// Every file git knows about plus untracked ones that are not ignored, relative paths.
    fn list_files(&self, _worktree: &Path) -> Result<Vec<String>> {
        unsupported("list_files")
    }

    /// The hidden files (a name that starts with a dot, `.env` say) that git leaves out of
    /// `list_files` because they are ignored. Only files: an ignored folder (`.venv`) is not walked.
    fn list_ignored_hidden_files(&self, _worktree: &Path) -> Result<Vec<String>> {
        Ok(Vec::new())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileContent {
    pub path: String,
    pub text: String,
    pub binary: bool,
    pub too_large: bool,
    pub size: u64,
    /// Modification time in milliseconds; the guard for [`Fs::write_text`].
    pub mtime_ms: i64,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum ProjectFileAction {
    CreateFile { path: String },
    CreateFolder { path: String },
    Move { path: String, to: String },
    Trash { path: String },
}

pub trait Fs: Send + Sync {
    fn exists(&self, path: &Path) -> Result<bool>;

    fn project_paths(&self, _root: &Path, _files: Vec<String>) -> Result<Vec<String>> {
        unsupported("project_paths")
    }

    fn change_project_file(&self, _root: &Path, _action: ProjectFileAction) -> Result<()> {
        unsupported("change_project_file")
    }

    /// Reads a file inside `root`; paths that escape it are refused.
    fn read_text(&self, _root: &Path, _relative: &str) -> Result<FileContent> {
        unsupported("read_text")
    }

    /// Writes a file inside `root`. When `expected_mtime_ms` is set and the file changed since,
    /// nothing is written and a `Conflict` error is returned. Returns the new mtime.
    fn write_text(
        &self,
        _root: &Path,
        _relative: &str,
        _text: &str,
        _expected_mtime_ms: Option<i64>,
    ) -> Result<i64> {
        unsupported("write_text")
    }
}

pub trait Store: Send + Sync {
    fn health_check(&self) -> Result<()>;

    fn upsert_repository(&self, repo: &Repository) -> Result<()>;
    fn list_repositories(&self) -> Result<Vec<Repository>>;
    fn get_repository(&self, id: RepositoryId) -> Result<Option<Repository>>;
    fn find_repository_by_root(&self, root: &Path) -> Result<Option<Repository>>;

    fn upsert_worktree(&self, worktree: &Worktree) -> Result<()>;
    /// Forgets a worktree that is gone from the disk. The chats made in it go with it, so the
    /// caller deletes the ones it means to keep nowhere near it.
    fn delete_worktree(&self, id: WorktreeId) -> Result<()>;
    fn list_worktrees(&self, repository_id: RepositoryId) -> Result<Vec<Worktree>>;
    fn get_worktree(&self, id: WorktreeId) -> Result<Option<Worktree>>;
    fn find_worktree_by_path(
        &self,
        repository_id: RepositoryId,
        path: &Path,
    ) -> Result<Option<Worktree>>;

    fn upsert_workspace(&self, workspace: &Workspace) -> Result<()>;
    /// Every workspace, most recently changed first, each with its members in order.
    fn list_workspaces(&self) -> Result<Vec<Workspace>>;
    fn get_workspace(&self, id: WorkspaceId) -> Result<Option<Workspace>>;
    /// Removes the workspace and its membership. Chats are never deleted with it: the caller
    /// refuses to delete a workspace that still has some.
    fn delete_workspace(&self, id: WorkspaceId) -> Result<()>;
    /// The user's chats of a workspace, most recently opened first.
    fn list_workspace_sessions(&self, workspace_id: WorkspaceId) -> Result<Vec<ChatSession>>;
    /// Remembers the worktrees a chat sees besides its own.
    fn set_session_worktrees(&self, id: SessionId, worktrees: &[WorktreeId]) -> Result<()>;
    fn session_worktrees(&self, id: SessionId) -> Result<Vec<WorktreeId>>;

    fn create_session(&self, session: &ChatSession) -> Result<()>;
    fn list_sessions(&self, repository_id: RepositoryId) -> Result<Vec<ChatSession>>;
    fn get_session(&self, id: SessionId) -> Result<Option<ChatSession>>;
    fn touch_session(&self, id: SessionId, opened_at: &str) -> Result<()>;
    /// Moves a chat to another worktree (and repository when switching across workspace members).
    fn update_session_worktree(
        &self,
        id: SessionId,
        repository_id: RepositoryId,
        worktree_id: WorktreeId,
        updated_at: &str,
    ) -> Result<()>;
    /// Renames a chat.
    fn update_session_title(&self, id: SessionId, title: &str) -> Result<()>;
    /// Removes a chat with its messages, subagents, checkpoints, decisions, diagrams and the
    /// helper sessions under it. The code and git are untouched.
    fn delete_session(&self, id: SessionId) -> Result<()>;
    fn update_session_status(
        &self,
        id: SessionId,
        status: SessionStatus,
        updated_at: &str,
    ) -> Result<()>;
    fn update_session_settings(
        &self,
        id: SessionId,
        model: Option<&str>,
        effort: Option<&str>,
        agent: Option<&str>,
        updated_at: &str,
    ) -> Result<()>;
    /// Chooses the launch profile of a chat (`None`: the default way).
    fn set_session_profile(
        &self,
        _id: SessionId,
        _profile: Option<&str>,
        _updated_at: &str,
    ) -> Result<()> {
        Err(Error::new(
            ErrorCode::Unsupported,
            "this store cannot keep a profile for a chat",
        ))
    }
    /// Changes what a hidden session is for (a read-only BTW becomes a delegated change).
    fn update_session_kind(&self, _id: SessionId, _kind: SessionKind, _now: &str) -> Result<()> {
        Err(Error::new(
            ErrorCode::Unsupported,
            "this store cannot change what a session is for",
        ))
    }
    /// The harness's own id of the conversation this chat keeps, if it has one to pick up.
    fn session_agent_ref(&self, id: SessionId) -> Result<Option<String>>;
    /// Remembers that conversation; `None` makes the next start begin a new one.
    fn set_session_agent_ref(&self, id: SessionId, agent_ref: Option<&str>) -> Result<()>;
    /// Changes the harness of a chat; model, effort and agent reset with it, and so does the
    /// conversation it kept.
    fn update_session_provider(
        &self,
        id: SessionId,
        provider: ProviderKind,
        updated_at: &str,
    ) -> Result<()>;

    /// Replaces the stored transcript of a session.
    fn replace_chat_items(&self, id: SessionId, items: &[ChatItem]) -> Result<()>;
    fn list_chat_items(&self, id: SessionId) -> Result<Vec<ChatItem>>;

    fn get_preference(&self, key: &str) -> Result<Option<String>>;
    fn set_preference(&self, key: &str, value: &str) -> Result<()>;

    /// What the autocomplete learned in `scope`, as `(context, word, count)`.
    fn autocomplete_load(&self, _scope: &str) -> Result<Vec<GramRow>> {
        Ok(Vec::new())
    }
    /// Adds `count` to each `(context, word)` of `scope`, `now` being seconds since the epoch.
    fn autocomplete_add(&self, _scope: &str, _rows: &[GramRow], _now: i64) -> Result<()> {
        Ok(())
    }
    /// Keeps the `keep` most used and most recent rows of `scope` and drops the rest.
    fn autocomplete_prune(&self, _scope: &str, _keep: usize) -> Result<()> {
        Ok(())
    }
    /// Forgets one scope, or all of them.
    fn autocomplete_clear(&self, _scope: Option<&str>) -> Result<()> {
        Ok(())
    }

    /// The developer's tasks, newest first.
    fn tasks_list(&self) -> Result<Vec<Task>> {
        Ok(Vec::new())
    }
    fn task_get(&self, _number: i64) -> Result<Option<Task>> {
        Ok(None)
    }
    /// Adds a task with the next number; the title is already clean.
    fn task_create(&self, _title: &str, _now: &str) -> Result<Task> {
        Err(Error::new(
            ErrorCode::Invalid,
            "tasks are not available here",
        ))
    }
    /// Applies a patch with clean values; `None` when no task has that number.
    fn task_update(&self, _number: i64, _patch: &TaskPatch, _now: &str) -> Result<Option<Task>> {
        Ok(None)
    }
    fn task_delete(&self, _number: i64) -> Result<()> {
        Ok(())
    }

    /// Every memory, the most recently changed first.
    fn memories_all(&self) -> Result<Vec<crate::domain::Memory>> {
        Ok(Vec::new())
    }
    fn memory_links_all(&self) -> Result<Vec<crate::domain::MemoryLink>> {
        Ok(Vec::new())
    }
    fn memory_get(&self, _id: &str) -> Result<Option<crate::domain::Memory>> {
        Ok(None)
    }
    /// Inserts a memory, or replaces the one with the same id. The values are already clean.
    fn memory_put(&self, _memory: &crate::domain::Memory) -> Result<()> {
        Err(Error::new(
            ErrorCode::Invalid,
            "memories are not available here",
        ))
    }
    /// Deletes a memory with its links; `false` when there was none.
    fn memory_remove(&self, _id: &str) -> Result<bool> {
        Ok(false)
    }
    /// Adds a link; one that already exists is left as it is.
    fn memory_link_put(&self, _link: &crate::domain::MemoryLink) -> Result<()> {
        Err(Error::new(
            ErrorCode::Invalid,
            "memories are not available here",
        ))
    }
    fn memory_link_remove(
        &self,
        _from: &str,
        _to: &str,
        _relation: crate::domain::Relation,
    ) -> Result<bool> {
        Ok(false)
    }
    /// Replaces `into` with the given text, hands the links of the `absorbed` memories to it
    /// (dropping the ones that would point at itself or repeat) and deletes them: all or nothing.
    fn memory_merge(&self, _into: &crate::domain::Memory, _absorbed: &[String]) -> Result<()> {
        Err(Error::new(
            ErrorCode::Invalid,
            "memories are not available here",
        ))
    }

    /// The current version of a contextual document; `None` when nobody has written it.
    fn context_head(
        &self,
        _kind: crate::domain::ContextKind,
        _workspace: Option<crate::domain::ids::WorkspaceId>,
    ) -> Result<Option<crate::domain::ContextDoc>> {
        Ok(None)
    }
    /// The kept versions of a contextual document, the newest first.
    fn context_versions(
        &self,
        _kind: crate::domain::ContextKind,
        _workspace: Option<crate::domain::ids::WorkspaceId>,
    ) -> Result<Vec<crate::domain::ContextDoc>> {
        Ok(Vec::new())
    }
    /// Writes the next version of a contextual document if it is still at `base_version` (0 when
    /// nobody has written it), otherwise answers with the current one and writes nothing. Only the
    /// latest `keep` versions stay. The check and the write are one step.
    #[allow(clippy::too_many_arguments)]
    fn context_write(
        &self,
        _kind: crate::domain::ContextKind,
        _workspace: Option<crate::domain::ids::WorkspaceId>,
        _base_version: i64,
        _body: &str,
        _by: crate::domain::MemoryAuthor,
        _now: &str,
        _keep: usize,
    ) -> Result<crate::domain::ContextWrite> {
        Err(Error::new(
            ErrorCode::Invalid,
            "memories are not available here",
        ))
    }

    // ---- the workbench

    fn workbench_crew(
        &self,
        _id: crate::domain::ids::CrewId,
    ) -> Result<Option<crate::domain::Crew>> {
        Ok(None)
    }
    /// The runs of a workspace, the newest first.
    fn workbench_crews(&self, _workspace: WorkspaceId) -> Result<Vec<crate::domain::Crew>> {
        Ok(Vec::new())
    }
    /// Starts a run, or replaces what is stored about it (its goal, when it ended).
    fn workbench_crew_put(&self, _crew: &crate::domain::Crew) -> Result<()> {
        Err(Error::new(
            ErrorCode::Invalid,
            "the workbench is not available here",
        ))
    }
    fn workbench_member(
        &self,
        _session: SessionId,
    ) -> Result<Option<crate::domain::WorkbenchMember>> {
        Ok(None)
    }
    /// The chats of a run, in the order they joined.
    fn workbench_members(
        &self,
        _crew: crate::domain::ids::CrewId,
    ) -> Result<Vec<crate::domain::WorkbenchMember>> {
        Ok(Vec::new())
    }
    /// Puts a chat on a run, or replaces what is stored about it.
    fn workbench_member_put(&self, _member: &crate::domain::WorkbenchMember) -> Result<()> {
        Err(Error::new(
            ErrorCode::Invalid,
            "the workbench is not available here",
        ))
    }
    fn workbench_member_remove(&self, _session: SessionId) -> Result<bool> {
        Ok(false)
    }
    /// What the agent of a member has been handed: the newest entry, when, and whether it has
    /// been told how the run works.
    fn workbench_member_progress(
        &self,
        _session: SessionId,
        _cursor: i64,
        _seen_at: &str,
        _briefed: bool,
    ) -> Result<()> {
        Ok(())
    }
    /// Stores an entry and answers with it as stored, its place in the order filled in.
    fn workbench_entry_add(
        &self,
        _entry: &crate::domain::WorkbenchEntry,
    ) -> Result<crate::domain::WorkbenchEntry> {
        Err(Error::new(
            ErrorCode::Invalid,
            "the workbench is not available here",
        ))
    }
    fn workbench_entry(&self, _id: &str) -> Result<Option<crate::domain::WorkbenchEntry>> {
        Ok(None)
    }
    /// The entries of a run, oldest first (the newest few thousand).
    fn workbench_entries(
        &self,
        _crew: crate::domain::ids::CrewId,
    ) -> Result<Vec<crate::domain::WorkbenchEntry>> {
        Ok(Vec::new())
    }
    /// Removes the entries of a run, except the ones whose ids are in `keep`. Returns how many went.
    fn workbench_entries_remove(
        &self,
        _crew: crate::domain::ids::CrewId,
        _keep: &[String],
    ) -> Result<usize> {
        Err(Error::new(
            ErrorCode::Invalid,
            "the workbench is not available here",
        ))
    }
    /// Changes what can change of an entry: its state, who it is for, when it was updated.
    fn workbench_entry_update(&self, _entry: &crate::domain::WorkbenchEntry) -> Result<()> {
        Err(Error::new(
            ErrorCode::Invalid,
            "the workbench is not available here",
        ))
    }
}

/// Persistence of everything derived from an agent's work.
pub trait InsightStore: Send + Sync {
    fn create_checkpoint(&self, checkpoint: &crate::domain::Checkpoint) -> Result<()>;
    fn update_checkpoint_status(
        &self,
        id: CheckpointId,
        status: crate::domain::ArtifactStatus,
    ) -> Result<()>;
    fn get_checkpoint(&self, id: CheckpointId) -> Result<Option<crate::domain::Checkpoint>>;
    /// Oldest first.
    fn list_checkpoints(&self, session_id: SessionId) -> Result<Vec<crate::domain::Checkpoint>>;
    /// Deletes every checkpoint of a chat, and with them everything that hangs off one: review
    /// queues, decisions and their threads, diagrams, marks, comments and set priorities.
    fn delete_session_checkpoints(&self, session_id: SessionId) -> Result<()>;
    fn latest_checkpoint(&self, session_id: SessionId)
    -> Result<Option<crate::domain::Checkpoint>>;

    /// Inserts the artifact, or returns the one that already exists for the same
    /// (checkpoint, kind, dedupe key); the bool tells whether it was created now.
    fn ensure_artifact(
        &self,
        artifact: &crate::domain::Artifact,
    ) -> Result<(crate::domain::Artifact, bool)>;
    fn update_artifact(
        &self,
        id: crate::domain::ArtifactId,
        status: crate::domain::ArtifactStatus,
        content: Option<&serde_json::Value>,
        provenance: Option<&serde_json::Value>,
        error: Option<&str>,
        updated_at: &str,
    ) -> Result<()>;
    fn get_artifact(
        &self,
        id: crate::domain::ArtifactId,
    ) -> Result<Option<crate::domain::Artifact>>;
    fn list_artifacts(
        &self,
        session_id: SessionId,
        kind: Option<crate::domain::ArtifactKind>,
    ) -> Result<Vec<crate::domain::Artifact>>;
    /// Artifacts a previous run left `queued` or `running` (the app closed meanwhile).
    fn interrupted_artifacts(&self) -> Result<Vec<crate::domain::Artifact>>;

    fn insert_decision(&self, decision: &crate::domain::Decision) -> Result<()>;
    fn update_decision(&self, decision: &crate::domain::Decision, reason: &str) -> Result<()>;
    fn get_decision(
        &self,
        id: crate::domain::DecisionId,
    ) -> Result<Option<crate::domain::Decision>>;
    fn list_decisions(&self, session_id: SessionId) -> Result<Vec<crate::domain::Decision>>;
    fn set_unit_priority(&self, priority: &crate::domain::UnitPriority) -> Result<()>;
    fn clear_unit_priority(
        &self,
        checkpoint_id: crate::domain::ids::CheckpointId,
        path: &str,
        name: &str,
    ) -> Result<()>;
    fn list_unit_priorities(
        &self,
        checkpoint_id: crate::domain::ids::CheckpointId,
    ) -> Result<Vec<crate::domain::UnitPriority>>;
    fn add_decision_commit(&self, commit: &crate::domain::DecisionCommit) -> Result<()>;
    fn remove_decision_commit(&self, id: crate::domain::DecisionId, rev: &str) -> Result<()>;
    fn list_decision_commits(
        &self,
        id: crate::domain::DecisionId,
    ) -> Result<Vec<crate::domain::DecisionCommit>>;
    fn decision_revisions(
        &self,
        id: crate::domain::DecisionId,
    ) -> Result<Vec<crate::domain::DecisionRevision>>;
    fn add_decision_message(&self, message: &crate::domain::DecisionMessage) -> Result<()>;
    fn list_decision_messages(
        &self,
        id: crate::domain::DecisionId,
    ) -> Result<Vec<crate::domain::DecisionMessage>>;

    fn set_review_mark(&self, mark: &crate::domain::ReviewMark) -> Result<()>;
    fn list_review_marks(&self, id: CheckpointId) -> Result<Vec<crate::domain::ReviewMark>>;
    fn add_review_comment(&self, comment: &crate::domain::ReviewComment) -> Result<()>;
    fn list_review_comments(&self, id: CheckpointId) -> Result<Vec<crate::domain::ReviewComment>>;

    fn insert_btw_task(&self, task: &crate::domain::BtwTask) -> Result<()>;
    fn update_btw_task(
        &self,
        id: crate::domain::BtwTaskId,
        status: crate::domain::ArtifactStatus,
        summary: Option<&str>,
        returned_at: Option<&str>,
        updated_at: &str,
    ) -> Result<()>;
    fn get_btw_task(&self, id: crate::domain::BtwTaskId) -> Result<Option<crate::domain::BtwTask>>;
    fn btw_task_for_session(&self, session_id: SessionId)
    -> Result<Option<crate::domain::BtwTask>>;
    fn list_btw_tasks(&self, parent: SessionId) -> Result<Vec<crate::domain::BtwTask>>;

    /// Hidden child sessions of a chat, newest first.
    fn list_child_sessions(&self, parent: SessionId) -> Result<Vec<crate::domain::ChatSession>>;
    fn replace_subagents(
        &self,
        session_id: SessionId,
        records: &[crate::domain::SubagentRecord],
    ) -> Result<()>;
    fn list_subagents(&self, session_id: SessionId) -> Result<Vec<crate::domain::SubagentRecord>>;

    fn audit_api(
        &self,
        at: &str,
        tool: &str,
        scope: Option<&str>,
        write: bool,
        ok: bool,
        detail: &str,
    ) -> Result<()>;
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PtySpawnRequest {
    pub tab: u32,
    pub workspace_id: WorkspaceId,
    pub worktree_id: WorktreeId,
    pub cwd: PathBuf,
    pub cols: u16,
    pub rows: u16,
    /// The terminal is the workspace's: its shell runs in the workspace sandbox.
    pub sandbox: WorkspaceSandbox,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PtyEnsureResponse {
    pub sequence: u64,
    pub session_id: PtySessionId,
    pub created: bool,
    #[serde(with = "base64_bytes")]
    pub replay: Vec<u8>,
}

mod base64_bytes {
    use base64::Engine as _;
    use serde::{Deserialize, Deserializer, Serializer};

    pub fn serialize<S>(bytes: &Vec<u8>, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        serializer.serialize_str(&base64::engine::general_purpose::STANDARD.encode(bytes))
    }

    pub fn deserialize<'de, D>(deserializer: D) -> Result<Vec<u8>, D::Error>
    where
        D: Deserializer<'de>,
    {
        let value = String::deserialize(deserializer)?;
        base64::engine::general_purpose::STANDARD
            .decode(value)
            .map_err(serde::de::Error::custom)
    }
}

/// Native PTY host: one shell per tab in a workspace checkout.
pub trait PtyHost: Send + Sync {
    fn supported(&self) -> bool;
    fn tabs(&self, workspace: WorkspaceId, worktree: WorktreeId) -> Vec<u32>;
    fn ensure_session(&self, req: PtySpawnRequest) -> Result<PtyEnsureResponse>;
    fn write(&self, id: &PtySessionId, bytes: &[u8]) -> Result<()>;
    fn resize(&self, id: &PtySessionId, cols: u16, rows: u16) -> Result<()>;
    fn kill(&self, id: &PtySessionId) -> Result<()>;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartSession {
    pub provider: ProviderKind,
    pub session_id: SessionId,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Prompt {
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartedTurn {
    pub turn_id: TurnId,
}

/// Keeps the machine from going to sleep by itself while the app has work that must go on.
///
/// `hold` is called repeatedly with the current answer and from one thread only, so an
/// implementation may keep state tied to the calling thread.
pub trait SleepGuard: Send + Sync {
    fn hold(&self, awake: bool);
}

// ------------------------------------------------------------------ browser

/// A tab to be created.
#[derive(Debug, Clone)]
pub struct TabSpec {
    pub id: crate::domain::browser::TabId,
    pub url: String,
    pub profile: crate::domain::browser::Profile,
    pub placement: crate::domain::browser::Placement,
}

/// A cookie as the webview's store has it, httpOnly ones included.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct CookieInfo {
    pub name: String,
    pub value: String,
    pub domain: Option<String>,
    pub path: Option<String>,
    pub secure: bool,
    pub http_only: bool,
    pub same_site: Option<String>,
    pub expires: Option<String>,
}

/// What the built-in browser needs of the platform: pages in webviews it can place, navigate, run
/// scripts in and photograph. The tauri adapter is the real one; tests use a fake.
pub trait BrowserEngine: Send + Sync {
    fn create(&self, spec: &TabSpec) -> Result<()>;
    fn close(&self, id: crate::domain::browser::TabId) -> Result<()>;
    fn navigate(&self, id: crate::domain::browser::TabId, url: &str) -> Result<()>;
    fn place(
        &self,
        id: crate::domain::browser::TabId,
        placement: crate::domain::browser::Placement,
    ) -> Result<()>;
    /// Runs a script in the page and answers with the JSON of its value. Never call it with a lock
    /// held: the answer comes back through the platform's own event loop.
    fn eval(
        &self,
        id: crate::domain::browser::TabId,
        script: &str,
        timeout: std::time::Duration,
    ) -> Result<String>;
    /// A PNG of what the page shows now, or of the part of it inside `clip` (page coordinates).
    fn screenshot(
        &self,
        id: crate::domain::browser::TabId,
        clip: Option<crate::domain::browser::Rect>,
    ) -> Result<Vec<u8>>;
    fn devtools(&self, id: crate::domain::browser::TabId) -> Result<()>;
    fn cookies(&self, id: crate::domain::browser::TabId, url: &str) -> Result<Vec<CookieInfo>>;
    /// Forgets everything a profile has stored (cookies, storage, cache).
    fn clear_data(&self, profile: crate::domain::browser::Profile) -> Result<()>;
}

/// What the platform tells the browser about its pages.
pub trait EngineEvents: Send + Sync {
    /// A page began loading (`finished` false) or finished.
    fn page_load(&self, id: crate::domain::browser::TabId, url: &str, finished: bool);
    fn title(&self, id: crate::domain::browser::TabId, title: &str);
    /// A navigation is about to start; `false` refuses it.
    fn navigating(&self, id: crate::domain::browser::TabId, url: &str) -> bool;
    /// A page asked for a window of its own (`target=_blank`, `window.open`).
    fn popup(&self, from: crate::domain::browser::TabId, url: &str);
}

/// The workspace sandbox, where `run_outside_sandbox`, the monitors and the workspace terminal
/// run: the folders it writes, its own home, which keeps the CLI logins made in the workspace
/// terminal, and what stays unreadable in it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSandbox {
    pub folders: Vec<PathBuf>,
    pub home: PathBuf,
    pub denied_read: Vec<PathBuf>,
}

/// Runs shell commands outside the agents, for the monitors.
pub trait Shell: Send + Sync {
    /// Starts `command` in `cwd` and returns at once.
    fn spawn(&self, command: &str, cwd: &std::path::Path) -> Result<Box<dyn ShellJob>>;

    /// Starts `command` in the workspace sandbox `sandbox`.
    fn spawn_confined(
        &self,
        command: &str,
        cwd: &std::path::Path,
        _sandbox: &WorkspaceSandbox,
    ) -> Result<Box<dyn ShellJob>> {
        self.spawn(command, cwd)
    }
}

/// A command that is running, or has run.
pub trait ShellJob: Send {
    /// `None` while it runs; once it has ended, `Some` with its exit code (`None` inside: it was
    /// ended by a signal).
    fn poll(&mut self) -> Result<Option<Option<i32>>>;
    /// What it wrote, the end of it (stdout and stderr together).
    fn output(&self) -> String;
    /// Ends it and everything it started.
    fn kill(&mut self);
}
