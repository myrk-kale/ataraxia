//! What the app tells the agents about git worktrees, and how it names and places the ones it
//! makes for them. The tool that makes them is `git parhel`, built into the app (see
//! `adapters::worktrees`).

use std::fs;
use std::path::{Path, PathBuf};

use crate::domain::{Error, ErrorCode, Result};

/// Hidden directory inside a repository/worktree holding Ataraxia's isolated worktrees and temp
/// files so everything stays inside the sandbox without polluting `git status`.
pub const ATARAXIA_DIR: &str = ".ataraxia";
pub const WORKTREES_DIR: &str = ".ataraxia/worktrees";
pub const TMP_DIR: &str = ".ataraxia/tmp";

/// Said to every agent, in the instructions of the app's MCP server and again in the first message
/// of a chat. The rules behind it are in the guide page `worktrees.md`.
pub const INSTRUCTIONS: &str = "\
Git worktrees: never work in the main worktree. Use `worktree_list`, `worktree_create`, or `worktree_switch` (or `git parhel add <path> --new-branch <branch>`, never `git worktree add`). Worktrees and temp files stay inside `.ataraxia/` in the sandbox. When parhel fails (`dirty-source`, `not-cow`, `cross-volume`), stop and tell the developer: never use `--copy`, `--fallback`, `--allow-dirty`, `sudo` or `git parhel setup` on your own.";

/// Canonicalizes `path` when possible, falling back to the nearest existing ancestor so paths that
/// do not exist yet still compare cleanly across `/var` -> `/private/var` symlinks.
fn canonical_like(path: &Path) -> PathBuf {
    if let Ok(canon) = fs::canonicalize(path) {
        return canon;
    }
    let mut tail = Vec::new();
    let mut cur = path;
    while let Some(name) = cur.file_name() {
        tail.push(name.to_os_string());
        let Some(parent) = cur.parent() else {
            return path.to_path_buf();
        };
        cur = parent;
        if let Ok(mut canon) = fs::canonicalize(cur) {
            for seg in tail.into_iter().rev() {
                canon.push(seg);
            }
            return canon;
        }
    }
    path.to_path_buf()
}

/// Whether `worktree_path` is the main checkout of `repo_root`.
pub fn is_main_worktree(repo_root: &Path, worktree_path: &Path) -> bool {
    canonical_like(repo_root) == canonical_like(worktree_path)
}

/// The common `.git` directory of a repository or linked worktree, if `path` is a Git checkout.
pub fn common_git_dir(path: &Path) -> Option<PathBuf> {
    let dot_git = path.join(".git");
    if dot_git.is_dir() {
        return Some(canonical_like(&dot_git));
    }
    if !dot_git.is_file() {
        return None;
    }
    let text = fs::read_to_string(&dot_git).ok()?;
    let gitdir_raw = text.lines().find_map(|line| {
        line.trim()
            .strip_prefix("gitdir:")
            .map(str::trim)
            .filter(|v| !v.is_empty())
    })?;
    let gitdir_path = Path::new(gitdir_raw);
    let gitdir = if gitdir_path.is_absolute() {
        canonical_like(gitdir_path)
    } else {
        canonical_like(&path.join(gitdir_path))
    };
    let commondir_file = gitdir.join("commondir");
    if let Ok(common_raw) = fs::read_to_string(&commondir_file) {
        let trimmed = common_raw.trim();
        if !trimmed.is_empty() {
            let common_path = Path::new(trimmed);
            let resolved = if common_path.is_absolute() {
                canonical_like(common_path)
            } else {
                canonical_like(&gitdir.join(common_path))
            };
            return Some(resolved);
        }
    }
    Some(gitdir)
}

/// The main repository root for a repository or linked worktree, resolved from its common `.git`.
pub fn main_repo_root(path: &Path) -> Option<PathBuf> {
    let common = common_git_dir(path)?;
    if common.file_name().and_then(|n| n.to_str()) == Some(".git") {
        common.parent().map(Path::to_path_buf)
    } else {
        None
    }
}

/// Where Ataraxia stores linked worktrees for a repository: `<main-root>/.ataraxia/worktrees`.
pub fn worktrees_root(repo_or_worktree: &Path) -> PathBuf {
    let root = main_repo_root(repo_or_worktree).unwrap_or_else(|| canonical_like(repo_or_worktree));
    root.join(WORKTREES_DIR)
}

/// Where temporary and test files for a worktree live: `<worktree>/.ataraxia/tmp`.
pub fn tmp_dir(worktree: &Path) -> PathBuf {
    worktree.join(TMP_DIR)
}

