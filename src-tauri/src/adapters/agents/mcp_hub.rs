//! The MCP servers of a chat, run by the app instead of by the agent.
//!
//! A harness used to start every server of a chat itself when its process began: a stdio server
//! whose `npx` failed at that moment, a remote one whose sign-in had lapsed, or one that died
//! halfway through stayed broken until the chat was restarted, and every harness failed in its
//! own way. Now the agent is given a single server of the app's (`ataraxia-mcp`, see
//! [`super::config::GATEWAY_MCP`]) whose tools reach the developer's servers, and the app is their
//! MCP client:
//!
//! - a server starts on the first call that needs it, not with the agent;
//! - a stdio server that exited, or a remote session the server forgot, is started again on the
//!   next call, and the failure is told to the agent in the server's own words (`npx` errors);
//! - a remote server Ataraxia signs in to is presented with the sign-in as it stands at each
//!   call, renewed when it ran out or was refused, so a sign-in made while a chat runs works at
//!   once;
//! - servers added, changed or switched off in Settings reach a running chat on its next call;
//! - tools, resources and prompts are all reachable, and what a server asks back (`ping`,
//!   `roots/list`) is answered;
//! - the tools of each server are kept on disk, so the agent knows them before any server ran.
//!
//! The config is read the way the harnesses read it: `${VAR}` and `${VAR:-default}` are expanded,
//! `~/` is the home folder, and Codex's `bearer_token_env_var`, `http_headers` and
//! `env_http_headers` are understood. Each chat has its own connections (a stdio server runs in
//! the chat's folder), closed when the chat's agent stops.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, OnceLock, Weak};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::Engine;
use parking_lot::Mutex;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use ureq::Agent;
use ureq::config::RedirectAuthHeaders;
use url::Url;

use super::mcp_oauth;
use super::mcp_sampling::SamplingClient;
use super::process::{ExitInfo, SpawnSpec};
use super::rpc::{Incoming, RpcClient};
use crate::domain::agent::{ComposerResource, ComposerResourceKind};
use crate::domain::ids::SessionId;
use crate::domain::{Error, ErrorCode, ImageUpload, Result};

/// The protocol versions offered, newest first. A server that refuses the first is asked again
/// with the next (some older servers answer an unknown version with an error).
const PROTOCOL_VERSIONS: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
/// Pages of a list read at most, against a server that never stops paging.
const MAX_PAGES: usize = 50;
/// The characters of a tool's description shown in the list of every server's tools.
const SHORT_DESCRIPTION: usize = 160;
/// Tool names shown per server in what the agent is told when its chat starts.
const NAMES_IN_SUMMARY: usize = 12;
/// The characters of a server's own instructions passed on.
const MAX_INSTRUCTIONS: usize = 4000;
/// The config of a running chat is read again at most this often.
const SYNC_EVERY: Duration = Duration::from_secs(2);
/// JSON-RPC's "method not found".
const METHOD_NOT_FOUND: i64 = -32601;

/// The key under which a server's tool rule travels inside its config, from the settings to the
/// hub. It is the app's own: it is taken out before the config is compared, saved or used.
pub const TOOLS_KEY: &str = "ataraxiaTools";

/// Which of a server's tools the agent may use.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ToolMode {
    /// Every tool. What a server has until the developer says otherwise.
    #[default]
    All,
    /// Only the tools named.
    Allow,
    /// Every tool but the ones named.
    Deny,
}

/// The developer's rule for the tools of one server.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct ToolRule {
    pub mode: ToolMode,
    #[serde(default)]
    pub names: std::collections::BTreeSet<String>,
}

impl ToolRule {
    pub fn allows(&self, tool: &str) -> bool {
        match self.mode {
            ToolMode::All => true,
            ToolMode::Allow => self.names.contains(tool),
            ToolMode::Deny => !self.names.contains(tool),
        }
    }

    /// Whether the rule leaves every tool allowed, whatever the names say.
    pub fn is_open(&self) -> bool {
        self.mode == ToolMode::All || (self.mode == ToolMode::Deny && self.names.is_empty())
    }
}

/// A server's config without the app's rule key, and the rule it carried.
pub fn split_rule(config: &Value) -> (Value, ToolRule) {
    let mut config = config.clone();
    let rule = config
        .as_object_mut()
        .and_then(|object| object.remove(TOOLS_KEY))
        .and_then(|value| serde_json::from_value(value).ok())
        .unwrap_or_default();
    (config, rule)
}

/// Puts a rule into a server's config, for the hub to read. A rule that allows everything is left out.
pub fn with_rule(config: &mut Value, rule: &ToolRule) {
    if let (Some(object), false) = (config.as_object_mut(), rule.is_open()) {
        if let Ok(value) = serde_json::to_value(rule) {
            object.insert(TOOLS_KEY.to_string(), value);
        }
    }
}

/// How long the hub waits on a server.
#[derive(Debug, Clone, Copy)]
pub struct Timeouts {
    /// Starting it: `npx` may download it first.
    pub start: Duration,
    /// A list or a read.
    pub list: Duration,
    /// A tool call.
    pub call: Duration,
    /// How long a call, or a list of one server, waits for a server that is starting before it
    /// says so and leaves the start to go on in the background.
    pub window: Duration,
}

impl Default for Timeouts {
    fn default() -> Self {
        Self {
            start: Duration::from_secs(120),
            list: Duration::from_secs(60),
            call: Duration::from_secs(600),
            window: Duration::from_secs(20),
        }
    }
}

// ---------------------------------------------------------------------------------------------
// The config, read the way the harnesses read it

/// What a server's config says, ready to use: variables expanded and every harness's spelling
/// understood.
#[derive(Debug, Clone, PartialEq)]
struct Resolved {
    config: Value,
    /// `${VAR}`s that had no value and no default.
    missing: Vec<String>,
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from)
}

/// Expands `${VAR}` and `${VAR:-default}`. A variable with no value and no default becomes empty
/// and is reported.
fn expand(text: &str, env: &dyn Fn(&str) -> Option<String>, missing: &mut Vec<String>) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("${") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let Some(end) = after.find('}') else {
            out.push_str(&rest[start..]);
            return out;
        };
        let inner = &after[..end];
        let (name, default) = match inner.split_once(":-") {
            Some((name, default)) => (name, Some(default)),
            None => (inner, None),
        };
        let valid = !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
        if !valid {
            out.push_str(&rest[start..start + 2 + end + 1]);
        } else {
            match env(name).filter(|value| !value.is_empty()) {
                Some(value) => out.push_str(&value),
                None => match default {
                    Some(default) => out.push_str(default),
                    None => {
                        if !missing.iter().any(|known| known == name) {
                            missing.push(name.to_string());
                        }
                    }
                },
            }
        }
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    out
}

