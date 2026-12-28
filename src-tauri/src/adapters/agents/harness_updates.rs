//! Which of the agent CLIs on this machine have a newer release, and the way to update each one.
//!
//! Ataraxia switches the harnesses' own updaters off (they would change under a running chat), so
//! their versions drift. This module reads the installed version of a harness, asks the place its
//! makers publish releases for the newest one, and, when the person agrees, runs the update the
//! harness (or its package manager) offers. Only what was checked against the makers' own sources is
//! offered: a harness with no known source of releases is simply left out, never guessed at.
//!
//! The network and the processes are reached through two small traits, so the logic is tested with
//! neither.

use std::cmp::Ordering;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

use serde::Serialize;

use super::process::{enriched_path, resolve_binary};
use crate::domain::agent::ProviderKind;
use crate::domain::{Error, ErrorCode, Result};
use crate::spawn;

/// How long an update may run before it is given up on.
pub const UPDATE_TIMEOUT: Duration = Duration::from_secs(10 * 60);
const VERSION_TIMEOUT: Duration = Duration::from_secs(8);

// ---------------------------------------------------------------------------- versions

/// A version as the numbers it is made of. `2.1.348`, `0.178.0` and the dated `2026.12.15` all order
/// the same way; anything after the numbers (a commit hash, a pre-release tag) is ignored.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Version(Vec<u64>);

impl Version {
    /// The first run of dot-separated numbers in `text`, with at least two of them: `claude 2.1.325
    /// (Claude Code)`, `codex-cli 0.167.0`, `rust-v0.178.0`, `2026.12.15-99da7c2`.
    pub fn find(text: &str) -> Option<Self> {
        let bytes = text.as_bytes();
        let mut at = 0;
        while at < bytes.len() {
            if bytes[at].is_ascii_digit()
                && (at == 0 || !bytes[at - 1].is_ascii_alphanumeric() || bytes[at - 1] == b'v')
            {
                let end = text[at..]
                    .find(|ch: char| !(ch.is_ascii_digit() || ch == '.'))
                    .map_or(text.len(), |len| at + len);
                let numbers: Vec<u64> = text[at..end]
                    .trim_end_matches('.')
                    .split('.')
                    .map_while(|part| part.parse().ok())
                    .collect();
                if numbers.len() >= 2 {
                    return Some(Self(numbers));
                }
                at = end.max(at + 1);
            } else {
                at += 1;
            }
        }
        None
    }

    pub fn text(&self) -> String {
        self.0
            .iter()
            .map(u64::to_string)
            .collect::<Vec<_>>()
            .join(".")
    }
}

impl PartialOrd for Version {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for Version {
    fn cmp(&self, other: &Self) -> Ordering {
        let len = self.0.len().max(other.0.len());
        (0..len)
            .map(|at| {
                let a = self.0.get(at).copied().unwrap_or(0);
                let b = other.0.get(at).copied().unwrap_or(0);
                a.cmp(&b)
            })
            .find(|order| order.is_ne())
            .unwrap_or(Ordering::Equal)
    }
}

// ---------------------------------------------------------------------------- recipes

/// Where the newest release of a harness is published.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Latest {
    /// The `latest` tag of an npm package.
    Npm(&'static str),
    /// The latest published (not draft, not pre-release) release of a GitHub repository.
    GitHub(&'static str),
    /// The version the installer script of the harness says it installs.
    CursorInstaller,
}

/// What the harness is updated with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UpdateWay {
    /// The harness updates itself: `claude update`, `opencode upgrade`, `cursor-agent update`.
    Itself(&'static [&'static str]),
    /// A package manager, because that is what the harness was installed with.
    Package {
        program: &'static str,
        args: &'static [&'static str],
    },
    /// Installed some way this module does not know how to update.
    Manual,
}

struct Recipe {
    provider: ProviderKind,
    /// The name people know it by.
    name: &'static str,
    binary: &'static str,
    override_env: &'static str,
    latest: Latest,
}

