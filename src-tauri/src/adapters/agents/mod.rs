//! Agent provider adapters (host, backends, registry).

pub mod antigravity;
pub mod attachments;
pub mod backend;
pub mod claude;
pub mod codex;
pub mod codex_commands;
pub mod config;
pub mod cursor;
pub mod definitions;
pub mod fake;
pub mod guide;
pub mod handoff;
pub mod harness_updates;
pub mod host;
pub(crate) mod host_shell;
pub mod isolated_home;
pub mod mcp_hub;
mod mcp_oauth;
mod mcp_sampling;
pub mod opencode;
pub mod process;
pub mod registry;
pub mod resources;
pub mod rpc;
pub(crate) mod sandbox;
pub mod subagent_tail;
pub mod workspace_files;
pub(crate) mod workspace_sandbox;

pub use antigravity::AntigravityBackend;
pub use claude::ClaudeBackend;
pub use codex::CodexBackend;
pub use cursor::CursorBackend;
pub use fake::FakeBackend;
pub use host::AgentHost;
pub use mcp_hub::McpHub;
pub use opencode::OpenCodeBackend;
pub use registry::ProviderRegistry;

#[cfg(windows)]
pub use sandbox::run_windows_sandbox;
