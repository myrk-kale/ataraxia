//! The workspace sandbox: where `run_outside_sandbox`, the monitors and the workspace terminal run.
//!
//! Every CLI runs there, and its logins are the workspace's own. The sandbox has a home of its own
//! in Ataraxia's data folder, one per workspace: each entry of the real home is a link to the real
//! one (the shell's settings, git's, the toolchains), except the credentials, which are the
//! sandbox's. The developer logs in to a CLI once, in the workspace terminal, and the agents'
//! commands in that workspace find the login there. The real home's credentials and the keychain
//! stay unreadable.

use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};

use super::isolated_home::{Hidden, mirror};
use super::sandbox::{Confinement, open_path, policy, real};
use crate::domain::ids::WorkspaceId;
use crate::domain::{Error, ErrorCode, Result};
use crate::ports::{Store, WorkspaceSandbox};

/// The folder of Ataraxia's data folder that holds the homes of the workspace sandboxes.
const HOMES: &str = "sandbox-homes";

/// What a command gets of the app's environment as it is (`HOME` is the sandbox's).
const BASE_ENV_KEYS: &[&str] = &[
    "SystemRoot",
    "TEMP",
    "TMP",
    "TMPDIR",
    "LANG",
    "LC_ALL",
    "USER",
    "SHELL",
    "TERM",
    "CARGO_HOME",
    "RUSTUP_HOME",
    "GOPATH",
    "GOMODCACHE",
    "NVM_DIR",
    "PNPM_HOME",
    "BUN_INSTALL",
    "DENO_DIR",
    "VOLTA_HOME",
    "NO_COLOR",
    "CI",
];

/// The login command of CLIs, for the hint an agent gets when one is not logged in.
const LOGINS: &[(&str, &str)] = &[
    ("gh", "gh auth login"),
    ("glab", "glab auth login"),
    ("supabase", "supabase login"),
    ("vercel", "vercel login"),
    ("netlify", "netlify login"),
    ("fly", "fly auth login"),
    ("flyctl", "flyctl auth login"),
    ("heroku", "heroku login"),
    ("railway", "railway login"),
    ("wrangler", "wrangler login"),
    ("az", "az login"),
    ("azd", "azd auth login"),
    ("aws", "aws configure sso"),
    ("gcloud", "gcloud auth login"),
    ("firebase", "firebase login"),
    ("npm", "npm login"),
    ("pnpm", "npm login"),
    ("docker", "docker login"),
    ("doctl", "doctl auth init"),
    ("stripe", "stripe login"),
    ("op", "op signin"),
];

/// What a failed command says when it lacked a login (matched lowercase).
const LOGIN_SIGNS: &[&str] = &[
    "login",
    "log in",
    "logged in",
    "sign in",
    "signin",
    "unauthorized",
    "unauthenticated",
    "authenticat",
    "credential",
    "access token",
    "api token",
    "token expired",
    "invalid token",
    "http 401",
    "status 401",
    "(401)",
];

fn credentials() -> impl Iterator<Item = &'static str> {
    policy::CREDENTIAL_RULES
        .iter()
        .map(|(path, _)| *path)
        .chain(policy::ALWAYS_DENIED_SECRETS.iter().copied())
}

fn is_credential(relative: &str) -> bool {
    credentials().any(|path| path == relative)
}

fn holds_credential(relative: &str) -> bool {
    credentials().any(|path| {
        path.strip_prefix(relative)
            .is_some_and(|rest| rest.starts_with('/'))
    })
}

/// The sandbox's home mirrors the real one but for the credentials, which are its own.
const CREDENTIALS: Hidden = Hidden {
    is: is_credential,
    holds: holds_credential,
};

/// The developer's own home, whose credentials the sandbox never reads.
pub(crate) fn real_home() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .filter(|home| home.is_dir())
}

/// Where the home of a workspace's sandbox is. Without a data folder (tests) it is in temp.
pub(crate) fn home_dir(data_dir: Option<&Path>, workspace: Option<WorkspaceId>) -> PathBuf {
    let base = data_dir.map_or_else(|| std::env::temp_dir().join("ataraxia"), Path::to_path_buf);
    let name = workspace.map_or_else(|| "default".to_string(), |id| id.0.to_string());
    base.join(HOMES).join(name)
}

