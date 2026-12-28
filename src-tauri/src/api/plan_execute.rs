//! Plan & Execute tools of the `ataraxia` MCP server: structured planning, per-step snapshot
//! tracking, integration and completion into isolated Virtual PRs.

use serde_json::{Value, json};

use super::{ApiResult, ApiService, mcp};
use crate::domain::plan_execute::{MAX_STEP_FILES, MAX_STEPS};

/// Said to the model when its chat is running in Plan & Execute mode.
pub(super) const INSTRUCTIONS: &str = "\
This chat is in Plan & Execute mode: structured planning, autonomous execution, and isolated Virtual PR review.\n\
1. Plan: publish a concise, clear plan with `plan_write` before editing files. Decompose into semantically coherent steps (max 7 files per step unless `mechanical: true` for systematic replaces/renames). Model `depends_on` and `parallel_group` for subagent parallelization. State functional behaviors, non-functional behaviors, attention points, and before/after behaviors for existing systems. You may use SVG, HTML or Mermaid diagrams in `overview` or `body_markdown`.\n\
2. Refine: stop after `plan_write` and wait for the developer's validation or comments. Update the plan with `plan_write` when they ask for changes.\n\
3. Execute: once validated, implement autonomously. Call `plan_step_start(step_id)` before each step and `plan_step_complete(step_id, summary, files?)` as soon as it finishes so Ataraxia captures its isolated Virtual PR diff snapshot. Delegate independent steps to subagents (`subagent_run`) when helpful; you remain responsible for integration, conflicts and validation.\n\
4. Integrate & Review: call `plan_integrate` while merging/validating, then `plan_finish(summary)` when done to present the single Virtual PRs component in the chat.";

fn step_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "id": { "type": "string", "maxLength": 32, "description": "Short unique step id (e.g. s1). Keep existing ids when refining." },
            "title": { "type": "string", "maxLength": 160, "description": "Short semantic step title (becomes the Virtual PR title)." },
            "objective": { "type": "string", "maxLength": 2000, "description": "What this step achieves." },
            "files_planned": {
                "type": "array",
                "items": { "type": "string" },
                "description": format!("Planned file paths to modify (max {MAX_STEP_FILES} unless mechanical: true).")
            },
            "mechanical": { "type": "boolean", "description": "True only for mechanical changes (systematic replaces, renames, mechanical transforms) exempt from the 7-file cap." },
            "depends_on": {
                "type": "array",
                "items": { "type": "string" },
                "description": "Ids of steps that must finish before this step."
            },
            "parallel_group": { "type": "string", "maxLength": 64, "description": "Optional group name for independent steps that can run in parallel via subagents." },
            "behavior_before": { "type": "string", "maxLength": 2000, "description": "In existing systems: previous behavior before this step." },
            "behavior_after": { "type": "string", "maxLength": 2000, "description": "In existing systems: expected behavior after this step." }
        },
        "required": ["title", "objective"]
    })
}

