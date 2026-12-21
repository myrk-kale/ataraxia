//! Ataraxia's own OS sandbox: OpenCode's isolation, and the workspace sandbox where
//! `run_outside_sandbox`, monitors and the workspace terminal run.
//!
//! Policy:
//! - Writes stay inside the chat's workspace folders, temporary folders and `own` (the harness's
//!   data, or the workspace sandbox's home). Git hooks and worktree `.git` pointers stay
//!   read-only. Only the interactive workspace terminal can edit the local Git configuration.
//! - Credential directories, harness auth stores, Ataraxia's session MCP config dir (bearer tokens),
//!   and ambient env tokens are denied (read & write). The workspace sandbox (`any_cli`) keeps its
//!   logins in its own home instead, so no credential of the real home is ever opened there.
//! - A confined harness runs only its CLIs: third-party CLI binary directories and sensitive OS
//!   binaries are denied for both execution and reading (preventing copy-to-/tmp bypasses). The
//!   workspace sandbox runs every CLI but `policy::ESCAPE_BINARIES`.
//! - Network is controlled by `network` (open for `run_outside_sandbox`, monitors and OpenCode).

#[cfg(target_os = "linux")]
mod linux;
pub(crate) mod policy;
#[cfg(windows)]
mod windows;

use crate::domain::{Error, ErrorCode, Result};
use std::path::{Path, PathBuf};

#[cfg(windows)]
pub use windows::run_windows_sandbox;

#[cfg(target_os = "macos")]
pub(super) const SANDBOX_EXEC: &str = "/usr/bin/sandbox-exec";

/// Directories where user-installed third-party CLIs live on macOS; denied for execution and data
/// reads by default and selectively reopened for CLIs in `allowed_clis`.
#[cfg(target_os = "macos")]
const THIRD_PARTY_BIN_DIRS: &[&str] = &[
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/opt/homebrew/Caskroom",
    "/usr/local/bin",
    "/usr/local/sbin",
    "/usr/local/Caskroom",
    "/Applications/Docker.app/Contents/Resources/bin",
];

/// Directories under `$HOME` where third-party CLIs/toolchains live.
#[cfg(unix)]
const HOME_BIN_DIRS: &[&str] = &[
    ".local/bin",
    "bin",
    ".cargo/bin",
    "go/bin",
    ".bun/bin",
    ".deno/bin",
    ".npm-global/bin",
    "google-cloud-sdk/bin",
    "Library/Python",
    ".nvm",
    ".pyenv",
    ".volta",
    ".asdf",
    ".local/share/mise",
];

/// What the sandbox lets a confined process read, write and execute.
#[derive(Debug, Clone)]
#[cfg_attr(windows, derive(serde::Serialize, serde::Deserialize))]
pub(crate) struct Confinement {
    /// The chat's writable folders: the project and the workspace's other repositories and files.
    pub folders: Vec<PathBuf>,
    /// The harness's own configuration, data and caches.
    pub own: Vec<PathBuf>,
    pub home: PathBuf,
    pub read_only: Vec<PathBuf>,
    /// Extra read-only directories exposed inside the sandbox (such as the `filtered_path` temp
    /// directory on Linux/Windows).
    pub extra_ro_binds: Vec<PathBuf>,
    /// Extra paths denied for reading and writing (e.g. Ataraxia's session config dir holding MCP
    /// bearer tokens).
    pub denied_read_paths: Vec<PathBuf>,
    /// The CLIs a confined harness may run. Ignored when `any_cli`.
    pub allowed_clis: Vec<String>,
    /// The workspace sandbox: every CLI runs but `policy::ESCAPE_BINARIES`, and no credential of
    /// the real home is readable, since its logins live in its own home (one of `own`).
    pub any_cli: bool,
    /// The interactive terminal may update local Git settings, including remotes.
    pub allow_git_config_writes: bool,
    /// Extra executable paths or directories always allowed (e.g. the harness binary itself).
    pub extra_exec: Vec<PathBuf>,
    /// Extra directories denied for execution and reading (used in tests to verify kernel
    /// enforcement without touching system folders).
    pub extra_denied_exec: Vec<PathBuf>,
    /// Whether outbound network access is open (true for `run_outside_sandbox` and OpenCode).
    pub network: bool,
    /// Temporary directory inside the chat's worktree (`.ataraxia/tmp`), kept writable inside the
    /// sandbox and exported as `TMPDIR` on Linux bwrap.
    #[cfg_attr(windows, serde(default))]
    pub tmp_dir: Option<PathBuf>,
    #[cfg(windows)]
    pub profile_env: Vec<String>,
}

