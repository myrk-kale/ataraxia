//! The local HTTP API: lets an agent read and update Ataraxia's artifacts with plain `curl`.
//!
//! One server runs for the whole app, on `127.0.0.1` with a port the OS picks. Every request
//! carries `Authorization: Bearer <token>`. A token is bound to one chat session (that session is
//! the scope of the call) and is read-write or read-only. The app issues one when it starts an
//! agent process and revokes it when the process goes away. Every authenticated call lands in the
//! `api_audit` table.
//!
//! The server speaks only what `curl` needs: HTTP/1.1, one request per connection, JSON in and out.

mod chats;
pub(crate) mod mcp;
pub(crate) use mcp::CODE_GRAPH_INSTRUCTIONS;

use std::io::{ErrorKind, Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Weak};
use std::thread;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde_json::{Map, Value, json};
use uuid::Uuid;

use crate::domain::ids::{CheckpointId, SessionId};
use crate::domain::time::now_rfc3339;
use crate::domain::{
    ArtifactId, ArtifactKind, CodeRef, Decision, DecisionId, DecisionKind, DecisionMessage,
    DecisionState, Error, ErrorCode, InsightEvent, PermissionQuestion, QuestionOption, Result,
};
use crate::files::FileServer;
use crate::ports::{AgentRuntime, ApiAccess, ApiGateway, Database, Git, InsightSink};

// ------------------------------------------------------------------ errors

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApiCode {
    Invalid,
    NotFound,
    Unauthorized,
    Forbidden,
    MethodNotAllowed,
    TooLarge,
    Internal,
}

impl ApiCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Invalid => "invalid",
            Self::NotFound => "not_found",
            Self::Unauthorized => "unauthorized",
            Self::Forbidden => "forbidden",
            Self::MethodNotAllowed => "method_not_allowed",
            Self::TooLarge => "too_large",
            Self::Internal => "internal",
        }
    }

    pub fn status(self) -> u16 {
        match self {
            Self::Invalid => 400,
            Self::Unauthorized => 401,
            Self::Forbidden => 403,
            Self::NotFound => 404,
            Self::MethodNotAllowed => 405,
            Self::TooLarge => 413,
            Self::Internal => 500,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApiError {
    pub code: ApiCode,
    pub message: String,
}

pub type ApiResult<T> = std::result::Result<T, ApiError>;

impl ApiError {
    fn new(code: ApiCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    fn invalid(message: impl Into<String>) -> Self {
        Self::new(ApiCode::Invalid, message)
    }

    fn forbidden(message: impl Into<String>) -> Self {
        Self::new(ApiCode::Forbidden, message)
    }

    fn body(&self) -> Value {
        json!({ "error": { "code": self.code.as_str(), "message": self.message } })
    }
}

impl From<Error> for ApiError {
    fn from(error: Error) -> Self {
        let code = match error.code {
            ErrorCode::NotFound => ApiCode::NotFound,
            ErrorCode::Invalid
            | ErrorCode::NotARepo
            | ErrorCode::Unsupported
            | ErrorCode::Conflict => ApiCode::Invalid,
            ErrorCode::Io | ErrorCode::Agent => ApiCode::Internal,
        };
        Self::new(code, error.message)
    }
}

// ------------------------------------------------------------------ routes

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Endpoint {
    Index,
    ListArtifacts,
    GetArtifact,
    ListDecisions,
    GetDecision,
    RecordDecision,
    AddDecisionMessage,
    LinkCommit,
    CommentUnit,
    SetPriority,
    RecordFlow,
    ListSchedules,
    AddSchedule,
    CancelSchedule,
    ListMonitors,
    AddMonitor,
    CancelMonitor,
    PauseQueue,
    AskUser,
    ListTasks,
    GetTask,
    ShareFile,
    UnshareFile,
    McpTools,
    McpCall,
    McpResources,
    McpReadResource,
    McpPrompts,
    McpGetPrompt,
}

pub struct Route {
    pub endpoint: Endpoint,
    pub method: &'static str,
    /// `{name}` segments are parameters, handed to the endpoint as arguments of that name.
    pub path: &'static str,
    /// The status of a successful answer.
    pub status: u16,
    pub description: &'static str,
    pub write: bool,
}

impl Route {
    fn label(&self) -> String {
        format!("{} {}", self.method, self.path)
    }
}

pub const ROUTES: &[Route] = &[
    Route {
        endpoint: Endpoint::AskUser,
        method: "POST",
        path: "/v1/questions",
        status: 200,
        description: "Ask the developer in the chat and wait for their answer. Body: question, options? [string], multiSelect? (boolean).",
        write: true,
    },
    Route {
        endpoint: Endpoint::Index,
        method: "GET",
        path: "/v1",
        status: 200,
        description: "This list of endpoints.",
        write: false,
    },
    Route {
        endpoint: Endpoint::ListArtifacts,
        method: "GET",
        path: "/v1/artifacts",
        status: 200,
        description: "List the artifacts (decisions run, review priority, flows) of this chat. Query: kind=decision|review_priority|flow.",
        write: false,
    },
    Route {
        endpoint: Endpoint::GetArtifact,
        method: "GET",
        path: "/v1/artifacts/{artifact_id}",
        status: 200,
        description: "Read one artifact with its content and provenance.",
        write: false,
    },
    Route {
        endpoint: Endpoint::ListDecisions,
        method: "GET",
        path: "/v1/decisions",
        status: 200,
        description: "List the engineering decisions of this chat.",
        write: false,
    },
    Route {
        endpoint: Endpoint::GetDecision,
        method: "GET",
        path: "/v1/decisions/{decision_id}",
        status: 200,
        description: "Read a decision with its discussion.",
        write: false,
    },
    Route {
        endpoint: Endpoint::RecordDecision,
        method: "POST",
        path: "/v1/decisions",
        status: 201,
        description: "Record an engineering decision; the developer approves or rejects it from the chat's Decisions card, and you get one message with the verdicts once all are reviewed. Body: title, summary, type?, context?, rationale?, files? [{path, start_line?, end_line?}], checkpoint_id?. A decision is a choice the reviewer should consciously accept or reject; call it once per decision.",
        write: true,
    },
    Route {
        endpoint: Endpoint::AddDecisionMessage,
        method: "POST",
        path: "/v1/decisions/{decision_id}/messages",
        status: 201,
        description: "Add a message to a decision's discussion. Body: text.",
        write: true,
    },
    Route {
        endpoint: Endpoint::LinkCommit,
        method: "POST",
        path: "/v1/decisions/{decision_id}/commits",
        status: 201,
        description: "Say that a commit influences a decision, with a note on how. Body: commit (id, short id, branch or tag), note?. Use it after committing work that settles, changes or contradicts a decision.",
        write: true,
    },
    Route {
        endpoint: Endpoint::CommentUnit,
        method: "POST",
        path: "/v1/comments",
        status: 201,
        description: "Leave a review comment on a component (function, method, type) of the review queue, or on a line of a file. Body: text, path?, unit?, line?, checkpoint_id?. Use it only when the user asks you to comment on code in the review; the comment is marked as yours.",
        write: true,
    },
    Route {
        endpoint: Endpoint::SetPriority,
        method: "PUT",
        path: "/v1/priority",
        status: 200,
        description: "Change where a component sits in the review queue, 0 to 100 (45 or more is High, 20 or more Medium), or put it back with reset. Body: path, unit, score?, reason?, reset?, checkpoint_id?. Use it only when the user asks you to re-prioritise; always give the reason.",
        write: true,
    },
    Route {
        endpoint: Endpoint::RecordFlow,
        method: "POST",
        path: "/v1/flows",
        status: 201,
        description: "Draw a diagram of how the code works in the Flow tab. Body: nodes [{id, label, kind?, description?, refs? [{path, line?}]}], edges? [{source, target, label?}], name?, summary?, checkpoint_id?. Ground every node in files that exist; nodes referring to files that do not exist are marked unverified.",
        write: true,
    },
    Route {
        endpoint: Endpoint::ListSchedules,
        method: "GET",
        path: "/v1/schedules",
        status: 200,
        description: "List what this chat has scheduled to be sent to you later, soonest first.",
        write: false,
    },
    Route {
        endpoint: Endpoint::AddSchedule,
        method: "POST",
        path: "/v1/schedules",
        status: 201,
        description: "Be sent a message later, in this chat: to check a release again, retry in a while, or follow up on something that takes time. Body: prompt (what you will be told when it is time), in_minutes (1 or more, up to 10080) or at (RFC 3339 time), every_minutes? (repeat; expires after 7 days). It works the same for every agent and survives a restart of the app. Do not use your own scheduling tools: they are turned off.",
        write: true,
    },
    Route {
        endpoint: Endpoint::CancelSchedule,
        method: "DELETE",
        path: "/v1/schedules/{schedule_id}",
        status: 200,
        description: "Cancel a schedule of this chat, by its id or the first characters of it.",
        write: true,
    },
    Route {
        endpoint: Endpoint::ListMonitors,
        method: "GET",
        path: "/v1/monitors",
        status: 200,
        description: "List what this chat is waiting on through monitors that are still running.",
        write: false,
    },
    Route {
        endpoint: Endpoint::AddMonitor,
        method: "POST",
        path: "/v1/monitors",
        status: 201,
        description: "Wait on something without holding your turn: a CI run, a build, a deploy. Ataraxia runs the command outside your turn and, when it ends for any reason (finished, failed, timed out, cancelled, or lost because the app restarted), sends you a message with the status and the end of its output, and you get a turn. Body: command (required, run with the shell in this chat's folder), description? (what you wait for, shown to the developer), until? (true: the command is a check that Ataraxia runs again every interval_seconds, and the monitor ends when it exits 0; false or absent: the monitor ends when the command ends), interval_seconds? (2 to 3600, default 15, only with until), timeout_minutes? (1 to 240, default 30; a condition that never comes true ends by timeout and still wakes you). Use this instead of watchers (`gh run watch`, `--watch`, `tail -f`, `while ...; do sleep`): they are refused in the terminal. It works the same for every agent. Up to 5 at once.",
        write: true,
    },
    Route {
        endpoint: Endpoint::CancelMonitor,
        method: "DELETE",
        path: "/v1/monitors/{monitor_id}",
        status: 200,
        description: "Cancel a monitor of this chat, by its id or the first characters of it. You are sent the message of its ending, as for any other ending.",
        write: true,
    },
    Route {
        endpoint: Endpoint::PauseQueue,
        method: "POST",
        path: "/v1/queue/pause",
        status: 200,
        description: "Hold the developer's message queue because something you were asked to do is left undone (a blocker, a step you could not finish, a question that stops the work). The queue is held when your turn ends and stays held until the developer acts, so the next queued message does not run on top of the problem. Body: reason? (one short sentence of what is pending). Do not call it when the work is done.",
        write: true,
    },
    Route {
        endpoint: Endpoint::ShareFile,
        method: "POST",
        path: "/v1/shares",
        status: 201,
        description: "Put a file on offer at a local address so the chat can show it (in an <object>) and the developer can download it. Only a file inside this chat's own folders can be shared, never a secret-looking one or anything in .git. Body: path (absolute, or relative to the chat's working directory), name? (the name it is saved under). Answers with url, download_url, name, mime, size and a `markdown` ```object block to put in your reply. It lasts until the app is closed. See files.md.",
        write: true,
    },
    Route {
        endpoint: Endpoint::UnshareFile,
        method: "DELETE",
        path: "/v1/shares/{share_id}",
        status: 200,
        description: "Stop offering a file that was shared.",
        write: true,
    },
    Route {
        endpoint: Endpoint::ListTasks,
        method: "GET",
        path: "/v1/tasks",
        status: 200,
        description: "List the developer's own tasks, newest first, each with its number, title, notes and status (draft, ready for development, or done). Query: status=draft|ready|done. The developer names a task by its number (\"#12\"); read it with GET /v1/tasks/12.",
        write: false,
    },
    Route {
        endpoint: Endpoint::GetTask,
        method: "GET",
        path: "/v1/tasks/{number}",
        status: 200,
        description: "Read one of the developer's tasks by its number (the 12 of \"#12\"): title, notes and status.",
        write: false,
    },
    Route {
        endpoint: Endpoint::McpTools,
        method: "GET",
        path: "/v1/mcp/tools",
        status: 200,
        description: "The developer's MCP servers, which Ataraxia runs for this chat, with their tools. Query: server? (that server's tools with input schemas), tool? (one of them). The same as the list_tools tool of the ataraxia-mcp MCP server.",
        write: false,
    },
    Route {
        endpoint: Endpoint::McpCall,
        method: "POST",
        path: "/v1/mcp/call",
        status: 200,
        description: "Call a tool of one of the developer's MCP servers. Body: server, tool, arguments? (object). Answers with the server's result (content, isError). The same as the call_tool tool of the ataraxia-mcp MCP server.",
        write: false,
    },
    Route {
        endpoint: Endpoint::McpResources,
        method: "GET",
        path: "/v1/mcp/resources",
        status: 200,
        description: "The resources and resource templates of the developer's MCP servers. Query: server? (one of them). The same as the list_resources tool of the ataraxia-mcp MCP server.",
        write: false,
    },
    Route {
        endpoint: Endpoint::McpReadResource,
        method: "GET",
        path: "/v1/mcp/resource",
        status: 200,
        description: "Read a resource of one of the developer's MCP servers. Query: server, uri. Text comes back as text, a picture as a picture, other binary content as the path of a saved file.",
        write: false,
    },
    Route {
        endpoint: Endpoint::McpPrompts,
        method: "GET",
        path: "/v1/mcp/prompts",
        status: 200,
        description: "The prompts of the developer's MCP servers, with their arguments. Query: server? (one of them).",
        write: false,
    },
    Route {
        endpoint: Endpoint::McpGetPrompt,
        method: "POST",
        path: "/v1/mcp/prompt",
        status: 200,
        description: "Get a prompt of one of the developer's MCP servers, filled in. Body: server, prompt, arguments? (object of strings).",
        write: false,
    },
];

impl Endpoint {
    pub fn route(self) -> &'static Route {
        ROUTES
            .iter()
            .find(|route| route.endpoint == self)
            .expect("every endpoint has a route")
    }
}

/// Matches `path` against a route pattern; `Some` holds the values of the `{name}` segments.
fn match_path(pattern: &'static str, path: &str) -> Option<Vec<(&'static str, String)>> {
    let mut params = Vec::new();
    let mut want = pattern.trim_matches('/').split('/');
    let mut have = path.trim_matches('/').split('/');
    loop {
        match (want.next(), have.next()) {
            (None, None) => return Some(params),
            (Some(want), Some(have)) if !have.is_empty() => {
                match want
                    .strip_prefix('{')
                    .and_then(|rest| rest.strip_suffix('}'))
                {
                    Some(name) => params.push((name, have.to_string())),
                    None if want == have => {}
                    None => return None,
                }
            }
            _ => return None,
        }
    }
}

type Params = Vec<(&'static str, String)>;

fn find_route(method: &str, path: &str) -> ApiResult<(&'static Route, Params)> {
    let mut path_known = false;
    for route in ROUTES {
        if let Some(params) = match_path(route.path, path) {
            path_known = true;
            if route.method == method {
                return Ok((route, params));
            }
        }
    }
    let shown: String = path.chars().take(100).collect();
    if path_known {
        Err(ApiError::new(
            ApiCode::MethodNotAllowed,
            format!("{method} is not allowed on {shown}"),
        ))
    } else {
        Err(ApiError::new(
            ApiCode::NotFound,
            format!("no such endpoint: {shown}"),
        ))
    }
}

fn index() -> Value {
    let endpoints: Vec<Value> = ROUTES
        .iter()
        .filter(|route| route.endpoint != Endpoint::Index)
        .map(|route| {
            json!({
                "method": route.method,
                "path": route.path,
                "description": route.description,
                "write": route.write,
            })
        })
        .collect();
    json!({ "version": 1, "endpoints": endpoints })
}

// ------------------------------------------------------------------ service

fn arg_uuid(args: &Value, key: &str) -> ApiResult<Uuid> {
    args.get(key)
        .and_then(Value::as_str)
        .and_then(|value| Uuid::parse_str(value).ok())
        .ok_or_else(|| ApiError::invalid(format!("`{key}` must be a UUID")))
}

fn arg_str(args: &Value, key: &str) -> String {
    args.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_string()
}

fn optional_text<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
}

fn required_text<'a>(args: &'a Value, key: &str) -> ApiResult<&'a str> {
    optional_text(args, key).ok_or_else(|| ApiError::invalid(format!("`{key}` is required")))
}

/// An object argument: absent is empty, and one sent as a JSON string (as some models do) is read.
fn object_arg(args: &Value, key: &str) -> ApiResult<Value> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(json!({})),
        Some(Value::Object(map)) => Ok(Value::Object(map.clone())),
        Some(Value::String(text)) if text.trim().is_empty() => Ok(json!({})),
        Some(Value::String(text)) => match serde_json::from_str::<Value>(text) {
            Ok(Value::Object(map)) => Ok(Value::Object(map)),
            _ => Err(ApiError::invalid(format!("`{key}` must be a JSON object"))),
        },
        Some(_) => Err(ApiError::invalid(format!("`{key}` must be a JSON object"))),
    }
}

fn not_found(message: &str) -> ApiError {
    ApiError::new(ApiCode::NotFound, message)
}

/// Gives a chat that has changed no code a place to hang decisions and diagrams on.
pub trait Anchor: Send + Sync {
    /// An empty checkpoint of the chat's code as it stands.
    fn baseline(&self, session: SessionId) -> Result<crate::domain::Checkpoint>;
}

pub trait CodeGraph: Send + Sync {
    fn code_graph(
        &self,
        session: SessionId,
        query: crate::app::code_graph::GraphQuery<'_>,
    ) -> Result<crate::app::code_graph::GraphPage>;
}

/// What an agent can ask of the chat's message flow: be sent a message later, or hold the queue.
pub trait Scheduling: Send + Sync {
    fn list(&self, session: SessionId) -> Vec<crate::domain::Schedule>;
    fn add(
        &self,
        session: SessionId,
        prompt: &str,
        delay_secs: i64,
        every_secs: Option<i64>,
    ) -> Result<crate::domain::Schedule>;
    fn cancel(&self, session: SessionId, id: &str) -> Result<()>;
    /// What the chat waits on, through monitors.
    fn monitors(&self, _session: SessionId) -> Vec<crate::domain::Monitor> {
        Vec::new()
    }
    fn monitor_add(
        &self,
        _session: SessionId,
        _spec: crate::app::monitor::NewMonitor,
    ) -> Result<crate::domain::Monitor> {
        Err(Error::new(
            ErrorCode::Unsupported,
            "monitors are not available here",
        ))
    }
    fn monitor_cancel(&self, _session: SessionId, _id: &str) -> Result<()> {
        Err(Error::new(
            ErrorCode::Unsupported,
            "monitors are not available here",
        ))
    }
    /// Holds the chat's message queue once the running turn ends.
    fn pause_queue(
        &self,
        _session: SessionId,
        _reason: Option<&str>,
    ) -> Result<crate::domain::MessageQueue> {
        Err(Error::new(
            ErrorCode::Unsupported,
            "the message queue is not available here",
        ))
    }
}

/// The workbench the agents of a multitask run share, as the tools an agent calls.
pub trait Workbench: Send + Sync {
    /// Whether this chat may be on a run at all: it is a chat of a workspace.
    fn available(&self, session: SessionId) -> bool;
    /// What the chat is on a run that has not ended: its manager, one of its workers, or neither.
    fn role(&self, session: SessionId) -> Option<crate::domain::Role>;
    fn check(&self, session: SessionId, args: &Value) -> Result<Value>;
    fn post(&self, session: SessionId, args: &Value) -> Result<Value>;
    /// The manager makes a worker.
    fn spawn(&self, session: SessionId, args: &Value) -> Result<Value>;
    /// The manager ends the run once its work is merged, and what is merged is cleared away.
    fn finish(&self, session: SessionId, args: &Value) -> Result<Value>;
}

/// Agents of other harnesses that a chat's agent calls on, as the tools an agent calls.
pub trait Subagents: Send + Sync {
    /// Whether this chat may call on subagents: it is a chat, not itself a subagent or a helper.
    fn available(&self, session: SessionId) -> bool;
    /// The harnesses there are, and whether each can be started on this machine.
    fn harnesses(&self, session: SessionId) -> Result<Value>;
    /// Starts a subagent on a harness; waits for its answer up to `wait_seconds`.
    fn run(&self, session: SessionId, args: &Value) -> Result<Value>;
    /// How the chat's subagents stand (all of them, or the one `id`), waiting a while if asked.
    fn check(&self, session: SessionId, args: &Value) -> Result<Value>;
    /// Sends a subagent that has answered another message.
    fn message(&self, session: SessionId, args: &Value) -> Result<Value>;
    /// Stops a subagent that is working.
    fn stop(&self, session: SessionId, args: &Value) -> Result<Value>;
}

/// The built-in browser, as the tools an agent calls.
pub trait Browsing: Send + Sync {
    fn tools(&self) -> Vec<Value>;
    /// Runs a browser tool for a chat; `None` when `name` is not one of them.
    fn call(
        &self,
        session: SessionId,
        name: &str,
        args: &Value,
    ) -> Option<crate::app::browser_tools::ToolReply>;
}

impl Browsing for crate::app::browser::Browser {
    fn tools(&self) -> Vec<Value> {
        crate::app::browser_tools::browser_tools()
    }

    fn call(
        &self,
        session: SessionId,
        name: &str,
        args: &Value,
    ) -> Option<crate::app::browser_tools::ToolReply> {
        crate::app::browser::Browser::call(self, session, name, args)
    }
}

pub struct McpResourceEvents {
    pub(crate) receiver: std::sync::mpsc::Receiver<Value>,
    pub(crate) remove_listener: Box<dyn Fn() + Send>,
}

impl Drop for McpResourceEvents {
    fn drop(&mut self) {
        (self.remove_listener)();
    }
}

/// The developer's MCP servers, which the app runs for each chat.
pub trait McpServers: Send + Sync {
    /// Every server of the chat, how it stands, and its tools in a line each.
    fn catalog(&self, session: SessionId) -> Value;
    /// A server's tools with their input schemas, or one of them.
    fn tools(
        &self,
        session: SessionId,
        server: &str,
        tool: Option<&str>,
    ) -> std::result::Result<Value, String>;
    /// Calls a tool; the server's result as it is. A chat that may not write calls only the
    /// tools that say they only read.
    fn call(
        &self,
        session: SessionId,
        server: &str,
        tool: &str,
        arguments: Value,
        write: bool,
        call_id: Option<&str>,
    ) -> std::result::Result<Value, String>;
    /// The agent gave up on its call `call_id`: the server is told to stop.
    fn cancel(&self, session: SessionId, call_id: &str);
    /// The resources and resource templates of one server, or of every one.
    fn resources(
        &self,
        session: SessionId,
        server: Option<&str>,
    ) -> std::result::Result<Value, String>;
    /// Reads a resource, as tool content (text, a picture, or the path of a saved file).
    fn read_resource(
        &self,
        session: SessionId,
        server: &str,
        uri: &str,
    ) -> std::result::Result<Value, String>;
    fn resource_contents(
        &self,
        _session: SessionId,
        _server: &str,
        _uri: &str,
    ) -> std::result::Result<Value, String> {
        Err("native MCP resource reads are unavailable".into())
    }

