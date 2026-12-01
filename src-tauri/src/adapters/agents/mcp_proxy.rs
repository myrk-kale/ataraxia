//! The remote MCP servers of a chat, reached through the app.
//!
//! An agent process used to be handed the server's access token when it started. A token that
//! runs out (most last an hour) then made every call fail for the rest of the chat, and signing in
//! again in Ataraxia changed nothing for a process that was already running: the agent only said
//! the server needed signing in, and blamed whichever app it thought held the login.
//!
//! Now the agent is given a local address and its own chat token. The app (the local API calls
//! [`RemoteMcp::forward`]) passes each request on to the server with the sign-in as it stands at
//! that moment, renewed when it expired or was just refused, and gives the answer back as it
//! arrives. A sign-in made while the chat runs takes effect on the next call, for every agent, and
//! no access token is written to a file or handed to a process.
//!
//! Only what Ataraxia signs in to goes through here (see [`McpProxy::handles`]); every other
//! server is passed to the agent as it always was.

use std::collections::HashMap;
use std::io::Cursor;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use parking_lot::Mutex;
use serde_json::{Value, json};
use ureq::Agent;
use ureq::config::RedirectAuthHeaders;
use url::Url;

use super::mcp_oauth;
use crate::domain::ids::SessionId;
use crate::domain::{Error, ErrorCode, Result};
use crate::ports::{McpForward, McpForwarded, RemoteMcp};

/// JSON-RPC's "server error" range: what an agent reads as the reason a tool call failed.
const SIGN_IN_ERROR: i64 = -32001;
const UNREACHABLE_ERROR: i64 = -32002;

/// What the server answers with, and nothing it could use against the agent (no cookies, no
/// challenge that would send the agent off to sign in on its own).
const KEPT_HEADERS: [&str; 2] = ["content-type", "mcp-session-id"];

/// Presents the sign-in of one server.
trait Credentials: Send + Sync {
    /// The bearer to send now. `force` renews one the server just refused.
    fn bearer(&self, force: bool) -> Option<String>;
}

/// The sign-in Ataraxia keeps for a server (Settings > Skills & MCP).
struct Saved {
    root: PathBuf,
    config: Value,
}

impl Credentials for Saved {
    fn bearer(&self, force: bool) -> Option<String> {
        mcp_oauth::bearer(&self.root, &self.config, force)
    }
}

struct Target {
    url: Url,
    /// The headers the user configured for the server. Never an `Authorization`: a server that
    /// has one is not signed in to by the app.
    headers: Vec<(String, String)>,
    credentials: Box<dyn Credentials>,
}

pub struct McpProxy {
    /// Where the app keeps its data: the saved sign-ins are under it.
    root: PathBuf,
    targets: Mutex<HashMap<SessionId, HashMap<String, Arc<Target>>>>,
    agent: Agent,
}

impl McpProxy {
    pub fn new(root: PathBuf) -> Self {
        let agent = Agent::config_builder()
            .max_redirects(3)
            .redirect_auth_headers(RedirectAuthHeaders::SameHost)
            .http_status_as_error(false)
            .timeout_connect(Some(Duration::from_secs(15)))
            .timeout_send_request(Some(Duration::from_secs(30)))
            // A tool can take minutes to answer: the agent has its own limit, and this one only
            // frees the connection of an answer that never comes.
            .timeout_recv_response(Some(Duration::from_secs(600)))
            .timeout_recv_body(Some(Duration::from_secs(600)))
            .build()
            .into();
        Self {
            root,
            targets: Mutex::new(HashMap::new()),
            agent,
        }
    }

    /// Whether a server goes through the proxy: one Ataraxia signs in to (https, no
    /// `Authorization` of its own) that speaks streamable HTTP. A server on the older `sse`
    /// transport keeps its token in the config, since its answers arrive on another request.
    pub fn handles(config: &Value) -> bool {
        let declared = config
            .get("type")
            .or_else(|| config.get("transport"))
            .and_then(Value::as_str);
        let sse = declared.is_some_and(|kind| kind.eq_ignore_ascii_case("sse"))
            || (declared.is_none() && super::config::remote_transport(config.get("url")) == "sse");
        !sse && mcp_oauth::signs_in(config)
    }

