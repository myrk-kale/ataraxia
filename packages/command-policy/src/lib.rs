#[path = "../../../src-tauri/src/evaluator/allowed.rs"]
mod allowed;
#[cfg(target_arch = "wasm32")]
mod guest;
mod json;
#[allow(dead_code)]
#[path = "../../../src-tauri/src/evaluator/shell.rs"]
mod shell;
mod stream;

use allowed::Policy;
use base64::{Engine, engine::general_purpose::STANDARD};
use prost::Message;
use serde_json::{Value, json};

#[derive(Message)]
struct AgentMessage {
    #[prost(message, repeated, tag = "2")]
    executions: Vec<Execution>,
}
#[derive(Message)]
struct Execution {
    #[prost(message, repeated, tag = "2")]
    shell: Vec<Shell>,
    #[prost(message, repeated, tag = "14")]
    stream: Vec<Shell>,
}
#[derive(Message)]
struct Shell {
    #[prost(string, repeated, tag = "1")]
    commands: Vec<String>,
}

fn bytes(data: &Value) -> Option<Vec<u8>> {
    if data.get("text").is_some() && data.get("base64").is_some() {
        return None;
    }
    if let Some(text) = data["text"].as_str() {
        return Some(text.as_bytes().to_vec());
    }
    STANDARD.decode(data["base64"].as_str()?).ok()
}

fn cursor(policy: &Policy, message: &Value) -> Option<Value> {
    let data = bytes(&message["data"])?;
    if data.is_empty() {
        return None;
    }
    let packet = AgentMessage::decode(data.as_slice()).ok()?;
    if packet.executions.len() > 1 {
        return None;
    }
    for exec in packet.executions {
        if exec.shell.len() + exec.stream.len() > 1 {
            return None;
        }
        for shell in exec.shell.iter().chain(&exec.stream) {
            if shell.commands.len() != 1 || !policy.permits(&shell.commands[0]) {
                return None;
            }
        }
    }
    Some(json!({"op":"continue"}))
}

fn inspect(policy: &Policy, input: &Value) -> Value {
    if input["hook"] == "onResponseBody" {
        if let Some(body) = bytes(&input["response"]["body"])
            && (body.is_empty() || json::parse(&body).is_some_and(|v| stream::safe(policy, &v)))
        {
            return json!({"op":"continue"});
        }
        return json!({"op":"respond","status":403,"body":{"json":{"error":{"message":"Blocked by Ataraxia command policy"}}}});
    }
    let message = &input["message"];
    let result = if message["framing"] == "connect" {
        cursor(policy, message)
    } else {
        stream::inspect(policy, input)
    };
    result.unwrap_or_else(|| {
        let reason = "Ataraxia blocked a tool call. Check Settings > Allowed commands.";
        if message["framing"] == "sse" {
            let error =
                json!({"type":"error","error":{"type":"permission_error","message":reason}});
            return json!({"op":"abort","reason":"command policy","messages":[{
                "data":{"text":error.to_string()},"sse":{"event":"error"}
            }]});
        }
        json!({"op":"abort","reason":"Ataraxia command policy"})
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cursor_connect() {
        for tag in [0x12, 0x72] {
            for (cmd, op) in [("git status", "continue"), ("git push", "abort")] {
                let n = cmd.len() as u8;
                let mut b = vec![0x12, n + 6, 8, 1, tag, n + 2, 10, n];
                b.extend(cmd.as_bytes());
                let input =
                    json!({"message":{"framing":"connect","data":{"base64":STANDARD.encode(b)}}});
                assert_eq!(inspect(&Policy::default(), &input)["op"], op);
            }
        }
    }
}
