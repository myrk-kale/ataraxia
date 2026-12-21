use super::{Confinement, failure, policy, real};
use crate::domain::Result;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

const BWRAP: &str = "/usr/bin/bwrap";

/// Third-party CLI directories on Linux hidden behind an empty tmpfs and selectively reopened
/// for CLIs in `allowed_clis` (all of them open in the workspace sandbox).
const LINUX_THIRD_PARTY_DIRS: &[&str] = &[
    "/usr/local/bin",
    "/usr/local/sbin",
    "/opt",
    "/snap/bin",
    "/home/linuxbrew/.linuxbrew/bin",
];

fn path_arg(path: &Path) -> Result<String> {
    path.to_str()
        .map(str::to_owned)
        .ok_or_else(|| failure("non-UTF-8 mount path"))
}

fn bind(args: &mut Vec<String>, mode: &str, path: &Path) -> Result<()> {
    let path = path_arg(path)?;
    args.extend([mode.into(), path.clone(), path]);
    Ok(())
}

impl Confinement {
    pub(crate) fn wrap(
        &self,
        program: PathBuf,
        args: Vec<String>,
    ) -> Result<(PathBuf, Vec<String>)> {
        if !Path::new(BWRAP).is_file() {
            return Err(failure(
                "Install bubblewrap to run Ataraxia's sandbox (/usr/bin/bwrap).",
            ));
        }
        if !self.home.is_absolute() {
            return Err(failure("Sandbox requires an absolute home directory"));
        }
        let home = real(&self.home);
        let (denied_creds, allowed_creds) = self.credentials(&home);
        let resolved = self.resolved_clis();

        let mut wrapped = vec![
            "--die-with-parent".into(),
            "--new-session".into(),
            "--unshare-all".into(),
        ];
        if self.network {
            wrapped.push("--share-net".into());
        }
        wrapped.extend(
            [
                "--ro-bind",
                "/",
                "/",
                "--proc",
                "/proc",
                "--dev",
                "/dev",
                "--tmpfs",
                "/tmp",
                "--setenv",
                "TMPDIR",
                "/tmp",
            ]
            .map(str::to_owned),
        );

        // Hide the real home directory behind a clean tmpfs so unapproved credentials and
        // ~/.local/bin CLIs are completely invisible, then selectively re-expose workspace
        // folders, harness data, approved CLI credentials, and allowed toolchains.
        let home_is_workspace = self
            .folders
            .iter()
            .chain(&self.own)
            .any(|p| real(p) == home);
        if home_is_workspace {
            return Err(failure("refusing a writable filesystem or home root"));
        }
        if home.exists() {
            wrapped.extend(["--tmpfs".into(), path_arg(&home)?]);
        }

        // Hide third-party bin directories behind an empty tmpfs and re-bind only approved CLIs.
        let third_party: &[&str] = if self.any_cli {
            &[]
        } else {
            LINUX_THIRD_PARTY_DIRS
        };
        let hidden_dirs: BTreeSet<PathBuf> = third_party
            .iter()
            .map(PathBuf::from)
            .chain(self.extra_denied_exec.iter().cloned())
            .filter(|dir| dir.is_dir())
            .map(|dir| real(&dir))
            .collect();
        for dir in &hidden_dirs {
            wrapped.extend(["--tmpfs".into(), path_arg(dir)?]);
        }

        for dir in &self.own {
            std::fs::create_dir_all(dir).map_err(failure)?;
        }

        // Parent mounts must precede children. Never bind the host's entire `/tmp` root,
        // but allow binding specific subdirectories inside `/tmp` (such as a `/tmp` test cwd or
        // `filtered_path` shim directory) after `--tmpfs /tmp`.
        let mut mounts: Vec<(PathBuf, &str)> = Vec::new();
        for path in self
            .folders
            .iter()
            .chain(&self.own)
            .chain(self.tmp_dir.iter())
        {
            // A workspace folder that is gone from disk has nothing to mount.
            let Ok(root) = path.canonicalize() else {
                continue;
            };
            if root == Path::new("/tmp") {
                continue;
            }
            if root.parent().is_none() || root == home {
                return Err(failure("refusing a writable filesystem or home root"));
            }
            mounts.push((root, "--bind"));
        }
        for path in self.read_only.iter().chain(&self.extra_ro_binds) {
            if !path.exists() {
                continue;
            }
            let root = path.canonicalize().map_err(failure)?;
            if root != Path::new("/tmp") {
                mounts.push((root, "--ro-bind"));
            }
        }
        for cred in &allowed_creds {
            if cred.exists() {
                mounts.push((real(cred), "--bind"));
            }
        }
        // The workspace sandbox runs every CLI, so the toolchains and shell/git settings under the
        // hidden home come back read-only (never credentials).
        if self.any_cli {
            const HOME_SETTINGS: &[&str] = &[
                ".rustup",
                ".gitconfig",
                ".gitignore_global",
                ".bashrc",
                ".bash_profile",
                ".profile",
                ".zshrc",
                ".zprofile",
                ".zshenv",
                ".config/git",
                ".config/fish",
            ];
            for rel in super::HOME_BIN_DIRS.iter().chain(HOME_SETTINGS) {
                let path = home.join(rel);
                if path.exists() {
                    mounts.push((real(&path), "--ro-bind"));
                }
            }
        }
        // Re-expose BOTH original symlink paths (inside hidden_dirs/$HOME) AND canonical package
        // roots/targets so symlinks like `/usr/local/bin/gh -> /opt/gh/bin/gh` remain reachable.
        for path in resolved
            .package_roots
            .iter()
            .chain(&resolved.binaries)
            .chain(&self.extra_exec)
            .chain(std::iter::once(&program))
        {
            for candidate in [path.to_path_buf(), real(path)] {
                if candidate.exists()
                    && (candidate.starts_with(&home)
                        || hidden_dirs.iter().any(|dir| candidate.starts_with(dir)))
                {
                    mounts.push((candidate, "--ro-bind"));
                }
            }
        }
        mounts.sort();
        mounts.dedup();
        for (path, mode) in mounts {
            bind(&mut wrapped, mode, &path)?;
        }

        let mut protected_git_dirs: BTreeSet<PathBuf> = BTreeSet::new();
        for folder in &self.folders {
            let git = folder.join(".git");
            if git.is_file() {
                // Worktree `.git` pointer file stays read-only.
                bind(&mut wrapped, "--ro-bind", &real(&git))?;
                if let Some(common) = crate::app::worktrees::common_git_dir(folder) {
                    protected_git_dirs.insert(common);
                }
            } else if git.is_dir() {
                protected_git_dirs.insert(real(&git));
            } else if folder.file_name().and_then(|n| n.to_str()) == Some(".git") && folder.is_dir()
            {
                protected_git_dirs.insert(real(folder));
            }
        }
        for git in protected_git_dirs {
            let hooks = real(&git.join("hooks"));
            if hooks.is_dir() {
                bind(&mut wrapped, "--ro-bind", &hooks)?;
            } else {
                let p = path_arg(&hooks)?;
                wrapped.extend(["--tmpfs".into(), p.clone(), "--remount-ro".into(), p]);
            }
            if !self.allow_git_config_writes {
                let config = real(&git.join("config"));
                if config.exists() {
                    bind(&mut wrapped, "--ro-bind", &config)?;
                } else {
                    wrapped.extend(["--ro-bind".into(), "/dev/null".into(), path_arg(&config)?]);
                }
            }
        }
        if let Some(tmp_dir) = &self.tmp_dir
            && tmp_dir.is_dir()
        {
            let value = path_arg(&real(tmp_dir))?;
            wrapped.extend([
                "--setenv".into(),
                "TMPDIR".into(),
                value.clone(),
                "--setenv".into(),
                "TEMP".into(),
                value.clone(),
                "--setenv".into(),
                "TMP".into(),
                value,
            ]);
        }

        // Defense in depth: mask denied credential paths outside $HOME and Ataraxia's session MCP
        // config directory (which holds bearer tokens).
        for secret in denied_creds.iter().chain(&self.denied_read_paths) {
            let path = real(secret);
            if path.starts_with(&home) && !self.denied_read_paths.iter().any(|d| real(d) == path) {
                continue;
            }
            if path.is_dir() {
                let p = path_arg(&path)?;
                wrapped.extend(["--tmpfs".into(), p.clone(), "--remount-ro".into(), p]);
            } else if path.exists() {
                wrapped.extend(["--ro-bind".into(), "/dev/null".into(), path_arg(&path)?]);
            }
        }

        // Mask sensitive OS binaries and common distro-installed third-party CLIs under /usr/bin
        // and /bin unless explicitly allowed. bwrap cannot mount over a symlink whose target is an
        // absolute path (Ubuntu 26.04 links `/usr/bin/sudo` to `/etc/alternatives/sudo`), so the
        // mask goes on the file the link finally points to; `/bin` is usually `/usr/bin` too.
        let masked: BTreeSet<PathBuf> = policy::SENSITIVE_SYSTEM_BINARIES
            .iter()
            .chain(policy::LINUX_DISTRO_CLIS)
            .filter(|bin| !self.runs_system_binary(bin))
            .flat_map(|bin| ["/usr/bin", "/bin"].map(|base| Path::new(base).join(bin)))
            .filter(|candidate| candidate.exists())
            .map(|candidate| real(&candidate))
            .collect();
        for target in masked {
            wrapped.extend(["--ro-bind".into(), "/dev/null".into(), path_arg(&target)?]);
        }

        wrapped.push("--".into());
        wrapped.push(path_arg(&program)?);
        wrapped.extend(args);
        Ok((BWRAP.into(), wrapped))
    }
}