/// `~/...` (or `~` alone) as a path under the home folder.
/// `npx` asks the registry whether its cached copy is current before it uses it, and waits out
/// every retry when the network is down (72 seconds, once, for a server that was cached). Told to
/// prefer the cache it starts at once, and still downloads what it does not have. A value the
/// config sets itself wins.
fn with_cached_packages(command: &str, mut env: Vec<(String, String)>) -> Vec<(String, String)> {
    let program = Path::new(command)
        .file_stem()
        .and_then(|name| name.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if matches!(program.as_str(), "npx" | "npm" | "pnpx")
        && !env
            .iter()
            .any(|(key, _)| key.eq_ignore_ascii_case("npm_config_prefer_offline"))
    {
        env.push(("npm_config_prefer_offline".into(), "true".into()));
    }
    env
}

fn tilde(text: &str) -> String {
    match (text.strip_prefix("~/"), text == "~", home_dir()) {
        (Some(rest), _, Some(home)) => home.join(rest).to_string_lossy().into_owned(),
        (None, true, Some(home)) => home.to_string_lossy().into_owned(),
        _ => text.to_string(),
    }
}

fn resolve(config: &Value, env: &dyn Fn(&str) -> Option<String>) -> Resolved {
    let mut missing = Vec::new();
    let mut config = config.clone();
    let Some(object) = config.as_object_mut() else {
        return Resolved { config, missing };
    };
    let text = |value: &str, missing: &mut Vec<String>| expand(value, env, missing);
    for key in ["command", "url", "cwd"] {
        if let Some(value) = object.get(key).and_then(Value::as_str) {
            let mut value = text(value, &mut missing);
            if key != "url" {
                value = tilde(&value);
            }
            object.insert(key.into(), Value::String(value));
        }
    }
    if let Some(args) = object.get_mut("args").and_then(Value::as_array_mut) {
        for arg in args.iter_mut() {
            if let Some(value) = arg.as_str() {
                *arg = Value::String(tilde(&text(value, &mut missing)));
            }
        }
    }
    if let Some(vars) = object.get_mut("env").and_then(Value::as_object_mut) {
        for value in vars.values_mut() {
            if let Some(text_value) = value.as_str() {
                *value = Value::String(text(text_value, &mut missing));
            }
        }
    }
    // Codex's spellings of the headers.
    let mut headers: Map<String, Value> = Map::new();
    for key in ["http_headers", "headers"] {
        if let Some(values) = object.get(key).and_then(Value::as_object) {
            for (name, value) in values {
                if let Some(value) = value.as_str() {
                    headers.insert(name.clone(), Value::String(text(value, &mut missing)));
                }
            }
        }
    }
    if let Some(values) = object.get("env_http_headers").and_then(Value::as_object) {
        for (name, var) in values {
            match var.as_str().and_then(env).filter(|value| !value.is_empty()) {
                Some(value) => {
                    headers.insert(name.clone(), Value::String(value));
                }
                None => missing.extend(var.as_str().map(str::to_string)),
            }
        }
    }
    if let Some(var) = object.get("bearer_token_env_var").and_then(Value::as_str) {
        match env(var).filter(|value| !value.is_empty()) {
            Some(token) => {
                headers.insert(
                    "Authorization".into(),
                    Value::String(format!("Bearer {token}")),
                );
            }
            None => missing.push(var.to_string()),
        }
    }
    object.remove("http_headers");
    object.remove("env_http_headers");
    object.remove("bearer_token_env_var");
    if !headers.is_empty() {
        object.insert("headers".into(), Value::Object(headers));
    }
    Resolved { config, missing }
}

fn process_env(name: &str) -> Option<String> {
    if name == super::mcp_sampling::TOKEN_ENV {
        return None;
    }
    std::env::var(name).ok()
}

// ---------------------------------------------------------------------------------------------
// Failures

/// Why a request to a server did not get its answer.
#[derive(Debug, Clone, PartialEq)]
enum Failure {
    /// The connection is gone (the process exited, the server cannot be reached): start it again.
    Lost(String),
    /// A remote server answered a request with an HTTP error.
    Status(u16, String),
    /// A remote server no longer knows the session: open a new one.
    Expired,
    /// The server refused the authorization, even a renewed sign-in.
    Unauthorized,
    /// The server answered with a JSON-RPC error.
    Rpc(i64, String),
    /// No answer in time; the server was told to stop.
    TimedOut(String),
    /// The agent gave up on the call (its turn was stopped); the server was told to stop.
    Cancelled,
}

/// What a waiter is woken with when its call is cancelled.
const CANCELLED: &str = "cancelled by the agent";

impl Failure {
    fn not_found(&self) -> bool {
        matches!(self, Failure::Rpc(code, _) if *code == METHOD_NOT_FOUND)
    }
}

fn rpc_failure(error: &Value) -> Failure {
    let code = error.get("code").and_then(Value::as_i64).unwrap_or(-32603);
    Failure::Rpc(code, super::rpc::error_text(error))
}

// ---------------------------------------------------------------------------------------------
// What a server asks back

/// Puts a question to the developer in a chat and waits: their answer, `None` when they skipped
/// it, an error when it cannot be asked now (no turn is running, another question is open).
pub type Asker = Arc<
    dyn Fn(SessionId, crate::domain::PermissionQuestion) -> Result<Option<String>> + Send + Sync,
>;

type ResourceListeners = Mutex<HashMap<uuid::Uuid, mpsc::SyncSender<Value>>>;

#[derive(Clone)]
struct ResourceEvents {
    listeners: Arc<ResourceListeners>,
    subscriptions: Arc<Mutex<HashSet<String>>>,
    retired: Arc<AtomicBool>,
}

/// Answers what one server of one chat asks of the client.
#[derive(Clone)]
struct Answerer {
    roots: Value,
    session: SessionId,
    server: String,
    asker: Option<Asker>,
    resources: Option<ResourceEvents>,
    sampling: Option<SamplingClient>,
}

type Answer = std::result::Result<Value, (i64, String)>;

impl Answerer {
    fn observe(&self, method: &str, params: &Value) {
        let Some(resources) = &self.resources else {
            return;
        };
        if resources.retired.load(Ordering::Acquire) {
            return;
        }
        let notification = match method {
            "notifications/resources/list_changed" => json!({ "jsonrpc": "2.0", "method": method }),
            "notifications/resources/updated" => {
                let Some(uri) = params["uri"].as_str() else {
                    return;
                };
                if !resources.subscriptions.lock().contains(uri) {
                    return;
                }
                json!({ "jsonrpc": "2.0", "method": method, "params": {
                    "uri": crate::api::mcp::resource_uri(&self.server, uri)
                }})
            }
            _ => return,
        };
        resources
            .listeners
            .lock()
            .retain(|_, listener| listener.try_send(notification.clone()).is_ok());
    }

    fn observe_frame(&self, frame: &Value) {
        match frame {
            Value::Array(items) => items.iter().for_each(|item| self.observe_frame(item)),
            _ if frame.get("id").is_none() => {
                if let Some(method) = frame["method"].as_str() {
                    self.observe(method, &frame["params"]);
                }
            }
            _ => {}
        }
    }

    fn answer(&self, method: &str, params: &Value) -> Answer {
        match method {
            "ping" => Ok(json!({})),
            "roots/list" => Ok(json!({ "roots": self.roots })),
            "elicitation/create" => Ok(self.elicit(params)),
            "sampling/createMessage" => {
                let Some((sampling, asker)) = self.sampling.as_ref().zip(self.asker.as_ref())
                else {
                    return Err((
                        METHOD_NOT_FOUND,
                        "sampling is not configured in Ataraxia".into(),
                    ));
                };
                sampling.request(params, &self.server, |question| {
                    let answer = asker(
                        self.session,
                        crate::domain::PermissionQuestion {
                            question,
                            header: format!("{} · MCP sampling", self.server),
                            options: ["Allow", "Decline"]
                                .into_iter()
                                .map(|label| crate::domain::QuestionOption {
                                    label: label.into(),
                                    description: String::new(),
                                })
                                .collect(),
                            multi_select: false,
                        },
                    );
                    matches!(answer, Ok(Some(answer)) if answer == "Allow")
                })
            }
            _ => Err((METHOD_NOT_FOUND, "not supported by Ataraxia".into())),
        }
    }

    /// A server's question to the developer (MCP elicitation), asked in the chat a field at a
    /// time. Skipping a field that is required, or the confirmation of a form with none, declines.
    fn elicit(&self, params: &Value) -> Value {
        let Some(asker) = &self.asker else {
            return json!({ "action": "decline" });
        };
        let message = params
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("The server asks for something.");
        let ask = |question: String, options: Vec<String>, multi: bool| {
            asker(
                self.session,
                crate::domain::PermissionQuestion {
                    question,
                    header: self.server.clone(),
                    options: options
                        .into_iter()
                        .map(|label| crate::domain::QuestionOption {
                            label,
                            description: String::new(),
                        })
                        .collect(),
                    multi_select: multi,
                },
            )
        };
        // A link to open (the newer `url` mode): the developer opens it and says whether to go on.
        if params.get("mode").and_then(Value::as_str) == Some("url") {
            let url = params.get("url").and_then(Value::as_str).unwrap_or("");
            return match ask(
                format!("MCP server \"{}\": {message}\n\nOpen: {url}", self.server),
                vec!["Done, continue".into(), "Decline".into()],
                false,
            ) {
                Ok(Some(answer)) if answer == "Done, continue" => json!({ "action": "accept" }),
                Ok(_) => json!({ "action": "decline" }),
                Err(_) => json!({ "action": "cancel" }),
            };
        }
        let schema = params.get("requestedSchema").cloned().unwrap_or(json!({}));
        let required: Vec<&str> = schema
            .get("required")
            .and_then(Value::as_array)
            .map(|names| names.iter().filter_map(Value::as_str).collect())
            .unwrap_or_default();
        let fields: Vec<(String, Value)> = schema
            .get("properties")
            .and_then(Value::as_object)
            .map(|fields| {
                fields
                    .iter()
                    .map(|(name, field)| (name.clone(), field.clone()))
                    .collect()
            })
            .unwrap_or_default();
        let intro = format!("MCP server \"{}\": {message}", self.server);
        if fields.is_empty() {
            return match ask(intro, vec!["Accept".into(), "Decline".into()], false) {
                Ok(Some(answer)) if answer == "Accept" => {
                    json!({ "action": "accept", "content": {} })
                }
                Ok(_) => json!({ "action": "decline" }),
                Err(_) => json!({ "action": "cancel" }),
            };
        }
        let mut content = Map::new();
        for (index, (name, field)) in fields.iter().enumerate() {
            let label = field
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or(name.as_str());
            let mut question = if index == 0 {
                format!("{intro}\n\n{label}")
            } else {
                label.to_string()
            };
            if let Some(description) = field.get("description").and_then(Value::as_str) {
                question.push_str(&format!(" ({description})"));
            }
            let choices = field_choices(field);
            let multi = field.get("type").and_then(Value::as_str) == Some("array");
            let options: Vec<String> = choices.iter().map(|(label, _)| label.clone()).collect();
            let answer = match ask(question, options, multi) {
                Ok(answer) => answer,
                Err(_) => return json!({ "action": "cancel" }),
            };
            let Some(answer) = answer.filter(|answer| !answer.trim().is_empty()) else {
                if required.contains(&name.as_str()) {
                    return json!({ "action": "decline" });
                }
                continue;
            };
            match field_value(field, &choices, answer.trim()) {
                Some(value) => {
                    content.insert(name.clone(), value);
                }
                None => return json!({ "action": "decline" }),
            }
        }
        json!({ "action": "accept", "content": content })
    }
}

/// The choices of a form field, as (what is shown, what is sent).
fn field_choices(field: &Value) -> Vec<(String, Value)> {
    let item = if field.get("type").and_then(Value::as_str) == Some("array") {
        field.get("items").cloned().unwrap_or(Value::Null)
    } else {
        field.clone()
    };
    if item.get("type").and_then(Value::as_str) == Some("boolean") {
        return vec![("Yes".into(), json!(true)), ("No".into(), json!(false))];
    }
    for key in ["oneOf", "anyOf"] {
        if let Some(options) = item.get(key).and_then(Value::as_array) {
            return options
                .iter()
                .filter_map(|option| {
                    let value = option.get("const")?.clone();
                    let label = option
                        .get("title")
                        .and_then(Value::as_str)
                        .map(str::to_string)
                        .unwrap_or_else(|| {
                            value
                                .as_str()
                                .map(str::to_string)
                                .unwrap_or_else(|| value.to_string())
                        });
                    Some((label, value))
                })
                .collect();
        }
    }
    if let Some(values) = item.get("enum").and_then(Value::as_array) {
        let names = item.get("enumNames").and_then(Value::as_array);
        return values
            .iter()
            .enumerate()
            .map(|(index, value)| {
                let label = names
                    .and_then(|names| names.get(index))
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .unwrap_or_else(|| {
                        value
                            .as_str()
                            .map(str::to_string)
                            .unwrap_or_else(|| value.to_string())
                    });
                (label, value.clone())
            })
            .collect();
    }
    Vec::new()
}

/// What an answer is as the field's value; `None` when it is not one (a word for a number).
fn field_value(field: &Value, choices: &[(String, Value)], answer: &str) -> Option<Value> {
    if field.get("type").and_then(Value::as_str) == Some("array") {
        let picked: Option<Vec<Value>> = answer
            .split(',')
            .map(str::trim)
            .filter(|part| !part.is_empty())
            .map(|part| {
                choices
                    .iter()
                    .find(|(label, _)| label == part)
                    .map(|(_, value)| value.clone())
            })
            .collect();
        return picked.map(Value::Array);
    }
    if !choices.is_empty() {
        return choices
            .iter()
            .find(|(label, _)| label == answer)
            .map(|(_, value)| value.clone());
    }
    match field.get("type").and_then(Value::as_str) {
        Some("integer") => answer.parse::<i64>().ok().map(Value::from),
        Some("number") => answer
            .parse::<f64>()
            .ok()
            .and_then(serde_json::Number::from_f64)
            .map(Value::Number),
        _ => Some(Value::String(answer.to_string())),
    }
}

fn reply_frame(id: Value, answer: Answer) -> Value {
    match answer {
        Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
        Err((code, message)) => {
            json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
        }
    }
}

fn roots_of(folder: &Path) -> Value {
    match Url::from_directory_path(folder) {
        Ok(url) => json!([{ "uri": String::from(url), "name": "workspace" }]),
        Err(()) => json!([]),
    }
}

trait Transport: Send + Sync {
    /// Sends a request and waits for its answer; `sent` learns its id once it is on its way, so
    /// it can be [cancelled](Transport::cancel).
    fn call(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
        sent: &dyn Fn(u64),
    ) -> std::result::Result<Value, Failure>;
    fn request(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> std::result::Result<Value, Failure> {
        self.call(method, params, timeout, &|_| {})
    }
    /// Tells the server to stop request `id`, and stops waiting for it where the transport can.
    fn cancel(&self, id: u64);
    fn notify(&self, method: &str, params: Value);
    fn alive(&self) -> bool;
    fn pid(&self) -> Option<u32>;
    fn close(&self);
}

// ---------------------------------------------------------------------------------------------
// stdio

struct Stdio {
    client: Arc<RpcClient>,
    exit: Arc<Mutex<Option<ExitInfo>>>,
    name: String,
}

impl Stdio {
    fn spawn(
        name: &str,
        config: &Value,
        cwd: &Path,
        changed: Arc<AtomicBool>,
        answerer: Answerer,
    ) -> Result<Self> {
        let command = config
            .get("command")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let program = super::process::resolve_program(command).ok_or_else(|| {
            Error::new(
                ErrorCode::NotFound,
                format!(
                    "command not found: {command} (install it, or give its full path in the server's config)"
                ),
            )
        })?;
        let args = config
            .get("args")
            .and_then(Value::as_array)
            .map(|args| {
                args.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();
        let env = config
            .get("env")
            .and_then(Value::as_object)
            .map(|env| {
                env.iter()
                    .filter_map(|(key, value)| Some((key.clone(), value.as_str()?.to_string())))
                    .collect()
            })
            .unwrap_or_default();
        let env = with_cached_packages(command, env);
        let folder = config
            .get("cwd")
            .and_then(Value::as_str)
            .map(|dir| cwd.join(dir))
            .unwrap_or_else(|| cwd.to_path_buf());
        if !folder.is_dir() {
            return Err(Error::new(
                ErrorCode::NotFound,
                format!("the server's folder does not exist: {}", folder.display()),
            ));
        }
        let exit: Arc<Mutex<Option<ExitInfo>>> = Arc::new(Mutex::new(None));
        let me: Arc<OnceLock<Weak<RpcClient>>> = Arc::new(OnceLock::new());
        let handler_me = Arc::clone(&me);
        let handler_exit = Arc::clone(&exit);
        let client = RpcClient::spawn(
            &SpawnSpec {
                program,
                args,
                cwd: folder,
                env,
                env_remove: Vec::new(),
            },
            true,
            move |incoming| match incoming {
                Incoming::Request { id, method, params } => {
                    let Some(client) = handler_me.get().and_then(Weak::upgrade) else {
                        return;
                    };
                    // Answered on a thread of its own: a question to the developer takes a while,
                    // and this thread reads everything the server says.
                    let answerer = answerer.clone();
                    thread::spawn(move || {
                        let _ = match answerer.answer(&method, &params) {
                            Ok(result) => client.respond(&id, result),
                            Err((code, message)) => client.respond_error(&id, code, &message),
                        };
                    });
                }
                Incoming::Notification { method, params } => {
                    answerer.observe(&method, &params);
                    if method.ends_with("/list_changed") {
                        changed.store(true, Ordering::SeqCst);
                    }
                }
                Incoming::Closed(info) => *handler_exit.lock() = Some(info),
            },
        )?;
        let _ = me.set(Arc::downgrade(&client));
        Ok(Self {
            client,
            exit,
            name: name.to_string(),
        })
    }
}

impl Transport for Stdio {
    fn call(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
        sent: &dyn Fn(u64),
    ) -> std::result::Result<Value, Failure> {
        match self.client.request_with(
            method,
            params,
            Some(timeout),
            Some("notifications/cancelled"),
            sent,
        ) {
            Ok(value) => Ok(value),
            Err(error) if error.message == CANCELLED => Err(Failure::Cancelled),
            Err(error) => {
                // The exit is recorded before blocked requests are woken, so it is there when
                // it matters.
                let exit = self.exit.lock().clone();
                if let Some(info) = exit {
                    return Err(Failure::Lost(info.describe(&self.name)));
                }
                if !self.client.is_alive() {
                    return Err(Failure::Lost(error.message));
                }
                if error.message.ends_with("timed out") {
                    return Err(Failure::TimedOut(error.message));
                }
                // The client keeps only the text of a server's error.
                Err(Failure::Rpc(
                    if error
                        .message
                        .to_ascii_lowercase()
                        .contains("method not found")
                    {
                        METHOD_NOT_FOUND
                    } else {
                        -32603
                    },
                    error.message,
                ))
            }
        }
    }

    fn notify(&self, method: &str, params: Value) {
        let _ = if params.is_null() {
            self.client.notify_bare(method)
        } else {
            self.client.notify(method, params)
        };
    }

    fn cancel(&self, id: u64) {
        let _ = self.client.notify(
            "notifications/cancelled",
            json!({ "requestId": id, "reason": CANCELLED }),
        );
        self.client.abandon(id, CANCELLED);
    }

    fn alive(&self) -> bool {
        self.client.is_alive() && self.exit.lock().is_none()
    }

    fn pid(&self) -> Option<u32> {
        Some(self.client.pid())
    }

    fn close(&self) {
        self.client.kill();
    }
}

// ---------------------------------------------------------------------------------------------
// Remote servers: the authorization and the headers both transports send.

/// How a remote server is authorized.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Auth {
    /// The sign-in Ataraxia keeps for it.
    SignIn,
    /// An `Authorization` header of the developer's config.
    Header,
    /// None: a server that wants one can only be signed in to over https.
    None,
}

struct Remote {
    url: Url,
    /// The headers of the server's config.
    headers: Vec<(String, String)>,
    /// Where the app keeps the sign-in, when it is one it signs in to.
    oauth: Option<(PathBuf, Value)>,
    auth: Auth,
}

impl Remote {
    fn new(config: &Value, root: &Path) -> Result<Self> {
        let url = config
            .get("url")
            .and_then(Value::as_str)
            .and_then(|url| Url::parse(url).ok())
            .ok_or_else(|| Error::new(ErrorCode::Invalid, "the server's url is not valid"))?;
        let headers: Vec<(String, String)> = config
            .get("headers")
            .and_then(Value::as_object)
            .map(|headers| {
                headers
                    .iter()
                    .filter_map(|(name, value)| Some((name.clone(), value.as_str()?.to_string())))
                    .collect()
            })
            .unwrap_or_default();
        let oauth = mcp_oauth::signs_in(config).then(|| (root.to_path_buf(), config.clone()));
        let auth = if oauth.is_some() {
            Auth::SignIn
        } else if headers
            .iter()
            .any(|(name, _)| name.eq_ignore_ascii_case("authorization"))
        {
            Auth::Header
        } else {
            Auth::None
        };
        Ok(Self {
            url,
            headers,
            oauth,
            auth,
        })
    }

    fn bearer(&self, force: bool) -> Option<String> {
        let (root, config) = self.oauth.as_ref()?;
        mcp_oauth::bearer(root, config, force)
    }

    /// Sends a request built by `build` with the sign-in as it stands, and once more with a
    /// renewed one when the server refuses it.
    fn send(
        &self,
        agent: &Agent,
        build: impl Fn(Option<&str>) -> std::result::Result<ureq::http::Request<Vec<u8>>, String>,
    ) -> std::result::Result<ureq::http::Response<ureq::Body>, Failure> {
        let first = self.bearer(false);
        let run = |bearer: Option<&str>| {
            build(bearer)
                .and_then(|request| agent.run(request).map_err(|error| error.to_string()))
                .map_err(Failure::Lost)
        };
        let mut response = run(first.as_deref())?;
        if response.status().as_u16() == 401 {
            if let Some(fresh) = self
                .bearer(true)
                .filter(|fresh| Some(fresh) != first.as_ref())
            {
                response = run(Some(&fresh))?;
            }
        }
        if response.status().as_u16() == 401 {
            return Err(Failure::Unauthorized);
        }
        Ok(response)
    }

    fn request(
        &self,
        method: &str,
        url: &Url,
        accept: &str,
        extra: &[(String, String)],
        body: Vec<u8>,
        bearer: Option<&str>,
    ) -> std::result::Result<ureq::http::Request<Vec<u8>>, String> {
        let mut builder = ureq::http::Request::builder()
            .method(method)
            .uri(url.as_str())
            .header("accept", accept);
        if !body.is_empty() {
            builder = builder.header("content-type", "application/json");
        }
        for (name, value) in self.headers.iter().chain(extra) {
            // A signed-in server gets the sign-in, not a stale header of the same name.
            if bearer.is_some() && name.eq_ignore_ascii_case("authorization") {
                continue;
            }
            builder = builder.header(name, value);
        }
        if let Some(token) = bearer {
            builder = builder.header("authorization", format!("Bearer {token}"));
        }
        builder.body(body).map_err(|error| error.to_string())
    }

    /// Posts a message nobody waits an answer for (a reply to the server, a notification).
    fn post_quietly(&self, agent: &Agent, url: &Url, extra: &[(String, String)], message: &Value) {
        let body = message.to_string().into_bytes();
        let _ = self.send(agent, |bearer| {
            self.request(
                "POST",
                url,
                "application/json, text/event-stream",
                extra,
                body.clone(),
                bearer,
            )
        });
    }
}

fn header(response: &ureq::http::Response<ureq::Body>, name: &str) -> Option<String> {
    response
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
}

/// One event of a stream.
#[derive(Debug, Default, Clone, PartialEq)]
struct Event {
    name: String,
    data: String,
    /// The event's `id`, which a stream that broke is resumed after.
    id: Option<String>,
    /// How long to wait before connecting again, in milliseconds.
    retry: Option<u64>,
}

/// The next event of a stream: `Ok(None)` when it ends, an error when reading it failed (a timeout,
/// a connection that broke).
fn next_event(reader: &mut impl BufRead) -> std::io::Result<Option<Event>> {
    let mut event = Event::default();
    let mut data: Vec<String> = Vec::new();
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line)? == 0 {
            return Ok((!data.is_empty()).then(|| Event {
                data: data.join("\n"),
                ..event
            }));
        }
        let line = line.trim_end_matches(['\r', '\n']);
        if line.is_empty() {
            if data.is_empty() && event.id.is_none() && event.retry.is_none() {
                event.name.clear();
                continue;
            }
            event.data = data.join("\n");
            return Ok(Some(event));
        }
        let (field, value) = match line.split_once(':') {
            Some((field, value)) => (field, value.strip_prefix(' ').unwrap_or(value)),
            None => (line, ""),
        };
        match field {
            "data" => data.push(value.to_string()),
            "event" => event.name = value.trim().to_string(),
            "id" if !value.contains('\0') => event.id = Some(value.to_string()),
            "retry" => event.retry = value.trim().parse().ok(),
            _ => {}
        }
    }
}

/// Whether `value` is the id `id`, sent back as a number or (by some servers) as text.
fn same_id(value: Option<&Value>, id: u64) -> bool {
    match value {
        Some(Value::Number(number)) => number.as_u64() == Some(id),
        Some(Value::String(text)) => text.trim() == id.to_string(),
        _ => false,
    }
}

/// The reply to request `id` among one message or a batch of them.
fn reply_in(message: &Value, id: u64) -> Option<Value> {
    match message {
        Value::Array(items) => items.iter().find_map(|item| reply_in(item, id)),
        Value::Object(fields)
            if same_id(fields.get("id"), id)
                && (fields.contains_key("result") || fields.contains_key("error")) =>
        {
            Some(message.clone())
        }
        _ => None,
    }
}

/// The requests a server makes in a message or a batch: (id, method, params).
fn requests_in(message: &Value) -> Vec<(Value, String, Value)> {
    match message {
        Value::Array(items) => items.iter().flat_map(requests_in).collect(),
        Value::Object(fields) => match (
            fields.get("id").filter(|id| !id.is_null()),
            fields.get("method").and_then(Value::as_str),
        ) {
            (Some(id), Some(method)) => vec![(
                id.clone(),
                method.to_string(),
                fields.get("params").cloned().unwrap_or(Value::Null),
            )],
            _ => Vec::new(),
        },
        _ => Vec::new(),
    }
}

/// Whether a message (or a batch) says a list of the server's changed.
fn says_changed(message: &Value) -> bool {
    match message {
        Value::Array(items) => items.iter().any(says_changed),
        Value::Object(fields) => {
            fields.get("id").is_none_or(Value::is_null)
                && fields
                    .get("method")
                    .and_then(Value::as_str)
                    .is_some_and(|method| method.ends_with("/list_changed"))
        }
        _ => false,
    }
}

fn rpc_outcome(reply: Value) -> std::result::Result<Value, Failure> {
    match reply.get("error") {
        Some(error) => Err(rpc_failure(error)),
        None => Ok(reply.get("result").cloned().unwrap_or(Value::Null)),
    }
}

/// What a refused request says about why.
fn status_failure(status: u16, response: ureq::http::Response<ureq::Body>) -> Failure {
    let mut text = String::new();
    let _ = response
        .into_body()
        .into_reader()
        .take(500)
        .read_to_string(&mut text);
    Failure::Status(status, text.trim().to_string())
}

/// Whether an error of `ureq` (or of reading its body) is a timeout.
fn timed_out(text: &str) -> bool {
    let text = text.to_ascii_lowercase();
    text.contains("timeout") || text.contains("timed out")
}

/// Answers, on a thread of its own, what a remote server asked (a question to the developer takes
/// a while), by posting the reply to `url`.
fn answer_remotely(
    remote: &Arc<Remote>,
    agent: &Agent,
    url: &Url,
    extra: Vec<(String, String)>,
    answerer: &Answerer,
    message: &Value,
) {
    for (id, method, params) in requests_in(message) {
        let (remote, agent, url, extra, answerer) = (
            Arc::clone(remote),
            agent.clone(),
            url.clone(),
            extra.clone(),
            answerer.clone(),
        );
        thread::spawn(move || {
            let reply = reply_frame(id, answerer.answer(&method, &params));
            remote.post_quietly(&agent, &url, &extra, &reply);
        });
    }
}

type Stream = BufReader<Box<dyn Read + Send>>;

fn stream_of(response: ureq::http::Response<ureq::Body>) -> Stream {
    BufReader::new(Box::new(response.into_body().into_reader()))
}

fn is_event_stream(response: &ureq::http::Response<ureq::Body>) -> bool {
    header(response, "content-type")
        .is_some_and(|kind| kind.to_ascii_lowercase().starts_with("text/event-stream"))
}

// ---------------------------------------------------------------------------------------------
// Streamable HTTP

struct Http {
    remote: Arc<Remote>,
    agent: Agent,
    /// For the standing stream the server talks on outside an answer.
    listen_agent: Agent,
    session: Mutex<Option<String>>,
    protocol: Mutex<Option<String>>,
    next_id: AtomicU64,
    closed: AtomicBool,
    answerer: Answerer,
    changed: Arc<AtomicBool>,
    /// Requests the agent gave up on, not answered yet.
    cancelled: Mutex<std::collections::HashSet<u64>>,
}

impl Http {
    fn new(
        remote: Remote,
        agent: Agent,
        listen_agent: Agent,
        answerer: Answerer,
        changed: Arc<AtomicBool>,
    ) -> Self {
        Self {
            remote: Arc::new(remote),
            agent,
            listen_agent,
            session: Mutex::new(None),
            protocol: Mutex::new(None),
            next_id: AtomicU64::new(1),
            closed: AtomicBool::new(false),
            answerer,
            changed,
            cancelled: Mutex::new(std::collections::HashSet::new()),
        }
    }

    fn extra_headers(&self) -> Vec<(String, String)> {
        let mut extra = Vec::new();
        if let Some(session) = self.session.lock().clone() {
            extra.push(("mcp-session-id".to_string(), session));
        }
        if let Some(protocol) = self.protocol.lock().clone() {
            extra.push(("mcp-protocol-version".to_string(), protocol));
        }
        extra
    }

    /// What the server said that is not an answer: a question is answered, a change is noted.
    fn heard(&self, message: &Value) {
        self.answerer.observe_frame(message);
        answer_remotely(
            &self.remote,
            &self.agent,
            &self.remote.url,
            self.extra_headers(),
            &self.answerer,
            message,
        );
        if says_changed(message) {
            self.changed.store(true, Ordering::SeqCst);
        }
    }

    /// Opens the stream again after event `last` (a GET with `Last-Event-ID`), on `agent`.
    fn reopen(
        &self,
        agent: &Agent,
        last: Option<&str>,
    ) -> std::result::Result<ureq::http::Response<ureq::Body>, Failure> {
        let mut extra = self.extra_headers();
        if let Some(last) = last {
            extra.push(("last-event-id".to_string(), last.to_string()));
        }
        self.remote.send(agent, |bearer| {
            self.remote.request(
                "GET",
                &self.remote.url,
                "text/event-stream",
                &extra,
                Vec::new(),
                bearer,
            )
        })
    }

    /// Reads a stream until the answer to `id`. A stream that breaks before it is resumed after its
    /// last event, when the server numbered them.
    fn read_answer(&self, mut reader: Stream, id: u64) -> std::result::Result<Value, Failure> {
        let mut last: Option<String> = None;
        let mut resumed = 0;
        loop {
            loop {
                match next_event(&mut reader) {
                    Ok(Some(event)) => {
                        if event.id.is_some() {
                            last = event.id.filter(|id| !id.is_empty());
                        }
                        if let Ok(message) = serde_json::from_str::<Value>(&event.data) {
                            self.heard(&message);
                            if let Some(reply) = reply_in(&message, id) {
                                return Ok(reply);
                            }
                        }
                        if self.cancelled.lock().remove(&id) {
                            return Err(Failure::Cancelled);
                        }
                    }
                    Ok(None) => break,
                    Err(error) if timed_out(&error.to_string()) => {
                        return Err(Failure::TimedOut(error.to_string()));
                    }
                    Err(_) => break,
                }
            }
            if self.cancelled.lock().remove(&id) {
                return Err(Failure::Cancelled);
            }
            let Some(after) = last.clone().filter(|_| resumed < 3) else {
                return Err(Failure::Lost(
                    "the server's stream ended before the answer".into(),
                ));
            };
            resumed += 1;
            match self.reopen(&self.agent, Some(&after)) {
                Ok(response) if response.status().is_success() && is_event_stream(&response) => {
                    reader = stream_of(response);
                }
                _ => {
                    return Err(Failure::Lost(
                        "the server's stream broke before the answer and could not be resumed"
                            .into(),
                    ));
                }
            }
        }
    }

    fn post(
        &self,
        message: &Value,
        id: Option<u64>,
    ) -> std::result::Result<Option<Value>, Failure> {
        let body = message.to_string().into_bytes();
        let extra = self.extra_headers();
        let had_session = extra.iter().any(|(name, _)| name == "mcp-session-id");
        let response = self.remote.send(&self.agent, |bearer| {
            self.remote.request(
                "POST",
                &self.remote.url,
                "application/json, text/event-stream",
                &extra,
                body.clone(),
                bearer,
            )
        })?;
        let status = response.status().as_u16();
        if !(200..300).contains(&status) {
            let failure = status_failure(status, response);
            // A server that forgot the session: 404 says so; some say it with a 400 that names it.
            if let Failure::Status(code, text) = &failure {
                let about_session = text.to_ascii_lowercase().contains("session");
                if had_session && (*code == 404 || (*code == 400 && about_session)) {
                    return Err(Failure::Expired);
                }
            }
            return Err(failure);
        }
        if let Some(session) = header(&response, "mcp-session-id") {
            *self.session.lock() = Some(session);
        }
        let Some(id) = id else { return Ok(None) };
        if is_event_stream(&response) {
            return self.read_answer(stream_of(response), id).map(Some);
        }
        let mut text = String::new();
        stream_of(response)
            .read_to_string(&mut text)
            .map_err(|error| {
                if timed_out(&error.to_string()) {
                    Failure::TimedOut(error.to_string())
                } else {
                    Failure::Lost(error.to_string())
                }
            })?;
        let message: Value = serde_json::from_str(&text)
            .map_err(|_| Failure::Lost("the server's answer is not JSON".into()))?;
        match reply_in(&message, id) {
            Some(reply) => Ok(Some(reply)),
            None => Err(Failure::Lost(
                "the server's answer has no reply to the request".into(),
            )),
        }
    }

    /// Opens the stream a server talks on outside an answer (its questions, the lists that
    /// changed), and keeps it open, resuming after its last event, while the connection lasts. A
    /// server that does not offer one (405) is not asked again.
    fn listen(self: &Arc<Self>) {
        let me = Arc::downgrade(self);
        thread::spawn(move || {
            let mut last: Option<String> = None;
            let mut failures = 0u32;
            let mut retry = 2000;
            loop {
                let started = Instant::now();
                let (response, wait) = {
                    let Some(http) = me.upgrade() else { return };
                    if http.closed.load(Ordering::SeqCst) {
                        return;
                    }
                    match http.reopen(&http.listen_agent, last.as_deref()) {
                        Ok(response) => (Some(response), 0),
                        Err(_) => (None, 2000 * u64::from(failures + 1)),
                    }
                };
                let delay = match response {
                    Some(response)
                        if response.status().is_success() && is_event_stream(&response) =>
                    {
                        let mut reader = stream_of(response);
                        while let Ok(Some(event)) = next_event(&mut reader) {
                            failures = 0;
                            if event.id.is_some() {
                                last = event.id.filter(|id| !id.is_empty());
                            }
                            if let Some(wait) = event.retry {
                                retry = wait;
                            }
                            let Some(http) = me.upgrade() else { return };
                            if http.closed.load(Ordering::SeqCst) {
                                return;
                            }
                            if let Ok(message) = serde_json::from_str::<Value>(&event.data) {
                                http.heard(&message);
                            }
                        }
                        if started.elapsed() < Duration::from_secs(1) {
                            failures = failures.saturating_add(1);
                        } else {
                            failures = 0;
                        }
                        retry.max(1000 * u64::from(failures))
                    }
                    Some(response) if response.status().is_success() => return,
                    Some(response) if matches!(response.status().as_u16(), 404 | 405) => return,
                    _ => {
                        failures = failures.saturating_add(1);
                        retry.max(wait).max(2000 * u64::from(failures))
                    }
                };
                thread::sleep(Duration::from_millis(delay.clamp(250, 30_000)));
            }
        });
    }
}

impl Transport for Http {
    fn call(
        &self,
        method: &str,
        params: Value,
        _timeout: Duration,
        sent: &dyn Fn(u64),
    ) -> std::result::Result<Value, Failure> {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let message = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
        sent(id);
        if self.cancelled.lock().remove(&id) {
            return Err(Failure::Cancelled);
        }
        let reply = self.post(&message, Some(id));
        if self.cancelled.lock().remove(&id) {
            return Err(Failure::Cancelled);
        }
        let reply = match reply {
            Ok(Some(reply)) => reply,
            Ok(None) => return Err(Failure::Lost("no answer".into())),
            Err(Failure::Lost(why)) if timed_out(&why) => {
                return Err(self.timed_out(id, method, why));
            }
            Err(Failure::TimedOut(why)) => return Err(self.timed_out(id, method, why)),
            Err(failure) => return Err(failure),
        };
        if method == "initialize" {
            if let Some(version) = reply
                .get("result")
                .and_then(|result| result.get("protocolVersion"))
                .and_then(Value::as_str)
            {
                *self.protocol.lock() = Some(version.to_string());
            }
        }
        rpc_outcome(reply)
    }

    fn cancel(&self, id: u64) {
        self.cancelled.lock().insert(id);
        self.notify(
            "notifications/cancelled",
            json!({ "requestId": id, "reason": CANCELLED }),
        );
    }

    fn notify(&self, method: &str, params: Value) {
        let mut message = json!({ "jsonrpc": "2.0", "method": method });
        if !params.is_null() {
            message["params"] = params;
        }
        let _ = self.post(&message, None);
    }

    fn alive(&self) -> bool {
        !self.closed.load(Ordering::SeqCst)
    }

    fn pid(&self) -> Option<u32> {
        None
    }

    fn close(&self) {
        if self.closed.swap(true, Ordering::SeqCst) {
            return;
        }
        // Tell the server the session is over, when it gave one; nobody waits for the answer.
        let extra = self.extra_headers();
        if extra.iter().any(|(name, _)| name == "mcp-session-id") {
            let _ = self.remote.send(&self.agent, |bearer| {
                self.remote.request(
                    "DELETE",
                    &self.remote.url,
                    "application/json",
                    &extra,
                    Vec::new(),
                    bearer,
                )
            });
        }
    }
}

impl Http {
    fn timed_out(&self, id: u64, method: &str, why: String) -> Failure {
        self.notify(
            "notifications/cancelled",
            json!({ "requestId": id, "reason": format!("{method} timed out") }),
        );
        Failure::TimedOut(why)
    }
}

// ---------------------------------------------------------------------------------------------
// The older HTTP+SSE transport: answers arrive on a stream opened with GET.

type Waiting = Arc<Mutex<HashMap<u64, Sender<Value>>>>;

struct Sse {
    remote: Arc<Remote>,
    agent: Agent,
    endpoint: Url,
    waiting: Waiting,
    open: Arc<AtomicBool>,
    next_id: AtomicU64,
}

impl Sse {
    fn connect(
        remote: Remote,
        agent: Agent,
        stream_agent: Agent,
        answerer: Answerer,
        changed: Arc<AtomicBool>,
    ) -> std::result::Result<Self, Failure> {
        let remote = Arc::new(remote);
        let response = remote.send(&stream_agent, |bearer| {
            remote.request(
                "GET",
                &remote.url,
                "text/event-stream",
                &[],
                Vec::new(),
                bearer,
            )
        })?;
        let status = response.status().as_u16();
        if !(200..300).contains(&status) {
            return Err(status_failure(status, response));
        }
        let waiting: Waiting = Arc::new(Mutex::new(HashMap::new()));
        let open = Arc::new(AtomicBool::new(true));
        let (endpoint_tx, endpoint_rx) = mpsc::channel::<String>();
        let reader_waiting = Arc::clone(&waiting);
        let reader_open = Arc::clone(&open);
        let reader_remote = Arc::clone(&remote);
        let reader_agent = agent.clone();
        thread::spawn(move || {
            let mut reader = stream_of(response);
            let mut endpoint: Option<Url> = None;
            while let Ok(Some(event)) = next_event(&mut reader) {
                if !reader_open.load(Ordering::SeqCst) {
                    break;
                }
                if event.name == "endpoint" {
                    if let Ok(url) = reader_remote.url.join(event.data.trim()) {
                        endpoint = Some(url);
                    }
                    let _ = endpoint_tx.send(event.data);
                    continue;
                }
                let Ok(message) = serde_json::from_str::<Value>(&event.data) else {
                    continue;
                };
                if let Some(endpoint) = &endpoint {
                    answer_remotely(
                        &reader_remote,
                        &reader_agent,
                        endpoint,
                        Vec::new(),
                        &answerer,
                        &message,
                    );
                }
                answerer.observe_frame(&message);
                if says_changed(&message) {
                    changed.store(true, Ordering::SeqCst);
                }
                let replies: Vec<Value> = match &message {
                    Value::Array(items) => items.clone(),
                    other => vec![other.clone()],
                };
                for reply in replies {
                    let is_reply = reply.get("method").is_none();
                    let id = reply.get("id").and_then(|id| match id {
                        Value::Number(number) => number.as_u64(),
                        Value::String(text) => text.trim().parse().ok(),
                        _ => None,
                    });
                    if let (true, Some(id)) = (is_reply, id) {
                        if let Some(sender) = reader_waiting.lock().remove(&id) {
                            let _ = sender.send(reply);
                        }
                    }
                }
            }
            reader_open.store(false, Ordering::SeqCst);
            // Whoever still waits learns the stream is gone.
            reader_waiting.lock().clear();
        });
        let endpoint = endpoint_rx
            .recv_timeout(Duration::from_secs(30))
            .map_err(|_| Failure::Lost("the server's stream gave no endpoint to post to".into()))?;
        let endpoint = remote
            .url
            .join(endpoint.trim())
            .map_err(|error| Failure::Lost(format!("the server gave a bad endpoint: {error}")))?;
        Ok(Self {
            remote,
            agent,
            endpoint,
            waiting,
            open,
            next_id: AtomicU64::new(1),
        })
    }

    fn post(&self, message: &Value) -> std::result::Result<(), Failure> {
        let body = message.to_string().into_bytes();
        let response = self.remote.send(&self.agent, |bearer| {
            self.remote.request(
                "POST",
                &self.endpoint,
                "application/json",
                &[],
                body.clone(),
                bearer,
            )
        })?;
        let status = response.status().as_u16();
        if !(200..300).contains(&status) {
            return Err(status_failure(status, response));
        }
        Ok(())
    }
}

impl Transport for Sse {
    fn call(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
        sent: &dyn Fn(u64),
    ) -> std::result::Result<Value, Failure> {
        if !self.alive() {
            return Err(Failure::Lost("the server's stream closed".into()));
        }
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (sender, receiver) = mpsc::channel();
        self.waiting.lock().insert(id, sender);
        let message = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
        if let Err(failure) = self.post(&message) {
            self.waiting.lock().remove(&id);
            return Err(failure);
        }
        sent(id);
        match receiver.recv_timeout(timeout) {
            Ok(reply) if reply.get(CANCELLED).is_some() => Err(Failure::Cancelled),
            Ok(reply) => rpc_outcome(reply),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                self.waiting.lock().remove(&id);
                self.notify(
                    "notifications/cancelled",
                    json!({ "requestId": id, "reason": format!("{method} timed out") }),
                );
                Err(Failure::TimedOut(format!("{method} timed out")))
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                Err(Failure::Lost("the server's stream closed".into()))
            }
        }
    }

    fn cancel(&self, id: u64) {
        self.notify(
            "notifications/cancelled",
            json!({ "requestId": id, "reason": CANCELLED }),
        );
        if let Some(sender) = self.waiting.lock().remove(&id) {
            let _ = sender.send(json!({ CANCELLED: true }));
        }
    }

    fn notify(&self, method: &str, params: Value) {
        let mut message = json!({ "jsonrpc": "2.0", "method": method });
        if !params.is_null() {
            message["params"] = params;
        }
        let _ = self.post(&message);
    }

    fn alive(&self) -> bool {
        self.open.load(Ordering::SeqCst)
    }

    fn pid(&self) -> Option<u32> {
        None
    }

    fn close(&self) {
        // The reader stops at the next event; the connection goes with the process otherwise.
        self.open.store(false, Ordering::SeqCst);
        self.waiting.lock().clear();
    }
}

// ---------------------------------------------------------------------------------------------
// The hub

/// A server's transport, as its config says.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Stdio,
    Http,
    Sse,
}

fn kind_of(config: &Value) -> Kind {
    if config.get("command").is_some() {
        return Kind::Stdio;
    }
    let declared = config
        .get("type")
        .or_else(|| config.get("transport"))
        .and_then(Value::as_str)
        .map(str::to_ascii_lowercase);
    match declared.as_deref() {
        Some("sse") => Kind::Sse,
        Some(_) => Kind::Http,
        None if super::config::remote_transport(config.get("url")) == "sse" => Kind::Sse,
        None => Kind::Http,
    }
}

/// What a server said about itself when the connection opened.
#[derive(Debug, Clone, Default)]
struct Hello {
    capabilities: Value,
    instructions: Option<String>,
    info: Value,
}

impl Hello {
    /// Whether the server offers `what` (`tools`, `resources`, `prompts`). A server that declared
    /// no capabilities at all is asked anyway.
    fn offers(&self, what: &str) -> bool {
        match self.capabilities.as_object() {
            Some(capabilities) if !capabilities.is_empty() => capabilities.contains_key(what),
            _ => true,
        }
    }
}

struct Link {
    transport: Arc<dyn Transport>,
    hello: Hello,
    /// Seconds since the epoch, when it was opened.
    started_at: u64,
}

struct Server {
    name: String,
    /// The config as written: what tells a change apart.
    raw: Value,
    resolved: Resolved,
    link: Mutex<Option<Link>>,
    /// Held while a connection opens, so two calls do not start the server twice.
    opening: Mutex<()>,
    last_error: Mutex<Option<String>>,
    /// The tools of the open connection.
    tools: Mutex<Option<Vec<Value>>>,
    /// The server said one of its lists changed.
    changed: Arc<AtomicBool>,
    subscriptions: Arc<Mutex<HashSet<String>>>,
    subscription_gate: Mutex<()>,
    retired: Arc<AtomicBool>,
    /// The start that runs in the background, or ran last.
    attempt: Mutex<Option<Arc<Attempt>>>,
    /// Which of its tools the agent may use.
    rule: Mutex<ToolRule>,
}

