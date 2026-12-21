//! Windows sandbox via Workpen (restricted token + temporary ACLs).
//! The parent owns the temporary ACLs and passes stdio to the sandboxed child.
use super::{Confinement, failure, real};
use crate::domain::Result;
use std::collections::BTreeSet;
use std::path::PathBuf;
use std::process::{Command, ExitStatus};

pub const SANDBOX_FLAG: &str = "--ataraxia-sandbox";

impl Confinement {
    pub(crate) fn wrap(
        &self,
        program: PathBuf,
        args: Vec<String>,
    ) -> Result<(PathBuf, Vec<String>)> {
        let mut wrapped = vec![
            SANDBOX_FLAG.into(),
            serde_json::to_string(self).map_err(failure)?,
            program
                .into_os_string()
                .into_string()
                .map_err(|_| failure("invalid executable path"))?,
        ];
        wrapped.extend(args);
        Ok((std::env::current_exe().map_err(failure)?, wrapped))
    }

    pub(crate) fn run(&self, cmd: Command) -> Result<ExitStatus> {
        if !self.home.is_absolute() {
            return Err(failure("missing Windows user profile"));
        }
        for dir in &self.own {
            std::fs::create_dir_all(dir).map_err(failure)?;
        }
        let temp = tempfile::tempdir().map_err(failure)?;
        let home = real(&self.home);
        let (denied_creds, allowed_creds) = self.credentials(&home);

        // Only pass existing directories as writable roots; regular credential files (such as
        // `.pgpass` or `.netrc`) are readable via their parent or left out of directory roots.
        let mut root_set = BTreeSet::new();
        for dir in self
            .folders
            .iter()
            .chain(&self.own)
            .chain(self.tmp_dir.iter())
        {
            if dir.is_dir() {
                root_set.insert(dir.clone());
            }
        }
        for cred in &allowed_creds {
            if cred.is_dir() {
                root_set.insert(cred.clone());
            }
        }
        let roots: Vec<PathBuf> = root_set.into_iter().collect();
        for dir in &roots {
            let root = dir.canonicalize().map_err(failure)?;
            if root.parent().is_none() || root == home || root == real(&std::env::temp_dir()) {
                return Err(failure(
                    "refusing a writable drive, profile or temporary root",
                ));
            }
        }
        // Keep `WindowsBackend::Token` so loopback (`127.0.0.1`) to Ataraxia's local MCP server
        // works without requiring an Admin-level AppContainer Loopback Exemption.
        let mut policy_jail = workpen::process_jail_with_policy(
            temp.path(),
            roots.iter(),
            &workpen::DenyPolicy::new(Vec::new()),
        )
        .map_err(failure)?
        .with_windows_backend(workpen::WindowsBackend::Token)
        .with_network(false);
        for path in &roots {
            policy_jail = policy_jail
                .with_replace_existing(path, true)
                .map_err(failure)?;
        }
        let resolved = self.resolved_clis();
        let mut read_roots: BTreeSet<PathBuf> = self
            .read_only
            .iter()
            .chain(&self.extra_ro_binds)
            .filter(|p| p.exists())
            .cloned()
            .collect();
        // The system directory is readable by every process already, and Workpen walks each read
        // root to deny what lies under it, which fails on System32's own protected folders.
        let system_root = std::env::var_os("SystemRoot").map(|root| real(&PathBuf::from(root)));
        for bin in &resolved.binaries {
            if let Some(parent) = bin.parent()
                && parent.is_dir()
                && parent != home
                && !system_root
                    .as_ref()
                    .is_some_and(|root| real(parent).starts_with(root))
            {
                read_roots.insert(parent.to_path_buf());
            }
        }
        // The workspace sandbox runs every CLI on the developer's `PATH`.
        if self.any_cli {
            for dir in std::env::split_paths(&super::open_path()) {
                if dir.is_dir()
                    && dir != home
                    && !system_root
                        .as_ref()
                        .is_some_and(|root| real(&dir).starts_with(root))
                {
                    read_roots.insert(dir);
                }
            }
        }
        for path in &read_roots {
            policy_jail = policy_jail.with_read_root(path).map_err(failure)?;
        }
        for dir in &self.folders {
            let mut git = dir.join(".git");
            if self.allow_git_config_writes && git.is_dir() {
                git.push("hooks");
            }
            if git.exists() {
                policy_jail = policy_jail.with_write_deny(&git).map_err(failure)?;
            }
        }
        let denied: Vec<_> = denied_creds
            .into_iter()
            .chain(self.denied_read_paths.iter().cloned())
            .filter(|p| p.exists())
            .collect();
        policy_jail = policy_jail.with_dest_deny_paths(denied);
        let (applied, status) = policy_jail.spawn_reexec(cmd).map_err(failure)?;
        workpen::require_applied(applied).map_err(failure)?;
        Ok(status)
    }
}