/// Makes the home at `home` mirror `real_home` and returns it. The logins made in it stay.
fn prepare_home(home: &Path, real_home: Option<&Path>) -> Result<PathBuf> {
    super::config::prepare_private_dir(home)?;
    // Links are what keep the developer's settings; where there are none the home starts empty.
    if cfg!(unix)
        && let Some(real_home) = real_home
    {
        mirror(real_home, home, "", &CREDENTIALS).map_err(|error| {
            Error::new(
                ErrorCode::Io,
                format!("could not prepare {}: {error}", home.display()),
            )
        })?;
    }
    #[cfg(windows)]
    for sub in ["AppData\\Roaming", "AppData\\Local"] {
        fs::create_dir_all(home.join(sub)).map_err(|error| {
            Error::new(
                ErrorCode::Io,
                format!("could not prepare {}: {error}", home.display()),
            )
        })?;
    }
    Ok(home.to_path_buf())
}

/// The sandbox of a chat's commands: the chat's folders and the home of its workspace.
pub(crate) fn for_folders(
    data_dir: Option<&Path>,
    workspace: Option<WorkspaceId>,
    folders: Vec<PathBuf>,
) -> Result<WorkspaceSandbox> {
    let home = prepare_home(&home_dir(data_dir, workspace), real_home().as_deref())?;
    let denied_read = protected_paths(data_dir, &folders, &home);
    Ok(WorkspaceSandbox {
        folders,
        home,
        denied_read,
    })
}

/// The sandbox of a workspace's terminal: every checkout of its repositories and its files folder.
pub(crate) fn for_workspace(
    store: &dyn Store,
    data_dir: Option<&Path>,
    workspace: WorkspaceId,
) -> Result<WorkspaceSandbox> {
    let found = store
        .get_workspace(workspace)?
        .ok_or_else(|| Error::new(ErrorCode::NotFound, "that workspace does not exist"))?;
    let mut folders = Vec::new();
    for repository in &found.repository_ids {
        let root = store.get_repository(*repository)?.map(|found| found.root);
        let worktrees = store.list_worktrees(*repository)?;
        for path in root
            .into_iter()
            .chain(worktrees.into_iter().map(|w| w.path))
        {
            if !folders.contains(&path) {
                folders.push(path);
            }
        }
    }
    if let Some(files) = super::config::user_config_dir()
        .and_then(|root| super::workspace_files::ensure(&root, workspace))
        && !folders.contains(&files)
    {
        folders.push(files);
    }
    for_folders(data_dir, Some(workspace), folders)
}

/// What of Ataraxia's data folder stays unreadable in the sandbox: all of it but the sandbox's own
/// home. When one of the folders is inside it, only the MCP credentials are.
pub(crate) fn protected_paths(
    data_dir: Option<&Path>,
    folders: &[PathBuf],
    home: &Path,
) -> Vec<PathBuf> {
    let Some(root) = data_dir else {
        return Vec::new();
    };
    let root = real(root);
    if folders.iter().any(|folder| real(folder).starts_with(&root)) {
        return vec![root.join("agent-config"), root.join("mcp-oauth")];
    }
    let home = real(home);
    if !home.starts_with(&root) || home == root {
        return vec![root];
    }
    let mut denied = Vec::new();
    deny_beside(&root, &home, &mut denied);
    denied
}

/// Adds what is in `dir` to `denied`, but `keep` and the folders on the way to it.
fn deny_beside(dir: &Path, keep: &Path, denied: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        denied.push(dir.to_path_buf());
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path == keep {
            continue;
        }
        if keep.starts_with(&path) {
            deny_beside(&path, keep, denied);
        } else {
            denied.push(path);
        }
    }
}

/// The confinement of a command of `sandbox` that starts in `cwd` with the environment `env`;
/// `real_home` is the developer's home, whose credentials stay hidden.
#[cfg_attr(not(windows), allow(unused_variables))]
pub(crate) fn confinement(
    sandbox: &WorkspaceSandbox,
    real_home: &Path,
    cwd: &Path,
    env: &[(OsString, OsString)],
) -> Confinement {
    let mut folders = sandbox.folders.clone();
    let cwd = real(cwd);
    let tmp = real(&std::env::temp_dir());
    if cwd.starts_with(&tmp) && cwd != tmp && !folders.iter().any(|folder| real(folder) == cwd) {
        folders.push(cwd);
    }
    Confinement {
        folders,
        own: vec![sandbox.home.clone()],
        home: real_home.to_path_buf(),
        read_only: Vec::new(),
        extra_ro_binds: Vec::new(),
        denied_read_paths: sandbox.denied_read.clone(),
        allowed_clis: Vec::new(),
        any_cli: true,
        allow_git_config_writes: false,
        extra_exec: Vec::new(),
        extra_denied_exec: Vec::new(),
        network: true,
        #[cfg(windows)]
        profile_env: env
            .iter()
            .filter_map(|(key, _)| key.to_str().map(str::to_owned))
            .collect(),
    }
}