    fn resource_subscription(
        &self,
        _session: SessionId,
        _server: &str,
        _uri: &str,
        _subscribe: bool,
    ) -> std::result::Result<(), String> {
        Err("MCP resource subscriptions are unavailable".into())
    }

    fn resource_events(&self, _session: SessionId) -> Option<McpResourceEvents> {
        None
    }

    /// The prompts of one server, or of every one.
    fn prompts(
        &self,
        session: SessionId,
        server: Option<&str>,
    ) -> std::result::Result<Value, String>;
    /// A prompt filled in with its arguments, as tool content.
    fn prompt(
        &self,
        session: SessionId,
        server: &str,
        prompt: &str,
        arguments: Value,
    ) -> std::result::Result<Value, String>;
}

/// Files an agent can put on offer on the local file server.
pub trait FileSharing: Send + Sync {
    /// Offers a file. The path is already vetted: canonical, a file, and one the chat may publish.
    fn share(&self, path: &std::path::Path, name: Option<&str>)
    -> Result<crate::files::SharedFile>;
    /// Stops offering it; whether the id was known.
    fn unshare(&self, id: &str) -> bool;
}

impl FileSharing for crate::files::FileServer {
    fn share(
        &self,
        path: &std::path::Path,
        name: Option<&str>,
    ) -> Result<crate::files::SharedFile> {
        FileServer::share(self, path, name)
    }

    fn unshare(&self, id: &str) -> bool {
        self.revoke(id)
    }
}

/// What one token may do: read and write the data of one chat session.
pub struct ApiService {
    db: Arc<dyn Database>,
    scope: SessionId,
    allow_write: bool,
    anchor: Option<Arc<dyn Anchor>>,
    code_graph: Option<Arc<dyn CodeGraph>>,
    scheduler: Option<Arc<dyn Scheduling>>,
    workbench: Option<Arc<dyn Workbench>>,
    subagents: Option<Arc<dyn Subagents>>,
    files: Option<Arc<dyn FileSharing>>,
    browser: Option<Arc<dyn Browsing>>,
    mcp_servers: Option<Arc<dyn McpServers>>,
    reviewer: Option<Arc<dyn crate::ports::PermissionReviewer>>,
    /// Answering as the `ataraxia-mcp` MCP server (`/mcp/servers`): only the tools that reach the
    /// developer's servers.
    gateway: bool,
    runtime: Option<Weak<dyn AgentRuntime>>,
    /// Tells the window what a write changed, so an open tab shows it without being reloaded.
    sink: Option<Arc<dyn InsightSink>>,
}

impl ApiService {
    pub fn new(db: Arc<dyn Database>, scope: SessionId, allow_write: bool) -> Self {
        Self {
            db,
            scope,
            allow_write,
            anchor: None,
            code_graph: None,
            scheduler: None,
            workbench: None,
            subagents: None,
            files: None,
            browser: None,
            mcp_servers: None,
            reviewer: None,
            gateway: false,
            runtime: None,
            sink: None,
        }
    }

    fn review_agent_action(&self, tool: &str, args: &Value) -> ApiResult<()> {
        let Some(reviewer) = &self.reviewer else {
            return Ok(());
        };
        let Some(session) = self.db.get_session(self.scope)? else {
            return Err(ApiError::forbidden("The originating chat is unavailable."));
        };
        if session.provider != crate::domain::agent::ProviderKind::Antigravity {
            return Ok(());
        }
        if crate::evaluator::app_action_allowed(tool, args) {
            return Ok(());
        }
        if session.kind.read_only() {
            return Err(ApiError::forbidden(
                "This chat cannot perform this operation.",
            ));
        }
        let action = crate::evaluator::action::Action::from_tool_call(tool, args.clone());
        reviewer
            .review_action(self.scope, &action, None)
            .map_err(|reason| {
                ApiError::forbidden(format!(
                    "Action refused by Ataraxia's evaluator: {reason}\n{}",
                    crate::evaluator::REFUSAL_GUIDANCE,
                ))
            })
    }

    pub fn with_mcp_servers(mut self, servers: Option<Arc<dyn McpServers>>) -> Self {
        self.mcp_servers = servers;
        self
    }

    fn mcp_hub(&self) -> ApiResult<&Arc<dyn McpServers>> {
        self.mcp_servers
            .as_ref()
            .ok_or_else(|| not_found("MCP servers are not available here"))
    }

    /// `GET /v1/mcp/tools`, and the `list_tools` tool.
    fn mcp_tools(&self, args: &Value) -> ApiResult<Value> {
        let hub = self.mcp_hub()?;
        let server = args
            .get("server")
            .and_then(Value::as_str)
            .filter(|name| !name.is_empty());
        let tool = args
            .get("tool")
            .and_then(Value::as_str)
            .filter(|name| !name.is_empty());
        match server {
            None if tool.is_some() => Err(ApiError::invalid("name the `server` of the tool")),
            None => Ok(hub.catalog(self.scope)),
            Some(server) => hub
                .tools(self.scope, server, tool)
                .map_err(ApiError::invalid),
        }
    }

    /// `GET /v1/mcp/resources`, and the `list_resources` tool.
    fn mcp_resources(&self, args: &Value) -> ApiResult<Value> {
        let server = optional_text(args, "server");
        self.mcp_hub()?
            .resources(self.scope, server)
            .map_err(ApiError::invalid)
    }

    /// `GET /v1/mcp/resource`, and the `read_resource` tool.
    fn mcp_read_resource(&self, args: &Value) -> ApiResult<Value> {
        let server = required_text(args, "server")?;
        let uri = required_text(args, "uri")?;
        self.mcp_hub()?
            .read_resource(self.scope, server, uri)
            .map_err(ApiError::invalid)
    }

    /// `GET /v1/mcp/prompts`, and the `list_prompts` tool.
    fn mcp_prompts(&self, args: &Value) -> ApiResult<Value> {
        let server = optional_text(args, "server");
        self.mcp_hub()?
            .prompts(self.scope, server)
            .map_err(ApiError::invalid)
    }

    /// `POST /v1/mcp/prompt`, and the `get_prompt` tool.
    fn mcp_prompt(&self, args: &Value) -> ApiResult<Value> {
        let server = required_text(args, "server")?;
        let prompt = required_text(args, "prompt")?;
        let arguments = object_arg(args, "arguments")?;
        self.mcp_hub()?
            .prompt(self.scope, server, prompt, arguments)
            .map_err(ApiError::invalid)
    }

    /// `POST /v1/mcp/call`, and the `call_tool` tool.
    fn mcp_call(&self, args: &Value, call_id: Option<&str>) -> ApiResult<Value> {
        let hub = self.mcp_hub()?;
        let server = args
            .get("server")
            .and_then(Value::as_str)
            .filter(|name| !name.is_empty())
            .ok_or_else(|| ApiError::invalid("`server` is required"))?;
        let tool = args
            .get("tool")
            .and_then(Value::as_str)
            .filter(|name| !name.is_empty())
            .ok_or_else(|| ApiError::invalid("`tool` is required"))?;
        let arguments = object_arg(args, "arguments")?;
        self.review_agent_action(&format!("mcp__{server}__{tool}"), &arguments)?;
        hub.call(
            self.scope,
            server,
            tool,
            arguments,
            self.allow_write,
            call_id,
        )
        .map_err(ApiError::invalid)
    }

    pub fn with_workbench(mut self, workbench: Option<Arc<dyn Workbench>>) -> Self {
        self.workbench = workbench;
        self
    }

    pub fn with_subagents(mut self, subagents: Option<Arc<dyn Subagents>>) -> Self {
        self.subagents = subagents;
        self
    }

    pub fn with_browser(mut self, browser: Option<Arc<dyn Browsing>>) -> Self {
        self.browser = browser;
        self
    }

    pub fn with_files(mut self, files: Option<Arc<dyn FileSharing>>) -> Self {
        self.files = files;
        self
    }

    pub fn with_sink(mut self, sink: Option<Arc<dyn InsightSink>>) -> Self {
        self.sink = sink;
        self
    }

    pub fn with_scheduler(mut self, scheduler: Option<Arc<dyn Scheduling>>) -> Self {
        self.scheduler = scheduler;
        self
    }

    pub fn with_anchor(mut self, anchor: Option<Arc<dyn Anchor>>) -> Self {
        self.anchor = anchor;
        self
    }

    /// The checkpoint a decision or a diagram is about: the one named, the chat's newest, or,
    /// when the chat has changed nothing, an empty one. Both are about the chat, not about a
    /// diff, so neither is refused for want of changes.
    fn anchor_arg(&self, args: &Value) -> ApiResult<(SessionId, crate::domain::Checkpoint)> {
        let session = self.session_arg(args)?;
        let checkpoint = match args.get("checkpoint_id").and_then(Value::as_str) {
            Some(_) => self
                .db
                .get_checkpoint(CheckpointId(arg_uuid(args, "checkpoint_id")?))?
                .ok_or_else(|| not_found("checkpoint not found"))?,
            None => match self.db.latest_checkpoint(session)? {
                Some(checkpoint) => checkpoint,
                None => self
                    .anchor
                    .as_ref()
                    .ok_or_else(|| {
                        ApiError::invalid("this chat has no code state to attach this to yet")
                    })?
                    .baseline(session)?,
            },
        };
        self.in_scope(checkpoint.session_id)?;
        Ok((checkpoint.session_id, checkpoint))
    }

    /// The chat a call is about. A `session_id` in the request is optional; naming another
    /// session than the token's is refused.
    fn session_arg(&self, args: &Value) -> ApiResult<SessionId> {
        match args.get("session_id") {
            None | Some(Value::Null) => Ok(self.scope),
            Some(value) => {
                let requested = value
                    .as_str()
                    .and_then(|value| Uuid::parse_str(value).ok())
                    .map(SessionId)
                    .ok_or_else(|| ApiError::invalid("`session_id` must be a UUID"))?;
                if requested == self.scope {
                    Ok(self.scope)
                } else {
                    Err(ApiError::forbidden(
                        "that session is outside this token's scope",
                    ))
                }
            }
        }
    }

    /// The chat and the checkpoint a call is about: the one named, or the chat's newest.
    fn checkpoint_arg(&self, args: &Value) -> ApiResult<(SessionId, crate::domain::Checkpoint)> {
        let checkpoint = match args.get("checkpoint_id").and_then(Value::as_str) {
            Some(_) => self
                .db
                .get_checkpoint(CheckpointId(arg_uuid(args, "checkpoint_id")?))?
                .ok_or_else(|| not_found("checkpoint not found"))?,
            None => {
                let session = self.session_arg(args)?;
                self.db.latest_checkpoint(session)?.ok_or_else(|| {
                    ApiError::invalid(
                        "nothing has changed in this chat yet, so there is nothing to review",
                    )
                })?
            }
        };
        self.in_scope(checkpoint.session_id)?;
        Ok((checkpoint.session_id, checkpoint))
    }

    fn in_scope(&self, session_id: SessionId) -> ApiResult<()> {
        if session_id == self.scope {
            Ok(())
        } else {
            Err(ApiError::forbidden(
                "that item is outside this token's scope",
            ))
        }
    }

    fn require_write(&self) -> ApiResult<()> {
        if self.allow_write {
            Ok(())
        } else {
            Err(ApiError::forbidden(
                "this token is read-only, so it cannot update artifacts",
            ))
        }
    }

    /// Runs an endpoint and records the call in the audit trail.
    pub fn handle(&self, endpoint: Endpoint, args: &Value) -> ApiResult<Value> {
        let route = endpoint.route();
        let outcome = self.call(endpoint, args);
        self.audit(&route.label(), route.write, &outcome);
        outcome
    }

    /// Writes one line of the audit trail. `write` says the call was a write; it only counts
    /// when the call went through.
    pub fn audit(&self, label: &str, write: bool, outcome: &ApiResult<Value>) {
        let (ok, detail) = match outcome {
            Ok(value) => (true, value.to_string()),
            Err(error) => (false, error.message.clone()),
        };
        let _ = self.db.audit_api(
            &now_rfc3339().unwrap_or_default(),
            label,
            Some(&self.scope.0.to_string()),
            write && ok,
            ok,
            &detail.chars().take(300).collect::<String>(),
        );
    }

    /// Runs an endpoint without auditing it. A write that went through is announced to the window.
    pub fn call(&self, endpoint: Endpoint, args: &Value) -> ApiResult<Value> {
        let outcome = self.dispatch(endpoint, args);
        if let Ok(value) = &outcome {
            self.announce(endpoint, args, value);
        }
        outcome
    }

    /// What an open tab has to be told after `endpoint` wrote something.
    fn announce(&self, endpoint: Endpoint, args: &Value, result: &Value) {
        let Some(sink) = &self.sink else { return };
        let session_id = self.scope;
        let decision = || {
            args.get("decision_id")
                .and_then(Value::as_str)
                .and_then(|id| Uuid::parse_str(id).ok())
                .map(DecisionId)
        };
        let events = match endpoint {
            Endpoint::RecordDecision => vec![InsightEvent::Decisions { session_id }],
            Endpoint::AddDecisionMessage => decision()
                .map(|decision_id| vec![InsightEvent::DecisionThread { decision_id }])
                .unwrap_or_default(),
            Endpoint::LinkCommit => decision()
                .map(|decision_id| {
                    vec![
                        InsightEvent::Decisions { session_id },
                        InsightEvent::DecisionThread { decision_id },
                    ]
                })
                .unwrap_or_default(),
            // Marks and priorities are read with the checkpoint they belong to.
            Endpoint::CommentUnit | Endpoint::SetPriority => self
                .checkpoint_arg(args)
                .map(|(_, checkpoint)| {
                    vec![InsightEvent::Checkpoint {
                        session_id,
                        checkpoint_id: checkpoint.id,
                    }]
                })
                .unwrap_or_default(),
            Endpoint::RecordFlow => result
                .get("artifact_id")
                .and_then(Value::as_str)
                .and_then(|id| Uuid::parse_str(id).ok())
                .map(|id| {
                    vec![InsightEvent::Artifact {
                        session_id,
                        artifact_id: ArtifactId(id),
                        kind: ArtifactKind::Flow,
                        status: crate::domain::ArtifactStatus::Ready,
                    }]
                })
                .unwrap_or_default(),
            _ => Vec::new(),
        };
        for event in events {
            sink.emit_insight(event);
        }
    }

