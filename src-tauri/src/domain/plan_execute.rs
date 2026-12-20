//! Plan & Execute mode: structured planning, autonomous execution with per-step snapshots,
//! and isolated Virtual PRs presented in the chat once implementation finishes.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::ids::SessionId;
use super::insight::ChangeRepo;

/// Maximum number of files a non-mechanical step may plan to modify.
pub const MAX_STEP_FILES: usize = 7;
/// Maximum number of steps in one plan.
pub const MAX_STEPS: usize = 30;
/// Maximum number of Plan & Execute runs kept per chat.
pub const KEEP_RUNS: usize = 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanPhase {
    /// Mode active, waiting for the developer's request or first plan.
    Idle,
    /// Agent is drafting or updating the plan.
    Planning,
    /// Plan is presented in the chat for inspection and queued comments.
    Refining,
    /// Plan was validated; steps are executing autonomously.
    Executing,
    /// Steps finished; main agent is merging, resolving conflicts and validating.
    Integrating,
    /// All work is done; the single Virtual PRs component is presented in the chat.
    Reviewing,
    /// Mode was closed for this run; its plan and Virtual PRs stay readable in the transcript.
    Ended,
}

impl PlanPhase {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Idle => "idle",
            Self::Planning => "planning",
            Self::Refining => "refining",
            Self::Executing => "executing",
            Self::Integrating => "integrating",
            Self::Reviewing => "reviewing",
            Self::Ended => "ended",
        }
    }

    pub fn is_active(self) -> bool {
        !matches!(self, Self::Ended)
    }

    pub fn is_executing(self) -> bool {
        matches!(self, Self::Executing | Self::Integrating)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanStepStatus {
    Pending,
    InProgress,
    Done,
    Failed,
    Skipped,
}

impl PlanStepStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::InProgress => "in_progress",
            Self::Done => "done",
            Self::Failed => "failed",
            Self::Skipped => "skipped",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "pending" => Some(Self::Pending),
            "in_progress" => Some(Self::InProgress),
            "done" => Some(Self::Done),
            "failed" => Some(Self::Failed),
            "skipped" => Some(Self::Skipped),
            _ => None,
        }
    }
}

/// One semantically coherent implementation step, which becomes one Virtual PR after execution.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanStep {
    pub id: String,
    pub order: u32,
    pub title: String,
    pub objective: String,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub files_planned: Vec<String>,
    /// Exempt from the 7-file limit (systematic replaces, renames, mechanical transforms).
    #[serde(default)]
    pub mechanical: bool,
    #[serde(default)]
    pub depends_on: Vec<String>,
    #[serde(default)]
    pub parallel_group: Option<String>,
    #[serde(default)]
    pub behavior_before: Option<String>,
    #[serde(default)]
    pub behavior_after: Option<String>,
    pub status: PlanStepStatus,
    #[serde(default)]
    pub subagent: Option<String>,
    #[serde(default)]
    pub started_at: Option<String>,
    #[serde(default)]
    pub finished_at: Option<String>,
    /// Isolated per-repository diff snapshot captured for this step's Virtual PR.
    #[serde(default)]
    pub repositories: Vec<ChangeRepo>,
    /// Base snapshot revisions taken when this step started, keyed by repository id.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub step_bases: BTreeMap<String, String>,
}

/// The structured plan presented in the Plan component of the chat.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanDocument {
    pub version: u32,
    pub title: String,
    pub overview: String,
    #[serde(default)]
    pub functional_behaviors: Vec<String>,
    #[serde(default)]
    pub non_functional_behaviors: Vec<String>,
    #[serde(default)]
    pub attention_points: Vec<String>,
    /// Optional additional Markdown (may contain SVG, HTML or Mermaid diagrams).
    #[serde(default)]
    pub body_markdown: String,
}

/// One Plan & Execute run inside a chat session.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanRun {
    pub id: String,
    pub session_id: SessionId,
    pub phase: PlanPhase,
    #[serde(default)]
    pub plan: Option<PlanDocument>,
    #[serde(default)]
    pub steps: Vec<PlanStep>,
    /// Turn where the current plan was produced, anchoring the Plan component in the transcript.
    #[serde(default)]
    pub plan_turn_id: Option<String>,
    /// Turn where execution finished, anchoring the single Virtual PRs component.
    #[serde(default)]
    pub review_turn_id: Option<String>,
    #[serde(default)]
    pub integration_summary: Option<String>,
    /// Whether the agent has already received the initial Plan & Execute prompt briefing for the current phase.
    #[serde(default)]
    pub briefed_phase: Option<PlanPhase>,
    /// Fallback base snapshot revisions captured when execution started, keyed by repository id.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub run_bases: BTreeMap<String, String>,
    pub created_at: String,
    pub updated_at: String,
}
