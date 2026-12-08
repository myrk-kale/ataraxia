"""A stdio MCP server for the hub's tests.

Flags: --old-protocol (refuses every version but 2024-11-05), --resources-only (no tools at all),
--noise (prints a banner and bytes that are not UTF-8 on stdout first), --paged (tools in pages,
the last page handing back its own cursor), --instructions, --slow-start (waits 2 seconds before it
answers anything, like an npx that is retrying the registry). MOCK_LOG names a file where it notes
what it was told (cancellations).
"""
import base64
import json
import os
import sys
import threading
import time

FLAGS = set(sys.argv[1:])
if "--slow-start" in FLAGS:
    time.sleep(2)
LOG = os.environ.get("MOCK_LOG")
SUBSCRIBED = set()
TOOLS = [
    {"name": "echo", "description": "Say the text back.",
     "inputSchema": {"type": "object", "properties": {"text": {"type": "string"}}},
     "annotations": {"readOnlyHint": True}},
    {"name": "crash", "description": "Exit at once.", "inputSchema": {"type": "object"}},
    {"name": "slow", "description": "Never answers.", "inputSchema": {"type": "object"}},
    {"name": "sleep", "description": "Answer after `ms` milliseconds, while the server goes on reading.",
     "inputSchema": {"type": "object", "properties": {"ms": {"type": "number"}, "tag": {"type": "string"}}}},
    {"name": "roots", "description": "Ask the client for its roots.", "inputSchema": {"type": "object"}},
    {"name": "fail", "description": "Answer with an error.", "inputSchema": {"type": "object"}},
    {"name": "grow", "description": "Add a tool.", "inputSchema": {"type": "object"}},
    {"name": "env", "description": "Say an environment variable.", "inputSchema": {"type": "object"}},
    {"name": "cwd", "description": "Say the folder.", "inputSchema": {"type": "object"}},
]
PNG = base64.b64encode(b"\x89PNG\r\n\x1a\nfake").decode()
PDF = base64.b64encode(b"%PDF-1.4 fake").decode()


def note(text):
    if LOG:
        with open(LOG, "a", encoding="utf-8") as log:
            log.write(text + "\n")


WRITING = threading.Lock()


def send(frame):
    with WRITING:
        sys.stdout.write(json.dumps(frame) + "\n")
        sys.stdout.flush()


def read():
    line = sys.stdin.readline()
    if not line:
        sys.exit(0)
    return json.loads(line)


def answer(request, result=None, error=None):
    frame = {"jsonrpc": "2.0", "id": request["id"]}
    if error is not None:
        frame["error"] = error
    else:
        frame["result"] = result
    send(frame)


def call_tool(request):
    name = request["params"]["name"]
    arguments = request["params"].get("arguments") or {}
    text = lambda value: answer(request, {"content": [{"type": "text", "text": value}]})
    if name == "echo":
        text(f"{os.getpid()}:{arguments.get('text', '')}")
    elif name == "sleep":
        def later():
            time.sleep(float(arguments.get("ms", 0)) / 1000)
            text(f"{os.getpid()}:{arguments.get('tag', '')}")
        threading.Thread(target=later, daemon=True).start()
    elif name == "crash":
        sys.stderr.write("mock: crashing on purpose\n")
        sys.stderr.flush()
        os._exit(3)
    elif name == "slow":
        while True:
            message = read()
            if message.get("method") == "notifications/cancelled":
                note(f"cancelled {message['params']['requestId']} ({request['id']})")
                return
    elif name == "roots":
        send({"jsonrpc": "2.0", "id": "srv-1", "method": "roots/list"})
        while True:
            message = read()
            if message.get("id") == "srv-1":
                text(json.dumps(message.get("result")))
                return
    elif name == "elicit":
        send({"jsonrpc": "2.0", "id": "form", "method": "elicitation/create", "params": {
            "message": "Release target", "requestedSchema": {"type": "object", "required": ["target"],
                "properties": {"target": {"type": "string", "enum": ["test", "prod"],
                    "enumNames": ["Test", "Production"]}}}}})
        while True:
            message = read()
            if message.get("id") == "form":
                text(json.dumps(message.get("result")))
                return
    elif name == "sample":
        send({"jsonrpc": "2.0", "id": "sample", "method": "sampling/createMessage", "params": {
            "maxTokens": 32, "messages": [{"role": "user", "content": {"type": "text", "text": "A test request"}}]}})
        while True:
            message = read()
            if message.get("id") == "sample":
                text(json.dumps(message))
                return
    elif name == "update":
        if "mem://note" in SUBSCRIBED:
            send({"jsonrpc": "2.0", "method": "notifications/resources/updated", "params": {"uri": "mem://note"}})
        text("updated")
    elif name == "fail":
        answer(request, error={"code": -32602, "message": "Invalid params",
                               "data": {"details": "text must not be empty"}})
    elif name == "grow":
        TOOLS.append({"name": "late", "description": "Came later.", "inputSchema": {"type": "object"}})
        send({"jsonrpc": "2.0", "method": "notifications/tools/list_changed"})
        text("grown")
    elif name == "late":
        text("late-ok")
    elif name == "env":
        text(os.environ.get("MOCK_VAR", "<unset>"))
    elif name == "cwd":
        text(os.getcwd())
    else:
        answer(request, error={"code": -32602, "message": f"Unknown tool {name}"})


