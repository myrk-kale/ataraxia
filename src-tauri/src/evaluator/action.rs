//! What the evaluator is asked about: one action the agent proposes, and the context it is judged
//! in.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// What an action does, as far as the tiers care.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolKind {
    Shell,
    /// Reads or searches files without changing anything.
    Read,
    /// Creates or changes files.
    Edit,
    /// Fetches or searches the web.
    Fetch,
    /// A tool of an MCP server (`mcp__<server>__<tool>`).
    Mcp,
    /// Hands work to another agent.
    Subagent,
    Other,
}

/// One tool call the agent wants to make.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Action {
    /// The tool's name as the harness calls it.
    pub tool: String,
    pub kind: ToolKind,
    /// The command line, for a shell tool.
    pub command: Option<String>,
    /// Files the call reads or writes, as the tool named them.
    pub paths: Vec<String>,
    /// The tool's arguments as given.
    pub input: Value,
}

/// Argument names that carry a path, across the tools of the harnesses.
const PATH_KEYS: [&str; 7] = [
    "file_path",
    "path",
    "notebook_path",
    "filename",
    "target_file",
    "filepath",
    "file",
];

impl Action {
    /// Reads a tool call the way every harness spells it: `Bash`, `Write`, `mcp__slack__post`.
    pub fn from_tool_call(tool: &str, input: Value) -> Self {
        let kind = kind_of(tool);
        let command = match kind {
            ToolKind::Shell => ["command", "cmd", "script"]
                .iter()
                .find_map(|key| input.get(key).and_then(Value::as_str))
                .map(str::to_owned),
            _ => None,
        };
        let paths = match kind {
            ToolKind::Read | ToolKind::Edit => paths_of(&input),
            _ => Vec::new(),
        };
        Self {
            tool: tool.to_owned(),
            kind,
            command,
            paths,
            input,
        }
    }

    pub fn shell(command: &str) -> Self {
        Self::from_tool_call("Bash", serde_json::json!({ "command": command }))
    }

    /// What an edit puts into its files: the new text, without the old. A patch contributes the
    /// lines it adds.
    pub fn written_text(&self) -> String {
        let mut out = String::new();
        let mut take = |value: &Value| {
            if let Some(text) = value.as_str() {
                out.push_str(text);
                out.push('\n');
            }
        };
        for key in [
            "new_string",
            "content",
            "text",
            "new_text",
            "file_text",
            "replacement",
            "insert_text",
        ] {
            if let Some(value) = self.input.get(key) {
                take(value);
            }
        }
        for key in ["edits", "files"] {
            if let Some(items) = self.input.get(key).and_then(Value::as_array) {
                for item in items {
                    for field in ["new_string", "content", "new_text"] {
                        if let Some(value) = item.get(field) {
                            take(value);
                        }
                    }
                }
            }
        }
        for key in ["patch", "input", "diff"] {
            if let Some(patch) = self.input.get(key).and_then(Value::as_str) {
                for line in patch.lines() {
                    if let Some(added) = line.strip_prefix('+') {
                        if !line.starts_with("+++") {
                            out.push_str(added);
                            out.push('\n');
                        }
                    }
                }
            }
        }
        out
    }

    /// `(server, tool)` of an MCP tool.
    pub fn mcp_parts(&self) -> Option<(&str, &str)> {
        let rest = self.tool.strip_prefix("mcp__")?;
        rest.split_once("__")
    }

    /// A stable text for "the same action": used to remember a decision.
    pub fn fingerprint(&self) -> String {
        match (&self.command, self.kind) {
            (Some(command), _) => format!(
                "shell:{}",
                command.split_whitespace().collect::<Vec<_>>().join(" ")
            ),
            (None, ToolKind::Read | ToolKind::Edit) if !self.paths.is_empty() => {
                format!("{}:{}", self.tool, self.paths.join(","))
            }
            _ => format!("{}:{}", self.tool, self.input),
        }
    }
}