fn failure(message: impl std::fmt::Display) -> Error {
    Error::new(ErrorCode::Unsupported, format!("Sandbox: {message}"))
}

impl Confinement {
    /// The credential paths under `home`, as `(denied, allowed)`.
    /// A folder the chat works in, or the sandbox's own, is never denied, whatever its name.
    pub(crate) fn credentials(&self, home: &Path) -> (Vec<PathBuf>, Vec<PathBuf>) {
        let (mut denied, allowed) = if self.any_cli {
            (policy::credential_paths(home, &[]).0, Vec::new())
        } else {
            policy::credential_paths(home, &self.allowed_clis)
        };
        let used: Vec<PathBuf> = self
            .folders
            .iter()
            .chain(&self.own)
            .map(|path| real(path))
            .collect();
        denied.retain(|secret| {
            let secret = real(secret);
            !used.iter().any(|path| path.starts_with(&secret))
        });
        (denied, allowed)
    }

    /// Where the CLIs of a confined harness are; nothing for the workspace sandbox, which runs all.
    pub(crate) fn resolved_clis(&self) -> policy::ResolvedClis {
        if self.any_cli {
            policy::ResolvedClis::default()
        } else {
            policy::resolve_allowed_clis(&self.allowed_clis)
        }
    }

    /// Whether the OS binary `bin` (one of `policy::SENSITIVE_SYSTEM_BINARIES`, say) may run.
    #[cfg_attr(windows, allow(dead_code))]
    pub(crate) fn runs_system_binary(&self, bin: &str) -> bool {
        if self.any_cli {
            !policy::ESCAPE_BINARIES.contains(&bin)
        } else {
            policy::is_allowed(&self.allowed_clis, bin)
        }
    }
}

/// `PATH` for the workspace sandbox, which runs every CLI: the developer's own.
pub(crate) fn open_path() -> String {
    super::process::enriched_path()
        .to_string_lossy()
        .into_owned()
}

#[cfg(target_os = "macos")]
fn quoted(path: &Path) -> Result<String> {
    let text = path
        .to_str()
        .filter(|text| !text.contains(['"', '\\', '\n']))
        .ok_or_else(|| failure(format!("unsupported path {}", path.display())))?;
    Ok(format!("\"{text}\""))
}

/// Canonicalizes `path` as the kernel sees it. When `path` does not exist yet, canonicalizes the
/// nearest existing ancestor and re-attaches the remaining segments so `/var` -> `/private/var`
/// symlinks still match Seatbelt rules.
pub(crate) fn real(path: &Path) -> PathBuf {
    if let Ok(canon) = path.canonicalize() {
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
        if let Ok(mut canon) = cur.canonicalize() {
            for seg in tail.into_iter().rev() {
                canon.push(seg);
            }
            return canon;
        }
    }
    path.to_path_buf()
}

/// Builds a temporary directory populated with symlinks to only the resolved allowed CLIs, and
/// returns `(temp_dir_guard, PATH_value)`. Keep the `TempDir` alive for the lifetime of the child.
#[cfg(unix)]
pub(crate) fn filtered_path(allowed_clis: &[String]) -> Result<(tempfile::TempDir, String)> {
    use std::os::unix::fs::symlink;
    let dir = tempfile::Builder::new()
        .prefix("ataraxia-cli-path-")
        .tempdir()
        .map_err(failure)?;
    for cli in allowed_clis {
        let Some(target) = super::process::resolve_program(cli) else {
            continue;
        };
        let link = dir.path().join(policy::base_name(cli));
        if !link.exists() {
            let _ = symlink(&target, &link);
        }
    }
    let path = format!("{}:/usr/bin:/bin", dir.path().display());
    Ok((dir, path))
}

