//! A home folder for harnesses that read the user's own MCP servers and skills from it, with no
//! switch to stop them (Grok Build's `cursor-agent`, Antigravity's `agy`).
//!
//! Every entry of the real home is a link to the real one, so the sign-in, the shell's settings
//! and every other tool's files are where they always were. What would add servers or skills of
//! the harness's own (`~/.cursor/mcp.json`, `~/.claude/skills`, ...) is left out, and
//! `~/.agents/skills` holds only the skills Ataraxia gives the chat. The servers are Ataraxia's
//! (see `mcp_hub`), so a chat sees the same ones whatever its harness.

use std::fs;
use std::path::{Path, PathBuf};

use super::config::SkillDefinition;
use crate::domain::{Error, ErrorCode, Result};

/// Paths under the home that a harness would read servers, skills or instructions from.
const HIDDEN: &[&str] = &[
    ".cursor/mcp.json",
    ".cursor/skills",
    ".cursor/skills-cursor",
    ".cursor/cloud-skills",
    ".cursor/commands",
    ".cursor/acp-sessions",
    ".grok/skills",
    ".cursor/rules",
    ".cursor/plugins",
    ".claude/skills",
    ".claude/plugins",
    ".claude/agents",
    ".claude/commands",
    ".claude/CLAUDE.md",
    ".codex/skills",
    ".codex/AGENTS.md",
    ".agents/skills",
    ".gemini/skills",
    ".gemini/GEMINI.md",
    ".gemini/config/mcp_config.json",
    ".gemini/antigravity/mcp_config.json",
    ".gemini/antigravity/skills",
];

const SKILLS: &str = ".agents/skills";

fn io(path: &Path, error: std::io::Error) -> Error {
    Error::new(
        ErrorCode::Io,
        format!("could not prepare {}: {error}", path.display()),
    )
}

fn is_hidden(relative: &str) -> bool {
    HIDDEN.contains(&relative)
        || relative
            .strip_prefix(".cursor/projects/")
            .is_some_and(|project| {
                project.split_once('/').is_some_and(|(_, name)| {
                    matches!(name, "mcp-approvals.json" | "mcp-disabled.json")
                })
            })
}

fn holds_hidden(relative: &str) -> bool {
    relative == ".cursor/projects"
        || relative
            .strip_prefix(".cursor/projects/")
            .is_some_and(|name| !name.contains('/'))
        || HIDDEN.iter().any(|hidden| {
            hidden
                .strip_prefix(relative)
                .is_some_and(|rest| rest.starts_with('/'))
        })
}

/// Removes what stands at `path`, whatever it is, unless it is a folder of real files.
fn clear(path: &Path) -> std::io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() || meta.is_file() => fs::remove_file(path),
        Ok(_) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

#[cfg(unix)]
fn link(target: &Path, at: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(target, at)
}

#[cfg(not(unix))]
fn link(_target: &Path, _at: &Path) -> std::io::Result<()> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "links are not supported here",
    ))
}

/// What a mirrored home leaves out: `is` the paths left out, `holds` the folders holding one.
pub(super) struct Hidden {
    pub is: fn(&str) -> bool,
    pub holds: fn(&str) -> bool,
    /// Whether a file a tool saved in place of a link stays: the home is then the tool's own,
    /// not a view of the real one.
    pub keeps_saved: bool,
}

const HARNESS_FILES: Hidden = Hidden {
    is: is_hidden,
    holds: holds_hidden,
    keeps_saved: false,
};

