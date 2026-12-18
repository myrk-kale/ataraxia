use super::{Policy, bytes};
use crate::allowed::{is_shell_tool as shell, unsupported_tool as unsupported};
use serde_json::{Value, json};

fn arguments(policy: &Policy, v: &Value) -> bool {
    match v.as_str() {
        Some(s) => crate::json::parse(s.as_bytes()).is_some_and(|obj| policy.permits_input(&obj)),
        None => policy.permits_input(v),
    }
}

// Complete Anthropic, Responses, Chat Completions and Gemini calls, including
// Cloud Code's response wrapper. Never scan a model's prose for commands.
pub fn safe(policy: &Policy, v: &Value) -> bool {
    match v {
        Value::Array(items) => items.iter().all(|x| safe(policy, x)),
        Value::Object(obj) => {
            if v["type"] == "local_shell_call" && !arguments(policy, &v["action"]) {
                return false;
            }
            if v["name"].as_str().is_some_and(unsupported) {
                return false;
            }
            if v["name"].as_str().is_some_and(shell) {
                let mut inputs = ["arguments", "args", "input"]
                    .iter()
                    .filter_map(|k| obj.get(*k));
                if !inputs.next().is_some_and(|a| arguments(policy, a)) || inputs.next().is_some() {
                    return false;
                }
            }
            obj.values().all(|x| safe(policy, x))
        }
        _ => true,
    }
}

#[derive(Default, serde::Serialize, serde::Deserialize)]
struct Call {
    name: String,
    id: Option<String>,
    args: String,
    initial: Option<Value>,
    sealed: bool,
}

#[derive(Default, serde::Serialize, serde::Deserialize)]
struct Pending {
    calls: std::collections::BTreeMap<String, Call>,
    messages: Vec<Value>,
}

impl Pending {
    fn start(&mut self, key: String, tool: &Value) -> Option<()> {
        if self.calls.contains_key(&key) {
            return None;
        }
        let name = tool["name"].as_str()?;
        if unsupported(name) {
            return None;
        }
        if !shell(name) {
            return Some(());
        }
        if tool.get("args").is_some()
            || (tool.get("arguments").is_some() && tool.get("input").is_some())
        {
            return None;
        }
        let initial = tool
            .get("input")
            .filter(|v| !v.is_null() && **v != json!({}))
            .cloned();
        let args = match tool.get("arguments") {
            None => String::new(),
            Some(v) => v.as_str()?.to_owned(),
        };
        self.calls.insert(
            key,
            Call {
                name: name.into(),
                id: tool["id"].as_str().map(str::to_owned),
                args,
                initial,
                sealed: false,
            },
        );
        Some(())
    }

    fn anthropic(&mut self, policy: &Policy, event: &str, v: &Value) -> Option<()> {
        let key = format!("a{}", v["index"].as_u64()?);
        if event == "content_block_start" {
            if self.calls.contains_key(&key) {
                return None;
            }
            let block = &v["content_block"];
            if block["type"] == "tool_use" {
                return self.start(key, block);
            }
            return safe(policy, v).then_some(());
        }
        let Some(call) = self.calls.get_mut(&key) else {
            return safe(policy, v).then_some(());
        };
        if event == "content_block_delta" {
            if call.initial.is_some() {
                return None;
            }
            call.args.push_str(v["delta"]["partial_json"].as_str()?);
        } else {
            let ok = match &call.initial {
                Some(input) => policy.permits_input(input),
                None => arguments(policy, &Value::String(std::mem::take(&mut call.args))),
            };
            if !ok {
                return None;
            }
            self.calls.remove(&key);
        }
        Some(())
    }

