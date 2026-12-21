//! Worktrees for the agents: `git parhel`, which is built into this program, and plain
//! `git worktree add` where parhel does not run.
//!
//! git runs any `git-parhel` it finds on the path as `git parhel`. The app makes a link with that
//! name to itself in its data folder and puts the folder first on the path of every agent and
//! terminal it starts (see `adapters::agents::process::enriched_path`); `main` answers as parhel
//! when it is started under that name. Nothing is installed on the machine.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;

use crate::adapters::agents::process::enriched_path;
use crate::domain::{Error, ErrorCode, Result};
use crate::ports::{WorktreeMade, WorktreeRequest, Worktrees};

/// The name git gives `git parhel`.
pub const SHIM: &str = "git-parhel";

/// The folder holding the link, once it is made: first on the path of what the app starts.
static TOOLS_DIR: OnceLock<PathBuf> = OnceLock::new();

pub fn tools_dir() -> Option<&'static Path> {
    TOOLS_DIR.get().map(PathBuf::as_path)
}

/// The link to this program that git runs as `git parhel`, when there is one.
pub fn shim_path() -> Option<PathBuf> {
    tools_dir().map(|dir| dir.join(SHIM))
}

/// Whether the agents have `git parhel` (it exists on macOS and Linux).
pub fn available() -> bool {
    shim_path().is_some()
}

/// Makes `<dir>/git-parhel`, a link to this program, unless it is there already.
#[cfg(any(target_os = "macos", target_os = "linux"))]
fn make_link(dir: &Path) -> Result<PathBuf> {
    let io = |error: std::io::Error| Error::new(ErrorCode::Io, error.to_string());
    let me = std::env::current_exe()
        .and_then(std::fs::canonicalize)
        .map_err(io)?;
    std::fs::create_dir_all(dir).map_err(io)?;
    let link = dir.join(SHIM);
    if std::fs::read_link(&link).ok().as_deref() != Some(me.as_path()) {
        // Whatever sat there (an old link, a stray file) gives way; it is ours to keep.
        let _ = std::fs::remove_file(&link);
        std::os::unix::fs::symlink(&me, &link).map_err(io)?;
    }
    Ok(link)
}