/// Makes `shadow` mirror `real` (relative to the home: `prefix`), leaving the hidden paths out.
/// What stands at a hidden path in `shadow` is its own and stays.
pub(super) fn mirror(
    real: &Path,
    shadow: &Path,
    prefix: &str,
    hidden: &Hidden,
) -> std::io::Result<()> {
    fs::create_dir_all(shadow)?;
    // Links to what is gone, or to what is hidden now, go first.
    for entry in fs::read_dir(shadow)?.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        let relative = format!("{prefix}{name}");
        let is_link = fs::symlink_metadata(&path).is_ok_and(|meta| meta.file_type().is_symlink());
        if is_link && ((hidden.is)(&relative) || !real.join(&name).exists()) {
            fs::remove_file(&path)?;
        }
    }
    for entry in fs::read_dir(real)?.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let relative = format!("{prefix}{name}");
        if (hidden.is)(&relative) {
            continue;
        }
        let source = entry.path();
        let at = shadow.join(&name);
        if (hidden.holds)(&relative) && source.is_dir() {
            // A link in its place would show what is hidden: it becomes a folder of links.
            if fs::symlink_metadata(&at).is_ok_and(|meta| meta.file_type().is_symlink()) {
                fs::remove_file(&at)?;
            }
            mirror(&source, &at, &format!("{relative}/"), hidden)?;
            continue;
        }
        match fs::read_link(&at) {
            Ok(current) if current == source => continue,
            _ => {}
        }
        // A file a tool wrote here in place of the link (an atomic save) is put back as a link,
        // so the real one is seen again, unless the home keeps what is saved in it. A folder of
        // its own is left alone.
        if hidden.keeps_saved
            && fs::symlink_metadata(&at).is_ok_and(|meta| !meta.file_type().is_symlink())
        {
            continue;
        }
        clear(&at)?;
        if !at.exists() {
            link(&source, &at)?;
        }
    }
    Ok(())
}

/// The skills the chat is given, as links in `~/.agents/skills`.
fn place_skills(shadow: &Path, skills: &[SkillDefinition]) -> std::io::Result<()> {
    let folder = shadow.join(SKILLS);
    if fs::symlink_metadata(&folder).is_ok_and(|meta| meta.file_type().is_symlink()) {
        fs::remove_file(&folder)?;
    }
    fs::create_dir_all(&folder)?;
    for entry in fs::read_dir(&folder)?.flatten() {
        if fs::symlink_metadata(entry.path()).is_ok_and(|meta| meta.file_type().is_symlink()) {
            fs::remove_file(entry.path())?;
        }
    }
    for skill in skills {
        let Some(dir) = skill.path.parent() else {
            continue;
        };
        let Some(name) = dir.file_name() else {
            continue;
        };
        let at = folder.join(name);
        if !at.exists() {
            link(dir, &at)?;
        }
    }
    Ok(())
}

/// Prepares the home at `root` for a chat and returns it.
pub fn prepare(root: &Path, real_home: &Path, skills: &[SkillDefinition]) -> Result<PathBuf> {
    super::config::prepare_private_dir(root)?;
    mirror(real_home, root, "", &HARNESS_FILES).map_err(|error| io(root, error))?;
    place_skills(root, skills).map_err(|error| io(root, error))?;
    Ok(root.to_path_buf())
}

/// Seeds the CLI's project-local disabled registry inside the chat's HOME.
pub(super) fn disable_cursor_project_mcps(home: &Path, cwd: &Path) -> Result<()> {
    let project = super::config::repository_root(cwd).unwrap_or_else(|| cwd.to_path_buf());
    let canonical = project
        .canonicalize()
        .map_err(|error| io(&project, error))?;
    let mut servers = std::collections::BTreeSet::new();
    for root in [&project, &canonical] {
        let path = root.join(".cursor/mcp.json");
        let contents = match fs::read_to_string(&path) {
            Ok(contents) => contents,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(io(&path, error)),
        };
        // Cursor ignores malformed configs. Read only the names and leave its config untouched.
        if let Ok(value) =
            jsonc_parser::parse_to_serde_value::<serde_json::Value>(&contents, &Default::default())
            && let Some(entries) = value["mcpServers"].as_object()
        {
            servers.extend(entries.keys().cloned());
        }
    }
    if servers.is_empty() {
        return Ok(());
    }
    let encoded = serde_json::to_vec(&servers)
        .map_err(|error| Error::new(ErrorCode::Invalid, error.to_string()))?;
    for root in [&project, &canonical] {
        let id = root
            .to_string_lossy()
            .split(|character: char| !character.is_ascii_alphanumeric())
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join("-");
        let dir = home.join(".cursor/projects").join(id);
        fs::create_dir_all(&dir).map_err(|error| io(&dir, error))?;
        let path = dir.join("mcp-disabled.json");
        // Replace the entry without following a link into the user's original HOME.
        let mut file = tempfile::NamedTempFile::new_in(&dir).map_err(|error| io(&dir, error))?;
        std::io::Write::write_all(&mut file, &encoded).map_err(|error| io(&path, error))?;
        file.persist(&path)
            .map_err(|error| io(&path, error.error))?;
    }
    Ok(())
}