    fn responses(&mut self, policy: &Policy, event: &str, v: &Value) -> Option<()> {
        let key = format!("r{}", v["output_index"].as_u64()?);
        let item = &v["item"];
        if event == "response.output_item.added" {
            if self.calls.contains_key(&key) {
                return None;
            }
            if item["type"] == "function_call" {
                return self.start(key, item);
            }
            return safe(policy, v).then_some(());
        }
        let Some(call) = self.calls.get_mut(&key) else {
            return safe(policy, v).then_some(());
        };
        let id = if event == "response.output_item.done" {
            &item["id"]
        } else {
            &v["item_id"]
        };
        if call.id.as_deref() != id.as_str() {
            return None;
        }
        match event {
            "response.function_call_arguments.delta" if !call.sealed => {
                call.args.push_str(v["delta"].as_str()?);
            }
            "response.function_call_arguments.done" if !call.sealed => {
                if v["arguments"].as_str()? != call.args || !arguments(policy, &v["arguments"]) {
                    return None;
                }
                call.sealed = true;
            }
            "response.output_item.done" => {
                if item["name"] != call.name
                    || item["type"] != "function_call"
                    || item["arguments"].as_str()? != call.args
                    || !safe(policy, v)
                {
                    return None;
                }
                self.calls.remove(&key);
            }
            _ => return None,
        }
        Some(())
    }

    fn chat(&mut self, policy: &Policy, choices: &[Value]) -> Option<()> {
        for choice in choices {
            let index = choice["index"].as_u64().unwrap_or(0);
            let prefix = format!("c{index}:");
            let delta = &choice["delta"];
            if !delta["function_call"].is_null() || !choice["message"].is_null() {
                return None;
            }
            if !delta["tool_calls"].is_null() {
                for tool in delta["tool_calls"].as_array()? {
                    let key = format!("{prefix}{}", tool["index"].as_u64()?);
                    let call = self.calls.entry(key).or_default();
                    if let Some(id) = tool["id"].as_str() {
                        if call.id.as_deref().is_some_and(|old| old != id) {
                            return None;
                        }
                        call.id = Some(id.into());
                    }
                    let f = tool["function"].as_object()?;
                    if let Some(s) = f.get("name") {
                        call.name.push_str(s.as_str()?)
                    }
                    if let Some(s) = f.get("arguments") {
                        call.args.push_str(s.as_str()?)
                    }
                }
            }
            if !choice["finish_reason"].is_null() {
                for (key, call) in &self.calls {
                    if !key.starts_with(&prefix) {
                        continue;
                    }
                    if choice["finish_reason"] != "tool_calls"
                        || call.name.is_empty()
                        || unsupported(&call.name)
                        || (shell(&call.name)
                            && !arguments(policy, &Value::String(call.args.clone())))
                    {
                        return None;
                    }
                }
                self.calls.retain(|k, _| !k.starts_with(&prefix));
            }
        }
        Some(())
    }
}

