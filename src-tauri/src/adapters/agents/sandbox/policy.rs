//! Live CLI whitelist (defaults + global + workspace + conversation) and credential mapping
//! shared by Ataraxia's sandbox backends and MCP tools.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::adapters::agents::process::resolve_program;
use crate::domain::ids::{SessionId, WorkspaceId};
use crate::domain::{Error, ErrorCode, Result};
use crate::ports::Store;

const GLOBAL_KEY: &str = "agents.allowedClis";
const WORKSPACE_KEY_PREFIX: &str = "agents.allowedClis.workspace.";
const SESSION_KEY_PREFIX: &str = "agents.allowedClis.session.";

/// Broad development defaults allowed inside Ataraxia's sandbox without prompting.
/// Cloud, infrastructure, database, remote-access, and hosting CLIs stay off until approved.
pub const DEFAULT_CLIS: &[&str] = &[
    // Shells and build orchestration
    "sh",
    "bash",
    "zsh",
    "env",
    "make",
    "cmake",
    "ninja",
    "just",
    "pkg-config",
    // Version control (repository-local; SSH/gh/glab credentials remain blocked unless approved)
    "git",
    "git-parhel",
    // JavaScript / TypeScript
    "node",
    "npm",
    "npx",
    "pnpm",
    "yarn",
    "bun",
    "deno",
    "tsc",
    "eslint",
    "prettier",
    "vitest",
    "jest",
    "biome",
    // Python
    "python",
    "python3",
    "pip",
    "pip3",
    "uv",
    "poetry",
    "pytest",
    "ruff",
    "mypy",
    "black",
    // Rust
    "cargo",
    "rustc",
    "rustup",
    "rustfmt",
    "cargo-clippy",
    "clippy-driver",
    // Go, Ruby, JVM, .NET, PHP, C/C++, Swift, Zig
    "go",
    "ruby",
    "bundle",
    "java",
    "javac",
    "mvn",
    "gradle",
    "dotnet",
    "php",
    "composer",
    "zig",
    "clang",
    "clang++",
    "gcc",
    "g++",
    "cc",
    "c++",
    "ld",
    "ar",
    "swift",
    "swiftc",
    "xcodebuild",
    "xcrun",
    // Search, formatting and local inspection utilities
    "rg",
    "fd",
    "jq",
    "yq",
    "tree",
    "sqlite3",
    "diff",
    "patch",
    "tar",
    "gzip",
    "unzip",
    "zip",
];

/// Credential directories/files under the user's home directory, paired with the CLI names that
/// unlock read/write access to them once approved.
pub const CREDENTIAL_RULES: &[(&str, &[&str])] = &[
    (
        ".ssh",
        &["ssh", "scp", "sftp", "ssh-add", "ssh-agent", "rsync"],
    ),
    (".gnupg", &["gpg", "gpg2"]),
    (".netrc", &["curl", "wget"]),
    (".git-credentials", &["gh", "glab"]),
    (".config/git/credentials", &["gh", "glab"]),
    (".npmrc", &["npm", "pnpm", "yarn"]),
    (".pypirc", &["pip", "pip3", "uv", "poetry"]),
    (".cargo/credentials", &["cargo"]),
    (".cargo/credentials.toml", &["cargo"]),
    (
        ".aws",
        &[
            "aws",
            "sam",
            "cdk",
            "eksctl",
            "copilot",
            "terraform",
            "tofu",
            "pulumi",
        ],
    ),
    (
        ".azure",
        &["az", "azd", "func", "terraform", "tofu", "pulumi"],
    ),
    (
        ".kube",
        &[
            "kubectl",
            "helm",
            "k9s",
            "kubectx",
            "kubens",
            "stern",
            "minikube",
            "kind",
            "kustomize",
        ],
    ),
    (".docker", &["docker", "docker-compose", "podman", "colima"]),
    (
        ".config/gcloud",
        &["gcloud", "gsutil", "bq", "terraform", "tofu", "pulumi"],
    ),
    (".config/gh", &["gh"]),
    (".config/glab-cli", &["glab"]),
    (".wrangler", &["wrangler"]),
    (".config/.wrangler", &["wrangler"]),
    (".terraform.d", &["terraform", "tofu"]),
    (".pgpass", &["psql", "pg_dump", "pg_restore"]),
    (".my.cnf", &["mysql", "mysqldump"]),
    (".config/stripe", &["stripe"]),
    (".config/vercel", &["vercel"]),
    (".vercel", &["vercel"]),
    (".fly", &["fly", "flyctl"]),
    (".config/fly", &["fly", "flyctl"]),
    (".config/doctl", &["doctl"]),
    (".config/heroku", &["heroku"]),
    (".config/op", &["op"]),
    (".config/supabase", &["supabase"]),
    (".config/netlify", &["netlify"]),
    (".vault-token", &["vault"]),
    // Windows Roaming AppData equivalents under %USERPROFILE%.
    (
        "AppData/Roaming/gcloud",
        &["gcloud", "gsutil", "bq", "terraform", "tofu", "pulumi"],
    ),
    ("AppData/Roaming/GitHub CLI", &["gh"]),
    ("AppData/Roaming/wrangler", &["wrangler"]),
    ("AppData/Roaming/xdg.config/.wrangler", &["wrangler"]),
    ("AppData/Roaming/terraform.d", &["terraform", "tofu"]),
    (
        "AppData/Roaming/postgresql/pgpass.conf",
        &["psql", "pg_dump", "pg_restore"],
    ),
];