pub(super) fn tools() -> Vec<Value> {
    vec![
        mcp::tool(
            "plan_write",
            "Publish or refine the Plan & Execute plan for this chat. Works only while the developer has that mode on. Enforces the 7-file-per-step rule (unless mechanical: true) and non-cyclic dependencies. Presents the Plan component in the chat and waits for developer refinement or validation.",
            json!({
                "title": { "type": "string", "maxLength": 160, "description": "Short title for the plan." },
                "overview": { "type": "string", "maxLength": 12000, "description": "Short, objective Markdown overview (may include SVG, HTML or Mermaid diagrams)." },
                "functional_behaviors": { "type": "array", "items": { "type": "string" }, "description": "Explicit functional behaviors to deliver." },
                "non_functional_behaviors": { "type": "array", "items": { "type": "string" }, "description": "Explicit non-functional behaviors (performance, security, reliability, UX)." },
                "attention_points": { "type": "array", "items": { "type": "string" }, "description": "Risks, edge cases and points of attention." },
                "body_markdown": { "type": "string", "maxLength": 30000, "description": "Optional Markdown appendix (architecture notes, SVG, HTML or Mermaid diagrams)." },
                "steps": { "type": "array", "minItems": 1, "maxItems": MAX_STEPS, "items": step_schema() }
            }),
            &["title", "overview", "steps"],
            false,
        ),
        mcp::tool(
            "plan_read",
            "Read the active Plan & Execute run of this chat (phase, plan version, steps and statuses).",
            json!({}),
            &[],
            true,
        ),
        mcp::tool(
            "plan_step_start",
            "Mark a planned step as in_progress and record its base git snapshot so its diff is isolated as a Virtual PR. Call right before implementing or delegating the step.",
            json!({
                "step_id": { "type": "string", "description": "The step id from the plan." },
                "subagent": { "type": "string", "maxLength": 64, "description": "Optional name/harness of the subagent executing this step." }
            }),
            &["step_id"],
            false,
        ),
        mcp::tool(
            "plan_step_complete",
            "Mark a planned step complete (or failed/skipped) and snapshot its isolated diff for its Virtual PR. Pass `files` when parallel subagents edited disjoint files in the same checkout.",
            json!({
                "step_id": { "type": "string", "description": "The step id from the plan." },
                "summary": { "type": "string", "maxLength": 4000, "description": "Concise summary of what was implemented in this step." },
                "status": { "type": "string", "enum": ["done", "failed", "skipped"], "description": "Default done." },
                "files": { "type": "array", "items": { "type": "string" }, "description": "Optional explicit file paths belonging to this step (isolates parallel edits)." }
            }),
            &["step_id"],
            false,
        ),
        mcp::tool(
            "plan_integrate",
            "Enter the Integrate phase while merging subagent outputs, resolving conflicts and running final validation.",
            json!({
                "summary": { "type": "string", "maxLength": 4000, "description": "Optional integration notes." }
            }),
            &[],
            false,
        ),
        mcp::tool(
            "plan_finish",
            "Complete execution and integration, presenting the single Virtual PRs review component in the chat.",
            json!({
                "summary": { "type": "string", "maxLength": 4000, "description": "Final integration and validation summary." }
            }),
            &[],
            false,
        ),
    ]
}

impl ApiService {
    pub(super) fn has_plan_execute(&self) -> bool {
        self.plan_execute
            .as_ref()
            .is_some_and(|pe| pe.active(self.scope))
    }

    /// Whether to list the plan tools. A harness reads the list once, when its session starts, so
    /// every chat that can turn the mode on has them; the calls are refused until it does.
    pub(super) fn offers_plan_execute(&self) -> bool {
        // Those are the chats that keep a checklist.
        self.plan_execute.is_some() && self.has_checklist()
    }

    pub(super) fn call_plan_execute_tool(&self, name: &str, args: &Value) -> Value {
        let write = name != "plan_read";
        let outcome = self.run_plan_execute_tool(name, args, write);
        self.audit(&format!("MCP {name}"), write, &outcome);
        match outcome {
            Ok(value) => json!({
                "content": [{ "type": "text", "text": value.to_string() }],
                "isError": false
            }),
            Err(error) => json!({
                "content": [{ "type": "text", "text": error.message }],
                "isError": true
            }),
        }
    }

    fn run_plan_execute_tool(&self, name: &str, args: &Value, write: bool) -> ApiResult<Value> {
        let pe = self
            .plan_execute
            .as_ref()
            .filter(|pe| pe.active(self.scope))
            .ok_or_else(|| mcp::bad("Plan & Execute mode is not active on this chat"))?;
        if write {
            self.require_write()?;
        }
        let result = match name {
            "plan_read" => pe.read(self.scope),
            "plan_write" => pe.write_plan(self.scope, args),
            "plan_step_start" => pe.step_start(self.scope, args),
            "plan_step_complete" => pe.step_complete(self.scope, args),
            "plan_integrate" => pe.integrate(self.scope, args),
            "plan_finish" => pe.finish(self.scope, args),
            other => return Err(mcp::bad(format!("there is no tool {other}"))),
        };
        result.map_err(Into::into)
    }
}