/// The environment of a command in the sandbox: the OS basics and the toolchains' variables,
/// `HOME` at the sandbox's home and the developer's `PATH`. No variable carrying a credential
/// passes: the logins are the sandbox's.
pub(crate) fn environment(sandbox: &WorkspaceSandbox) -> Vec<(OsString, OsString)> {
    environment_from(std::env::vars_os(), &sandbox.home, &open_path())
}

fn environment_from(
    vars: impl Iterator<Item = (OsString, OsString)>,
    home: &Path,
    path: &str,
) -> Vec<(OsString, OsString)> {
    let mut env = vec![
        (OsString::from("PATH"), OsString::from(path)),
        (OsString::from("HOME"), home.as_os_str().to_owned()),
    ];
    #[cfg(windows)]
    {
        env.push((OsString::from("USERPROFILE"), home.as_os_str().to_owned()));
        env.push((
            OsString::from("APPDATA"),
            home.join("AppData\\Roaming").into_os_string(),
        ));
        env.push((
            OsString::from("LOCALAPPDATA"),
            home.join("AppData\\Local").into_os_string(),
        ));
    }
    for (key, value) in vars {
        let Some(name) = key.to_str() else {
            continue;
        };
        if BASE_ENV_KEYS.contains(&name) && !policy::env_var_blocked(name, &[]) {
            env.push((key, value));
        }
    }
    env
}

/// The CLI a command runs that has a known login, or else the first one it runs.
fn cli_of(command: &str) -> Option<String> {
    let parsed = crate::evaluator::shell::parse(command);
    let programs: Vec<String> = parsed
        .commands
        .iter()
        .filter_map(|cmd| cmd.base_program())
        .map(|program| policy::base_name(&program).to_string())
        .collect();
    programs
        .iter()
        .find(|program| LOGINS.iter().any(|(cli, _)| cli == program))
        .or(programs.first())
        .cloned()
}