/// Environment variable prefixes that carry ambient credentials for specific CLIs. Stripped from
/// sandboxed executions unless one of the owning CLIs is allowed.
const SENSITIVE_ENV_PREFIXES: &[(&str, &[&str])] = &[
    (
        "AWS_",
        &[
            "aws",
            "sam",
            "cdk",
            "eksctl",
            "copilot",
            "terraform",
            "tofu",
            "pulumi",
        ],
    ),
    (
        "AZURE_",
        &["az", "azd", "func", "terraform", "tofu", "pulumi"],
    ),
    ("ARM_", &["az", "terraform", "tofu"]),
    (
        "GOOGLE_APPLICATION_CREDENTIALS",
        &["gcloud", "gsutil", "bq", "terraform", "tofu", "pulumi"],
    ),
    ("CLOUDSDK_", &["gcloud", "gsutil", "bq"]),
    ("GH_TOKEN", &["gh"]),
    ("GITHUB_TOKEN", &["gh"]),
    ("GITLAB_TOKEN", &["glab"]),
    ("CLOUDFLARE_", &["wrangler"]),
    ("WRANGLER_", &["wrangler"]),
    (
        "KUBECONFIG",
        &["kubectl", "helm", "k9s", "kubectx", "kubens", "stern"],
    ),
    ("DOCKER_HOST", &["docker", "docker-compose", "podman"]),
    ("STRIPE_", &["stripe"]),
    ("VERCEL_", &["vercel"]),
    ("FLY_API_TOKEN", &["fly", "flyctl"]),
    ("DIGITALOCEAN_", &["doctl"]),
    ("SUPABASE_", &["supabase"]),
    ("NETLIFY_", &["netlify"]),
    ("HEROKU_", &["heroku"]),
    ("OP_SERVICE_ACCOUNT_TOKEN", &["op"]),
    ("VAULT_TOKEN", &["vault"]),
    ("PGPASSWORD", &["psql", "pg_dump", "pg_restore"]),
    ("MYSQL_PWD", &["mysql", "mysqldump"]),
    (
        "SSH_AUTH_SOCK",
        &["ssh", "scp", "sftp", "ssh-add", "ssh-agent", "rsync"],
    ),
    ("TF_VAR_", &["terraform", "tofu"]),
];

/// A token a CLI keeps in the OS keychain, which sandboxed commands never read. When the CLI is
/// allowed and none of `set_by` is in the environment, the host asks the CLI for its token before
/// confining the command and passes it in `env`: the command gets that one token, not the keychain.
pub struct KeychainToken {
    pub cli: &'static str,
    pub args: &'static [&'static str],
    pub env: &'static str,
    pub set_by: &'static [&'static str],
}