    fn dispatch(&self, endpoint: Endpoint, args: &Value) -> ApiResult<Value> {
        if endpoint.route().write {
            self.require_write()?;
        }
        self.session_arg(args)?;
        if !matches!(endpoint, Endpoint::McpCall) {
            self.review_agent_action(&endpoint.route().label(), args)?;
        }
        let now = now_rfc3339()?;
        match endpoint {
            Endpoint::Index => Ok(index()),
            Endpoint::McpTools => self.mcp_tools(args),
            Endpoint::McpCall => self.mcp_call(args, None),
            Endpoint::McpResources => self.mcp_resources(args),
            Endpoint::McpReadResource => self.mcp_read_resource(args),
            Endpoint::McpPrompts => self.mcp_prompts(args),
            Endpoint::McpGetPrompt => self.mcp_prompt(args),
            Endpoint::ListArtifacts => {
                let session = self.session_arg(args)?;
                let kind = match args.get("kind").and_then(Value::as_str) {
                    None => None,
                    Some(kind) => Some(ArtifactKind::parse(kind).ok_or_else(|| {
                        ApiError::invalid("`kind` must be decision, review_priority or flow")
                    })?),
                };
                Ok(json!(self.db.list_artifacts(session, kind)?))
            }
            Endpoint::GetArtifact => {
                let artifact = self
                    .db
                    .get_artifact(ArtifactId(arg_uuid(args, "artifact_id")?))?
                    .ok_or_else(|| not_found("artifact not found"))?;
                self.in_scope(artifact.session_id)?;
                Ok(json!(artifact))
            }
            Endpoint::ListDecisions => {
                let session = self.session_arg(args)?;
                Ok(json!(self.db.list_decisions(session)?))
            }
            Endpoint::GetDecision => {
                let id = DecisionId(arg_uuid(args, "decision_id")?);
                let decision = self
                    .db
                    .get_decision(id)?
                    .ok_or_else(|| not_found("decision not found"))?;
                self.in_scope(decision.session_id)?;
                Ok(json!({ "decision": decision, "messages": self.db.list_decision_messages(id)? }))
            }
            Endpoint::RecordDecision => self.record_decision(args, now),
            Endpoint::CommentUnit => self.comment_unit(args, now),
            Endpoint::SetPriority => self.set_priority(args, now),
            Endpoint::RecordFlow => self.record_flow(args, now),
            Endpoint::LinkCommit => self.link_commit(args, now),
            Endpoint::AddDecisionMessage => self.add_decision_message(args, now),
            Endpoint::ListSchedules => {
                let session = self.session_arg(args)?;
                Ok(json!(self.scheduler()?.list(session)))
            }
            Endpoint::AddSchedule => self.add_schedule(args),
            Endpoint::CancelSchedule => {
                let session = self.session_arg(args)?;
                let id = arg_str(args, "schedule_id");
                self.scheduler()?.cancel(session, &id)?;
                Ok(json!({ "cancelled": id }))
            }
            Endpoint::ListMonitors => {
                let session = self.session_arg(args)?;
                Ok(json!(self.scheduler()?.monitors(session)))
            }
            Endpoint::AddMonitor => self.add_monitor(args),
            Endpoint::CancelMonitor => {
                let session = self.session_arg(args)?;
                let id = arg_str(args, "monitor_id");
                self.scheduler()?.monitor_cancel(session, &id)?;
                Ok(json!({ "cancelled": id }))
            }
            Endpoint::ListTasks => {
                let status = match args.get("status").and_then(Value::as_str) {
                    None => None,
                    Some(status) => {
                        Some(crate::domain::TaskStatus::parse(status).ok_or_else(|| {
                            ApiError::invalid("`status` must be draft, ready or done")
                        })?)
                    }
                };
                let tasks = self.db.tasks_list()?;
                Ok(json!(
                    tasks
                        .into_iter()
                        .filter(|task| status.is_none_or(|wanted| task.status == wanted))
                        .collect::<Vec<_>>()
                ))
            }
            Endpoint::GetTask => {
                let number = arg_str(args, "number")
                    .trim_start_matches('#')
                    .parse::<i64>()
                    .map_err(|_| ApiError::invalid("`number` must be a task number, like 12"))?;
                let task = self
                    .db
                    .task_get(number)?
                    .ok_or_else(|| not_found("task not found"))?;
                Ok(json!(task))
            }
            Endpoint::ShareFile => {
                let session = self.session_arg(args)?;
                let files = self
                    .files
                    .as_ref()
                    .ok_or_else(|| ApiError::invalid("sharing files is not available here"))?;
                let path = self.shareable_path(session, &arg_str(args, "path"))?;
                let name = args
                    .get("name")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|name| !name.is_empty());
                let shared = files.share(&path, name)?;
                Ok(json!({
                    "id": shared.id,
                    "name": shared.name,
                    "mime": shared.mime,
                    "size": shared.size,
                    "url": shared.url,
                    "download_url": shared.download_url,
                    "markdown": object_block(&shared),
                }))
            }
            Endpoint::UnshareFile => {
                self.session_arg(args)?;
                let id = arg_str(args, "share_id");
                let files = self
                    .files
                    .as_ref()
                    .ok_or_else(|| ApiError::invalid("sharing files is not available here"))?;
                if files.unshare(&id) {
                    Ok(json!({ "unshared": true }))
                } else {
                    Err(not_found("that file is not shared"))
                }
            }
            Endpoint::PauseQueue => {
                let session = self.session_arg(args)?;
                let reason = args.get("reason").and_then(Value::as_str);
                let queue = self.scheduler()?.pause_queue(session, reason)?;
                Ok(json!({ "paused": true, "queued": queue.items.len() }))
            }
            Endpoint::AskUser => self.ask_user(args),
        }
    }

    fn ask_user(&self, args: &Value) -> ApiResult<Value> {
        self.require_write()?;
        let session = self.session_arg(args)?;
        let runtime = self
            .runtime
            .as_ref()
            .and_then(Weak::upgrade)
            .ok_or_else(|| ApiError::invalid("chat questions are unavailable here"))?;
        let question = args
            .get("question")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|question| !question.is_empty() && question.chars().count() <= 2000)
            .ok_or_else(|| ApiError::invalid("`question` must contain 1–2000 characters"))?;
        let mut options: Vec<QuestionOption> = Vec::new();
        if let Some(given) = args.get("options") {
            let given = given
                .as_array()
                .filter(|options| options.len() <= 8)
                .ok_or_else(|| {
                    ApiError::invalid("`options` must be an array of up to eight labels")
                })?;
            for option in given {
                let label = option
                    .as_str()
                    .map(str::trim)
                    .filter(|label| !label.is_empty() && label.chars().count() <= 200)
                    .ok_or_else(|| {
                        ApiError::invalid("each option must contain 1–200 characters")
                    })?;
                if options.iter().any(|option| option.label == label) {
                    return Err(ApiError::invalid("option labels must be unique"));
                }
                options.push(QuestionOption {
                    label: label.into(),
                    description: String::new(),
                });
            }
        }
        let multi_select = args
            .get("multiSelect")
            .map(|value| {
                value
                    .as_bool()
                    .ok_or_else(|| ApiError::invalid("`multiSelect` must be a boolean"))
            })
            .transpose()?
            .unwrap_or(false);
        let answer = runtime.ask_user(
            session,
            PermissionQuestion {
                question: question.into(),
                header: String::new(),
                options,
                multi_select,
            },
        )?;
        Ok(json!({ "answer": answer }))
    }

    /// The file a chat may put on the local server: inside one of its own folders (its working
    /// directory and the other repositories of its workspace), as it is on disk now, and nothing
    /// that looks secret or lives in `.git`. A relative path is read from the working directory.
    fn shareable_path(&self, session: SessionId, given: &str) -> ApiResult<std::path::PathBuf> {
        if given.is_empty() {
            return Err(ApiError::invalid("`path` is required"));
        }
        let chat = self
            .db
            .get_session(session)?
            .ok_or_else(|| not_found("session not found"))?;
        let own = self
            .db
            .get_worktree(chat.worktree_id)?
            .map(|worktree| worktree.path);
        let mut roots: Vec<std::path::PathBuf> = own.iter().cloned().collect();
        for id in self.db.session_worktrees(session)? {
            if let Some(worktree) = self.db.get_worktree(id)? {
                roots.push(worktree.path);
            }
        }
        let roots: Vec<std::path::PathBuf> = roots
            .iter()
            .filter_map(|root| std::fs::canonicalize(root).ok())
            .collect();
        let wanted = std::path::Path::new(given);
        let full = if wanted.is_absolute() {
            wanted.to_path_buf()
        } else {
            own.ok_or_else(|| ApiError::invalid("this chat has no working directory"))?
                .join(wanted)
        };
        let real = std::fs::canonicalize(&full)
            .map_err(|_| not_found("there is no such file in this chat's folders"))?;
        let inside = roots.iter().any(|root| real.starts_with(root));
        if !inside {
            return Err(ApiError::forbidden(
                "only a file inside this chat's own folders can be shared",
            ));
        }
        let in_git = real
            .components()
            .any(|part| part.as_os_str() == std::ffi::OsStr::new(".git"));
        // `looks_secret` reads a path with `/`: it is given the name, whatever the platform's separator.
        let name = real
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        if in_git || crate::app::btw::looks_secret(&name) {
            return Err(ApiError::forbidden(
                "that file looks like a secret (or is part of .git) and is not shared",
            ));
        }
        if !real.is_file() {
            return Err(ApiError::invalid("only a file can be shared"));
        }
        Ok(real)
    }

    fn scheduler(&self) -> ApiResult<&Arc<dyn Scheduling>> {
        self.scheduler
            .as_ref()
            .ok_or_else(|| ApiError::invalid("scheduling is not available here"))
    }

    fn add_schedule(&self, args: &Value) -> ApiResult<Value> {
        let session = self.session_arg(args)?;
        let prompt = arg_str(args, "prompt");
        let minutes = |key: &str| -> ApiResult<Option<i64>> {
            match args.get(key) {
                None | Some(Value::Null) => Ok(None),
                Some(value) => value
                    .as_f64()
                    .filter(|minutes| minutes.is_finite() && *minutes >= 0.0)
                    .map(|minutes| Some((minutes * 60.0).round() as i64))
                    .ok_or_else(|| {
                        ApiError::invalid(format!("`{key}` must be a number of minutes"))
                    }),
            }
        };
        let delay = match (
            minutes("in_minutes")?,
            args.get("at").and_then(Value::as_str),
        ) {
            (Some(_), Some(_)) => {
                return Err(ApiError::invalid("give `in_minutes` or `at`, not both"));
            }
            (Some(delay), None) => delay,
            (None, Some(at)) => {
                let at =
                    time::OffsetDateTime::parse(at, &time::format_description::well_known::Rfc3339)
                        .map_err(|_| ApiError::invalid("`at` must be an RFC 3339 time"))?;
                at.unix_timestamp() - time::OffsetDateTime::now_utc().unix_timestamp()
            }
            (None, None) => return Err(ApiError::invalid("give `in_minutes` or `at`")),
        };
        let schedule = self
            .scheduler()?
            .add(session, &prompt, delay, minutes("every_minutes")?)?;
        Ok(json!(schedule))
    }

    fn add_monitor(&self, args: &Value) -> ApiResult<Value> {
        let session = self.session_arg(args)?;
        let number = |key: &str, default: f64| -> ApiResult<f64> {
            match args.get(key) {
                None | Some(Value::Null) => Ok(default),
                Some(value) => value
                    .as_f64()
                    .filter(|number| number.is_finite() && *number > 0.0)
                    .ok_or_else(|| ApiError::invalid(format!("`{key}` must be a positive number"))),
            }
        };
        let monitor = self.scheduler()?.monitor_add(
            session,
            crate::app::monitor::NewMonitor {
                command: arg_str(args, "command"),
                description: arg_str(args, "description"),
                until: args.get("until").and_then(Value::as_bool).unwrap_or(false),
                interval_secs: number("interval_seconds", 15.0)?.round() as i64,
                timeout_secs: (number("timeout_minutes", 30.0)? * 60.0).round() as i64,
            },
        )?;
        Ok(json!(monitor))
    }

    fn record_decision(&self, args: &Value, now: String) -> ApiResult<Value> {
        let (_, checkpoint) = self.anchor_arg(args)?;
        let (title, summary) = (arg_str(args, "title"), arg_str(args, "summary"));
        if title.is_empty() || summary.is_empty() {
            return Err(ApiError::invalid("title and summary are required"));
        }
        let seq = self
            .db
            .list_decisions(checkpoint.session_id)?
            .iter()
            .map(|decision| decision.seq)
            .max()
            .unwrap_or(0)
            + 1;
        let refs: Vec<CodeRef> = args
            .get("files")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| {
                        let path = item.get("path").and_then(Value::as_str)?.to_string();
                        let line = |key: &str| {
                            item.get(key)
                                .and_then(Value::as_u64)
                                .and_then(|n| u32::try_from(n).ok())
                        };
                        Some(CodeRef {
                            path,
                            start_line: line("start_line"),
                            end_line: line("end_line").or(line("start_line")),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        let turn_id = self
            .db
            .list_chat_items(checkpoint.session_id)?
            .iter()
            .rev()
            .find_map(|item| match item {
                crate::domain::ChatItem::Message(message)
                    if message.role == crate::domain::ChatRole::User =>
                {
                    message.turn_id
                }
                _ => None,
            });
        let decision = Decision {
            id: DecisionId::new(),
            session_id: checkpoint.session_id,
            checkpoint_id: checkpoint.id,
            artifact_id: None,
            turn_id,
            seq,
            kind: DecisionKind::parse_lenient(&arg_str(args, "type")),
            title,
            summary,
            context: arg_str(args, "context"),
            rationale: arg_str(args, "rationale"),
            alternatives: Vec::new(),
            refs,
            state: DecisionState::Pending,
            version: 1,
            superseded_by: None,
            opened_by: "agent".into(),
            created_at: now.clone(),
            updated_at: now,
        };
        self.db.insert_decision(&decision)?;
        Ok(json!(decision))
    }

    fn comment_unit(&self, args: &Value, now: String) -> ApiResult<Value> {
        let (session, checkpoint) = self.checkpoint_arg(args)?;
        let priority = crate::app::actions::stored_priority(
            self.db.as_ref(),
            checkpoint.id,
            session,
            crate::app::engine::PRIORITY_VERSION,
        )?;
        let unit = crate::app::actions::text_of(args, "unit");
        let line = args
            .get("line")
            .and_then(Value::as_u64)
            .and_then(|n| u32::try_from(n).ok());
        let done = crate::app::actions::comment_on_unit(
            self.db.as_ref(),
            priority.as_ref(),
            checkpoint.id,
            &crate::app::actions::text_of(args, "path"),
            Some(unit.as_str()),
            line,
            &arg_str(args, "text"),
            "agent",
            &now,
        )?;
        Ok(json!({ "done": done }))
    }

    fn set_priority(&self, args: &Value, now: String) -> ApiResult<Value> {
        let (session, checkpoint) = self.checkpoint_arg(args)?;
        let priority = crate::app::actions::stored_priority(
            self.db.as_ref(),
            checkpoint.id,
            session,
            crate::app::engine::PRIORITY_VERSION,
        )?
        .ok_or_else(|| not_found("this checkpoint has no review queue yet"))?;
        let (path, unit) = (arg_str(args, "path"), arg_str(args, "unit"));
        let done = if args.get("reset").and_then(Value::as_bool) == Some(true) {
            crate::app::actions::reset_unit_priority(
                self.db.as_ref(),
                &priority,
                checkpoint.id,
                &path,
                &unit,
            )?
        } else {
            let score = args
                .get("score")
                .and_then(Value::as_f64)
                .filter(|score| (0.0..=100.0).contains(score))
                .ok_or_else(|| ApiError::invalid("`score` must be a number from 0 to 100"))?;
            crate::app::actions::set_unit_priority(
                self.db.as_ref(),
                &priority,
                checkpoint.id,
                &path,
                &unit,
                score.round() as u32,
                &arg_str(args, "reason"),
                "agent",
                &now,
            )?
        };
        Ok(json!({ "done": done }))
    }

    fn record_flow(&self, args: &Value, now: String) -> ApiResult<Value> {
        let (session, checkpoint) = self.anchor_arg(args)?;
        let chat = self
            .db
            .get_session(session)?
            .ok_or_else(|| not_found("session not found"))?;
        let known = crate::app::workspace::known_files(
            self.db.as_ref(),
            &crate::adapters::git::GitCli,
            &chat,
        )?;
        let graph = crate::app::analysis::parse_flow(&args.to_string(), &known)?;
        if graph.nodes.is_empty() {
            return Err(ApiError::invalid("a diagram needs at least one node"));
        }
        let mut content = json!(graph);
        content["generatedAt"] = json!(now.clone());
        let name = arg_str(args, "name");
        let version = self
            .db
            .list_artifacts(session, Some(ArtifactKind::Flow))?
            .len() as u32
            + 1;
        let artifact = crate::domain::Artifact {
            id: ArtifactId::new(),
            session_id: session,
            checkpoint_id: checkpoint.id,
            kind: ArtifactKind::Flow,
            dedupe_key: Uuid::new_v4().to_string(),
            version,
            status: crate::domain::ArtifactStatus::Ready,
            content,
            provenance: json!({
                "generator": "agent-chat",
                "presetName": if name.is_empty() { "Requested in the chat".to_string() } else { name },
                "prompt": "",
                "extra": "",
                "provider": chat.provider.as_str(),
                "headRev": checkpoint.head_rev,
            }),
            error: None,
            created_at: now.clone(),
            updated_at: now,
        };
        let (stored, _) = self.db.ensure_artifact(&artifact)?;
        Ok(json!({
            "done": format!("Drew a diagram with {} nodes", graph.nodes.len()),
            "artifact_id": stored.id.0.to_string(),
        }))
    }

    fn link_commit(&self, args: &Value, now: String) -> ApiResult<Value> {
        let id = DecisionId(arg_uuid(args, "decision_id")?);
        let decision = self
            .db
            .get_decision(id)?
            .ok_or_else(|| not_found("decision not found"))?;
        self.in_scope(decision.session_id)?;
        let commit = arg_str(args, "commit");
        if commit.is_empty() {
            return Err(ApiError::invalid("`commit` is required"));
        }
        let session = self
            .db
            .get_session(decision.session_id)?
            .ok_or_else(|| not_found("session not found"))?;
        // The commit may be in any repository of the chat's workspace; its own is tried first.
        let roots = crate::app::workspace::session_roots(self.db.as_ref(), &session)?;
        if roots.is_empty() {
            return Err(not_found("worktree not found"));
        }
        let mut found = None;
        let mut failure = None;
        for (_, root) in &roots {
            match crate::adapters::git::GitCli.commit_info(root, &commit) {
                Ok(info) => {
                    found = Some(info);
                    break;
                }
                Err(error) => failure = failure.or(Some(error)),
            }
        }
        let info = match (found, failure) {
            (Some(info), _) => info,
            (None, Some(error)) => return Err(error.into()),
            (None, None) => return Err(not_found("worktree not found")),
        };
        let linked = crate::domain::DecisionCommit {
            decision_id: id,
            rev: info.rev,
            short: info.short,
            subject: info.subject,
            author: info.author,
            committed_at: info.date,
            note: arg_str(args, "note"),
            linked_by: "agent".into(),
            created_at: now,
        };
        self.db.add_decision_commit(&linked)?;
        Ok(json!(linked))
    }

    fn add_decision_message(&self, args: &Value, now: String) -> ApiResult<Value> {
        let id = DecisionId(arg_uuid(args, "decision_id")?);
        let decision = self
            .db
            .get_decision(id)?
            .ok_or_else(|| not_found("decision not found"))?;
        self.in_scope(decision.session_id)?;
        let text = arg_str(args, "text");
        if text.is_empty() {
            return Err(ApiError::invalid("`text` is required"));
        }
        let message = DecisionMessage {
            id: Uuid::new_v4().to_string(),
            decision_id: id,
            author: "agent".into(),
            text,
            code_ref: None,
            created_at: now,
        };
        self.db.add_decision_message(&message)?;
        Ok(json!(message))
    }
}

// ------------------------------------------------------------------ tokens

/// Largest request body taken, in bytes.
const MAX_BODY: usize = 1 << 20;
/// Largest request line plus headers taken, in bytes.
const MAX_HEAD: usize = 16 * 1024;
/// How long one read or write may stall.
const IO_TIMEOUT: Duration = Duration::from_secs(10);
/// How long a whole request may take to arrive.
const REQUEST_DEADLINE: Duration = Duration::from_secs(30);
/// Connections served at once; more are told to come back.
const MAX_CONNECTIONS: usize = 32;
/// What is read and thrown away after an early answer, so the client still sees it.
const DRAIN_LIMIT: usize = 8 << 20;
const DRAIN_TIME: Duration = Duration::from_secs(2);

struct Grant {
    token: String,
    session: SessionId,
    write: bool,
}

/// Compares in time that depends only on the length, not on where the bytes differ.
fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |diff, (a, b)| diff | (a ^ b)) == 0
}

/// The ```object block that shows a shared file in the chat, ready to put in a reply.
fn object_block(shared: &crate::files::SharedFile) -> String {
    let block = json!({
        "url": shared.url,
        "title": shared.name,
        "type": shared.mime.split(';').next().unwrap_or(shared.mime),
    });
    format!("```object\n{block}\n```")
}

fn new_token() -> String {
    format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

struct ServerInner {
    db: Arc<dyn Database>,
    grants: Mutex<Vec<Grant>>,
    /// Set once the engine exists; the engine needs the server first.
    anchor: std::sync::OnceLock<Arc<dyn Anchor>>,
    code_graph: std::sync::OnceLock<Arc<dyn CodeGraph>>,
    scheduler: std::sync::OnceLock<Arc<dyn Scheduling>>,
    workbench: std::sync::OnceLock<Arc<dyn Workbench>>,
    subagents: std::sync::OnceLock<Arc<dyn Subagents>>,
    files: std::sync::OnceLock<Arc<dyn FileSharing>>,
    browser: std::sync::OnceLock<Arc<dyn Browsing>>,
    runtime: std::sync::OnceLock<Weak<dyn AgentRuntime>>,
    sink: std::sync::OnceLock<Arc<dyn InsightSink>>,
    mcp_hub: std::sync::OnceLock<Arc<dyn McpServers>>,
    reviewer: std::sync::OnceLock<Arc<dyn crate::ports::PermissionReviewer>>,
    port: u16,
    stop: AtomicBool,
    active: AtomicUsize,
    mcp_streams: AtomicUsize,
}

impl ServerInner {
    /// Looks the token up against every grant, so the time does not tell which one matched.
    fn authenticate(&self, presented: &str) -> Option<(SessionId, bool)> {
        let grants = self.grants.lock();
        let mut found = None;
        for grant in grants.iter() {
            if constant_time_eq(grant.token.as_bytes(), presented.as_bytes()) {
                found = Some((grant.session, grant.write));
            }
        }
        found
    }

    fn host_allowed(&self, host: Option<&str>) -> bool {
        let Some(host) = host else { return false };
        let host = host.to_ascii_lowercase();
        host == format!("127.0.0.1:{}", self.port) || host == format!("localhost:{}", self.port)
    }
}

/// Holds a slot among the connections being served until dropped.
struct Slot(Arc<ServerInner>);

impl Drop for Slot {
    fn drop(&mut self) {
        self.0.active.fetch_sub(1, Ordering::SeqCst);
    }
}

pub struct ApiServer {
    inner: Arc<ServerInner>,
}

impl ApiServer {
    /// Binds `127.0.0.1` on a port the OS picks and starts answering in the background.
    pub fn start(db: Arc<dyn Database>) -> Result<Arc<Self>> {
        let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|error| {
            Error::new(ErrorCode::Io, format!("could not bind the API: {error}"))
        })?;
        let port = listener
            .local_addr()
            .map_err(|error| Error::new(ErrorCode::Io, error.to_string()))?
            .port();
        let inner = Arc::new(ServerInner {
            db,
            grants: Mutex::new(Vec::new()),
            anchor: std::sync::OnceLock::new(),
            code_graph: std::sync::OnceLock::new(),
            scheduler: std::sync::OnceLock::new(),
            workbench: std::sync::OnceLock::new(),
            subagents: std::sync::OnceLock::new(),
            files: std::sync::OnceLock::new(),
            browser: std::sync::OnceLock::new(),
            runtime: std::sync::OnceLock::new(),
            sink: std::sync::OnceLock::new(),
            mcp_hub: std::sync::OnceLock::new(),
            reviewer: std::sync::OnceLock::new(),
            port,
            stop: AtomicBool::new(false),
            active: AtomicUsize::new(0),
            mcp_streams: AtomicUsize::new(0),
        });
        let accepting = Arc::clone(&inner);
        thread::Builder::new()
            .name("ataraxia-api".into())
            .spawn(move || accept_loop(listener, accepting))
            .map_err(|error| Error::new(ErrorCode::Io, error.to_string()))?;
        Ok(Arc::new(Self { inner }))
    }

    /// Where writes are announced, so the window shows them as they happen.
    pub fn set_sink(&self, sink: Arc<dyn InsightSink>) {
        let _ = self.inner.sink.set(sink);
    }

    /// Lets calls about a chat without code changes still be answered.
    pub fn set_anchor(&self, anchor: Arc<dyn Anchor>) {
        let _ = self.inner.anchor.set(anchor);
    }

    pub fn set_code_graph(&self, graph: Arc<dyn CodeGraph>) {
        let _ = self.inner.code_graph.set(graph);
    }

    /// Lets agents schedule messages to themselves.
    pub fn set_scheduler(&self, scheduler: Arc<dyn Scheduling>) {
        let _ = self.inner.scheduler.set(scheduler);
    }

    /// Lets the agents of a workspace share a workbench.
    pub fn set_workbench(&self, workbench: Arc<dyn Workbench>) {
        let _ = self.inner.workbench.set(workbench);
    }

    /// Lets a chat's agent call on agents of other harnesses.
    pub fn set_subagents(&self, subagents: Arc<dyn Subagents>) {
        let _ = self.inner.subagents.set(subagents);
    }

    /// Lets agents drive the built-in browser.
    pub fn set_browser(&self, browser: Arc<dyn Browsing>) {
        let _ = self.inner.browser.set(browser);
    }

    pub fn set_runtime(&self, runtime: &Arc<dyn AgentRuntime>) {
        let _ = self.inner.runtime.set(Arc::downgrade(runtime));
    }

    /// The developer's MCP servers, run by the app for each chat (see `mcp_hub`).
    pub fn set_mcp_servers(&self, servers: Arc<dyn McpServers>) {
        let _ = self.inner.mcp_hub.set(servers);
    }

    pub fn set_reviewer(&self, reviewer: Arc<dyn crate::ports::PermissionReviewer>) {
        let _ = self.inner.reviewer.set(reviewer);
    }

    /// Lets agents put files on the local file server.
    pub fn set_files(&self, files: Arc<dyn FileSharing>) {
        let _ = self.inner.files.set(files);
    }

    pub fn port(&self) -> u16 {
        self.inner.port
    }

    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}", self.inner.port)
    }

    /// A fresh token for one chat session, read-write or read-only.
    pub fn issue_token(&self, session: SessionId, write: bool) -> ApiAccess {
        let token = new_token();
        self.inner.grants.lock().push(Grant {
            token: token.clone(),
            session,
            write,
        });
        ApiAccess {
            url: self.url(),
            token,
        }
    }

    pub fn revoke_token(&self, token: &str) {
        self.inner
            .grants
            .lock()
            .retain(|grant| !constant_time_eq(grant.token.as_bytes(), token.as_bytes()));
    }

    /// How many tokens are live (tests and diagnostics).
    pub fn live_tokens(&self) -> usize {
        self.inner.grants.lock().len()
    }
}

impl ApiGateway for ApiServer {
    fn issue(&self, session_id: SessionId, write: bool) -> ApiAccess {
        self.issue_token(session_id, write)
    }

    fn revoke(&self, token: &str) {
        self.revoke_token(token);
    }
}

impl Drop for ApiServer {
    fn drop(&mut self) {
        // Wakes the accept loop so it sees the flag and ends.
        self.inner.stop.store(true, Ordering::SeqCst);
        let _ = TcpStream::connect(("127.0.0.1", self.inner.port));
    }
}

// ------------------------------------------------------------------ http

fn accept_loop(listener: TcpListener, inner: Arc<ServerInner>) {
    for stream in listener.incoming() {
        if inner.stop.load(Ordering::SeqCst) {
            break;
        }
        let mut stream = match stream {
            Ok(stream) => stream,
            Err(_) => {
                thread::sleep(Duration::from_millis(50));
                continue;
            }
        };
        let _ = stream.set_read_timeout(Some(IO_TIMEOUT));
        let _ = stream.set_write_timeout(Some(IO_TIMEOUT));
        if inner.active.fetch_add(1, Ordering::SeqCst) >= MAX_CONNECTIONS {
            inner.active.fetch_sub(1, Ordering::SeqCst);
            let mut busy = Reply::error(
                &ApiError::new(ApiCode::Internal, "too many connections, try again"),
                503,
            );
            let _ = write_reply(&mut stream, &mut busy);
            continue;
        }
        let slot = Slot(Arc::clone(&inner));
        let worker = Arc::clone(&inner);
        let spawned = thread::Builder::new()
            .name("ataraxia-api-conn".into())
            .spawn(move || {
                let _slot = slot;
                serve(&worker, stream);
            });
        // A failed spawn drops the closure, and with it the slot and the stream.
        let _ = spawned;
    }
}

struct Reply {
    status: u16,
    body: Value,
    headers: Vec<(&'static str, &'static str)>,
}

impl Reply {
    fn ok(status: u16, body: Value) -> Self {
        Self {
            status,
            body,
            headers: Vec::new(),
        }
    }

    fn error(error: &ApiError, status: u16) -> Self {
        let mut reply = Self::ok(status, error.body());
        if error.code == ApiCode::Unauthorized {
            reply.headers.push(("WWW-Authenticate", "Bearer"));
        }
        if error.code == ApiCode::MethodNotAllowed {
            reply.headers.push(("Allow", "GET, POST, PUT"));
        }
        reply
    }

    fn from_error(error: &ApiError) -> Self {
        Self::error(error, error.code.status())
    }
}

fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        201 => "Created",
        202 => "Accepted",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        413 => "Payload Too Large",
        503 => "Service Unavailable",
        _ => "Internal Server Error",
    }
}

fn write_reply(stream: &mut TcpStream, reply: &mut Reply) -> std::io::Result<()> {
    // A null body is no body: what the MCP endpoint answers to a notification.
    let body = if reply.body.is_null() {
        String::new()
    } else {
        reply.body.to_string()
    };
    let mut head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n",
        reply.status,
        reason(reply.status),
        body.len()
    );
    for (name, value) in &reply.headers {
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes())?;
    stream.write_all(body.as_bytes())?;
    stream.flush()
}