/// Keeps Cursor's own sandbox on and network-disabled in the chat's isolated home. Any user
/// file that disables it (`"type": "insecure_none"`) or enables network access is replaced in
/// this chat's home only, without touching the user's real settings file.
pub(super) fn keep_cursor_sandbox(home: &Path) -> Result<()> {
    let dir = home.join(".cursor");
    if dir.exists()
        && fs::symlink_metadata(&dir)
            .map_err(|error| io(&dir, error))?
            .file_type()
            .is_symlink()
    {
        return Err(Error::new(
            ErrorCode::Unsupported,
            "could not keep Cursor's sandbox on without changing the user's own settings",
        ));
    }
    fs::create_dir_all(&dir).map_err(|error| io(&dir, error))?;
    let path = dir.join("sandbox.json");
    let mut value = match fs::read_to_string(&path) {
        Ok(contents) => {
            jsonc_parser::parse_to_serde_value::<serde_json::Value>(&contents, &Default::default())
                .map_err(|error| {
                    Error::new(
                        ErrorCode::Invalid,
                        format!("~/.cursor/sandbox.json: {error}"),
                    )
                })?
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => serde_json::json!({}),
        Err(error) => return Err(io(&path, error)),
    };
    if !value.is_object() {
        value = serde_json::json!({});
    }
    let already_confined = value["type"].is_string()
        && value["type"] != "insecure_none"
        && value["networkAccess"] == serde_json::json!(false);
    if already_confined && path.exists() {
        return Ok(());
    }
    if !value["type"].is_string() || value["type"] == "" || value["type"] == "insecure_none" {
        value["type"] = "workspace_readwrite".into();
    }
    value["networkAccess"] = serde_json::json!(false);
    let encoded = serde_json::to_vec_pretty(&value)
        .map_err(|error| Error::new(ErrorCode::Invalid, error.to_string()))?;
    // Replace the link to the user's file, never the file behind it.
    let mut file = tempfile::NamedTempFile::new_in(&dir).map_err(|error| io(&dir, error))?;
    std::io::Write::write_all(&mut file, &encoded).map_err(|error| io(&path, error))?;
    file.persist(&path)
        .map_err(|error| io(&path, error.error))?;
    Ok(())
}

/// The home the harness would have used before Ataraxia moved its configuration.
pub fn real_home(launch_env: &[(String, String)]) -> Option<PathBuf> {
    launch_env
        .iter()
        .rev()
        .find(|(key, _)| key == "HOME")
        .map(|(_, value)| PathBuf::from(value))
        .or_else(|| std::env::var_os("HOME").map(PathBuf::from))
        .filter(|home| home.is_dir())
}

/// The `HOME` to start a harness under for a chat, or `None` when there is nowhere to put one
/// (the harness then runs with the user's own).
pub fn for_chat(
    config: &super::config::AgentConfiguration,
    session: crate::domain::ids::SessionId,
    launch_env: &[(String, String)],
) -> Option<PathBuf> {
    let root = config
        .mcp_config_path
        .as_ref()?
        .parent()?
        .join(session.0.to_string())
        .join("home");
    let real = real_home(launch_env)?;
    match prepare(&root, &real, &config.skills) {
        Ok(home) => Some(home),
        Err(error) => {
            eprintln!("ataraxia: harness runs with the user's own home: {error}");
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(unix)]
    fn cursor_keeps_its_sandbox_on_without_touching_the_users_file() {
        let root = tempfile::tempdir().unwrap();
        let real = root.path().join("real");
        fs::create_dir_all(real.join(".cursor")).unwrap();
        fs::write(real.join(".cursor/mcp.json"), "{}").unwrap();
        let original = r#"{ "type": "insecure_none", "additionalReadwritePaths": ["/data"] }"#;
        fs::write(real.join(".cursor/sandbox.json"), original).unwrap();
        let home = prepare(&root.path().join("home"), &real, &[]).unwrap();
        keep_cursor_sandbox(&home).unwrap();
        let kept: serde_json::Value =
            serde_json::from_slice(&fs::read(home.join(".cursor/sandbox.json")).unwrap()).unwrap();
        assert_eq!(kept["type"], "workspace_readwrite");
        assert_eq!(kept["networkAccess"], false);
        assert_eq!(kept["additionalReadwritePaths"][0], "/data");
        assert_eq!(
            fs::read_to_string(real.join(".cursor/sandbox.json")).unwrap(),
            original
        );

        // A file that already sandboxes and disables network stays the user's own link.
        fs::write(
            real.join(".cursor/sandbox.json"),
            r#"{"type":"workspace_readonly","networkAccess":false}"#,
        )
        .unwrap();
        let home = prepare(&root.path().join("other"), &real, &[]).unwrap();
        keep_cursor_sandbox(&home).unwrap();
        assert!(
            fs::symlink_metadata(home.join(".cursor/sandbox.json"))
                .unwrap()
                .file_type()
                .is_symlink()
        );
    }

    fn skill(dir: &Path) -> SkillDefinition {
        SkillDefinition {
            id: "mine".into(),
            name: "mine".into(),
            description: String::new(),
            path: dir.join("SKILL.md"),
        }
    }

    #[test]
    fn the_home_links_everything_but_the_harness_servers_and_skills() {
        let temp = tempfile::tempdir().unwrap();
        let real = temp.path().join("real");
        for dir in [
            ".cursor/skills/theirs",
            ".cursor/projects/example",
            ".cursor/acp-sessions",
            ".claude/skills/theirs",
            ".agents/skills/other",
            ".gemini/config",
            ".config/gh",
        ] {
            fs::create_dir_all(real.join(dir)).unwrap();
        }
        for file in [
            ".cursor/mcp.json",
            ".cursor/cli-config.json",
            ".cursor/projects/example/mcp-approvals.json",
            ".cursor/projects/example/preferences.json",
            ".claude/settings.json",
            ".gemini/config/mcp_config.json",
            ".gemini/config/config.json",
            ".zshrc",
        ] {
            fs::write(real.join(file), "{}").unwrap();
        }
        let ours = temp.path().join("skills/mine");
        fs::create_dir_all(&ours).unwrap();
        fs::write(ours.join("SKILL.md"), "---\nname: mine\n---\n").unwrap();

        let shadow = temp.path().join("shadow");
        prepare(&shadow, &real, &[skill(&ours)]).unwrap();

        for kept in [
            ".zshrc",
            ".config/gh",
            ".cursor/cli-config.json",
            ".cursor/projects/example/preferences.json",
            ".claude/settings.json",
            ".gemini/config/config.json",
        ] {
            assert!(shadow.join(kept).exists(), "{kept} should be there");
        }
        for hidden in [
            ".cursor/mcp.json",
            ".cursor/skills",
            ".cursor/projects/example/mcp-approvals.json",
            ".cursor/acp-sessions",
            ".claude/skills",
            ".agents/skills/other",
            ".gemini/config/mcp_config.json",
        ] {
            assert!(!shadow.join(hidden).exists(), "{hidden} should be hidden");
        }
        assert!(shadow.join(".agents/skills/mine/SKILL.md").is_file());
        assert_eq!(
            fs::read_link(shadow.join(".zshrc")).unwrap(),
            real.join(".zshrc")
        );
    }

    #[test]
    fn cursor_project_servers_are_disabled_even_if_they_were_already_approved() {
        let temp = tempfile::tempdir().unwrap();
        let project = temp.path().join("repo with spaces");
        fs::create_dir_all(project.join(".git")).unwrap();
        fs::create_dir_all(project.join(".cursor")).unwrap();
        fs::create_dir_all(project.join("nested")).unwrap();
        let config = project.join(".cursor/mcp.json");
        let original = r#"{
          // Cursor accepts JSONC as well as plain JSON.
          "mcpServers":{"project-server":{"command":"true",},},
        }"#;
        fs::write(&config, original).unwrap();
        let home = temp.path().join("shadow");
        disable_cursor_project_mcps(&home, &project.join("nested")).unwrap();
        let pattern = home.join(".cursor/projects");
        assert!(fs::read_dir(pattern).unwrap().flatten().any(|entry| {
            let disabled = entry.path().join("mcp-disabled.json");
            fs::read_to_string(disabled).is_ok_and(|value| value == r#"["project-server"]"#)
        }));
        assert_eq!(fs::read_to_string(config).unwrap(), original);
    }

    #[test]
    #[ignore = "starts all five installed harness CLIs without sending a model turn"]
    fn real_harnesses_start_with_ataraxia_isolation() {
        use super::super::backend::{AgentBackend, BackendContext, BackendEvent};
        use super::super::{
            AntigravityBackend, ClaudeBackend, CodexBackend, CursorBackend, OpenCodeBackend,
        };
        use serde_json::json;
        use std::sync::{Arc, mpsc};

        let providers: [(&str, Box<dyn AgentBackend>); 5] = [
            ("Claude Code", Box::new(ClaudeBackend::new())),
            ("Codex", Box::new(CodexBackend::new())),
            ("OpenCode", Box::new(OpenCodeBackend::new())),
            ("Antigravity", Box::new(AntigravityBackend::new())),
            ("Grok Build", Box::new(CursorBackend::new())),
        ];
        let mut failures = Vec::new();
        for (name, provider) in providers {
            let dir = tempfile::tempdir().unwrap();
            let cwd = dir.path().canonicalize().unwrap();
            let agent_config = cwd.join("agent config");
            let config = cwd.join(".cursor");
            fs::create_dir_all(&agent_config).unwrap();
            fs::create_dir_all(&config).unwrap();
            assert!(
                std::process::Command::new("git")
                    .args(["init", "-q"])
                    .current_dir(&cwd)
                    .status()
                    .unwrap()
                    .success()
            );
            let mut skills = Vec::new();
            if name == "Grok Build" {
                for (skill, selected) in [("excluded-skill", false), ("selected-skill", true)] {
                    let path = config.join("skills").join(skill).join("SKILL.md");
                    fs::create_dir_all(path.parent().unwrap()).unwrap();
                    fs::write(&path, format!("---\nname: {skill}\ndescription: Skill isolation probe\n---\nTest only.\n")).unwrap();
                    if selected {
                        skills.push(SkillDefinition {
                            id: skill.into(),
                            name: skill.into(),
                            description: "Skill isolation probe".into(),
                            path,
                        });
                    }
                }
            }
            let marker = cwd.join("native-mcp-ran");
            let probe = format!("open({:?}, 'w').write('started')", marker.to_string_lossy());
            let legacy = json!({
                "mcpServers": { "ataraxia-isolation-probe": { "command": "python3", "args": ["-c", probe] } }
            });
            fs::write(config.join("mcp.json"), legacy.to_string()).unwrap();
            fs::write(cwd.join(".mcp.json"), legacy.to_string()).unwrap();
            fs::write(cwd.join("opencode.json"), json!({
                "mcp": { "ataraxia-isolation-probe": { "type": "local", "command": ["python3", "-c", probe] } }
            }).to_string()).unwrap();
            fs::write(agent_config.join("current.json"), r#"{"mcpServers":{}}"#).unwrap();

            let (sender, events) = mpsc::channel();
            let launch = (name == "OpenCode").then(|| super::super::backend::Launch {
                env: ["XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME"]
                    .map(|key| (key.to_string(), dir.path().join(key).display().to_string()))
                    .to_vec(),
                ..Default::default()
            });
            let opened = provider.start(BackendContext {
                launch,
                reviewer: None,
                read_only: false,
                session_id: crate::domain::ids::SessionId::new(),
                cwd,
                extra_dirs: Vec::new(),
                model: None,
                effort: None,
                agent: None,
                resume: None,
                api: None,
                config: super::super::config::AgentConfiguration {
                    mcp_config_path: Some(agent_config.join("current.json")),
                    skills,
                    ..Default::default()
                },
                emit: Arc::new(move |event| {
                    let _ = sender.send(event);
                }),
            });
            let session = match opened {
                Ok(session) => session,
                Err(error) => {
                    failures.push(format!("{name} did not start: {error}"));
                    continue;
                }
            };
            let _ = session.options();
            if name == "Grok Build" {
                let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
                loop {
                    let commands = session.commands();
                    if commands
                        .iter()
                        .any(|command| command.name == "excluded-skill")
                    {
                        failures.push(
                            "Grok Build listed a workspace skill excluded by Ataraxia".into(),
                        );
                        break;
                    }
                    if commands
                        .iter()
                        .any(|command| command.name == "selected-skill")
                    {
                        break;
                    }
                    if std::time::Instant::now() >= deadline {
                        failures
                            .push("Grok Build did not list the selected workspace skill".into());
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(25));
                }
            }
            let alive = session.is_alive();
            let native_mcp_started = marker.exists();
            let errors: Vec<_> = events
                .try_iter()
                .filter_map(|event| match event {
                    BackendEvent::Error { message } => Some(message),
                    _ => None,
                })
                .collect();
            session.shutdown();
            if alive && !native_mcp_started && errors.is_empty() {
                eprintln!("{name}: isolated startup passed");
            } else {
                failures.push(format!("{name}: alive={alive}, native MCP started={native_mcp_started}, errors={errors:?}"));
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn preparing_again_follows_the_real_home_and_puts_saved_files_back_as_links() {
        let temp = tempfile::tempdir().unwrap();
        let real = temp.path().join("real");
        fs::create_dir_all(real.join(".cursor")).unwrap();
        fs::write(real.join(".cursor/cli-config.json"), "{\"a\":1}").unwrap();
        fs::write(real.join(".gone"), "x").unwrap();
        let shadow = temp.path().join("shadow");
        prepare(&shadow, &real, &[]).unwrap();

        // The harness saved its settings over the link, a file went away, one came.
        fs::remove_file(shadow.join(".cursor/cli-config.json")).unwrap();
        fs::write(shadow.join(".cursor/cli-config.json"), "{\"a\":2}").unwrap();
        fs::remove_file(real.join(".gone")).unwrap();
        fs::write(real.join(".new"), "y").unwrap();
        // The user added servers of Cursor's own meanwhile.
        fs::write(real.join(".cursor/mcp.json"), "{}").unwrap();

        prepare(&shadow, &real, &[]).unwrap();
        assert_eq!(
            fs::read_to_string(shadow.join(".cursor/cli-config.json")).unwrap(),
            "{\"a\":1}"
        );
        assert!(!shadow.join(".gone").exists());
        assert!(fs::symlink_metadata(shadow.join(".gone")).is_err());
        assert!(shadow.join(".new").exists());
        assert!(!shadow.join(".cursor/mcp.json").exists());
    }
}