/// `gh auth login` stores the token in the keychain on macOS and keeps only the account in
/// `~/.config/gh/hosts.yml`, so a sandboxed `gh` reads the account and fails with HTTP 401.
pub const KEYCHAIN_TOKENS: &[KeychainToken] = &[KeychainToken {
    cli: "gh",
    args: &["auth", "token"],
    env: "GH_TOKEN",
    set_by: &["GH_TOKEN", "GITHUB_TOKEN"],
}];

/// Sensitive paths under the user's home that are never unlocked by any CLI approval (OS keychains
/// and harness authentication stores).
pub const ALWAYS_DENIED_SECRETS: &[&str] = &[
    "Library/Keychains",
    ".claude",
    ".codex/auth.json",
    ".cursor",
    ".gemini",
];

/// Sensitive OS-bundled binaries under `/usr/bin` (and `/bin`) that are denied unless approved.
pub const SENSITIVE_SYSTEM_BINARIES: &[&str] = &[
    "ssh",
    "scp",
    "sftp",
    "ssh-add",
    "ssh-agent",
    "curl",
    "wget",
    "sudo",
    "su",
    "security",
    "osascript",
    "networksetup",
    "dscl",
    "rsync",
    "open",
    "launchctl",
    "pbpaste",
    "pbcopy",
    "nc",
    "crontab",
    "screencapture",
];