/// What the request line and headers said.
struct Head {
    method: String,
    target: String,
    host: Option<String>,
    authorization: Option<String>,
    content_length: usize,
    chunked: bool,
    expect_continue: bool,
    /// Bytes of the body that came in with the headers.
    early_body: Vec<u8>,
}

enum Failure {
    Reply(ApiError),
    /// Nothing worth answering: the client left or stalled.
    Close,
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

fn read_some(stream: &mut TcpStream, buf: &mut [u8]) -> std::io::Result<usize> {
    loop {
        match stream.read(buf) {
            Err(error) if error.kind() == ErrorKind::Interrupted => continue,
            other => return other,
        }
    }
}

fn read_head(stream: &mut TcpStream, deadline: Instant) -> std::result::Result<Head, Failure> {
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 4096];
    let end = loop {
        if let Some(at) = find(&buf, b"\r\n\r\n") {
            break at;
        }
        if buf.len() > MAX_HEAD {
            return Err(Failure::Reply(ApiError::new(
                ApiCode::TooLarge,
                "the request headers are too large",
            )));
        }
        if Instant::now() >= deadline {
            return Err(Failure::Close);
        }
        match read_some(stream, &mut chunk) {
            Ok(0) | Err(_) => return Err(Failure::Close),
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
        }
    };
    let early_body = buf.split_off(end + 4);
    buf.truncate(end);
    parse_head(&buf, early_body).map_err(Failure::Reply)
}

fn parse_head(raw: &[u8], early_body: Vec<u8>) -> ApiResult<Head> {
    let text = std::str::from_utf8(raw)
        .map_err(|_| ApiError::invalid("the request headers are not valid text"))?;
    let mut lines = text.split("\r\n");
    let request_line = lines.next().unwrap_or_default();
    let mut parts = request_line.split(' ');
    let (Some(method), Some(target), Some(version), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err(ApiError::invalid("malformed request line"));
    };
    if !version.starts_with("HTTP/1.") {
        return Err(ApiError::invalid("only HTTP/1.x is supported"));
    }
    let mut head = Head {
        method: method.to_string(),
        target: target.to_string(),
        host: None,
        authorization: None,
        content_length: 0,
        chunked: false,
        expect_continue: false,
        early_body,
    };
    let (mut saw_length, mut saw_host, mut saw_auth) = (false, false, false);
    for line in lines {
        let Some((name, value)) = line.split_once(':') else {
            return Err(ApiError::invalid("malformed header line"));
        };
        let value = value.trim();
        let once = |seen: &mut bool, name: &str| -> ApiResult<()> {
            if std::mem::replace(seen, true) {
                Err(ApiError::invalid(format!("duplicate {name} header")))
            } else {
                Ok(())
            }
        };
        match name.trim().to_ascii_lowercase().as_str() {
            "host" => {
                once(&mut saw_host, "Host")?;
                head.host = Some(value.to_string());
            }
            "authorization" => {
                once(&mut saw_auth, "Authorization")?;
                head.authorization = Some(value.to_string());
            }
            "content-length" => {
                once(&mut saw_length, "Content-Length")?;
                if value.is_empty() || !value.bytes().all(|byte| byte.is_ascii_digit()) {
                    return Err(ApiError::invalid("Content-Length must be a number"));
                }
                // A number too big for usize is far over the limit anyway.
                head.content_length = value.parse().unwrap_or(usize::MAX);
            }
            "transfer-encoding" => head.chunked = true,
            "expect" => head.expect_continue = value.eq_ignore_ascii_case("100-continue"),
            _ => {}
        }
    }
    Ok(head)
}

/// The token of an `Authorization: Bearer <token>` header.
fn bearer(header: Option<&str>) -> Option<&str> {
    let (scheme, token) = header?.trim().split_once(' ')?;
    let token = token.trim();
    (scheme.eq_ignore_ascii_case("bearer") && !token.is_empty()).then_some(token)
}

fn percent_decode(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        match bytes[at] {
            b'%' => {
                let hex = text.get(at + 1..at + 3)?;
                out.push(u8::from_str_radix(hex, 16).ok()?);
                at += 3;
            }
            b'+' => {
                out.push(b' ');
                at += 1;
            }
            byte => {
                out.push(byte);
                at += 1;
            }
        }
    }
    String::from_utf8(out).ok()
}

fn parse_query(query: &str) -> ApiResult<Vec<(String, String)>> {
    query
        .split('&')
        .filter(|pair| !pair.is_empty())
        .map(|pair| {
            let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
            match (percent_decode(key), percent_decode(value)) {
                (Some(key), Some(value)) => Ok((key, value)),
                _ => Err(ApiError::invalid("the query string is not valid")),
            }
        })
        .collect()
}

fn read_body(stream: &mut TcpStream, head: &mut Head, deadline: Instant) -> ApiResult<Vec<u8>> {
    let length = head.content_length;
    let mut body = std::mem::take(&mut head.early_body);
    body.truncate(length);
    if body.len() < length && head.expect_continue {
        let _ = stream.write_all(b"HTTP/1.1 100 Continue\r\n\r\n");
    }
    let mut chunk = [0u8; 8192];
    while body.len() < length {
        if Instant::now() >= deadline {
            return Err(ApiError::invalid("the request body did not arrive in time"));
        }
        let want = chunk.len().min(length - body.len());
        match read_some(stream, &mut chunk[..want]) {
            Ok(0) | Err(_) => return Err(ApiError::invalid("the request body ended early")),
            Ok(n) => body.extend_from_slice(&chunk[..n]),
        }
    }
    Ok(body)
}

/// The arguments of a call: the JSON body (for `POST` and `PUT`), the query string (for `GET`),
/// and the values in the path, which win.
fn build_args(route: &Route, body: &[u8], query: &str, params: Params) -> ApiResult<Value> {
    let mut args = Map::new();
    if route.method == "GET" {
        for (key, value) in parse_query(query)? {
            args.insert(key, Value::String(value));
        }
    } else if !body.iter().all(u8::is_ascii_whitespace) {
        match serde_json::from_slice::<Value>(body) {
            Ok(Value::Object(map)) => args = map,
            Ok(_) => return Err(ApiError::invalid("the body must be a JSON object")),
            Err(error) => {
                return Err(ApiError::invalid(format!(
                    "the body is not valid JSON: {error}"
                )));
            }
        }
    }
    for (name, value) in params {
        args.insert(name.to_string(), Value::String(value));
    }
    Ok(Value::Object(args))
}

/// Answers one request. `Err(Failure::Close)` means there is nobody to answer.
fn respond(
    inner: &ServerInner,
    stream: &mut TcpStream,
    deadline: Instant,
) -> std::result::Result<Reply, Failure> {
    let mut head = read_head(stream, deadline)?;
    // A browser on another site reaches this port only under a name that is not ours.
    if !inner.host_allowed(head.host.as_deref()) {
        return Err(Failure::Reply(ApiError::forbidden(format!(
            "the Host header must be 127.0.0.1:{port} or localhost:{port}",
            port = inner.port
        ))));
    }
    let Some((session, write)) =
        bearer(head.authorization.as_deref()).and_then(|presented| inner.authenticate(presented))
    else {
        return Err(Failure::Reply(ApiError::new(
            ApiCode::Unauthorized,
            "send a valid token as `Authorization: Bearer <token>`",
        )));
    };

    // From here on the caller is known, so every call is audited.
    let mut service = ApiService::new(Arc::clone(&inner.db), session, write)
        .with_anchor(inner.anchor.get().cloned())
        .with_scheduler(inner.scheduler.get().cloned())
        .with_workbench(inner.workbench.get().cloned())
        .with_subagents(inner.subagents.get().cloned())
        .with_files(inner.files.get().cloned())
        .with_browser(inner.browser.get().cloned())
        .with_mcp_servers(inner.mcp_hub.get().cloned())
        .with_sink(inner.sink.get().cloned());
    service.code_graph = inner.code_graph.get().cloned();
    service.reviewer = inner.reviewer.get().cloned();
    service.runtime = inner.runtime.get().cloned();
    let target = head.target.clone();
    let (path, query) = target.split_once('?').unwrap_or((target.as_str(), ""));
    if path.trim_end_matches('/') == "/mcp" {
        return Ok(respond_mcp(&service, &mut head, stream, deadline));
    }
    if path.trim_end_matches('/') == "/mcp/servers" {
        service.gateway = true;
        if head.method == "GET"
            && let Some(events) = service
                .mcp_servers
                .as_ref()
                .and_then(|hub| hub.resource_events(session))
        {
            if inner.mcp_streams.fetch_add(1, Ordering::SeqCst) >= MAX_CONNECTIONS / 4 {
                inner.mcp_streams.fetch_sub(1, Ordering::SeqCst);
                return Ok(Reply::error(
                    &ApiError::new(ApiCode::Internal, "too many MCP event streams"),
                    503,
                ));
            }
            let token = bearer(head.authorization.as_deref()).unwrap_or_default();
            stream_mcp_resources(inner, stream, token, events);
            inner.mcp_streams.fetch_sub(1, Ordering::SeqCst);
            return Err(Failure::Close);
        }
        return Ok(respond_mcp(&service, &mut head, stream, deadline));
    }
    let (route, params) = match find_route(&head.method, path) {
        Ok(found) => found,
        Err(error) => {
            service.audit("unmatched", false, &Err(error.clone()));
            return Ok(Reply::from_error(&error));
        }
    };
    let outcome = (|| {
        if head.chunked {
            return Err(ApiError::invalid(
                "chunked request bodies are not supported, send a Content-Length",
            ));
        }
        if head.content_length > MAX_BODY {
            return Err(ApiError::new(
                ApiCode::TooLarge,
                format!("the body may be at most {MAX_BODY} bytes"),
            ));
        }
        let body = read_body(stream, &mut head, deadline)?;
        build_args(route, &body, query, params)
    })();
    let result = match outcome {
        Ok(args) => service.handle(route.endpoint, &args),
        Err(error) => {
            service.audit(&route.label(), route.write, &Err(error.clone()));
            Err(error)
        }
    };
    Ok(match result {
        Ok(value) => Reply::ok(route.status, value),
        Err(error) => Reply::from_error(&error),
    })
}

fn stream_mcp_resources(
    inner: &ServerInner,
    stream: &mut TcpStream,
    token: &str,
    events: McpResourceEvents,
) {
    if stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n: connected\n\n").is_err() {
        return;
    }
    while !inner.stop.load(Ordering::Relaxed) && inner.authenticate(token).is_some() {
        let written = match events.receiver.recv_timeout(Duration::from_secs(10)) {
            Ok(event) => {
                if inner.authenticate(token).is_none() {
                    return;
                }
                writeln!(stream, "data: {event}\n")
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => stream.write_all(b": keepalive\n\n"),
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return,
        };
        if written.is_err() {
            return;
        }
    }
}

/// The MCP endpoint: one JSON-RPC message in the body of a POST, answered with JSON.
fn respond_mcp(
    service: &ApiService,
    head: &mut Head,
    stream: &mut TcpStream,
    deadline: Instant,
) -> Reply {
    if head.method != "POST" {
        let mut reply = Reply::from_error(&ApiError::new(
            ApiCode::MethodNotAllowed,
            if service.gateway {
                "the MCP gateway takes JSON-RPC requests by POST and supports GET for resource notifications on live chats"
            } else {
                "the memory MCP server takes JSON-RPC messages by POST"
            },
        ));
        reply.headers.retain(|(name, _)| *name != "Allow");
        reply.headers.push(("Allow", "POST"));
        return reply;
    }
    let message = (|| {
        if head.chunked {
            return Err(ApiError::invalid(
                "chunked request bodies are not supported, send a Content-Length",
            ));
        }
        if head.content_length > MAX_BODY {
            return Err(ApiError::new(
                ApiCode::TooLarge,
                format!("the body may be at most {MAX_BODY} bytes"),
            ));
        }
        let body = read_body(stream, head, deadline)?;
        serde_json::from_slice::<Value>(&body)
            .map_err(|error| ApiError::invalid(format!("the body is not valid JSON: {error}")))
    })();
    match message {
        Ok(message) => match service.mcp(&message) {
            Some(answer) => Reply::ok(200, answer),
            None => Reply::ok(202, Value::Null),
        },
        Err(error) => Reply::from_error(&error),
    }
}