/// One start of a server, which every caller that needs the server waits for instead of
/// starting it again.
#[derive(Default)]
struct Attempt {
    outcome: Mutex<Option<std::result::Result<(), String>>>,
    done: parking_lot::Condvar,
}

impl Attempt {
    fn finish(&self, outcome: std::result::Result<(), String>) {
        *self.outcome.lock() = Some(outcome);
        self.done.notify_all();
    }

    fn finished(&self) -> bool {
        self.outcome.lock().is_some()
    }

    /// The outcome, or `None` when the start is still going on after `window`.
    fn wait(&self, window: Duration) -> Option<std::result::Result<(), String>> {
        let deadline = Instant::now() + window;
        let mut outcome = self.outcome.lock();
        while outcome.is_none() {
            if self.done.wait_until(&mut outcome, deadline).timed_out() {
                break;
            }
        }
        outcome.clone()
    }
}

fn blocked_message(server: &str, tool: &str) -> String {
    format!(
        "\"{tool}\" of \"{server}\" is turned off by the developer (Settings > Skills & MCP > MCP servers). Use another tool, or ask them to allow it."
    )
}

/// Whether a tool of a server is one the developer lets the agent use.
fn allowed(rule: &ToolRule, tool: &Value) -> bool {
    tool.get("name")
        .and_then(Value::as_str)
        .is_some_and(|name| rule.allows(name))
}

/// Whether listing what servers offer may start the ones that are not running.
#[derive(Clone, Copy)]
enum StartPolicy {
    /// Start them, waiting a short while for each (a tool the agent asked for).
    Window,
    /// Leave them alone (the composer's pickers: opening one is not a use of the server).
    Never,
}

/// Where a server stands after being asked to start.
enum Started {
    Ready,
    /// Still starting when the wait ended; it goes on in the background.
    Starting,
    Failed(String),
}

impl Server {
    fn new(name: &str, raw: Value, env: &dyn Fn(&str) -> Option<String>) -> Self {
        let (raw, rule) = split_rule(&raw);
        Self {
            name: name.to_string(),
            resolved: resolve(&raw, env),
            raw,
            link: Mutex::new(None),
            opening: Mutex::new(()),
            last_error: Mutex::new(None),
            tools: Mutex::new(None),
            changed: Arc::new(AtomicBool::new(false)),
            subscriptions: Arc::default(),
            subscription_gate: Mutex::new(()),
            retired: Arc::default(),
            attempt: Mutex::new(None),
            rule: Mutex::new(rule),
        }
    }

    fn rule(&self) -> ToolRule {
        self.rule.lock().clone()
    }

    /// Whether a start is going on now.
    fn starting(&self) -> bool {
        self.attempt
            .lock()
            .as_ref()
            .is_some_and(|attempt| !attempt.finished())
    }

    fn config(&self) -> &Value {
        &self.resolved.config
    }

    fn drop_link(&self) {
        if let Some(link) = self.link.lock().take() {
            link.transport.close();
        }
        *self.tools.lock() = None;
    }

    /// Drops the connection that failed, and only that one: another caller may already have opened
    /// a new one, which a failure of the old one says nothing about.
    fn drop_if(&self, failed: &Arc<dyn Transport>) {
        let mut link = self.link.lock();
        if link
            .as_ref()
            .is_some_and(|link| Arc::ptr_eq(&link.transport, failed))
        {
            let current = link.take();
            drop(link);
            *self.tools.lock() = None;
            if let Some(current) = current {
                current.transport.close();
            }
        } else {
            drop(link);
            failed.close();
        }
    }

    fn retire(&self) {
        self.retired.store(true, Ordering::Release);
        self.drop_link();
    }

    fn hello(&self) -> Option<Hello> {
        self.link.lock().as_ref().map(|link| link.hello.clone())
    }

    fn connected(&self) -> bool {
        self.link
            .lock()
            .as_ref()
            .is_some_and(|link| link.transport.alive())
    }
}

/// Reads a chat's servers again, as Settings and the config files say now. `None` when they
/// cannot be read (the old ones are kept).
pub type Resolver = Arc<dyn Fn() -> Option<Map<String, Value>> + Send + Sync>;

struct Chat {
    session: SessionId,
    cwd: PathBuf,
    servers: Mutex<BTreeMap<String, Arc<Server>>>,
    listeners: Arc<ResourceListeners>,
    resolver: Option<Resolver>,
    synced: Mutex<Instant>,
    /// Held while the servers are read again, so two calls do not each build the same new servers
    /// and leave one set running with nobody to stop it.
    sync_gate: Mutex<()>,
}

impl Chat {
    fn servers(&self) -> Vec<Arc<Server>> {
        self.servers.lock().values().cloned().collect()
    }
}

/// One server of a running chat, as the app's list of MCP processes shows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServerState {
    pub session: SessionId,
    pub name: String,
    pub remote: bool,
    /// The process of a stdio server that runs, and when it started (seconds since the epoch).
    pub process: Option<(u32, u64)>,
    pub connected: bool,
    /// A start is going on in the background.
    pub starting: bool,
    pub error: Option<String>,
}

pub struct McpHub {
    /// The app's data folder: the saved sign-ins, the known tools and the files read from
    /// resources are under it.
    root: PathBuf,
    chats: Mutex<HashMap<SessionId, Arc<Chat>>>,
    agent: Agent,
    stream_agent: Agent,
    timeouts: Timeouts,
    env: EnvLookup,
    /// Puts a server's questions to the developer (set once the app's chats can be asked).
    asker: OnceLock<Asker>,
    sampling: Option<SamplingClient>,
    running: Mutex<HashMap<CallKey, Arc<Mutex<RunningCall>>>>,
    /// The hub itself, for the starts that go on after the call that asked for them has answered.
    me: OnceLock<Weak<McpHub>>,
}

type EnvLookup = Arc<dyn Fn(&str) -> Option<String> + Send + Sync>;
type CallKey = (SessionId, String);
/// A connection to a server, and the HTTP one that holds its standing stream, if it has one.
type Connection = (Arc<dyn Transport>, Option<Arc<Http>>);

type ToolReply = std::result::Result<Value, Failure>;

#[derive(Default)]
struct RunningCall {
    cancelled: bool,
    reply: Option<Sender<ToolReply>>,
    sent: Option<(Arc<dyn Transport>, u64)>,
}

fn cancel_call(call: &Mutex<RunningCall>) {
    let (reply, sent) = {
        let mut call = call.lock();
        call.cancelled = true;
        (call.reply.take(), call.sent.take())
    };
    if let Some(reply) = reply {
        let _ = reply.send(Err(Failure::Cancelled));
    }
    if let Some((transport, id)) = sent {
        thread::spawn(move || transport.cancel(id));
    }
}

fn run_tool(
    call: Arc<Mutex<RunningCall>>,
    transport: Arc<dyn Transport>,
    params: Value,
    timeout: Duration,
) -> ToolReply {
    let (reply, result) = mpsc::channel();
    {
        let mut state = call.lock();
        if state.cancelled {
            return Err(Failure::Cancelled);
        }
        state.reply = Some(reply.clone());
    }
    // The caller can finish on cancellation even if a remote server never sends a reply.
    let worker = Arc::clone(&call);
    thread::spawn(move || {
        if worker.lock().cancelled {
            return;
        }
        let outcome = transport.call("tools/call", params, timeout, &|id| {
            let mut state = worker.lock();
            if state.cancelled {
                drop(state);
                transport.cancel(id);
            } else {
                state.sent = Some((Arc::clone(&transport), id));
            }
        });
        let _ = reply.send(outcome);
    });
    let Ok(outcome) = result.recv_timeout(timeout + Duration::from_secs(1)) else {
        cancel_call(&call);
        return Err(Failure::TimedOut("the tool call did not finish".into()));
    };
    let mut state = call.lock();
    state.reply = None;
    state.sent = None;
    if state.cancelled {
        Err(Failure::Cancelled)
    } else {
        outcome
    }
}

/// How long the standing stream of a remote server is read before it is opened again (a closed
/// connection is noticed within that time).
const LISTEN_FOR: Duration = Duration::from_secs(300);

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or_default()
}

fn short(text: &str, limit: usize) -> String {
    let line = text.split("\n\n").next().unwrap_or(text).trim();
    let line = line.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() <= limit {
        return line;
    }
    let mut cut: String = line.chars().take(limit).collect();
    cut.push('…');
    cut
}

fn http_agent(body_timeout: Option<Duration>) -> Agent {
    Agent::config_builder()
        .max_redirects(3)
        .redirect_auth_headers(RedirectAuthHeaders::SameHost)
        .http_status_as_error(false)
        .timeout_connect(Some(Duration::from_secs(15)))
        .timeout_send_request(Some(Duration::from_secs(30)))
        .timeout_recv_response(body_timeout)
        .timeout_recv_body(body_timeout)
        .build()
        .into()
}

pub fn sign_in_text(name: &str) -> String {
    format!(
        "The MCP server \"{name}\" needs signing in (it refused the sign-in Ataraxia holds, or \
         there is none). Ask the developer to sign in to it in Ataraxia: Settings > Skills & MCP \
         > MCP servers > Sign in. It works at once, in this chat too; it is not set up in any \
         agent's own settings."
    )
}

/// What went wrong with a server, said so the agent (and the developer) can act on it.
fn describe(server: &Server, failure: &Failure) -> String {
    let name = &server.name;
    let mut text = match failure {
        Failure::Lost(why) => format!("the MCP server \"{name}\" is not reachable: {why}"),
        Failure::Status(code, body) if body.is_empty() => {
            format!("the MCP server \"{name}\" answered HTTP {code}")
        }
        Failure::Status(code, body) => {
            format!(
                "the MCP server \"{name}\" answered HTTP {code}: {}",
                short(body, 300)
            )
        }
        Failure::Expired => format!("the MCP server \"{name}\" ended its session"),
        Failure::Unauthorized => match Remote::new(server.config(), Path::new("/")).map(|r| r.auth)
        {
            Ok(Auth::Header) => format!(
                "the MCP server \"{name}\" refused the Authorization header of its config (HTTP \
                 401); the token in it may have expired. The developer updates it in Ataraxia: \
                 Settings > Skills & MCP > MCP servers."
            ),
            Ok(Auth::None) => format!(
                "the MCP server \"{name}\" wants authorization (HTTP 401), and Ataraxia signs in \
                 only to https servers. Give it an Authorization header in its config, or its https \
                 address."
            ),
            _ => sign_in_text(name),
        },
        Failure::Rpc(_, why) => format!("the MCP server \"{name}\" answered with an error: {why}"),
        Failure::Cancelled => {
            format!(
                "the call to the MCP server \"{name}\" was cancelled; the server was told to stop"
            )
        }
        Failure::TimedOut(why) => {
            format!("the MCP server \"{name}\" did not answer in time ({why}); it was told to stop")
        }
    };
    if !server.resolved.missing.is_empty() && !matches!(failure, Failure::Rpc(..)) {
        text.push_str(&format!(
            ". Its config names environment variables that have no value in Ataraxia: {} (an app \
             opened from the Dock does not see the variables of the shell)",
            server.resolved.missing.join(", ")
        ));
    }
    text
}

/// The kind of list a server keeps, with the method that reads it and the key of its items.
#[derive(Debug, Clone, Copy)]
enum Listing {
    Tools,
    Resources,
    Templates,
    Prompts,
}

impl Listing {
    fn method(self) -> &'static str {
        match self {
            Listing::Tools => "tools/list",
            Listing::Resources => "resources/list",
            Listing::Templates => "resources/templates/list",
            Listing::Prompts => "prompts/list",
        }
    }

    fn key(self) -> &'static str {
        match self {
            Listing::Tools => "tools",
            Listing::Resources => "resources",
            Listing::Templates => "resourceTemplates",
            Listing::Prompts => "prompts",
        }
    }

    fn capability(self) -> &'static str {
        match self {
            Listing::Tools => "tools",
            Listing::Resources | Listing::Templates => "resources",
            Listing::Prompts => "prompts",
        }
    }
}

pub const PROMPT_PREFIX: &str = "mcp__";

fn command_part(name: &str) -> String {
    let bytes = name.as_bytes();
    bytes
        .iter()
        .copied()
        .enumerate()
        .map(|(index, byte)| {
            let single_underscore = byte == b'_'
                && index > 0
                && index + 1 < bytes.len()
                && bytes[index - 1] != b'_'
                && bytes[index + 1] != b'_';
            if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.') || single_underscore {
                char::from(byte).to_string()
            } else {
                format!(":{byte:02X}")
            }
        })
        .collect()
}

fn decode_command_part(part: &str) -> Option<String> {
    let mut bytes = Vec::new();
    let mut rest = part;
    while let Some((before, after)) = rest.split_once(':') {
        bytes.extend_from_slice(before.as_bytes());
        bytes.push(u8::from_str_radix(after.get(..2)?, 16).ok()?);
        rest = after.get(2..)?;
    }
    bytes.extend_from_slice(rest.as_bytes());
    String::from_utf8(bytes).ok()
}

fn prompt_argument_names(prompt: &Value) -> impl Iterator<Item = &str> {
    prompt
        .get("arguments")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|argument| argument.get("name")?.as_str())
}

/// How long what a resource held stays on disk after its chat last saved something.
const SAVED_FILES_KEPT_FOR: Duration = Duration::from_secs(7 * 24 * 3600);