const RECIPES: [Recipe; 4] = [
    Recipe {
        provider: ProviderKind::Claude,
        name: "Claude Code",
        binary: "claude",
        override_env: "ATARAXIA_CLAUDE_BIN",
        latest: Latest::Npm("@anthropic-ai/claude-code"),
    },
    Recipe {
        provider: ProviderKind::Codex,
        name: "Codex",
        binary: "codex",
        override_env: "ATARAXIA_CODEX_BIN",
        latest: Latest::GitHub("openai/codex"),
    },
    Recipe {
        provider: ProviderKind::OpenCode,
        name: "OpenCode",
        binary: "opencode",
        override_env: "ATARAXIA_OPENCODE_BIN",
        latest: Latest::GitHub("anomalyco/opencode"),
    },
    Recipe {
        provider: ProviderKind::Cursor,
        name: "Cursor",
        binary: "cursor-agent",
        override_env: "ATARAXIA_CURSOR_BIN",
        latest: Latest::CursorInstaller,
    },
];

/// How a harness is updated, given where its program really lives. Codex says which package manager
/// put it there by where it sits; its own tool does the same.
fn update_way(provider: ProviderKind, real_path: &Path) -> UpdateWay {
    match provider {
        ProviderKind::Claude => UpdateWay::Itself(&["update"]),
        ProviderKind::OpenCode => UpdateWay::Itself(&["upgrade"]),
        ProviderKind::Cursor => UpdateWay::Itself(&["update"]),
        ProviderKind::Codex => {
            let path = real_path.to_string_lossy();
            if path.contains("/Caskroom/") || path.contains("/Cellar/") {
                UpdateWay::Package {
                    program: "brew",
                    args: &["upgrade", "--cask", "codex"],
                }
            } else if path.contains("/.bun/") {
                UpdateWay::Package {
                    program: "bun",
                    args: &["install", "-g", "@openai/codex"],
                }
            } else if path.contains("/pnpm/") {
                UpdateWay::Package {
                    program: "pnpm",
                    args: &["add", "-g", "@openai/codex"],
                }
            } else if path.contains("/node_modules/") {
                UpdateWay::Package {
                    program: "npm",
                    args: &["install", "-g", "@openai/codex"],
                }
            } else {
                UpdateWay::Manual
            }
        }
        _ => UpdateWay::Manual,
    }
}

// ---------------------------------------------------------------------------- what is known

/// What the app knows about one harness.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessRelease {
    pub provider: ProviderKind,
    pub name: String,
    /// `None` when the version could not be read.
    pub installed: Option<String>,
    /// `None` when the newest release could not be looked up (offline, say).
    pub latest: Option<String>,
    /// A newer release than the one installed exists.
    pub outdated: bool,
    /// The command that would run, as the person would type it. `None` when it cannot be updated
    /// from here.
    pub command: Option<String>,
}

/// The network, as far as this module is concerned: the body of an address, or why not.
pub trait Fetch {
    fn get(&self, url: &str) -> std::result::Result<String, String>;
}

/// The machine's programs: where a harness is, what it says its version is.
pub trait Machine {
    fn program(&self, binary: &str, override_env: &str) -> Option<PathBuf>;
    fn real_path(&self, program: &Path) -> PathBuf;
    fn version_output(&self, program: &Path) -> Option<String>;
}

/// The real network: plain GETs with short timeouts and a name that says nothing about the person.
pub struct Internet;

impl Fetch for Internet {
    fn get(&self, url: &str) -> std::result::Result<String, String> {
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(15)))
            .user_agent("ataraxia")
            .build()
            .into();
        agent
            .get(url)
            .header("Accept", "application/json, text/plain")
            .call()
            .map_err(|error| error.to_string())?
            .body_mut()
            .read_to_string()
            .map_err(|error| error.to_string())
    }
}

/// The real machine.
pub struct ThisMachine;

impl Machine for ThisMachine {
    fn program(&self, binary: &str, override_env: &str) -> Option<PathBuf> {
        resolve_binary(binary, override_env)
    }

    fn real_path(&self, program: &Path) -> PathBuf {
        program
            .canonicalize()
            .unwrap_or_else(|_| program.to_path_buf())
    }