#[cfg(windows)]
pub(crate) fn filtered_path(allowed_clis: &[String]) -> Result<(tempfile::TempDir, String)> {
    let dir = tempfile::Builder::new()
        .prefix("ataraxia-cli-path-")
        .tempdir()
        .map_err(failure)?;
    let mut entries = vec![dir.path().to_path_buf()];
    if let Some(root) = std::env::var_os("SystemRoot") {
        let root = PathBuf::from(root);
        entries.push(root.join("System32"));
        entries.push(root);
    }
    for cli in allowed_clis {
        if let Some(target) = super::process::resolve_program(cli)
            && let Some(parent) = target.parent()
            && !entries.iter().any(|p| p == parent)
        {
            entries.push(parent.to_path_buf());
        }
    }
    let joined = std::env::join_paths(entries)
        .map_err(failure)?
        .to_string_lossy()
        .into_owned();
    Ok((dir, joined))
}

#[cfg(target_os = "macos")]
impl Confinement {
    pub(super) fn profile(&self, program: Option<&Path>) -> Result<String> {
        let home = real(&self.home);
        let (denied_creds, allowed_creds) = self.credentials(&home);
        let resolved = self.resolved_clis();

        let mut text = String::from(
            "(version 1)\n(allow default)\n(deny file-write*)\n(allow file-write*\n  \
             (literal \"/dev/null\") (literal \"/dev/zero\") (literal \"/dev/dtracehelper\")\n  \
             (regex #\"^/dev/tty\") (regex #\"^/dev/fd/\")\n  \
             (subpath \"/private/tmp\") (subpath \"/private/var/folders\")",
        );
        for path in self
            .folders
            .iter()
            .chain(&self.own)
            .chain(&allowed_creds)
            .chain(self.tmp_dir.iter())
        {
            text.push_str(&format!("\n  (subpath {})", quoted(&real(path))?));
        }
        text.push_str(")\n(deny file-write*");
        let mut protected_git_dirs: Vec<PathBuf> = Vec::new();
        for folder in &self.folders {
            let folder = real(folder);
            let dot_git = folder.join(".git");
            if dot_git.is_file() {
                // Git worktrees store a `.git` pointer file; keep it read-only so hooks cannot be
                // redirected into a writable temp directory.
                text.push_str(&format!("\n  (literal {})", quoted(&dot_git)?));
                if let Some(common) = crate::app::worktrees::common_git_dir(&folder)
                    && !protected_git_dirs.contains(&common)
                {
                    protected_git_dirs.push(common);
                }
            } else if dot_git.is_dir() {
                if !protected_git_dirs.contains(&dot_git) {
                    protected_git_dirs.push(dot_git);
                }
            } else if folder.file_name().and_then(|n| n.to_str()) == Some(".git") {
                // A common `.git` directory mounted directly for a linked worktree keeps its hooks
                // and config protected just like a normal checkout.
                if !protected_git_dirs.contains(&folder) {
                    protected_git_dirs.push(folder.clone());
                }
            } else {
                // Even if `.git` does not exist yet, keep `<folder>/.git/hooks` and `config`
                // protected as before.
                if !protected_git_dirs.contains(&dot_git) {
                    protected_git_dirs.push(dot_git);
                }
            }
        }
        for git_dir in &protected_git_dirs {
            text.push_str(&format!(
                "\n  (subpath {})",
                quoted(&git_dir.join("hooks"))?
            ));
            if !self.allow_git_config_writes {
                text.push_str(&format!(
                    "\n  (literal {})",
                    quoted(&git_dir.join("config"))?
                ));
            }
        }
        for path in &self.read_only {
            text.push_str(&format!("\n  (subpath {})", quoted(&real(path))?));
        }
        text.push_str(")\n");

        if !self.network {
            text.push_str(
                "(deny network*)\n\
                 (allow network* (remote ip \"localhost:*\") (local ip \"localhost:*\"))\n",
            );
        }

        // Prevent LaunchServices breakout (launching GUI apps or `.command` scripts outside Seatbelt).
        text.push_str(
            "(deny mach-lookup\n  \
             (global-name \"com.apple.coreservices.launchservicesd\")\n  \
             (global-name-prefix \"com.apple.lsd.\"))\n",
        );

        // Block reading and writing credentials of every non-approved CLI, always-denied secrets
        // (Keychains, harness auth), and Ataraxia's own session MCP config directory (bearer tokens).
        if !denied_creds.is_empty() || !self.denied_read_paths.is_empty() {
            text.push_str("(deny file-read* file-write*");
            for secret in denied_creds.iter().chain(&self.denied_read_paths) {
                text.push_str(&format!("\n  (subpath {})", quoted(&real(secret))?));
            }
            text.push_str(")\n");
        }

        // The workspace sandbox runs every CLI: only what would leave the sandbox is denied.
        if self.any_cli {
            let mut denied = String::new();
            for dir in &self.extra_denied_exec {
                denied.push_str(&format!("\n  (subpath {})", quoted(&real(dir))?));
            }
            for bin in policy::ESCAPE_BINARIES {
                for base in ["/usr/bin", "/bin"] {
                    let candidate = Path::new(base).join(bin);
                    if candidate.exists() {
                        denied.push_str(&format!("\n  (literal {})", quoted(&candidate)?));
                    }
                }
            }
            // A rule with no filter would match everything.
            if !denied.is_empty() {
                text.push_str(&format!("(deny process-exec file-read-data{denied})\n"));
            }
            return Ok(text);
        }

        // Deny execution AND data reads of third-party CLI binaries/libexec trees and sensitive
        // OS binaries so disallowed CLIs cannot be copied into /tmp or loaded by python3/node.
        // Shared libraries under `/opt/homebrew/(Cellar|opt)/*/lib` remain readable for approved CLIs.
        text.push_str(
            "(deny process-exec file-read-data\n  \
             (regex #\"^/opt/homebrew/(Cellar|opt)/[^/]+/([^/]+/)?(bin|sbin|libexec)(/|$)\")\n  \
             (regex #\"^/usr/local/(Cellar|opt)/[^/]+/([^/]+/)?(bin|sbin|libexec)(/|$)\")",
        );
        for dir in THIRD_PARTY_BIN_DIRS {
            text.push_str(&format!("\n  (subpath {})", quoted(Path::new(dir))?));
        }
        for rel in HOME_BIN_DIRS {
            text.push_str(&format!("\n  (subpath {})", quoted(&home.join(rel))?));
        }
        for dir in &self.extra_denied_exec {
            text.push_str(&format!("\n  (subpath {})", quoted(&real(dir))?));
        }
        for bin in policy::SENSITIVE_SYSTEM_BINARIES {
            if !self.runs_system_binary(bin) {
                for base in ["/usr/bin", "/bin"] {
                    let candidate = Path::new(base).join(bin);
                    if candidate.exists() {
                        text.push_str(&format!("\n  (literal {})", quoted(&candidate)?));
                    }
                }
            }
        }
        text.push_str(")\n");

        // Re-allow execution and reads for workspace folders, harness own data, temp, resolved
        // allowed CLIs (including their package subtrees such as Homebrew Cellar/opt), and the
        // launched program itself.
        text.push_str(
            "(allow process-exec file-read-data\n  \
             (subpath \"/private/tmp\") (subpath \"/private/var/folders\")",
        );
        for path in self
            .folders
            .iter()
            .chain(&self.own)
            .chain(&self.read_only)
            .chain(&self.extra_ro_binds)
        {
            text.push_str(&format!("\n  (subpath {})", quoted(&real(path))?));
        }
        for root in &resolved.package_roots {
            text.push_str(&format!("\n  (subpath {})", quoted(&real(root))?));
        }
        for bin in &resolved.binaries {
            text.push_str(&format!("\n  (literal {})", quoted(bin)?));
            let canonical = real(bin);
            if canonical != *bin {
                text.push_str(&format!("\n  (literal {})", quoted(&canonical)?));
            }
        }
        for path in self.extra_exec.iter().map(PathBuf::as_path).chain(program) {
            let canonical = real(path);
            if canonical.is_dir() {
                text.push_str(&format!("\n  (subpath {})", quoted(&canonical)?));
            } else {
                text.push_str(&format!("\n  (literal {})", quoted(path)?));
                if canonical != *path {
                    text.push_str(&format!("\n  (literal {})", quoted(&canonical)?));
                }
                if let Some(root) = policy::package_root(&canonical) {
                    text.push_str(&format!("\n  (subpath {})", quoted(&real(&root))?));
                }
            }
        }
        text.push_str(")\n");
        Ok(text)
    }