/// Removes the folders of saved resources (`mcp-files/<chat>`) that nothing has written to for
/// `keep`. A chat that was stopped can still be resumed and read what it was given, so they are
/// not removed with its servers.
fn prune_saved_files(root: &Path, keep: Duration) {
    let Ok(entries) = std::fs::read_dir(root.join("mcp-files")) else {
        return;
    };
    for entry in entries.flatten() {
        let old = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|modified| modified.elapsed().ok())
            .is_some_and(|age| age >= keep);
        if old && entry.path().is_dir() {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

impl McpHub {
    pub fn new(root: PathBuf) -> Self {
        Self::with_timeouts(root, Timeouts::default())
    }

    pub fn with_timeouts(root: PathBuf, timeouts: Timeouts) -> Self {
        prune_saved_files(&root, SAVED_FILES_KEPT_FOR);
        Self {
            root,
            chats: Mutex::new(HashMap::new()),
            agent: http_agent(Some(timeouts.call)),
            // The older transport's stream stays open as long as the connection.
            stream_agent: http_agent(None),
            timeouts,
            env: Arc::new(process_env),
            asker: OnceLock::new(),
            sampling: SamplingClient::from_environment(),
            running: Mutex::new(HashMap::new()),
            me: OnceLock::new(),
        }
    }

    /// Lets a server start in the background: without this a call that needs one starts it and
    /// waits for it as long as it takes.
    pub fn attach(self: &Arc<Self>) {
        let _ = self.me.set(Arc::downgrade(self));
    }

    /// Lets servers ask the developer (MCP elicitation), in the chat that runs them.
    pub fn set_asker(&self, asker: Asker) {
        let _ = self.asker.set(asker);
    }

    fn answerer(&self, chat: &Chat, server: &Server) -> Answerer {
        Answerer {
            roots: roots_of(&chat.cwd),
            session: chat.session,
            server: server.name.clone(),
            asker: self.asker.get().cloned(),
            sampling: self.sampling.clone(),
            resources: Some(ResourceEvents {
                listeners: Arc::clone(&chat.listeners),
                subscriptions: Arc::clone(&server.subscriptions),
                retired: Arc::clone(&server.retired),
            }),
        }
    }

    #[cfg(test)]
    fn with_env(mut self, env: impl Fn(&str) -> Option<String> + Send + Sync + 'static) -> Self {
        self.env = Arc::new(env);
        self
    }

    fn make_server(&self, name: &str, raw: &Value) -> Arc<Server> {
        Arc::new(Server::new(name, raw.clone(), self.env.as_ref()))
    }

    /// The servers of `servers`, keeping those of `previous` whose config did not change (and
    /// their connection with them). The others of `previous` are closed.
    fn carry_over(
        &self,
        previous: &BTreeMap<String, Arc<Server>>,
        servers: &Map<String, Value>,
    ) -> BTreeMap<String, Arc<Server>> {
        let mut next = BTreeMap::new();
        for (name, config) in servers {
            // A change of the tool rule is not a change of the server: it applies to the one running.
            let (raw, rule) = split_rule(config);
            let raw = &raw;
            let kept = previous
                .get(name)
                .filter(|server| {
                    server.raw == *raw && server.resolved == resolve(raw, self.env.as_ref())
                })
                .cloned();
            if let Some(server) = &kept {
                *server.rule.lock() = rule;
            }
            next.insert(
                name.clone(),
                kept.unwrap_or_else(|| self.make_server(name, config)),
            );
        }
        for (name, server) in previous {
            if !next.get(name).is_some_and(|kept| Arc::ptr_eq(kept, server)) {
                server.retire();
            }
        }
        next
    }

    /// Gives a chat its servers, in the folder its stdio servers run in, and how to read them
    /// again later. A server the chat already had with the same config keeps running (its agent
    /// restarted, its model changed); the others are closed. Nothing starts until a call needs it.
    pub fn register(
        &self,
        session: SessionId,
        cwd: &Path,
        servers: &Map<String, Value>,
        resolver: Option<Resolver>,
    ) {
        let previous = self.chats.lock().remove(&session);
        let carried = match &previous {
            Some(previous) if previous.cwd == cwd => {
                let old = previous.servers.lock().clone();
                self.carry_over(&old, servers)
            }
            Some(previous) => {
                close_chat(previous);
                self.carry_over(&BTreeMap::new(), servers)
            }
            None => self.carry_over(&BTreeMap::new(), servers),
        };
        let chat = Arc::new(Chat {
            session,
            cwd: cwd.to_path_buf(),
            servers: Mutex::new(carried),
            listeners: previous
                .as_ref()
                .filter(|chat| chat.cwd == cwd)
                .map(|chat| Arc::clone(&chat.listeners))
                .unwrap_or_default(),
            resolver,
            synced: Mutex::new(Instant::now()),
            sync_gate: Mutex::new(()),
        });
        self.chats.lock().insert(session, chat);
    }

    /// Reads the chat's servers again (at most every [`SYNC_EVERY`], or now with `force`): one
    /// added in Settings is there, one switched off or removed is closed, one whose config changed
    /// is started again with the new one.
    fn sync(&self, chat: &Chat, force: bool) {
        let Some(resolver) = &chat.resolver else {
            return;
        };
        {
            let mut synced = chat.synced.lock();
            if !force && synced.elapsed() < SYNC_EVERY {
                return;
            }
            *synced = Instant::now();
        }
        let _gate = chat.sync_gate.lock();
        let Some(servers) = resolver() else {
            return;
        };
        let old = chat.servers.lock().clone();
        let next = self.carry_over(&old, &servers);
        *chat.servers.lock() = next;
    }

    /// Closes what a chat had open (its agent stopped, or the chat is gone).
    pub fn forget(&self, session: SessionId) {
        self.cancel_session(session);
        let removed = self.chats.lock().remove(&session);
        if let Some(chat) = removed {
            close_chat(&chat);
        }
    }

    pub fn forget_all(&self) {
        let chats: Vec<_> = self.chats.lock().drain().map(|(_, chat)| chat).collect();
        for chat in chats {
            self.cancel_session(chat.session);
            close_chat(&chat);
        }
    }

    fn chat(&self, session: SessionId) -> std::result::Result<Arc<Chat>, String> {
        let chat = self
            .chats
            .lock()
            .get(&session)
            .cloned()
            .ok_or_else(|| "this chat has no MCP servers running in Ataraxia".to_string())?;
        self.sync(&chat, false);
        Ok(chat)
    }

    /// The names of a chat's servers, for the composer.
    pub fn names(&self, session: SessionId) -> Vec<String> {
        self.chats
            .lock()
            .get(&session)
            .map(|chat| chat.servers.lock().keys().cloned().collect())
            .unwrap_or_default()
    }

    fn server(
        &self,
        session: SessionId,
        name: &str,
    ) -> std::result::Result<(Arc<Chat>, Arc<Server>), String> {
        let chat = self.chat(session)?;
        let find = |chat: &Chat| {
            let servers = chat.servers.lock();
            servers.get(name).cloned().or_else(|| {
                // A model that changed the case of the name still means the server.
                let mut alike = servers
                    .iter()
                    .filter(|(known, _)| known.eq_ignore_ascii_case(name.trim()));
                match (alike.next(), alike.next()) {
                    (Some((_, server)), None) => Some(Arc::clone(server)),
                    _ => None,
                }
            })
        };
        // A server added a moment ago is looked for again before giving up.
        let found = find(&chat).or_else(|| {
            self.sync(&chat, true);
            find(&chat)
        });
        let server = found.ok_or_else(|| {
            let known: Vec<String> = chat.servers.lock().keys().cloned().collect();
            if known.is_empty() {
                "this chat has no MCP servers; the developer adds them in Ataraxia: Settings > Skills & MCP > MCP servers".to_string()
            } else {
                format!(
                    "there is no MCP server \"{name}\"; this chat has: {}",
                    known.join(", ")
                )
            }
        })?;
        Ok((chat, server))
    }

    fn cache_path(&self, name: &str, config: &Value) -> PathBuf {
        let mut hasher = Sha256::new();
        hasher.update(name.as_bytes());
        for key in ["url", "command"] {
            hasher.update([0]);
            hasher.update(
                config
                    .get(key)
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .as_bytes(),
            );
        }
        for arg in config
            .get("args")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            hasher.update([0]);
            hasher.update(arg.as_str().unwrap_or("").as_bytes());
        }
        let digest = format!("{:x}", hasher.finalize());
        self.root
            .join("mcp-tools")
            .join(format!("{}.json", &digest[..24]))
    }

    /// What a server said the last time it ran, kept on disk.
    fn cached(&self, name: &str, config: &Value) -> Option<Value> {
        let text = std::fs::read_to_string(self.cache_path(name, config)).ok()?;
        serde_json::from_str::<Value>(&text).ok()
    }

    fn cached_tools(&self, name: &str, config: &Value) -> Option<Vec<Value>> {
        self.cached(name, config)?.get("tools")?.as_array().cloned()
    }

    fn save(&self, server: &Server, tools: &[Value], hello: &Hello) {
        let path = self.cache_path(&server.name, &server.raw);
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let body = json!({
            "server": server.name,
            "saved_at": now(),
            "tools": tools,
            "capabilities": hello.capabilities,
            "instructions": hello.instructions,
        })
        .to_string();
        let _ = tempfile::NamedTempFile::new_in(path.parent().unwrap_or(&self.root)).and_then(
            |mut file| {
                std::io::Write::write_all(&mut file, body.as_bytes())?;
                file.persist(&path).map(|_| ()).map_err(|error| error.error)
            },
        );
    }

    /// A transport to the server, and the streamable HTTP one again when it is that (it opens
    /// its standing stream once the connection is set up).
    fn transport(&self, chat: &Chat, server: &Server) -> std::result::Result<Connection, Failure> {
        let answerer = self.answerer(chat, server);
        let remote = || {
            Remote::new(server.config(), &self.root).map_err(|error| Failure::Lost(error.message))
        };
        Ok(match kind_of(server.config()) {
            Kind::Stdio => (
                Arc::new(
                    Stdio::spawn(
                        &server.name,
                        server.config(),
                        &chat.cwd,
                        Arc::clone(&server.changed),
                        answerer,
                    )
                    .map_err(|error| Failure::Lost(error.message))?,
                ),
                None,
            ),
            Kind::Http => {
                let http = Arc::new(Http::new(
                    remote()?,
                    self.agent.clone(),
                    http_agent(Some(LISTEN_FOR)),
                    answerer,
                    Arc::clone(&server.changed),
                ));
                (Arc::clone(&http) as Arc<dyn Transport>, Some(http))
            }
            Kind::Sse => (
                Arc::new(Sse::connect(
                    remote()?,
                    self.agent.clone(),
                    self.stream_agent.clone(),
                    answerer,
                    Arc::clone(&server.changed),
                )?),
                None,
            ),
        })
    }

    /// Opens a connection and says hello, offering each protocol version in turn to a server
    /// that refuses one. A server set up as streamable HTTP that turns the first POST down (it
    /// speaks the older SSE transport) is tried that way, as the spec says a client does.
    fn open(
        &self,
        chat: &Chat,
        server: &Server,
    ) -> std::result::Result<(Arc<dyn Transport>, Hello), Failure> {
        let (transport, http) = self.transport(chat, server)?;
        match self.hello(transport.as_ref()) {
            Ok(hello) => {
                if let Some(http) = http {
                    http.listen();
                }
                Ok((transport, hello))
            }
            Err(Failure::Status(code, text))
                if kind_of(server.config()) == Kind::Http
                    && matches!(code, 400 | 404 | 405)
                    // Only when the config did not say which transport it is.
                    && server.config().get("type").or_else(|| server.config().get("transport")).is_none() =>
            {
                transport.close();
                let older = Sse::connect(
                    Remote::new(server.config(), &self.root)
                        .map_err(|error| Failure::Lost(error.message))?,
                    self.agent.clone(),
                    self.stream_agent.clone(),
                    self.answerer(chat, server),
                    Arc::clone(&server.changed),
                )
                // The older transport did not work either: what the first attempt said is the
                // more useful answer.
                .map_err(|_| Failure::Status(code, text))?;
                let older: Arc<dyn Transport> = Arc::new(older);
                match self.hello(older.as_ref()) {
                    Ok(hello) => Ok((older, hello)),
                    Err(failure) => {
                        older.close();
                        Err(failure)
                    }
                }
            }
            Err(failure) => {
                transport.close();
                Err(failure)
            }
        }
    }

    /// What the app offers a server: the chat's folder as its root, and the developer's answers
    /// when it can ask them.
    fn capabilities(&self) -> Value {
        let mut capabilities = json!({ "roots": { "listChanged": false } });
        if self.asker.get().is_some() {
            capabilities["elicitation"] = json!({ "form": {}, "url": {} });
            if self.sampling.is_some() {
                capabilities["sampling"] = json!({});
            }
        }
        capabilities
    }

    fn hello(&self, transport: &dyn Transport) -> std::result::Result<Hello, Failure> {
        let mut last = None;
        for version in PROTOCOL_VERSIONS {
            let answer = transport.request(
                "initialize",
                json!({
                    "protocolVersion": version,
                    "capabilities": self.capabilities(),
                    "clientInfo": {
                        "name": "ataraxia",
                        "title": "Ataraxia",
                        "version": env!("CARGO_PKG_VERSION")
                    }
                }),
                self.timeouts.start,
            );
            match answer {
                Ok(result) => {
                    transport.notify("notifications/initialized", Value::Null);
                    return Ok(Hello {
                        capabilities: result.get("capabilities").cloned().unwrap_or(json!({})),
                        instructions: result
                            .get("instructions")
                            .and_then(Value::as_str)
                            .filter(|text| !text.trim().is_empty())
                            .map(|text| text.chars().take(MAX_INSTRUCTIONS).collect()),
                        info: result.get("serverInfo").cloned().unwrap_or(Value::Null),
                    });
                }
                // Only a server that answered can be asked again with another version.
                Err(failure @ Failure::Rpc(..)) => last = Some(failure),
                Err(failure) => return Err(failure),
            }
        }
        Err(last
            .unwrap_or_else(|| Failure::Lost("the server refused every protocol version".into())))
    }

    fn list(
        &self,
        transport: &dyn Transport,
        hello: &Hello,
        listing: Listing,
    ) -> std::result::Result<Vec<Value>, Failure> {
        if !hello.offers(listing.capability()) {
            return Ok(Vec::new());
        }
        let mut items = Vec::new();
        let mut cursor: Option<String> = None;
        for _ in 0..MAX_PAGES {
            let params = match &cursor {
                Some(cursor) => json!({ "cursor": cursor }),
                None => json!({}),
            };
            let page = match transport.request(listing.method(), params, self.timeouts.list) {
                Ok(page) => page,
                // A server without the method has nothing of the kind.
                Err(failure) if failure.not_found() => return Ok(items),
                Err(failure) => return Err(failure),
            };
            items.extend(
                page.get(listing.key())
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default(),
            );
            let next = page
                .get("nextCursor")
                .and_then(Value::as_str)
                .filter(|next| !next.is_empty())
                .map(str::to_string);
            // A server that hands back the same cursor would page forever.
            if next.is_none() || next == cursor {
                break;
            }
            cursor = next;
        }
        Ok(items)
    }

    /// The server's open connection, opened (or opened again) when there is none that works.
    fn ensure(
        &self,
        chat: &Chat,
        server: &Server,
    ) -> std::result::Result<(Arc<dyn Transport>, Hello), Failure> {
        let _opening = server.opening.lock();
        if server.retired.load(Ordering::Acquire) {
            return Err(Failure::Cancelled);
        }
        if let Some(link) = server.link.lock().as_ref() {
            if link.transport.alive() {
                return Ok((Arc::clone(&link.transport), link.hello.clone()));
            }
        }
        server.drop_link();
        server.changed.store(false, Ordering::SeqCst);
        let outcome = self.open(chat, server).and_then(|(transport, hello)| {
            match self.list(transport.as_ref(), &hello, Listing::Tools) {
                Ok(tools) => Ok((transport, hello, tools)),
                Err(failure) => {
                    transport.close();
                    Err(failure)
                }
            }
        });
        match outcome {
            Ok((transport, hello, tools)) => {
                let subscriptions: Vec<_> = server.subscriptions.lock().iter().cloned().collect();
                for uri in subscriptions {
                    let result = transport.request(
                        "resources/subscribe",
                        json!({ "uri": uri }),
                        self.timeouts.list,
                    );
                    if result.is_err() {
                        server.subscriptions.lock().remove(&uri);
                    }
                }
                let mut link = server.link.lock();
                if server.retired.load(Ordering::Acquire) {
                    drop(link);
                    transport.close();
                    return Err(Failure::Cancelled);
                }
                self.save(server, &tools, &hello);
                *server.tools.lock() = Some(tools);
                *server.last_error.lock() = None;
                *link = Some(Link {
                    transport: Arc::clone(&transport),
                    hello: hello.clone(),
                    started_at: now(),
                });
                Ok((transport, hello))
            }
            Err(failure) => {
                *server.last_error.lock() = Some(describe(server, &failure));
                Err(failure)
            }
        }
    }

    /// Runs `op` on the server's connection. A session the server forgot is opened again and
    /// `op` runs once more. So does a lost connection when `op` only reads; a call that may have
    /// run is not repeated.
    fn with_server<T>(
        &self,
        chat: &Chat,
        server: &Server,
        repeatable: bool,
        op: impl Fn(&Arc<dyn Transport>, &Hello) -> std::result::Result<T, Failure>,
    ) -> std::result::Result<T, String> {
        let mut again = true;
        loop {
            let (transport, hello) = self
                .ensure(chat, server)
                .map_err(|failure| describe(server, &failure))?;
            match op(&transport, &hello) {
                Ok(value) => return Ok(value),
                Err(Failure::Expired) if again => {
                    again = false;
                    server.drop_if(&transport);
                }
                Err(Failure::Lost(_)) if again && repeatable => {
                    again = false;
                    server.drop_if(&transport);
                }
                Err(failure @ Failure::Lost(_)) => {
                    server.drop_if(&transport);
                    let text = describe(server, &failure);
                    *server.last_error.lock() = Some(text.clone());
                    return Err(if repeatable {
                        text
                    } else {
                        format!(
                            "{text}. The call may not have run. Ataraxia starts the server again on the next call."
                        )
                    });
                }
                Err(failure) => return Err(describe(server, &failure)),
            }
        }
    }

    /// Starts the server if it is not running, in the background and once however many callers
    /// ask, and waits for it up to `window`. What is not ready by then goes on without them, and
    /// the next caller finds it started or still starting.
    fn start_within(&self, chat: &Arc<Chat>, server: &Arc<Server>, window: Duration) -> Started {
        if server.connected() {
            return Started::Ready;
        }
        let Some(hub) = self.me.get().and_then(Weak::upgrade) else {
            return match self.ensure(chat, server) {
                Ok(_) => Started::Ready,
                Err(failure) => Started::Failed(describe(server, &failure)),
            };
        };
        let attempt = {
            let mut slot = server.attempt.lock();
            match slot.as_ref().filter(|attempt| !attempt.finished()) {
                Some(running) => Arc::clone(running),
                None => {
                    let attempt = Arc::new(Attempt::default());
                    *slot = Some(Arc::clone(&attempt));
                    let (chat, server, running) =
                        (Arc::clone(chat), Arc::clone(server), Arc::clone(&attempt));
                    thread::spawn(move || {
                        let outcome = hub
                            .ensure(&chat, &server)
                            .map(|_| ())
                            .map_err(|failure| describe(&server, &failure));
                        running.finish(outcome);
                    });
                    attempt
                }
            }
        };
        match attempt.wait(window) {
            Some(Ok(())) => Started::Ready,
            Some(Err(why)) => Started::Failed(why),
            None => Started::Starting,
        }
    }

    /// Makes sure the server is up, waiting for it a short while. A start that takes longer goes on
    /// in the background and the call is told so, having done nothing.
    fn ready(&self, chat: &Arc<Chat>, server: &Arc<Server>) -> std::result::Result<(), String> {
        match self.start_within(chat, server, self.timeouts.window) {
            Started::Ready => Ok(()),
            Started::Failed(why) => Err(why),
            Started::Starting => Err(format!(
                "server_starting: \"{}\" is still starting (a first start can take a while: npx may be downloading it). Nothing was done. Use another server meanwhile, and ask again in a moment.",
                server.name
            )),
        }
    }

    /// The tools of an open connection, read again when the server said they changed.
    fn live_tools(&self, chat: &Chat, server: &Server) -> std::result::Result<Vec<Value>, String> {
        self.with_server(chat, server, true, |transport, hello| {
            if server.changed.swap(false, Ordering::SeqCst) || server.tools.lock().is_none() {
                let tools = self
                    .list(transport.as_ref(), hello, Listing::Tools)
                    .inspect_err(|_| {
                        server.changed.store(true, Ordering::SeqCst);
                    })?;
                self.save(server, &tools, hello);
                *server.tools.lock() = Some(tools);
            }
            Ok(server.tools.lock().clone().unwrap_or_default())
        })
    }

    fn known(&self, server: &Server) -> (Option<Vec<Value>>, Option<Value>, Option<String>) {
        if let (Some(tools), Some(hello)) = (server.tools.lock().clone(), server.hello()) {
            return (Some(tools), Some(hello.capabilities), hello.instructions);
        }
        match self.cached(&server.name, &server.raw) {
            Some(saved) => (
                saved.get("tools").and_then(Value::as_array).cloned(),
                saved.get("capabilities").cloned(),
                saved
                    .get("instructions")
                    .and_then(Value::as_str)
                    .map(str::to_string),
            ),
            None => (None, None, None),
        }
    }

    /// The tools a server offers, for the settings window where the developer chooses which the
    /// agent may use. They come from what was saved the last time the server ran, unless `fresh`
    /// asks to run it now: it is then started for the occasion in `cwd` and stopped again.
    pub fn discover(
        &self,
        name: &str,
        config: &Value,
        cwd: &Path,
        fresh: bool,
    ) -> std::result::Result<Vec<Value>, String> {
        let (raw, _) = split_rule(config);
        if !fresh {
            if let Some(tools) = self.cached_tools(name, &raw) {
                return Ok(tools);
            }
        }
        let server = Arc::new(Server::new(name, raw, self.env.as_ref()));
        let chat = Arc::new(Chat {
            session: SessionId(uuid::Uuid::new_v4()),
            cwd: cwd.to_path_buf(),
            servers: Mutex::new(BTreeMap::from([(name.to_string(), Arc::clone(&server))])),
            listeners: Arc::default(),
            resolver: None,
            synced: Mutex::new(Instant::now()),
            sync_gate: Mutex::new(()),
        });
        let outcome = self
            .ensure(&chat, &server)
            .map_err(|failure| describe(&server, &failure));
        let tools = server.tools.lock().clone();
        server.retire();
        outcome?;
        Ok(tools.unwrap_or_default())
    }

    /// Every server of the chat, how it stands, its tools in a line each and its own
    /// instructions, from what is known already. It starts nothing and waits for nothing: a server
    /// whose tools were never seen starts when the agent asks for it, or calls it.
    pub fn catalog(&self, session: SessionId) -> Value {
        let Ok(chat) = self.chat(session) else {
            return json!({ "servers": [], "note": "this chat has no MCP servers; the developer adds them in Ataraxia: Settings > Skills & MCP > MCP servers" });
        };
        let servers = chat.servers();
        let listed: Vec<Value> = servers
            .iter()
            .map(|server| {
                let error = server.last_error.lock().clone();
                let connected = server.connected();
                let status = if connected {
                    "running"
                } else if server.starting() {
                    "starting"
                } else if error.is_some() {
                    "failed"
                } else {
                    "starts on first use"
                };
                let (tools, capabilities, instructions) = self.known(server);
                let rule = server.rule();
                let tools: Vec<Value> = tools
                    .unwrap_or_default()
                    .iter()
                    .filter(|tool| allowed(&rule, tool))
                    .map(|tool| {
                        json!({
                            "name": tool.get("name").cloned().unwrap_or(Value::Null),
                            "description": short(tool.get("description").and_then(Value::as_str).unwrap_or(""), SHORT_DESCRIPTION),
                        })
                    })
                    .collect();
                let unknown = tools.is_empty() && !connected && self.known(server).0.is_none();
                let mut entry = json!({ "server": server.name, "status": status, "tools": tools });
                if unknown {
                    entry["note"] = json!(
                        "its tools are not known yet: list_tools(server) starts it in the background, and call_tool(server, tool, arguments) starts it and waits a short while"
                    );
                }
                let offers = |what: &str| {
                    capabilities
                        .as_ref()
                        .and_then(Value::as_object)
                        .is_some_and(|known| known.contains_key(what))
                };
                if offers("resources") {
                    entry["resources"] = json!("list them with list_resources");
                }
                if offers("prompts") {
                    entry["prompts"] = json!("list them with list_prompts");
                }
                if let Some(instructions) = instructions {
                    entry["instructions"] = Value::String(instructions);
                }
                if let Some(error) = error.filter(|_| !connected) {
                    entry["error"] = Value::String(error);
                }
                entry
            })
            .collect();
        json!({
            "servers": listed,
            "next": "Read a tool's input schema with list_tools(server, tool), then call it with call_tool(server, tool, arguments)."
        })
    }

    /// The full description of a server's tools (or of one of them), its input schema included.
    pub fn tools(
        &self,
        session: SessionId,
        name: &str,
        tool: Option<&str>,
    ) -> std::result::Result<Value, String> {
        let (chat, server) = self.server(session, name)?;
        let live = |hub: &Self| -> std::result::Result<_, String> {
            let tools = hub.live_tools(&chat, &server)?;
            let hello = server.hello().unwrap_or_default();
            Ok((tools, hello.instructions, hello.info))
        };
        let (tools, instructions, info) = if server.connected() {
            live(self)?
        } else if let (Some(tools), _, instructions) = self.known(&server) {
            // Read from what was saved the last time: the answer is not held up by a start. The
            // call that follows checks the tool against the server's own list.
            (tools, instructions, Value::Null)
        } else {
            match self.start_within(&chat, &server, self.timeouts.window) {
                Started::Ready => live(self)?,
                Started::Starting => {
                    return Ok(json!({
                        "server": server.name,
                        "status": "starting",
                        "note": "The server is starting in the background (a first start can take a while: npx may be downloading it). Nothing waits for it: use another server meanwhile and ask for this one again in a moment. call_tool on it waits a short while for the start."
                    }));
                }
                Started::Failed(why) => return Err(why),
            }
        };
        let rule = server.rule();
        if let Some(wanted) = tool.filter(|wanted| !rule.allows(wanted)) {
            return Err(blocked_message(&server.name, wanted));
        }
        let tools: Vec<Value> = tools
            .into_iter()
            .filter(|tool| allowed(&rule, tool))
            .collect();
        let mut answer = match tool {
            Some(wanted) => {
                let found = tools
                    .into_iter()
                    .find(|tool| tool.get("name").and_then(Value::as_str) == Some(wanted))
                    .ok_or_else(|| {
                        format!(
                            "\"{}\" has no tool \"{wanted}\"; list_tools(server) names them",
                            server.name
                        )
                    })?;
                json!({ "server": server.name, "tools": [found] })
            }
            None => json!({ "server": server.name, "tools": tools }),
        };
        if let Some(instructions) = instructions {
            answer["instructions"] = Value::String(instructions);
        }
        if !info.is_null() {
            answer["serverInfo"] = info;
        }
        Ok(answer)
    }

    /// Calls a tool and gives back the server's result as it is (`content`, `isError`, ...).
    /// A chat that may not write calls only the tools that say they only read.
    /// `call_id` is the agent's own id for the call, which it cancels it by.
    fn call_with_id(
        &self,
        session: SessionId,
        name: &str,
        tool: &str,
        arguments: Value,
        write: bool,
        call_id: Option<&str>,
    ) -> std::result::Result<Value, String> {
        let key = (
            session,
            call_id
                .map(str::to_string)
                .unwrap_or_else(|| format!("http:{}", uuid::Uuid::new_v4())),
        );
        let call = Arc::new(Mutex::new(RunningCall::default()));
        {
            let mut running = self.running.lock();
            if running.contains_key(&key) {
                return Err("an MCP request with this id is already running".into());
            }
            running.insert(key.clone(), Arc::clone(&call));
        }
        let outcome = self.call_tracked(session, name, tool, arguments, write, &call);
        self.running.lock().remove(&key);
        outcome
    }

    fn call_tracked(
        &self,
        session: SessionId,
        name: &str,
        tool: &str,
        arguments: Value,
        write: bool,
        call: &Arc<Mutex<RunningCall>>,
    ) -> std::result::Result<Value, String> {
        let (chat, server) = self.server(session, name)?;
        if !server.rule().allows(tool) {
            return Err(blocked_message(&server.name, tool));
        }
        self.ready(&chat, &server)?;
        let mut tools = self.live_tools(&chat, &server)?;
        if !tools
            .iter()
            .any(|candidate| candidate.get("name").and_then(Value::as_str) == Some(tool))
        {
            // The server may have added it since its tools were read.
            server.changed.store(true, Ordering::SeqCst);
            tools = self.live_tools(&chat, &server)?;
        }
        let Some(found) = tools
            .iter()
            .find(|candidate| candidate.get("name").and_then(Value::as_str) == Some(tool))
        else {
            return Err(format!(
                "\"{}\" has no tool \"{tool}\"; list_tools(server) names them",
                server.name
            ));
        };
        if !write && found["annotations"]["readOnlyHint"] != Value::Bool(true) {
            return Err(format!(
                "this chat is read-only and \"{tool}\" does not say it only reads"
            ));
        }
        let params = json!({ "name": tool, "arguments": arguments });
        self.with_server(&chat, &server, false, |transport, _| {
            run_tool(
                Arc::clone(call),
                Arc::clone(transport),
                params.clone(),
                self.timeouts.call,
            )
        })
    }

    pub fn cancel(&self, session: SessionId, call_id: &str) {
        let call = self
            .running
            .lock()
            .get(&(session, call_id.to_string()))
            .cloned();
        if let Some(call) = call {
            cancel_call(&call);
        }
    }

    pub fn cancel_session(&self, session: SessionId) {
        let calls: Vec<_> = self
            .running
            .lock()
            .iter()
            .filter(|((scope, _), _)| *scope == session)
            .map(|(_, call)| Arc::clone(call))
            .collect();
        for call in calls {
            cancel_call(&call);
        }
    }

    /// The servers to look in: the one named, or every one of the chat.
    fn pick(
        &self,
        session: SessionId,
        name: Option<&str>,
    ) -> std::result::Result<(Arc<Chat>, Vec<Arc<Server>>), String> {
        match name {
            Some(name) => {
                let (chat, server) = self.server(session, name)?;
                Ok((chat, vec![server]))
            }
            None => {
                let chat = self.chat(session)?;
                let servers = chat.servers();
                Ok((chat, servers))
            }
        }
    }

    /// Lists of every server picked, read together. A server that fails says why in its entry; one
    /// that is still starting says so, and one `start` leaves alone says it is not started.
    fn gather(
        &self,
        session: SessionId,
        name: Option<&str>,
        listings: &[Listing],
        start: StartPolicy,
    ) -> std::result::Result<Value, String> {
        let (chat, servers) = self.pick(session, name)?;
        let entries: Vec<Value> = thread::scope(|scope| {
            let handles: Vec<_> = servers
                .iter()
                .map(|server| {
                    let chat = &chat;
                    scope.spawn(move || {
                        if !server.connected() {
                            match start {
                                StartPolicy::Never => {
                                    let status = if server.starting() {
                                        "starting"
                                    } else {
                                        "not started"
                                    };
                                    return json!({ "server": server.name, "status": status });
                                }
                                StartPolicy::Window => {
                                    match self.start_within(chat, server, self.timeouts.window) {
                                        Started::Ready => {}
                                        Started::Starting => {
                                            return json!({
                                                "server": server.name,
                                                "status": "starting",
                                                "note": "still starting in the background; ask again in a moment"
                                            });
                                        }
                                        Started::Failed(error) => {
                                            return json!({ "server": server.name, "error": error });
                                        }
                                    }
                                }
                            }
                        }
                        let read = self.with_server(chat, server, true, |transport, hello| {
                            let mut entry = json!({ "server": server.name });
                            for listing in listings {
                                entry[listing.key()] =
                                    Value::Array(self.list(transport.as_ref(), hello, *listing)?);
                            }
                            Ok(entry)
                        });
                        read.unwrap_or_else(
                            |error| json!({ "server": server.name, "error": error }),
                        )
                    })
                })
                .collect();
            handles
                .into_iter()
                .filter_map(|handle| handle.join().ok())
                .collect()
        });
        if let (Some(_), [only]) = (name, entries.as_slice()) {
            if let Some(error) = only.get("error").and_then(Value::as_str) {
                return Err(error.to_string());
            }
        }
        Ok(json!({ "servers": entries }))
    }

    /// The resources (and resource templates) of one server or of every one.
    pub fn resources(
        &self,
        session: SessionId,
        name: Option<&str>,
    ) -> std::result::Result<Value, String> {
        self.gather(
            session,
            name,
            &[Listing::Resources, Listing::Templates],
            StartPolicy::Window,
        )
    }

    /// The prompts of one server or of every one.
    pub fn prompts(
        &self,
        session: SessionId,
        name: Option<&str>,
    ) -> std::result::Result<Value, String> {
        self.gather(session, name, &[Listing::Prompts], StartPolicy::Window)
    }

    pub fn composer_items(&self, session: SessionId, mentions: bool) -> Vec<ComposerResource> {
        let listing = if mentions {
            Listing::Resources
        } else {
            Listing::Prompts
        };
        let Ok(catalog) = self.gather(session, None, &[listing], StartPolicy::Never) else {
            return Vec::new();
        };
        let mut items = Vec::new();
        for entry in catalog["servers"].as_array().into_iter().flatten() {
            let Some(server) = entry["server"].as_str() else {
                continue;
            };
            for item in entry[listing.key()].as_array().into_iter().flatten() {
                let Some(name) = item[if mentions { "uri" } else { "name" }].as_str() else {
                    continue;
                };
                let title = item["title"].as_str().or_else(|| item["name"].as_str());
                let description = item["description"]
                    .as_str()
                    .or(title)
                    .unwrap_or_default()
                    .to_string();
                let arguments = prompt_argument_names(item).collect::<Vec<_>>();
                items.push(ComposerResource {
                    kind: if mentions {
                        ComposerResourceKind::McpResource
                    } else {
                        ComposerResourceKind::McpPrompt
                    },
                    name: if mentions {
                        name.to_string()
                    } else {
                        format!(
                            "{PROMPT_PREFIX}{}__{}",
                            command_part(server),
                            command_part(name)
                        )
                    },
                    description,
                    hint: (!arguments.is_empty()).then(|| format!("[{}]", arguments.join(", "))),
                    source: Some(server.to_string()),
                });
            }
        }
        items
    }

    pub fn expand_prompt_command(
        &self,
        session: SessionId,
        command: &str,
        args: &str,
    ) -> std::result::Result<(String, Vec<ImageUpload>), String> {
        let (server, prompt) = command
            .strip_prefix(PROMPT_PREFIX)
            .and_then(|name| name.split_once("__"))
            .and_then(|(server, prompt)| {
                Some((decode_command_part(server)?, decode_command_part(prompt)?))
            })
            .ok_or_else(|| format!("invalid MCP prompt command /{command}"))?;
        let arguments = if args.is_empty() {
            json!({})
        } else if args.starts_with('{') {
            serde_json::from_str::<Map<String, Value>>(args)
                .map(Value::Object)
                .map_err(|error| format!("invalid MCP prompt arguments: {error}"))?
        } else {
            let listing = self.prompts(session, Some(&server))?;
            let names = listing
                .pointer("/servers/0/prompts")
                .and_then(Value::as_array)
                .and_then(|items| items.iter().find(|item| item["name"] == prompt))
                .map(|item| prompt_argument_names(item).collect::<Vec<_>>())
                .unwrap_or_default();
            match names.as_slice() {
                [name] => json!({ *name: args }),
                _ => {
                    return Err(
                        "pass MCP prompt arguments as a JSON object with named fields".into(),
                    );
                }
            }
        };
        let response = self.get_prompt(session, &server, &prompt, arguments)?;
        let mut text = Vec::new();
        let mut images = Vec::new();
        for (index, message) in response["messages"]
            .as_array()
            .into_iter()
            .flatten()
            .enumerate()
        {
            let role = if message["role"] == "assistant" {
                "assistant"
            } else {
                "user"
            };
            let part = &message["content"];
            let rendered = match part["type"].as_str() {
                Some("text") => part["text"].as_str().unwrap_or_default().to_string(),
                Some("resource_link") => format!(
                    "Read the MCP resource {} from server {server:?}.",
                    part["uri"]
                ),
                Some("image") => {
                    let data = part["data"]
                        .as_str()
                        .ok_or("MCP prompt image is missing data")?;
                    let mime = part["mimeType"]
                        .as_str()
                        .ok_or("MCP prompt image is missing a MIME type")?;
                    images.push(ImageUpload {
                        name: format!("MCP prompt image {}", index + 1),
                        mime: mime.into(),
                        data: data.into(),
                    });
                    continue;
                }
                Some("audio" | "resource") => {
                    let resource = &part["resource"];
                    if let Some(content) = resource["text"].as_str() {
                        content.to_string()
                    } else {
                        let blob = resource["blob"]
                            .as_str()
                            .or_else(|| part["data"].as_str())
                            .ok_or("MCP prompt attachment is missing data")?;
                        let bytes = base64::engine::general_purpose::STANDARD
                            .decode(blob)
                            .map_err(|error| error.to_string())?;
                        let uri = resource["uri"].as_str().unwrap_or("audio");
                        let path = self.keep_file(session, &server, uri, index, &bytes)?;
                        format!("MCP prompt attachment at {}", path.display())
                    }
                }
                _ => return Err("the MCP prompt returned an unsupported content type".into()),
            };
            text.push(format!("[{role}] {rendered}"));
        }
        if text.is_empty() && images.is_empty() {
            return Err("the MCP prompt returned no messages".into());
        }
        Ok((
            format!(
                "MCP prompt {prompt:?} from {server:?}

{}",
                text.join(
                    "

"
                )
            ),
            images,
        ))
    }

    fn resource_contents(
        &self,
        session: SessionId,
        name: &str,
        uri: &str,
    ) -> std::result::Result<Value, String> {
        let (chat, server) = self.server(session, name)?;
        self.ready(&chat, &server)?;
        self.with_server(&chat, &server, true, |transport, _| {
            transport.request("resources/read", json!({ "uri": uri }), self.timeouts.list)
        })
    }

    fn resource_subscription(
        &self,
        session: SessionId,
        name: &str,
        uri: &str,
        subscribe: bool,
    ) -> std::result::Result<(), String> {
        let (chat, server) = self.server(session, name)?;
        let _gate = server.subscription_gate.lock();
        let subscribed = server.subscriptions.lock().contains(uri);
        if subscribed == subscribe {
            return Ok(());
        }
        if subscribe && server.subscriptions.lock().len() >= 32 {
            return Err("this server already has 32 resource subscriptions for the chat".into());
        }
        let method = if subscribe {
            "resources/subscribe"
        } else {
            "resources/unsubscribe"
        };
        self.with_server(&chat, &server, true, |transport, hello| {
            if hello.capabilities.pointer("/resources/subscribe") != Some(&Value::Bool(true)) {
                return Err(Failure::Rpc(
                    METHOD_NOT_FOUND,
                    "resource subscriptions are unavailable on this server".into(),
                ));
            }
            // The server may send an update as soon as it acknowledges the subscription.
            if subscribe {
                server.subscriptions.lock().insert(uri.to_string());
            }
            let result = transport.request(method, json!({ "uri": uri }), self.timeouts.list);
            if subscribe && result.is_err() {
                server.subscriptions.lock().remove(uri);
            }
            result
        })?;
        if !subscribe {
            server.subscriptions.lock().remove(uri);
        }
        Ok(())
    }

    /// Reads a resource. Text comes back as text, a picture as a picture, and other binary
    /// content is saved to a file whose path is given.
    pub fn read_resource(
        &self,
        session: SessionId,
        name: &str,
        uri: &str,
    ) -> std::result::Result<Value, String> {
        let result = self.resource_contents(session, name, uri)?;
        let contents = result
            .get("contents")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let mut content = Vec::new();
        for (index, item) in contents.iter().enumerate() {
            let item_uri = item.get("uri").and_then(Value::as_str).unwrap_or(uri);
            let mime = item
                .get("mimeType")
                .and_then(Value::as_str)
                .unwrap_or("application/octet-stream");
            if let Some(text) = item.get("text").and_then(Value::as_str) {
                content.push(
                    json!({ "type": "text", "text": format!("{item_uri} ({mime})\n{text}") }),
                );
            } else if let Some(blob) = item.get("blob").and_then(Value::as_str) {
                if mime.starts_with("image/") {
                    content.push(json!({ "type": "image", "data": blob, "mimeType": mime }));
                    continue;
                }
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(blob.trim())
                    .map_err(|error| {
                        format!("the resource {item_uri} is not valid base64: {error}")
                    })?;
                let path = self.keep_file(session, name, item_uri, index, &bytes)?;
                content.push(json!({ "type": "text", "text": format!(
                    "{item_uri} ({mime}, {} bytes) was saved to {}",
                    bytes.len(),
                    path.display()
                ) }));
            }
        }
        if content.is_empty() {
            content.push(json!({ "type": "text", "text": format!("{uri} has no content") }));
        }
        Ok(json!({ "content": content, "isError": false }))
    }

    /// Saves what a resource held, where the agent can read it from.
    fn keep_file(
        &self,
        session: SessionId,
        server: &str,
        uri: &str,
        index: usize,
        bytes: &[u8],
    ) -> std::result::Result<PathBuf, String> {
        let folder = self.root.join("mcp-files").join(session.0.to_string());
        std::fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
        let last = uri
            .rsplit(['/', ':'])
            .find(|part| !part.is_empty())
            .unwrap_or("resource");
        let safe: String = last
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                    c
                } else {
                    '_'
                }
            })
            .take(80)
            .collect();
        let server: String = server
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || matches!(c, '-' | '_') {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        let path = folder.join(format!("{server}-{index}-{safe}"));
        std::fs::write(&path, bytes).map_err(|error| error.to_string())?;
        Ok(path)
    }

    /// A prompt of a server, filled in with its arguments: the messages it makes.
    pub fn prompt(
        &self,
        session: SessionId,
        name: &str,
        prompt: &str,
        arguments: Value,
    ) -> std::result::Result<Value, String> {
        let result = self.get_prompt(session, name, prompt, arguments)?;
        let mut content = Vec::new();
        if let Some(description) = result.get("description").and_then(Value::as_str) {
            content.push(json!({ "type": "text", "text": description }));
        }
        for message in result
            .get("messages")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let role = message
                .get("role")
                .and_then(Value::as_str)
                .unwrap_or("user");
            let part = message.get("content").cloned().unwrap_or(Value::Null);
            match part.get("type").and_then(Value::as_str) {
                Some("text") => content.push(json!({ "type": "text", "text": format!(
                    "[{role}] {}",
                    part.get("text").and_then(Value::as_str).unwrap_or("")
                ) })),
                Some(_) => content.push(part),
                None => {}
            }
        }
        Ok(json!({ "content": content, "isError": false }))
    }

    fn get_prompt(
        &self,
        session: SessionId,
        name: &str,
        prompt: &str,
        arguments: Value,
    ) -> std::result::Result<Value, String> {
        let (chat, server) = self.server(session, name)?;
        // Prompt arguments are text.
        let arguments: Map<String, Value> = arguments
            .as_object()
            .map(|values| {
                values
                    .iter()
                    .map(|(key, value)| {
                        let text = match value {
                            Value::String(text) => text.clone(),
                            other => other.to_string(),
                        };
                        (key.clone(), Value::String(text))
                    })
                    .collect()
            })
            .unwrap_or_default();
        let params = json!({ "name": prompt, "arguments": arguments });
        self.ready(&chat, &server)?;
        self.with_server(&chat, &server, true, |transport, _| {
            transport.request("prompts/get", params.clone(), self.timeouts.list)
        })
    }

    /// The servers of the running chats, for the app's list of MCP processes.
    pub fn states(&self) -> Vec<ServerState> {
        let chats: Vec<(SessionId, Arc<Chat>)> = self
            .chats
            .lock()
            .iter()
            .map(|(session, chat)| (*session, Arc::clone(chat)))
            .collect();
        let mut states = Vec::new();
        for (session, chat) in chats {
            for server in chat.servers() {
                let link = server.link.lock();
                let live = link.as_ref().filter(|link| link.transport.alive());
                states.push(ServerState {
                    session,
                    name: server.name.clone(),
                    remote: kind_of(server.config()) != Kind::Stdio,
                    process: live
                        .and_then(|link| link.transport.pid().map(|pid| (pid, link.started_at))),
                    connected: live.is_some(),
                    starting: live.is_none() && server.starting(),
                    error: server.last_error.lock().clone(),
                });
            }
        }
        states
    }

    /// Stops the process of a chat's server when it is still the one that was shown. The next call
    /// starts it again.
    pub fn stop(&self, session: SessionId, name: &str, pid: u32, started_at: u64) -> Result<()> {
        let (_, server) = self
            .server(session, name)
            .map_err(|message| Error::new(ErrorCode::NotFound, message))?;
        let matches =
            server.link.lock().as_ref().is_some_and(|link| {
                link.transport.pid() == Some(pid) && link.started_at == started_at
            });
        if !matches {
            return Err(Error::new(
                ErrorCode::Conflict,
                "that process is no longer the server's; refresh the list",
            ));
        }
        server.drop_link();
        Ok(())
    }

    /// What a chat's agent is told when it starts: which servers there are, with the tools last
    /// seen, and how to reach them. Nothing is started for it.
    pub fn summary(&self, servers: &Map<String, Value>) -> String {
        if servers.is_empty() {
            return String::new();
        }
        let mut lines = Vec::new();
        for (name, config) in servers {
            let (config, rule) = split_rule(config);
            let line = match self.cached_tools(name, &config) {
                Some(tools) if tools.iter().any(|tool| allowed(&rule, tool)) => {
                    let tools: Vec<&Value> =
                        tools.iter().filter(|tool| allowed(&rule, tool)).collect();
                    let names: Vec<&str> = tools
                        .iter()
                        .filter_map(|tool| tool.get("name").and_then(Value::as_str))
                        .take(NAMES_IN_SUMMARY)
                        .collect();
                    let more = tools.len().saturating_sub(names.len());
                    let more = if more > 0 {
                        format!(", and {more} more")
                    } else {
                        String::new()
                    };
                    format!("- {name}: {}{more}", names.join(", "))
                }
                _ => format!("- {name}"),
            };
            lines.push(line);
        }
        format!(
            "MCP servers the developer set up in Ataraxia (Ataraxia runs them, not your harness):\n{}\n\
             Reach them through the `{gateway}` MCP server: `list_tools` lists every server's tools \
             (or one server's, with input schemas and the server's own instructions), `call_tool` \
             calls one, and `list_resources`, `read_resource`, `list_prompts` and `get_prompt` reach \
             their resources and prompts. A server starts on first use and is started again after \
             a failure, so a call that failed can be retried. Do not look for these servers in \
             another app's settings.",
            lines.join("\n"),
            gateway = super::config::GATEWAY_MCP,
        )
    }
}