    fn version_output(&self, program: &Path) -> Option<String> {
        let mut child = spawn::command(program)
            .arg("--version")
            .env("PATH", enriched_path())
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
        let started = Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(_)) => break,
                Ok(None) if started.elapsed() < VERSION_TIMEOUT => {
                    std::thread::sleep(Duration::from_millis(50))
                }
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
            }
        }
        let mut text = String::new();
        std::io::Read::read_to_string(&mut child.stdout.take()?, &mut text).ok()?;
        Some(text)
    }
}

fn latest_version(source: Latest, fetch: &dyn Fetch) -> Option<Version> {
    match source {
        Latest::Npm(package) => {
            let body = fetch
                .get(&format!("https://registry.npmjs.org/{package}/latest"))
                .ok()?;
            let json: serde_json::Value = serde_json::from_str(&body).ok()?;
            Version::find(json.get("version")?.as_str()?)
        }
        Latest::GitHub(repository) => {
            let body = fetch
                .get(&format!(
                    "https://api.github.com/repos/{repository}/releases/latest"
                ))
                .ok()?;
            let json: serde_json::Value = serde_json::from_str(&body).ok()?;
            Version::find(json.get("tag_name")?.as_str()?)
        }
        Latest::CursorInstaller => {
            let script = fetch.get("https://cursor.com/install").ok()?;
            let line = script
                .lines()
                .find(|line| line.contains("Installing Cursor CLI"))?;
            Version::find(line.split("CLI").nth(1)?)
        }
    }
}

/// Looks at every harness that has a known source of releases and is installed here.
pub fn check(machine: &dyn Machine, fetch: &dyn Fetch) -> Vec<HarnessRelease> {
    RECIPES
        .iter()
        .filter_map(|recipe| {
            let program = machine.program(recipe.binary, recipe.override_env)?;
            let installed = machine
                .version_output(&program)
                .and_then(|text| Version::find(&text));
            let latest = latest_version(recipe.latest, fetch);
            let way = update_way(recipe.provider, &machine.real_path(&program));
            let outdated =
                matches!((&installed, &latest), (Some(have), Some(newest)) if newest > have);
            Some(HarnessRelease {
                provider: recipe.provider,
                name: recipe.name.to_string(),
                installed: installed.as_ref().map(Version::text),
                latest: latest.as_ref().map(Version::text),
                outdated,
                command: command_text(recipe.binary, &way),
            })
        })
        .collect()
}

fn command_text(binary: &str, way: &UpdateWay) -> Option<String> {
    match way {
        UpdateWay::Itself(args) => Some(format!("{binary} {}", args.join(" "))),
        UpdateWay::Package { program, args } => Some(format!("{program} {}", args.join(" "))),
        UpdateWay::Manual => None,
    }
}

// ---------------------------------------------------------------------------- updating

/// What running an update comes to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateOutcome {
    pub provider: ProviderKind,
    pub ok: bool,
    /// What went wrong, or the last thing it said.
    pub message: String,
    /// The version installed once it ended; `None` when it could not be read.
    pub installed: Option<String>,
}

/// Updates one harness and reports what it said line by line. Blocks until it ends; the caller runs
/// it off the interface's thread.
pub fn update(
    provider: ProviderKind,
    machine: &dyn Machine,
    mut line: impl FnMut(&str),
) -> Result<UpdateOutcome> {
    let recipe = RECIPES
        .iter()
        .find(|recipe| recipe.provider == provider)
        .ok_or_else(|| Error::new(ErrorCode::Invalid, "this agent cannot be updated from here"))?;
    let program = machine
        .program(recipe.binary, recipe.override_env)
        .ok_or_else(|| {
            Error::new(
                ErrorCode::NotFound,
                format!("{} is not installed", recipe.name),
            )
        })?;
    let (run, args): (PathBuf, Vec<&str>) = match update_way(provider, &machine.real_path(&program))
    {
        UpdateWay::Itself(args) => (program.clone(), args.to_vec()),
        UpdateWay::Package {
            program: manager,
            args,
        } => {
            let manager = machine
                .program(manager, "ATARAXIA_NO_SUCH_OVERRIDE")
                .ok_or_else(|| {
                    Error::new(
                        ErrorCode::NotFound,
                        format!(
                            "{manager} is not installed, and {} was installed with it",
                            recipe.name
                        ),
                    )
                })?;
            (manager, args.to_vec())
        }
        UpdateWay::Manual => {
            return Err(Error::new(
                ErrorCode::Invalid,
                format!(
                    "update {} the way it was installed: Ataraxia does not know how",
                    recipe.name
                ),
            ));
        }
    };
    let (ok, last) = run_streaming(&run, &args, &mut line);
    let installed = machine
        .version_output(&program)
        .and_then(|text| Version::find(&text))
        .map(|version| version.text());
    Ok(UpdateOutcome {
        provider,
        ok,
        message: last,
        installed,
    })
}