    /// The command that runs `program` inside the sandbox. It first proves the profile loads,
    /// so a machine that cannot sandbox fails here with the reason.
    pub(crate) fn wrap(
        &self,
        program: PathBuf,
        args: Vec<String>,
    ) -> Result<(PathBuf, Vec<String>)> {
        let profile = self.profile(Some(&program))?;
        let probe = std::process::Command::new(SANDBOX_EXEC)
            .args(["-p", &profile, "/usr/bin/true"])
            .output()
            .map_err(failure)?;
        if !probe.status.success() {
            return Err(failure(String::from_utf8_lossy(&probe.stderr).trim()));
        }
        let mut wrapped = vec!["-p".to_string(), profile, program.to_string_lossy().into()];
        wrapped.extend(args);
        Ok((PathBuf::from(SANDBOX_EXEC), wrapped))
    }
}

#[cfg(all(test, any(target_os = "macos", target_os = "linux")))]
mod tests {
    use super::*;
    use std::fs;
    use std::process::Command;

    /// The temporary folders are writable, so the test works in the build folder instead.
    fn outside_temp() -> PathBuf {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("target/sandbox-tests");
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn base_confinement(project: PathBuf, own: PathBuf, home: PathBuf) -> Confinement {
        Confinement {
            folders: vec![project],
            own: vec![own],
            home,
            read_only: vec![],
            extra_ro_binds: vec![],
            denied_read_paths: vec![],
            allowed_clis: policy::DEFAULT_CLIS.iter().map(|s| (*s).into()).collect(),
            any_cli: false,
            allow_git_config_writes: false,
            extra_exec: vec![],
            extra_denied_exec: vec![],
            network: true,
            tmp_dir: None,
        }
    }

    #[test]
    fn the_real_homes_secrets_are_denied_but_never_a_folder_the_chat_works_in() {
        let root = tempfile::tempdir().unwrap();
        let home = root.path().join("home");
        for dir in [".codex-pessoal", "auth-service", ".cloudflared"] {
            fs::create_dir_all(home.join(dir)).unwrap();
        }
        let mut confinement = base_confinement(
            home.join("auth-service"),
            root.path().join("sandbox-home"),
            home.clone(),
        );
        confinement.any_cli = true;
        let (denied, _) = confinement.credentials(&home);
        assert!(denied.contains(&home.join(".codex-pessoal")));
        assert!(denied.contains(&home.join(".cloudflared")));
        assert!(!denied.contains(&home.join("auth-service")));
    }

    #[test]
    fn terminal_allows_local_git_config_writes_and_protects_hooks() {
        let root = tempfile::tempdir().unwrap();
        let project = real(root.path()).join("project");
        fs::create_dir(&project).unwrap();
        let mut confinement = base_confinement(
            project.clone(),
            project.join("sandbox-home"),
            project.join("developer-home"),
        );
        confinement.any_cli = true;

        let git = |args: &[&str]| {
            Command::new("git")
                .args(args)
                .current_dir(&project)
                .output()
                .unwrap()
        };
        assert!(git(&["init", "--template="]).status.success());
        fs::create_dir(project.join(".git/hooks")).unwrap();
        assert!(
            git(&["remote", "add", "origin", "https://example.com/old.git"])
                .status
                .success()
        );

        let new_url = "https://example.com/new.git";
        for allowed in [false, true] {
            confinement.allow_git_config_writes = allowed;
            let (program, args) = confinement
                .wrap(
                    "/bin/sh".into(),
                    vec![
                        "-c".into(),
                        "if echo forbidden > .git/hooks/pre-commit; then exit 2; fi; git remote set-url origin \"$1\"".into(),
                        "sh".into(),
                        new_url.into(),
                    ],
                )
                .unwrap();
            let result = Command::new(program)
                .args(args)
                .current_dir(&project)
                .output()
                .unwrap();
            assert_eq!(
                result.status.code(),
                Some(if allowed { 0 } else { 128 }),
                "{}",
                String::from_utf8_lossy(&result.stderr)
            );
        }
        let result = git(&["remote", "get-url", "origin"]);
        assert!(result.status.success());
        assert_eq!(String::from_utf8_lossy(&result.stdout).trim(), new_url);
    }

    #[test]
    fn commands_write_only_where_the_chat_works_and_cannot_read_credentials() {
        let root = tempfile::Builder::new()
            .prefix("sandbox-test")
            .tempdir_in(outside_temp())
            .unwrap();
        let root = root.path().canonicalize().unwrap();
        let home = root.join("home");
        let project = root.join("project");
        let own = root.join("own");
        let mcp_cfg = root.join("mcp-config");
        for dir in [
            home.join(".ssh"),
            home.join(".azure"),
            home.join(".aws"),
            project.join(".git/hooks"),
            own.clone(),
            mcp_cfg.clone(),
        ] {
            fs::create_dir_all(dir).unwrap();
        }
        fs::write(home.join(".ssh/id_ed25519"), "secret").unwrap();
        fs::write(home.join(".azure/accessTokens.json"), "az-secret").unwrap();
        fs::write(home.join(".aws/credentials"), "aws-secret").unwrap();
        fs::write(mcp_cfg.join("mcp.json"), "bearer-token").unwrap();
        fs::write(project.join("visible"), "ok").unwrap();
        let mut confinement = base_confinement(project.clone(), own.clone(), home.clone());
        confinement.denied_read_paths.push(mcp_cfg.clone());
        let (program, args) = confinement
            .wrap("/bin/sh".into(), vec!["-c".into(), String::new()])
            .unwrap();
        let run = |script: &str| {
            let mut args = args.clone();
            *args.last_mut().unwrap() = script.into();
            Command::new(&program)
                .args(args)
                .current_dir(&project)
                .output()
                .unwrap()
                .status
                .success()
        };
        assert!(run("echo new > written && cat visible"));
        assert!(run(&format!("echo data > {}/cache", own.display())));
        assert!(run("echo tmp > \"$(mktemp)\""));
        assert!(!run(&format!("echo x > {}/outside", root.display())));
        assert!(!run("echo x > .git/config"));
        assert!(!run("echo x > .git/hooks/pre-commit"));
        assert!(!run(&format!("cat {}/.ssh/id_ed25519", home.display())));
        assert!(!run(&format!(
            "cat {}/.azure/accessTokens.json",
            home.display()
        )));
        assert!(!run(&format!("cat {}/.aws/credentials", home.display())));
        assert!(!run(&format!("cat {}/mcp.json", mcp_cfg.display())));
        assert!(!root.join("outside").exists());
    }

    #[test]
    fn approving_a_cli_unlocks_only_its_own_credentials() {
        let root = tempfile::Builder::new()
            .prefix("sandbox-cred-unlock")
            .tempdir_in(outside_temp())
            .unwrap();
        let root = root.path().canonicalize().unwrap();
        let home = root.join("home");
        let project = root.join("project");
        let own = root.join("own");
        for dir in [
            home.join(".azure"),
            home.join(".aws"),
            project.clone(),
            own.clone(),
        ] {
            fs::create_dir_all(dir).unwrap();
        }
        fs::write(home.join(".azure/accessTokens.json"), "az-token").unwrap();
        fs::write(home.join(".aws/credentials"), "aws-token").unwrap();

        let mut confinement = base_confinement(project.clone(), own, home.clone());
        confinement.allowed_clis.push("az".into());
        let (program, args) = confinement
            .wrap("/bin/sh".into(), vec!["-c".into(), String::new()])
            .unwrap();
        let run = |script: &str| {
            let mut args = args.clone();
            *args.last_mut().unwrap() = script.into();
            Command::new(&program)
                .args(args)
                .current_dir(&project)
                .output()
                .unwrap()
                .status
                .success()
        };
        assert!(run(&format!(
            "cat {}/.azure/accessTokens.json",
            home.display()
        )));
        assert!(run(&format!(
            "echo refreshed > {}/.azure/token_cache",
            home.display()
        )));
        assert!(!run(&format!("cat {}/.aws/credentials", home.display())));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn python_subprocess_cannot_execute_or_copy_disallowed_cli_or_sensitive_system_binary() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::Builder::new()
            .prefix("sandbox-exec-deny")
            .tempdir_in(outside_temp())
            .unwrap();
        let root = root.path().canonicalize().unwrap();
        let home = root.join("home");
        let project = root.join("project");
        let own = root.join("own");
        let fake_bin = root.join("third-party-bin");
        for dir in [&home, &project, &own, &fake_bin] {
            fs::create_dir_all(dir).unwrap();
        }
        let fake_az = fake_bin.join("az");
        fs::write(&fake_az, "#!/bin/sh\necho az-ran\n").unwrap();
        fs::set_permissions(&fake_az, fs::Permissions::from_mode(0o755)).unwrap();

        let mut confinement = base_confinement(project.clone(), own.clone(), home.clone());
        confinement.extra_denied_exec.push(fake_bin.clone());

        // Direct execution by absolute path must fail.
        let py_script = format!(
            "import subprocess, sys; sys.exit(subprocess.call(['{}']))",
            fake_az.display()
        );
        let (program, args) = confinement
            .wrap("python3".into(), vec!["-c".into(), py_script.clone()])
            .unwrap();
        let out = Command::new(&program)
            .args(&args)
            .current_dir(&project)
            .output()
            .unwrap();
        assert!(!out.status.success(), "disallowed CLI should not execute");

        // Copying a disallowed binary into /tmp to bypass path-based process-exec must also fail.
        let copy_bypass = format!(
            "import shutil, subprocess; shutil.copy('{}', '/tmp/az-copy'); subprocess.check_call(['/tmp/az-copy'])",
            fake_az.display()
        );
        let (program, args) = confinement
            .wrap("python3".into(), vec!["-c".into(), copy_bypass])
            .unwrap();
        let out = Command::new(&program)
            .args(&args)
            .current_dir(&project)
            .output()
            .unwrap();
        assert!(
            !out.status.success(),
            "copying a disallowed CLI to /tmp must fail"
        );

        // Sensitive /usr/bin/ssh and /usr/bin/open are blocked by Seatbelt unless approved.
        for bin in ["/usr/bin/ssh", "/usr/bin/open", "/bin/launchctl"] {
            let script =
                format!("import subprocess, sys; sys.exit(subprocess.call(['{bin}', '-h']))");
            let (program, args) = confinement
                .wrap("python3".into(), vec!["-c".into(), script])
                .unwrap();
            let out = Command::new(&program)
                .args(&args)
                .current_dir(&project)
                .output()
                .unwrap();
            assert!(!out.status.success(), "{bin} should be blocked");
        }

        // Once explicitly allowed via extra_exec (as resolved allowed_clis does), it runs.
        confinement.extra_exec.push(fake_az.clone());
        let (program, args) = confinement
            .wrap("python3".into(), vec!["-c".into(), py_script])
            .unwrap();
        let out = Command::new(&program)
            .args(&args)
            .current_dir(&project)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "approved CLI should run: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "az-ran");
    }

    /// The workspace sandbox runs any CLI and keeps its logins in its own home: the real home's
    /// credentials stay hidden and the escape binaries stay denied.
    #[cfg(target_os = "macos")]
    #[test]
    fn the_workspace_sandbox_runs_any_cli_with_its_own_logins_only() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::Builder::new()
            .prefix("sandbox-workspace")
            .tempdir_in(outside_temp())
            .unwrap();
        let root = root.path().canonicalize().unwrap();
        let home = root.join("home");
        let sandbox_home = root.join("sandbox-home");
        let project = root.join("project");
        let tools = root.join("tools");
        for dir in [
            home.join(".config/gh"),
            sandbox_home.join(".config/gh"),
            project.clone(),
            tools.clone(),
        ] {
            fs::create_dir_all(dir).unwrap();
        }
        fs::write(home.join(".config/gh/hosts.yml"), "personal").unwrap();
        let cli = tools.join("deploy");
        fs::write(&cli, "#!/bin/sh\necho deployed\n").unwrap();
        fs::set_permissions(&cli, fs::Permissions::from_mode(0o755)).unwrap();
        let mut confinement = base_confinement(project.clone(), sandbox_home.clone(), home.clone());
        confinement.allowed_clis.clear();
        confinement.any_cli = true;
        let (program, args) = confinement
            .wrap("/bin/sh".into(), vec!["-c".into(), String::new()])
            .unwrap();
        let run = |script: &str| {
            let mut args = args.clone();
            *args.last_mut().unwrap() = script.into();
            Command::new(&program)
                .args(args)
                .current_dir(&project)
                .output()
                .unwrap()
                .status
                .success()
        };
        assert!(run(&cli.display().to_string()));
        assert!(run(&format!(
            "echo token > {0}/.config/gh/hosts.yml && cat {0}/.config/gh/hosts.yml",
            sandbox_home.display()
        )));
        assert!(!run(&format!(
            "cat {}/.config/gh/hosts.yml",
            home.display()
        )));
        assert!(!run("/usr/bin/security list-keychains"));
        assert!(!run("/usr/bin/osascript -e 1"));
    }