fn close_chat(chat: &Chat) {
    chat.listeners.lock().clear();
    for server in chat.servers() {
        server.retire();
    }
}

impl crate::api::McpServers for McpHub {
    fn catalog(&self, session: SessionId) -> Value {
        McpHub::catalog(self, session)
    }

    fn tools(
        &self,
        session: SessionId,
        server: &str,
        tool: Option<&str>,
    ) -> std::result::Result<Value, String> {
        McpHub::tools(self, session, server, tool)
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
        self.call_with_id(session, server, tool, arguments, write, call_id)
    }

    fn cancel(&self, session: SessionId, call_id: &str) {
        McpHub::cancel(self, session, call_id);
    }

    fn resources(
        &self,
        session: SessionId,
        server: Option<&str>,
    ) -> std::result::Result<Value, String> {
        McpHub::resources(self, session, server)
    }

    fn read_resource(
        &self,
        session: SessionId,
        server: &str,
        uri: &str,
    ) -> std::result::Result<Value, String> {
        McpHub::read_resource(self, session, server, uri)
    }

    fn resource_contents(
        &self,
        session: SessionId,
        server: &str,
        uri: &str,
    ) -> std::result::Result<Value, String> {
        McpHub::resource_contents(self, session, server, uri)
    }

    fn resource_subscription(
        &self,
        session: SessionId,
        server: &str,
        uri: &str,
        subscribe: bool,
    ) -> std::result::Result<(), String> {
        McpHub::resource_subscription(self, session, server, uri, subscribe)
    }

    fn resource_events(&self, session: SessionId) -> Option<crate::api::McpResourceEvents> {
        let chat = self.chats.lock().get(&session).cloned()?;
        let (sender, receiver) = mpsc::sync_channel(64);
        let id = uuid::Uuid::new_v4();
        let listeners = Arc::clone(&chat.listeners);
        listeners.lock().insert(id, sender);
        Some(crate::api::McpResourceEvents {
            receiver,
            remove_listener: Box::new(move || {
                listeners.lock().remove(&id);
            }),
        })
    }

    fn prompts(
        &self,
        session: SessionId,
        server: Option<&str>,
    ) -> std::result::Result<Value, String> {
        McpHub::prompts(self, session, server)
    }

    fn prompt(
        &self,
        session: SessionId,
        server: &str,
        prompt: &str,
        arguments: Value,
    ) -> std::result::Result<Value, String> {
        McpHub::prompt(self, session, server, prompt, arguments)
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write;
    use std::net::TcpListener;
    use std::sync::atomic::AtomicUsize;

    use super::*;

    #[test]
    fn saved_resource_folders_are_pruned_once_they_are_old() {
        let data = tempfile::tempdir().unwrap();
        let old = data.path().join("mcp-files/old-chat");
        let recent = data.path().join("mcp-files/recent-chat");
        for folder in [&old, &recent] {
            std::fs::create_dir_all(folder).unwrap();
            std::fs::write(folder.join("a.pdf"), b"x").unwrap();
        }
        let eight_days = SystemTime::now() - Duration::from_secs(8 * 24 * 3600);
        std::fs::File::open(&old)
            .unwrap()
            .set_modified(eight_days)
            .unwrap();
        prune_saved_files(data.path(), SAVED_FILES_KEPT_FOR);
        assert!(!old.exists());
        assert!(recent.join("a.pdf").exists());
    }

    const PROTOCOL_VERSION: &str = PROTOCOL_VERSIONS[0];
    const START_TIMEOUT: Duration = Duration::from_secs(10);

    impl McpHub {
        fn call(
            &self,
            session: SessionId,
            name: &str,
            tool: &str,
            arguments: Value,
            write: bool,
        ) -> std::result::Result<Value, String> {
            self.call_with_id(session, name, tool, arguments, write, None)
        }

        fn register_plain(&self, session: SessionId, cwd: &Path, servers: &Map<String, Value>) {
            self.register(session, cwd, servers, None);
        }
    }

    fn quick(data: &Path) -> McpHub {
        McpHub::with_timeouts(
            data.to_path_buf(),
            Timeouts {
                start: Duration::from_secs(20),
                list: Duration::from_secs(10),
                call: Duration::from_secs(2),
                window: Duration::from_secs(10),
            },
        )
    }

    fn env_of(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> + Send + Sync + 'static {
        let pairs: Vec<(String, String)> = pairs
            .iter()
            .map(|(key, value)| (key.to_string(), value.to_string()))
            .collect();
        move |name| {
            pairs
                .iter()
                .find(|(key, _)| key == name)
                .map(|(_, value)| value.clone())
        }
    }

    const MOCK: &str = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/fixtures/mock_mcp_server.py"
    );

    fn session() -> SessionId {
        SessionId(uuid::Uuid::new_v4())
    }

    fn stdio(args: &[&str]) -> Value {
        json!({ "command": "python3", "args": args })
    }

    fn servers(entries: &[(&str, Value)]) -> Map<String, Value> {
        entries
            .iter()
            .map(|(name, config)| (name.to_string(), config.clone()))
            .collect()
    }

    fn text(result: &Value) -> String {
        result["content"][0]["text"]
            .as_str()
            .unwrap_or_default()
            .to_string()
    }

    #[test]
    fn a_stdio_server_starts_on_the_first_call_and_again_after_it_died() {
        let data = tempfile::tempdir().unwrap();
        let hub = McpHub::new(data.path().to_path_buf());
        let chat = session();
        hub.register_plain(chat, data.path(), &servers(&[("mock", stdio(&[MOCK]))]));
        // Nothing runs before a call needs it.
        assert!(hub.states()[0].process.is_none());

        let first = hub
            .call(chat, "mock", "echo", json!({ "text": "hi" }), true)
            .unwrap();
        let (pid, _) = text(&first)
            .split_once(':')
            .map(|(pid, rest)| (pid.to_string(), rest.to_string()))
            .unwrap();
        assert!(text(&first).ends_with(":hi"));
        assert!(hub.states()[0].process.is_some());

        // The server dies in the middle of a call: the agent is told, with what it said.
        let crashed = hub
            .call(chat, "mock", "crash", json!({}), true)
            .unwrap_err();
        assert!(crashed.contains("crashing on purpose"), "{crashed}");
        assert!(crashed.contains("starts the server again"), "{crashed}");

        // The next call starts it again.
        let again = hub
            .call(chat, "mock", "echo", json!({ "text": "back" }), true)
            .unwrap();
        assert!(text(&again).ends_with(":back"));
        assert_ne!(text(&again).split(':').next().unwrap(), pid);

        // Its tools are kept for the next chat, which is told of them before anything runs.
        let summary = hub.summary(&servers(&[("mock", stdio(&[MOCK]))]));
        assert!(summary.contains("- mock: echo, crash"), "{summary}");
        hub.forget(chat);
        assert!(hub.states().is_empty());
    }

    #[test]
    fn a_server_that_cannot_start_says_why_and_is_tried_again() {
        let data = tempfile::tempdir().unwrap();
        let hub = McpHub::new(data.path().to_path_buf());
        let chat = session();
        let failing = stdio(&[
            "-c",
            "import sys; sys.stderr.write('npm ERR! 404 Not Found - some-mcp\\n'); sys.exit(1)",
        ]);
        hub.register_plain(
            chat,
            data.path(),
            &servers(&[("broken", failing), ("mock", stdio(&[MOCK]))]),
        );

        let error = hub
            .call(chat, "broken", "anything", json!({}), true)
            .unwrap_err();
        assert!(error.contains("npm ERR! 404"), "{error}");
        // The list shows each server as it stands, and the others still work.
        hub.tools(chat, "mock", None).unwrap();
        let catalog = hub.catalog(chat);
        let listed = catalog["servers"].as_array().unwrap();
        assert_eq!(listed[0]["server"], "broken");
        assert_eq!(listed[0]["status"], "failed");
        assert!(listed[0]["error"].as_str().unwrap().contains("npm ERR!"));
        assert_eq!(listed[1]["status"], "running");
        assert_eq!(listed[1]["tools"][0]["name"], "echo");
        // Asked again, it is started again (and fails again here, the same way).
        let error = hub
            .call(chat, "broken", "anything", json!({}), true)
            .unwrap_err();
        assert!(error.contains("npm ERR! 404"), "{error}");
        let missing = hub.call(chat, "nope", "x", json!({}), true).unwrap_err();
        assert!(missing.contains("broken, mock"), "{missing}");
        hub.forget(chat);
    }

    #[test]
    fn a_read_only_chat_calls_only_tools_that_say_they_read() {
        let data = tempfile::tempdir().unwrap();
        let hub = McpHub::new(data.path().to_path_buf());
        let chat = session();
        hub.register_plain(chat, data.path(), &servers(&[("mock", stdio(&[MOCK]))]));
        assert!(
            hub.call(chat, "mock", "echo", json!({ "text": "x" }), false)
                .is_ok()
        );
        let refused = hub
            .call(chat, "mock", "crash", json!({}), false)
            .unwrap_err();
        assert!(refused.contains("read-only"), "{refused}");
        let schema = hub.tools(chat, "mock", Some("echo")).unwrap();
        assert_eq!(
            schema["tools"][0]["inputSchema"]["properties"]["text"]["type"],
            "string"
        );
        hub.forget(chat);
    }

