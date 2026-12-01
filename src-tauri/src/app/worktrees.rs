//! What the app tells the agents about git worktrees, and how it names the ones it makes for
//! them. The tool that makes them is `git parhel`, built into the app (see
//! `adapters::worktrees`); nothing here does I/O.

use std::path::{Path, PathBuf};

/// Said to every agent, in the instructions of the app's MCP server and again in the first message
/// of a chat. The rules behind it are in the guide page `worktrees.md`.
pub const INSTRUCTIONS: &str = "\
Git worktrees: create them with `git parhel add <path> --new-branch <branch>`, never `git worktree add`. It ships with Ataraxia and copies dependencies and build output with copy-on-write, so the new worktree builds and tests at once. When it fails, stop and tell the developer (a dirty checkout, `not-cow`, `cross-volume`): never use `--copy`, `--fallback`, `--allow-dirty`, `sudo` or `git parhel setup` on your own.";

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

/// Where a worker's worktree goes: next to the repository (parhel needs the same volume), named
/// after it and the worker. `taken` says whether a path is already used; a number is added until
/// it is not.
pub fn destination_for(root: &Path, slug: &str, taken: impl Fn(&Path) -> bool) -> PathBuf {
    let parent = root.parent().unwrap_or(root);
    let repository = root.file_name().map_or_else(
        || "repo".to_string(),
        |name| name.to_string_lossy().into_owned(),
    );
    let base = format!("{repository}-{slug}");
    let first = parent.join(&base);
    if !taken(&first) {
        return first;
    }
    (2..)
        .map(|n| parent.join(format!("{base}-{n}")))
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
    fn a_worktree_goes_next_to_the_repository_and_never_on_something_that_exists() {
        let root = Path::new("/dev/ataraxia");
        assert_eq!(
            destination_for(root, "cache", |_| false),
            PathBuf::from("/dev/ataraxia-cache")
        );
        let used = [
            PathBuf::from("/dev/ataraxia-cache"),
            PathBuf::from("/dev/ataraxia-cache-2"),
        ];
        assert_eq!(
            destination_for(root, "cache", |path| used.iter().any(|u| u == path)),
            PathBuf::from("/dev/ataraxia-cache-3")
        );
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
