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

/// Operations implemented by the app whose effects are fixed by their inputs and session scope.
pub(crate) fn app_action_allowed(tool: &str, args: &serde_json::Value) -> bool {
    match tool {
        "memory_search"
        | "memory_get"
        | "memory_context_get"
        | "code_graph"
        | "chats_list"
        | "chats_search"
        | "chats_read"
        | "workbench_check"
        | "subagent_harnesses"
        | "subagent_check"
        | "ask_user"
        | "browser_snapshot"
        | "browser_screenshot"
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
        "memory_create" => args.get("scope").is_none_or(|scope| scope == "workspace"),
        "memory_context_put" => args.get("kind").is_some_and(|kind| kind == "journal"),
        "browser_tabs" => args.get("action").is_none_or(|action| action == "list"),
        "browser_console" | "browser_network" | "browser_inspect" => args
            .get("reveal_secrets")
            .is_none_or(|reveal| reveal == false),
        _ => false,
    }
}