/// Ensures `.ataraxia/` is ignored in `<common-git-dir>/info/exclude` (never touching the repo's
/// tracked `.gitignore`) and, when `.parhelignore` is untracked or absent, keeps `.ataraxia/` out
/// of copy-on-write clones so nested worktrees and temp folders are never recursively copied.
pub fn ensure_git_excludes(repo_or_worktree: &Path) {
    let Some(common) = common_git_dir(repo_or_worktree) else {
        return;
    };
    let info_dir = common.join("info");
    if fs::create_dir_all(&info_dir).is_ok() {
        let exclude = info_dir.join("exclude");
        let existing = fs::read_to_string(&exclude).unwrap_or_default();
        let mut additions = Vec::new();
        if !existing.lines().any(|line| line.trim() == ".ataraxia/") {
            additions.push(".ataraxia/");
        }
        // Only write a local `.parhelignore` if it does not already exist (avoid dirtying a
        // tracked `.parhelignore`), and exclude `.parhelignore` locally when we create it.
        if let Some(main_root) = main_repo_root(repo_or_worktree) {
            let parhelignore = main_root.join(".parhelignore");
            if !parhelignore.exists() {
                if fs::write(&parhelignore, ".ataraxia/\n").is_ok()
                    && !existing.lines().any(|line| line.trim() == ".parhelignore")
                {
                    additions.push(".parhelignore");
                }
            } else if existing.lines().any(|line| line.trim() == ".parhelignore") {
                // Our local untracked `.parhelignore`: keep `.ataraxia/` listed in it.
                if let Ok(content) = fs::read_to_string(&parhelignore)
                    && !content.lines().any(|line| line.trim() == ".ataraxia/")
                {
                    let mut next = content;
                    if !next.is_empty() && !next.ends_with('\n') {
                        next.push('\n');
                    }
                    next.push_str(".ataraxia/\n");
                    let _ = fs::write(&parhelignore, next);
                }
            }
        }
        if !additions.is_empty() {
            let mut next = existing;
            if !next.is_empty() && !next.ends_with('\n') {
                next.push('\n');
            }
            for line in additions {
                next.push_str(line);
                next.push('\n');
            }
            let _ = fs::write(&exclude, next);
        }
    }
}

/// Creates `<worktree>/.ataraxia/tmp` and ensures `.ataraxia/` is excluded from git.
pub fn ensure_tmp_dir(worktree: &Path) -> Result<PathBuf> {
    let dir = tmp_dir(worktree);
    fs::create_dir_all(&dir).map_err(|error| {
        Error::new(
            ErrorCode::Io,
            format!("could not create {}: {error}", dir.display()),
        )
    })?;
    ensure_git_excludes(worktree);
    Ok(canonical_like(&dir))
}

/// Ensures `<repo>/.ataraxia/worktrees` exists and is excluded from git/parhel.
pub fn ensure_worktrees_root(repo_or_worktree: &Path) -> Result<PathBuf> {
    let dir = worktrees_root(repo_or_worktree);
    fs::create_dir_all(&dir).map_err(|error| {
        Error::new(
            ErrorCode::Io,
            format!("could not create {}: {error}", dir.display()),
        )
    })?;
    ensure_git_excludes(repo_or_worktree);
    Ok(canonical_like(&dir))
}

/// Extra sandbox-writable directories required by `worktree`: its `.ataraxia/worktrees` container
/// and its common `.git` directory (for linked worktrees, so git operations stay inside the
/// sandbox while hooks/config stay protected). Never includes the main worktree root.
pub fn sandbox_support_dirs(worktree: &Path) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let Some(common) = common_git_dir(worktree) else {
        return dirs;
    };
    if let Some(main_root) = main_repo_root(worktree) {
        let wt_root = main_root.join(WORKTREES_DIR);
        let _ = fs::create_dir_all(&wt_root);
        ensure_git_excludes(worktree);
        dirs.push(canonical_like(&wt_root));
        if !is_main_worktree(&main_root, worktree) {
            dirs.push(common);
        }
    }
    dirs
}

/// The folder-safe form of a name: lowercase letters and digits, single dashes, not long.
pub fn slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
    }
    let out = out.trim_end_matches('-');
    let out: String = out.chars().take(30).collect();
    let out = out.trim_end_matches('-');
    if out.is_empty() {
        "agent".to_string()
    } else {
        out.to_string()
    }
}

/// The branch a worker's worktree creates, unless the manager names one.
pub fn branch_for(slug: &str) -> String {
    format!("multitask/{slug}")
}

/// Where a worktree goes: inside `<main-root>/.ataraxia/worktrees/<slug>` so it stays inside the
/// sandbox and on the same volume as the repository. `taken` says whether a path is already used;
/// a number is added until it is not.
pub fn destination_for(root: &Path, slug: &str, taken: impl Fn(&Path) -> bool) -> PathBuf {
    let base_dir = worktrees_root(root);
    let first = base_dir.join(slug);
    if !taken(&first) {
        return first;
    }
    (2..)
        .map(|n| base_dir.join(format!("{slug}-{n}")))
        .find(|candidate| !taken(candidate))
        .unwrap_or(first)
}

