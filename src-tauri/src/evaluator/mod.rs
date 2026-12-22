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

pub(crate) const REFUSAL_GUIDANCE: &str = "Try a safer alternative or continue other work. Report refusals and unfinished work in your final reply.";

/// Operations implemented by the app whose effects are fixed by their inputs and session scope.
pub(crate) fn app_action_allowed(tool: &str) -> bool {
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
        | "GET /v1"
        | "GET /v1/artifacts"
        | "GET /v1/artifacts/{artifact_id}"
        | "GET /v1/decisions"
        | "GET /v1/decisions/{decision_id}"
        | "GET /v1/schedules"
        | "GET /v1/monitors"
        | "GET /v1/tasks"
        | "GET /v1/tasks/{number}"
        | "GET /v1/mcp/tools"
        | "GET /v1/mcp/resources"
        | "GET /v1/mcp/prompts"
        | "POST /v1/questions"
        | "POST /v1/queue/pause" => true,
        _ => crate::app::browser_tools::is_browser_tool(tool),
    }
}

#[cfg(test)]
mod tests {
    use super::app_action_allowed;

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
            assert!(app_action_allowed(tool), "{tool}");
        }
    }

    #[test]
    fn every_browser_tool_bypasses_the_evaluator() {
        for tool in crate::app::browser_tools::browser_tools() {
            let name = tool["name"].as_str().unwrap();
            assert!(app_action_allowed(name), "{name}");
        }
    }

    #[test]
    fn external_mcp_and_side_effect_tools_stay_under_evaluation() {
        for tool in [
            "memory_delete",
            "mcp__typesense__change_cluster_data",
            "mcp__chrome__browser_act",
            "subagent_run",
            "workbench_spawn",
        ] {
            assert!(!app_action_allowed(tool), "{tool}");
        }
    }
}
