//! What Ataraxia's sandbox backends hide and allow: credentials, the environment variables that
//! carry them, OS binaries that would leave the sandbox, and the CLIs of a confined harness.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use crate::adapters::agents::process::resolve_program;

/// The CLIs a harness that runs inside Ataraxia's sandbox (OpenCode) may start itself. Commands
/// run for the agents (`run_outside_sandbox`, monitors) and the workspace terminal run any CLI.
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
    (".supabase", &["supabase"]),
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

/// Sensitive paths under the user's home that are never unlocked by any CLI approval (OS keychains
/// and harness authentication stores).
pub const ALWAYS_DENIED_SECRETS: &[&str] = &[
    "Library/Keychains",
    ".claude",
    ".codex/auth.json",
    ".cursor",
    ".gemini",
];

/// Beginnings of the names of the harnesses' homes, which hold their sign-ins (`.codex-work`,
/// `.claude.json`, `.copilot-cli-access-token`).
const HARNESS_HOMES: &[&str] = &[
    ".claude", ".codex", ".cursor", ".gemini", ".grok", ".copilot",
];

/// Words in a name that say it holds a secret.
const SECRET_WORDS: &[&str] = &[
    "token",
    "credential",
    "secret",
    "password",
    "passwd",
    "apikey",
    "api_key",
    "api-key",
    "auth",
];

/// Endings of key, certificate and password-store files.
const SECRET_ENDINGS: &[&str] = &[".pem", ".key", ".p12", ".pfx", ".jks", ".keystore", ".kdbx"];

/// Folders and files of CLIs whose names do not say they hold sign-ins.
const SECRET_NAMES: &[&str] = &[
    ".cloudflared",
    ".infisical",
    ".kaggle",
    ".huggingface",
    ".pulumi",
    ".expo",
    ".boto",
    ".s3cfg",
    ".databrickscfg",
    ".snowsql",
    ".terraformrc",
    "configstore",
    "github-copilot",
];

/// Whether an entry of the home holds a secret, judging by its name: whatever tool wrote it, a
/// sandbox writes its own in its home and never reads the developer's.
pub fn looks_secret(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    HARNESS_HOMES.iter().any(|home| name.starts_with(home))
        || SECRET_WORDS.iter().any(|word| name.contains(word))
        || SECRET_ENDINGS.iter().any(|ending| name.ends_with(ending))
        || SECRET_NAMES.contains(&name.as_str())
}

/// The folders of the home where tools keep their files: their entries are looked at too.
pub const SETTINGS_DIRS: &[&str] = &[".config", "AppData/Roaming"];

/// The entries of `home` (and of its `SETTINGS_DIRS`) that `looks_secret`.
pub fn secret_entries(home: &Path) -> Vec<PathBuf> {
    std::iter::once(home.to_path_buf())
        .chain(SETTINGS_DIRS.iter().map(|dir| home.join(dir)))
        .filter_map(|dir| std::fs::read_dir(dir).ok())
        .flat_map(|entries| entries.flatten())
        .filter(|entry| looks_secret(&entry.file_name().to_string_lossy()))
        .map(|entry| entry.path())
        .collect()
}

/// OS binaries that would leave the sandbox (the keychain, AppleScript, launchd, privilege
/// changes, the clipboard): denied in every sandbox, whatever else runs there.
pub const ESCAPE_BINARIES: &[&str] = &[
    "sudo",
    "su",
    "security",
    "osascript",
    "networksetup",
    "dscl",
    "open",
    "launchctl",
    "pbpaste",
    "pbcopy",
    "crontab",
    "screencapture",
];

/// Sensitive OS-bundled binaries under `/usr/bin` (and `/bin`) that a confined harness cannot run
/// unless they are among its CLIs: `ESCAPE_BINARIES` and the network and remote-access ones.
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
/// `ALWAYS_DENIED_SECRETS` and what `looks_secret` in the home are always placed in `denied` and
/// never unlocked.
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
    for path in secret_entries(home) {
        if !denied.contains(&path) && !allowed.contains(&path) {
            denied.push(path);
        }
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

#[cfg(test)]
mod tests {
    use super::*;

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
    fn whatever_holds_a_secret_in_the_home_is_denied_by_its_name() {
        for name in [
            ".codex-pessoal",
            ".claude.json",
            ".copilot-cli-access-token",
            ".cloudflared",
            ".infisical",
            "configstore",
            "github-copilot",
            ".authinfo",
            "service-account.json.key",
            "deploy.pem",
            "my_secrets",
        ] {
            assert!(looks_secret(name), "{name}");
        }
        for name in [
            ".zshrc",
            ".gitconfig",
            ".cargo",
            ".rustup",
            ".nvm",
            "fish",
            "git",
            "opencode",
            "Library",
        ] {
            assert!(!looks_secret(name), "{name}");
        }

        let home = tempfile::tempdir().unwrap();
        let home = home.path();
        std::fs::create_dir_all(home.join(".codex-pessoal")).unwrap();
        std::fs::create_dir_all(home.join(".config/configstore")).unwrap();
        std::fs::create_dir_all(home.join(".config/fish")).unwrap();
        std::fs::write(home.join(".copilot-cli-access-token"), "t").unwrap();
        std::fs::write(home.join(".zshrc"), "").unwrap();
        let (denied, _) = credential_paths(home, &[]);
        for path in [
            ".codex-pessoal",
            ".config/configstore",
            ".copilot-cli-access-token",
        ] {
            assert!(denied.contains(&home.join(path)), "{path}");
        }
        assert!(!denied.contains(&home.join(".config/fish")));
        assert!(!denied.contains(&home.join(".zshrc")));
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