/// What the tool said, with what to do about it added when its code is one an agent meets. The
/// codes are parhel's (`error[dirty-source]: ...`); they do not change between its releases.
pub fn explain(output: &str) -> String {
    let output = output.trim();
    let code = output
        .split_once("error[")
        .and_then(|(_, rest)| rest.split_once(']'))
        .map(|(code, _)| code);
    let advice = match code {
        Some("dirty-source") => {
            "The checkout has uncommitted changes. Ask the developer whether to commit or stash them first, or to bring them along (then call again with allow_dirty=true). Do not decide that yourself."
        }
        Some("dest-exists") => "Something is already at that path: choose another name.",
        Some("not-cow" | "cross-volume") => {
            "Copy-on-write is not available between the repository and the new worktree. On Linux the developer fixes it once with `sudo git parhel setup` (only they can run it); on macOS the repository must be on an APFS volume. Tell the developer and wait. Do not fall back to a plain or a full copy on your own."
        }
        Some("store-unavailable" | "store-no-space") => {
            "The copy-on-write store cannot be used. Run `git parhel doctor`, show the developer what it says and wait: the fix is theirs."
        }
        Some("operation-in-progress") => {
            "A merge, rebase or cherry-pick is open in the checkout. Ask the developer to finish or abort it."
        }
        Some("submodules-present" | "dirty-submodule") => {
            "The repository has submodules, which need the developer's say. Ask them."
        }
        Some("source-changed") => {
            "Something wrote into the checkout during the copy (a build or an install?). Wait for it to end and call again."
        }
        Some("git-failed") => {
            "Git refused: if the branch exists already, call again with another `branch`."
        }
        Some("rollback-failed" | "interrupted") => {
            "Run `git parhel doctor`, show the developer what it finds, then `git parhel doctor --fix`."
        }
        _ => return output.to_string(),
    };
    format!("{output}\n{advice}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_becomes_a_safe_folder_and_branch_part() {
        assert_eq!(slug("Redis cache!"), "redis-cache");
        assert_eq!(slug("  API / docs  "), "api-docs");
        assert_eq!(slug("---"), "agent");
        assert_eq!(slug("ação"), "a-o");
        assert!(slug(&"a".repeat(80)).len() <= 30);
        assert!(!slug(&format!("{}-x", "a".repeat(29))).ends_with('-'));
        assert_eq!(branch_for("redis-cache"), "multitask/redis-cache");
    }

    #[test]
    fn a_worktree_goes_inside_ataraxia_worktrees_and_never_on_something_that_exists() {
        let root = Path::new("/dev/ataraxia");
        assert_eq!(
            destination_for(root, "cache", |_| false),
            PathBuf::from("/dev/ataraxia/.ataraxia/worktrees/cache")
        );
        let used = [
            PathBuf::from("/dev/ataraxia/.ataraxia/worktrees/cache"),
            PathBuf::from("/dev/ataraxia/.ataraxia/worktrees/cache-2"),
        ];
        assert_eq!(
            destination_for(root, "cache", |path| used.iter().any(|u| u == path)),
            PathBuf::from("/dev/ataraxia/.ataraxia/worktrees/cache-3")
        );
    }

    #[test]
    fn temp_and_excludes_stay_inside_the_worktree_without_dirtying_git() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("repo");
        fs::create_dir_all(repo.join(".git/info")).unwrap();
        let tmp = ensure_tmp_dir(&repo).unwrap();
        assert!(tmp.is_dir());
        assert!(tmp.ends_with(".ataraxia/tmp"));
        let exclude = fs::read_to_string(repo.join(".git/info/exclude")).unwrap();
        assert!(exclude.lines().any(|l| l.trim() == ".ataraxia/"));
        assert!(exclude.lines().any(|l| l.trim() == ".parhelignore"));
        let parhelignore = fs::read_to_string(repo.join(".parhelignore")).unwrap();
        assert!(parhelignore.lines().any(|l| l.trim() == ".ataraxia/"));
        assert!(is_main_worktree(&repo, &repo));
        let linked = repo.join(".ataraxia/worktrees/feat-x");
        assert!(!is_main_worktree(&repo, &linked));
    }

    #[test]
    fn what_parhel_refuses_comes_back_with_what_to_do_and_the_unknown_is_left_alone() {
        let dirty = explain("error[dirty-source]: the worktree has uncommitted changes\n");
        assert!(dirty.starts_with("error[dirty-source]"));
        assert!(dirty.contains("Ask the developer"));
        assert!(dirty.contains("allow_dirty=true"));
        let cow = explain("error[not-cow]: /dev is on ext4");
        assert!(cow.contains("sudo git parhel setup") && cow.contains("only they can run it"));
        assert!(cow.contains("Do not fall back"));
        assert_eq!(explain("error[io]: disk"), "error[io]: disk");
        assert_eq!(explain("something odd"), "something odd");
    }

    #[test]
    fn the_instruction_names_the_command_and_what_an_agent_must_never_do() {
        for wanted in [
            "git parhel add",
            "never `git worktree add`",
            "--allow-dirty",
            "git parhel setup",
            "sudo",
        ] {
            assert!(INSTRUCTIONS.contains(wanted), "{wanted}");
        }
        assert!(INSTRUCTIONS.split_whitespace().count() < 80);
    }
}