/// Makes the link in `dir` and remembers `dir`, which then goes first on the path of what the app
/// starts. Done again at each start, so the link follows the app when it is moved or updated.
#[cfg(any(target_os = "macos", target_os = "linux"))]
pub fn install(dir: &Path) -> Result<PathBuf> {
    let link = make_link(dir)?;
    let _ = TOOLS_DIR.set(dir.to_path_buf());
    Ok(link)
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
pub fn install(_dir: &Path) -> Result<PathBuf> {
    Err(Error::new(
        ErrorCode::Unsupported,
        "parhel runs on macOS and Linux",
    ))
}

/// Makes worktrees through `git parhel`, or through plain git when there is no parhel to run.
#[derive(Debug, Clone)]
pub struct GitWorktrees {
    shim: Option<PathBuf>,
}

impl GitWorktrees {
    /// `git parhel` as far as the app has it (see [`install`]), else plain git.
    pub fn new() -> Self {
        Self { shim: shim_path() }
    }

    /// Plain `git worktree add`: nothing is copied but the tracked files.
    pub fn plain() -> Self {
        Self { shim: None }
    }

    /// Through the program at `shim`, which must answer as `git parhel`.
    pub fn through(shim: PathBuf) -> Self {
        Self { shim: Some(shim) }
    }
}

impl Default for GitWorktrees {
    fn default() -> Self {
        Self::new()
    }
}

impl Worktrees for GitWorktrees {
    fn copies_ignored(&self) -> bool {
        self.shim.is_some()
    }

    fn add(&self, request: &WorktreeRequest) -> Result<WorktreeMade> {
        if let Some(parent) = request.destination.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        crate::app::worktrees::ensure_git_excludes(&request.source);
        let mut command = match &self.shim {
            Some(shim) => {
                let mut command = Command::new(shim);
                command
                    .arg("add")
                    .arg(&request.destination)
                    .arg("--new-branch")
                    .arg(&request.branch);
                if request.allow_dirty {
                    command.arg("--allow-dirty");
                }
                command
            }
            None => {
                let mut command = Command::new("git");
                command
                    .args(["worktree", "add", "-b"])
                    .arg(&request.branch)
                    .arg(&request.destination);
                command
            }
        };
        if let Some(start) = &request.start {
            command.arg(start);
        }
        let output = command
            .current_dir(&request.source)
            .env("PATH", enriched_path())
            .stdin(Stdio::null())
            .output()
            .map_err(|error| {
                Error::new(
                    ErrorCode::Io,
                    format!("could not start the worktree tool: {error}"),
                )
            })?;
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        if !output.status.success() {
            let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
            let said = if stderr.is_empty() { stdout } else { stderr };
            return Err(Error::new(ErrorCode::Invalid, said));
        }
        Ok(WorktreeMade {
            path: std::fs::canonicalize(&request.destination)
                .unwrap_or_else(|_| request.destination.clone()),
            warnings: stderr
                .lines()
                .filter_map(|line| line.strip_prefix("warning: "))
                .map(str::to_string)
                .collect(),
            copied_ignored: self.shim.is_some(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn git(dir: &Path, args: &[&str]) {
        let out = Command::new("git")
            .args(args)
            .current_dir(dir)
            .output()
            .expect("git");
        assert!(
            out.status.success(),
            "{args:?}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
    }

    fn repository() -> PathBuf {
        let root = std::env::temp_dir()
            .join(format!("ataraxia-worktrees-{}", uuid::Uuid::new_v4()))
            .join("app");
        std::fs::create_dir_all(&root).unwrap();
        git(&root, &["init", "-q", "-b", "main"]);
        git(&root, &["config", "user.email", "t@example.com"]);
        git(&root, &["config", "user.name", "T"]);
        git(&root, &["config", "commit.gpgsign", "false"]);
        std::fs::write(root.join("a.txt"), "a\n").unwrap();
        git(&root, &["add", "."]);
        git(&root, &["commit", "-q", "-m", "init"]);
        root
    }

    #[test]
    fn plain_git_makes_a_worktree_on_a_new_branch_next_to_the_repository() {
        let root = repository();
        let destination = root.parent().unwrap().join("app-cache");
        let made = GitWorktrees::plain()
            .add(&WorktreeRequest {
                source: root.clone(),
                destination: destination.clone(),
                branch: "multitask/cache".into(),
                start: None,
                allow_dirty: false,
            })
            .expect("a worktree");
        assert!(made.path.join("a.txt").is_file());
        assert!(!made.copied_ignored);
        assert!(!GitWorktrees::plain().copies_ignored());
        let branches = Command::new("git")
            .args(["branch", "--list", "multitask/cache"])
            .current_dir(&root)
            .output()
            .unwrap();
        assert!(String::from_utf8_lossy(&branches.stdout).contains("multitask/cache"));
        // The same branch twice is git's refusal, said as it was.
        let again = GitWorktrees::plain()
            .add(&WorktreeRequest {
                source: root.clone(),
                destination: root.parent().unwrap().join("app-cache-2"),
                branch: "multitask/cache".into(),
                start: None,
                allow_dirty: false,
            })
            .unwrap_err();
        assert!(
            again.message.contains("multitask/cache"),
            "{}",
            again.message
        );
        let _ = std::fs::remove_dir_all(root.parent().unwrap());
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn the_link_points_at_this_program_and_is_renewed_when_it_points_elsewhere() {
        // `make_link`, not `install`: that one also sets what the whole process reads as the app's
        // tools folder, and a test must not change it for the others.
        let dir = std::env::temp_dir().join(format!("ataraxia-bin-{}", uuid::Uuid::new_v4()));
        let link = make_link(&dir).expect("link");
        assert_eq!(link, dir.join(SHIM));
        let me = std::fs::canonicalize(std::env::current_exe().unwrap()).unwrap();
        assert_eq!(std::fs::read_link(&link).unwrap(), me);
        // A stale link, or a stray file, is replaced.
        std::fs::remove_file(&link).unwrap();
        std::fs::write(&link, "old").unwrap();
        make_link(&dir).expect("link again");
        assert_eq!(std::fs::read_link(&link).unwrap(), me);
        let _ = std::fs::remove_dir_all(dir);
    }
}