    #[test]
    fn the_isolated_process_can_reach_the_loopback_gateway() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let root = tempfile::tempdir().unwrap();
        let policy = Confinement {
            folders: vec![],
            own: vec![],
            home: root.path().join("home"),
            read_only: vec![root.path().to_owned()],
            extra_ro_binds: vec![],
            denied_read_paths: vec![],
            allowed_clis: policy::DEFAULT_CLIS.iter().map(|s| (*s).into()).collect(),
            any_cli: false,
            allow_git_config_writes: false,
            extra_exec: vec![],
            extra_denied_exec: vec![],
            network: true,
            tmp_dir: None,
        };
        let (program, args) = policy
            .wrap(
                "python3".into(),
                vec![
                    "-c".into(),
                    format!(
                        "import socket; socket.create_connection(('127.0.0.1', {}), 3)",
                        listener.local_addr().unwrap().port()
                    ),
                ],
            )
            .unwrap();
        let output = Command::new(program)
            .args(args)
            .current_dir(root.path())
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    #[test]
    fn a_read_only_chat_writes_nothing_of_the_project() {
        let root = tempfile::Builder::new()
            .prefix("sandbox-test")
            .tempdir_in(outside_temp())
            .unwrap();
        let root = root.path().canonicalize().unwrap();
        let confinement = Confinement {
            folders: Vec::new(),
            own: Vec::new(),
            home: root.join("home"),
            read_only: vec![root.clone()],
            extra_ro_binds: Vec::new(),
            denied_read_paths: Vec::new(),
            allowed_clis: policy::DEFAULT_CLIS.iter().map(|s| (*s).into()).collect(),
            any_cli: false,
            allow_git_config_writes: false,
            extra_exec: vec![],
            extra_denied_exec: vec![],
            network: true,
            tmp_dir: None,
        };
        let (program, mut args) = confinement
            .wrap(
                "/bin/sh".into(),
                vec!["-c".into(), "echo x > written".into()],
            )
            .unwrap();
        assert!(
            !Command::new(&program)
                .args(args.drain(..))
                .current_dir(&root)
                .status()
                .unwrap()
                .success()
        );
    }
}
