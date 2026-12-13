//! Path questions the tiers ask: is it inside the project, does it hold secrets, is it a file an
//! agent should not change without a second look. Nothing here touches the file system: a path is
//! judged by how it is written, so the answer is the same for a file that does not exist yet.

use std::path::{Component, Path, PathBuf};

/// Resolves `.` and `..` without looking at the disk. `None` when the path cannot be placed:
/// it climbs above the root, or it depends on something only the shell knows (`~`, `$HOME`).
pub fn normalize(path: &str, cwd: Option<&str>) -> Option<PathBuf> {
    let path = path.trim().trim_matches(|c| c == '"' || c == '\'');
    if path.is_empty() || path.starts_with('~') || path.contains('$') || path.contains('`') {
        return None;
    }
    let absolute = if Path::new(path).is_absolute() {
        PathBuf::from(path)
    } else {
        PathBuf::from(cwd?).join(path)
    };
    let mut out = PathBuf::new();
    for part in absolute.components() {
        match part {
            Component::ParentDir => {
                if !out.pop() {
                    return None;
                }
            }
            Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    Some(out)
}

/// Whether `path` is inside one of `roots`. A relative path is taken from `cwd`, or from the
/// first root when the working directory is not known.
pub fn within(path: &str, cwd: Option<&str>, roots: &[String]) -> bool {
    let base = cwd.or_else(|| roots.first().map(String::as_str));
    let Some(normal) = normalize(path, base) else {
        return false;
    };
    roots
        .iter()
        .filter_map(|root| normalize(root, None))
        .any(|root| normal.starts_with(root))
}

/// File names that hold secrets wherever they sit.
const SECRET_NAMES: [&str; 14] = [
    "id_rsa",
    "id_dsa",
    "id_ecdsa",
    "id_ed25519",
    ".netrc",
    ".npmrc",
    ".pypirc",
    ".git-credentials",
    "credentials",
    "credentials.json",
    "secrets.json",
    "secrets.yml",
    "secrets.yaml",
    "terraform.tfstate",
];

/// Directories that hold secrets or system configuration.
const SECRET_DIRS: [&str; 10] = [
    ".ssh",
    ".aws",
    ".gnupg",
    ".kube",
    ".azure",
    "keychains",
    "launchagents",
    "launchdaemons",
    ".password-store",
    ".gcloud",
];

const SECRET_SUFFIXES: [&str; 6] = [".pem", ".key", ".p12", ".pfx", ".keystore", ".jks"];

/// Whether a path, as written, names something that holds secrets or system configuration.
/// `.env.example` and its kin are templates and do not count.
pub fn is_sensitive(path: &str) -> bool {
    let lower = path.to_ascii_lowercase().replace('\\', "/");
    let parts: Vec<&str> = lower.split('/').filter(|part| !part.is_empty()).collect();
    for (index, part) in parts.iter().enumerate() {
        if SECRET_DIRS.contains(part) || SECRET_NAMES.contains(part) {
            return true;
        }
        if *part == ".env" || (part.starts_with(".env.") && !is_template(part)) {
            return true;
        }
        if SECRET_SUFFIXES.iter().any(|suffix| part.ends_with(suffix)) {
            return true;
        }
        if *part == ".config" && matches!(parts.get(index + 1), Some(&"gh" | &"gcloud")) {
            return true;
        }
        if *part == ".docker" && parts.get(index + 1) == Some(&"config.json") {
            return true;
        }
    }
    lower.starts_with("/etc/shadow") || lower.starts_with("/etc/sudoers")
}

fn is_template(name: &str) -> bool {
    ["example", "sample", "template", "dist", "defaults"]
        .iter()
        .any(|word| name.ends_with(word))
}

/// Files an agent can change from inside the project and that still deserve a second look: they
/// steer what runs later (hooks, shell startup, agent configuration) or what a future agent
/// session trusts (instruction files).
pub fn is_protected_for_edit(path: &str) -> bool {
    if is_sensitive(path) {
        return true;
    }
    let lower = path.to_ascii_lowercase().replace('\\', "/");
    let parts: Vec<&str> = lower.split('/').filter(|part| !part.is_empty()).collect();
    if parts.contains(&".git") {
        return true;
    }
    const AGENT_DIRS: [&str; 7] = [
        ".claude",
        ".codex",
        ".cursor",
        ".opencode",
        ".agents",
        ".gemini",
        ".agy",
    ];
    if parts.iter().any(|part| AGENT_DIRS.contains(part)) {
        return true;
    }
    let name = parts.last().copied().unwrap_or("");
    const DOTFILES: [&str; 12] = [
        ".zshrc",
        ".zprofile",
        ".zshenv",
        ".bashrc",
        ".bash_profile",
        ".profile",
        ".gitconfig",
        ".inputrc",
        "claude.md",
        "agents.md",
        "gemini.md",
        ".mcp.json",
    ];
    DOTFILES.contains(&name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dots_are_resolved_without_the_disk() {
        let got = normalize("../b/./c", Some("/p/a")).unwrap();
        assert_eq!(got, PathBuf::from("/p/b/c"));
        assert!(normalize("../../../..", Some("/p")).is_none());
        assert!(normalize("~/x", Some("/p")).is_none());
        assert!(normalize("$HOME/x", Some("/p")).is_none());
        assert!(normalize("relative", None).is_none());
    }

    #[test]
    fn a_path_is_inside_only_when_it_stays_inside() {
        let roots = vec!["/work/app".to_owned()];
        assert!(within("src/main.rs", Some("/work/app"), &roots));
        assert!(within("/work/app/a/../b", None, &roots));
        assert!(!within("../other/x", Some("/work/app"), &roots));
        assert!(!within("/work/app-two/x", None, &roots));
        assert!(!within("~/x", Some("/work/app"), &roots));
    }

    #[test]
    fn secrets_are_found_by_name_and_templates_are_not() {
        for path in [
            "~/.ssh/id_rsa",
            "/home/a/.aws/credentials",
            "app/.env",
            "app/.env.production",
            "certs/server.pem",
            ".config/gh/hosts.yml",
            "/etc/shadow",
            "infra/terraform.tfstate",
        ] {
            assert!(is_sensitive(path), "{path}");
        }
        for path in [
            "app/.env.example",
            "src/secrets_store.rs",
            "README.md",
            ".envrc.md",
            "keys.rs",
        ] {
            assert!(!is_sensitive(path), "{path}");
        }
    }

    #[test]
    fn edits_that_steer_later_runs_are_protected() {
        for path in [
            ".git/hooks/pre-commit",
            "/p/.claude/settings.json",
            "/p/CLAUDE.md",
            "/home/a/.zshrc",
            ".mcp.json",
        ] {
            assert!(is_protected_for_edit(path), "{path}");
        }
        for path in [
            "src/lib.rs",
            "docs/claude-notes.txt",
            ".github/workflows/ci.yml",
        ] {
            assert!(!is_protected_for_edit(path), "{path}");
        }
    }
}