pub fn inspect(policy: &Policy, input: &Value) -> Option<Value> {
    let m = &input["message"];
    let pass = json!({"op":"continue"});
    let mut pending: Pending = match input.get("state") {
        None | Some(Value::Null) => Pending::default(),
        Some(v) if v == "" => Pending::default(),
        Some(v) => serde_json::from_str(v.as_str()?).ok()?,
    };
    if input["hook"] == "onStreamEnd" {
        return pending.calls.is_empty().then_some(pass);
    }
    let data = bytes(&m["data"])?;
    if data == b"[DONE]" {
        return pending.calls.is_empty().then_some(pass);
    }
    let v = crate::json::parse(&data)?;
    let event = v["type"]
        .as_str()
        .or(m["sse"]["event"].as_str())
        .unwrap_or("");
    match event {
        "content_block_start" | "content_block_delta" | "content_block_stop" => {
            pending.anthropic(policy, event, &v)?
        }
        "response.output_item.added"
        | "response.function_call_arguments.delta"
        | "response.function_call_arguments.done"
        | "response.output_item.done" => pending.responses(policy, event, &v)?,
        "response.completed" | "message_stop" if !pending.calls.is_empty() => return None,
        _ if v["choices"]
            .as_array()
            .is_some_and(|items| items.iter().any(|c| c.get("delta").is_some())) =>
        {
            pending.chat(policy, v["choices"].as_array()?)?;
        }
        _ => {
            if !safe(policy, &v) {
                return None;
            }
        }
    }
    // Preserve ordering across interleaved calls. No event in this interval can
    // reach the client before the last command has passed the policy.
    if pending.calls.is_empty() && pending.messages.is_empty() {
        return Some(pass);
    }
    if pending.messages.len() >= 64 {
        return None;
    }
    pending.messages.push(m.clone());
    if pending.calls.is_empty() {
        return Some(json!({"op":"emit","messages":pending.messages,"state":""}));
    }
    let state = serde_json::to_string(&pending).ok()?;
    if state.len() > 1024 * 1024 {
        return None;
    }
    Some(json!({"op":"drop","state":state}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fragments_are_never_forwarded_before_the_verdict() {
        for (cmd, op) in [("status", "emit"), ("push", "abort")] {
            let mut state = Value::Null;
            let frames = [
                json!({"type":"content_block_start","index":0,"content_block":{"type":"tool_use","name":"Bash","input":{}}}),
                json!({"type":"content_block_delta","index":0,"delta":{"partial_json":"{\"command\":\"git "}}),
                json!({"type":"content_block_delta","index":0,"delta":{"partial_json":format!("{cmd}\"}}")}}),
                json!({"type":"content_block_stop","index":0}),
            ];
            for (i, v) in frames.iter().enumerate() {
                let input = json!({"state":state,"message":{"data":{"text":v.to_string()}}});
                let out = super::super::inspect(&Policy::default(), &input);
                assert_eq!(out["op"], if i == 3 { op } else { "drop" });
                state = out["state"].clone();
            }
        }
    }
}

#[cfg(test)]
mod protocols {
    use super::*;

    fn run(frames: Vec<Value>, expected: &str) {
        let mut state = Value::Null;
        for (index, v) in frames.iter().enumerate() {
            let input = json!({"state":state,"message":{"framing":"websocket","data":{"text":v.to_string()}}});
            let out = super::super::inspect(&Policy::default(), &input);
            assert_eq!(
                out["op"],
                if index + 1 == frames.len() {
                    expected
                } else {
                    "drop"
                },
                "{v}"
            );
            if out["op"] == "emit" {
                assert_eq!(out["messages"].as_array().unwrap().len(), frames.len());
                assert_eq!(out["state"], "");
            }
            state = out["state"].clone();
        }
    }

    #[test]
    fn responses_and_completions() {
        for (cmd, outcome) in [("git status", "emit"), ("git push", "abort")] {
            let args = json!({"cmd":cmd}).to_string();
            let mut events = vec![
                json!({"type":"response.output_item.added","output_index":1,"item":{"type":"function_call","name":"exec_command","arguments":""}}),
                json!({"type":"response.function_call_arguments.delta","output_index":1,"delta":args}),
                json!({"type":"response.function_call_arguments.done","output_index":1,"arguments":args}),
            ];
            if outcome == "emit" {
                events.push(json!({"type":"response.output_item.done","output_index":1,"item":{"type":"function_call","name":"exec_command","arguments":args}}));
            }
            run(events, outcome);
            run(
                vec![
                    json!({"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"name":"ba","arguments":""}}]}}]}),
                    json!({"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"name":"sh","arguments":args}}]}}]}),
                    json!({"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}),
                ],
                outcome,
            );
        }
    }
    #[test]
    fn cloudcode_and_non_streamed_tools() {
        for (cmd, ok) in [("git diff", true), ("git diff && git push", false)] {
            let body = json!({"response":{"candidates":[{"content":{"parts":[{"functionCall":{"name":"run_command","args":{"CommandLine":cmd}}}]}}]}});
            run(vec![body.clone()], if ok { "continue" } else { "abort" });
            let input =
                json!({"hook":"onResponseBody","response":{"body":{"text":body.to_string()}}});
            let out = super::super::inspect(&Policy::default(), &input);
            assert_eq!(out["op"], if ok { "continue" } else { "respond" });
        }
        run(
            vec![json!({"type":"response.output_text.delta","delta":"git push"})],
            "continue",
        );
        run(
            vec![json!({"type":"tool_use","name":"Bash","input":{}})],
            "abort",
        );
    }
}