/// Runs a command, handing over each line of what it prints. Gives up after [`UPDATE_TIMEOUT`].
fn run_streaming(program: &Path, args: &[&str], line: &mut impl FnMut(&str)) -> (bool, String) {
    let spawned = spawn::command(program)
        .args(args)
        .env("PATH", enriched_path())
        .env("NO_COLOR", "1")
        .env("CI", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn();
    let mut child = match spawned {
        Ok(child) => child,
        Err(error) => {
            return (
                false,
                format!("could not start {}: {error}", program.display()),
            );
        }
    };
    let (sender, receiver) = std::sync::mpsc::channel::<String>();
    for pipe in [
        child
            .stdout
            .take()
            .map(|pipe| Box::new(pipe) as Box<dyn std::io::Read + Send>),
        child
            .stderr
            .take()
            .map(|pipe| Box::new(pipe) as Box<dyn std::io::Read + Send>),
    ]
    .into_iter()
    .flatten()
    {
        let sender = sender.clone();
        std::thread::spawn(move || {
            for text in BufReader::new(pipe)
                .lines()
                .map_while(std::result::Result::ok)
            {
                let _ = sender.send(text);
            }
        });
    }
    drop(sender);
    let started = Instant::now();
    let mut last = String::new();
    loop {
        match receiver.recv_timeout(Duration::from_millis(200)) {
            Ok(text) => {
                let text = text.trim();
                if !text.is_empty() {
                    line(text);
                    last = text.to_string();
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
        }
        if started.elapsed() > UPDATE_TIMEOUT {
            let _ = child.kill();
            let _ = child.wait();
            return (false, "it took too long and was stopped".to_string());
        }
    }
    match child.wait() {
        Ok(status) if status.success() => (true, last),
        Ok(status) => (
            false,
            if last.is_empty() {
                format!("it ended with {status}")
            } else {
                last
            },
        ),
        Err(error) => (false, error.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn version(text: &str) -> Version {
        Version::find(text).unwrap_or_else(|| panic!("no version in {text:?}"))
    }

    #[test]
    fn a_version_is_found_in_what_each_cli_says_and_in_what_each_maker_publishes() {
        assert_eq!(version("2.1.325 (Claude Code)").text(), "2.1.325");
        assert_eq!(version("codex-cli 0.167.0\n").text(), "0.167.0");
        assert_eq!(version("rust-v0.178.0").text(), "0.178.0");
        assert_eq!(version("v2.5.1").text(), "2.5.1");
        assert_eq!(version("2026.11.22").text(), "2026.11.22");
        assert_eq!(version(" 2026.12.15-99da7c2...").text(), "2026.12.15");
        assert_eq!(Version::find("no numbers here"), None);
        assert_eq!(Version::find("build 7"), None);
    }

    #[test]
    fn versions_are_ordered_by_their_numbers_not_their_spelling() {
        assert!(version("2.1.348") > version("2.1.325"));
        assert!(version("2.10.0") > version("2.9.9"));
        assert!(version("0.178.0") > version("0.167.0"));
        assert!(version("2026.12.15") > version("2026.11.22"));
        assert_eq!(version("2.1").cmp(&version("2.1.0")), Ordering::Equal);
    }

    #[test]
    fn codex_is_updated_with_the_package_manager_that_installed_it() {
        let way = |path: &str| update_way(ProviderKind::Codex, Path::new(path));
        assert_eq!(
            command_text("codex", &way("/opt/homebrew/Caskroom/codex/0.167.0/codex")).as_deref(),
            Some("brew upgrade --cask codex")
        );
        assert_eq!(
            command_text(
                "codex",
                &way(
                    "/Users/me/.nvm/versions/node/v22/lib/node_modules/@openai/codex/bin/codex.js"
                )
            )
            .as_deref(),
            Some("npm install -g @openai/codex")
        );
        assert_eq!(
            command_text(
                "codex",
                &way("/Users/me/.bun/install/global/node_modules/@openai/codex/bin/codex.js")
            )
            .as_deref(),
            Some("bun install -g @openai/codex")
        );
        assert_eq!(
            command_text(
                "codex",
                &way("/Users/me/Library/pnpm/global/5/node_modules/@openai/codex/bin/codex.js")
            )
            .as_deref(),
            Some("pnpm add -g @openai/codex")
        );
        // Any other way of installing it is not guessed at.
        assert_eq!(way("/Users/me/.local/bin/codex"), UpdateWay::Manual);
    }

    #[test]
    fn the_other_harnesses_update_themselves() {
        let word = |provider| command_text("x", &update_way(provider, Path::new("/anywhere/x")));
        assert_eq!(word(ProviderKind::Claude).as_deref(), Some("x update"));
        assert_eq!(word(ProviderKind::OpenCode).as_deref(), Some("x upgrade"));
        assert_eq!(word(ProviderKind::Cursor).as_deref(), Some("x update"));
        assert_eq!(word(ProviderKind::Antigravity), None);
    }

    #[derive(Default)]
    struct FakeNet(HashMap<&'static str, &'static str>);
    impl Fetch for FakeNet {
        fn get(&self, url: &str) -> std::result::Result<String, String> {
            self.0
                .get(url)
                .map(|body| (*body).to_string())
                .ok_or_else(|| "offline".to_string())
        }
    }

    struct FakeMachine {
        installed: HashMap<&'static str, (&'static str, &'static str)>,
    }
    impl Machine for FakeMachine {
        fn program(&self, binary: &str, _: &str) -> Option<PathBuf> {
            self.installed
                .contains_key(binary)
                .then(|| PathBuf::from(format!("/bin/{binary}")))
        }
        fn real_path(&self, program: &Path) -> PathBuf {
            let name = program
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or_default();
            PathBuf::from(self.installed.get(name).map_or("", |(_, real)| real))
        }
        fn version_output(&self, program: &Path) -> Option<String> {
            let name = program
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or_default();
            self.installed
                .get(name)
                .map(|(version, _)| (*version).to_string())
        }
    }

    fn the_web() -> FakeNet {
        FakeNet(HashMap::from([
            (
                "https://registry.npmjs.org/@anthropic-ai/claude-code/latest",
                r#"{"name":"@anthropic-ai/claude-code","version":"2.1.348"}"#,
            ),
            (
                "https://api.github.com/repos/openai/codex/releases/latest",
                r#"{"tag_name":"rust-v0.178.0"}"#,
            ),
            (
                "https://api.github.com/repos/anomalyco/opencode/releases/latest",
                r#"{"tag_name":"v2.5.1"}"#,
            ),
            (
                "https://cursor.com/install",
                "#!/usr/bin/env bash\necho \"Installing Cursor CLI 2026.12.15-99da7c2...\"\n",
            ),
        ]))
    }

    #[test]
    fn only_what_is_installed_and_behind_is_marked_outdated() {
        let machine = FakeMachine {
            installed: HashMap::from([
                (
                    "claude",
                    (
                        "2.1.325 (Claude Code)",
                        "/Users/me/.local/share/claude/versions/2.1.325",
                    ),
                ),
                (
                    "codex",
                    (
                        "codex-cli 0.178.0",
                        "/opt/homebrew/Caskroom/codex/0.178.0/codex",
                    ),
                ),
                (
                    "cursor-agent",
                    (
                        "2026.11.22",
                        "/Users/me/.local/share/cursor-agent/versions/x/cursor-agent",
                    ),
                ),
            ]),
        };
        let found = check(&machine, &the_web());
        // OpenCode is not installed: it is not listed. Antigravity has no known source: never listed.
        assert_eq!(
            found
                .iter()
                .map(|item| item.name.as_str())
                .collect::<Vec<_>>(),
            ["Claude Code", "Codex", "Cursor"]
        );
        let by_name = |name: &str| found.iter().find(|item| item.name == name).unwrap();
        assert_eq!(
            (
                by_name("Claude Code").installed.as_deref(),
                by_name("Claude Code").latest.as_deref(),
                by_name("Claude Code").outdated
            ),
            (Some("2.1.325"), Some("2.1.348"), true)
        );
        assert!(
            !by_name("Codex").outdated,
            "the same version is not outdated"
        );
        assert_eq!(by_name("Cursor").latest.as_deref(), Some("2026.12.15"));
        assert!(by_name("Cursor").outdated);
        assert_eq!(
            by_name("Claude Code").command.as_deref(),
            Some("claude update")
        );
    }

    #[test]
    fn offline_or_unreadable_is_never_called_outdated() {
        let machine = FakeMachine {
            installed: HashMap::from([
                ("claude", ("2.1.325", "/x")),
                ("opencode", ("gibberish", "/y")),
            ]),
        };
        let found = check(&machine, &FakeNet::default());
        assert_eq!(found.len(), 2);
        assert!(
            found
                .iter()
                .all(|item| !item.outdated && item.latest.is_none())
        );
        let unreadable = check(&machine, &the_web());
        let opencode = unreadable
            .iter()
            .find(|item| item.name == "OpenCode")
            .unwrap();
        assert_eq!(
            (
                opencode.installed.clone(),
                opencode.latest.as_deref(),
                opencode.outdated
            ),
            (None, Some("2.5.1"), false)
        );
    }

    #[test]
    fn what_cannot_be_updated_from_here_is_refused_and_what_is_not_installed_is_not_found() {
        let machine = FakeMachine {
            installed: HashMap::from([(
                "codex",
                ("codex-cli 0.167.0", "/Users/me/.local/bin/codex"),
            )]),
        };
        let manual = update(ProviderKind::Codex, &machine, |_| {}).unwrap_err();
        assert_eq!(manual.code, ErrorCode::Invalid);
        assert!(manual.message.contains("the way it was installed"));
        let missing = update(ProviderKind::Claude, &machine, |_| {}).unwrap_err();
        assert_eq!(missing.code, ErrorCode::NotFound);
        assert_eq!(
            update(ProviderKind::Antigravity, &machine, |_| {})
                .unwrap_err()
                .code,
            ErrorCode::Invalid
        );
    }

    #[cfg(unix)]
    #[test]
    fn an_update_is_run_line_by_line_and_the_new_version_is_read_after() {
        use std::os::unix::fs::PermissionsExt;
        let dir =
            std::env::temp_dir().join(format!("ataraxia-harness-update-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let program = dir.join("claude");
        std::fs::write(
            &program,
            "#!/bin/sh\necho \"checking\"\necho \"installed 2.1.348\"\nexit ${FAKE_EXIT:-0}\n",
        )
        .unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();

        struct Real(PathBuf);
        impl Machine for Real {
            fn program(&self, _: &str, _: &str) -> Option<PathBuf> {
                Some(self.0.clone())
            }
            fn real_path(&self, program: &Path) -> PathBuf {
                program.to_path_buf()
            }
            fn version_output(&self, _: &Path) -> Option<String> {
                Some("2.1.348 (Claude Code)".to_string())
            }
        }
        let mut lines = Vec::new();
        let outcome = update(ProviderKind::Claude, &Real(program.clone()), |text| {
            lines.push(text.to_string())
        })
        .unwrap();
        assert_eq!(lines, ["checking", "installed 2.1.348"]);
        assert!(outcome.ok);
        assert_eq!(outcome.installed.as_deref(), Some("2.1.348"));
        assert_eq!(outcome.message, "installed 2.1.348");

        let (ok, last) = run_streaming(
            Path::new("/bin/sh"),
            &["-c", "echo nope >&2; exit 3"],
            &mut |_| {},
        );
        assert!(!ok);
        assert_eq!(last, "nope");
        let (ok, message) = run_streaming(&dir.join("does-not-exist"), &[], &mut |_| {});
        assert!(!ok);
        assert!(message.starts_with("could not start"));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
