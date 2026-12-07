use std::time::Duration;

use serde_json::{Value, json};
use url::Url;

pub(super) const TOKEN_ENV: &str = "ATARAXIA_MCP_SAMPLING_TOKEN";

type SamplingError = (i64, String);

#[derive(Clone)]
pub(super) struct SamplingClient {
    endpoint: Url,
    model: String,
    token: Option<String>,
    agent: ureq::Agent,
}

impl SamplingClient {
    pub(super) fn from_environment() -> Option<Self> {
        let endpoint = std::env::var("ATARAXIA_MCP_SAMPLING_URL").ok()?;
        let model = std::env::var("ATARAXIA_MCP_SAMPLING_MODEL").ok()?;
        let token = std::env::var(TOKEN_ENV).ok();
        Self::new(&endpoint, model, token)
    }

    pub(super) fn new(endpoint: &str, model: String, token: Option<String>) -> Option<Self> {
        let endpoint = Url::parse(endpoint).ok()?;
        let local = matches!(
            endpoint.host_str(),
            Some("localhost" | "127.0.0.1" | "[::1]")
        );
        if endpoint.host().is_none()
            || !endpoint.username().is_empty()
            || endpoint.password().is_some()
            || !(endpoint.scheme() == "https" || (local && endpoint.scheme() == "http"))
            || model.trim().is_empty()
        {
            return None;
        }
        let agent = ureq::Agent::config_builder()
            .max_redirects(0)
            .timeout_global(Some(Duration::from_secs(90)))
            .build()
            .into();
        Some(Self {
            endpoint,
            model,
            token,
            agent,
        })
    }

    pub(super) fn request(
        &self,
        params: &Value,
        server: &str,
        approve: impl Fn(String) -> bool,
    ) -> Result<Value, SamplingError> {
        let request = Request::parse(params)?;
        let preview = request
            .messages
            .iter()
            .map(|message| {
                format!(
                    "{}\n{}",
                    message["role"].as_str().unwrap_or_default(),
                    message["content"].as_str().unwrap_or_default()
                )
            })
            .collect::<Vec<_>>()
            .join("\n\n");
        let host = self.endpoint.host_str().unwrap_or_default();
        if !approve(format!(
            "Allow MCP server {server:?} to send this sampling request to {} at {host}?\n\n{preview}",
            self.model
        )) {
            return Err((-32000, "the sampling request was declined".into()));
        }
        let response = self.complete(request)?;
        let text = response["content"]["text"].as_str().unwrap_or_default();
        if !approve(format!(
            "Send this model response to MCP server {server:?}?\n\n{text}"
        )) {
            return Err((-32000, "sharing the sampling response was declined".into()));
        }
        Ok(response)
    }

    fn complete(&self, request: Request) -> Result<Value, SamplingError> {
        let mut body = json!({
            "model": self.model,
            "messages": request.messages,
            "max_tokens": request.max_tokens
        });
        if let Some(temperature) = request.temperature {
            body["temperature"] = json!(temperature);
        }
        if let Some(stop) = request.stop {
            body["stop"] = stop;
        }
        let mut outbound = self
            .agent
            .post(self.endpoint.as_str())
            .header("Content-Type", "application/json");
        if let Some(token) = &self.token {
            outbound = outbound.header("Authorization", format!("Bearer {token}"));
        }
        let mut response = outbound
            .send(body.to_string().as_bytes())
            .map_err(|_| (-32603, "the sampling model request failed".into()))?;
        let response = response
            .body_mut()
            .with_config()
            .limit(128 * 1024)
            .read_to_vec()
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
            .ok_or_else(|| {
                (
                    -32603,
                    "the sampling model returned an invalid response".into(),
                )
            })?;
        let choice = &response["choices"][0];
        let text = choice["message"]["content"]
            .as_str()
            .filter(|text| !text.is_empty())
            .ok_or_else(|| (-32603, "the sampling model returned no text".into()))?;
        let mut result = json!({
            "role": "assistant",
            "content": { "type": "text", "text": text },
            "model": response["model"].as_str().unwrap_or(&self.model)
        });
        match choice["finish_reason"].as_str() {
            Some("stop") => {
                // The completion API does not distinguish a stop sequence from end of turn.
                result["stopReason"] = json!("endTurn");
            }
            Some("length") => result["stopReason"] = json!("maxTokens"),
            _ => {}
        }
        Ok(result)
    }
}

struct Request {
    messages: Vec<Value>,
    max_tokens: u64,
    temperature: Option<f64>,
    stop: Option<Value>,
}

impl Request {
    fn parse(params: &Value) -> Result<Self, SamplingError> {
        let invalid = |message: &str| (-32602, message.to_string());
        if params.get("tools").is_some() || params.get("toolChoice").is_some() {
            return Err(invalid("this client supports text sampling without tools"));
        }
        let max_tokens = params["maxTokens"]
            .as_u64()
            .filter(|limit| *limit > 0)
            .ok_or_else(|| invalid("maxTokens must be a positive integer"))?
            .min(4096);
        let inputs = params["messages"]
            .as_array()
            .filter(|messages| !messages.is_empty() && messages.len() <= 64)
            .ok_or_else(|| invalid("sampling requires 1 to 64 messages"))?;
        let mut messages = Vec::new();
        if let Some(system) = params.get("systemPrompt") {
            let text = system
                .as_str()
                .ok_or_else(|| invalid("systemPrompt must be text"))?;
            messages.push(json!({ "role": "system", "content": text }));
        }
        for message in inputs {
            let role = message["role"]
                .as_str()
                .filter(|role| matches!(*role, "user" | "assistant"))
                .ok_or_else(|| invalid("invalid sampling message role"))?;
            let content = &message["content"];
            let parts = content
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or_else(|| std::slice::from_ref(content));
            let text: Option<Vec<_>> = parts
                .iter()
                .map(|part| {
                    (part["type"] == "text")
                        .then(|| part["text"].as_str())
                        .flatten()
                })
                .collect();
            let text = text
                .filter(|parts| !parts.is_empty())
                .ok_or_else(|| invalid("this client supports text sampling only"))?;
            messages.push(json!({ "role": role, "content": text.join("\n") }));
        }
        let stop = params
            .get("stopSequences")
            .map(|stop| {
                stop.as_array()
                    .filter(|items| {
                        items.len() <= 4
                            && items
                                .iter()
                                .all(|item| item.as_str().is_some_and(|text| text.len() <= 256))
                    })
                    .map(|_| stop.clone())
                    .ok_or_else(|| invalid("stopSequences must contain up to four short strings"))
            })
            .transpose()?;
        if messages
            .iter()
            .filter_map(|message| message["content"].as_str())
            .map(str::len)
            .sum::<usize>()
            > 16_384
        {
            return Err(invalid("sampling input exceeds 16 KiB"));
        }
        let temperature = params
            .get("temperature")
            .map(|temperature| {
                temperature
                    .as_f64()
                    .filter(|value| (0.0..=2.0).contains(value))
                    .ok_or_else(|| invalid("temperature must be between 0 and 2"))
            })
            .transpose()?;
        Ok(Self {
            messages,
            max_tokens,
            temperature,
            stop,
        })
    }
}