    /// Forgets what a chat had registered (it starts again, or ends).
    pub fn forget(&self, session: SessionId) {
        self.targets.lock().remove(&session);
    }

    /// Puts the server `name` of a chat behind the proxy, as its config describes it. False, and
    /// nothing registered, when it is not one the proxy handles.
    pub fn register(&self, session: SessionId, name: &str, config: &Value) -> bool {
        if !Self::handles(config) {
            return false;
        }
        let Some(url) = config
            .get("url")
            .and_then(Value::as_str)
            .and_then(|url| Url::parse(url).ok())
        else {
            return false;
        };
        let headers = config
            .get("headers")
            .and_then(Value::as_object)
            .map(|headers| {
                headers
                    .iter()
                    .filter_map(|(name, value)| Some((name.clone(), value.as_str()?.to_string())))
                    .collect()
            })
            .unwrap_or_default();
        self.add(
            session,
            name,
            Target {
                url,
                headers,
                credentials: Box::new(Saved {
                    root: self.root.clone(),
                    config: config.clone(),
                }),
            },
        );
        true
    }

    fn add(&self, session: SessionId, name: &str, target: Target) {
        self.targets
            .lock()
            .entry(session)
            .or_default()
            .insert(name.to_string(), Arc::new(target));
    }

    fn send(
        &self,
        target: &Target,
        request: &McpForward,
        bearer: Option<&str>,
    ) -> std::result::Result<ureq::http::Response<ureq::Body>, String> {
        let mut builder = ureq::http::Request::builder()
            .method(request.method.as_str())
            .uri(target.url.as_str());
        for (name, value) in &target.headers {
            builder = builder.header(name, value);
        }
        for (name, value) in &request.headers {
            builder = builder.header(name, value);
        }
        if let Some(token) = bearer {
            builder = builder.header("authorization", format!("Bearer {token}"));
        }
        let sent = if request.body.is_empty() {
            builder
                .body(())
                .map_err(|error| error.to_string())
                .and_then(|built| self.agent.run(built).map_err(|error| error.to_string()))
        } else {
            builder
                .body(request.body.clone())
                .map_err(|error| error.to_string())
                .and_then(|built| self.agent.run(built).map_err(|error| error.to_string()))
        };
        sent
    }
}

impl RemoteMcp for McpProxy {
    fn forward(&self, session: SessionId, name: &str, request: McpForward) -> Result<McpForwarded> {
        let target = self
            .targets
            .lock()
            .get(&session)
            .and_then(|targets| targets.get(name))
            .cloned()
            .ok_or_else(|| {
                Error::new(
                    ErrorCode::NotFound,
                    format!("this chat has no remote MCP server called {name}"),
                )
            })?;
        let id = request_id(&request.body);
        let first = target.credentials.bearer(false);
        let mut response = match self.send(&target, &request, first.as_deref()) {
            Ok(response) => response,
            Err(why) => {
                return Ok(rpc_error(
                    id,
                    UNREACHABLE_ERROR,
                    unreachable_text(name, &why),
                ));
            }
        };
        if response.status().as_u16() == 401 {
            // The server refused what it was given: ask for a fresh one and try once more.
            if let Some(fresh) = target
                .credentials
                .bearer(true)
                .filter(|fresh| Some(fresh) != first.as_ref())
            {
                response = match self.send(&target, &request, Some(&fresh)) {
                    Ok(response) => response,
                    Err(why) => {
                        return Ok(rpc_error(
                            id,
                            UNREACHABLE_ERROR,
                            unreachable_text(name, &why),
                        ));
                    }
                };
            }
        }
        if response.status().as_u16() == 401 {
            if let Some(id) = id {
                return Ok(rpc_error(Some(id), SIGN_IN_ERROR, sign_in_text(name)));
            }
        }
        let status = response.status().as_u16();
        let headers = KEPT_HEADERS
            .iter()
            .filter_map(|name| {
                let value = response.headers().get(*name)?.to_str().ok()?;
                Some(((*name).to_string(), value.to_string()))
            })
            .collect();
        Ok(McpForwarded {
            status,
            headers,
            body: Box::new(response.into_body().into_reader()),
        })
    }
}

