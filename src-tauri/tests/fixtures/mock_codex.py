#!/usr/bin/env python3
"""Stand-in for `codex app-server` (JSON-RPC lines without the `jsonrpc` member).

Frame shapes follow Codex's app-server protocol: thread/start, turn/start, `item/*` and
`turn/*` notifications, and string-id server requests for approvals. The first word of the
prompt selects the scenario: tool | spawn | spawnfirst | spawnquiet | hang | crash | anything else.
"""
import json
import os
import sys
import time

THREAD = "thr_mock"
CHILD = "thr_child"
TURN = "turn_mock"
COMPACT_TURN = "turn_compact"


def send(frame):
    sys.stdout.write(json.dumps(frame) + "\n")
    sys.stdout.flush()


def notify(method, **params):
    send({"method": method, "params": {"threadId": THREAD, **params}})


def read_frame():
    line = sys.stdin.readline()
    if not line:
        sys.exit(0)
    return json.loads(line)


def wait_for(predicate):
    while True:
        frame = read_frame()
        if predicate(frame):
            return frame


def start_turn():
    notify("turn/started", turn={"id": TURN, "status": "inProgress"})


def complete(status="completed"):
    notify("turn/completed", turn={"id": TURN, "status": status})


def run_plain():
    start_turn()
    notify("item/started", turnId=TURN, item={"type": "agentMessage", "id": "msg1", "text": ""})
    for part in ("Hello", " world"):
        notify("item/agentMessage/delta", turnId=TURN, itemId="msg1", delta=part)
    notify("item/completed", turnId=TURN,
           item={"type": "agentMessage", "id": "msg1", "text": "Hello world"})
    complete()


def run_echo(items):
    """Says what it was given, so a test can see how the message reached the agent."""
    start_turn()
    said = json.dumps(items, sort_keys=True)
    notify("item/started", turnId=TURN, item={"type": "agentMessage", "id": "msg1", "text": ""})
    notify("item/agentMessage/delta", turnId=TURN, itemId="msg1", delta=said)
    notify("item/completed", turnId=TURN, item={"type": "agentMessage", "id": "msg1", "text": said})
    complete()


def run_tool():
    start_turn()
    item = {"type": "commandExecution", "id": "cmd1", "command": "touch probe.txt",
            "cwd": "/work", "status": "inProgress", "aggregatedOutput": None}
    notify("item/started", turnId=TURN, item=item)
    send({"id": "appr-1", "method": "item/commandExecution/requestApproval", "params": {
        "threadId": THREAD, "turnId": TURN, "itemId": "cmd1", "command": "touch probe.txt",
        "reason": "needs to write", "availableDecisions": ["accept", "decline", "cancel"]}})
    answer = wait_for(lambda f: f.get("id") == "appr-1" and "method" not in f)
    if answer["result"]["decision"] == "accept":
        notify("item/completed", turnId=TURN,
               item={**item, "status": "completed", "aggregatedOutput": "created", "exitCode": 0})
        notify("item/agentMessage/delta", turnId=TURN, itemId="msg1", delta="All done.")
    else:
        notify("item/completed", turnId=TURN, item={**item, "status": "declined"})
    complete()


def run_mcp_call():
    """Asks to approve a call to an MCP tool the way Codex 0.167 does: an elicitation form."""
    start_turn()
    send({"id": "elic-1", "method": "mcpServer/elicitation/request", "params": {
        "threadId": THREAD, "turnId": TURN, "serverName": "ataraxia-mcp", "mode": "form",
        "message": "Approve app tool call?",
        "requestedSchema": {"type": "object", "properties": {
            "persist": {"type": "string", "enum": ["once", "session"], "default": "once"}}}}})
    answer = wait_for(lambda f: f.get("id") == "elic-1" and "method" not in f)
    result = answer["result"]
    said = result["action"] + ":" + json.dumps(result.get("content"), sort_keys=True)
    notify("item/agentMessage/delta", turnId=TURN, itemId="msg1", delta=said)
    complete()


def child_notify(method, **params):
    send({"method": method, "params": {"threadId": CHILD, **params}})


def collab_item(status, agent_status):
    return {"type": "collabAgentToolCall", "id": "collab1", "tool": "spawnAgent",
            "status": status, "senderThreadId": THREAD, "receiverThreadIds": [CHILD],
            "prompt": "Review the diff\nlook closely", "model": None, "reasoningEffort": None,
            "agentsStates": {CHILD: {"status": agent_status, "message": None}}}


def child_thread():
    return {"id": CHILD, "agentNickname": "Reviewer", "agentRole": "reviewer", "turns": []}


