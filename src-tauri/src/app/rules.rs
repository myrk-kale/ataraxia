//! Automation rules (IF the conditions hold THEN the actions run): what is kept and the one
//! action that needs the machine, a shell command.
//!
//! A rule is a JSON object the interface owns (its conditions and actions are an open registry
//! there), so it is stored as written. What is checked here is what can hurt: how much is kept,
//! and that a command only ever runs when it is the text of an enabled, saved rule, never one the
//! caller supplies.

use std::io::Read;
use std::path::Path;
use std::process::Stdio;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;

use crate::domain::{Error, ErrorCode, Result};
use crate::ports::Store;
use crate::spawn;

const KEY: &str = "rules.list";
const MAX_RULES: usize = 50;
const MAX_BYTES: usize = 256 * 1024;
const MAX_COMMAND_CHARS: usize = 4_000;
const RUN_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_OUTPUT: usize = 4_000;

/// How a shell command ended.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct CommandOutcome {
    pub ok: bool,
    pub exit_code: Option<i32>,
    /// What it printed (both streams), the tail when long.
    pub output: String,
}

pub fn list(store: &dyn Store) -> Result<Vec<Value>> {
    let Some(text) = store.get_preference(KEY)? else {
        return Ok(Vec::new());
    };
    // A value that cannot be read is shown as no rules; the next save replaces it.
    Ok(serde_json::from_str(&text).unwrap_or_default())
}

pub fn save(store: &dyn Store, rules: Vec<Value>) -> Result<Vec<Value>> {
    if rules.len() > MAX_RULES {
        return Err(Error::new(
            ErrorCode::Invalid,
            format!("at most {MAX_RULES} rules"),
        ));
    }
    let mut seen = std::collections::HashSet::new();
    for rule in &rules {
        let id = rule
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
            .ok_or_else(|| Error::new(ErrorCode::Invalid, "a rule has no id"))?;
        if !seen.insert(id.to_string()) {
            return Err(Error::new(ErrorCode::Invalid, "two rules share an id"));
        }
        for action in rule_actions(rule) {
            let too_long =
                action_command(action).is_some_and(|c| c.chars().count() > MAX_COMMAND_CHARS);
            if too_long {
                return Err(Error::new(ErrorCode::Invalid, "a command is too long"));
            }
        }
    }
    let text = serde_json::to_string(&rules)
        .map_err(|error| Error::new(ErrorCode::Invalid, error.to_string()))?;
    if text.len() > MAX_BYTES {
        return Err(Error::new(ErrorCode::Invalid, "the rules are too large"));
    }
    store.set_preference(KEY, &text)?;
    Ok(rules)
}

fn rule_actions(rule: &Value) -> impl Iterator<Item = &Value> {
    rule.get("actions")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
}

fn action_command(action: &Value) -> Option<&str> {
    (action.get("type").and_then(Value::as_str) == Some("shell"))
        .then(|| action.get("command").and_then(Value::as_str))
        .flatten()
}

/// The command of action `index` of the saved rule `rule_id`, if that rule is on and the action
/// is a shell command.
pub fn saved_command(store: &dyn Store, rule_id: &str, index: usize) -> Result<String> {
    let rules = list(store)?;
    let rule = rules
        .iter()
        .find(|rule| rule.get("id").and_then(Value::as_str) == Some(rule_id))
        .ok_or_else(|| Error::new(ErrorCode::NotFound, "that rule is not saved"))?;
    if rule.get("enabled").and_then(Value::as_bool) != Some(true) {
        return Err(Error::new(ErrorCode::Invalid, "that rule is off"));
    }
    let command = rule_actions(rule)
        .nth(index)
        .and_then(action_command)
        .map(str::trim)
        .filter(|command| !command.is_empty())
        .ok_or_else(|| Error::new(ErrorCode::Invalid, "that action is not a shell command"))?;
    Ok(command.to_string())
}

