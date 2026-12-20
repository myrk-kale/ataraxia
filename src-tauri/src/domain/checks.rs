//! The checks a repository keeps for its agents in `.agents/`, run on what an agent changed.
//!
//! Two kinds, one result. A linter is a pattern rule in ast-grep's YAML (`.agents/linters/`): it
//! looks at the syntax of a file and answers at once. A judge is a criterion in Markdown
//! (`.agents/judges/`) that a model applies to the change, for what a pattern cannot see. Both
//! report [`Finding`]s, so the chat and the agent read them the same way.

use serde::{Deserialize, Serialize};

use super::ids::SessionId;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum CheckKind {
    Linter,
    Judge,
}

/// Something a check found in the change.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Finding {
    pub kind: CheckKind,
    /// The linter rule's `id`, or the judge's name.
    pub check: String,
    /// The repository it is in, by name.
    pub repository: String,
    pub path: String,
    /// 1-based; a judge may not point at a line.
    pub line: Option<u32>,
    /// `error`, `warning`, `info` or `hint`.
    pub severity: String,
    pub message: String,
}

impl Finding {
    /// Errors and warnings go back to the agent; hints and notes are only shown.
    pub fn blocks(&self) -> bool {
        matches!(self.severity.as_str(), "error" | "warning")
    }
}

/// One rule of a linter file, as it was read.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinterRule {
    pub id: String,
    /// The file it came from, relative to the repository.
    pub file: String,
    pub language: String,
    pub severity: String,
    pub message: String,
}

/// What running the linters over some files gave: the rules that loaded, what they found, and
/// the files that could not be read as rules (a YAML error, an unknown language).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LinterRun {
    pub rules: Vec<LinterRule>,
    pub findings: Vec<Finding>,
    pub problems: Vec<String>,
}

/// A judge file of `.agents/judges/`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Judge {
    pub name: String,
    pub file: String,
    pub description: String,
    /// Globs of the files it looks at; empty means every file.
    pub paths: Vec<String>,
    /// What it looks for: the body of the file.
    #[serde(skip)]
    pub criterion: String,
}

/// What one repository gives its agents, as the chat shows it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryChecks {
    pub name: String,
    pub linters: Vec<LinterRule>,
    pub judges: Vec<Judge>,
    /// `AGENTS.md` and `CLAUDE.md` at the root, when there.
    pub instructions: Vec<String>,
    /// Skill names under `.agents/skills`.
    pub skills: Vec<String>,
    /// Files of `.agents/` that could not be used, and why.
    pub problems: Vec<String>,
}

/// One pass of the checks over the work of a chat.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChecksRun {
    pub id: String,
    pub session_id: SessionId,
    pub turn_id: Option<String>,
    pub kind: CheckKind,
    pub created_at: String,
    /// How many checks ran (linter rules, or judges).
    pub checks: u32,
    /// How many changed files they looked at.
    pub files: u32,
    pub findings: Vec<Finding>,
    /// Whether the findings were sent back to the agent.
    pub sent: bool,
}

/// Everything the chat's status panel shows.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChecksStatus {
    pub repositories: Vec<RepositoryChecks>,
    /// The latest linter pass and the latest judge pass, when there were any.
    pub linted: Option<ChecksRun>,
    pub judged: Option<ChecksRun>,
    /// Judges reading the change now.
    pub judging: Vec<String>,
}