pub fn run_windows_sandbox() -> Result<i32> {
    let mut args = std::env::args_os().skip(2);
    let config = args
        .next()
        .ok_or_else(|| failure("missing sandbox policy"))?;
    let policy_cfg: Confinement =
        serde_json::from_str(&config.to_string_lossy()).map_err(failure)?;
    let mut cmd = Command::new(
        args.next()
            .ok_or_else(|| failure("missing sandboxed executable"))?,
    );
    // Keep explicitly forwarded variables (launch profile keys, PATH, approved-CLI env vars).
    for key in &policy_cfg.profile_env {
        if let Some(value) = std::env::var_os(key) {
            cmd.env(key, value);
        }
    }
    cmd.args(args)
        .current_dir(std::env::current_dir().map_err(failure)?);
    workpen::repair_abandoned_acl_journals().map_err(failure)?;
    let result = policy_cfg.run(cmd);
    workpen::shutdown_process_jail();
    Ok(result?.code().unwrap_or(1))
}

#[test]
#[ignore = "child fixture launched inside the Windows sandbox"]
fn appcontainer_child() {
    let address = std::fs::read_to_string("endpoint").unwrap();
    std::net::TcpStream::connect_timeout(
        &address.parse().unwrap(),
        std::time::Duration::from_secs(3),
    )
    .unwrap();
    assert!(std::fs::write("../outside", "leak").is_err());
    let config_write = std::fs::write(".git/config", "[core]");
    assert_eq!(
        config_write.is_ok(),
        std::path::Path::new("terminal").exists()
    );
    assert!(std::fs::write(".git/hooks/pre-commit", "hook").is_err());
    if std::path::Path::new("readonly").exists() {
        assert!(std::fs::write("edited", "forbidden").is_err());
    } else {
        std::fs::write("edited", "new").unwrap();
    }
}

#[test]
fn appcontainer_confines_writes_and_keeps_loopback() {
    let root = tempfile::tempdir().unwrap();
    let project = root.path().join("project");
    std::fs::create_dir_all(project.join(".git/hooks")).unwrap();
    std::fs::write(project.join("edited"), "old").unwrap();
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    std::fs::write(
        project.join("endpoint"),
        listener.local_addr().unwrap().to_string(),
    )
    .unwrap();
    let mut policy_cfg = Confinement {
        folders: vec![project.clone()],
        own: vec![],
        read_only: vec![],
        extra_ro_binds: vec![],
        denied_read_paths: vec![],
        allowed_clis: super::policy::DEFAULT_CLIS
            .iter()
            .map(|s| (*s).into())
            .collect(),
        any_cli: false,
        allow_git_config_writes: false,
        extra_exec: vec![],
        extra_denied_exec: vec![],
        network: true,
        profile_env: vec![],
        home: std::env::var_os("USERPROFILE").unwrap().into(),
        tmp_dir: None,
    };
    for (terminal, readonly) in [(false, false), (true, false), (false, true)] {
        if terminal {
            std::fs::write(project.join("terminal"), "").unwrap();
        } else if project.join("terminal").exists() {
            std::fs::remove_file(project.join("terminal")).unwrap();
            std::fs::remove_file(project.join(".git/config")).unwrap();
        }
        policy_cfg.allow_git_config_writes = terminal;
        if readonly {
            std::fs::write(project.join("readonly"), "").unwrap();
            policy_cfg.read_only.append(&mut policy_cfg.folders);
        }
        let mut cmd = Command::new(std::env::current_exe().unwrap());
        cmd.current_dir(&project).args([
            "--ignored",
            "--exact",
            concat!(module_path!(), "::appcontainer_child")
                .split_once("::")
                .unwrap()
                .1,
        ]);
        let result = policy_cfg.run(cmd);
        workpen::shutdown_process_jail();
        assert!(result.unwrap().success());
        assert_eq!(
            std::fs::read_to_string(project.join("edited")).unwrap(),
            "new"
        );
        assert_eq!(project.join(".git/config").exists(), terminal);
        assert!(!root.path().join("outside").exists());
    }
}