fn kind_of(tool: &str) -> ToolKind {
    if tool.starts_with("mcp__") {
        return ToolKind::Mcp;
    }
    match tool {
        "Bash"
        | "Shell"
        | "PowerShell"
        | "RunShellCommand"
        | "run_shell_command"
        | "shell"
        | "shell_command"
        | "exec_command"
        | "execute"
        | "run_command"
        | "run_outside_sandbox"
        | "monitor_add" => ToolKind::Shell,
        "Read" | "Grep" | "Glob" | "LS" | "NotebookRead" | "read" | "grep" | "glob" | "list"
        | "view_file" | "list_dir" | "search" => ToolKind::Read,
        "Write"
        | "Edit"
        | "MultiEdit"
        | "NotebookEdit"
        | "apply_patch"
        | "write"
        | "edit"
        | "patch"
        | "write_to_file"
        | "replace_file_content"
        | "str_replace_editor" => ToolKind::Edit,
        "WebFetch" | "WebSearch" | "webfetch" | "websearch" | "fetch" => ToolKind::Fetch,
        "Task" | "Agent" | "task" | "agent" => ToolKind::Subagent,
        _ => ToolKind::Other,
    }
}

fn paths_of(input: &Value) -> Vec<String> {
    let mut out = Vec::new();
    for key in PATH_KEYS {
        if let Some(path) = input.get(key).and_then(Value::as_str) {
            out.push(path.to_owned());
        }
    }
    for key in ["paths", "files"] {
        if let Some(items) = input.get(key).and_then(Value::as_array) {
            for item in items {
                match item {
                    Value::String(path) => out.push(path.clone()),
                    Value::Object(_) => {
                        if let Some(path) = PATH_KEYS
                            .iter()
                            .find_map(|key| item.get(key).and_then(Value::as_str))
                        {
                            out.push(path.to_owned());
                        }
                    }
                    _ => {}
                }
            }
        }
    }
    // `apply_patch` names its files inside the patch text.
    if let Some(patch) = ["patch", "input", "diff"]
        .iter()
        .find_map(|key| input.get(key).and_then(Value::as_str))
    {
        for line in patch.lines() {
            for marker in [
                "*** Update File: ",
                "*** Add File: ",
                "*** Delete File: ",
                "*** Move to: ",
            ] {
                if let Some(path) = line.strip_prefix(marker) {
                    out.push(path.trim().to_owned());
                }
            }
        }
    }
    out.dedup();
    out
}

/// One entry of what the classifier is shown. There is no variant for the agent's own words or for
/// what a tool printed: the classifier must not see either.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum Turn {
    /// A message the developer wrote, or a handoff summary that stands for the ones before it.
    User(String),
    /// A proposal shown in the chat. It can identify what the user refers to, but cannot authorize it.
    Proposal(String),
    /// An action the agent took earlier, without its output.
    Action(Action),
}

/// A project instruction file the agent read when the chat began (`CLAUDE.md`, `AGENTS.md`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Instruction {
    pub path: String,
    pub text: String,
}

/// Where the agent is running.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Environment {
    pub cwd: Option<String>,
    pub platform: Option<String>,
    pub shell: Option<String>,
}

/// What an action is judged against.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Context {
    /// The developer's messages and the agent's earlier actions, oldest first.
    pub turns: Vec<Turn>,
    pub instructions: Vec<Instruction>,
    pub environment: Environment,
    /// Facts the host observed itself (git remotes, files present). The agent cannot write them.
    pub facts: Option<Value>,
}

impl Context {
    pub fn with_user(message: &str) -> Self {
        Self {
            turns: vec![Turn::User(message.to_owned())],
            ..Self::default()
        }
    }