/// Common third-party CLIs frequently packaged directly under `/usr/bin` on Linux distributions.
#[cfg(target_os = "linux")]
pub const LINUX_DISTRO_CLIS: &[&str] = &[
    "gh",
    "glab",
    "aws",
    "az",
    "gcloud",
    "gsutil",
    "kubectl",
    "helm",
    "terraform",
    "tofu",
    "docker",
    "podman",
    "psql",
    "mysql",
    "mongosh",
    "gpg",
    "gpg2",
    "netcat",
    "wrangler",
    "vault",
    "doctl",
    "heroku",
    "vercel",
    "flyctl",
    "stripe",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CliScope {
    Global,
    Workspace(WorkspaceId),
    Session(SessionId),
}

impl CliScope {
    fn preference_key(self) -> String {
        match self {
            Self::Global => GLOBAL_KEY.to_string(),
            Self::Workspace(id) => format!("{WORKSPACE_KEY_PREFIX}{}", id.0),
            Self::Session(id) => format!("{SESSION_KEY_PREFIX}{}", id.0),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AllowedClis {
    pub defaults: Vec<String>,
    pub global: Vec<String>,
    pub workspace: Vec<String>,
    pub session: Vec<String>,
}

impl AllowedClis {
    pub fn load(
        store: &dyn Store,
        workspace: Option<WorkspaceId>,
        session: Option<SessionId>,
    ) -> Result<Self> {
        let global = load_scope(store, CliScope::Global)?;
        let workspace = match workspace {
            Some(id) => load_scope(store, CliScope::Workspace(id))?,
            None => Vec::new(),
        };
        let session = match session {
            Some(id) => load_scope(store, CliScope::Session(id))?,
            None => Vec::new(),
        };
        Ok(Self {
            defaults: DEFAULT_CLIS.iter().map(|s| (*s).to_string()).collect(),
            global,
            workspace,
            session,
        })
    }

    /// Deduplicated sorted union of defaults + global + workspace + session CLIs.
    pub fn effective(&self) -> Vec<String> {
        let mut set = BTreeSet::new();
        for name in self
            .defaults
            .iter()
            .chain(&self.global)
            .chain(&self.workspace)
            .chain(&self.session)
        {
            set.insert(name.clone());
        }
        set.into_iter().collect()
    }

    pub fn contains(&self, cli: &str) -> bool {
        let wanted = base_name(cli);
        self.defaults
            .iter()
            .chain(&self.global)
            .chain(&self.workspace)
            .chain(&self.session)
            .any(|name| cli_matches(name, wanted))
    }
}

pub fn normalize_cli(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 64
        || trimmed.starts_with('-')
        || trimmed.contains(['/', '\\'])
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '+' | '-'))
    {
        return Err(Error::new(
            ErrorCode::Invalid,
            format!("Invalid CLI name: {raw}. Use a plain executable name such as `az` or `gh`."),
        ));
    }
    Ok(trimmed.to_string())
}

pub fn normalize_list(items: &[String]) -> Result<Vec<String>> {
    if items.len() > 256 {
        return Err(Error::new(
            ErrorCode::Invalid,
            "Use at most 256 allowed CLIs per scope.",
        ));
    }
    let mut set = BTreeSet::new();
    for item in items {
        let trimmed = item.trim();
        if trimmed.is_empty() {
            continue;
        }
        set.insert(normalize_cli(trimmed)?);
    }
    Ok(set.into_iter().collect())
}

pub fn load_scope(store: &dyn Store, scope: CliScope) -> Result<Vec<String>> {
    let key = scope.preference_key();
    match store.get_preference(&key)? {
        None => Ok(Vec::new()),
        Some(raw) => {
            let list: Vec<String> = serde_json::from_str(&raw).map_err(|e| {
                Error::new(
                    ErrorCode::Invalid,
                    format!("Invalid allowed CLIs list: {e}"),
                )
            })?;
            normalize_list(&list)
        }
    }
}

pub fn save_scope(store: &dyn Store, scope: CliScope, items: &[String]) -> Result<Vec<String>> {
    let normalized = normalize_list(items)?;
    let encoded = serde_json::to_string(&normalized)
        .map_err(|e| Error::new(ErrorCode::Invalid, e.to_string()))?;
    store.set_preference(&scope.preference_key(), &encoded)?;
    Ok(normalized)
}

pub fn grant(store: &dyn Store, scope: CliScope, cli: &str) -> Result<Vec<String>> {
    let name = normalize_cli(cli)?;
    let mut current = load_scope(store, scope)?;
    if !current.iter().any(|existing| cli_matches(existing, &name)) {
        current.push(name);
    }
    save_scope(store, scope, &current)
}

/// Strip `.exe` / `.cmd` / `.bat` suffix on Windows for matching, and drop any directory prefix.
pub fn base_name(cli: &str) -> &str {
    let leaf = cli.rsplit(['/', '\\']).next().unwrap_or(cli);
    if cfg!(windows) {
        for suffix in [".exe", ".cmd", ".bat", ".EXE", ".CMD", ".BAT"] {
            if let Some(stripped) = leaf.strip_suffix(suffix) {
                return stripped;
            }
        }
    }
    leaf
}

pub fn cli_matches(allowed: &str, candidate: &str) -> bool {
    if cfg!(windows) {
        base_name(allowed).eq_ignore_ascii_case(base_name(candidate))
    } else {
        base_name(allowed) == base_name(candidate)
    }
}

pub fn is_allowed(allowed_clis: &[String], candidate: &str) -> bool {
    allowed_clis.iter().any(|a| cli_matches(a, candidate))
}

/// Splits all known credential paths into `(denied, allowed)` based on `allowed_clis`.
/// `ALWAYS_DENIED_SECRETS` are always placed in `denied` and never unlocked.
pub fn credential_paths(home: &Path, allowed_clis: &[String]) -> (Vec<PathBuf>, Vec<PathBuf>) {
    let mut denied = Vec::new();
    let mut allowed = Vec::new();
    for (rel, owners) in CREDENTIAL_RULES {
        let path = home.join(rel);
        if owners.iter().any(|owner| is_allowed(allowed_clis, owner)) {
            allowed.push(path);
        } else {
            denied.push(path);
        }
    }
    for rel in ALWAYS_DENIED_SECRETS {
        denied.push(home.join(rel));
    }
    (denied, allowed)
}

/// True when an environment variable should be stripped because it belongs to an unapproved CLI.
pub fn env_var_blocked(key: &str, allowed_clis: &[String]) -> bool {
    let upper = key.to_ascii_uppercase();
    for (prefix, owners) in SENSITIVE_ENV_PREFIXES {
        let matches = if prefix.ends_with('_') {
            upper.starts_with(prefix)
        } else {
            upper == *prefix
        };
        if matches {
            return !owners.iter().any(|owner| is_allowed(allowed_clis, owner));
        }
    }
    false
}

/// True when an environment variable specifically belongs to one of `allowed_clis`.
pub fn env_var_for_allowed_cli(key: &str, allowed_clis: &[String]) -> bool {
    let upper = key.to_ascii_uppercase();
    for (prefix, owners) in SENSITIVE_ENV_PREFIXES {
        let matches = if prefix.ends_with('_') {
            upper.starts_with(prefix)
        } else {
            upper == *prefix
        };
        if matches {
            return owners.iter().any(|owner| is_allowed(allowed_clis, owner));
        }
    }
    false
}

/// Resolved executable paths and package subtrees for every allowed CLI found on PATH.
#[derive(Debug, Clone, Default)]
pub struct ResolvedClis {
    /// Symlink or direct executable path found on PATH.
    pub binaries: Vec<PathBuf>,
    /// Canonical package root directories (e.g. Homebrew Cellar/opt, nvm, pyenv, rustup) so
    /// wrapper scripts can invoke their bundled interpreter or helper binaries.
    pub package_roots: Vec<PathBuf>,
}

pub fn resolve_allowed_clis(allowed_clis: &[String]) -> ResolvedClis {
    let mut binaries = BTreeSet::new();
    let mut package_roots = BTreeSet::new();
    for cli in allowed_clis {
        let Some(found) = resolve_program(cli) else {
            continue;
        };
        binaries.insert(found.clone());
        if let Ok(real) = found.canonicalize() {
            binaries.insert(real.clone());
            if let Some(root) = package_root(&real) {
                package_roots.insert(root);
            }
        }
        if let Some(root) = package_root(&found) {
            package_roots.insert(root);
        }
    }
    ResolvedClis {
        binaries: binaries.into_iter().collect(),
        package_roots: package_roots.into_iter().collect(),
    }
}

/// Detects the package installation root for a resolved CLI binary so wrappers (such as Homebrew
/// Cellar packages, nvm, pyenv, rustup, mise, asdf) can run their own internal helpers without
/// opening neighboring unapproved packages.
pub fn package_root(path: &Path) -> Option<PathBuf> {
    let comps: Vec<String> = path
        .components()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect();
    // /opt/homebrew/Cellar/<pkg>/<ver>/... or /usr/local/Cellar/<pkg>/<ver>/...
    for marker in ["Cellar", "Caskroom"] {
        if let Some(idx) = comps.iter().position(|c| c == marker)
            && comps.len() > idx + 2
        {
            return Some(comps[..=idx + 2].iter().collect());
        }
    }
    // /opt/homebrew/opt/<pkg>/... or /usr/local/opt/<pkg>/...
    if let Some((idx, _)) = comps.iter().enumerate().find(|(idx, c)| {
        *c == "opt" && *idx > 0 && matches!(comps[*idx - 1].as_str(), "homebrew" | "local")
    }) && comps.len() > idx + 1
    {
        return Some(comps[..=idx + 1].iter().collect());
    }
    // ~/.nvm/versions/<kind>/<ver>/..., ~/.pyenv/versions/<ver>/..., ~/.rustup/toolchains/<tc>/...
    for (parent, depth) in [
        (".nvm", 3usize),
        (".pyenv", 2),
        (".rustup", 2),
        (".volta", 3),
        (".asdf", 3),
        ("mise", 3),
        (".bun", 1),
        (".deno", 1),
    ] {
        if let Some(idx) = comps.iter().position(|c| c == parent)
            && comps.len() > idx + depth
        {
            return Some(comps[..=idx + depth].iter().collect());
        }
    }
    None
}

/// Inspects a shell command string and returns the first referenced external CLI that is not in
/// `allowed_clis`, if any. Builtins and executables inside `folders` or temp are governed by the
/// OS sandbox instead.
pub fn first_disallowed_cli(
    command: &str,
    allowed_clis: &[String],
    folders: &[PathBuf],
) -> Option<String> {
    const BUILTINS: &[&str] = &[
        ".", ":", "[", "[[", "alias", "bg", "break", "builtin", "case", "cd", "command",
        "continue", "declare", "echo", "eval", "exec", "exit", "export", "false", "fg", "for",
        "function", "getopts", "hash", "if", "jobs", "kill", "let", "local", "printf", "pwd",
        "read", "readonly", "return", "select", "set", "shift", "source", "test", "then", "time",
        "trap", "true", "type", "typeset", "ulimit", "umask", "unalias", "unset", "until", "wait",
        "while", // Core POSIX utilities commonly invoked inside shell snippets
        "awk", "basename", "cat", "chmod", "chown", "cmp", "comm", "cp", "cut", "date", "dirname",
        "du", "df", "find", "grep", "egrep", "fgrep", "head", "id", "ln", "ls", "mkdir", "mktemp",
        "mv", "od", "paste", "pgrep", "ps", "readlink", "realpath", "rm", "rmdir", "sed", "seq",
        "sleep", "sort", "split", "stat", "tail", "tee", "touch", "tr", "uname", "uniq", "wc",
        "which", "whoami", "xargs", "yes",
    ];
    let tmp = super::real(&std::env::temp_dir());
    let parsed = crate::evaluator::shell::parse(command);
    for cmd in &parsed.commands {
        // Strip wrappers such as `env`, `exec`, `command`, `xargs`, `time`, `nohup`, `sudo`.
        let words = cmd.unwrapped();
        let Some(first) = words.first() else {
            continue;
        };
        let word = first.text.as_str();
        if word.starts_with("./") || word.starts_with("../") || word.starts_with('$') {
            continue;
        }
        let name = base_name(word);
        if name.is_empty() || BUILTINS.contains(&name) || is_allowed(allowed_clis, name) {
            continue;
        }
        // Only exempt absolute paths that live inside the workspace folders or temp.
        if Path::new(word).is_absolute() {
            let resolved = super::real(Path::new(word));
            let in_workspace = resolved.starts_with(&tmp)
                || folders.iter().any(|f| resolved.starts_with(super::real(f)));
            if in_workspace {
                continue;
            }
        }
        return Some(name.to_string());
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::adapters::sqlite::SqliteStore;

    #[test]
    fn normalizes_and_rejects_bad_cli_names() {
        assert_eq!(normalize_cli(" az ").unwrap(), "az");
        assert_eq!(normalize_cli("python3.12").unwrap(), "python3.12");
        assert!(normalize_cli("").is_err());
        assert!(normalize_cli("-rf").is_err());
        assert!(normalize_cli("/usr/bin/az").is_err());
        assert!(normalize_cli("az group").is_err());
        assert!(normalize_cli("az;rm").is_err());
    }

    #[test]
    fn persists_and_merges_global_workspace_and_session_scopes() {
        let store = SqliteStore::open_in_memory().unwrap();
        let ws = WorkspaceId::new();
        let session = SessionId::new();
        grant(&store, CliScope::Global, "gh").unwrap();
        grant(&store, CliScope::Workspace(ws), "az").unwrap();
        grant(&store, CliScope::Session(session), "kubectl").unwrap();

        let loaded = AllowedClis::load(&store, Some(ws), Some(session)).unwrap();
        assert!(loaded.contains("git"));
        assert!(loaded.contains("gh"));
        assert!(loaded.contains("az"));
        assert!(loaded.contains("kubectl"));
        assert!(!loaded.contains("aws"));

        let other = AllowedClis::load(&store, None, None).unwrap();
        assert!(other.contains("gh"));
        assert!(!other.contains("az"));
        assert!(!other.contains("kubectl"));
    }

    #[test]
    fn credentials_and_env_vars_unlock_only_for_approved_clis() {
        let home = Path::new("/Users/dev");
        let base: Vec<String> = DEFAULT_CLIS.iter().map(|s| (*s).to_string()).collect();
        let (denied, allowed) = credential_paths(home, &base);
        assert!(denied.contains(&home.join(".azure")));
        assert!(denied.contains(&home.join(".aws")));
        assert!(denied.contains(&home.join(".ssh")));
        assert!(denied.contains(&home.join(".config/gh")));
        assert!(denied.contains(&home.join(".claude")));
        assert!(!allowed.contains(&home.join(".azure")));
        assert!(env_var_blocked("AZURE_CLIENT_SECRET", &base));
        assert!(env_var_blocked("AWS_SECRET_ACCESS_KEY", &base));
        assert!(env_var_blocked("GH_TOKEN", &base));
        assert!(!env_var_blocked("PATH", &base));

        let mut with_az = base.clone();
        with_az.push("az".into());
        let (denied, allowed) = credential_paths(home, &with_az);
        assert!(!denied.contains(&home.join(".azure")));
        assert!(allowed.contains(&home.join(".azure")));
        assert!(denied.contains(&home.join(".aws")));
        assert!(!env_var_blocked("AZURE_CLIENT_SECRET", &with_az));
        assert!(env_var_blocked("AWS_SECRET_ACCESS_KEY", &with_az));
    }

    #[test]
    fn detects_disallowed_clis_in_shell_commands() {
        let base: Vec<String> = DEFAULT_CLIS.iter().map(|s| (*s).to_string()).collect();
        // An absolute path needs a drive on Windows.
        let root = if cfg!(windows) {
            "C:/work/repo"
        } else {
            "/work/repo"
        };
        let workspace = [PathBuf::from(root)];
        assert_eq!(
            first_disallowed_cli("git status && cargo test", &base, &workspace),
            None
        );
        assert_eq!(
            first_disallowed_cli("python3 script.py", &base, &workspace),
            None
        );
        assert_eq!(
            first_disallowed_cli("./run.sh --flag", &base, &workspace),
            None
        );
        assert_eq!(
            first_disallowed_cli(&format!("{root}/scripts/check.sh"), &base, &workspace),
            None
        );
        assert_eq!(
            first_disallowed_cli("az group list", &base, &workspace),
            Some("az".to_string())
        );
        assert_eq!(
            first_disallowed_cli("env az group list", &base, &workspace),
            Some("az".to_string())
        );
        assert_eq!(
            first_disallowed_cli("exec kubectl get pods", &base, &workspace),
            Some("kubectl".to_string())
        );
        assert_eq!(
            first_disallowed_cli(
                "/Applications/Docker.app/Contents/Resources/bin/docker ps",
                &base,
                &workspace
            ),
            Some("docker".to_string())
        );
        assert_eq!(
            first_disallowed_cli(
                "git status && /opt/homebrew/bin/kubectl get pods",
                &base,
                &workspace
            ),
            Some("kubectl".to_string())
        );
        let mut with_az = base.clone();
        with_az.push("az".into());
        assert_eq!(
            first_disallowed_cli("az group list", &with_az, &workspace),
            None
        );
    }

    #[test]
    fn finds_homebrew_and_toolchain_package_roots() {
        assert_eq!(
            package_root(Path::new("/opt/homebrew/Cellar/azure-cli/2.67.0/bin/az")),
            Some(PathBuf::from("/opt/homebrew/Cellar/azure-cli/2.67.0"))
        );
        assert_eq!(
            package_root(Path::new("/opt/homebrew/opt/node/bin/node")),
            Some(PathBuf::from("/opt/homebrew/opt/node"))
        );
        assert_eq!(
            package_root(Path::new(
                "/Users/dev/.rustup/toolchains/stable-aarch64-apple-darwin/bin/rustc"
            )),
            Some(PathBuf::from(
                "/Users/dev/.rustup/toolchains/stable-aarch64-apple-darwin"
            ))
        );
    }
}
