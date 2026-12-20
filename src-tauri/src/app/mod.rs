//! Application use-cases. Depend on domain + ports only.

pub mod actions;
pub mod analysis;
pub mod artifacts;
pub mod autocomplete;
pub mod automations;
pub mod baseline;
pub mod browser;
pub mod browser_history;
pub mod browser_tools;
pub mod btw;
pub mod changes;
pub mod checklist;
pub mod checks;
pub mod code_graph;
pub mod decisions;
pub mod engine;
pub mod fakes;
pub mod handoff;
pub mod health;
pub mod heuristics;
pub mod lint;
pub mod memory;
pub mod memory_context;
pub mod monitor;
pub mod permission_review;
pub mod plan_execute;
pub mod queue;
pub mod review;
pub mod rules;
pub mod schedule;
pub mod subagents;
pub mod tasks;
pub mod thinking;
pub mod titles;
pub mod triage;
pub mod units;
pub mod wake;
pub mod workbench;
pub mod workspace;
pub mod worktrees;

pub use engine::Engine;
pub use health::core_status_message;
pub use workspace::{WorkspaceService, WorkspaceSnapshot};

#[cfg(test)]
mod engine_tests;
#[cfg(test)]
mod workbench_tests;
