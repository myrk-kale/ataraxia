//! The workspace sandbox: where `run_outside_sandbox`, the monitors and the workspace terminal run.
//!
//! Every CLI runs there, and its logins are the workspace's own. The sandbox has a home of its own
//! in Ataraxia's data folder, one per workspace: each entry of the real home is a link to the real
//! one (the shell's settings, the toolchains), except the credentials, which are the sandbox's.
//! The developer logs in to a CLI once, in the workspace terminal, and the agents' commands in
//! that workspace find the login there. The real home's credentials and the keychain stay
//! unreadable.
//!
//! The real home is only read; what is written in the sandbox's home stays there. Git's settings,
//! the caches and the shells' histories are the sandbox's own (`OWN`), and a file a tool saves in
//! place of a link stays the sandbox's.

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

/// How the sandbox's home gets an entry of `OWN` it lacks.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Seed {
    /// Its own git settings (see `git_config`).
    GitConfig,
    /// Nothing: a cache starts empty.
    Empty,
    /// A copy of the real home's, made once.
    Copy,
}

/// What tools write in the home all the time, which the sandbox's home keeps as its own instead
/// of a link to the real one: git's settings, the caches, and the shells' histories and state.
const OWN: &[(&str, Seed)] = &[
    (".gitconfig", Seed::GitConfig),
    (".cache", Seed::Empty),
    (".npm", Seed::Empty),
    ("Library/Caches", Seed::Empty),
    (".local/state", Seed::Copy),
    (".local/share/fish", Seed::Copy),
    (".config/fish/fish_variables", Seed::Copy),
    (".zsh_history", Seed::Copy),
    (".bash_history", Seed::Copy),
    (".python_history", Seed::Copy),
    (".node_repl_history", Seed::Copy),
    (".lesshst", Seed::Copy),
    (".viminfo", Seed::Copy),
];

/// What the sandbox's home does not take from the real one: the credentials and `OWN`. An entry
/// whose name `looks_secret` is left out too (see `is_own`).
fn not_mirrored() -> impl Iterator<Item = &'static str> {
    policy::CREDENTIAL_RULES
        .iter()
        .map(|(path, _)| *path)
        .chain(policy::ALWAYS_DENIED_SECRETS.iter().copied())
        .chain(OWN.iter().map(|(path, _)| *path))
}

fn is_own(relative: &str) -> bool {
    let (dir, name) = relative.rsplit_once('/').unwrap_or(("", relative));
    not_mirrored().any(|path| path == relative)
        || ((dir.is_empty() || policy::SETTINGS_DIRS.contains(&dir)) && policy::looks_secret(name))
}

fn holds_own(relative: &str) -> bool {
    not_mirrored().any(|path| {
        path.strip_prefix(relative)
            .is_some_and(|rest| rest.starts_with('/'))
    })
}

/// The sandbox's home mirrors the real one but for the credentials and `OWN`, which are its own,
/// and keeps what tools save in it.
const OWN_ENTRIES: Hidden = Hidden {
    is: is_own,
    holds: holds_own,
    keeps_saved: true,
};

/// The sandbox's `~/.gitconfig`: the developer's own is read first, through an include, so it
/// keeps up with their changes, and `git config --global` writes here. The keychain is closed to
/// the sandbox, so git keeps the logins made in it in this home's `~/.git-credentials`.
fn git_config(real_home: Option<&Path>) -> String {
    let mut text = String::from(
        "# Git settings of this workspace's sandbox. `git config --global` writes here; your own\n\
         # ~/.gitconfig is read first and stays as it is.\n",
    );
    if let Some(real_home) = real_home {
        let path = real_home.join(".gitconfig").to_string_lossy().into_owned();
        let path = if cfg!(windows) {
            path.replace('\\', "/")
        } else {
            path
        };
        let quoted = path.replace('\\', "\\\\").replace('"', "\\\"");
        text.push_str(&format!("[include]\n\tpath = \"{quoted}\"\n"));
    }
    text.push_str(
        "# The keychain stays closed to the sandbox: logins are kept in this home.\n\
         [credential]\n\thelper =\n\thelper = store\n",
    );
    text
}

/// Gives the home what of `OWN` it lacks: its git settings and copies of the real home's
/// histories and state.
fn seed_own(home: &Path, real_home: Option<&Path>) -> std::io::Result<()> {
    for (relative, seed) in OWN {
        let at = home.join(relative);
        if fs::symlink_metadata(&at).is_ok() {
            continue;
        }
        match seed {
            Seed::GitConfig => fs::write(&at, git_config(real_home))?,
            Seed::Empty => {}
            Seed::Copy => {
                if let Some(source) = real_home.map(|real| real.join(relative))
                    && source.exists()
                {
                    if let Some(parent) = at.parent() {
                        fs::create_dir_all(parent)?;
                    }
                    copy_tree(&source, &at)?;
                }
            }
        }
    }
    Ok(())
}