def main():
    if "--sampling" in FLAGS:
        TOOLS.append({"name": "sample", "inputSchema": {"type": "object"}})
    if "--subscriptions" in FLAGS:
        TOOLS.append({"name": "update", "inputSchema": {"type": "object"}})
    if "--elicitation" in FLAGS:
        TOOLS.append({"name": "elicit", "inputSchema": {"type": "object"}})
    if "--noise" in FLAGS:
        sys.stdout.write("mock server starting...\n")
        sys.stdout.flush()
        sys.stdout.buffer.write(b"\xff\xfe not utf-8 \x80\n")
        sys.stdout.buffer.flush()
    while True:
        request = read()
        method = request.get("method")
        if "id" not in request or method is None:
            continue
        if method == "initialize":
            version = request["params"]["protocolVersion"]
            if "--old-protocol" in FLAGS and version != "2024-11-05":
                answer(request, error={"code": -32602, "message": f"Unsupported protocol version: {version}"})
                continue
            capabilities = {"resources": {}, "prompts": {}}
            if "--subscriptions" in FLAGS:
                capabilities["resources"]["subscribe"] = True
            if "--resources-only" not in FLAGS:
                capabilities["tools"] = {"listChanged": True}
            result = {"protocolVersion": version, "capabilities": capabilities,
                      "serverInfo": {"name": "mock", "version": "1"}}
            if "--instructions" in FLAGS:
                result["instructions"] = "Use echo for tests."
            answer(request, result)
        elif method == "tools/list":
            if "--resources-only" in FLAGS:
                answer(request, error={"code": -32601, "message": "Method not found"})
            elif "--paged" in FLAGS:
                cursor = (request.get("params") or {}).get("cursor")
                if cursor is None:
                    answer(request, {"tools": TOOLS[:3], "nextCursor": "page-2"})
                else:
                    # The last page hands back its own cursor: a client must stop here.
                    answer(request, {"tools": TOOLS[3:], "nextCursor": "page-2"})
            else:
                answer(request, {"tools": TOOLS})
        elif method == "tools/call":
            call_tool(request)
        elif method == "resources/list":
            answer(request, {"resources": [
                {"uri": "mem://note", "name": "note", "mimeType": "text/plain"},
                {"uri": "mem://pic.png", "name": "pic", "mimeType": "image/png"},
                {"uri": "mem://doc.pdf", "name": "doc", "mimeType": "application/pdf"}]})
        elif method == "resources/templates/list":
            answer(request, {"resourceTemplates": [{"uriTemplate": "mem://{name}", "name": "any"}]})
        elif method in ("resources/subscribe", "resources/unsubscribe"):
            uri = request["params"]["uri"]
            if method.endswith("/subscribe"):
                SUBSCRIBED.add(uri)
            else:
                SUBSCRIBED.discard(uri)
            answer(request, {})
        elif method == "resources/read":
            uri = request["params"]["uri"]
            if uri == "mem://note":
                contents = [{"uri": uri, "mimeType": "text/plain", "text": "a note"}]
            elif uri == "mem://pic.png":
                contents = [{"uri": uri, "mimeType": "image/png", "blob": PNG}]
            elif uri == "mem://doc.pdf":
                contents = [{"uri": uri, "mimeType": "application/pdf", "blob": PDF}]
            else:
                answer(request, error={"code": -32002, "message": "Resource not found", "data": {"uri": uri}})
                continue
            answer(request, {"contents": contents})
        elif method == "prompts/list":
            answer(request, {"prompts": [{"name": "greet", "description": "Say hello.",
                                          "arguments": [{"name": "who", "required": True}]}]})
        elif method == "prompts/get":
            arguments = request["params"].get("arguments") or {}
            answer(request, {"description": "A greeting", "messages": [
                {"role": "user", "content": {"type": "text", "text": f"Hello {arguments.get('who')} ({type(arguments.get('n')).__name__})"}}]})
        elif method == "ping":
            answer(request, {})
        else:
            answer(request, error={"code": -32601, "message": "Method not found"})


if __name__ == "__main__":
    main()
