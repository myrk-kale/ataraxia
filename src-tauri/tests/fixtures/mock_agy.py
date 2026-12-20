#!/usr/bin/env python3
"""Scripted `agy acp` used by the Antigravity backend tests.

Frame shapes follow the real `agy acp` (1.5.20): one `model` option with the thinking level apart
as `thought_level`, the modes default / accept-edits / auto / plan, `usage_update` and an
`end_turn` stop reason. The prompt text selects the scenario:
  state -> says the model, thinking level and mode of the session
  env   -> says whether the process was started with agy's updater switched off
  mcp   -> says the MCP servers `session/new` carried, as name:type
  other -> short streamed reply
`--no-plan` leaves the plan mode out. `--signed-out` answers `session/new` with the error agy
gives without a login.
"""
import json
import os
import sys

SESSION = "agy-mock-session"
STATE = {"model": "gemini-4-hydrogen", "thought_level": "high", "mode": "default", "mcp": []}
NO_PLAN = "--no-plan" in sys.argv
NO_AUTO = "--no-auto" in sys.argv
NO_ACCEPT_EDITS = "--no-accept-edits" in sys.argv
SIGNED_OUT = "--signed-out" in sys.argv


def send(frame):
    frame["jsonrpc"] = "2.0"
    sys.stdout.write(json.dumps(frame) + "\n")
    sys.stdout.flush()


def config_options():
    modes = [{"value": "default", "name": "Default",
              "description": "Ask before edits and commands, per your permission settings."}]
    if not NO_ACCEPT_EDITS:
        modes.append({"value": "accept-edits", "name": "Accept edits"})
    if not NO_AUTO:
        modes.append({"value": "auto", "name": "Auto"})
    if not NO_PLAN:
        modes.append({"value": "plan", "name": "Plan"})
    return [
        {"id": "model", "name": "Model", "category": "model", "type": "select",
         "currentValue": STATE["model"],
         "options": [{"value": "gemini-4-hydrogen", "name": "Gemini 4 Hydrogen"}]},
        {"id": "thought_level", "name": "Thinking Level", "category": "thought_level",
         "type": "select", "currentValue": STATE["thought_level"],
         "options": [{"value": "low", "name": "Low"}, {"value": "medium", "name": "Medium"},
                     {"value": "high", "name": "High"}, {"value": "xhigh", "name": "Extra"}]},
        {"id": "mode", "name": "Mode", "category": "mode", "type": "select",
         "currentValue": STATE["mode"], "options": modes},
    ]


def say(text):
    send({"method": "session/update", "params": {"sessionId": SESSION, "update": {
        "sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": text}}}})


def prompt_text(params):
    return "".join(part.get("text", "") for part in params.get("prompt", []))


def main():
    for line in sys.stdin:
        frame = json.loads(line)
        ident, method, params = frame.get("id"), frame.get("method"), frame.get("params", {})
        if method == "initialize":
            send({"id": ident, "result": {
                "protocolVersion": 1,
                "agentCapabilities": {
                    "loadSession": True,
                    "promptCapabilities": {"image": True, "audio": False, "embeddedContext": True},
                    "sessionCapabilities": {"resume": {}, "close": {}, "load": {}, "list": {},
                                            "additionalDirectories": {}},
                    "_meta": {"antigravity": {"tier": True, "systemPrompt": {"append": True}}}},
                "agentInfo": {"name": "Antigravity ACP Server", "version": "1.5.20"},
                "authMethods": [{"id": "oauth-personal", "name": "Log in with Google"}]}})
        elif method == "session/new":
            if SIGNED_OUT:
                send({"id": ident, "error": {"code": -32000, "message": "Authentication required"}})
                continue
            STATE["mcp"] = ["%s:%s" % (server.get("name"), server.get("type", "stdio"))
                            for server in params.get("mcpServers", [])]
            send({"id": ident, "result": {"sessionId": SESSION, "configOptions": config_options()}})
        elif method == "session/resume":
            if params.get("sessionId") != SESSION:
                send({"id": ident, "error": {"code": -32602, "message": "session not found"}})
                continue
            send({"id": ident, "result": {"configOptions": config_options()}})
        elif method == "session/set_config_option":
            config_id, value = params["configId"], params["value"]
            if config_id not in STATE:
                send({"id": ident, "error": {"code": -32602, "message": "unknown option"}})
                continue
            STATE[config_id] = value
            send({"id": ident, "result": {"configOptions": config_options()}})
        elif method == "session/prompt":
            text = prompt_text(params)
            if text == "permission-probe":
                cases = [
                    ("call_mcp_tool", "execute", "MCP Tool memory_search",
                     {"ServerName": "ataraxia", "ToolName": "memory_search", "Arguments": {"query": "probe"}}),
                    ("mcp_ataraxia_code_graph", "other", "Run mcp_ataraxia_code_graph", {"query": "probe"}),
                    (None, "other", "Run mcp_ataraxia_code_graph", {"query": "probe"}),
                    ("memory_search", "other", "MCP Tool memory_search",
                     {"serverName": "ataraxia", "toolName": "memory_search", "arguments": {}}),
                    (None, "other", "MCP Tool memory_search", {"query": "probe"}),
                    ("run_command", "execute", "printf probe", {"CommandLine": "printf probe"}),
                    ("run_command", "execute", "gh pr create",
                     {"CommandLine": "gh pr create", "BypassSandbox": True}),
                ]
                for index, (name, kind, title, args) in enumerate(cases):
                    tool_call = {"toolCallId": str(index), "kind": kind, "title": title, "rawInput": args}
                    if name is not None:
                        tool_call["name"] = name
                    send({"id": 500 + index, "method": "session/request_permission",
                          "params": {"sessionId": SESSION, "toolCall": tool_call,
                              "options": [{"optionId": "allow", "kind": "allow_once"},
                                          {"optionId": "deny", "kind": "reject_once"}]}})
                    response = json.loads(next(sys.stdin))
                    say(response["result"]["outcome"]["optionId"] + "\n")
            elif "state" in text:
                say("model=%s thinking=%s mode=%s" % (
                    STATE["model"], STATE["thought_level"], STATE["mode"]))
            elif "mcp" in text:
                say("mcp=%s" % ",".join(STATE["mcp"]))
            elif "env" in text:
                say("updater_off=%s" % str(os.environ.get("AGY_CLI_DISABLE_AUTO_UPDATE") == "true").lower())
            else:
                say("pong")
            send({"method": "session/update", "params": {"sessionId": SESSION, "update": {
                "sessionUpdate": "usage_update", "used": 16489, "size": 1048576}}})
            send({"id": ident, "result": {"stopReason": "end_turn"}})
        elif ident is not None and method:
            send({"id": ident, "result": {}})


main()
