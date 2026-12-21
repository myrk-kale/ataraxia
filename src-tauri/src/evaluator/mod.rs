//! Contextual policy for proposed agent actions.

pub mod action;
pub mod config;
pub mod paths;
pub mod payload;
pub mod pipeline;
pub mod prompt;
pub mod readonly;
pub mod reviewer;
pub mod rules;
pub mod shell;
pub mod tiers;
pub mod verdict;

/// Sent with every refusal. A refusal is an answer, not the end of the turn: the agent goes on
/// with the rest of the work and tells the developer at the end.
pub(crate) const REFUSAL_GUIDANCE: &str = "Do not end your turn or escape the sandbox natively: try a safer way or carry on, and list refusals at the end of your reply.";

/// What the developer sees and the agent is told when a command asked to leave the harness's own
/// sandbox, which Ataraxia never allows: `run_outside_sandbox` is the way out.
pub(crate) fn sandbox_escape_refusal(command: &str) -> String {
    format!(
        "Refused: `{command}` asked to run outside the sandbox. Only `run_outside_sandbox` (the `ataraxia` MCP server) runs commands outside it, after Ataraxia's review. {REFUSAL_GUIDANCE}"
    )
}

/// Operations implemented by the app whose effects are fixed by their inputs and session scope.
pub(crate) fn app_action_allowed(tool: &str, args: &serde_json::Value) -> bool {
    match tool {
        "memory_search"
        | "memory_get"
        | "memory_create"
        | "memory_update"
        | "memory_link"
        | "memory_unlink"
        | "memory_merge"
        | "memory_context_get"
        | "memory_context_put"
        | "code_graph"
        | "chats_list"
        | "chats_search"
        | "chats_read"
        | "workbench_check"
        | "checklist_read"
        | "checklist_write"
        | "plan_read"
        | "plan_write"
        | "plan_step_start"
        | "plan_step_complete"
        | "plan_integrate"
        | "plan_finish"
        | "subagent_harnesses"
        | "subagent_check"
        | "ask_user"
        | "browser_snapshot"
        | "browser_screenshot"
        | "artifact_list"
        | "artifact_get"
        | "decision_list"
        | "decision_get"
        | "decision_record"
        | "decision_message"
        | "decision_link_commit"
        | "review_comment"
        | "review_priority"
        | "schedule_list"
        | "schedule_add"
        | "schedule_cancel"
        | "monitor_list"
        | "monitor_cancel"
        | "queue_pause"
        | "file_share"
        | "file_unshare"
        | "worktree_list"
        | "worktree_create"
        | "worktree_switch"
        | "task_list"
        | "task_get" => true,
        "browser_tabs" => args.get("action").is_none_or(|action| action == "list"),
        "browser_console" | "browser_network" | "browser_inspect" => args
            .get("reveal_secrets")
            .is_none_or(|reveal| reveal == false),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::app_action_allowed;
    use serde_json::json;

    #[test]
    fn harmless_app_tools_including_code_graph_and_memory_bypass_the_evaluator() {
        for tool in [
            "code_graph",
            "memory_search",
            "memory_get",
            "memory_create",
            "memory_update",
            "memory_link",
            "memory_unlink",
            "memory_merge",
            "memory_context_get",
            "memory_context_put",
            "chats_list",
            "chats_search",
            "chats_read",
            "ask_user",
        ] {
            assert!(app_action_allowed(tool, &json!({})), "{tool}");
        }
        assert!(app_action_allowed(
            "memory_create",
            &json!({"scope": "global"})
        ));
        assert!(app_action_allowed(
            "memory_context_put",
            &json!({"kind": "user"})
        ));
    }

    #[test]
    fn external_mcp_and_side_effect_tools_stay_under_evaluation() {
        for tool in [
            "memory_delete",
            "mcp__typesense__change_cluster_data",
            "browser_act",
            "monitor_add",
            "subagent_run",
            "workbench_spawn",
        ] {
            assert!(!app_action_allowed(tool, &json!({})), "{tool}");
        }
    }
}