/// Runs `command` through the shell in `cwd`, giving up after a minute.
pub fn run_shell(
    command: &str,
    cwd: &Path,
    session_id: &str,
    rule_id: &str,
) -> Result<CommandOutcome> {
    let mut shell = if cfg!(windows) {
        let mut shell = spawn::command("cmd");
        shell.arg("/C").arg(command);
        shell
    } else {
        let mut shell = spawn::command("/bin/sh");
        shell.arg("-c").arg(command);
        shell
    };
    let mut child = shell
        .current_dir(cwd)
        .env("PATH", super::lint::tool_path())
        .env("ATARAXIA_RULE_ID", rule_id)
        .env("ATARAXIA_SESSION_ID", session_id)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| {
            Error::new(
                ErrorCode::Io,
                format!("could not start the command: {error}"),
            )
        })?;
    let read = |stream: Option<Box<dyn Read + Send>>| {
        std::thread::spawn(move || {
            let mut buffer = Vec::new();
            if let Some(stream) = stream {
                let _ = stream.take(1 << 20).read_to_end(&mut buffer);
            }
            String::from_utf8_lossy(&buffer).into_owned()
        })
    };
    let stdout = read(
        child
            .stdout
            .take()
            .map(|s| Box::new(s) as Box<dyn Read + Send>),
    );
    let stderr = read(
        child
            .stderr
            .take()
            .map(|s| Box::new(s) as Box<dyn Read + Send>),
    );
    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if started.elapsed() > RUN_TIMEOUT => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(Error::new(
                    ErrorCode::Io,
                    "the command took more than a minute and was stopped",
                ));
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(20)),
            Err(error) => return Err(Error::new(ErrorCode::Io, error.to_string())),
        }
    };
    let mut output = stdout.join().unwrap_or_default();
    output.push_str(&stderr.join().unwrap_or_default());
    Ok(CommandOutcome {
        ok: status.success(),
        exit_code: status.code(),
        output: tail(output.trim(), MAX_OUTPUT),
    })
}

fn tail(text: &str, max: usize) -> String {
    let count = text.chars().count();
    if count <= max {
        return text.to_string();
    }
    let kept: String = text.chars().skip(count - max).collect();
    format!("…{kept}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::adapters::sqlite::SqliteStore;
    use serde_json::json;

    fn rule(id: &str, enabled: bool, command: &str) -> Value {
        json!({ "id": id, "enabled": enabled, "actions": [{ "type": "prompt", "text": "hi" }, { "type": "shell", "command": command }] })
    }

    #[test]
    fn saved_rules_come_back_as_they_were_written() {
        let store = SqliteStore::open_in_memory().unwrap();
        assert!(list(&store).unwrap().is_empty());
        let rules = vec![rule("a", true, "echo a"), rule("b", false, "echo b")];
        save(&store, rules.clone()).unwrap();
        assert_eq!(list(&store).unwrap(), rules);
    }

    #[test]
    fn a_rule_without_an_id_or_with_a_taken_one_is_refused() {
        let store = SqliteStore::open_in_memory().unwrap();
        assert!(save(&store, vec![json!({ "enabled": true })]).is_err());
        assert!(save(&store, vec![rule("a", true, "x"), rule("a", true, "y")]).is_err());
    }

    #[test]
    fn too_many_rules_and_too_long_a_command_are_refused() {
        let store = SqliteStore::open_in_memory().unwrap();
        let many: Vec<Value> = (0..=MAX_RULES)
            .map(|n| rule(&n.to_string(), true, "x"))
            .collect();
        assert!(save(&store, many).is_err());
        let long = "x".repeat(MAX_COMMAND_CHARS + 1);
        assert!(save(&store, vec![rule("a", true, &long)]).is_err());
    }

    #[test]
    fn only_the_command_of_a_saved_enabled_rule_can_be_asked_for() {
        let store = SqliteStore::open_in_memory().unwrap();
        save(
            &store,
            vec![
                rule("on", true, "  echo hi  "),
                rule("off", false, "echo no"),
            ],
        )
        .unwrap();
        assert_eq!(saved_command(&store, "on", 1).unwrap(), "echo hi");
        assert!(
            saved_command(&store, "on", 0).is_err(),
            "action 0 is a prompt"
        );
        assert!(saved_command(&store, "on", 5).is_err());
        assert!(
            saved_command(&store, "off", 1).is_err(),
            "a rule that is off runs nothing"
        );
        assert!(saved_command(&store, "missing", 1).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_command_runs_in_its_folder_and_reports_how_it_ended() {
        let dir = std::env::temp_dir();
        let done = run_shell("echo hello; echo oops 1>&2", &dir, "s", "r").unwrap();
        assert!(done.ok);
        assert!(done.output.contains("hello") && done.output.contains("oops"));
        let failed = run_shell("exit 3", &dir, "s", "r").unwrap();
        assert_eq!((failed.ok, failed.exit_code), (false, Some(3)));
        let seen = run_shell("printf %s \"$ATARAXIA_RULE_ID\"", &dir, "s", "rule-1").unwrap();
        assert_eq!(seen.output, "rule-1");
    }

    #[test]
    fn a_long_output_keeps_its_end() {
        let text = "a".repeat(10) + "tail";
        assert_eq!(tail(&text, 4), "…tail");
        assert_eq!(tail("short", 10), "short");
    }
}