/// The `id` of a JSON-RPC request. A notification, a batch or something that is not JSON has none,
/// and nobody is waiting for an error that names one.
fn request_id(body: &[u8]) -> Option<Value> {
    serde_json::from_slice::<Value>(body)
        .ok()?
        .as_object()?
        .get("id")
        .filter(|id| !id.is_null())
        .cloned()
}

fn sign_in_text(name: &str) -> String {
    format!(
        "The MCP server \"{name}\" refused the sign-in Ataraxia holds for it (HTTP 401). Ask the \
         user to sign in to it again in Ataraxia: Settings > Skills & MCP > MCP servers > Sign in. \
         It takes effect at once, in this chat too; it is not set up in the agent's own settings."
    )
}

fn unreachable_text(name: &str, why: &str) -> String {
    format!("Ataraxia could not reach the MCP server \"{name}\": {why}")
}

/// An answer that is a JSON-RPC error, which the agent shows as the failure of that call.
fn rpc_error(id: Option<Value>, code: i64, message: String) -> McpForwarded {
    let body = json!({
        "jsonrpc": "2.0",
        "id": id.unwrap_or(Value::Null),
        "error": { "code": code, "message": message },
    })
    .to_string()
    .into_bytes();
    McpForwarded {
        status: 200,
        headers: vec![("content-type".into(), "application/json".into())],
        body: Box::new(Cursor::new(body)),
    }
}

#[cfg(test)]
mod tests {
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::thread;

    use super::*;

    /// One request as the upstream server saw it.
    #[derive(Debug, Clone)]
    struct Seen {
        method: String,
        headers: Vec<(String, String)>,
        body: String,
    }

    impl Seen {
        fn header(&self, name: &str) -> Option<&str> {
            self.headers
                .iter()
                .find(|(key, _)| key.eq_ignore_ascii_case(name))
                .map(|(_, value)| value.as_str())
        }
    }

