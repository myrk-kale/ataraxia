//! Ataraxia's own sandbox, for a harness that has none (OpenCode). It follows Codex's
//! `workspace-write`: the harness and every command it runs may write only to the chat's
//! folders, the temporary folders and the harness's own data, may not touch Git hooks or config,
//! and may not read the credentials kept in the home. Network stays open: the harness talks to
//! its provider from the same process, and the command filter decides which commands run.
//! macOS only, through Seatbelt.
use crate::domain::{Error, ErrorCode, Result};
use std::path::{Path, PathBuf};

pub(super) const SANDBOX_EXEC: &str = "/usr/bin/sandbox-exec";

/// Credentials under the home that no command needs to read.
const SECRETS: &[&str] = &[
    ".ssh",
    ".aws",
    ".gnupg",
    ".kube",
    ".netrc",
    ".git-credentials",
    ".docker/config.json",
    ".config/gcloud",
    ".config/gh",
];

/// What the sandbox lets the harness write, besides the temporary folders.
pub(super) struct Confinement {
    /// The chat's folders: the project and the workspace's other repositories and files.
    pub folders: Vec<PathBuf>,
    /// The harness's own configuration, data and caches.
    pub own: Vec<PathBuf>,
    pub home: PathBuf,
}

fn failure(message: impl std::fmt::Display) -> Error {
    Error::new(ErrorCode::Unsupported, format!("Sandbox: {message}"))
}

fn quoted(path: &Path) -> Result<String> {
    let text = path
        .to_str()
        .filter(|text| !text.contains(['"', '\\', '\n']))
        .ok_or_else(|| failure(format!("unsupported path {}", path.display())))?;
    Ok(format!("\"{text}\""))
}

/// A path as the kernel sees it, so a link in it does not escape the rule.
fn real(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.to_path_buf())
}

impl Confinement {
    pub(super) fn profile(&self) -> Result<String> {
        let mut text = String::from(
            "(version 1)\n(allow default)\n(deny file-write*)\n(allow file-write*\n  \
             (literal \"/dev/null\") (literal \"/dev/zero\") (literal \"/dev/dtracehelper\")\n  \
             (regex #\"^/dev/tty\") (regex #\"^/dev/fd/\")\n  \
             (subpath \"/private/tmp\") (subpath \"/private/var/folders\")",
        );
        for path in self.folders.iter().chain(&self.own) {
            text.push_str(&format!("\n  (subpath {})", quoted(&real(path))?));
        }
        text.push_str(")\n(deny file-write*");
        for folder in &self.folders {
            let folder = real(folder);
            text.push_str(&format!(
                "\n  (subpath {}) (literal {})",
                quoted(&folder.join(".git/hooks"))?,
                quoted(&folder.join(".git/config"))?
            ));
        }
        text.push_str(")\n(deny file-read* file-write*");
        let home = real(&self.home);
        for secret in SECRETS {
            text.push_str(&format!("\n  (subpath {})", quoted(&home.join(secret))?));
        }
        text.push_str(")\n");
        Ok(text)
    }

    /// The command that runs `program` inside the sandbox. It first proves the profile loads,
    /// so a machine that cannot sandbox fails here with the reason.
    pub(super) fn wrap(
        &self,
        program: PathBuf,
        args: Vec<String>,
    ) -> Result<(PathBuf, Vec<String>)> {
        if !cfg!(target_os = "macos") {
            return Err(failure(
                "this harness has no sandbox of its own on this platform",
            ));
        }
        let profile = self.profile()?;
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

#[cfg(all(test, target_os = "macos"))]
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
        for dir in [home.join(".ssh"), project.join(".git/hooks"), own.clone()] {
            fs::create_dir_all(dir).unwrap();
        }
        fs::write(home.join(".ssh/id_ed25519"), "secret").unwrap();
        fs::write(project.join("visible"), "ok").unwrap();
        let confinement = Confinement {
            folders: vec![project.clone()],
            own: vec![own.clone()],
            home: home.clone(),
        };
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
        assert!(!root.join("outside").exists());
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