/// Copies a file, or a folder with everything in it; links stay links.
fn copy_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    let meta = fs::symlink_metadata(from)?;
    if meta.file_type().is_symlink() {
        #[cfg(unix)]
        std::os::unix::fs::symlink(fs::read_link(from)?, to)?;
        return Ok(());
    }
    if !meta.is_dir() {
        fs::copy(from, to)?;
        return Ok(());
    }
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)?.flatten() {
        copy_tree(&entry.path(), &to.join(entry.file_name()))?;
    }
    Ok(())
}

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
        mirror(real_home, home, "", &OWN_ENTRIES).map_err(|error| {
            Error::new(
                ErrorCode::Io,
                format!("could not prepare {}: {error}", home.display()),
            )
        })?;
    }
    seed_own(home, real_home).map_err(|error| {
        Error::new(
            ErrorCode::Io,
            format!("could not prepare {}: {error}", home.display()),
        )
    })?;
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
        folders.push(cwd.clone());
    }
    // Keep linked worktrees' `.ataraxia/worktrees` and common `.git` inside the sandbox so git
    // and parhel work without escaping, while hooks and git config remain protected.
    let mut support = Vec::new();
    for folder in &folders {
        for extra in crate::app::worktrees::sandbox_support_dirs(folder) {
            if !folders.iter().any(|f| real(f) == extra) && !support.contains(&extra) {
                support.push(extra);
            }
        }
    }
    folders.extend(support);
    let tmp_dir = env
        .iter()
        .rev()
        .find(|(key, _)| key == "TMPDIR")
        .map(|(_, value)| PathBuf::from(value))
        .filter(|path| {
            path.is_dir()
                && folders
                    .iter()
                    .any(|folder| real(path).starts_with(real(folder)))
        });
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
        tmp_dir,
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
#[allow(dead_code)]
pub(crate) fn environment(sandbox: &WorkspaceSandbox) -> Vec<(OsString, OsString)> {
    environment_for(sandbox, None)
}

/// Like [`environment`], placing `TMPDIR`/`TEMP`/`TMP` inside `<worktree>/.ataraxia/tmp` when
/// `cwd` belongs to a writable folder of the sandbox so temp and test files stay inside it.
pub(crate) fn environment_for(
    sandbox: &WorkspaceSandbox,
    cwd: Option<&Path>,
) -> Vec<(OsString, OsString)> {
    let mut env = environment_from(std::env::vars_os(), &sandbox.home, &open_path());
    if let Some(dir) = cwd.and_then(|dir| worktree_tmp_for(sandbox, dir)) {
        env.retain(|(key, _)| key != "TMPDIR" && key != "TEMP" && key != "TMP");
        let value = dir.into_os_string();
        env.push((OsString::from("TMPDIR"), value.clone()));
        env.push((OsString::from("TEMP"), value.clone()));
        env.push((OsString::from("TMP"), value));
    }
    env
}