    /// A server on a local port that answers each connection with whatever `answer` makes of the
    /// request, and remembers every request it got.
    fn upstream(
        answer: impl Fn(&Seen) -> Vec<u8> + Send + Sync + 'static,
    ) -> (Url, Arc<Mutex<Vec<Seen>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = Url::parse(&format!("http://{}/mcp", listener.local_addr().unwrap())).unwrap();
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
                    body: String::from_utf8_lossy(&body).to_string(),
                };
                let reply = answer(&seen);
                log.lock().push(seen);
                let _ = stream.write_all(&reply);
                let _ = stream.flush();
            }
        });
        (url, seen)
    }

    fn json_reply(status: &str, body: &str) -> Vec<u8> {
        format!(
            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nMcp-Session-Id: s-1\r\nSet-Cookie: a=b\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .into_bytes()
    }

    /// The sign-in of a server: `current` until the server refuses it, `renewed` after.
    struct Fake {
        current: &'static str,
        renewed: Option<&'static str>,
        renewals: Arc<AtomicUsize>,
    }

    impl Credentials for Fake {
        fn bearer(&self, force: bool) -> Option<String> {
            if force {
                self.renewals.fetch_add(1, Ordering::SeqCst);
                self.renewed.map(str::to_string)
            } else {
                Some(self.current.to_string())
            }
        }
    }

    fn proxy_to(
        url: Url,
        renewed: Option<&'static str>,
    ) -> (McpProxy, SessionId, Arc<AtomicUsize>) {
        let proxy = McpProxy::new(std::env::temp_dir());
        let session = SessionId::new();
        let renewals = Arc::new(AtomicUsize::new(0));
        proxy.add(
            session,
            "metabase",
            Target {
                url,
                headers: vec![("x-team".into(), "data".into())],
                credentials: Box::new(Fake {
                    current: "old",
                    renewed,
                    renewals: Arc::clone(&renewals),
                }),
            },
        );
        (proxy, session, renewals)
    }

    fn post(body: &str) -> McpForward {
        McpForward {
            method: "POST".into(),
            headers: vec![
                ("content-type".into(), "application/json".into()),
                (
                    "accept".into(),
                    "application/json, text/event-stream".into(),
                ),
                ("mcp-session-id".into(), "s-1".into()),
            ],
            body: body.as_bytes().to_vec(),
        }
    }

    fn read_all(forwarded: McpForwarded) -> (u16, Vec<(String, String)>, String) {
        let mut text = String::new();
        let mut body = forwarded.body;
        body.read_to_string(&mut text).unwrap();
        (forwarded.status, forwarded.headers, text)
    }

    #[test]
    fn a_request_is_passed_on_with_the_current_sign_in_and_the_answer_comes_back() {
        let (url, seen) =
            upstream(|_| json_reply("200 OK", r#"{"jsonrpc":"2.0","id":1,"result":{}}"#));
        let (proxy, session, _) = proxy_to(url, None);
        let forwarded = proxy
            .forward(
                session,
                "metabase",
                post(r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#),
            )
            .unwrap();
        let (status, headers, body) = read_all(forwarded);
        assert_eq!(status, 200);
        assert_eq!(body, r#"{"jsonrpc":"2.0","id":1,"result":{}}"#);
        // The type and the MCP session come back; a cookie does not.
        assert!(headers.contains(&("content-type".into(), "application/json".into())));
        assert!(headers.contains(&("mcp-session-id".into(), "s-1".into())));
        assert!(headers.iter().all(|(name, _)| name != "set-cookie"));
        let seen = seen.lock();
        assert_eq!(seen.len(), 1);
        assert_eq!(seen[0].method, "POST");
        assert_eq!(seen[0].header("authorization"), Some("Bearer old"));
        assert_eq!(seen[0].header("x-team"), Some("data"));
        assert_eq!(seen[0].header("mcp-session-id"), Some("s-1"));
        assert!(seen[0].body.contains("tools/list"));
    }

    #[test]
    fn a_refused_token_is_renewed_and_the_request_goes_again_without_the_agent_noticing() {
        let (url, seen) = upstream(|request| {
            if request.header("authorization") == Some("Bearer renewed") {
                json_reply("200 OK", r#"{"jsonrpc":"2.0","id":7,"result":{"ok":true}}"#)
            } else {
                json_reply("401 Unauthorized", "")
            }
        });
        let (proxy, session, renewals) = proxy_to(url, Some("renewed"));
        let (status, _, body) = read_all(
            proxy
                .forward(
                    session,
                    "metabase",
                    post(r#"{"jsonrpc":"2.0","id":7,"method":"tools/call"}"#),
                )
                .unwrap(),
        );
        assert_eq!(status, 200);
        assert!(body.contains(r#""ok":true"#));
        assert_eq!(renewals.load(Ordering::SeqCst), 1);
        let seen = seen.lock();
        assert_eq!(seen.len(), 2);
        assert_eq!(seen[1].header("authorization"), Some("Bearer renewed"));
    }

    #[test]
    fn a_server_that_keeps_refusing_gets_the_agent_a_message_that_says_where_to_sign_in() {
        let (url, _) = upstream(|_| json_reply("401 Unauthorized", ""));
        let (proxy, session, _) = proxy_to(url, None);
        let (status, headers, body) = read_all(
            proxy
                .forward(
                    session,
                    "metabase",
                    post(r#"{"jsonrpc":"2.0","id":"call-9","method":"tools/call"}"#),
                )
                .unwrap(),
        );
        // An answer to that call, not a transport failure: the agent shows the text as the error.
        assert_eq!(status, 200);
        assert!(headers.contains(&("content-type".into(), "application/json".into())));
        let answer: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(answer["id"], "call-9");
        assert_eq!(answer["error"]["code"], SIGN_IN_ERROR);
        let message = answer["error"]["message"].as_str().unwrap();
        assert!(message.contains("Settings > Skills & MCP > MCP servers > Sign in"));
        assert!(message.contains("metabase"));
    }

    #[test]
    fn a_notification_the_server_refuses_is_passed_on_as_it_is() {
        let (url, _) = upstream(|_| json_reply("401 Unauthorized", ""));
        let (proxy, session, _) = proxy_to(url, None);
        let (status, _, _) = read_all(
            proxy
                .forward(
                    session,
                    "metabase",
                    post(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#),
                )
                .unwrap(),
        );
        assert_eq!(status, 401);
    }

    #[test]
    fn an_event_stream_comes_back_whole() {
        let stream = "data: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\"}\n\ndata: {\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{}}\n\n";
        let (url, _) = upstream(move |_| {
            format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{stream}"
            )
            .into_bytes()
        });
        let (proxy, session, _) = proxy_to(url, None);
        let (status, headers, body) = read_all(
            proxy
                .forward(
                    session,
                    "metabase",
                    post(r#"{"jsonrpc":"2.0","id":2,"method":"tools/call"}"#),
                )
                .unwrap(),
        );
        assert_eq!(status, 200);
        assert!(headers.contains(&("content-type".into(), "text/event-stream".into())));
        assert_eq!(body, stream);
    }

    #[test]
    fn a_delete_without_a_body_is_passed_on_too() {
        let (url, seen) = upstream(|_| json_reply("200 OK", ""));
        let (proxy, session, _) = proxy_to(url, None);
        let forwarded = proxy
            .forward(
                session,
                "metabase",
                McpForward {
                    method: "DELETE".into(),
                    headers: vec![("mcp-session-id".into(), "s-1".into())],
                    body: Vec::new(),
                },
            )
            .unwrap();
        assert_eq!(read_all(forwarded).0, 200);
        assert_eq!(seen.lock()[0].method, "DELETE");
        assert_eq!(seen.lock()[0].header("authorization"), Some("Bearer old"));
    }

    #[test]
    fn a_server_that_cannot_be_reached_is_an_error_the_agent_can_read() {
        // Nothing listens on the port a closed listener held.
        let url = {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            Url::parse(&format!("http://{}/mcp", listener.local_addr().unwrap())).unwrap()
        };
        let (proxy, session, _) = proxy_to(url, None);
        let (status, _, body) = read_all(
            proxy
                .forward(
                    session,
                    "metabase",
                    post(r#"{"jsonrpc":"2.0","id":3,"method":"tools/list"}"#),
                )
                .unwrap(),
        );
        assert_eq!(status, 200);
        let answer: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(answer["id"], 3);
        assert_eq!(answer["error"]["code"], UNREACHABLE_ERROR);
        assert!(
            answer["error"]["message"]
                .as_str()
                .unwrap()
                .contains("could not reach")
        );
    }

    #[test]
    fn a_server_the_chat_does_not_have_is_not_found_and_a_forgotten_chat_has_none() {
        let (url, _) = upstream(|_| json_reply("200 OK", "{}"));
        let (proxy, session, _) = proxy_to(url, None);
        let error = proxy
            .forward(session, "other", post("{}"))
            .err()
            .expect("unknown server");
        assert_eq!(error.code, ErrorCode::NotFound);
        proxy.forget(session);
        assert!(proxy.forward(session, "metabase", post("{}")).is_err());
    }

    #[test]
    fn only_what_ataraxia_signs_in_to_goes_through_the_proxy() {
        assert!(McpProxy::handles(
            &json!({ "url": "https://mcp.example.com/mcp" })
        ));
        assert!(McpProxy::handles(
            &json!({ "url": "https://mcp.example.com/mcp", "headers": { "X-Team": "data" } })
        ));
        // The older transport keeps its token in the config.
        assert!(!McpProxy::handles(
            &json!({ "url": "https://mcp.example.com/sse" })
        ));
        assert!(!McpProxy::handles(
            &json!({ "url": "https://mcp.example.com/mcp", "type": "sse" })
        ));
        // A header of the user's own, a plain http address and a local program are theirs.
        assert!(!McpProxy::handles(
            &json!({ "url": "https://mcp.example.com/mcp", "headers": { "authorization": "Bearer x" } })
        ));
        assert!(!McpProxy::handles(
            &json!({ "url": "http://127.0.0.1:3845/mcp" })
        ));
        assert!(!McpProxy::handles(
            &json!({ "command": "npx", "args": ["server"] })
        ));
    }

    #[test]
    fn registering_keeps_the_users_headers_and_skips_what_is_not_handled() {
        let proxy = McpProxy::new(std::env::temp_dir());
        let session = SessionId::new();
        assert!(proxy.register(
            session,
            "metabase",
            &json!({ "url": "https://mcp.example.com/mcp", "headers": { "X-Team": "data" } })
        ));
        assert!(!proxy.register(session, "local", &json!({ "command": "npx" })));
        let targets = proxy.targets.lock();
        let target = &targets[&session]["metabase"];
        assert_eq!(
            target.headers,
            vec![("X-Team".to_string(), "data".to_string())]
        );
        assert!(!targets[&session].contains_key("local"));
    }

    fn access() -> crate::ports::ApiAccess {
        crate::ports::ApiAccess {
            url: "http://127.0.0.1:4040".into(),
            token: "chat-token".into(),
        }
    }

    #[test]
    fn the_servers_ataraxia_signs_in_to_are_pointed_at_the_proxy_with_the_chat_token() {
        use super::super::config::AgentConfiguration;
        let mut config = AgentConfiguration {
            mcp_servers: serde_json::from_value(json!({
                "remote": { "url": "https://mcp.example.com/mcp", "headers": { "X-Team": "data" } },
                "my server": { "url": "https://other.example.com/mcp" },
                "local": { "command": "npx", "args": ["server"] },
                "header-auth": { "url": "https://x.example.com/mcp", "headers": { "Authorization": "Bearer mine" } }
            }))
            .unwrap(),
            ..AgentConfiguration::default()
        };
        let proxy = McpProxy::new(std::env::temp_dir());
        let session = SessionId::new();
        let mut routed = config.route_through_proxy(session, &access(), &proxy);
        routed.sort();
        assert_eq!(routed, vec!["my server", "remote"]);

        let remote = &config.mcp_servers["remote"];
        assert_eq!(remote["url"], "http://127.0.0.1:4040/mcp-proxy/remote");
        assert_eq!(
            remote["headers"],
            json!({ "Authorization": "Bearer chat-token" })
        );
        // A name is one segment of the path, however it is written.
        assert_eq!(
            config.mcp_servers["my server"]["url"],
            "http://127.0.0.1:4040/mcp-proxy/my%20server"
        );
        // What the app does not sign in to is handed over as it was.
        assert_eq!(config.mcp_servers["local"]["command"], "npx");
        assert_eq!(
            config.mcp_servers["header-auth"]["url"],
            "https://x.example.com/mcp"
        );
        // Nothing of the real address is left in what the agent gets.
        assert!(
            !json!(config.mcp_servers)
                .to_string()
                .contains("mcp.example.com")
        );
        // The proxy has them, with the headers the user configured.
        let targets = proxy.targets.lock();
        assert_eq!(targets[&session].len(), 2);
        assert_eq!(
            targets[&session]["remote"].headers,
            vec![("X-Team".to_string(), "data".to_string())]
        );
    }

    #[test]
    fn a_chat_config_written_for_the_proxy_holds_no_access_token() {
        use super::super::config::{AgentConfiguration, ResourcePolicy};
        let data = tempfile::tempdir().unwrap();
        let workspace = tempfile::tempdir().unwrap();
        std::fs::write(
            workspace.path().join("mcp.json"),
            json!({ "mcpServers": { "ataraxia-proxy-test": { "url": "https://mcp.example.com/mcp" } } })
                .to_string(),
        )
        .unwrap();
        mcp_oauth::save_for_test(data.path(), "https://mcp.example.com/mcp", "secret-token");
        let cwd = tempfile::tempdir().unwrap();
        let load = |proxy_oauth: bool| {
            let config = AgentConfiguration::load_with(
                cwd.path(),
                SessionId::new(),
                Some(data.path()),
                None,
                &ResourcePolicy {
                    workspace_dir: Some(workspace.path().to_path_buf()),
                    proxy_oauth,
                    ..ResourcePolicy::default()
                },
            )
            .unwrap();
            let written =
                std::fs::read_to_string(config.mcp_config_path.as_ref().unwrap()).unwrap();
            (config, written)
        };
        // As before: the token goes into the config, and the agent holds it until it ends.
        let (config, written) = load(false);
        assert!(written.contains("secret-token"));
        assert_eq!(
            config.mcp_servers["ataraxia-proxy-test"]["headers"]["Authorization"],
            "Bearer secret-token"
        );
        // Through the proxy, the server is handed over with no token at all: the app adds it.
        let (config, written) = load(true);
        assert!(!written.contains("secret-token"));
        assert!(
            config.mcp_servers["ataraxia-proxy-test"]
                .get("headers")
                .is_none()
        );
    }
}