fn serve(inner: &ServerInner, mut stream: TcpStream) {
    let deadline = Instant::now() + REQUEST_DEADLINE;
    let mut reply = match respond(inner, &mut stream, deadline) {
        Ok(reply) => reply,
        Err(Failure::Reply(error)) => Reply::from_error(&error),
        Err(Failure::Close) => return,
    };
    if write_reply(&mut stream, &mut reply).is_err() {
        return;
    }
    // Closing with unread input makes the OS reset the connection and the client can lose the
    // answer, so say we are done and let the rest of the request run out.
    let _ = stream.shutdown(Shutdown::Write);
    let _ = stream.set_read_timeout(Some(DRAIN_TIME));
    let until = Instant::now() + DRAIN_TIME;
    let (mut drained, mut chunk) = (0, [0u8; 8192]);
    while drained < DRAIN_LIMIT && Instant::now() < until {
        match read_some(&mut stream, &mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(n) => drained += n,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::adapters::sqlite::SqliteStore;
    use crate::domain::agent::ProviderKind;
    use crate::domain::ids::{RepositoryId, WorktreeId};
    use crate::domain::{
        ArtifactStatus, ChatSession, Checkpoint, CheckpointSource, Repository, SessionKind,
        SessionStatus, Worktree,
    };
    use crate::ports::InsightStore;
    use crate::ports::Store;

    fn seeded() -> (Arc<SqliteStore>, SessionId, SessionId, CheckpointId) {
        seeded_at("/r".into())
    }

    fn seeded_at(
        path: std::path::PathBuf,
    ) -> (Arc<SqliteStore>, SessionId, SessionId, CheckpointId) {
        let db = Arc::new(SqliteStore::open_in_memory().unwrap());
        let now = "2026-01-01T00:00:00Z".to_string();
        let repo = Repository {
            id: RepositoryId::new(),
            root: "/r".into(),
            name: "r".into(),
            created_at: now.clone(),
            updated_at: now.clone(),
        };
        db.upsert_repository(&repo).unwrap();
        let wt = Worktree {
            id: WorktreeId::new(),
            repository_id: repo.id,
            path,
            branch: None,
            head: None,
            created_at: now.clone(),
            updated_at: now.clone(),
        };
        db.upsert_worktree(&wt).unwrap();
        let mk = |title: &str| ChatSession {
            id: SessionId::new(),
            workspace_id: None,
            repository_id: repo.id,
            worktree_id: wt.id,
            provider: ProviderKind::Fake,
            title: title.into(),
            status: SessionStatus::Idle,
            model: None,
            effort: None,
            agent: None,
            profile: None,
            kind: SessionKind::Chat,
            parent_session_id: None,
            created_at: now.clone(),
            updated_at: now.clone(),
            last_opened_at: None,
        };
        let (a, b) = (mk("a"), mk("b"));
        db.create_session(&a).unwrap();
        db.create_session(&b).unwrap();
        let cp = Checkpoint {
            id: CheckpointId::new(),
            session_id: a.id,
            repository_id: repo.id,
            worktree_id: wt.id,
            seq: 1,
            base_rev: "b".into(),
            head_rev: "h".into(),
            source: CheckpointSource::Turn,
            turn_id: None,
            files: vec![],
            status: ArtifactStatus::Ready,
            created_at: now,
            base_label: None,
            head_label: None,
            head_live: true,
        };
        db.create_checkpoint(&cp).unwrap();
        (db, a.id, b.id, cp.id)
    }

    /// A git repository with one commit holding `a.py`.
    fn repo_with_a_file() -> std::path::PathBuf {
        let repo = std::env::temp_dir().join(format!("ataraxia-api-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&repo).unwrap();
        let git = |args: &[&str]| {
            let out = std::process::Command::new("git")
                .args(args)
                .current_dir(&repo)
                .output()
                .unwrap();
            assert!(
                out.status.success(),
                "{args:?}: {}",
                String::from_utf8_lossy(&out.stderr)
            );
        };
        git(&["init", "-q", "-b", "main"]);
        git(&["config", "user.email", "a@b.c"]);
        git(&["config", "user.name", "Ana"]);
        git(&["config", "commit.gpgsign", "false"]);
        std::fs::write(repo.join("a.py"), "def go():\n    return 1\n").unwrap();
        git(&["add", "."]);
        git(&["commit", "-q", "-m", "hash the tokens"]);
        repo
    }

    /// Gives the checkpoint a review queue with one unit, `go` in `a.py`.
    fn seed_review_queue(db: &SqliteStore, session: SessionId, checkpoint: CheckpointId) {
        let unit = json!({"id":"u1","name":"go","kind":"function","path":"a.py","start_line":1,"end_line":2,
            "side":"head","change":"modified","signature_changed":false,"public":true,"references":0,
            "additions":1,"deletions":0,"score":10,"level":"low","reasons":[],"container":null});
        db.ensure_artifact(&crate::domain::Artifact {
            id: ArtifactId::new(),
            session_id: session,
            checkpoint_id: checkpoint,
            kind: ArtifactKind::ReviewPriority,
            dedupe_key: String::new(),
            version: 1,
            status: crate::domain::ArtifactStatus::Ready,
            content: json!({"components":[],"files":[],"units":[unit],"languages":[]}),
            provenance: json!({"version": crate::app::engine::PRIORITY_VERSION}),
            error: None,
            created_at: "2026-01-01T00:00:00Z".into(),
            updated_at: "2026-01-01T00:00:00Z".into(),
        })
        .unwrap();
    }

    fn service(db: &Arc<SqliteStore>, scope: SessionId, write: bool) -> ApiService {
        ApiService::new(db.clone(), scope, write)
    }

    fn error_of(outcome: ApiResult<Value>) -> ApiError {
        outcome.expect_err("the call should have been refused")
    }

    #[test]
    fn paths_match_their_pattern_and_hand_over_the_parameters() {
        assert_eq!(match_path("/v1/decisions", "/v1/decisions"), Some(vec![]));
        assert_eq!(match_path("/v1/decisions", "/v1/decisions/"), Some(vec![]));
        assert_eq!(match_path("/v1/decisions", "/v1/decision"), None);
        assert_eq!(match_path("/v1/decisions", "/v1/decisions/x"), None);
        assert_eq!(
            match_path(
                "/v1/decisions/{decision_id}/messages",
                "/v1/decisions/abc/messages"
            ),
            Some(vec![("decision_id", "abc".to_string())])
        );
        assert_eq!(
            match_path("/v1/decisions/{decision_id}", "/v1/decisions//"),
            None
        );
        assert_eq!(
            match_path("/v1/decisions/{decision_id}", "/v1/decisions"),
            None
        );
    }

    #[test]
    fn tokens_are_compared_without_stopping_at_the_first_difference() {
        assert!(constant_time_eq(b"abcdef", b"abcdef"));
        assert!(!constant_time_eq(b"abcdef", b"abcdeg"));
        assert!(!constant_time_eq(b"abcdef", b"abcde"));
        assert!(!constant_time_eq(b"", b"a"));
        assert!(constant_time_eq(b"", b""));
    }

    #[test]
    fn a_token_is_sixty_four_hex_characters_and_never_repeats() {
        let (a, b) = (new_token(), new_token());
        assert_eq!(a.len(), 64);
        assert!(a.bytes().all(|byte| byte.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }

    #[test]
    fn the_query_string_is_decoded() {
        assert_eq!(
            parse_query("kind=flow&x=a%20b+c&empty").unwrap(),
            vec![
                ("kind".to_string(), "flow".to_string()),
                ("x".to_string(), "a b c".to_string()),
                ("empty".to_string(), String::new()),
            ]
        );
        assert!(parse_query("a=%zz").is_err());
    }

    /// Stands in for the engine: gives a chat an empty checkpoint.
    struct EmptyCheckpoint(Arc<SqliteStore>);

    impl Anchor for EmptyCheckpoint {
        fn baseline(&self, session: SessionId) -> Result<Checkpoint> {
            let chat = self.0.get_session(session)?.expect("chat");
            let checkpoint = Checkpoint {
                id: CheckpointId::new(),
                session_id: session,
                repository_id: chat.repository_id,
                worktree_id: chat.worktree_id,
                seq: 1,
                base_rev: "b".into(),
                head_rev: "b".into(),
                source: CheckpointSource::Manual,
                turn_id: None,
                files: vec![],
                status: ArtifactStatus::Ready,
                created_at: "2026-01-01T00:00:00Z".into(),
                base_label: None,
                head_label: None,
                head_live: true,
            };
            self.0.create_checkpoint(&checkpoint)?;
            Ok(checkpoint)
        }
    }

    #[derive(Default)]
    struct Heard(Mutex<Vec<InsightEvent>>);

    impl InsightSink for Heard {
        fn emit_insight(&self, event: InsightEvent) {
            self.0.lock().push(event);
        }
    }

    #[test]
    fn what_the_agent_writes_is_announced_so_an_open_tab_shows_it() {
        let repo = repo_with_a_file();
        let (db, a, _b, cp) = seeded_at(repo.clone());
        seed_review_queue(&db, a, cp);
        let heard = Arc::new(Heard::default());
        let writer = service(&db, a, true).with_sink(Some(heard.clone() as Arc<dyn InsightSink>));

        let flow = writer
            .call(
                Endpoint::RecordFlow,
                &json!({"nodes":[{"id":"n1","label":"go","refs":[{"path":"a.py","line":1}]}]}),
            )
            .unwrap();
        let artifact = flow["artifact_id"].as_str().unwrap().to_string();
        let decision = writer
            .call(
                Endpoint::RecordDecision,
                &json!({"title":"t","summary":"s"}),
            )
            .unwrap();
        let id = decision["id"].as_str().unwrap().to_string();
        writer
            .call(
                Endpoint::AddDecisionMessage,
                &json!({"decision_id": id, "text":"hi"}),
            )
            .unwrap();
        writer
            .call(
                Endpoint::CommentUnit,
                &json!({"path":"a.py","unit":"go","text":"why?"}),
            )
            .unwrap();
        // A call that is refused announces nothing.
        assert!(
            writer
                .call(Endpoint::RecordDecision, &json!({"title":"","summary":""}))
                .is_err()
        );
        // Reading announces nothing.
        writer.call(Endpoint::ListDecisions, &json!({})).unwrap();

        let events = heard.0.lock().clone();
        assert!(
            matches!(&events[0], InsightEvent::Artifact { kind: ArtifactKind::Flow, artifact_id, session_id, .. }
            if artifact_id.0.to_string() == artifact && *session_id == a)
        );
        assert!(matches!(&events[1], InsightEvent::Decisions { session_id } if *session_id == a));
        assert!(
            matches!(&events[2], InsightEvent::DecisionThread { decision_id } if decision_id.0.to_string() == id)
        );
        assert!(
            matches!(&events[3], InsightEvent::Checkpoint { checkpoint_id, .. } if *checkpoint_id == cp)
        );
        assert_eq!(events.len(), 4, "{events:?}");
        let _ = std::fs::remove_dir_all(&repo);
    }

    #[test]
    fn decisions_and_diagrams_do_not_wait_for_code_changes() {
        let repo = repo_with_a_file();
        let (db, _a, b, _cp) = seeded_at(repo.clone());
        assert!(db.latest_checkpoint(b).unwrap().is_none());
        let writer = service(&db, b, true).with_anchor(Some(
            Arc::new(EmptyCheckpoint(db.clone())) as Arc<dyn Anchor>
        ));

        writer
            .handle(
                Endpoint::RecordFlow,
                &json!({"name":"How it starts","nodes":[
                    {"id":"n1","label":"go","refs":[{"path":"a.py","line":1}]}]}),
            )
            .unwrap();
        writer
            .handle(
                Endpoint::RecordDecision,
                &json!({"title":"Keep go()","summary":"It stays as it is"}),
            )
            .unwrap();
        assert_eq!(
            db.list_artifacts(b, Some(ArtifactKind::Flow))
                .unwrap()
                .len(),
            1
        );
        assert_eq!(db.list_decisions(b).unwrap().len(), 1);
        // Both hang off the one empty checkpoint taken for the first of them.
        let anchor = db.latest_checkpoint(b).unwrap().unwrap();
        assert!(anchor.files.is_empty());
        assert_eq!(db.list_decisions(b).unwrap()[0].checkpoint_id, anchor.id);
        let _ = std::fs::remove_dir_all(&repo);
    }

    #[test]
    fn writes_need_authorization_scope_is_enforced_and_everything_is_audited() {
        let (db, a, b, cp) = seeded();
        let read_only = service(&db, a, false);
        let denied = error_of(read_only.handle(
            Endpoint::RecordDecision,
            &json!({"checkpoint_id": cp.0.to_string(), "title":"t","summary":"s"}),
        ));
        assert_eq!(denied.code, ApiCode::Forbidden);
        assert!(db.list_decisions(a).unwrap().is_empty());

        let writer = service(&db, a, true);
        writer
            .handle(
                Endpoint::RecordDecision,
                &json!({"checkpoint_id": cp.0.to_string(), "type":"security","title":"Hash it","summary":"hashed"}),
            )
            .unwrap();
        assert_eq!(db.list_decisions(a).unwrap().len(), 1);
        let id = db.list_decisions(a).unwrap()[0].id;
        writer
            .handle(
                Endpoint::AddDecisionMessage,
                &json!({"decision_id": id.0.to_string(), "text":"noted"}),
            )
            .unwrap();
        assert_eq!(db.list_decision_messages(id).unwrap()[0].author, "agent");

        // Asked in the chat, the agent needs no checkpoint id, and says which code it is about.
        writer
            .handle(
                Endpoint::RecordDecision,
                &json!({"title":"Keep the cache","summary":"kept","files":[{"path":"a.py","start_line":3}]}),
            )
            .unwrap();
        let recorded = db.list_decisions(a).unwrap();
        assert_eq!(recorded[1].seq, 2);
        assert_eq!(recorded[1].opened_by, "agent");
        assert_eq!(recorded[1].checkpoint_id, cp);
        assert_eq!(recorded[1].refs[0].path, "a.py");
        assert_eq!(recorded[1].refs[0].end_line, Some(3));

        // Another chat's data is out of scope, however it is asked for.
        let other = error_of(writer.handle(
            Endpoint::ListDecisions,
            &json!({"session_id": b.0.to_string()}),
        ));
        assert_eq!(other.code, ApiCode::Forbidden);
        // The same session named explicitly is fine.
        writer
            .handle(
                Endpoint::ListDecisions,
                &json!({"session_id": a.0.to_string()}),
            )
            .unwrap();

        assert_eq!(db.audit_count(), 6);
    }

    #[test]
    fn what_belongs_to_another_chat_is_forbidden_even_by_id() {
        let (db, a, b, cp) = seeded();
        let writer = service(&db, a, true);
        writer
            .handle(
                Endpoint::RecordDecision,
                &json!({"title":"t","summary":"s"}),
            )
            .unwrap();
        let id = db.list_decisions(a).unwrap()[0].id;
        let stranger = service(&db, b, true);
        let args = json!({"decision_id": id.0.to_string(), "text": "hi"});
        for endpoint in [Endpoint::GetDecision, Endpoint::AddDecisionMessage] {
            assert_eq!(
                error_of(stranger.handle(endpoint, &args)).code,
                ApiCode::Forbidden
            );
        }
        let named = json!({"checkpoint_id": cp.0.to_string(), "title":"t","summary":"s"});
        assert_eq!(
            error_of(stranger.handle(Endpoint::RecordDecision, &named)).code,
            ApiCode::Forbidden
        );
        assert!(db.list_decision_messages(id).unwrap().is_empty());
        assert_eq!(db.list_decisions(a).unwrap().len(), 1);
    }

    #[test]
    fn the_agent_links_a_commit_to_a_decision_and_a_bad_commit_is_refused() {
        let repo = repo_with_a_file();
        let (db, a, _, _) = seeded_at(repo.clone());
        let writer = service(&db, a, true);
        writer
            .handle(
                Endpoint::RecordDecision,
                &json!({"title":"Hash it","summary":"hashed"}),
            )
            .unwrap();
        let id = db.list_decisions(a).unwrap()[0].id;
        writer
            .handle(
                Endpoint::LinkCommit,
                &json!({"decision_id": id.0.to_string(), "commit": "HEAD", "note": "Implements it"}),
            )
            .unwrap();
        let linked = db.list_decision_commits(id).unwrap();
        assert_eq!(linked.len(), 1);
        assert_eq!(linked[0].linked_by, "agent");
        assert_eq!(linked[0].subject, "hash the tokens");
        assert_eq!(linked[0].author, "Ana");
        assert_eq!(linked[0].note, "Implements it");

        let bad = error_of(writer.handle(
            Endpoint::LinkCommit,
            &json!({"decision_id": id.0.to_string(), "commit": "no-such-commit"}),
        ));
        assert_eq!(bad.code, ApiCode::NotFound);
        let missing = error_of(writer.handle(
            Endpoint::LinkCommit,
            &json!({"decision_id": id.0.to_string()}),
        ));
        assert_eq!(missing.code, ApiCode::Invalid);
        let read_only = service(&db, a, false);
        let denied = error_of(read_only.handle(
            Endpoint::LinkCommit,
            &json!({"decision_id": id.0.to_string(), "commit": "HEAD"}),
        ));
        assert_eq!(denied.code, ApiCode::Forbidden);
        let _ = std::fs::remove_dir_all(&repo);
    }

    #[test]
    fn in_the_chat_the_agent_comments_on_a_component_changes_its_priority_and_draws_a_flow() {
        let repo = repo_with_a_file();
        let (db, a, _, cp) = seeded_at(repo.clone());
        seed_review_queue(&db, a, cp);

        let writer = service(&db, a, true);
        let read_only = service(&db, a, false);
        let comment = json!({"path":"a.py","unit":"go","text":"Why does this return a constant?"});
        assert_eq!(
            error_of(read_only.handle(Endpoint::CommentUnit, &comment)).code,
            ApiCode::Forbidden
        );
        writer.handle(Endpoint::CommentUnit, &comment).unwrap();
        let comments = db.list_review_comments(cp).unwrap();
        assert_eq!(
            (comments[0].author.as_str(), comments[0].line),
            ("agent", Some(1))
        );
        let missing = writer.handle(
            Endpoint::CommentUnit,
            &json!({"path":"a.py","unit":"nope","text":"x"}),
        );
        assert!(missing.is_err());

        writer
            .handle(
                Endpoint::SetPriority,
                &json!({"path":"a.py","unit":"go","score":90,"reason":"public entry"}),
            )
            .unwrap();
        let stored = db.list_unit_priorities(cp).unwrap();
        assert_eq!((stored[0].score, stored[0].set_by.as_str()), (90, "agent"));
        let bad = error_of(writer.handle(
            Endpoint::SetPriority,
            &json!({"path":"a.py","unit":"go","score":150}),
        ));
        assert_eq!(bad.code, ApiCode::Invalid);
        writer
            .handle(
                Endpoint::SetPriority,
                &json!({"path":"a.py","unit":"go","reset":true}),
            )
            .unwrap();
        assert!(db.list_unit_priorities(cp).unwrap().is_empty());

        writer
            .handle(
                Endpoint::RecordFlow,
                &json!({"name":"Entry to storage","summary":"s","nodes":[
                    {"id":"n1","label":"go","kind":"function","description":"d","refs":[{"path":"a.py","line":1}]},
                    {"id":"n2","label":"store","kind":"data","description":"d","refs":[{"path":"invented.py","line":1}]}],
                  "edges":[{"source":"n1","target":"n2","label":"writes"},{"source":"n1","target":"ghost","label":"x"}]}),
            )
            .unwrap();
        let flows = db.list_artifacts(a, Some(ArtifactKind::Flow)).unwrap();
        assert_eq!(flows.len(), 1);
        assert_eq!(flows[0].provenance["presetName"], "Entry to storage");
        let nodes = flows[0].content["nodes"].as_array().unwrap();
        assert_eq!(nodes[0]["verified"], true);
        assert_eq!(
            nodes[1]["verified"], false,
            "a file that does not exist is not vouched for"
        );
        assert_eq!(
            flows[0].content["edges"].as_array().unwrap().len(),
            1,
            "a dangling edge is dropped"
        );
        let empty = error_of(writer.handle(Endpoint::RecordFlow, &json!({"nodes":[]})));
        assert_eq!(empty.code, ApiCode::Invalid);
        let _ = std::fs::remove_dir_all(&repo);
    }

    #[test]
    fn the_list_of_artifacts_can_be_filtered_and_a_bad_kind_is_refused() {
        let (db, a, _, cp) = seeded();
        seed_review_queue(&db, a, cp);
        let reader = service(&db, a, false);
        let all = reader.handle(Endpoint::ListArtifacts, &json!({})).unwrap();
        assert_eq!(all.as_array().unwrap().len(), 1);
        let flows = reader
            .handle(Endpoint::ListArtifacts, &json!({"kind":"flow"}))
            .unwrap();
        assert!(flows.as_array().unwrap().is_empty());
        let bad = error_of(reader.handle(Endpoint::ListArtifacts, &json!({"kind":"nope"})));
        assert_eq!(bad.code, ApiCode::Invalid);
        let id = all[0]["id"].as_str().unwrap().to_string();
        let one = reader
            .handle(Endpoint::GetArtifact, &json!({"artifact_id": id}))
            .unwrap();
        assert_eq!(one["kind"], "review_priority");
        let unknown = error_of(reader.handle(
            Endpoint::GetArtifact,
            &json!({"artifact_id": Uuid::new_v4().to_string()}),
        ));
        assert_eq!(unknown.code, ApiCode::NotFound);
    }

    // ---------------------------------------------------------------- http

    struct Answer {
        status: u16,
        head: String,
        body: Value,
    }

    /// Sends the bytes as they are and reads the whole answer.
    fn send(port: u16, raw: &[u8]) -> Answer {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        let _ = stream.write_all(raw);
        let mut reply = Vec::new();
        let _ = stream.read_to_end(&mut reply);
        let text = String::from_utf8_lossy(&reply).into_owned();
        let (head, body) = text.split_once("\r\n\r\n").expect("an HTTP answer");
        let status = head
            .split(' ')
            .nth(1)
            .and_then(|code| code.parse().ok())
            .expect("a status line");
        Answer {
            status,
            head: head.to_string(),
            body: serde_json::from_str(body).unwrap_or(Value::Null),
        }
    }

    struct Request<'a> {
        method: &'a str,
        path: &'a str,
        token: Option<&'a str>,
        host: Option<String>,
        body: Option<Value>,
    }

    fn req<'a>(method: &'a str, path: &'a str, token: Option<&'a str>) -> Request<'a> {
        Request {
            method,
            path,
            token,
            host: None,
            body: None,
        }
    }

    impl Request<'_> {
        fn with(mut self, body: Value) -> Self {
            self.body = Some(body);
            self
        }

        fn host(mut self, host: &str) -> Self {
            self.host = Some(host.to_string());
            self
        }

        fn go(self, server: &ApiServer) -> Answer {
            let host = self
                .host
                .unwrap_or_else(|| format!("127.0.0.1:{}", server.port()));
            let mut raw = format!(
                "{} {} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n",
                self.method, self.path
            );
            if let Some(token) = self.token {
                raw.push_str(&format!("Authorization: Bearer {token}\r\n"));
            }
            let body = self.body.map(|body| body.to_string());
            if let Some(body) = &body {
                raw.push_str(&format!(
                    "Content-Type: application/json\r\nContent-Length: {}\r\n",
                    body.len()
                ));
            }
            raw.push_str("\r\n");
            raw.push_str(body.as_deref().unwrap_or_default());
            send(server.port(), raw.as_bytes())
        }
    }

    fn start(db: &Arc<SqliteStore>) -> Arc<ApiServer> {
        ApiServer::start(db.clone()).unwrap()
    }

    fn code(answer: &Answer) -> &str {
        answer.body["error"]["code"].as_str().unwrap_or_default()
    }

    #[test]
    fn the_server_listens_on_loopback_only_and_names_its_address() {
        let (db, ..) = seeded();
        let server = start(&db);
        assert!(server.url().starts_with("http://127.0.0.1:"));
        assert_ne!(server.port(), 0);
        let access = server.issue_token(SessionId::new(), true);
        assert_eq!(access.url, server.url());
        assert_eq!(access.token.len(), 64);
    }

    #[test]
    fn a_call_without_a_valid_token_is_unauthorized() {
        let (db, a, ..) = seeded();
        let server = start(&db);
        let access = server.issue_token(a, true);

        let missing = req("GET", "/v1/decisions", None).go(&server);
        assert_eq!((missing.status, code(&missing)), (401, "unauthorized"));
        assert!(missing.head.contains("WWW-Authenticate: Bearer"));

        let wrong = req("GET", "/v1/decisions", Some(&"0".repeat(64))).go(&server);
        assert_eq!((wrong.status, code(&wrong)), (401, "unauthorized"));
        let short = req("GET", "/v1/decisions", Some("abc")).go(&server);
        assert_eq!(short.status, 401);
        // One character off. The tokens are random hex, so the last one is sometimes already `0`:
        // swap it for something it is not.
        let last = if access.token.ends_with('0') {
            '1'
        } else {
            '0'
        };
        let near = format!("{}{last}", &access.token[..63]);
        assert_ne!(near, access.token);
        assert_eq!(
            req("GET", "/v1/decisions", Some(&near)).go(&server).status,
            401
        );

        let basic = send(
            server.port(),
            format!(
                "GET /v1/decisions HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Basic {}\r\n\r\n",
                server.port(),
                access.token
            )
            .as_bytes(),
        );
        assert_eq!(basic.status, 401);

        let fine = req("GET", "/v1/decisions", Some(&access.token)).go(&server);
        assert_eq!(fine.status, 200);
        assert_eq!(fine.body, json!([]));
        assert!(!fine.head.to_ascii_lowercase().contains("access-control"));
        // Failed attempts are not audited, calls that are known are.
        assert_eq!(db.audit_count(), 1);
    }

    // ---------------------------------------------------------------- the developer's MCP servers

    type FakeCall = (SessionId, String, String, Value, bool);

    /// Stands in for the app's MCP hub: one server, `docs`, with one tool.
    #[derive(Default)]
    struct FakeServers {
        calls: Mutex<Vec<FakeCall>>,
        call_ids: Mutex<Vec<Option<String>>>,
        cancelled: Mutex<Vec<(SessionId, String)>>,
    }

    impl McpServers for FakeServers {
        fn catalog(&self, _session: SessionId) -> Value {
            json!({ "servers": [{ "server": "docs", "status": "running", "tools": [{ "name": "search" }] }] })
        }

        fn tools(
            &self,
            _session: SessionId,
            server: &str,
            _tool: Option<&str>,
        ) -> std::result::Result<Value, String> {
            if server == "docs" {
                Ok(
                    json!({ "server": "docs", "tools": [{ "name": "search", "inputSchema": { "type": "object" } }] }),
                )
            } else {
                Err(format!("there is no MCP server \"{server}\""))
            }
        }

        fn call(
            &self,
            session: SessionId,
            server: &str,
            tool: &str,
            arguments: Value,
            write: bool,
            call_id: Option<&str>,
        ) -> std::result::Result<Value, String> {
            self.call_ids.lock().push(call_id.map(str::to_string));
            self.calls
                .lock()
                .push((session, server.into(), tool.into(), arguments, write));
            Ok(
                json!({ "content": [{ "type": "image", "data": "AAAA", "mimeType": "image/png" }], "isError": false }),
            )
        }

        fn cancel(&self, session: SessionId, call_id: &str) {
            self.cancelled.lock().push((session, call_id.to_string()));
        }

        fn resources(
            &self,
            _session: SessionId,
            server: Option<&str>,
        ) -> std::result::Result<Value, String> {
            Ok(
                json!({ "servers": [{ "server": server.unwrap_or("docs"), "resources": [{ "uri": "mem://a" }] }] }),
            )
        }

        fn read_resource(
            &self,
            _session: SessionId,
            _server: &str,
            uri: &str,
        ) -> std::result::Result<Value, String> {
            Ok(json!({ "content": [{ "type": "text", "text": uri }], "isError": false }))
        }

        fn prompts(
            &self,
            _session: SessionId,
            _server: Option<&str>,
        ) -> std::result::Result<Value, String> {
            Ok(json!({ "servers": [{ "server": "docs", "prompts": [{ "name": "greet" }] }] }))
        }

        fn prompt(
            &self,
            _session: SessionId,
            _server: &str,
            prompt: &str,
            arguments: Value,
        ) -> std::result::Result<Value, String> {
            Ok(
                json!({ "content": [{ "type": "text", "text": format!("{prompt} {arguments}") }], "isError": false }),
            )
        }
    }

    fn gateway(server: &ApiServer, token: &str, method: &str, params: Value) -> Answer {
        req("POST", "/mcp/servers", Some(token))
            .with(json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params }))
            .go(server)
    }

    #[test]
    fn gateway_cancellation_uses_the_rpc_id_and_chat_scope() {
        let (db, chat, ..) = seeded();
        let server = start(&db);
        let servers = Arc::new(FakeServers::default());
        server.set_mcp_servers(servers.clone());
        let token = server.issue_token(chat, true).token;
        gateway(
            &server,
            &token,
            "tools/call",
            json!({
                "name": "call_tool",
                "arguments": { "server": "docs", "tool": "search", "_call_id": "ignored" }
            }),
        );
        let result = req("POST", "/mcp/servers", Some(&token))
            .with(json!({
                "jsonrpc": "2.0",
                "method": "notifications/cancelled",
                "params": { "requestId": 1 }
            }))
            .go(&server);
        assert_eq!(result.status, 202);
        assert_eq!(*servers.call_ids.lock(), vec![Some("1".into())]);
        assert_eq!(*servers.cancelled.lock(), vec![(chat, "1".into())]);
    }

    #[test]
    fn the_gateway_server_lists_and_calls_the_developers_servers_for_the_chat() {
        let (db, a, ..) = seeded();
        let server = start(&db);
        let servers = Arc::new(FakeServers::default());
        server.set_mcp_servers(servers.clone());
        let writer = server.issue_token(a, true).token;
        let reader = server.issue_token(a, false).token;

        let init = gateway(
            &server,
            &writer,
            "initialize",
            json!({ "protocolVersion": "2025-06-18" }),
        );
        assert_eq!(init.body["result"]["serverInfo"]["name"], "ataraxia-mcp");
        assert!(
            init.body["result"]["instructions"]
                .as_str()
                .unwrap()
                .contains("Settings > Skills & MCP")
        );
        let listed = gateway(&server, &writer, "tools/list", json!({}));
        let names: Vec<&str> = listed.body["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|tool| tool["name"].as_str())
            .collect();
        assert_eq!(
            names,
            [
                "list_tools",
                "list_resources",
                "read_resource",
                "list_prompts",
                "get_prompt",
                "call_tool"
            ]
        );
        // The app's own server does not have them.
        let own = rpc(&server, &writer, 1, "tools/list", json!({}));
        assert!(!own.body.to_string().contains("call_tool"));

        let catalog = gateway(
            &server,
            &writer,
            "tools/call",
            json!({ "name": "list_tools", "arguments": {} }),
        );
        assert!(
            catalog.body["result"]["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("\"docs\"")
        );
        let unknown = gateway(
            &server,
            &writer,
            "tools/call",
            json!({ "name": "list_tools", "arguments": { "server": "nope" } }),
        );
        assert_eq!(unknown.body["result"]["isError"], true);

        // The server's own result comes back as it was, a picture included.
        let called = gateway(
            &server,
            &writer,
            "tools/call",
            json!({ "name": "call_tool", "arguments": { "server": "docs", "tool": "search", "arguments": "{\"q\":\"x\"}" } }),
        );
        assert_eq!(called.body["result"]["content"][0]["type"], "image");
        gateway(
            &server,
            &reader,
            "tools/call",
            json!({ "name": "call_tool", "arguments": { "server": "docs", "tool": "search" } }),
        );
        let calls = servers.calls.lock().clone();
        assert_eq!(
            calls[0],
            (a, "docs".into(), "search".into(), json!({ "q": "x" }), true)
        );
        assert_eq!(
            calls[1],
            (a, "docs".into(), "search".into(), json!({}), false)
        );

        // Resources and prompts: what is read comes back as tool content.
        let read = gateway(
            &server,
            &reader,
            "tools/call",
            json!({ "name": "read_resource", "arguments": { "server": "docs", "uri": "mem://a" } }),
        );
        assert_eq!(read.body["result"]["content"][0]["text"], "mem://a");
        let missing = gateway(
            &server,
            &reader,
            "tools/call",
            json!({ "name": "read_resource", "arguments": { "server": "docs" } }),
        );
        assert_eq!(missing.body["result"]["isError"], true);
        assert!(
            missing.body["result"]["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("`uri` is required")
        );
        let prompt = gateway(
            &server,
            &reader,
            "tools/call",
            json!({ "name": "get_prompt", "arguments": { "server": "docs", "prompt": "greet", "arguments": "{\"who\":\"Ana\"}" } }),
        );
        assert_eq!(
            prompt.body["result"]["content"][0]["text"],
            "greet {\"who\":\"Ana\"}"
        );
        let listed = gateway(
            &server,
            &reader,
            "tools/call",
            json!({ "name": "list_prompts", "arguments": {} }),
        );
        assert!(
            listed.body["result"]["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("greet")
        );
        let resources = req("GET", "/v1/mcp/resources?server=docs", Some(&writer)).go(&server);
        assert_eq!(
            resources.body["servers"][0]["resources"][0]["uri"],
            "mem://a"
        );
        let via_http = req("POST", "/v1/mcp/prompt", Some(&writer))
            .with(json!({ "server": "docs", "prompt": "greet" }))
            .go(&server);
        assert_eq!(via_http.body["content"][0]["text"], "greet {}");

        // The same over plain HTTP, for a script.
        let tools = req("GET", "/v1/mcp/tools?server=docs", Some(&writer)).go(&server);
        assert_eq!(tools.status, 200);
        assert_eq!(tools.body["tools"][0]["name"], "search");
        let call = req("POST", "/v1/mcp/call", Some(&writer))
            .with(json!({ "server": "docs", "tool": "search", "arguments": { "q": "y" } }))
            .go(&server);
        assert_eq!(call.status, 200);
        assert_eq!(call.body["content"][0]["type"], "image");
    }

    // ---------------------------------------------------------------- memory over MCP

    /// A chat in a workspace of its own, next to the seeded ones.
    fn chat_in_workspace(
        db: &Arc<SqliteStore>,
        from: SessionId,
        kind: SessionKind,
        workspace: Option<crate::domain::ids::WorkspaceId>,
    ) -> (SessionId, crate::domain::ids::WorkspaceId) {
        let base = db.get_session(from).unwrap().unwrap();
        let workspace = workspace.unwrap_or_else(|| {
            let workspace = crate::domain::Workspace {
                id: crate::domain::ids::WorkspaceId::new(),
                name: "w".into(),
                repository_ids: vec![base.repository_id],
                created_at: base.created_at.clone(),
                updated_at: base.updated_at.clone(),
            };
            db.upsert_workspace(&workspace).unwrap();
            workspace.id
        });
        let chat = ChatSession {
            id: SessionId::new(),
            workspace_id: Some(workspace),
            kind,
            ..base
        };
        db.create_session(&chat).unwrap();
        (chat.id, workspace)
    }

    fn rpc(server: &ApiServer, token: &str, id: u64, method: &str, params: Value) -> Answer {
        req("POST", "/mcp", Some(token))
            .with(json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }))
            .go(server)
    }

    /// Calls a tool and returns what it said, parsed when it was JSON, and whether it failed.
    fn tool_call(server: &ApiServer, token: &str, name: &str, arguments: Value) -> (Value, bool) {
        let answer = rpc(
            server,
            token,
            7,
            "tools/call",
            json!({ "name": name, "arguments": arguments }),
        );
        assert_eq!(answer.status, 200, "{}", answer.head);
        let result = &answer.body["result"];
        let text = result["content"][0]["text"].as_str().unwrap_or_default();
        (
            serde_json::from_str(text).unwrap_or_else(|_| Value::String(text.into())),
            result["isError"] == true,
        )
    }

    /// A workbench that records what the tools asked of it.
    struct FakeBoard {
        calls: Mutex<Vec<(SessionId, String, Value)>>,
        role: Mutex<Option<crate::domain::Role>>,
    }

    impl Workbench for FakeBoard {
        fn available(&self, _session: SessionId) -> bool {
            true
        }

        fn role(&self, _session: SessionId) -> Option<crate::domain::Role> {
            *self.role.lock()
        }

        fn check(&self, session: SessionId, args: &Value) -> Result<Value> {
            self.calls
                .lock()
                .push((session, "check".into(), args.clone()));
            Ok(json!({ "workbench": "Nothing new." }))
        }

        fn post(&self, session: SessionId, args: &Value) -> Result<Value> {
            self.calls
                .lock()
                .push((session, "post".into(), args.clone()));
            if args["kind"] == "claim" {
                return Err(Error::new(
                    ErrorCode::Invalid,
                    "`kind` is decision, question, done or note",
                ));
            }
            Ok(json!({ "posted": true }))
        }

        fn spawn(&self, session: SessionId, args: &Value) -> Result<Value> {
            self.calls
                .lock()
                .push((session, "spawn".into(), args.clone()));
            Ok(json!({ "spawned": args["name"] }))
        }

        fn finish(&self, session: SessionId, args: &Value) -> Result<Value> {
            self.calls
                .lock()
                .push((session, "finish".into(), args.clone()));
            Ok(json!({ "ended": true, "removed": ["money"] }))
        }
    }

    fn fake_board(role: Option<crate::domain::Role>) -> Arc<FakeBoard> {
        Arc::new(FakeBoard {
            calls: Mutex::new(Vec::new()),
            role: Mutex::new(role),
        })
    }

    #[test]
    fn the_workbench_tools_are_offered_to_a_chat_and_a_read_only_one_may_only_read() {
        let (db, a, ..) = seeded();
        let (chat, _) = chat_in_workspace(&db, a, SessionKind::Chat, None);
        let server = start(&db);
        let board = fake_board(None);
        server.set_workbench(board.clone());
        let writer = server.issue_token(chat, true).token;
        let reader = server.issue_token(chat, false).token;
        let names = |token: &str| -> Vec<String> {
            rpc(&server, token, 1, "tools/list", json!({})).body["result"]["tools"]
                .as_array()
                .unwrap()
                .iter()
                .map(|tool| tool["name"].as_str().unwrap().to_string())
                .filter(|name| name.starts_with("workbench_"))
                .collect()
        };
        assert_eq!(
            names(&writer),
            [
                "workbench_check",
                "workbench_post",
                "workbench_spawn",
                "workbench_finish"
            ]
        );
        assert_eq!(names(&reader), ["workbench_check"]);

        let (read, failed) =
            tool_call(&server, &reader, "workbench_check", json!({ "full": true }));
        assert!(!failed);
        assert_eq!(read["workbench"], "Nothing new.");
        for tool in ["workbench_post", "workbench_spawn", "workbench_finish"] {
            let (message, denied) = tool_call(
                &server,
                &reader,
                tool,
                json!({ "kind": "note", "text": "hi", "name": "a", "task": "b" }),
            );
            assert!(denied, "{tool}");
            assert!(message.as_str().unwrap().contains("read-only"), "{tool}");
        }

        // A write goes to the board as the chat of the token, whatever the arguments say.
        let (posted, failed) = tool_call(
            &server,
            &writer,
            "workbench_post",
            json!({ "kind": "decision", "topic": "type:Money", "text": "cents" }),
        );
        assert!(!failed);
        assert_eq!(posted["posted"], true);
        let (spawned, failed) = tool_call(
            &server,
            &writer,
            "workbench_spawn",
            json!({ "name": "money", "task": "make the money type" }),
        );
        assert!(!failed);
        assert_eq!(spawned["spawned"], "money");
        let (finished, failed) = tool_call(&server, &writer, "workbench_finish", json!({}));
        assert!(!failed);
        assert_eq!(finished["removed"], json!(["money"]));
        // What the board refuses comes back as a reason the agent can act on.
        let (reason, failed) = tool_call(
            &server,
            &writer,
            "workbench_post",
            json!({ "kind": "claim" }),
        );
        assert!(failed);
        assert!(
            reason
                .as_str()
                .unwrap()
                .contains("decision, question, done or note")
        );

        let calls = board.calls.lock();
        assert_eq!(calls.len(), 5);
        assert!(calls.iter().all(|(session, ..)| *session == chat));
        assert_eq!(calls[1].2["topic"], "type:Money");
        // Every call is in the audit trail, the writes marked as such.
        assert_eq!(db.audit_count(), 8);
    }

    /// A set of subagents that records what the tools asked of it.
    struct FakeSubagents {
        calls: Mutex<Vec<(SessionId, String, Value)>>,
        /// Whether a chat may call on subagents (a subagent itself may not).
        allowed: Mutex<bool>,
    }

    impl Subagents for FakeSubagents {
        fn available(&self, _session: SessionId) -> bool {
            *self.allowed.lock()
        }

        fn harnesses(&self, session: SessionId) -> Result<Value> {
            self.calls
                .lock()
                .push((session, "harnesses".into(), Value::Null));
            Ok(json!({ "harnesses": [{ "harness": "codex", "available": true }] }))
        }

        fn run(&self, session: SessionId, args: &Value) -> Result<Value> {
            self.calls
                .lock()
                .push((session, "run".into(), args.clone()));
            if args["harness"] == "nope" {
                return Err(Error::new(
                    ErrorCode::Invalid,
                    "there is no harness \"nope\"",
                ));
            }
            Ok(json!({ "id": "child-1", "status": "done", "answer": "found it" }))
        }

        fn check(&self, session: SessionId, args: &Value) -> Result<Value> {
            self.calls
                .lock()
                .push((session, "check".into(), args.clone()));
            Ok(json!({ "subagents": [] }))
        }

        fn message(&self, session: SessionId, args: &Value) -> Result<Value> {
            self.calls
                .lock()
                .push((session, "message".into(), args.clone()));
            Ok(json!({ "status": "done" }))
        }

        fn stop(&self, session: SessionId, args: &Value) -> Result<Value> {
            self.calls
                .lock()
                .push((session, "stop".into(), args.clone()));
            Ok(json!({ "status": "stopped" }))
        }
    }

    fn fake_subagents(allowed: bool) -> Arc<FakeSubagents> {
        Arc::new(FakeSubagents {
            calls: Mutex::new(Vec::new()),
            allowed: Mutex::new(allowed),
        })
    }

    fn subagent_tool_names(server: &ApiServer, token: &str) -> Vec<String> {
        rpc(server, token, 1, "tools/list", json!({})).body["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|tool| tool["name"].as_str().unwrap().to_string())
            .filter(|name| name.starts_with("subagent_"))
            .collect()
    }

    #[test]
    fn the_subagent_tools_are_offered_to_a_chat_and_a_read_only_one_may_only_look() {
        let (db, a, ..) = seeded();
        let (chat, _) = chat_in_workspace(&db, a, SessionKind::Chat, None);
        let server = start(&db);
        let fake = fake_subagents(true);
        server.set_subagents(fake.clone());
        let writer = server.issue_token(chat, true).token;
        let reader = server.issue_token(chat, false).token;
        assert_eq!(
            subagent_tool_names(&server, &writer),
            [
                "subagent_harnesses",
                "subagent_run",
                "subagent_check",
                "subagent_message",
                "subagent_stop"
            ]
        );
        assert_eq!(
            subagent_tool_names(&server, &reader),
            ["subagent_harnesses", "subagent_check"]
        );

        // A read-only token can look, and is refused what starts, asks or stops one.
        let (listed, failed) = tool_call(&server, &reader, "subagent_harnesses", json!({}));
        assert!(!failed);
        assert_eq!(listed["harnesses"][0]["harness"], "codex");
        assert!(
            !tool_call(
                &server,
                &reader,
                "subagent_check",
                json!({ "id": "child-1" })
            )
            .1
        );
        for tool in ["subagent_run", "subagent_message", "subagent_stop"] {
            let (reason, failed) = tool_call(
                &server,
                &reader,
                tool,
                json!({ "harness": "codex", "task": "x", "id": "child-1", "text": "y" }),
            );
            assert!(failed, "{tool} was allowed to a read-only token: {reason}");
        }
        assert_eq!(
            fake.calls.lock().len(),
            2,
            "what was refused reached the subagents"
        );

        // A writer's calls reach them with its own chat as the caller.
        let (run, failed) = tool_call(
            &server,
            &writer,
            "subagent_run",
            json!({ "harness": "codex", "task": "look", "mode": "edit" }),
        );
        assert!(!failed);
        assert_eq!(run["answer"], "found it");
        assert!(
            !tool_call(
                &server,
                &writer,
                "subagent_message",
                json!({ "id": "child-1", "text": "more" })
            )
            .1
        );
        assert!(
            !tool_call(
                &server,
                &writer,
                "subagent_stop",
                json!({ "id": "child-1" })
            )
            .1
        );
        let calls = fake.calls.lock();
        assert!(calls.iter().all(|(session, ..)| *session == chat));
        let run_call = calls.iter().find(|(_, name, _)| name == "run").unwrap();
        assert_eq!(run_call.2["mode"], "edit");
        // What it refuses comes back as a reason the agent can act on.
        drop(calls);
        let (reason, failed) = tool_call(
            &server,
            &writer,
            "subagent_run",
            json!({ "harness": "nope", "task": "x" }),
        );
        assert!(failed);
        assert!(reason.as_str().unwrap().contains("no harness \"nope\""));
        // Every call is in the audit trail.
        assert!(db.audit_count() >= 8);
    }

    #[test]
    fn a_subagent_is_offered_none_of_the_subagent_tools_and_cannot_call_them() {
        let (db, a, ..) = seeded();
        let (chat, _) = chat_in_workspace(&db, a, SessionKind::Chat, None);
        let server = start(&db);
        let fake = fake_subagents(false);
        server.set_subagents(fake.clone());
        let token = server.issue_token(chat, true).token;
        assert!(subagent_tool_names(&server, &token).is_empty());
        let (reason, failed) = tool_call(
            &server,
            &token,
            "subagent_run",
            json!({ "harness": "codex", "task": "x" }),
        );
        assert!(failed);
        assert!(
            reason.as_str().unwrap().contains("not available"),
            "{reason}"
        );
        assert!(fake.calls.lock().is_empty());
    }

    #[test]
    fn with_no_subagents_behind_the_server_none_of_the_tools_are_offered() {
        let (db, a, ..) = seeded();
        let (chat, _) = chat_in_workspace(&db, a, SessionKind::Chat, None);
        let server = start(&db);
        let token = server.issue_token(chat, true).token;
        assert!(subagent_tool_names(&server, &token).is_empty());
        let (reason, failed) = tool_call(&server, &token, "subagent_check", json!({}));
        assert!(failed);
        assert!(reason.as_str().unwrap().contains("not available"));
    }

    #[test]
    fn the_agent_is_told_how_to_call_on_subagents_only_when_it_can_start_them() {
        let (db, a, ..) = seeded();
        let (chat, _) = chat_in_workspace(&db, a, SessionKind::Chat, None);
        let server = start(&db);
        let fake = fake_subagents(true);
        server.set_subagents(fake.clone());
        let told = |token: &str| -> String {
            rpc(
                &server,
                token,
                1,
                "initialize",
                json!({ "protocolVersion": "2025-06-18" }),
            )
            .body["result"]["instructions"]
                .as_str()
                .unwrap_or_default()
                .to_string()
        };
        let writer = told(&server.issue_token(chat, true).token);
        assert!(
            writer.contains("subagent_run") && writer.contains("wait_seconds"),
            "{writer}"
        );
        assert!(writer.contains("cannot talk to the developer or start subagents of its own"));
        assert!(writer.contains("at most 4"));
        // A read-only chat cannot start one, so it is not told how.
        assert!(!told(&server.issue_token(chat, false).token).contains("subagent_run"));
        *fake.allowed.lock() = false;
        assert!(!told(&server.issue_token(chat, true).token).contains("subagent_run"));
    }

    #[test]
    fn the_run_is_explained_to_the_agent_by_its_role_and_only_once_its_chat_is_on_one() {
        let (db, a, ..) = seeded();
        let (chat, _) = chat_in_workspace(&db, a, SessionKind::Chat, None);
        let server = start(&db);
        let board = fake_board(None);
        server.set_workbench(board.clone());
        let token = server.issue_token(chat, true).token;
        let told = |token: &str| -> String {
            rpc(
                &server,
                token,
                1,
                "initialize",
                json!({ "protocolVersion": "2025-06-18" }),
            )
            .body["result"]["instructions"]
                .as_str()
                .unwrap_or_default()
                .to_string()
        };
        assert!(!told(&token).contains("multitask"));
        *board.role.lock() = Some(crate::domain::Role::Manager);
        let manager = told(&token);
        assert!(
            manager.contains("manager of a multitask run") && manager.contains("workbench_spawn")
        );
        assert!(!manager.contains("worker of a multitask run"));
        *board.role.lock() = Some(crate::domain::Role::Worker);
        let worker = told(&token);
        assert!(
            worker.contains("worker of a multitask run")
                && worker.contains("The first decision on a topic stands")
        );
        assert!(!worker.contains("workbench_spawn"));
    }

    #[test]
    fn a_chat_with_no_workbench_behind_the_server_is_offered_none_of_its_tools() {
        let (db, a, ..) = seeded();
        let (chat, _) = chat_in_workspace(&db, a, SessionKind::Chat, None);
        let server = start(&db);
        let token = server.issue_token(chat, true).token;
        let listed = rpc(&server, &token, 1, "tools/list", json!({}));
        assert!(
            listed.body["result"]["tools"]
                .as_array()
                .unwrap()
                .iter()
                .all(|tool| !tool["name"].as_str().unwrap().starts_with("workbench_"))
        );
        let (message, failed) = tool_call(&server, &token, "workbench_check", json!({}));
        assert!(failed);
        assert!(message.as_str().unwrap().contains("not available"));
    }

    /// A browser that answers a snapshot with text and a screenshot with a picture.
    struct FakeBrowser(Mutex<Vec<(SessionId, String)>>);

    impl Browsing for FakeBrowser {
        fn tools(&self) -> Vec<Value> {
            crate::app::browser_tools::browser_tools()
        }

        fn call(
            &self,
            session: SessionId,
            name: &str,
            _args: &Value,
        ) -> Option<crate::app::browser_tools::ToolReply> {
            use crate::app::browser_tools::{Content, ToolReply};
            if !crate::app::browser_tools::is_browser_tool(name) {
                return None;
            }
            self.0.lock().push((session, name.to_string()));
            Some(match name {
                "browser_screenshot" => ToolReply {
                    content: vec![
                        Content::Image {
                            data: "iVBORw0KGgo=".into(),
                            mime: "image/png".into(),
                        },
                        Content::Text("tab 1 1280x800px".into()),
                    ],
                    is_error: false,
                },
                "browser_eval" => ToolReply::error("the page did not answer"),
                _ => ToolReply::text("Page \"A\" https://a.test/\n[e1] button \"Go\""),
            })
        }
    }

    #[test]
    fn the_browser_tools_are_listed_for_a_chat_that_may_write_and_answer_with_text_or_a_picture() {
        let (db, a, ..) = seeded();
        let server = start(&db);
        let browser = Arc::new(FakeBrowser(Mutex::new(Vec::new())));
        server.set_browser(browser.clone());
        let write = server.issue_token(a, true).token;
        let read_only = server.issue_token(a, false).token;
        let names = |token: &str| -> Vec<String> {
            let answer = rpc(&server, token, 1, "tools/list", json!({}));
            answer.body["result"]["tools"]
                .as_array()
                .unwrap()
                .iter()
                .map(|tool| tool["name"].as_str().unwrap().to_string())
                .collect()
        };
        for wanted in [
            "browser_tabs",
            "browser_snapshot",
            "browser_act",
            "browser_screenshot",
            "browser_eval",
            "browser_console",
            "browser_network",
            "browser_inspect",
        ] {
            assert!(names(&write).iter().any(|name| name == wanted), "{wanted}");
            // A read-only session (a BTW question) has no browser at all.
            assert!(
                !names(&read_only).iter().any(|name| name == wanted),
                "{wanted}"
            );
        }
        let init = rpc(&server, &write, 2, "initialize", json!({}));
        assert!(
            init.body["result"]["instructions"]
                .as_str()
                .unwrap()
                .contains("browser_snapshot")
        );
        let init = rpc(&server, &read_only, 2, "initialize", json!({}));
        assert!(
            !init.body["result"]["instructions"]
                .as_str()
                .unwrap_or("")
                .contains("browser_snapshot")
        );

        let (text, failed) = tool_call(&server, &write, "browser_snapshot", json!({}));
        assert!(!failed);
        assert!(text.as_str().unwrap().contains("[e1] button \"Go\""));
        let picture = rpc(
            &server,
            &write,
            3,
            "tools/call",
            json!({"name": "browser_screenshot", "arguments": {}}),
        );
        let content = picture.body["result"]["content"].as_array().unwrap();
        assert_eq!(
            content[0],
            json!({"type": "image", "data": "iVBORw0KGgo=", "mimeType": "image/png"})
        );
        assert_eq!(content[1]["type"], "text");
        let (message, failed) =
            tool_call(&server, &write, "browser_eval", json!({"expression": "1"}));
        assert!(failed && message == Value::String("the page did not answer".into()));
        // Every call is made for the chat the token belongs to.
        assert!(browser.0.lock().iter().all(|(session, _)| *session == a));
        assert_eq!(browser.0.lock().len(), 3);

        // A read-only token is refused, and the browser never hears of it.
        let (message, failed) = tool_call(&server, &read_only, "browser_snapshot", json!({}));
        assert!(
            failed && message.as_str().unwrap().contains("read-only"),
            "{message}"
        );
        assert_eq!(browser.0.lock().len(), 3);
    }

    #[test]
    fn without_a_browser_the_tools_are_not_offered_and_a_call_is_refused() {
        let (db, a, ..) = seeded();
        let server = start(&db);
        let write = server.issue_token(a, true).token;
        let answer = rpc(&server, &write, 1, "tools/list", json!({}));
        let listed = answer.body["result"]["tools"].as_array().unwrap();
        assert!(
            !listed
                .iter()
                .any(|tool| tool["name"].as_str().unwrap().starts_with("browser_"))
        );
        let (message, failed) = tool_call(&server, &write, "browser_tabs", json!({}));
        assert!(failed && message.as_str().unwrap().contains("not available"));
    }

    #[test]
    fn cursor_can_ask_through_mcp_and_http_and_receive_the_chat_answer() {
        use crate::adapters::agents::{AgentHost, CursorBackend};
        use crate::domain::{AgentEvent, PermissionDecision};

        struct Events(std::sync::mpsc::Sender<AgentEvent>);
        impl crate::ports::EventSink for Events {
            fn emit_agent(&self, event: AgentEvent) {
                let _ = self.0.send(event);
            }
        }

        let cwd = tempfile::tempdir().unwrap();
        let (db, chat, other, _) = seeded_at(cwd.path().to_owned());
        for kind in crate::domain::ContextKind::ALL {
            crate::app::memory_context::set_enabled(db.as_ref(), kind, false).unwrap();
        }
        let server = start(&db);
        let (send, events) = std::sync::mpsc::channel();
        let backend = CursorBackend::with_command(
            "python3".into(),
            vec![
                concat!(
                    env!("CARGO_MANIFEST_DIR"),
                    "/tests/fixtures/mock_cursor_agent.py"
                )
                .into(),
            ],
        );
        let host = Arc::new(
            AgentHost::new(db.clone(), Arc::new(Events(send)))
                .with_api(server.clone())
                .with_backend(ProviderKind::Cursor, Arc::new(backend)),
        );
        let runtime: Arc<dyn AgentRuntime> = host.clone();
        server.set_runtime(&runtime);
        let mut session = db.get_session(chat).unwrap().unwrap();
        session.provider = ProviderKind::Cursor;
        host.start_session(&session).unwrap();

        for (prompt, answer) in [("ask-mcp", Some("SQLite")), ("ask-http", None)] {
            let turn = host.prompt(&chat, prompt).unwrap();
            let request_id = loop {
                let event = events.recv_timeout(Duration::from_secs(5)).unwrap();
                if let AgentEvent::Permission {
                    session_id,
                    turn_id,
                    request_id,
                    questions,
                    ..
                } = event
                {
                    assert_eq!((session_id, turn_id), (chat, turn));
                    assert_eq!(questions[0].question, "Which database?");
                    assert!(questions[0].options.is_empty());
                    break request_id;
                }
            };
            assert_eq!(
                host.status(&chat).unwrap(),
                SessionStatus::WaitingPermission
            );
            assert!(
                host.resolve_permission(
                    &other,
                    PermissionDecision {
                        request_id,
                        allow: false,
                        remember: false,
                        answers: Default::default(),
                    }
                )
                .is_err()
            );
            host.resolve_permission(
                &chat,
                PermissionDecision {
                    request_id,
                    allow: answer.is_some(),
                    remember: false,
                    answers: answer
                        .into_iter()
                        .map(|text| ("Which database?".into(), text.into()))
                        .collect(),
                },
            )
            .unwrap();
            let mut seen = String::new();
            loop {
                match events.recv_timeout(Duration::from_secs(5)).unwrap() {
                    AgentEvent::Delta {
                        turn_id,
                        role: crate::domain::ChatRole::Assistant,
                        text,
                        ..
                    } if turn_id == turn => seen.push_str(&text),
                    AgentEvent::TurnDone { turn_id, ok, .. } if turn_id == turn => {
                        assert!(ok);
                        break;
                    }
                    _ => {}
                }
            }
            assert_eq!(seen, format!("answer: {}", answer.unwrap_or("None")));
            assert!(host.snapshot(&chat).unwrap().pending_permission.is_none());
        }
        host.shutdown_all();
    }

    #[test]
    fn the_code_graph_uses_the_current_worktree_even_when_memory_is_off() {
        use crate::adapters::{
            agents::AgentHost, fs::StdFs, git::GitCli, syntax::TreeSitterSyntax,
        };
        use crate::app::Engine;

        struct Silent;
        impl crate::ports::EventSink for Silent {
            fn emit_agent(&self, _: crate::domain::AgentEvent) {}
        }

        let repo = repo_with_a_file();
        let (db, chat, other, _) = seeded_at(repo.clone());
        crate::app::memory::set_enabled(db.as_ref(), false).unwrap();
        let host = AgentHost::new(db.clone(), Arc::new(Silent));
        let engine = Engine::new(
            Arc::new(GitCli),
            Arc::new(StdFs),
            Arc::new(TreeSitterSyntax),
            db.clone(),
            Arc::new(host),
            Arc::new(Heard::default()),
        );
        let server = start(&db);
        server.set_code_graph(engine);
        let token = server.issue_token(chat, false).token;
        let tools = rpc(&server, &token, 1, "tools/list", json!({}));
        assert_eq!(tools.body["result"]["tools"][0]["name"], "code_graph");
        assert_eq!(
            tools.body["result"]["tools"][0]["annotations"]["readOnlyHint"],
            true
        );
        let hello = rpc(&server, &token, 2, "initialize", json!({}));
        assert!(
            hello.body["result"]["instructions"]
                .as_str()
                .unwrap()
                .contains("`code_graph` MCP tool before grep")
        );

        std::fs::write(
            repo.join("new.ts"),
            "import { go } from './a';\nexport function run() { go(); } function other() {}",
        )
        .unwrap();
        std::fs::write(repo.join(".gitignore"), "ignored.ts\n").unwrap();
        std::fs::write(repo.join("ignored.ts"), "function go() {}").unwrap();
        let (page, failed) = tool_call(
            &server,
            &token,
            "code_graph",
            json!({ "query": "go", "limit": 1 }),
        );
        assert!(!failed, "{page}");
        assert_eq!(page["total"], 2);
        assert_eq!(page["matches"][0]["path"], "a.py");
        let (page, failed) = tool_call(
            &server,
            &token,
            "code_graph",
            json!({ "query": "go", "offset": page["next_offset"] }),
        );
        assert!(!failed, "{page}");
        let call = &page["matches"][0];
        assert_eq!(call["target"], "go");
        assert_eq!(call["from"], "run");
        assert_eq!(call["path"], "new.ts");
        assert_eq!(call["line"], 2);

        let (page, failed) = tool_call(
            &server,
            &token,
            "code_graph",
            json!({ "path": "new.ts", "kind": "import" }),
        );
        assert!(!failed, "{page}");
        assert_eq!(page["matches"][0]["target"], "./a");
        std::fs::write(repo.join("new.ts"), "function run() { stop(); }").unwrap();
        let (page, failed) = tool_call(
            &server,
            &token,
            "code_graph",
            json!({ "query": "go", "kind": "call" }),
        );
        assert!(!failed, "{page}");
        assert_eq!(page["total"], 0);

        let secondary = repo_with_a_file();
        let primary_worktree = db.get_session(chat).unwrap().unwrap().worktree_id;
        let mut worktree = db.get_worktree(primary_worktree).unwrap().unwrap();
        let mut repository = db.get_repository(worktree.repository_id).unwrap().unwrap();
        repository.id = RepositoryId::new();
        repository.root = secondary.clone();
        repository.name = "secondary".into();
        db.upsert_repository(&repository).unwrap();
        worktree.id = WorktreeId::new();
        worktree.repository_id = repository.id;
        worktree.path = secondary.clone();
        db.upsert_worktree(&worktree).unwrap();
        db.set_session_worktrees(chat, &[worktree.id]).unwrap();
        let (page, failed) = tool_call(
            &server,
            &token,
            "code_graph",
            json!({ "path": "secondary" }),
        );
        assert!(!failed, "{page}");
        assert_eq!(page["matches"][0]["path"], "secondary/a.py");
        let other_token = server.issue_token(other, false).token;
        let (page, failed) = tool_call(
            &server,
            &other_token,
            "code_graph",
            json!({ "path": "secondary" }),
        );
        assert!(!failed, "{page}");
        assert_eq!(page["total"], 0);
        std::fs::remove_dir_all(repo).unwrap();
        std::fs::remove_dir_all(secondary).unwrap();
    }

    #[test]
    fn the_mcp_endpoint_speaks_the_handshake_and_lists_the_memory_tools() {
        let (db, a, ..) = seeded();
        let server = start(&db);
        let token = server.issue_token(a, true).token;
        let hello = rpc(
            &server,
            &token,
            1,
            "initialize",
            json!({
                "protocolVersion": "2025-03-26",
                "capabilities": {},
                "clientInfo": { "name": "test", "version": "1" }
            }),
        );
        assert_eq!(hello.status, 200);
        assert_eq!(hello.body["id"], 1);
        assert_eq!(hello.body["result"]["protocolVersion"], "2025-03-26");
        assert_eq!(hello.body["result"]["serverInfo"]["name"], "ataraxia");
        assert!(
            hello.body["result"]["instructions"]
                .as_str()
                .unwrap()
                .contains("memory_search")
        );
        // A notification gets no body at all.
        let note = req("POST", "/mcp", Some(&token))
            .with(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }))
            .go(&server);
        assert_eq!(note.status, 202);
        let listed = rpc(&server, &token, 2, "tools/list", json!({}));
        let names: Vec<&str> = listed.body["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|tool| tool["name"].as_str().unwrap())
            .collect();
        for wanted in [
            "memory_search",
            "memory_get",
            "memory_create",
            "memory_update",
            "memory_delete",
            "memory_link",
            "memory_unlink",
            "memory_merge",
        ] {
            assert!(names.contains(&wanted), "{wanted}");
        }
        let unknown = rpc(&server, &token, 3, "nope/nothing", json!({}));
        assert_eq!(unknown.body["error"]["code"], -32601);
        assert_eq!(
            rpc(&server, &token, 4, "ping", json!({})).body["result"],
            json!({})
        );
        // It needs the token like every other route, takes only POST, and says so.
        assert_eq!(
            req("POST", "/mcp", None).with(json!({})).go(&server).status,
            401
        );
        let get = req("GET", "/mcp", Some(&token)).go(&server);
        assert_eq!(get.status, 405);
        assert!(get.head.contains("Allow: POST"));
        let junk = req("POST", "/mcp", Some(&token))
            .with(json!("text"))
            .go(&server);
        assert_eq!(junk.body["error"]["code"], -32600);
    }

    #[test]
    fn agy_approves_workspace_memory_and_refuses_external_calls_through_both_transports() {
        use crate::evaluator::action::Action;
        #[derive(Default)]
        struct Reviewer(Mutex<Vec<Action>>);
        impl crate::ports::PermissionReviewer for Reviewer {
            fn review(&self, _: SessionId, _: &str) -> bool {
                panic!("expected contextual review");
            }
            fn review_action(
                &self,
                _: SessionId,
                action: &Action,
                _: Option<&std::path::Path>,
            ) -> std::result::Result<(), String> {
                self.0.lock().push(action.clone());
                Err("outside the approved scope".into())
            }
        }
        let (db, other, ..) = seeded();
        let (chat, _) = chat_in_workspace(&db, other, SessionKind::Chat, None);
        db.update_session_provider(chat, ProviderKind::Antigravity, "2026-12-13T00:00:00Z")
            .unwrap();
        let reviewer = Arc::new(Reviewer::default());
        let server = start(&db);
        server.set_reviewer(reviewer.clone());
        let hub = Arc::new(FakeServers::default());
        server.set_mcp_servers(hub.clone());
        let token = server.issue_token(chat, true).token;
        let (created, failed) = tool_call(
            &server,
            &token,
            "memory_create",
            json!({
                "kind": "working", "title": "Scoped test note", "body": "A new workspace note.",
                "source": "observed"
            }),
        );
        assert!(!failed);
        let (_, failed) = tool_call(
            &server,
            &token,
            "memory_update",
            json!({ "id": created["id"], "body": "Updated note." }),
        );
        assert!(!failed);
        let (_, failed) = tool_call(
            &server,
            &token,
            "memory_context_put",
            json!({ "kind": "user", "body": "Concise answers.", "base_version": 0 }),
        );
        assert!(!failed);
        let (result, failed) = tool_call(
            &server,
            &token,
            "memory_search",
            json!({"query": "Scoped test"}),
        );
        assert!(!failed);
        assert_eq!(result["count"], 1);
        assert!(reviewer.0.lock().is_empty());

        let args = json!({"server":"docs","tool":"search","arguments":{"query":"test"}});
        let response = gateway(
            &server,
            &token,
            "tools/call",
            json!({"name":"call_tool","arguments":args}),
        );
        assert_eq!(response.body["result"]["isError"], true);
        let refused_text = response.body["result"]["content"][0]["text"]
            .as_str()
            .unwrap_or_default();
        assert!(refused_text.contains("outside the approved scope"));
        assert!(refused_text.contains(crate::evaluator::REFUSAL_GUIDANCE));
        assert!(!refused_text.contains("stop and"));
        let response = req("POST", "/v1/mcp/call", Some(&token))
            .with(args.clone())
            .go(&server);
        assert_eq!(response.status, 403);
        assert!(
            response
                .body
                .to_string()
                .contains(crate::evaluator::REFUSAL_GUIDANCE)
        );
        assert!(hub.calls.lock().is_empty());
        let calls = reviewer.0.lock();
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0], calls[1]);
        assert_eq!(calls[0].tool, "mcp__docs__search");
        assert_eq!(calls[0].input, args["arguments"]);
        drop(calls);

        let other_token = server.issue_token(other, true).token;
        let response = req("POST", "/v1/mcp/call", Some(&other_token))
            .with(args)
            .go(&server);
        assert_eq!(response.status, 200);
        assert_eq!(hub.calls.lock().len(), 1);
        assert_eq!(reviewer.0.lock().len(), 2);
    }

    #[test]
    fn an_agent_remembers_finds_links_and_settles_a_conflict_through_the_tools() {
        let (db, a, ..) = seeded();
        let (chat, workspace) = chat_in_workspace(&db, a, SessionKind::Chat, None);
        let server = start(&db);
        let token = server.issue_token(chat, true).token;

        let (first, failed) = tool_call(
            &server,
            &token,
            "memory_create",
            json!({
                "kind": "semantic",
                "title": "Tokens are hashed with SHA-256",
                "body": "Not a slow hash: they are random, so there is nothing to brute force.",
                "source": "observed",
                "tags": ["auth"]
            }),
        );
        assert!(!failed, "{first}");
        let first_id = first["id"].as_str().unwrap().to_string();
        let stored = db.memory_get(&first_id).unwrap().unwrap();
        assert_eq!(stored.workspace_id, Some(workspace));
        assert_eq!(stored.author, crate::domain::MemoryAuthor::Agent);

        // A second one that says nearly the same comes back with a warning, and a link.
        let (second, _) = tool_call(
            &server,
            &token,
            "memory_create",
            json!({
                "kind": "semantic",
                "title": "Hash tokens with SHA-256, not bcrypt",
                "body": "Slow hashes are for passwords.",
                "source": "inferred",
                "links": [{ "id": first_id, "relation": "contradicts" }]
            }),
        );
        assert_eq!(second["similar"][0]["id"], first_id.as_str());
        let second_id = second["id"].as_str().unwrap().to_string();

        let (found, _) = tool_call(
            &server,
            &token,
            "memory_search",
            json!({ "query": "sha-256 tokens" }),
        );
        assert_eq!(found["count"], 2);
        let top = &found["memories"][0];
        assert_eq!(top["links"][0]["relation"], "contradicts");
        assert_eq!(top["scope"], "workspace");

        // The developer said which is right; the agent folds one into the other.
        let (merged, failed) = tool_call(
            &server,
            &token,
            "memory_merge",
            json!({
                "into": first_id,
                "absorb": [second_id],
                "body": "Tokens are random, so a fast hash is enough; slow hashes are for passwords."
            }),
        );
        assert!(!failed, "{merged}");
        let (after, _) = tool_call(
            &server,
            &token,
            "memory_search",
            json!({ "query": "tokens" }),
        );
        assert_eq!(after["count"], 1);
        assert!(
            after["memories"][0]["body"]
                .as_str()
                .unwrap()
                .contains("slow hashes are for passwords")
        );
        let (gone, failed) = tool_call(&server, &token, "memory_get", json!({ "id": second_id }));
        assert!(failed);
        assert!(gone.as_str().unwrap().contains("no memory"));

        let (_, failed) = tool_call(&server, &token, "memory_delete", json!({ "id": first_id }));
        assert!(!failed);
        assert!(db.memories_all().unwrap().is_empty());
        // Each call is in the audit trail.
        assert!(db.audit_count() >= 6);
    }

    #[test]
    fn the_tools_keep_to_the_workspace_the_global_rule_and_the_read_only_sessions() {
        let (db, a, ..) = seeded();
        let (chat, workspace) = chat_in_workspace(&db, a, SessionKind::Chat, None);
        let (other_chat, _) = chat_in_workspace(&db, a, SessionKind::Chat, None);
        let (btw, _) = chat_in_workspace(&db, a, SessionKind::Btw, Some(workspace));
        let server = start(&db);
        let writer = server.issue_token(chat, true).token;
        let stranger = server.issue_token(other_chat, true).token;
        let reader = server.issue_token(btw, false).token;

        let (made, _) = tool_call(
            &server,
            &writer,
            "memory_create",
            json!({
                "kind": "procedural", "title": "Run the linter first", "body": "pnpm lint before commit", "source": "observed"
            }),
        );
        let id = made["id"].as_str().unwrap();
        // Another workspace does not see it, and cannot touch it.
        let (none, _) = tool_call(
            &server,
            &stranger,
            "memory_search",
            json!({ "query": "linter" }),
        );
        assert_eq!(none["count"], 0);
        let (_, denied) = tool_call(&server, &stranger, "memory_delete", json!({ "id": id }));
        assert!(denied);
        // Global is for the developer's own words only.
        let (message, denied) = tool_call(
            &server,
            &writer,
            "memory_create",
            json!({
                "kind": "semantic", "title": "Likes tabs", "body": "guess", "source": "inferred", "scope": "global"
            }),
        );
        assert!(denied, "{message}");
        let (_, ok) = tool_call(
            &server,
            &writer,
            "memory_create",
            json!({
                "kind": "semantic", "title": "Answers in Portuguese", "body": "said so", "source": "user", "scope": "global"
            }),
        );
        assert!(!ok);
        let (everywhere, _) = tool_call(
            &server,
            &stranger,
            "memory_search",
            json!({ "query": "portuguese" }),
        );
        assert_eq!(
            everywhere["count"], 1,
            "a global memory is seen from every workspace"
        );
        // A read-only session reads and cannot write.
        let (seen, _) = tool_call(
            &server,
            &reader,
            "memory_search",
            json!({ "query": "linter" }),
        );
        assert_eq!(seen["count"], 1);
        let (message, denied) = tool_call(&server, &reader, "memory_delete", json!({ "id": id }));
        assert!(denied);
        assert!(message.as_str().unwrap().contains("read-only"));
        // A credential is refused with a reason the model can act on.
        let (message, denied) = tool_call(
            &server,
            &writer,
            "memory_create",
            json!({
                "kind": "semantic", "title": "Deploy key", "body": "use ghp_abcdefghijklmnopqrstuvwxyz0123456789", "source": "observed"
            }),
        );
        assert!(denied);
        assert!(message.as_str().unwrap().contains("never hold secrets"));
        // Switched off, no memory tool is offered and nothing is written. The chat is in a
        // workspace, so it still has the tools to read the workspace's other chats.
        crate::app::memory::set_enabled(db.as_ref(), false).unwrap();
        let listed = rpc(&server, &writer, 9, "tools/list", json!({}));
        let names: Vec<&str> = listed.body["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|tool| tool["name"].as_str().unwrap())
            .collect();
        assert!(
            names.iter().all(|name| name.starts_with("chats_")),
            "{names:?}"
        );
        assert_eq!(names.len(), 3);
        let (message, denied) = tool_call(&server, &writer, "memory_search", json!({}));
        assert!(denied);
        assert!(message.as_str().unwrap().contains("switched off"));
    }

    #[test]
    fn a_chat_in_a_workspace_is_offered_the_tools_to_read_the_other_chats() {
        let (db, a, ..) = seeded();
        let (chat, workspace) = chat_in_workspace(&db, a, SessionKind::Chat, None);
        let (sibling, _) = chat_in_workspace(&db, a, SessionKind::Chat, Some(workspace));
        let (stranger, _) = chat_in_workspace(&db, a, SessionKind::Chat, None);
        let server = start(&db);
        let reader = server.issue_token(chat, false).token;
        let outside = server.issue_token(stranger, false).token;
        let names = |token: &str| -> Vec<String> {
            rpc(&server, token, 1, "tools/list", json!({})).body["result"]["tools"]
                .as_array()
                .unwrap()
                .iter()
                .map(|tool| tool["name"].as_str().unwrap().to_string())
                .collect()
        };
        for wanted in ["chats_list", "chats_search", "chats_read"] {
            assert!(names(&reader).iter().any(|name| name == wanted), "{wanted}");
        }
        // Reading is read-only, so a read-only token has them too, and they appear in the
        // instructions given when the connection opens.
        let hello = rpc(&server, &reader, 2, "initialize", json!({}));
        assert!(
            hello.body["result"]["instructions"]
                .as_str()
                .unwrap()
                .contains("chats_search")
        );
        let (listed, failed) = tool_call(&server, &reader, "chats_list", json!({}));
        assert!(!failed, "{listed}");
        assert_eq!(listed["chats"][0]["id"], sibling.0.to_string());
        // The other workspace's chat is not in it, and sees only its own workspace.
        assert_eq!(listed["total"], 1);
        let (_, failed) = tool_call(
            &server,
            &outside,
            "chats_read",
            json!({ "chat": sibling.0.to_string() }),
        );
        assert!(failed);
    }

    #[test]
    fn the_host_header_must_be_ours() {
        let (db, a, ..) = seeded();
        let server = start(&db);
        let access = server.issue_token(a, true);
        let token = Some(access.token.as_str());
        let port = server.port();
        for host in [
            "evil.example".to_string(),
            "evil.example:80".to_string(),
            format!("127.0.0.1:{}", port + 1),
            "127.0.0.1".to_string(),
        ] {
            let answer = req("GET", "/v1/decisions", token).host(&host).go(&server);
            assert_eq!((answer.status, code(&answer)), (403, "forbidden"), "{host}");
        }
        let none = send(
            port,
            format!(
                "GET /v1/decisions HTTP/1.1\r\nAuthorization: Bearer {}\r\n\r\n",
                access.token
            )
            .as_bytes(),
        );
        assert_eq!(none.status, 403);
        for host in [format!("localhost:{port}"), format!("LocalHost:{port}")] {
            let answer = req("GET", "/v1/decisions", token).host(&host).go(&server);
            assert_eq!(answer.status, 200, "{host}");
        }
        // A wrong host is refused before the token is looked at.
        let answer = req("GET", "/v1/decisions", None)
            .host("evil.example")
            .go(&server);
        assert_eq!(answer.status, 403);
    }

    #[test]
    fn unknown_paths_and_wrong_methods_are_told_apart() {
        let (db, a, ..) = seeded();
        let server = start(&db);
        let token = server.issue_token(a, true).token;
        let token = Some(token.as_str());
        let unknown = req("GET", "/v1/nope", token).go(&server);
        assert_eq!((unknown.status, code(&unknown)), (404, "not_found"));
        assert_eq!(req("GET", "/", token).go(&server).status, 404);
        assert_eq!(req("GET", "/v2/decisions", token).go(&server).status, 404);
        let wrong = req("DELETE", "/v1/decisions", token).go(&server);
        assert_eq!((wrong.status, code(&wrong)), (405, "method_not_allowed"));
        assert_eq!(req("GET", "/v1/comments", token).go(&server).status, 405);
        assert_eq!(req("POST", "/v1/priority", token).go(&server).status, 405);
        assert_eq!(req("POST", "/v1", token).go(&server).status, 405);
        // Unknown routes are audited under the caller's session too.
        assert_eq!(db.audit_count(), 7);
    }

    /// Stands in for the engine: keeps what it is asked, with the delay it was asked for.
    #[derive(Default)]
    struct Recorder(Mutex<Vec<crate::domain::Schedule>>);

    impl Scheduling for Recorder {
        fn list(&self, _: SessionId) -> Vec<crate::domain::Schedule> {
            self.0.lock().clone()
        }

        fn add(
            &self,
            _: SessionId,
            prompt: &str,
            delay_secs: i64,
            every_secs: Option<i64>,
        ) -> Result<crate::domain::Schedule> {
            let schedule = crate::domain::Schedule {
                id: Uuid::new_v4().to_string(),
                prompt: prompt.to_string(),
                next_run: delay_secs,
                every_secs,
                expires_at: None,
                created_at: 0,
            };
            self.0.lock().push(schedule.clone());
            Ok(schedule)
        }

        fn cancel(&self, _: SessionId, id: &str) -> Result<()> {
            self.0.lock().retain(|item| !item.id.starts_with(id));
            Ok(())
        }
    }

    /// Stands in for the engine's queue: remembers the reason it was told.
    #[derive(Default)]
    struct Holder(Mutex<Vec<Option<String>>>);

    impl Scheduling for Holder {
        fn list(&self, _: SessionId) -> Vec<crate::domain::Schedule> {
            Vec::new()
        }

        fn add(
            &self,
            _: SessionId,
            _: &str,
            _: i64,
            _: Option<i64>,
        ) -> Result<crate::domain::Schedule> {
            Err(Error::new(ErrorCode::Unsupported, "not here"))
        }

        fn cancel(&self, _: SessionId, _: &str) -> Result<()> {
            Ok(())
        }

        fn pause_queue(
            &self,
            _: SessionId,
            reason: Option<&str>,
        ) -> Result<crate::domain::MessageQueue> {
            self.0.lock().push(reason.map(str::to_string));
            Ok(crate::domain::MessageQueue {
                items: vec![crate::domain::QueuedMessage {
                    id: "1".into(),
                    text: "next".into(),
                    images: Vec::new(),
                }],
                ..Default::default()
            })
        }
    }

    #[test]
    fn an_agent_holds_the_message_queue_over_the_api() {
        let (db, a, ..) = seeded();
        let server = start(&db);
        let holder = Arc::new(Holder::default());
        server.set_scheduler(holder.clone());
        let write = server.issue_token(a, true).token;
        let read_only = server.issue_token(a, false).token;

        let held = req("POST", "/v1/queue/pause", Some(write.as_str()))
            .with(json!({"reason": "needs a token"}))
            .go(&server);
        assert_eq!(held.status, 200, "{:?}", held.body);
        assert_eq!(held.body, json!({"paused": true, "queued": 1}));
        // The reason is optional.
        assert_eq!(
            req("POST", "/v1/queue/pause", Some(write.as_str()))
                .with(json!({}))
                .go(&server)
                .status,
            200
        );
        assert_eq!(
            *holder.0.lock(),
            vec![Some("needs a token".to_string()), None]
        );

        // A hidden investigation session cannot hold the chat's queue.
        let refused = req("POST", "/v1/queue/pause", Some(read_only.as_str()))
            .with(json!({}))
            .go(&server);
        assert_eq!(refused.status, 403);
        assert_eq!(
            req("GET", "/v1/queue/pause", Some(write.as_str()))
                .go(&server)
                .status,
            405
        );
    }

    #[test]
    fn an_agent_puts_a_file_of_its_chat_on_the_local_file_server_and_nothing_else() {
        let root = std::env::temp_dir().join(format!("ataraxia-share-{}", Uuid::new_v4()));
        let outside = std::env::temp_dir().join(format!("ataraxia-outside-{}", Uuid::new_v4()));
        for dir in [root.join("out"), root.join(".git"), outside.clone()] {
            std::fs::create_dir_all(dir).unwrap();
        }
        let root = root.canonicalize().unwrap();
        let outside = outside.canonicalize().unwrap();
        std::fs::write(root.join("out/report.html"), "<h1>hi</h1>").unwrap();
        std::fs::write(root.join(".env"), "KEY=1").unwrap();
        std::fs::write(root.join(".git/config"), "[core]").unwrap();
        std::fs::write(outside.join("notes.txt"), "elsewhere").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(outside.join("notes.txt"), root.join("link.txt")).unwrap();

        let (db, a, ..) = seeded_at(root.clone());
        let server = start(&db);
        let files = crate::files::FileServer::start().unwrap();
        server.set_files(files.clone());
        let write = server.issue_token(a, true).token;
        let read_only = server.issue_token(a, false).token;
        let share = |token: &str, path: &str| {
            req("POST", "/v1/shares", Some(token))
                .with(json!({ "path": path }))
                .go(&server)
        };

        // A file inside the chat's folder, named relative to it or in full.
        let shared = share(&write, "out/report.html");
        assert_eq!(shared.status, 201, "{:?}", shared.body);
        assert_eq!(shared.body["name"], "report.html");
        assert_eq!(shared.body["mime"], "text/html; charset=utf-8");
        assert_eq!(shared.body["size"], 11);
        let url = shared.body["url"].as_str().unwrap();
        assert!(url.starts_with(&format!("http://127.0.0.1:{}/f/", files.port())));
        assert!(
            shared.body["download_url"]
                .as_str()
                .unwrap()
                .ends_with("?download=1")
        );
        let block = shared.body["markdown"].as_str().unwrap();
        assert!(
            block.starts_with("```object\n{") && block.ends_with("}\n```"),
            "{block}"
        );
        assert!(block.contains(url));
        let again = share(&write, &root.join("out/report.html").display().to_string());
        assert_eq!(again.body["url"], shared.body["url"]);

        // Nothing outside the chat's folders, nothing secret, nothing in .git, no folder.
        let outside_file = outside.join("notes.txt").display().to_string();
        assert_eq!(share(&write, &outside_file).status, 403);
        #[cfg(unix)]
        assert_eq!(share(&write, "/etc/hosts").status, 403);
        #[cfg(unix)]
        assert_eq!(
            share(&write, "link.txt").status,
            403,
            "a link out is not followed"
        );
        assert_eq!(share(&write, ".env").status, 403);
        assert_eq!(share(&write, ".git/config").status, 403);
        assert_eq!(share(&write, "out").status, 400);
        assert_eq!(share(&write, "out/missing.txt").status, 404);
        assert_eq!(
            req("POST", "/v1/shares", Some(write.as_str()))
                .with(json!({}))
                .go(&server)
                .status,
            400
        );

        // A hidden, read-only session cannot publish anything.
        assert_eq!(share(&read_only, "out/report.html").status, 403);

        // Stopping an offer.
        let id = shared.body["id"].as_str().unwrap();
        let gone = req("DELETE", &format!("/v1/shares/{id}"), Some(write.as_str())).go(&server);
        assert_eq!(gone.status, 200, "{:?}", gone.body);
        let again = req("DELETE", &format!("/v1/shares/{id}"), Some(write.as_str())).go(&server);
        assert_eq!(again.status, 404);
        let _ = std::fs::remove_dir_all(root);
        let _ = std::fs::remove_dir_all(outside);
    }

    #[test]
    fn an_agent_schedules_a_message_to_itself_over_the_api() {
        let (db, a, ..) = seeded();
        let server = start(&db);
        let recorder = Arc::new(Recorder::default());
        server.set_scheduler(recorder.clone());
        let token = server.issue_token(a, true).token;
        let token = Some(token.as_str());

        let created = req("POST", "/v1/schedules", token)
            .with(json!({"prompt": "check the release", "in_minutes": 10, "every_minutes": 5.5}))
            .go(&server);
        assert_eq!(created.status, 201, "{:?}", created.body);
        assert_eq!(created.body["next_run"], 600);
        assert_eq!(created.body["every_secs"], 330);
        let id = created.body["id"].as_str().unwrap().to_string();

        let listed = req("GET", "/v1/schedules", token).go(&server);
        assert_eq!(listed.body.as_array().unwrap().len(), 1);

        for body in [
            json!({"prompt": "x"}),
            json!({"prompt": "x", "in_minutes": 1, "at": "2030-01-01T00:00:00Z"}),
            json!({"prompt": "x", "in_minutes": "soon"}),
            json!({"prompt": "x", "at": "tomorrow"}),
        ] {
            let refused = req("POST", "/v1/schedules", token).with(body).go(&server);
            assert_eq!(refused.status, 400, "{:?}", refused.body);
        }
        assert_eq!(recorder.list(a).len(), 1);

        let gone = req("DELETE", &format!("/v1/schedules/{}", &id[..8]), token).go(&server);
        assert_eq!(gone.status, 200);
        assert!(recorder.list(a).is_empty());
    }

    #[test]
    fn the_index_lists_every_endpoint() {
        let (db, a, ..) = seeded();
        let server = start(&db);
        let token = server.issue_token(a, false).token;
        let answer = req("GET", "/v1", Some(&token)).go(&server);
        assert_eq!(answer.status, 200);
        assert_eq!(answer.body["version"], 1);
        let endpoints = answer.body["endpoints"].as_array().unwrap();
        assert_eq!(endpoints.len(), 28);
        assert!(
            endpoints
                .iter()
                .any(|item| item["path"] == "/v1/queue/pause" && item["write"] == true)
        );
        let has = |method: &str, path: &str, write: bool| {
            endpoints.iter().any(|item| {
                item["method"] == method
                    && item["path"] == path
                    && item["write"] == write
                    && !item["description"].as_str().unwrap_or_default().is_empty()
            })
        };
        assert!(has("GET", "/v1/artifacts", false));
        assert!(has("GET", "/v1/artifacts/{artifact_id}", false));
        assert!(has("GET", "/v1/decisions", false));
        assert!(has("GET", "/v1/decisions/{decision_id}", false));
        assert!(has("POST", "/v1/decisions", true));
        assert!(has("POST", "/v1/decisions/{decision_id}/messages", true));
        assert!(has("POST", "/v1/decisions/{decision_id}/commits", true));
        assert!(has("GET", "/v1/schedules", false));
        assert!(has("POST", "/v1/schedules", true));
        assert!(has("DELETE", "/v1/schedules/{schedule_id}", true));
        assert!(has("POST", "/v1/comments", true));
        assert!(has("PUT", "/v1/priority", true));
        assert!(has("POST", "/v1/flows", true));
        assert!(has("POST", "/v1/questions", true));
        assert!(has("POST", "/v1/shares", true));
        assert!(has("DELETE", "/v1/shares/{share_id}", true));
        assert!(has("GET", "/v1/tasks", false));
        assert!(has("GET", "/v1/tasks/{number}", false));
    }

    #[test]
    fn the_agent_reads_the_developers_tasks_by_number_even_with_a_read_only_token() {
        let (db, a, ..) = seeded();
        let first = crate::app::tasks::create(db.as_ref(), "ship the thing").unwrap();
        let second = crate::app::tasks::create(db.as_ref(), "write the docs").unwrap();
        crate::app::tasks::update(
            db.as_ref(),
            second.number,
            crate::domain::TaskPatch {
                status: Some(crate::domain::TaskStatus::Ready),
                ..Default::default()
            },
        )
        .unwrap();
        let server = start(&db);
        let token = server.issue_token(a, false).token;

        let all = req("GET", "/v1/tasks", Some(&token)).go(&server);
        assert_eq!(all.status, 200);
        let numbers: Vec<i64> = all
            .body
            .as_array()
            .unwrap()
            .iter()
            .map(|task| task["number"].as_i64().unwrap())
            .collect();
        assert_eq!(numbers, vec![second.number, first.number]);

        let ready = req("GET", "/v1/tasks?status=ready", Some(&token)).go(&server);
        assert_eq!(ready.body.as_array().unwrap().len(), 1);
        assert_eq!(ready.body[0]["status"], "ready");

        let one = req("GET", "/v1/tasks/1", Some(&token)).go(&server);
        assert_eq!(one.body["title"], "ship the thing");
        assert_eq!(
            req("GET", "/v1/tasks/99", Some(&token)).go(&server).status,
            404
        );
        assert_eq!(
            req("GET", "/v1/tasks/abc", Some(&token)).go(&server).status,
            400
        );
        assert_eq!(
            req("GET", "/v1/tasks?status=soon", Some(&token))
                .go(&server)
                .status,
            400
        );
    }

    #[test]
    fn a_read_only_token_reads_but_cannot_write() {
        let (db, a, ..) = seeded();
        let server = start(&db);
        let token = server.issue_token(a, false).token;
        let token = Some(token.as_str());
        let read = req("GET", "/v1/decisions", token).go(&server);
        assert_eq!(read.status, 200);
        let body = json!({"title":"t","summary":"s"});
        for (method, path) in [
            ("POST", "/v1/decisions"),
            ("POST", "/v1/comments"),
            ("PUT", "/v1/priority"),
            ("POST", "/v1/flows"),
            ("POST", "/v1/schedules"),
            ("DELETE", "/v1/schedules/abc"),
            (
                "POST",
                &format!("/v1/decisions/{}/messages", Uuid::new_v4()),
            ),
            ("POST", &format!("/v1/decisions/{}/commits", Uuid::new_v4())),
        ] {
            let answer = req(method, path, token).with(body.clone()).go(&server);
            assert_eq!(
                (answer.status, code(&answer)),
                (403, "forbidden"),
                "{method} {path}"
            );
        }
        assert!(db.list_decisions(a).unwrap().is_empty());
    }

    #[test]
    fn a_token_is_the_scope_and_a_session_id_naming_another_chat_is_forbidden() {
        let (db, a, b, _) = seeded();
        let server = start(&db);
        let token = server.issue_token(a, true).token;
        let token = Some(token.as_str());
        let other = req("GET", &format!("/v1/decisions?session_id={}", b.0), token).go(&server);
        assert_eq!((other.status, code(&other)), (403, "forbidden"));
        let same = req("GET", &format!("/v1/decisions?session_id={}", a.0), token).go(&server);
        assert_eq!(same.status, 200);
        let body = json!({"title":"t","summary":"s","session_id": b.0.to_string()});
        let posted = req("POST", "/v1/decisions", token).with(body).go(&server);
        assert_eq!((posted.status, code(&posted)), (403, "forbidden"));
        assert!(db.list_decisions(a).unwrap().is_empty());
        let garbled = req("GET", "/v1/decisions?session_id=nope", token).go(&server);
        assert_eq!(garbled.status, 400);
    }

    #[test]
    fn a_body_over_the_limit_is_refused_before_it_is_read() {
        let (db, a, ..) = seeded();
        let server = start(&db);
        let token = server.issue_token(a, true).token;
        let port = server.port();

        // Only the headers promise too much.
        let promised = send(
            port,
            format!(
                "POST /v1/decisions HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\nContent-Length: {}\r\n\r\n",
                MAX_BODY + 1
            )
            .as_bytes(),
        );
        assert_eq!((promised.status, code(&promised)), (413, "too_large"));

        // And a client that does send it all still gets the answer.
        let mut raw = format!(
            "POST /v1/decisions HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\nContent-Length: {}\r\n\r\n",
            MAX_BODY + 1
        )
        .into_bytes();
        raw.extend(std::iter::repeat_n(b'x', MAX_BODY + 1));
        let sent = send(port, &raw);
        assert_eq!((sent.status, code(&sent)), (413, "too_large"));

        // Exactly the limit is taken (and then is not valid JSON, which is another answer).
        let mut at_limit = format!(
            "POST /v1/decisions HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\nContent-Length: {MAX_BODY}\r\n\r\n"
        )
        .into_bytes();
        at_limit.extend(std::iter::repeat_n(b'x', MAX_BODY));
        assert_eq!(send(port, &at_limit).status, 400);

        // The size is judged for callers who are known only.
        let unknown = send(
            port,
            format!(
                "POST /v1/decisions HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Length: {}\r\n\r\n",
                MAX_BODY + 1
            )
            .as_bytes(),
        );
        assert_eq!(unknown.status, 401);
    }

    #[test]
    fn a_body_that_is_not_a_json_object_is_invalid() {
        let (db, a, ..) = seeded();
        let server = start(&db);
        let token = server.issue_token(a, true).token;
        let port = server.port();
        let post = |body: &str, extra: &str| {
            send(
                port,
                format!(
                    "POST /v1/decisions HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\n{extra}Content-Length: {}\r\n\r\n{body}",
                    body.len()
                )
                .as_bytes(),
            )
        };
        for body in ["{nope", "[1]", "\"s\"", ""] {
            let answer = post(body, "");
            assert_eq!(answer.status, 400, "{body:?}");
            assert_eq!(code(&answer), "invalid");
        }
        let chunked = post("{}", "Transfer-Encoding: chunked\r\n");
        assert_eq!(chunked.status, 400);
        let garbage = send(port, b"nonsense\r\n\r\n");
        assert_eq!(garbage.status, 400);
    }

    #[test]
    fn decisions_flow_through_the_api_from_the_first_call_to_the_last() {
        let repo = repo_with_a_file();
        let (db, a, _, cp) = seeded_at(repo.clone());
        let turn = crate::domain::ids::TurnId::new();
        db.replace_chat_items(
            a,
            &[crate::domain::ChatItem::Message(
                crate::domain::ChatMessage {
                    id: "request".into(),
                    role: crate::domain::ChatRole::User,
                    text: "Generate decisions".into(),
                    turn_id: Some(turn),
                    images: Vec::new(),
                },
            )],
        )
        .unwrap();
        let server = start(&db);
        let token = server.issue_token(a, true).token;
        let token = Some(token.as_str());

        let created = req("POST", "/v1/decisions", token)
            .with(
                json!({"type":"security","title":"Hash it","summary":"hashed","rationale":"r",
                "files":[{"path":"a.py","start_line":1,"end_line":2}]}),
            )
            .go(&server);
        assert_eq!(created.status, 201, "{}", created.body);
        assert_eq!(created.body["title"], "Hash it");
        assert_eq!(created.body["opened_by"], "agent");
        let id = created.body["id"].as_str().unwrap().to_string();

        let listed = req("GET", "/v1/decisions", token).go(&server);
        assert_eq!(listed.status, 200);
        assert_eq!(listed.body.as_array().unwrap().len(), 1);
        assert_eq!(listed.body[0]["turn_id"], turn.0.to_string());

        let message = req("POST", &format!("/v1/decisions/{id}/messages"), token)
            .with(json!({"text":"noted"}))
            .go(&server);
        assert_eq!(message.status, 201, "{}", message.body);
        assert_eq!(message.body["author"], "agent");

        let linked = req("POST", &format!("/v1/decisions/{id}/commits"), token)
            .with(json!({"commit":"HEAD","note":"Implements it"}))
            .go(&server);
        assert_eq!(linked.status, 201, "{}", linked.body);
        assert_eq!(linked.body["subject"], "hash the tokens");
        let no_such = req("POST", &format!("/v1/decisions/{id}/commits"), token)
            .with(json!({"commit":"no-such-commit"}))
            .go(&server);
        assert_eq!((no_such.status, code(&no_such)), (404, "not_found"));

        let one = req("GET", &format!("/v1/decisions/{id}"), token).go(&server);
        assert_eq!(one.status, 200);
        assert_eq!(one.body["decision"]["id"], id.as_str());
        assert_eq!(one.body["messages"][0]["text"], "noted");
        let missing = req("GET", &format!("/v1/decisions/{}", Uuid::new_v4()), token).go(&server);
        assert_eq!((missing.status, code(&missing)), (404, "not_found"));
        let not_uuid = req("GET", "/v1/decisions/abc", token).go(&server);
        assert_eq!((not_uuid.status, code(&not_uuid)), (400, "invalid"));
        let incomplete = req("POST", "/v1/decisions", token)
            .with(json!({"title":"only a title"}))
            .go(&server);
        assert_eq!((incomplete.status, code(&incomplete)), (400, "invalid"));

        // Decisions are artifacts too, and the checkpoint can be named.
        let named = req("POST", "/v1/decisions", token)
            .with(json!({"checkpoint_id": cp.0.to_string(), "title":"Two","summary":"s"}))
            .go(&server);
        assert_eq!(named.status, 201);
        assert_eq!(named.body["seq"], 2);
        assert_eq!(db.list_decisions(a).unwrap().len(), 2);
        let _ = std::fs::remove_dir_all(&repo);
    }

    #[test]
    fn comments_priority_and_flows_flow_through_the_api() {
        let repo = repo_with_a_file();
        let (db, a, _, cp) = seeded_at(repo.clone());
        seed_review_queue(&db, a, cp);
        let server = start(&db);
        let token = server.issue_token(a, true).token;
        let token = Some(token.as_str());

        let comment = req("POST", "/v1/comments", token)
            .with(json!({"path":"a.py","unit":"go","text":"Why a constant?"}))
            .go(&server);
        assert_eq!(comment.status, 201, "{}", comment.body);
        assert!(comment.body["done"].is_string());
        assert_eq!(db.list_review_comments(cp).unwrap()[0].author, "agent");

        let set = req("PUT", "/v1/priority", token)
            .with(json!({"path":"a.py","unit":"go","score":90,"reason":"public entry"}))
            .go(&server);
        assert_eq!(set.status, 200, "{}", set.body);
        assert_eq!(db.list_unit_priorities(cp).unwrap()[0].score, 90);
        let too_high = req("PUT", "/v1/priority", token)
            .with(json!({"path":"a.py","unit":"go","score":150}))
            .go(&server);
        assert_eq!((too_high.status, code(&too_high)), (400, "invalid"));
        let reset = req("PUT", "/v1/priority", token)
            .with(json!({"path":"a.py","unit":"go","reset":true}))
            .go(&server);
        assert_eq!(reset.status, 200);
        assert!(db.list_unit_priorities(cp).unwrap().is_empty());

        let flow = req("POST", "/v1/flows", token)
            .with(json!({"name":"Entry","nodes":[
                {"id":"n1","label":"go","kind":"function","refs":[{"path":"a.py","line":1}]}]}))
            .go(&server);
        assert_eq!(flow.status, 201, "{}", flow.body);
        let artifact_id = flow.body["artifact_id"].as_str().unwrap().to_string();

        let listed = req("GET", "/v1/artifacts?kind=flow", token).go(&server);
        assert_eq!(listed.status, 200);
        assert_eq!(listed.body.as_array().unwrap().len(), 1);
        let all = req("GET", "/v1/artifacts", token).go(&server);
        assert_eq!(all.body.as_array().unwrap().len(), 2);
        let one = req("GET", &format!("/v1/artifacts/{artifact_id}"), token).go(&server);
        assert_eq!(one.status, 200);
        assert_eq!(one.body["kind"], "flow");
        let bad_kind = req("GET", "/v1/artifacts?kind=nope", token).go(&server);
        assert_eq!(bad_kind.status, 400);
        let _ = std::fs::remove_dir_all(&repo);
    }

    #[test]
    fn a_revoked_token_stops_working_and_others_keep_working() {
        let (db, a, b, _) = seeded();
        let server = start(&db);
        let first = server.issue_token(a, true);
        let second = server.issue_token(b, false);
        assert_eq!(server.live_tokens(), 2);
        assert_eq!(
            req("GET", "/v1/decisions", Some(&first.token))
                .go(&server)
                .status,
            200
        );
        server.revoke(&first.token);
        assert_eq!(server.live_tokens(), 1);
        let after = req("GET", "/v1/decisions", Some(&first.token)).go(&server);
        assert_eq!((after.status, code(&after)), (401, "unauthorized"));
        assert_eq!(
            req("GET", "/v1/decisions", Some(&second.token))
                .go(&server)
                .status,
            200
        );
        server.revoke("never issued");
        assert_eq!(server.live_tokens(), 1);
    }

    #[test]
    fn the_server_ends_with_its_owner() {
        let (db, ..) = seeded();
        let server = start(&db);
        let port = server.port();
        drop(server);
        // The accept loop wakes up and closes the listener.
        let deadline = Instant::now() + Duration::from_secs(5);
        while TcpStream::connect(("127.0.0.1", port)).is_ok() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        assert!(TcpStream::connect(("127.0.0.1", port)).is_err());
    }
}