fn worktree_tmp_for(sandbox: &WorkspaceSandbox, cwd: &Path) -> Option<PathBuf> {
    if !cwd.is_dir() {
        return None;
    }
    let real_cwd = real(cwd);
    let real_tmp = real(&std::env::temp_dir());
    if real_cwd == real_tmp || real_cwd.starts_with(&real_tmp) {
        return None;
    }
    let root = sandbox
        .folders
        .iter()
        .find(|folder| real_cwd.starts_with(real(folder)))?;
    crate::app::worktrees::ensure_tmp_dir(root).ok()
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
        fs::create_dir_all(real.join(".codex-pessoal")).unwrap();
        fs::write(real.join(".codex-pessoal/auth.json"), "personal").unwrap();
        fs::write(real.join(".copilot-cli-access-token"), "personal").unwrap();
        fs::create_dir_all(real.join(".config/configstore")).unwrap();

        prepare_home(&home, Some(&real)).unwrap();
        for secret in [
            ".codex-pessoal",
            ".copilot-cli-access-token",
            ".config/configstore",
        ] {
            assert!(fs::symlink_metadata(home.join(secret)).is_err(), "{secret}");
        }
        assert!(
            fs::read_to_string(home.join(".gitconfig"))
                .unwrap()
                .contains(&format!("path = \"{}\"", real.join(".gitconfig").display()))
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

    #[cfg(unix)]
    #[test]
    fn what_is_written_in_the_sandbox_home_stays_there_and_the_real_home_is_only_read() {
        let root = tempfile::tempdir().unwrap();
        let real = root.path().join("real");
        let home = root.path().join("data/sandbox-homes/w1");
        fs::create_dir_all(real.join(".cache/tool")).unwrap();
        fs::write(real.join(".cache/tool/blob"), "real cache").unwrap();
        fs::write(real.join(".zsh_history"), "ls\n").unwrap();
        fs::create_dir_all(real.join(".local/share/fish")).unwrap();
        fs::create_dir_all(real.join(".local/bin")).unwrap();
        fs::write(real.join(".local/share/fish/fish_history"), "- cmd: ls\n").unwrap();
        fs::create_dir_all(real.join(".config/fish")).unwrap();
        fs::write(real.join(".config/fish/config.fish"), "set x 1").unwrap();
        fs::write(real.join(".config/fish/fish_variables"), "SETUVAR x:1\n").unwrap();
        fs::write(real.join(".zshrc"), "real rc").unwrap();
        fs::write(
            real.join(".gitconfig"),
            "[user]\n\tname = Dev\n[credential]\n\thelper = osxkeychain\n",
        )
        .unwrap();
        prepare_home(&home, Some(&real)).unwrap();

        // Caches start empty and the histories are copies.
        assert!(!home.join(".cache").exists());
        let history = home.join(".zsh_history");
        assert!(
            !fs::symlink_metadata(&history)
                .unwrap()
                .file_type()
                .is_symlink()
        );
        fs::write(&history, "ls\ngit push\n").unwrap();
        assert_eq!(
            fs::read_to_string(real.join(".zsh_history")).unwrap(),
            "ls\n"
        );

        // Fish keeps its history and universal variables here, beside the developer's settings.
        let is_link = |path: &Path| fs::symlink_metadata(path).unwrap().file_type().is_symlink();
        let fish = home.join(".local/share/fish");
        assert!(!is_link(&fish));
        fs::write(fish.join("fish_history.tmp"), "- cmd: git push\n").unwrap();
        fs::rename(fish.join("fish_history.tmp"), fish.join("fish_history")).unwrap();
        assert!(!is_link(&home.join(".config/fish/fish_variables")));
        fs::write(
            home.join(".config/fish/fish_variables.tmp"),
            "SETUVAR x:2\n",
        )
        .unwrap();
        assert!(is_link(&home.join(".config/fish/config.fish")));
        assert!(is_link(&home.join(".local/bin")));
        assert_eq!(
            fs::read_to_string(real.join(".local/share/fish/fish_history")).unwrap(),
            "- cmd: ls\n"
        );

        // Git reads the developer's settings, writes its own and keeps its logins in this home.
        let git = |args: &[&str]| {
            let output = std::process::Command::new("git")
                .args(args)
                .env("HOME", &home)
                .current_dir(&home)
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .env_remove("XDG_CONFIG_HOME")
                .env_remove("GIT_CONFIG_GLOBAL")
                .output()
                .unwrap();
            assert!(output.status.success(), "{output:?}");
            String::from_utf8(output.stdout).unwrap()
        };
        assert_eq!(
            git(&["config", "--global", "--includes", "user.name"]).trim(),
            "Dev"
        );
        assert_eq!(
            git(&[
                "config",
                "--global",
                "--includes",
                "--get-all",
                "credential.helper"
            ]),
            "osxkeychain\n\nstore\n"
        );
        git(&["config", "--global", "user.email", "dev@example.com"]);
        assert!(
            fs::read_to_string(home.join(".gitconfig"))
                .unwrap()
                .contains("dev@example.com")
        );
        assert!(
            !fs::read_to_string(real.join(".gitconfig"))
                .unwrap()
                .contains("dev@example.com")
        );

        // A file a tool saved in place of a link stays, and so does what the sandbox wrote.
        let rc = home.join(".zshrc");
        fs::remove_file(&rc).unwrap();
        fs::write(&rc, "sandbox rc").unwrap();
        fs::create_dir_all(home.join(".cache")).unwrap();
        prepare_home(&home, Some(&real)).unwrap();
        assert_eq!(fs::read_to_string(&rc).unwrap(), "sandbox rc");
        assert_eq!(fs::read_to_string(real.join(".zshrc")).unwrap(), "real rc");
        assert_eq!(fs::read_to_string(&history).unwrap(), "ls\ngit push\n");
        assert!(home.join(".cache").is_dir());
        assert!(
            fs::read_to_string(home.join(".gitconfig"))
                .unwrap()
                .contains("dev@example.com")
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