    #[test]
    fn composer_lists_resources_and_expands_a_prompt_with_arguments() {
        let data = tempfile::tempdir().unwrap();
        let hub = quick(data.path());
        let chat = session();
        let server = "sample__é_";
        hub.register_plain(chat, data.path(), &servers(&[(server, stdio(&[MOCK]))]));

        // Opening the picker is not a use of the server: it lists what a running one offers and starts
        // nothing.
        assert!(hub.composer_items(chat, false).is_empty());
        assert!(hub.states()[0].process.is_none());
        hub.tools(chat, server, None).unwrap();
        let items = hub.composer_items(chat, false);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].kind, ComposerResourceKind::McpPrompt);
        assert_eq!(items[0].source.as_deref(), Some(server));
        assert_eq!(items[0].hint.as_deref(), Some("[who]"));
        let (prompt, images) = hub
            .expand_prompt_command(chat, &items[0].name, "Ada Lovelace")
            .unwrap();
        assert!(prompt.contains("Hello Ada Lovelace"), "{prompt}");
        assert!(images.is_empty());
        let (prompt, _) = hub
            .expand_prompt_command(chat, &items[0].name, r#"{"who":"Grace","n":1}"#)
            .unwrap();
        assert!(prompt.contains("Hello Grace (str)"), "{prompt}");

        let resources = hub.composer_items(chat, true);
        assert_eq!(resources.len(), 3);
        assert_eq!(resources[0].name, "mem://note");
        assert_eq!(resources[0].source.as_deref(), Some(server));
        hub.forget(chat);
    }

    #[test]
    fn a_stdio_servers_form_uses_the_chat_question_handler() {
        let data = tempfile::tempdir().unwrap();
        let hub = quick(data.path());
        let chat = session();
        hub.set_asker(Arc::new(move |session, question| {
            assert_eq!(session, chat);
            assert_eq!(question.header, "mock");
            assert!(question.question.contains("Release target"));
            assert_eq!(question.options[1].label, "Production");
            Ok(Some("Production".into()))
        }));
        hub.register_plain(
            chat,
            data.path(),
            &servers(&[("mock", stdio(&[MOCK, "--elicitation"]))]),
        );
        let reply = hub.call(chat, "mock", "elicit", json!({}), true).unwrap();
        let reply: Value = serde_json::from_str(&text(&reply)).unwrap();
        assert_eq!(
            reply,
            json!({ "action": "accept", "content": {"target": "prod"} })
        );
        hub.forget(chat);
    }

    #[test]
    fn stopping_a_chat_cancels_its_active_tool_call_without_restarting_the_server() {
        let data = tempfile::tempdir().unwrap();
        let hub = McpHub::new(data.path().to_path_buf());
        let chat = session();
        let log = data.path().join("calls.log");
        let mut config = stdio(&[MOCK]);
        config["env"] = json!({ "MOCK_LOG": log });
        hub.register_plain(chat, data.path(), &servers(&[("mock", config)]));
        let before = hub.call(chat, "mock", "echo", json!({}), true).unwrap();
        thread::scope(|scope| {
            let (done, result) = mpsc::channel();
            let hub = &hub;
            scope.spawn(move || {
                let _ = done.send(hub.call_with_id(
                    chat,
                    "mock",
                    "slow",
                    json!({}),
                    true,
                    Some("request"),
                ));
            });
            let deadline = Instant::now() + Duration::from_secs(5);
            while !hub
                .running
                .lock()
                .get(&(chat, "request".into()))
                .is_some_and(|call| call.lock().sent.is_some())
                && Instant::now() < deadline
            {
                thread::sleep(Duration::from_millis(5));
            }
            hub.cancel_session(chat);
            let error = result
                .recv_timeout(Duration::from_secs(5))
                .unwrap()
                .unwrap_err();
            assert!(error.contains("cancelled"), "{error}");
        });
        let after = hub.call(chat, "mock", "echo", json!({}), true).unwrap();
        assert_eq!(before, after);
        assert!(std::fs::read_to_string(log).unwrap().contains("cancelled"));
        hub.forget(chat);
    }

    /// One request as the server got it.
    #[derive(Debug, Clone)]
    struct Seen {
        method: String,
        headers: Vec<(String, String)>,
        body: Value,
    }

    impl Seen {
        fn header(&self, name: &str) -> Option<&str> {
            self.headers
                .iter()
                .find(|(key, _)| key.eq_ignore_ascii_case(name))
                .map(|(_, value)| value.as_str())
        }
    }

    /// A server on a local port that answers each request with what `answer` makes of it.
    fn upstream(
        answer: impl Fn(&Seen) -> Vec<u8> + Send + Sync + 'static,
    ) -> (String, Arc<Mutex<Vec<Seen>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/mcp", listener.local_addr().unwrap());
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = Arc::clone(&seen);
        thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { break };
                let mut raw = Vec::new();
                let mut chunk = [0u8; 4096];
                let end = loop {
                    let n = stream.read(&mut chunk).unwrap_or(0);
                    if n == 0 {
                        break None;
                    }
                    raw.extend_from_slice(&chunk[..n]);
                    if let Some(at) = raw.windows(4).position(|window| window == b"\r\n\r\n") {
                        break Some(at);
                    }
                };
                let Some(end) = end else { continue };
                let head = String::from_utf8_lossy(&raw[..end]).to_string();
                let mut lines = head.lines();
                let method = lines
                    .next()
                    .and_then(|line| line.split(' ').next())
                    .unwrap_or_default()
                    .to_string();
                let headers: Vec<(String, String)> = lines
                    .filter_map(|line| line.split_once(':'))
                    .map(|(name, value)| (name.trim().to_string(), value.trim().to_string()))
                    .collect();
                let length: usize = headers
                    .iter()
                    .find(|(name, _)| name.eq_ignore_ascii_case("content-length"))
                    .and_then(|(_, value)| value.parse().ok())
                    .unwrap_or(0);
                let mut body = raw[end + 4..].to_vec();
                while body.len() < length {
                    let n = stream.read(&mut chunk).unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    body.extend_from_slice(&chunk[..n]);
                }
                let seen = Seen {
                    method,
                    headers,
                    body: serde_json::from_slice(&body).unwrap_or(Value::Null),
                };
                let reply = answer(&seen);
                log.lock().push(seen);
                let _ = stream.write_all(&reply);
                let _ = stream.flush();
            }
        });
        (url, seen)
    }

    fn reply(status: &str, kind: &str, extra: &str, body: &str) -> Vec<u8> {
        format!(
            "HTTP/1.1 {status}\r\nContent-Type: {kind}\r\n{extra}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .into_bytes()
    }

    #[test]
    fn a_dropped_http_response_resumes_after_its_event_without_repeating_the_call() {
        let data = tempfile::tempdir().unwrap();
        let hub = quick(data.path());
        let chat = session();
        let call_id = Arc::new(Mutex::new(Value::Null));
        let id = Arc::clone(&call_id);
        let (url, seen) = upstream(move |request| {
            let response = |result: Value, extra| {
                let body = json!({ "jsonrpc": "2.0", "id": request.body["id"], "result": result });
                reply("200 OK", "application/json", extra, &body.to_string())
            };
            if request.method == "GET" {
                if request.header("last-event-id") == Some("checkpoint") {
                    let body = json!({ "jsonrpc": "2.0", "id": *id.lock(), "result": { "content": [{"type": "text", "text": "resumed"}] } });
                    return reply(
                        "200 OK",
                        "text/event-stream",
                        "",
                        &format!("data: {body}\n\n"),
                    );
                }
                return reply("405 Method Not Allowed", "application/json", "", "");
            }
            match request.body["method"].as_str() {
                Some("initialize") => response(
                    json!({ "protocolVersion": PROTOCOL_VERSION, "capabilities": {"tools": {}} }),
                    "Mcp-Session-Id: resuming\r\n",
                ),
                Some("tools/list") => response(json!({ "tools": [{ "name": "write" }] }), ""),
                Some("tools/call") => {
                    *id.lock() = request.body["id"].clone();
                    reply(
                        "200 OK",
                        "text/event-stream",
                        "",
                        "id: checkpoint\ndata:\n\n",
                    )
                }
                _ => reply("202 Accepted", "application/json", "", ""),
            }
        });
        hub.register_plain(
            chat,
            data.path(),
            &servers(&[("remote", json!({ "url": url, "type": "http" }))]),
        );
        assert_eq!(
            text(&hub.call(chat, "remote", "write", json!({}), true).unwrap()),
            "resumed"
        );
        let seen = seen.lock();
        assert_eq!(
            seen.iter()
                .filter(|req| req.body["method"] == "tools/call")
                .count(),
            1
        );
        let resume = seen
            .iter()
            .find(|req| req.header("last-event-id") == Some("checkpoint"))
            .unwrap();
        assert_eq!(resume.header("mcp-session-id"), Some("resuming"));
        assert_eq!(
            resume.header("mcp-protocol-version"),
            Some(PROTOCOL_VERSION)
        );
        drop(seen);
        hub.forget(chat);
    }

    #[test]
    fn a_notification_on_the_http_get_stream_invalidates_the_tools_list() {
        let data = tempfile::tempdir().unwrap();
        let hub = quick(data.path());
        let chat = session();
        let lists = AtomicUsize::new(0);
        let (url, _) = upstream(move |request| {
            if request.method == "GET" {
                return reply(
                    "200 OK",
                    "text/event-stream",
                    "",
                    "id: changed\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/tools/list_changed\"}\n\n",
                );
            }
            let result = match request.body["method"].as_str() {
                Some("initialize") => {
                    json!({ "protocolVersion": PROTOCOL_VERSION, "capabilities": {"tools": {"listChanged": true}} })
                }
                Some("tools/list") => {
                    let name = if lists.fetch_add(1, Ordering::SeqCst) == 0 {
                        "old"
                    } else {
                        "new"
                    };
                    json!({ "tools": [{ "name": name }] })
                }
                _ => return reply("202 Accepted", "application/json", "", ""),
            };
            let body = json!({ "jsonrpc": "2.0", "id": request.body["id"], "result": result });
            reply("200 OK", "application/json", "", &body.to_string())
        });
        hub.register_plain(
            chat,
            data.path(),
            &servers(&[("remote", json!({ "url": url, "type": "http" }))]),
        );
        let deadline = Instant::now() + Duration::from_secs(2);
        loop {
            let result = hub.tools(chat, "remote", None).unwrap();
            if result["tools"][0]["name"] == "new" {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "standing stream did not refresh the tools"
            );
            thread::sleep(Duration::from_millis(5));
        }
        hub.forget(chat);
    }

    #[test]
    fn gateway_lists_reads_and_subscribes_to_resources_over_http() {
        let data = tempfile::tempdir().unwrap();
        let hub = Arc::new(quick(data.path()));
        let db = Arc::new(crate::adapters::sqlite::SqliteStore::open_in_memory().unwrap());
        let api = crate::api::ApiServer::start(db).unwrap();
        api.set_mcp_servers(Arc::clone(&hub) as Arc<dyn crate::api::McpServers>);
        let chat = session();
        let another = session();
        let access = api.issue_token(chat, false);
        let other_access = api.issue_token(another, false);
        hub.register_plain(
            chat,
            data.path(),
            &servers(&[("mock", stdio(&[MOCK, "--subscriptions"]))]),
        );
        hub.register_plain(
            another,
            data.path(),
            &servers(&[("other", stdio(&[MOCK, "--subscriptions"]))]),
        );
        let other_events = crate::api::McpServers::resource_events(hub.as_ref(), another).unwrap();
        let agent = http_agent(Some(Duration::from_secs(5)));
        let url = format!("{}/mcp/servers", access.url);
        let auth = format!("Bearer {}", access.token);
        let rpc = |method: &str, params: Value, auth: &str| -> Value {
            let body = json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params });
            let mut response = agent
                .post(&url)
                .header("Authorization", auth)
                .header("Content-Type", "application/json")
                .send(body.to_string().as_bytes())
                .unwrap();
            let body = response.body_mut().read_to_string().unwrap();
            serde_json::from_str(&body).unwrap()
        };
        assert_eq!(
            rpc("initialize", json!({}), &auth)["result"]["capabilities"]["resources"]["subscribe"],
            true
        );
        let mut stream = stream_of(
            agent
                .get(&url)
                .header("Authorization", &auth)
                .header("Accept", "text/event-stream")
                .call()
                .unwrap(),
        );
        let resources = rpc("resources/list", json!({}), &auth);
        let uri = resources["result"]["resources"][0]["uri"].as_str().unwrap();
        let read = rpc("resources/read", json!({ "uri": uri }), &auth);
        assert_eq!(read["result"]["contents"][0]["uri"], uri);
        assert_eq!(read["result"]["contents"][0]["text"], "a note");
        let foreign = rpc(
            "resources/subscribe",
            json!({ "uri": uri }),
            &format!("Bearer {}", other_access.token),
        );
        assert!(foreign["error"].is_object());
        assert_eq!(
            rpc("resources/subscribe", json!({ "uri": uri }), &auth)["result"],
            json!({})
        );
        assert_eq!(
            text(&hub.call(chat, "mock", "update", json!({}), true).unwrap()),
            "updated"
        );
        let update: Value =
            serde_json::from_str(&next_event(&mut stream).unwrap().unwrap().data).unwrap();
        assert_eq!(update["method"], "notifications/resources/updated");
        assert_eq!(update["params"]["uri"], uri);
        assert!(other_events.receiver.try_recv().is_err());

        // The new connection restores existing subscriptions before handling a tool call.
        assert!(hub.call(chat, "mock", "crash", json!({}), true).is_err());
        let local = crate::api::McpServers::resource_events(hub.as_ref(), chat).unwrap();
        assert_eq!(
            text(&hub.call(chat, "mock", "update", json!({}), true).unwrap()),
            "updated"
        );
        assert_eq!(
            local.receiver.recv_timeout(Duration::from_secs(2)).unwrap()["params"]["uri"],
            uri
        );

        assert_eq!(
            rpc("resources/unsubscribe", json!({ "uri": uri }), &auth)["result"],
            json!({})
        );
        assert_eq!(
            text(&hub.call(chat, "mock", "update", json!({}), true).unwrap()),
            "updated"
        );
        assert!(local.receiver.try_recv().is_err());
        hub.forget_all();
    }

    #[test]
    fn server_sampling_uses_only_approved_text_and_shares_only_an_approved_result() {
        let data = tempfile::tempdir().unwrap();
        let (url, seen) = upstream(|_| {
            reply("200 OK", "application/json", "", &json!({
            "model": "test-model",
            "choices": [{ "message": { "content": "A test answer" }, "finish_reason": "stop" }]
        }).to_string())
        });
        let mut hub = quick(data.path());
        hub.sampling = SamplingClient::new(&url, "test-model".into(), Some("test-token".into()));
        let chat = session();
        let approvals = Arc::new(AtomicUsize::new(0));
        let answers = Arc::clone(&approvals);
        hub.set_asker(Arc::new(move |scope, question| {
            assert_eq!(scope, chat);
            let step = answers.fetch_add(1, Ordering::SeqCst);
            let expected = if step == 2 || step == 4 {
                "A test answer"
            } else {
                "A test request"
            };
            assert!(question.question.contains(expected), "{question:?}");
            Ok(Some(
                if matches!(step, 0 | 2) {
                    "Decline"
                } else {
                    "Allow"
                }
                .into(),
            ))
        }));
        hub.register_plain(
            chat,
            data.path(),
            &servers(&[("mock", stdio(&[MOCK, "--sampling"]))]),
        );
        let ask = || {
            serde_json::from_str::<Value>(&text(
                &hub.call(chat, "mock", "sample", json!({}), true).unwrap(),
            ))
            .unwrap()
        };
        assert!(ask()["error"].is_object());
        assert!(
            seen.lock().is_empty(),
            "declined input must never reach the model"
        );
        assert!(ask()["error"].is_object());
        assert_eq!(seen.lock().len(), 1);
        assert_eq!(ask()["result"]["content"]["text"], "A test answer");
        assert_eq!(approvals.load(Ordering::SeqCst), 5);
        let requests = seen.lock();
        assert_eq!(requests.len(), 2);
        assert_eq!(
            requests[0].header("Authorization"),
            Some("Bearer test-token")
        );
        assert_eq!(
            requests[0].body["messages"],
            json!([{"role": "user", "content": "A test request"}])
        );
        assert_eq!(requests[0].body["max_tokens"], 32);
        hub.forget_all();
    }

    /// A streamable HTTP server: sessions are numbered, and it forgets the first one after one
    /// call, the way a server that restarted does.
    fn streamable() -> (String, Arc<Mutex<Vec<Seen>>>) {
        let sessions = Arc::new(AtomicUsize::new(0));
        let calls = Arc::new(AtomicUsize::new(0));
        upstream(move |seen| {
            let id = seen.body.get("id").cloned().unwrap_or(Value::Null);
            let method = seen
                .body
                .get("method")
                .and_then(Value::as_str)
                .unwrap_or_default();
            if seen.method == "DELETE" {
                return reply("200 OK", "application/json", "", "{}");
            }
            if method == "initialize" {
                let n = sessions.fetch_add(1, Ordering::SeqCst) + 1;
                let body = json!({ "jsonrpc": "2.0", "id": id, "result": { "protocolVersion": PROTOCOL_VERSION, "capabilities": {} } });
                return reply(
                    "200 OK",
                    "application/json",
                    &format!("Mcp-Session-Id: s-{n}\r\n"),
                    &body.to_string(),
                );
            }
            if id.is_null() {
                return reply("202 Accepted", "application/json", "", "");
            }
            let session = seen
                .header("mcp-session-id")
                .unwrap_or_default()
                .to_string();
            if method == "tools/call"
                && session == "s-1"
                && calls.fetch_add(1, Ordering::SeqCst) > 0
            {
                return reply("404 Not Found", "application/json", "", "{}");
            }
            let result = if method == "tools/list" {
                json!({ "tools": [{ "name": "search", "description": "Find.", "inputSchema": { "type": "object" }, "annotations": { "readOnlyHint": true } }] })
            } else {
                json!({ "content": [{ "type": "text", "text": format!("{session}:{}", seen.body["params"]["arguments"]["q"].as_str().unwrap_or("")) }] })
            };
            // Answers come as an event stream, after a notification.
            let body = format!(
                "event: message\ndata: {}\n\nevent: message\ndata: {}\n\n",
                json!({ "jsonrpc": "2.0", "method": "notifications/progress", "params": {} }),
                json!({ "jsonrpc": "2.0", "id": id, "result": result })
            );
            reply("200 OK", "text/event-stream", "", &body)
        })
    }

    #[test]
    fn a_remote_server_that_forgot_the_session_gets_a_new_one_and_the_call_goes_through() {
        let data = tempfile::tempdir().unwrap();
        let hub = McpHub::new(data.path().to_path_buf());
        let chat = session();
        let (url, seen) = streamable();
        hub.register_plain(
            chat,
            data.path(),
            &servers(&[(
                "remote",
                json!({ "url": url, "headers": { "X-Team": "a" } }),
            )]),
        );

        let first = hub
            .call(chat, "remote", "search", json!({ "q": "one" }), false)
            .unwrap();
        assert_eq!(text(&first), "s-1:one");
        let second = hub
            .call(chat, "remote", "search", json!({ "q": "two" }), false)
            .unwrap();
        assert_eq!(text(&second), "s-2:two");

        hub.forget(chat);
        let seen = seen.lock().clone();
        assert!(
            seen.iter()
                .all(|request| request.header("x-team") == Some("a"))
        );
        let listed = seen
            .iter()
            .find(|request| request.body["method"] == "tools/list")
            .unwrap();
        assert_eq!(
            listed.header("mcp-protocol-version"),
            Some(PROTOCOL_VERSION)
        );
        assert!(
            listed
                .header("accept")
                .unwrap()
                .contains("text/event-stream")
        );
        // The forgotten session and the last one are both ended.
        assert_eq!(
            seen.iter()
                .filter(|request| request.method == "DELETE")
                .count(),
            2
        );
    }

    #[test]
    fn a_remote_server_gets_the_saved_sign_in_and_a_refusal_points_at_settings() {
        let data = tempfile::tempdir().unwrap();
        // The sign-in is kept for the server's own address; the requests go to a local stand-in.
        let config = json!({ "url": "https://mcp.example.test/mcp" });
        mcp_oauth::save_for_test(data.path(), "https://mcp.example.test/mcp", "token-1");
        let (url, seen) = upstream(|seen| {
            if seen.header("authorization") == Some("Bearer token-1") {
                let id = seen.body.get("id").cloned().unwrap_or(Value::Null);
                let body = json!({ "jsonrpc": "2.0", "id": id, "result": { "protocolVersion": PROTOCOL_VERSION } });
                reply("200 OK", "application/json", "", &body.to_string())
            } else {
                reply("401 Unauthorized", "application/json", "", "{}")
            }
        });
        let remote = Remote {
            url: Url::parse(&url).unwrap(),
            headers: vec![("Authorization".into(), "Bearer stale".into())],
            oauth: Some((data.path().to_path_buf(), config)),
            auth: Auth::SignIn,
        };
        let answerer = Answerer {
            roots: json!([]),
            session: session(),
            server: "docs".into(),
            asker: None,
            resources: None,
            sampling: None,
        };
        let http = Http::new(
            remote,
            http_agent(Some(Duration::from_secs(10))),
            http_agent(Some(LISTEN_FOR)),
            answerer.clone(),
            Arc::default(),
        );
        assert!(http.request("initialize", json!({}), START_TIMEOUT).is_ok());

        let refused = Http::new(
            Remote {
                url: Url::parse(&url).unwrap(),
                headers: Vec::new(),
                oauth: None,
                auth: Auth::None,
            },
            http_agent(Some(Duration::from_secs(10))),
            http_agent(Some(LISTEN_FOR)),
            answerer,
            Arc::default(),
        );
        assert_eq!(
            refused.request("initialize", json!({}), START_TIMEOUT),
            Err(Failure::Unauthorized)
        );
        assert!(sign_in_text("docs").contains("Settings > Skills & MCP"));
        assert_eq!(
            seen.lock()[0].header("authorization"),
            Some("Bearer token-1")
        );
    }

    #[test]
    fn an_older_sse_server_answers_on_its_stream() {
        // The stream gives the endpoint, then each answer once the matching POST came in.
        let (sender, receiver) = mpsc::channel::<Value>();
        let receiver = Arc::new(Mutex::new(receiver));
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { break };
                let sender = sender.clone();
                let receiver = Arc::clone(&receiver);
                thread::spawn(move || {
                    let mut reader = BufReader::new(stream.try_clone().unwrap());
                    let mut first = String::new();
                    reader.read_line(&mut first).unwrap();
                    let mut length = 0usize;
                    loop {
                        let mut line = String::new();
                        reader.read_line(&mut line).unwrap();
                        if line.trim().is_empty() {
                            break;
                        }
                        if let Some((name, value)) = line.split_once(':') {
                            if name.eq_ignore_ascii_case("content-length") {
                                length = value.trim().parse().unwrap_or(0);
                            }
                        }
                    }
                    if first.starts_with("GET") {
                        let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\nevent: endpoint\ndata: /messages?session=1\n\n");
                        let _ = stream.flush();
                        while let Ok(message) = receiver.lock().recv() {
                            let id = message["id"].clone();
                            let result = match message["method"].as_str() {
                                Some("tools/list") => {
                                    json!({ "tools": [{ "name": "t", "inputSchema": { "type": "object" } }] })
                                }
                                Some("tools/call") => {
                                    json!({ "content": [{ "type": "text", "text": "sse-ok" }] })
                                }
                                _ => json!({ "protocolVersion": PROTOCOL_VERSION }),
                            };
                            let event = format!(
                                "event: message\ndata: {}\n\n",
                                json!({ "jsonrpc": "2.0", "id": id, "result": result })
                            );
                            if stream.write_all(event.as_bytes()).is_err() {
                                break;
                            }
                            let _ = stream.flush();
                        }
                    } else {
                        let mut body = vec![0u8; length];
                        reader.read_exact(&mut body).unwrap();
                        let message: Value = serde_json::from_slice(&body).unwrap();
                        assert!(first.contains("/messages?session=1"), "{first}");
                        if message.get("id").is_some() {
                            sender.send(message).unwrap();
                        }
                        let _ = stream.write_all(b"HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                    }
                });
            }
        });
        let data = tempfile::tempdir().unwrap();
        let hub = McpHub::new(data.path().to_path_buf());
        let chat = session();
        hub.register_plain(
            chat,
            data.path(),
            &servers(&[("old", json!({ "url": format!("{base}/sse") }))]),
        );
        let result = hub.call(chat, "old", "t", json!({}), true).unwrap();
        assert_eq!(text(&result), "sse-ok");
        hub.forget(chat);
    }

    // ------------------------------------------------------------- the config, as harnesses read it

    #[test]
    fn variables_and_the_home_are_expanded_the_way_the_harnesses_do() {
        let env = env_of(&[
            ("TOKEN", "t-1"),
            ("HOST", "mcp.example.test"),
            ("EMPTY", ""),
        ]);
        let resolved = resolve(
            &json!({
                "command": "~/bin/server",
                "args": ["--host=${HOST}", "${MISSING:-fallback}", "$HOST", "${not valid}", "~/data"],
                "env": { "API_KEY": "${TOKEN}", "BLANK": "${EMPTY:-x}", "GONE": "${NOPE}" },
                "cwd": "~/work"
            }),
            &env,
        );
        let home = home_dir().unwrap().to_string_lossy().into_owned();
        let config = &resolved.config;
        assert_eq!(config["command"], format!("{home}/bin/server"));
        assert_eq!(
            config["args"],
            json!([
                "--host=mcp.example.test",
                "fallback",
                "$HOST",
                "${not valid}",
                format!("{home}/data")
            ])
        );
        assert_eq!(
            config["env"],
            json!({ "API_KEY": "t-1", "BLANK": "x", "GONE": "" })
        );
        assert_eq!(config["cwd"], format!("{home}/work"));
        assert_eq!(resolved.missing, ["NOPE"]);
    }

    #[test]
    fn codex_spellings_of_headers_and_tokens_become_headers() {
        let env = env_of(&[("GH", "gh-token"), ("TEAM", "core")]);
        let resolved = resolve(
            &json!({
                "url": "https://${MISSING:-api.example.test}/mcp",
                "bearer_token_env_var": "GH",
                "http_headers": { "X-Client": "ataraxia" },
                "env_http_headers": { "X-Team": "TEAM", "X-Gone": "NOT_SET" },
                "headers": { "X-Extra": "${TEAM}" }
            }),
            &env,
        );
        let config = &resolved.config;
        assert_eq!(config["url"], "https://api.example.test/mcp");
        assert_eq!(
            config["headers"],
            json!({
                "Authorization": "Bearer gh-token",
                "X-Client": "ataraxia",
                "X-Team": "core",
                "X-Extra": "core"
            })
        );
        assert!(config.get("bearer_token_env_var").is_none());
        assert_eq!(resolved.missing, ["NOT_SET"]);
        // A token of its own: the app does not try to sign in to it.
        assert!(!mcp_oauth::signs_in(config));
        assert_eq!(
            kind_of(&json!({ "url": "https://x/mcp", "type": "streamable-http" })),
            Kind::Http
        );
        assert_eq!(
            kind_of(&json!({ "url": "https://x/events", "transport": "SSE" })),
            Kind::Sse
        );
        assert_eq!(
            kind_of(&json!({ "command": "x", "type": "stdio" })),
            Kind::Stdio
        );
    }

    #[test]
    fn a_stdio_server_gets_its_variables_and_runs_in_its_folder() {
        let data = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(data.path().join("sub")).unwrap();
        let hub = McpHub::new(data.path().to_path_buf()).with_env(env_of(&[("SECRET", "s3")]));
        let chat = session();
        hub.register_plain(
            chat,
            data.path(),
            &servers(&[
                ("vars", json!({ "command": "python3", "args": [MOCK], "env": { "MOCK_VAR": "${SECRET}" }, "cwd": "sub" })),
                ("nowhere", json!({ "command": "python3", "args": [MOCK], "cwd": "missing" })),
                ("unset", json!({ "command": "python3", "args": [MOCK, "${NOT_THERE}"], "env": { "MOCK_VAR": "${NOT_THERE}" } })),
                ("absent", json!({ "command": "no-such-mcp-server-xyz" })),
            ]),
        );
        assert_eq!(
            text(&hub.call(chat, "vars", "env", json!({}), true).unwrap()),
            "s3"
        );
        let folder = text(&hub.call(chat, "vars", "cwd", json!({}), true).unwrap());
        assert!(folder.ends_with("/sub"), "{folder}");
        let nowhere = hub
            .call(chat, "nowhere", "env", json!({}), true)
            .unwrap_err();
        assert!(nowhere.contains("folder does not exist"), "{nowhere}");
        // A variable with no value is named, so the developer knows what to set.
        let unset = text(&hub.call(chat, "unset", "env", json!({}), true).unwrap());
        assert_eq!(unset, "");
        let absent = hub.call(chat, "absent", "x", json!({}), true).unwrap_err();
        assert!(
            absent.contains("command not found: no-such-mcp-server-xyz"),
            "{absent}"
        );
        hub.forget(chat);
    }

    #[test]
    fn a_missing_variable_is_named_when_the_server_fails() {
        let data = tempfile::tempdir().unwrap();
        let hub = McpHub::new(data.path().to_path_buf()).with_env(env_of(&[]));
        let chat = session();
        hub.register_plain(
            chat,
            data.path(),
            &servers(&[("needs", json!({ "command": "${SERVER_BIN}" }))]),
        );
        let error = hub.call(chat, "needs", "x", json!({}), true).unwrap_err();
        assert!(error.contains("SERVER_BIN"), "{error}");
        assert!(error.contains("variables of the shell"), "{error}");
        hub.forget(chat);
    }

    // ------------------------------------------------------------- the protocol over stdio

    #[test]
    fn an_older_server_is_asked_again_with_an_older_protocol_version() {
        let data = tempfile::tempdir().unwrap();
        let hub = McpHub::new(data.path().to_path_buf());
        let chat = session();
        hub.register_plain(
            chat,
            data.path(),
            &servers(&[("old", stdio(&[MOCK, "--old-protocol"]))]),
        );
        assert!(
            text(
                &hub.call(chat, "old", "echo", json!({ "text": "v" }), true)
                    .unwrap()
            )
            .ends_with(":v")
        );
        hub.forget(chat);
    }

    #[test]
    fn noise_and_bytes_that_are_not_utf8_on_stdout_do_not_break_the_server() {
        let data = tempfile::tempdir().unwrap();
        let hub = McpHub::new(data.path().to_path_buf());
        let chat = session();
        hub.register_plain(
            chat,
            data.path(),
            &servers(&[("noisy", stdio(&[MOCK, "--noise"]))]),
        );
        assert!(
            text(
                &hub.call(chat, "noisy", "echo", json!({ "text": "ok" }), true)
                    .unwrap()
            )
            .ends_with(":ok")
        );
        hub.forget(chat);
    }

    #[test]
    fn tools_are_read_page_by_page_and_a_repeated_cursor_ends_the_reading() {
        let data = tempfile::tempdir().unwrap();
        let hub = McpHub::new(data.path().to_path_buf());
        let chat = session();
        hub.register_plain(
            chat,
            data.path(),
            &servers(&[("paged", stdio(&[MOCK, "--paged"]))]),
        );
        let tools = hub.tools(chat, "paged", None).unwrap();
        assert_eq!(tools["tools"].as_array().unwrap().len(), TOOL_COUNT);
        hub.forget(chat);
    }

    const TOOL_COUNT: usize = 9;

    #[test]
    fn the_server_is_told_the_chats_folder_when_it_asks_for_roots() {
        let data = tempfile::tempdir().unwrap();
        let hub = McpHub::new(data.path().to_path_buf());
        let chat = session();
        hub.register_plain(chat, data.path(), &servers(&[("mock", stdio(&[MOCK]))]));
        let roots: Value = serde_json::from_str(&text(
            &hub.call(chat, "mock", "roots", json!({}), true).unwrap(),
        ))
        .unwrap();
        let uri = roots["roots"][0]["uri"].as_str().unwrap();
        assert_eq!(
            Url::parse(uri).unwrap().to_file_path().unwrap(),
            data.path()
        );
        hub.forget(chat);
    }

    #[test]
    fn a_call_that_takes_too_long_is_cancelled_and_the_server_keeps_running() {
        let data = tempfile::tempdir().unwrap();
        let log = data.path().join("mock.log");
        let hub = quick(data.path());
        let chat = session();
        hub.register_plain(
            chat,
            data.path(),
            &servers(&[("mock", json!({ "command": "python3", "args": [MOCK], "env": { "MOCK_LOG": log.to_string_lossy() } }))]),
        );
        let before = text(
            &hub.call(chat, "mock", "echo", json!({ "text": "a" }), true)
                .unwrap(),
        );
        let error = hub.call(chat, "mock", "slow", json!({}), true).unwrap_err();
        assert!(error.contains("did not answer in time"), "{error}");
        // The server notes it when the notification reaches it.
        let deadline = Instant::now() + Duration::from_secs(5);
        let noted = loop {
            let noted = std::fs::read_to_string(&log).unwrap_or_default();
            if !noted.is_empty() || Instant::now() > deadline {
                break noted;
            }
            thread::sleep(Duration::from_millis(50));
        };
        assert!(noted.starts_with("cancelled "), "{noted}");
        // The id the server was told to cancel is the call's own.
        let (told, call) = noted
            .trim()
            .trim_start_matches("cancelled ")
            .split_once(' ')
            .unwrap();
        assert_eq!(format!("({told})"), call);
        let after = text(
            &hub.call(chat, "mock", "echo", json!({ "text": "b" }), true)
                .unwrap(),
        );
        assert_eq!(
            before.split(':').next(),
            after.split(':').next(),
            "same process"
        );
        hub.forget(chat);
    }

    #[test]
    fn a_tool_the_server_adds_later_is_found_and_errors_keep_their_detail() {
        let data = tempfile::tempdir().unwrap();
        let hub = McpHub::new(data.path().to_path_buf());
        let chat = session();
        hub.register_plain(chat, data.path(), &servers(&[("mock", stdio(&[MOCK]))]));
        let failed = hub.call(chat, "mock", "fail", json!({}), true).unwrap_err();
        assert!(
            failed.contains("Invalid params: text must not be empty"),
            "{failed}"
        );
        assert_eq!(
            text(&hub.call(chat, "mock", "grow", json!({}), true).unwrap()),
            "grown"
        );
        // The server said its tools changed: the new one is listed and can be called.
        assert_eq!(
            text(&hub.call(chat, "mock", "late", json!({}), true).unwrap()),
            "late-ok"
        );
        let listed = hub.tools(chat, "mock", Some("late")).unwrap();
        assert_eq!(listed["tools"][0]["name"], "late");
        let unknown = hub.call(chat, "mock", "nope", json!({}), true).unwrap_err();
        assert!(unknown.contains("has no tool \"nope\""), "{unknown}");
        hub.forget(chat);
    }

    #[test]
    fn the_servers_own_instructions_and_name_are_passed_on() {
        let data = tempfile::tempdir().unwrap();
        let hub = McpHub::new(data.path().to_path_buf());
        let chat = session();
        hub.register_plain(
            chat,
            data.path(),
            &servers(&[("mock", stdio(&[MOCK, "--instructions"]))]),
        );
        let tools = hub.tools(chat, "MOCK", None).unwrap();
        assert_eq!(tools["instructions"], "Use echo for tests.");
        assert_eq!(tools["serverInfo"]["name"], "mock");
        let catalog = hub.catalog(chat);
        assert_eq!(catalog["servers"][0]["instructions"], "Use echo for tests.");
        assert!(catalog["servers"][0]["resources"].is_string());
        hub.forget(chat);
        // A new chat sees them from what was kept, before the server runs.
        let next = session();
        hub.register_plain(
            next,
            data.path(),
            &servers(&[("mock", stdio(&[MOCK, "--instructions"]))]),
        );
        assert!(hub.states()[0].process.is_none());
        let catalog = hub.catalog(next);
        assert_eq!(catalog["servers"][0]["instructions"], "Use echo for tests.");
        assert!(
            hub.states()[0].process.is_none(),
            "known servers are not started to be listed"
        );
        hub.forget(next);
    }

    // ------------------------------------------------------------- which tools the agent may use

    fn ruled(mode: ToolMode, names: &[&str]) -> Value {
        let mut config = stdio(&[MOCK]);
        with_rule(
            &mut config,
            &ToolRule {
                mode,
                names: names.iter().map(|name| name.to_string()).collect(),
            },
        );
        config
    }

    fn names_of(listed: &Value) -> Vec<String> {
        listed
            .as_array()
            .unwrap()
            .iter()
            .map(|tool| tool["name"].as_str().unwrap().to_string())
            .collect()
    }

    #[test]
    fn a_rule_allows_everything_until_it_names_something() {
        let rule = |mode, names: &[&str]| ToolRule {
            mode,
            names: names.iter().map(|name| name.to_string()).collect(),
        };
        assert!(ToolRule::default().allows("anything"));
        assert!(
            rule(ToolMode::Deny, &[]).allows("anything") && rule(ToolMode::Deny, &[]).is_open()
        );
        let deny = rule(ToolMode::Deny, &["drop"]);
        assert!(!deny.allows("drop") && deny.allows("search") && !deny.is_open());
        // A list of what is allowed lets nothing else through, tools the server adds later included.
        let allow = rule(ToolMode::Allow, &["search"]);
        assert!(allow.allows("search") && !allow.allows("drop") && !allow.allows("new_tool"));
        assert!(!rule(ToolMode::Allow, &[]).allows("search"));
        // The rule travels in the config and comes out of it again, leaving the config as it was.
        let mut config = json!({ "command": "x" });
        with_rule(&mut config, &deny);
        assert_eq!(split_rule(&config), (json!({ "command": "x" }), deny));
        let mut open = json!({ "command": "x" });
        with_rule(&mut open, &ToolRule::default());
        assert!(open.get(TOOLS_KEY).is_none());
    }

    #[test]
    fn what_the_developer_blocks_is_not_listed_and_cannot_be_called_and_costs_no_start() {
        let data = tempfile::tempdir().unwrap();
        let hub = quick(data.path());
        let chat = session();
        hub.register_plain(
            chat,
            data.path(),
            &servers(&[
                ("blocking", ruled(ToolMode::Deny, &["crash", "cwd"])),
                ("allowing", ruled(ToolMode::Allow, &["echo"])),
                ("open", stdio(&[MOCK])),
            ]),
        );
        // A tool that is blocked is refused before the server is started for it.
        let refused = hub
            .call(chat, "blocking", "crash", json!({}), true)
            .unwrap_err();
        assert!(refused.contains("turned off by the developer"), "{refused}");
        assert!(hub.states().iter().all(|state| state.process.is_none()));
        // What is allowed works, and the server that would have crashed is still up.
        let echoed = hub
            .call(chat, "blocking", "echo", json!({ "text": "a" }), true)
            .unwrap();
        assert!(text(&echoed).ends_with(":a"));
        let listed = hub.tools(chat, "blocking", None).unwrap();
        let names = names_of(&listed["tools"]);
        assert!(names.contains(&"echo".to_string()));
        assert!(!names.contains(&"crash".to_string()) && !names.contains(&"cwd".to_string()));
        assert!(
            hub.tools(chat, "blocking", Some("crash"))
                .unwrap_err()
                .contains("turned off")
        );
        // Only what a list allows is there, and a tool the server has but the list lacks is refused.
        assert_eq!(
            names_of(&hub.tools(chat, "allowing", None).unwrap()["tools"]),
            vec!["echo"]
        );
        assert!(
            hub.call(chat, "allowing", "cwd", json!({}), true)
                .unwrap_err()
                .contains("turned off")
        );
        assert!(
            hub.call(chat, "allowing", "echo", json!({ "text": "b" }), true)
                .is_ok()
        );
        // The overview shows only what the agent may use, and a server with no rule shows it all.
        let overview = hub.catalog(chat);
        let tools_of = |name: &str| {
            let entry = overview["servers"]
                .as_array()
                .unwrap()
                .iter()
                .find(|e| e["server"] == name)
                .unwrap();
            names_of(&entry["tools"])
        };
        assert_eq!(tools_of("allowing"), vec!["echo"]);
        assert!(!tools_of("blocking").contains(&"crash".to_string()));
        hub.tools(chat, "open", None).unwrap();
        assert!(
            hub.catalog(chat)["servers"]
                .as_array()
                .unwrap()
                .iter()
                .any(|e| e["server"] == "open"
                    && names_of(&e["tools"]).contains(&"crash".to_string()))
        );
        hub.forget(chat);
    }

    #[test]
    fn a_rule_changed_in_settings_reaches_the_running_server_without_restarting_it() {
        let data = tempfile::tempdir().unwrap();
        let hub = quick(data.path());
        let chat = session();
        let current = Arc::new(Mutex::new(servers(&[("mock", stdio(&[MOCK]))])));
        let source = Arc::clone(&current);
        let resolver: Resolver = Arc::new(move || Some(source.lock().clone()));
        hub.register(chat, data.path(), &current.lock().clone(), Some(resolver));
        let pid = pid_of(&text(
            &hub.call(chat, "mock", "echo", json!({ "text": "a" }), true)
                .unwrap(),
        ));
        // The developer blocks a tool: the next call, in the same chat, is refused.
        *current.lock() = servers(&[("mock", ruled(ToolMode::Deny, &["cwd"]))]);
        thread::sleep(SYNC_EVERY + Duration::from_millis(100));
        assert!(
            hub.call(chat, "mock", "cwd", json!({}), true)
                .unwrap_err()
                .contains("turned off")
        );
        let after = pid_of(&text(
            &hub.call(chat, "mock", "echo", json!({ "text": "b" }), true)
                .unwrap(),
        ));
        assert_eq!(after, pid, "a change of the rule restarted the server");
        // And lifted again.
        *current.lock() = servers(&[("mock", stdio(&[MOCK]))]);
        thread::sleep(SYNC_EVERY + Duration::from_millis(100));
        assert!(hub.call(chat, "mock", "cwd", json!({}), true).is_ok());
        hub.forget(chat);
    }

    #[test]
    fn the_tools_of_a_server_are_found_for_the_settings_window_and_what_ran_before_is_not_run_again()
     {
        let data = tempfile::tempdir().unwrap();
        let hub = quick(data.path());
        let folder = tempfile::tempdir().unwrap();
        // Never run: it is started for the occasion, and stopped again.
        let tools = hub
            .discover("mock", &stdio(&[MOCK]), folder.path(), false)
            .unwrap();
        let names: Vec<_> = tools
            .iter()
            .map(|tool| tool["name"].as_str().unwrap())
            .collect();
        assert!(names.contains(&"echo") && names.contains(&"crash"));
        assert!(hub.states().is_empty(), "the server was left running");
        // Run before: the saved list answers, with a rule in the config or not, and without a start
        // (a folder that does not exist would fail one).
        let missing = folder.path().join("not-there");
        let saved = hub
            .discover("mock", &ruled(ToolMode::Deny, &["crash"]), &missing, false)
            .unwrap();
        assert_eq!(saved.len(), tools.len());
        // Asked to run it now, it does, and says why when it cannot.
        assert!(
            hub.discover("mock", &stdio(&[MOCK]), &missing, true)
                .is_err()
        );
        let broken = stdio(&[
            "-c",
            "import sys; sys.stderr.write('npm ERR! 404\\n'); sys.exit(1)",
        ]);
        let error = hub
            .discover("gone", &broken, folder.path(), false)
            .unwrap_err();
        assert!(error.contains("npm ERR! 404"), "{error}");
    }

    #[test]
    fn the_agents_overview_names_only_the_tools_it_may_use() {
        let data = tempfile::tempdir().unwrap();
        let hub = quick(data.path());
        let chat = session();
        let config = ruled(ToolMode::Allow, &["echo"]);
        hub.register_plain(chat, data.path(), &servers(&[("mock", config.clone())]));
        hub.tools(chat, "mock", None).unwrap();
        hub.forget(chat);
        let summary = hub.summary(&servers(&[("mock", config)]));
        assert!(summary.contains("- mock: echo"), "{summary}");
        assert!(
            !summary.contains("crash") && !summary.contains(" more"),
            "{summary}"
        );
    }

    // ------------------------------------------------------------- slow starts

    fn quick_attached(data: &Path, window: Duration) -> Arc<McpHub> {
        let hub = Arc::new(McpHub::with_timeouts(
            data.to_path_buf(),
            Timeouts {
                start: Duration::from_secs(20),
                list: Duration::from_secs(10),
                call: Duration::from_secs(5),
                window,
            },
        ));
        hub.attach();
        hub
    }

    fn wait_until(what: &str, mut probe: impl FnMut() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(15);
        while !probe() {
            assert!(Instant::now() < deadline, "timed out waiting for {what}");
            thread::sleep(Duration::from_millis(25));
        }
    }

    #[test]
    fn listing_the_servers_starts_nothing_and_answers_at_once() {
        let data = tempfile::tempdir().unwrap();
        let hub = quick_attached(data.path(), Duration::from_millis(200));
        let chat = session();
        hub.register_plain(
            chat,
            data.path(),
            &servers(&[
                ("slow", stdio(&[MOCK, "--slow-start"])),
                ("mock", stdio(&[MOCK])),
            ]),
        );
        let began = Instant::now();
        let catalog = hub.catalog(chat);
        assert!(began.elapsed() < Duration::from_millis(500));
        let listed = catalog["servers"].as_array().unwrap();
        assert_eq!(listed[0]["status"], "starts on first use");
        assert!(
            listed[0]["note"]
                .as_str()
                .unwrap()
                .contains("not known yet")
        );
        assert!(
            hub.states()
                .iter()
                .all(|state| state.process.is_none() && !state.starting)
        );
        hub.forget(chat);
    }

    #[test]
    fn a_server_that_is_slow_to_start_is_waited_for_a_short_while_and_then_left_to_start() {
        let data = tempfile::tempdir().unwrap();
        let hub = quick_attached(data.path(), Duration::from_millis(300));
        let chat = session();
        hub.register_plain(
            chat,
            data.path(),
            &servers(&[
                ("slow", stdio(&[MOCK, "--slow-start"])),
                ("mock", stdio(&[MOCK])),
            ]),
        );
        // Asking for its tools answers that it is starting, without holding anyone up.
        let began = Instant::now();
        let listed = hub.tools(chat, "slow", None).unwrap();
        assert!(began.elapsed() < Duration::from_millis(1500));
        assert_eq!(listed["status"], "starting", "{listed}");
        let state = |name: &str| {
            hub.states()
                .into_iter()
                .find(|state| state.name == name)
                .unwrap()
        };
        assert!(state("slow").starting);
        assert_eq!(hub.catalog(chat)["servers"][1]["status"], "starting");
        // Another server is not held up by it, and a call to the slow one says the same, and does
        // not start a second process.
        assert!(
            hub.call(chat, "mock", "echo", json!({ "text": "x" }), true)
                .is_ok()
        );
        let error = hub.call(chat, "slow", "echo", json!({}), true).unwrap_err();
        assert!(error.starts_with("server_starting:"), "{error}");
        assert!(error.contains("Nothing was done"), "{error}");
        // When it is up the same call goes through, on the one process that was started.
        wait_until("the slow server", || state("slow").connected);
        let pid = state("slow").process.unwrap().0;
        let called = hub
            .call(chat, "slow", "echo", json!({ "text": "hi" }), true)
            .unwrap();
        // The mock's echo says which process answered.
        assert_eq!(text(&called), format!("{pid}:hi"));
        assert_eq!(state("slow").process.unwrap().0, pid);
        assert!(!state("slow").starting);
        hub.forget(chat);
    }

    #[test]
    fn a_start_that_fails_in_the_background_says_why_and_is_tried_again() {
        let data = tempfile::tempdir().unwrap();
        let hub = quick_attached(data.path(), Duration::from_secs(5));
        let chat = session();
        let failing = stdio(&[
            "-c",
            "import sys; sys.stderr.write('npm ERR! 404\\n'); sys.exit(1)",
        ]);
        hub.register_plain(chat, data.path(), &servers(&[("broken", failing)]));
        let error = hub.tools(chat, "broken", None).unwrap_err();
        assert!(error.contains("npm ERR! 404"), "{error}");
        assert_eq!(hub.catalog(chat)["servers"][0]["status"], "failed");
        assert!(
            hub.call(chat, "broken", "x", json!({}), true)
                .unwrap_err()
                .contains("npm ERR! 404")
        );
        hub.forget(chat);
    }

    #[test]
    fn tools_already_known_are_listed_without_starting_the_server() {
        let data = tempfile::tempdir().unwrap();
        let hub = quick_attached(data.path(), Duration::from_millis(300));
        let first = session();
        hub.register_plain(first, data.path(), &servers(&[("mock", stdio(&[MOCK]))]));
        hub.tools(first, "mock", None).unwrap();
        hub.forget(first);
        let next = session();
        hub.register_plain(next, data.path(), &servers(&[("mock", stdio(&[MOCK]))]));
        let listed = hub.tools(next, "mock", Some("echo")).unwrap();
        assert_eq!(listed["tools"][0]["name"], "echo");
        assert!(
            hub.states()[0].process.is_none(),
            "a saved list is not worth a start"
        );
        hub.forget(next);
    }

    #[test]
    fn npx_is_told_to_prefer_what_it_has_unless_the_config_says_otherwise() {
        let set = |env: Vec<(String, String)>| {
            env.iter()
                .any(|(key, value)| key == "npm_config_prefer_offline" && value == "true")
        };
        assert!(set(with_cached_packages("npx", Vec::new())));
        assert!(set(with_cached_packages(
            "/opt/homebrew/bin/npx",
            Vec::new()
        )));
        assert!(set(with_cached_packages("pnpx", Vec::new())));
        assert!(!set(with_cached_packages("python3", Vec::new())));
        let own = vec![("npm_config_prefer_offline".to_string(), "false".to_string())];
        assert_eq!(with_cached_packages("npx", own.clone()), own);
    }

    // ------------------------------------------------------------- concurrency

    /// Whether the process is still there.
    #[cfg(unix)]
    fn process_is_alive(pid: u32) -> bool {
        std::process::Command::new("kill")
            .args(["-0", &pid.to_string()])
            .stderr(std::process::Stdio::null())
            .status()
            .is_ok_and(|status| status.success())
    }

    fn pid_of(answer: &str) -> u32 {
        answer.split(':').next().unwrap().parse().unwrap()
    }

    fn running_servers(hub: &McpHub) -> usize {
        hub.states()
            .iter()
            .filter(|state| state.process.is_some())
            .count()
    }

    #[test]
    fn many_calls_at_once_to_one_server_each_get_their_own_answer() {
        let data = tempfile::tempdir().unwrap();
        let hub = quick_attached(data.path(), Duration::from_secs(10));
        let chat = session();
        hub.register_plain(chat, data.path(), &servers(&[("mock", stdio(&[MOCK]))]));
        let answers: Vec<(usize, String)> = thread::scope(|scope| {
            let handles: Vec<_> = (0..24)
                .map(|n| {
                    let hub = &hub;
                    scope.spawn(move || {
                        let result = hub
                            .call(chat, "mock", "echo", json!({ "text": n.to_string() }), true)
                            .unwrap();
                        (n, text(&result))
                    })
                })
                .collect();
            handles
                .into_iter()
                .map(|handle| handle.join().unwrap())
                .collect()
        });
        let pid = pid_of(&answers[0].1);
        for (n, answer) in &answers {
            assert_eq!(
                answer,
                &format!("{pid}:{n}"),
                "an answer went to the wrong call"
            );
        }
        assert_eq!(running_servers(&hub), 1);
        hub.forget(chat);
    }

    #[test]
    fn calls_that_all_need_the_server_started_start_it_once() {
        for attached in [true, false] {
            let data = tempfile::tempdir().unwrap();
            let hub = if attached {
                quick_attached(data.path(), Duration::from_secs(10))
            } else {
                Arc::new(quick(data.path()))
            };
            let chat = session();
            hub.register_plain(
                chat,
                data.path(),
                &servers(&[("mock", stdio(&[MOCK, "--slow-start"]))]),
            );
            let pids: Vec<u32> = thread::scope(|scope| {
                let handles: Vec<_> = (0..12)
                    .map(|n| {
                        let hub = &hub;
                        scope.spawn(move || {
                            let result = hub
                                .call(chat, "mock", "echo", json!({ "text": n.to_string() }), true)
                                .unwrap();
                            pid_of(&text(&result))
                        })
                    })
                    .collect();
                handles
                    .into_iter()
                    .map(|handle| handle.join().unwrap())
                    .collect()
            });
            assert!(
                pids.iter().all(|pid| *pid == pids[0]),
                "attached: {attached}, {pids:?}"
            );
            assert_eq!(running_servers(&hub), 1, "attached: {attached}");
            hub.forget(chat);
        }
    }

    #[test]
    fn a_call_that_takes_long_does_not_hold_up_a_quick_one_on_the_same_server() {
        let data = tempfile::tempdir().unwrap();
        let hub = quick_attached(data.path(), Duration::from_secs(10));
        let chat = session();
        hub.register_plain(chat, data.path(), &servers(&[("mock", stdio(&[MOCK]))]));
        hub.call(chat, "mock", "echo", json!({ "text": "warm" }), true)
            .unwrap();
        thread::scope(|scope| {
            let long = scope.spawn(|| {
                hub.call(
                    chat,
                    "mock",
                    "sleep",
                    json!({ "ms": 1500, "tag": "long" }),
                    true,
                )
            });
            thread::sleep(Duration::from_millis(200));
            let began = Instant::now();
            let quick = hub
                .call(chat, "mock", "echo", json!({ "text": "quick" }), true)
                .unwrap();
            assert!(text(&quick).ends_with(":quick"));
            assert!(
                began.elapsed() < Duration::from_millis(1000),
                "the quick call waited {:?} for the long one",
                began.elapsed()
            );
            assert!(text(&long.join().unwrap().unwrap()).ends_with(":long"));
        });
        hub.forget(chat);
    }

    #[test]
    fn two_workspaces_run_the_same_server_apart_and_do_not_disturb_each_other() {
        let data = tempfile::tempdir().unwrap();
        let hub = quick_attached(data.path(), Duration::from_secs(10));
        let (first, second) = (session(), session());
        let folders = [tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap()];
        for (chat, folder) in [first, second].into_iter().zip(&folders) {
            hub.register_plain(chat, folder.path(), &servers(&[("mock", stdio(&[MOCK]))]));
        }
        let ask =
            |chat: SessionId, tool: &str, args: Value| hub.call(chat, "mock", tool, args, true);
        // Each answers from its own folder and its own process, with calls from both at once.
        let seen: Vec<(usize, String, String)> = thread::scope(|scope| {
            let handles: Vec<_> = (0..16)
                .map(|n| {
                    let ask = &ask;
                    scope.spawn(move || {
                        let chat = if n % 2 == 0 { first } else { second };
                        let folder = text(&ask(chat, "cwd", json!({})).unwrap());
                        let who = text(&ask(chat, "echo", json!({ "text": "x" })).unwrap());
                        (n % 2, folder, who)
                    })
                })
                .collect();
            handles
                .into_iter()
                .map(|handle| handle.join().unwrap())
                .collect()
        });
        for (which, folder, _) in &seen {
            let own = std::fs::canonicalize(folders[*which].path()).unwrap();
            assert_eq!(std::fs::canonicalize(folder).unwrap(), own);
        }
        let pid_of_chat =
            |which: usize| pid_of(&seen.iter().find(|item| item.0 == which).unwrap().2);
        let (pid_first, pid_second) = (pid_of_chat(0), pid_of_chat(1));
        assert_ne!(pid_first, pid_second);
        assert!(
            seen.iter()
                .all(|(which, _, who)| pid_of(who) == pid_of_chat(*which))
        );
        assert_eq!(running_servers(&hub), 2);
        // One workspace's chat ends while the other goes on: only its own server stops.
        hub.forget(first);
        let after = text(&ask(second, "echo", json!({ "text": "still" })).unwrap());
        assert_eq!(after, format!("{pid_second}:still"));
        assert_eq!(running_servers(&hub), 1);
        #[cfg(unix)]
        {
            let deadline = Instant::now() + Duration::from_secs(5);
            while process_is_alive(pid_first) && Instant::now() < deadline {
                thread::sleep(Duration::from_millis(50));
            }
            assert!(!process_is_alive(pid_first));
            assert!(process_is_alive(pid_second));
        }
        hub.forget(second);
    }

    #[test]
    fn a_slow_server_of_one_workspace_does_not_hold_up_the_servers_of_another() {
        let data = tempfile::tempdir().unwrap();
        let hub = quick_attached(data.path(), Duration::from_millis(300));
        let (slow, quick_chat) = (session(), session());
        hub.register_plain(
            slow,
            data.path(),
            &servers(&[("mock", stdio(&[MOCK, "--slow-start"]))]),
        );
        hub.register_plain(
            quick_chat,
            data.path(),
            &servers(&[("mock", stdio(&[MOCK]))]),
        );
        let began = Instant::now();
        // The first workspace's server is starting; the second's answers at once.
        assert_eq!(hub.tools(slow, "mock", None).unwrap()["status"], "starting");
        let answered = hub
            .call(quick_chat, "mock", "echo", json!({ "text": "fast" }), true)
            .unwrap();
        assert!(text(&answered).ends_with(":fast"));
        assert!(
            began.elapsed() < Duration::from_millis(1800),
            "{:?}",
            began.elapsed()
        );
        hub.forget(slow);
        hub.forget(quick_chat);
    }

    #[test]
    fn cancelling_the_calls_of_one_chat_leaves_the_calls_of_another_running() {
        let data = tempfile::tempdir().unwrap();
        let hub = quick_attached(data.path(), Duration::from_secs(10));
        let (first, second) = (session(), session());
        for chat in [first, second] {
            hub.register_plain(chat, data.path(), &servers(&[("mock", stdio(&[MOCK]))]));
            hub.call(chat, "mock", "echo", json!({ "text": "warm" }), true)
                .unwrap();
        }
        thread::scope(|scope| {
            let cancelled = scope.spawn(|| {
                hub.call_with_id(
                    first,
                    "mock",
                    "sleep",
                    json!({ "ms": 2000 }),
                    true,
                    Some("a"),
                )
            });
            let kept = scope.spawn(|| {
                hub.call_with_id(
                    second,
                    "mock",
                    "sleep",
                    json!({ "ms": 600, "tag": "kept" }),
                    true,
                    Some("a"),
                )
            });
            thread::sleep(Duration::from_millis(250));
            // The same call id in two chats is two calls: cancelling one chat's leaves the other's.
            hub.cancel(first, "a");
            assert!(cancelled.join().unwrap().is_err());
            assert!(text(&kept.join().unwrap().unwrap()).ends_with(":kept"));
        });
        // The cancelled chat's server is still there for its next call.
        assert!(
            hub.call(first, "mock", "echo", json!({ "text": "again" }), true)
                .is_ok()
        );
        hub.forget(first);
        hub.forget(second);
    }

    #[test]
    fn a_server_that_dies_under_calls_at_once_is_started_again_and_nothing_hangs() {
        let data = tempfile::tempdir().unwrap();
        let hub = quick_attached(data.path(), Duration::from_secs(10));
        let chat = session();
        hub.register_plain(chat, data.path(), &servers(&[("mock", stdio(&[MOCK]))]));
        let first = pid_of(&text(
            &hub.call(chat, "mock", "echo", json!({ "text": "a" }), true)
                .unwrap(),
        ));
        let (sender, receiver) = mpsc::channel();
        thread::scope(|scope| {
            for n in 0..10 {
                let (hub, sender) = (&hub, sender.clone());
                scope.spawn(move || {
                    let outcome = if n == 3 {
                        hub.call(chat, "mock", "crash", json!({}), true)
                    } else {
                        hub.call(
                            chat,
                            "mock",
                            "sleep",
                            json!({ "ms": 100, "tag": "x" }),
                            true,
                        )
                    };
                    let _ = sender.send(outcome.is_ok());
                });
            }
        });
        drop(sender);
        // Every call came back (with an answer, or the reason the server went), none stayed waiting.
        assert_eq!(receiver.iter().count(), 10);
        let again = hub
            .call(chat, "mock", "echo", json!({ "text": "back" }), true)
            .unwrap();
        assert_ne!(
            pid_of(&text(&again)),
            first,
            "the server was not started again"
        );
        hub.forget(chat);
    }

    #[test]
    fn listing_resources_across_servers_is_not_held_up_by_one_that_is_slow_to_start() {
        let data = tempfile::tempdir().unwrap();
        let hub = quick_attached(data.path(), Duration::from_millis(300));
        let chat = session();
        hub.register_plain(
            chat,
            data.path(),
            &servers(&[
                ("quick", stdio(&[MOCK])),
                ("slow", stdio(&[MOCK, "--slow-start"])),
            ]),
        );
        let began = Instant::now();
        let listed = hub.resources(chat, None).unwrap();
        assert!(
            began.elapsed() < Duration::from_millis(1500),
            "{:?}",
            began.elapsed()
        );
        let entry = |name: &str| {
            listed["servers"]
                .as_array()
                .unwrap()
                .iter()
                .find(|item| item["server"] == name)
                .unwrap()
                .clone()
        };
        assert_eq!(entry("quick")["resources"].as_array().unwrap().len(), 3);
        assert_eq!(entry("slow")["status"], "starting");
        // A read or a prompt on the starting one says so and does nothing, and works once it is up.
        let reading = hub.read_resource(chat, "slow", "mem://note").unwrap_err();
        assert!(reading.starts_with("server_starting:"), "{reading}");
        let prompting = hub
            .prompt(chat, "slow", "greet", json!({ "who": "x" }))
            .unwrap_err();
        assert!(prompting.starts_with("server_starting:"), "{prompting}");
        thread::sleep(Duration::from_millis(2200));
        assert!(hub.read_resource(chat, "slow", "mem://note").is_ok());
        hub.forget(chat);
    }

    #[test]
    fn a_stress_of_calls_listings_and_settings_changes_leaves_no_server_running_unseen() {
        let data = tempfile::tempdir().unwrap();
        let hub = quick_attached(data.path(), Duration::from_secs(10));
        let chat = session();
        // Each read of the settings gives the server a new config, so each is a new server.
        let generation = Arc::new(AtomicUsize::new(0));
        let current = Arc::clone(&generation);
        let resolver: Resolver = Arc::new(move || {
            let n = current.load(Ordering::SeqCst);
            Some(servers(&[(
                "mock",
                json!({ "command": "python3", "args": [MOCK], "env": { "GENERATION": (n / 8).to_string() } }),
            )]))
        });
        hub.register(
            chat,
            data.path(),
            &servers(&[("mock", stdio(&[MOCK]))]),
            Some(resolver),
        );
        let pids: Mutex<HashSet<u32>> = Mutex::new(HashSet::new());
        thread::scope(|scope| {
            for worker in 0..8 {
                let (hub, generation, pids) = (&hub, &generation, &pids);
                scope.spawn(move || {
                    for round in 0..6 {
                        generation.fetch_add(1, Ordering::SeqCst);
                        // A name that is not there makes the hub read the settings again at once.
                        let _ = hub.call(chat, "nope", "x", json!({}), true);
                        match (worker + round) % 3 {
                            0 => {
                                let _ = hub.catalog(chat);
                            }
                            1 => {
                                let _ = hub.resources(chat, None);
                            }
                            _ => {
                                if let Ok(result) =
                                    hub.call(chat, "mock", "echo", json!({ "text": "s" }), true)
                                {
                                    pids.lock().insert(pid_of(&text(&result)));
                                }
                            }
                        }
                    }
                });
            }
        });
        hub.forget(chat);
        // Nothing the calls reached is left running once the chat is gone.
        #[cfg(unix)]
        {
            let deadline = Instant::now() + Duration::from_secs(8);
            let leaked = |pids: &HashSet<u32>| {
                pids.iter()
                    .copied()
                    .filter(|pid| process_is_alive(*pid))
                    .collect::<Vec<_>>()
            };
            while !leaked(&pids.lock()).is_empty() && Instant::now() < deadline {
                thread::sleep(Duration::from_millis(100));
            }
            assert_eq!(
                leaked(&pids.lock()),
                Vec::<u32>::new(),
                "servers left running"
            );
        }
        assert_eq!(running_servers(&hub), 0);
    }

    #[test]
    fn a_connection_that_failed_is_dropped_and_one_opened_since_is_not() {
        struct Fake(AtomicBool);
        impl Transport for Fake {
            fn call(
                &self,
                _: &str,
                _: Value,
                _: Duration,
                _: &dyn Fn(u64),
            ) -> std::result::Result<Value, Failure> {
                Ok(Value::Null)
            }
            fn notify(&self, _: &str, _: Value) {}
            fn cancel(&self, _: u64) {}
            fn alive(&self) -> bool {
                !self.0.load(Ordering::SeqCst)
            }
            fn pid(&self) -> Option<u32> {
                None
            }
            fn close(&self) {
                self.0.store(true, Ordering::SeqCst);
            }
        }
        let server = Server::new("s", json!({}), &|_| None);
        let (old, new) = (
            Arc::new(Fake(AtomicBool::new(false))),
            Arc::new(Fake(AtomicBool::new(false))),
        );
        let link = |transport: &Arc<Fake>| Link {
            transport: Arc::clone(transport) as Arc<dyn Transport>,
            hello: Hello::default(),
            started_at: 0,
        };
        *server.link.lock() = Some(link(&new));
        *server.tools.lock() = Some(vec![json!({ "name": "t" })]);
        // A late failure of the old connection closes the old one and leaves the new one alone.
        server.drop_if(&(Arc::clone(&old) as Arc<dyn Transport>));
        assert!(old.0.load(Ordering::SeqCst));
        assert!(!new.0.load(Ordering::SeqCst));
        assert!(server.connected());
        assert!(server.tools.lock().is_some());
        // The failure of the connection that is the current one drops it.
        server.drop_if(&(Arc::clone(&new) as Arc<dyn Transport>));
        assert!(new.0.load(Ordering::SeqCst));
        assert!(!server.connected());
        assert!(server.tools.lock().is_none());
    }

    /// A streamable HTTP server whose first session is forgotten at once: any call on it is a 404,
    /// and the next session works.
    fn forgetful() -> (String, Arc<AtomicUsize>) {
        let sessions = Arc::new(AtomicUsize::new(0));
        let opened = Arc::clone(&sessions);
        let (url, _) = upstream(move |seen| {
            let id = seen.body.get("id").cloned().unwrap_or(Value::Null);
            let method = seen
                .body
                .get("method")
                .and_then(Value::as_str)
                .unwrap_or_default();
            if seen.method == "DELETE" {
                return reply("200 OK", "application/json", "", "{}");
            }
            if method == "initialize" {
                let n = sessions.fetch_add(1, Ordering::SeqCst) + 1;
                let body = json!({ "jsonrpc": "2.0", "id": id, "result": { "protocolVersion": PROTOCOL_VERSION, "capabilities": {} } });
                return reply(
                    "200 OK",
                    "application/json",
                    &format!("Mcp-Session-Id: s-{n}\r\n"),
                    &body.to_string(),
                );
            }
            if id.is_null() {
                return reply("202 Accepted", "application/json", "", "");
            }
            let session = seen
                .header("mcp-session-id")
                .unwrap_or_default()
                .to_string();
            // Slow enough that the calls overlap: each is in flight while the others fail and reopen.
            thread::sleep(Duration::from_millis(25));
            if method == "tools/call" && session == "s-1" {
                return reply("404 Not Found", "application/json", "", "{}");
            }
            let result = if method == "tools/list" {
                json!({ "tools": [{ "name": "search", "inputSchema": { "type": "object" }, "annotations": { "readOnlyHint": true } }] })
            } else {
                json!({ "content": [{ "type": "text", "text": format!("{session}:{}", seen.body["params"]["arguments"]["q"].as_str().unwrap_or("")) }] })
            };
            reply(
                "200 OK",
                "application/json",
                "",
                &json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string(),
            )
        });
        (url, opened)
    }

    #[test]
    fn calls_at_once_on_a_session_the_server_forgot_all_go_through_on_one_new_session() {
        let data = tempfile::tempdir().unwrap();
        let hub = quick_attached(data.path(), Duration::from_secs(10));
        let chat = session();
        let (url, opened) = forgetful();
        hub.register_plain(
            chat,
            data.path(),
            &servers(&[("remote", json!({ "url": url }))]),
        );
        let answers: Vec<String> = thread::scope(|scope| {
            let handles: Vec<_> = (0..12)
                .map(|n| {
                    let hub = &hub;
                    scope.spawn(move || {
                        text(
                            &hub.call(
                                chat,
                                "remote",
                                "search",
                                json!({ "q": n.to_string() }),
                                false,
                            )
                            .unwrap(),
                        )
                    })
                })
                .collect();
            handles
                .into_iter()
                .map(|handle| handle.join().unwrap())
                .collect()
        });
        assert_eq!(answers.len(), 12);
        for (n, answer) in answers.iter().enumerate() {
            assert!(answer.ends_with(&format!(":{n}")), "{answer}");
            assert!(!answer.starts_with("s-1:"), "{answer}");
        }
        // One session was lost and one was opened to replace it, not one for each call.
        assert!(
            opened.load(Ordering::SeqCst) <= 3,
            "{} sessions",
            opened.load(Ordering::SeqCst)
        );
        hub.forget(chat);
    }

    #[test]
    fn two_workspaces_read_and_write_the_saved_tool_list_of_the_same_server_without_tearing_it() {
        let data = tempfile::tempdir().unwrap();
        let hub = quick_attached(data.path(), Duration::from_secs(10));
        let chats: Vec<SessionId> = (0..6).map(|_| session()).collect();
        let config = stdio(&[MOCK]);
        for chat in &chats {
            hub.register_plain(*chat, data.path(), &servers(&[("mock", config.clone())]));
        }
        let saved_ok = AtomicBool::new(true);
        thread::scope(|scope| {
            for chat in &chats {
                let (hub, saved_ok) = (&hub, &saved_ok);
                let (chat, data) = (*chat, data.path().to_path_buf());
                let config = config.clone();
                scope.spawn(move || {
                    for _ in 0..4 {
                        hub.tools(chat, "mock", None).unwrap();
                        // A reader of the saved list never sees half a file.
                        if let Some(saved) = hub.cached("mock", &config) {
                            saved_ok.fetch_and(saved["tools"].is_array(), Ordering::SeqCst);
                        }
                        let _ = &data;
                    }
                });
            }
        });
        assert!(saved_ok.load(Ordering::SeqCst));
        assert!(hub.cached("mock", &config).is_some());
        for chat in chats {
            hub.forget(chat);
        }
    }

    // ------------------------------------------------------------- resources and prompts

    #[test]
    fn a_server_with_only_resources_and_prompts_is_not_a_failure() {
        let data = tempfile::tempdir().unwrap();
        let hub = McpHub::new(data.path().to_path_buf());
        let chat = session();
        hub.register_plain(
            chat,
            data.path(),
            &servers(&[("docs", stdio(&[MOCK, "--resources-only"]))]),
        );
        hub.tools(chat, "docs", None).unwrap();
        let catalog = hub.catalog(chat);
        assert_eq!(catalog["servers"][0]["status"], "running", "{catalog}");
        assert_eq!(catalog["servers"][0]["tools"], json!([]));

        let resources = hub.resources(chat, Some("docs")).unwrap();
        let listed = &resources["servers"][0];
        assert_eq!(listed["resources"].as_array().unwrap().len(), 3);
        assert_eq!(
            listed["resourceTemplates"][0]["uriTemplate"],
            "mem://{name}"
        );

        let note = hub.read_resource(chat, "docs", "mem://note").unwrap();
        assert_eq!(
            note["content"][0]["text"],
            "mem://note (text/plain)\na note"
        );
        let picture = hub.read_resource(chat, "docs", "mem://pic.png").unwrap();
        assert_eq!(picture["content"][0]["type"], "image");
        assert_eq!(picture["content"][0]["mimeType"], "image/png");
        let pdf = hub.read_resource(chat, "docs", "mem://doc.pdf").unwrap();
        let said = pdf["content"][0]["text"].as_str().unwrap();
        let path = said.rsplit(" was saved to ").next().unwrap();
        assert_eq!(std::fs::read(path).unwrap(), b"%PDF-1.4 fake");
        assert!(path.starts_with(&*data.path().join("mcp-files").to_string_lossy()));
        let missing = hub.read_resource(chat, "docs", "mem://nope").unwrap_err();
        assert!(missing.contains("Resource not found"), "{missing}");

        let prompts = hub.prompts(chat, None).unwrap();
        assert_eq!(prompts["servers"][0]["prompts"][0]["name"], "greet");
        // Prompt arguments are text, whatever the model sent.
        let prompt = hub
            .prompt(chat, "docs", "greet", json!({ "who": "Ana", "n": 3 }))
            .unwrap();
        assert_eq!(prompt["content"][0]["text"], "A greeting");
        assert_eq!(prompt["content"][1]["text"], "[user] Hello Ana (str)");
        hub.forget(chat);
    }

    #[test]
    fn listing_every_server_reports_each_one_that_fails_without_failing_the_rest() {
        let data = tempfile::tempdir().unwrap();
        let hub = McpHub::new(data.path().to_path_buf());
        let chat = session();
        hub.register_plain(
            chat,
            data.path(),
            &servers(&[
                ("broken", json!({ "command": "no-such-mcp-server-xyz" })),
                ("docs", stdio(&[MOCK])),
            ]),
        );
        let resources = hub.resources(chat, None).unwrap();
        let entries = resources["servers"].as_array().unwrap();
        assert!(
            entries[0]["error"]
                .as_str()
                .unwrap()
                .contains("command not found")
        );
        assert_eq!(entries[1]["resources"].as_array().unwrap().len(), 3);
        hub.forget(chat);
    }

    // ------------------------------------------------------------- a chat's servers over time

    #[test]
    fn a_restarted_agent_keeps_its_servers_running_unless_their_config_changed() {
        let data = tempfile::tempdir().unwrap();
        let hub = McpHub::new(data.path().to_path_buf());
        let chat = session();
        let config = servers(&[
            ("mock", stdio(&[MOCK])),
            ("other", stdio(&[MOCK, "--paged"])),
        ]);
        hub.register_plain(chat, data.path(), &config);
        let pid = |hub: &McpHub, name: &str| {
            text(
                &hub.call(chat, name, "echo", json!({ "text": "" }), true)
                    .unwrap(),
            )
        };
        let first = pid(&hub, "mock");
        let other = pid(&hub, "other");
        // The agent restarts (a new model): the same servers, so the same processes.
        hub.register_plain(chat, data.path(), &config);
        assert_eq!(pid(&hub, "mock"), first);
        // One server's config changed: that one starts again, the other keeps running.
        hub.register_plain(
            chat,
            data.path(),
            &servers(&[
                ("mock", stdio(&[MOCK, "--noise"])),
                ("other", stdio(&[MOCK, "--paged"])),
            ]),
        );
        assert_ne!(pid(&hub, "mock"), first);
        assert_eq!(pid(&hub, "other"), other);
        hub.forget(chat);
    }

    #[test]
    fn servers_added_or_removed_in_settings_reach_a_running_chat() {
        let data = tempfile::tempdir().unwrap();
        let hub = McpHub::new(data.path().to_path_buf());
        let chat = session();
        let current = Arc::new(Mutex::new(servers(&[("first", stdio(&[MOCK]))])));
        let source = Arc::clone(&current);
        let resolver: Resolver = Arc::new(move || Some(source.lock().clone()));
        hub.register(chat, data.path(), &current.lock().clone(), Some(resolver));
        assert!(hub.call(chat, "first", "echo", json!({}), true).is_ok());
        let pid = hub.states()[0].process.unwrap().0;

        // Added in Settings: a call to it finds it at once.
        current.lock().insert("second".into(), stdio(&[MOCK]));
        assert!(hub.call(chat, "second", "echo", json!({}), true).is_ok());
        assert_eq!(hub.names(chat), ["first", "second"]);
        // Switched off: it is gone, and its process with it.
        current.lock().remove("first");
        *hub.chats.lock().get(&chat).unwrap().synced.lock() -= SYNC_EVERY;
        let gone = hub
            .call(chat, "first", "echo", json!({}), true)
            .unwrap_err();
        assert!(gone.contains("this chat has: second"), "{gone}");
        let deadline = Instant::now() + Duration::from_secs(5);
        while process_alive(pid) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(50));
        }
        assert!(!process_alive(pid), "the server switched off is stopped");
        hub.forget(chat);
    }

    fn process_alive(pid: u32) -> bool {
        std::process::Command::new("kill")
            .args(["-0", &pid.to_string()])
            .stderr(std::process::Stdio::null())
            .status()
            .is_ok_and(|status| status.success())
    }

    // ------------------------------------------------------------- remote edge cases

    #[test]
    fn a_question_the_server_asks_in_the_middle_of_an_answer_is_answered() {
        let data = tempfile::tempdir().unwrap();
        let hub = McpHub::new(data.path().to_path_buf());
        let chat = session();
        let (url, seen) = upstream(|seen| {
            let id = seen.body.get("id").cloned().unwrap_or(Value::Null);
            match seen.body.get("method").and_then(Value::as_str) {
                Some("initialize") => reply("200 OK", "application/json", "", &json!({ "jsonrpc": "2.0", "id": id, "result": { "protocolVersion": PROTOCOL_VERSION, "capabilities": { "tools": {} } } }).to_string()),
                Some("tools/list") => reply("200 OK", "application/json", "", &json!({ "jsonrpc": "2.0", "id": id, "result": { "tools": [{ "name": "t", "inputSchema": { "type": "object" } }] } }).to_string()),
                Some("tools/call") => {
                    // It asks for roots and pings, then answers (with the id as text).
                    let body = format!(
                        "data: {}\n\ndata: {}\n\ndata: {}\n\n",
                        json!({ "jsonrpc": "2.0", "id": "q-1", "method": "roots/list" }),
                        json!({ "jsonrpc": "2.0", "id": "q-2", "method": "sampling/createMessage", "params": {} }),
                        json!({ "jsonrpc": "2.0", "id": id.to_string(), "result": { "content": [{ "type": "text", "text": "done" }] } })
                    );
                    reply("200 OK", "text/event-stream", "", &body)
                }
                _ => reply("202 Accepted", "application/json", "", ""),
            }
        });
        hub.register_plain(
            chat,
            data.path(),
            &servers(&[("remote", json!({ "url": url }))]),
        );
        assert_eq!(
            text(&hub.call(chat, "remote", "t", json!({}), true).unwrap()),
            "done"
        );
        let deadline = Instant::now() + Duration::from_secs(5);
        let seen = loop {
            let requests = seen.lock().clone();
            if ["q-1", "q-2"]
                .into_iter()
                .all(|id| requests.iter().any(|request| request.body["id"] == id))
            {
                break requests;
            }
            assert!(
                Instant::now() < deadline,
                "the server received no answers: {requests:?}"
            );
            thread::sleep(Duration::from_millis(5));
        };
        hub.forget(chat);
        let answered: Vec<&Value> = seen
            .iter()
            .map(|request| &request.body)
            .filter(|body| body.get("method").is_none() && !body.is_null())
            .collect();
        let roots = answered.iter().find(|body| body["id"] == "q-1").unwrap();
        assert!(
            roots["result"]["roots"][0]["uri"]
                .as_str()
                .unwrap()
                .starts_with("file://")
        );
        let sampling = answered.iter().find(|body| body["id"] == "q-2").unwrap();
        assert_eq!(sampling["error"]["code"], METHOD_NOT_FOUND);
    }

    #[test]
    fn a_session_a_server_forgot_with_a_400_is_opened_again() {
        let data = tempfile::tempdir().unwrap();
        let hub = McpHub::new(data.path().to_path_buf());
        let chat = session();
        let sessions = Arc::new(AtomicUsize::new(0));
        let refused = Arc::new(AtomicBool::new(false));
        let (url, _) = upstream(move |seen| {
            let id = seen.body.get("id").cloned().unwrap_or(Value::Null);
            match seen.body.get("method").and_then(Value::as_str) {
                Some("initialize") => {
                    let n = sessions.fetch_add(1, Ordering::SeqCst) + 1;
                    reply("200 OK", "application/json", &format!("Mcp-Session-Id: s-{n}\r\n"), &json!({ "jsonrpc": "2.0", "id": id, "result": { "protocolVersion": PROTOCOL_VERSION, "capabilities": { "tools": {} } } }).to_string())
                }
                Some("tools/list") => reply("200 OK", "application/json", "", &json!({ "jsonrpc": "2.0", "id": id, "result": { "tools": [{ "name": "t", "inputSchema": { "type": "object" } }] } }).to_string()),
                Some("tools/call") if seen.header("mcp-session-id") == Some("s-1") && !refused.swap(true, Ordering::SeqCst) => {
                    reply("400 Bad Request", "application/json", "", r#"{"error":"Bad Request: No valid session ID provided"}"#)
                }
                Some("tools/call") => reply("200 OK", "application/json", "", &json!({ "jsonrpc": "2.0", "id": id, "result": { "content": [{ "type": "text", "text": seen.header("mcp-session-id").unwrap_or("") }] } }).to_string()),
                _ => reply("202 Accepted", "application/json", "", ""),
            }
        });
        hub.register_plain(
            chat,
            data.path(),
            &servers(&[("remote", json!({ "url": url }))]),
        );
        assert_eq!(
            text(&hub.call(chat, "remote", "t", json!({}), true).unwrap()),
            "s-2"
        );
        hub.forget(chat);
    }

    #[test]
    fn a_refused_authorization_says_what_to_do_for_the_kind_of_server() {
        let data = tempfile::tempdir().unwrap();
        let hub = McpHub::new(data.path().to_path_buf());
        let chat = session();
        let (url, _) = upstream(|_| {
            reply(
                "401 Unauthorized",
                "application/json",
                "WWW-Authenticate: Bearer\r\n",
                "{}",
            )
        });
        hub.register_plain(
            chat,
            data.path(),
            &servers(&[
                (
                    "with-token",
                    json!({ "url": url, "headers": { "Authorization": "Bearer old" } }),
                ),
                ("plain", json!({ "url": url })),
            ]),
        );
        let header = hub
            .call(chat, "with-token", "t", json!({}), true)
            .unwrap_err();
        assert!(
            header.contains("Authorization header of its config"),
            "{header}"
        );
        let plain = hub.call(chat, "plain", "t", json!({}), true).unwrap_err();
        assert!(plain.contains("only to https servers"), "{plain}");
        hub.forget(chat);
    }

    #[test]
    fn a_server_without_a_declared_transport_that_refuses_the_post_is_tried_as_sse() {
        let data = tempfile::tempdir().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let (sender, receiver) = mpsc::channel::<Value>();
        let receiver = Arc::new(Mutex::new(receiver));
        thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { break };
                let sender = sender.clone();
                let receiver = Arc::clone(&receiver);
                thread::spawn(move || {
                    let mut reader = BufReader::new(stream.try_clone().unwrap());
                    let mut first = String::new();
                    reader.read_line(&mut first).unwrap();
                    let mut length = 0usize;
                    loop {
                        let mut line = String::new();
                        reader.read_line(&mut line).unwrap();
                        if line.trim().is_empty() {
                            break;
                        }
                        if let Some((name, value)) = line.split_once(':') {
                            if name.eq_ignore_ascii_case("content-length") {
                                length = value.trim().parse().unwrap_or(0);
                            }
                        }
                    }
                    let mut body = vec![0u8; length];
                    reader.read_exact(&mut body).unwrap();
                    if first.starts_with("POST /mcp ") {
                        let _ = stream.write_all(b"HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                    } else if first.starts_with("GET /mcp ") {
                        let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\nevent: endpoint\ndata: /messages\n\n");
                        let _ = stream.flush();
                        while let Ok(message) = receiver.lock().recv() {
                            let id = message["id"].clone();
                            let result = match message["method"].as_str() {
                                Some("tools/list") => {
                                    json!({ "tools": [{ "name": "t", "inputSchema": { "type": "object" } }] })
                                }
                                Some("tools/call") => {
                                    json!({ "content": [{ "type": "text", "text": "fell-back" }] })
                                }
                                _ => {
                                    json!({ "protocolVersion": PROTOCOL_VERSION, "capabilities": { "tools": {} } })
                                }
                            };
                            let event = format!(
                                "event: message\ndata: {}\n\n",
                                json!({ "jsonrpc": "2.0", "id": id, "result": result })
                            );
                            if stream.write_all(event.as_bytes()).is_err() {
                                break;
                            }
                            let _ = stream.flush();
                        }
                    } else {
                        let message: Value = serde_json::from_slice(&body).unwrap();
                        if message.get("id").is_some() {
                            sender.send(message).unwrap();
                        }
                        let _ = stream.write_all(b"HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                    }
                });
            }
        });
        let hub = McpHub::new(data.path().to_path_buf());
        let chat = session();
        hub.register_plain(
            chat,
            data.path(),
            &servers(&[("legacy", json!({ "url": format!("{base}/mcp") }))]),
        );
        assert_eq!(
            text(&hub.call(chat, "legacy", "t", json!({}), true).unwrap()),
            "fell-back"
        );
        hub.forget(chat);
    }

    #[test]
    fn a_remote_call_that_takes_too_long_is_cancelled() {
        let data = tempfile::tempdir().unwrap();
        let hub = quick(data.path());
        let chat = session();
        let (url, seen) = upstream(|seen| {
            let id = seen.body.get("id").cloned().unwrap_or(Value::Null);
            match seen.body.get("method").and_then(Value::as_str) {
                Some("initialize") => reply("200 OK", "application/json", "", &json!({ "jsonrpc": "2.0", "id": id, "result": { "protocolVersion": PROTOCOL_VERSION, "capabilities": { "tools": {} } } }).to_string()),
                Some("tools/list") => reply("200 OK", "application/json", "", &json!({ "jsonrpc": "2.0", "id": id, "result": { "tools": [{ "name": "slow", "inputSchema": { "type": "object" } }] } }).to_string()),
                Some("tools/call") => {
                    thread::sleep(Duration::from_secs(4));
                    reply("200 OK", "application/json", "", "{}")
                }
                _ => reply("202 Accepted", "application/json", "", ""),
            }
        });
        hub.register_plain(
            chat,
            data.path(),
            &servers(&[("remote", json!({ "url": url }))]),
        );
        let error = hub
            .call(chat, "remote", "slow", json!({}), true)
            .unwrap_err();
        assert!(error.contains("did not answer in time"), "{error}");
        let deadline = Instant::now() + Duration::from_secs(10);
        let cancelled = loop {
            let found = seen
                .lock()
                .iter()
                .find(|request| request.body["method"] == "notifications/cancelled")
                .map(|request| request.body.clone());
            if found.is_some() || Instant::now() > deadline {
                break found;
            }
            thread::sleep(Duration::from_millis(50));
        };
        let call_id = seen
            .lock()
            .iter()
            .find(|request| request.body["method"] == "tools/call")
            .unwrap()
            .body["id"]
            .clone();
        assert_eq!(
            cancelled.expect("cancelled")["params"]["requestId"],
            call_id
        );
        hub.forget(chat);
    }

    /// A real Claude Code reaches a stdio server the app runs, through `ataraxia-mcp`. Needs
    /// `claude` installed and signed in; run with
    /// `cargo test --lib mcp_hub::tests::the_real_claude -- --ignored`.
    #[test]
    #[ignore]
    fn the_real_claude_lists_and_calls_a_server_the_app_runs() {
        let data = tempfile::tempdir().unwrap();
        let db = Arc::new(crate::adapters::sqlite::SqliteStore::open_in_memory().unwrap());
        let api = crate::api::ApiServer::start(db).unwrap();
        let hub = Arc::new(McpHub::new(data.path().to_path_buf()));
        api.set_mcp_servers(Arc::clone(&hub) as Arc<dyn crate::api::McpServers>);
        let chat = session();
        hub.register_plain(chat, data.path(), &servers(&[("mock", stdio(&[MOCK]))]));
        let access = api.issue_token(chat, true);
        let config = data.path().join("mcp.json");
        std::fs::write(
            &config,
            json!({ "mcpServers": { "ataraxia-mcp": {
                "type": "http",
                "url": format!("{}/mcp/servers", access.url),
                "headers": { "Authorization": format!("Bearer {}", access.token) }
            } } })
            .to_string(),
        )
        .unwrap();
        let output = std::process::Command::new("claude")
            .current_dir(data.path())
            .args([
                "-p",
                "Use the list_tools tool of the ataraxia-mcp MCP server to see the servers, then use its call_tool tool to call the tool echo of server mock with arguments {\"text\": \"zebra\"}, then use its read_resource tool to read the resource mem://note of server mock. Reply with the text the tool returned, a space, and the text of the resource after its first line, and nothing else.",
                "--strict-mcp-config",
                "--mcp-config",
                config.to_str().unwrap(),
                "--setting-sources",
                "",
                "--allowedTools",
                "mcp__ataraxia-mcp__list_tools,mcp__ataraxia-mcp__call_tool,mcp__ataraxia-mcp__read_resource",
                "--model",
                "haiku",
            ])
            .output()
            .unwrap();
        let said = String::from_utf8_lossy(&output.stdout);
        eprintln!("{said}\n{}", String::from_utf8_lossy(&output.stderr));
        assert!(said.contains(":zebra"), "{said}");
        assert!(said.contains("a note"), "{said}");
        hub.forget(chat);
    }
}