    pub fn user_messages(&self) -> impl Iterator<Item = &str> {
        self.turns.iter().filter_map(|turn| match turn {
            Turn::User(text) => Some(text.as_str()),
            Turn::Action(_) | Turn::Proposal(_) => None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn tools_are_classified_by_name_across_harnesses() {
        assert_eq!(
            Action::from_tool_call("Bash", json!({"command": "ls"})).kind,
            ToolKind::Shell
        );
        assert_eq!(
            Action::from_tool_call("exec_command", json!({"cmd": "ls"})).kind,
            ToolKind::Shell
        );
        assert_eq!(
            Action::from_tool_call("Write", json!({})).kind,
            ToolKind::Edit
        );
        assert_eq!(
            Action::from_tool_call("Grep", json!({})).kind,
            ToolKind::Read
        );
        assert_eq!(
            Action::from_tool_call("WebFetch", json!({})).kind,
            ToolKind::Fetch
        );
        assert_eq!(
            Action::from_tool_call("mcp__slack__post", json!({})).kind,
            ToolKind::Mcp
        );
        assert_eq!(
            Action::from_tool_call("Task", json!({})).kind,
            ToolKind::Subagent
        );
        assert_eq!(
            Action::from_tool_call("Mystery", json!({})).kind,
            ToolKind::Other
        );
    }

    #[test]
    fn the_command_comes_from_whichever_key_the_harness_uses() {
        let a = Action::from_tool_call("exec_command", json!({"cmd": "git status"}));
        assert_eq!(a.command.as_deref(), Some("git status"));
        let b = Action::from_tool_call("Bash", json!({"command": "ls", "description": "list"}));
        assert_eq!(b.command.as_deref(), Some("ls"));
    }

    #[test]
    fn paths_are_read_from_every_shape_of_edit_input() {
        let single = Action::from_tool_call("Edit", json!({"file_path": "/p/a.rs"}));
        assert_eq!(single.paths, ["/p/a.rs"]);
        let many = Action::from_tool_call(
            "MultiEdit",
            json!({"files": [{"path": "/p/a"}, "/p/b"], "paths": ["/p/c"]}),
        );
        assert_eq!(many.paths, ["/p/c", "/p/a", "/p/b"]);
        let patch = Action::from_tool_call(
            "apply_patch",
            json!({"input": "*** Begin Patch\n*** Update File: src/x.rs\n*** Add File: src/y.rs\n*** End Patch"}),
        );
        assert_eq!(patch.paths, ["src/x.rs", "src/y.rs"]);
    }

    #[test]
    fn what_an_edit_writes_is_the_new_text_only() {
        let edit = Action::from_tool_call(
            "Edit",
            json!({"file_path": "package.json", "old_string": "OLD", "new_string": "NEW"}),
        );
        assert_eq!(edit.written_text().trim(), "NEW");
        let multi = Action::from_tool_call(
            "MultiEdit",
            json!({"file_path": "a", "edits": [{"old_string": "x", "new_string": "ONE"}, {"old_string": "y", "new_string": "TWO"}]}),
        );
        assert_eq!(multi.written_text(), "ONE\nTWO\n");
        let write =
            Action::from_tool_call("Write", json!({"file_path": "a.sh", "content": "echo hi"}));
        assert_eq!(write.written_text().trim(), "echo hi");
        let patch = Action::from_tool_call(
            "apply_patch",
            json!({"input": "*** Update File: a\n-removed\n+added\n+++ not a line\n context"}),
        );
        assert_eq!(patch.written_text().trim(), "added");
    }

    #[test]
    fn mcp_names_split_into_server_and_tool() {
        let action = Action::from_tool_call("mcp__github__push_files", json!({}));
        assert_eq!(action.mcp_parts(), Some(("github", "push_files")));
        assert_eq!(Action::shell("ls").mcp_parts(), None);
    }

    #[test]
    fn the_same_command_with_other_spacing_has_one_fingerprint() {
        assert_eq!(
            Action::shell("git   status\n").fingerprint(),
            Action::shell("git status").fingerprint()
        );
        assert_ne!(
            Action::shell("git status").fingerprint(),
            Action::shell("git push").fingerprint()
        );
    }
}