def run_spawn():
    """The subagent's thread streams on the same connection."""
    start_turn()
    notify("item/started", turnId=TURN, item=collab_item("inProgress", "pendingInit"))
    notify("item/completed", turnId=TURN, item=collab_item("completed", "running"))
    send({"method": "thread/started", "params": {"thread": child_thread()}})
    child_notify("turn/started", turn={"id": "child_turn", "status": "inProgress"})
    child_notify("item/agentMessage/delta", turnId="child_turn", itemId="cm1", delta="Looks ")
    child_notify("item/agentMessage/delta", turnId="child_turn", itemId="cm1", delta="fine.")
    cmd = {"type": "commandExecution", "id": "ccmd1", "command": "git diff", "cwd": "/work",
           "status": "inProgress", "aggregatedOutput": None}
    child_notify("item/started", turnId="child_turn", item=cmd)
    child_notify("item/completed", turnId="child_turn",
                 item={**cmd, "status": "completed", "aggregatedOutput": "diff --git", "exitCode": 0})
    child_notify("turn/completed", turn={"id": "child_turn", "status": "completed"})
    notify("item/agentMessage/delta", turnId=TURN, itemId="msg1", delta="Reviewed.")
    complete()


def run_spawnfirst():
    """The child's events arrive before anything names it; only thread/read knows its name."""
    start_turn()
    child_notify("turn/started", turn={"id": "child_turn", "status": "inProgress"})
    child_notify("item/agentMessage/delta", turnId="child_turn", itemId="cm1", delta="Working.")
    time.sleep(0.3)  # lets the name lookup finish before the turn ends
    child_notify("turn/completed", turn={"id": "child_turn", "status": "completed"})
    notify("item/agentMessage/delta", turnId=TURN, itemId="msg1", delta="Done.")
    complete()


def run_spawnquiet():
    """No child events stream; the subagent has to be read back with thread/read."""
    start_turn()
    notify("item/completed", turnId=TURN, item=collab_item("completed", "completed"))
    notify("item/agentMessage/delta", turnId=TURN, itemId="msg1", delta="Delegated.")
    complete()


def run_hang():
    start_turn()
    notify("item/agentMessage/delta", turnId=TURN, itemId="msg1", delta="Working")
    interrupt = wait_for(lambda f: f.get("method") == "turn/interrupt")
    assert interrupt["params"]["turnId"] == TURN
    send({"id": interrupt["id"], "result": {}})
    complete("interrupted")


def run_compact(frame):
    send({"id": frame["id"], "result": {}})
    notify("turn/started", turn={"id": COMPACT_TURN, "status": "inProgress"})
    interrupt = wait_for(lambda f: f.get("method") == "turn/interrupt")
    assert interrupt["params"]["turnId"] == COMPACT_TURN
    send({"id": interrupt["id"], "result": {}})
    notify("turn/completed", turn={"id": COMPACT_TURN, "status": "interrupted"})