/// What an agent is told when its command in the sandbox failed: when the output says a login is
/// missing, where the developer logs in and with what; a pointer to that otherwise.
pub(crate) fn failure_hint(command: &str, output: &str) -> String {
    let lower = output.to_lowercase();
    if !LOGIN_SIGNS.iter().any(|sign| lower.contains(sign)) {
        return "If it failed for lack of a CLI login: logins are this workspace's own, made in \
                Ataraxia's terminal (the workspace sandbox terminal). Ask the developer to log in \
                there."
            .into();
    }
    let login = match cli_of(command) {
        Some(cli) => LOGINS.iter().find(|(name, _)| *name == cli).map_or_else(
            || format!("`{cli}`'s login command"),
            |(_, login)| format!("`{login}`"),
        ),
        None => "the CLI's login command".into(),
    };
    format!(
        "This looks like a missing login. CLI logins are this workspace's own, not the \
         developer's personal ones: ask the developer to open Ataraxia's terminal (the workspace \
         sandbox terminal) and run {login}, then run the command again. Carry on with the rest \
         meanwhile and say so in your reply."
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn the_sandbox_home_keeps_the_developer_settings_and_its_own_logins_only() {
        let root = tempfile::tempdir().unwrap();
        let real = root.path().join("real");
        let home = root.path().join("data/sandbox-homes/w1");
        for dir in [
            real.join(".config/gh"),
            real.join(".config/fish"),
            real.join(".ssh"),
            real.join("Library/Keychains"),
            real.join("Library/Preferences"),
        ] {
            fs::create_dir_all(dir).unwrap();
        }
        fs::write(real.join(".config/gh/hosts.yml"), "personal").unwrap();
        fs::write(real.join(".config/fish/config.fish"), "set x 1").unwrap();
        fs::write(real.join(".gitconfig"), "[user]").unwrap();
        fs::write(real.join(".ssh/id_ed25519"), "key").unwrap();

        prepare_home(&home, Some(&real)).unwrap();
        assert_eq!(
            fs::read_to_string(home.join(".gitconfig")).unwrap(),
            "[user]"
        );
        assert!(home.join(".config/fish/config.fish").exists());
        assert!(home.join("Library/Preferences").exists());
        assert!(!home.join(".config/gh").exists());
        assert!(!home.join(".ssh").exists());
        assert!(!home.join("Library/Keychains").exists());

        // A login made in the sandbox stays through the next preparation.
        fs::create_dir_all(home.join(".config/gh")).unwrap();
        fs::write(home.join(".config/gh/hosts.yml"), "workspace").unwrap();
        prepare_home(&home, Some(&real)).unwrap();
        assert_eq!(
            fs::read_to_string(home.join(".config/gh/hosts.yml")).unwrap(),
            "workspace"
        );
        assert_eq!(
            fs::read_to_string(real.join(".config/gh/hosts.yml")).unwrap(),
            "personal"
        );
    }

    #[test]
    fn the_data_folder_stays_hidden_but_for_the_workspace_home() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().canonicalize().unwrap().join("data");
        for dir in [
            "agent-config",
            "mcp-oauth",
            "sandbox-homes/w1",
            "sandbox-homes/w2",
        ] {
            fs::create_dir_all(data.join(dir)).unwrap();
        }
        fs::write(data.join("ataraxia.sqlite3"), "").unwrap();
        let home = data.join("sandbox-homes/w1");
        let project = root.path().join("project");

        let denied = protected_paths(Some(&data), std::slice::from_ref(&project), &home);
        for hidden in [
            "agent-config",
            "mcp-oauth",
            "ataraxia.sqlite3",
            "sandbox-homes/w2",
        ] {
            assert!(denied.contains(&data.join(hidden)), "{hidden}: {denied:?}");
        }
        assert!(
            !denied.iter().any(|path| home.starts_with(path)),
            "{denied:?}"
        );

        let inside = data.join("sandbox-homes");
        let denied = protected_paths(Some(&data), &[inside], &home);
        assert_eq!(
            denied,
            vec![data.join("agent-config"), data.join("mcp-oauth")]
        );
    }

    #[test]
    fn no_credential_reaches_a_command_through_its_environment() {
        let vars = [
            ("PATH", "/usr/bin"),
            ("HOME", "/Users/dev"),
            ("LANG", "en_US.UTF-8"),
            ("GH_TOKEN", "personal"),
            ("AWS_SECRET_ACCESS_KEY", "secret"),
            ("SSH_AUTH_SOCK", "/tmp/agent"),
            ("ATARAXIA_API_TOKEN", "bearer"),
        ]
        .map(|(key, value)| (OsString::from(key), OsString::from(value)));
        let env = environment_from(vars.into_iter(), Path::new("/data/w1"), "/opt/bin:/usr/bin");
        let get = |key: &str| {
            env.iter()
                .find(|(name, _)| name == key)
                .map(|(_, value)| value.to_string_lossy().into_owned())
        };
        assert_eq!(get("HOME").as_deref(), Some("/data/w1"));
        assert_eq!(get("PATH").as_deref(), Some("/opt/bin:/usr/bin"));
        assert_eq!(get("LANG").as_deref(), Some("en_US.UTF-8"));
        for hidden in [
            "GH_TOKEN",
            "AWS_SECRET_ACCESS_KEY",
            "SSH_AUTH_SOCK",
            "ATARAXIA_API_TOKEN",
        ] {
            assert_eq!(get(hidden), None, "{hidden}");
        }
        assert_eq!(env.iter().filter(|(name, _)| name == "HOME").count(), 1);
    }

    #[test]
    fn a_missing_login_points_the_agent_at_the_workspace_terminal() {
        let hint = failure_hint("cd app && gh pr list", "HTTP 401: Bad credentials");
        assert!(hint.contains("`gh auth login`"), "{hint}");
        assert!(hint.contains("terminal"), "{hint}");
        let hint = failure_hint("fancy deploy", "Error: not logged in");
        assert!(hint.contains("`fancy`'s login command"), "{hint}");
        let hint = failure_hint("cargo test", "test result: FAILED. 1 failed");
        assert!(
            hint.starts_with("If it failed for lack of a CLI login"),
            "{hint}"
        );
    }
}