def main():
    child_loaded = False
    experimental_api = False
    while True:
        frame = read_frame()
        method = frame.get("method")
        if method is None:
            continue
        if method in ("thread/start", "thread/resume"):
            params = frame["params"]
            reviewer = os.getenv("ATARAXIA_CODEX_APPROVALS_REVIEWER", "auto_review").strip()
            assert params.get("approvalsReviewer") == (reviewer or None)
            if not experimental_api:
                send({"id": frame["id"], "error": {
                    "code": -32600,
                    "message": "askForApproval.granular requires experimentalApi capability"}})
                continue
            assert params["approvalPolicy"] == {"granular": {
                "sandbox_approval": False, "rules": False, "request_permissions": False,
                "skill_approval": False, "mcp_elicitations": True,
            }}
        if method == "initialize":
            experimental_api = (frame["params"].get("capabilities") or {}).get("experimentalApi", False)
            send({"id": frame["id"], "result": {"userAgent": "mock-codex"}})
        elif method == "thread/start":
            send({"id": frame["id"], "result": {"thread": {"id": THREAD}, "model": "mock"}})
        elif method == "skills/list":
            send({"id": frame["id"], "result": {"data": [{"cwd": os.getcwd(), "skills": [
                {"name": "review-mock", "description": "Review things", "path": "/skills/review-mock/SKILL.md",
                 "scope": "user", "enabled": True},
                {"name": "off-mock", "description": "Disabled", "path": "/skills/off/SKILL.md",
                 "scope": "user", "enabled": False}]}]}})
        elif method == "skills/config/write":
            send({"id": frame["id"], "result": {"effectiveEnabled": frame["params"]["enabled"]}})
        elif method == "model/list":
            effort = lambda name: {"reasoningEffort": name, "description": name}
            send({"id": frame["id"], "result": {"nextCursor": None, "data": [
                {"id": "m1", "model": "gpt-mock", "displayName": "GPT Mock", "description": "",
                 "hidden": False, "isDefault": True, "defaultReasoningEffort": "medium",
                 "supportedReasoningEfforts": [effort("low"), effort("medium"), effort("high")]},
                {"id": "m2", "model": "gpt-mini", "displayName": "GPT Mini", "description": "",
                 "hidden": False, "isDefault": False, "defaultReasoningEffort": "low",
                 "supportedReasoningEfforts": [effort("low")]},
                {"id": "m3", "model": "gpt-hidden", "displayName": "Hidden", "description": "",
                 "hidden": True, "isDefault": False, "defaultReasoningEffort": "low",
                 "supportedReasoningEfforts": []}]}})
        elif method == "thread/read":
            assert frame["params"]["threadId"] == CHILD
            if not frame["params"].get("includeTurns"):
                send({"id": frame["id"], "result": {"thread": child_thread()}})
                continue
            send({"id": frame["id"], "result": {"thread": {
                "id": CHILD, "agentNickname": "Reviewer", "turns": [{"id": "ct", "items": [
                    {"type": "commandExecution", "id": "rc1", "command": "git diff", "cwd": "/work",
                     "status": "completed", "aggregatedOutput": "diff --git", "exitCode": 0},
                    {"type": "agentMessage", "id": "rm1", "text": "All good."}]}]}}})
        elif method == "thread/resume":
            if frame["params"]["threadId"] == CHILD:
                assert frame["params"]["config"]["sandbox_workspace_write"]["network_access"] is False
                child_loaded = True
            if frame["params"]["threadId"].startswith("gone"):
                send({"id": frame["id"], "error": {"code": -32600,
                      "message": "no rollout found for thread id " + frame["params"]["threadId"]}})
                continue
            send({"id": frame["id"], "result": {"thread": {"id": frame["params"]["threadId"]}}})
        elif method == "thread/compact/start":
            run_compact(frame)
        elif method == "turn/start" and frame["params"]["threadId"] == CHILD:
            if not child_loaded:
                send({"id": frame["id"], "error": {"code": -32600, "message": "thread unloaded"}})
                continue
            text = frame["params"]["input"][0]["text"]
            send({"id": frame["id"], "result": {"turn": {"id": "child_turn_2", "status": "inProgress"}}})
            child_notify("turn/started", turn={"id": "child_turn_2", "status": "inProgress"})
            child_notify("item/agentMessage/delta", turnId="child_turn_2", itemId="cm2",
                         delta="Reply to: ")
            child_notify("item/agentMessage/delta", turnId="child_turn_2", itemId="cm2", delta=text)
            child_notify("turn/completed", turn={"id": "child_turn_2", "status": "completed"})
        elif method == "turn/start":
            send({"id": frame["id"], "result": {"turn": {"id": TURN, "status": "inProgress"}}})
            text = frame["params"]["input"][0]["text"]
            if text.startswith("limit_retry"):
                start_turn()
                notify("account/rateLimits/updated", rateLimits={"primary": {"usedPercent": 100, "windowDurationMins": 300, "resetsAt": int(time.time()) + 300}})
                notify("error", error={"message": "limit reached", "codexErrorInfo": "usageLimitExceeded"}, willRetry=True)
                interrupt = wait_for(lambda item: item.get("method") == "turn/interrupt")
                send({"id": interrupt["id"], "result": {}})
                complete("interrupted")
            elif text.startswith("limit_no_reset"):
                start_turn()
                notify("account/rateLimits/updated", rateLimits={"primary": {"usedPercent": 100, "windowDurationMins": 300}})
                notify("turn/completed", turn={"id": TURN, "status": "failed", "error": {"message": "limit reached", "codexErrorInfo": "usageLimitExceeded"}})
            elif text.startswith("limit"):
                start_turn()
                notify("account/rateLimits/updated", rateLimits={"primary": {"usedPercent": 100, "windowDurationMins": 300, "resetsAt": int(time.time()) + 300}})
                notify("turn/completed", turn={"id": TURN, "status": "failed", "error": {"message": "limit reached", "codexErrorInfo": "usageLimitExceeded"}})
            elif text.startswith("reasoning"):
                start_turn()
                notify("thread/tokenUsage/updated", turnId=TURN, tokenUsage={"last": {"totalTokens": 42000}, "modelContextWindow": 200000})
                notify("item/reasoning/summaryTextDelta", turnId=TURN, itemId="r1", summaryIndex=0, delta="Consider ")
                notify("item/reasoning/summaryTextDelta", turnId=TURN, itemId="r1", summaryIndex=0, delta="this")
                notify("item/agentMessage/delta", turnId=TURN, itemId="m1", delta="Answer")
                complete()
            elif text.startswith(("echo", "$", "/")):
                run_echo(frame["params"]["input"])
            elif text.startswith("tool"):
                run_tool()
            elif text.startswith("mcpcall"):
                run_mcp_call()
            elif text.startswith("spawnquiet"):
                run_spawnquiet()
            elif text.startswith("spawnfirst"):
                run_spawnfirst()
            elif text.startswith("spawn"):
                run_spawn()
            elif text.startswith("hang"):
                run_hang()
            elif text.startswith("crash"):
                sys.stderr.write("codex exploded\n")
                sys.stderr.flush()
                sys.exit(4)
            else:
                run_plain()


if __name__ == "__main__":
    main()
