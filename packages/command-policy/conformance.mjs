// Run the release artifact through parallax7's guest ABI. Commands are data only.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const wasm = await WebAssembly.compile(await readFile(new URL(
  "./target/wasm32-unknown-unknown/release/command_policy.wasm", import.meta.url,
)));
const encode = (value) => Buffer.from(JSON.stringify(value));

function guest(rules) {
  const config = encode(rules);
  const { exports: api } = new WebAssembly.Instance(wasm, {
    parallax: {
      config_len: () => config.length,
      config_read: (ptr) => new Uint8Array(api.memory.buffer, ptr, config.length).set(config),
    },
  });
  assert.equal(api.contract_version(), 1);
  return (input) => {
    const data = encode(input);
    const ptr = api.alloc(data.length);
    new Uint8Array(api.memory.buffer, ptr, data.length).set(data);
    const call = { onMessage: api.on_message, onResponseBody: api.on_response_body, onStreamEnd: api.on_stream_end }[input.hook];
    const result = BigInt.asUintN(64, call(ptr, data.length));
    return JSON.parse(Buffer.from(api.memory.buffer, Number(result >> 32n), Number(result & 0xffffffffn)));
  };
}

const check = guest(["fixture inspect *", "fixture version"]);
const defaults = guest([]);
const message = (data, framing = "sse", state = "") => ({
  hook: "onMessage", state, message: { direction: "response", framing, data: { text: JSON.stringify(data) } },
});
const body = (text) => ({ hook: "onResponseBody", response: { body: { text } } });
const anthropic = (command) => ({ type: "tool_use", name: "Bash", input: { command } });
const responses = (cmd) => ({ type: "function_call", name: "exec_command", arguments: JSON.stringify({ cmd }) });
const chat = (command) => ({ choices: [{ message: { tool_calls: [{ function: {
  name: "bash", arguments: JSON.stringify({ command }),
} }] } }] });
const gemini = (CommandLine) => ({ response: { candidates: [{ content: { parts: [
  { functionCall: { name: "run_command", args: { CommandLine } } },
] } }] } });

function cursor(command, tag) {
  function field(id, bytes) {
    assert(bytes.length < 128);
    return Buffer.concat([Buffer.from([id, bytes.length]), bytes]);
  }
  const data = field(18, field(tag, field(10, Buffer.from(command))));
  return { hook: "onMessage", message: { framing: "connect", data: { base64: data.toString("base64") } } };
}

let allowed = 0, denied = 0;
const failures = new Map();
function expect(input, ok, group, invoke = check) {
  const { op } = invoke(input);
  const expected = ok ? "continue" : input.hook === "onMessage" ? "abort" : "respond";
  if (ok) allowed++;
  else denied++;
  if (op !== expected) {
    const key = group + " expected " + expected + ", got " + op;
    failures.set(key, (failures.get(key) ?? 0) + 1);
  }
}

const good = ["pwd", "whoami", "git status", "git diff --stat", "cat README", "head -n 1",
  "rg text src", "ls -la", "fixture inspect x", "fixture version"];
const bad = ["unlisted", "git unknown", "fixture inspecting", "fixture version extra",
  "fixture 'inspect x'", "cat ../outside", "git diff --output=fixture", "rg --pre=fixture x",
  "cat .env", "fixture", "./fixture inspect", "whoami extra"];
const separators = [" && ", " || ", " | ", "; ", "\n"];
const transports = [
  (cmd) => message(anthropic(cmd)),
  (cmd) => message(responses(cmd), "websocket"),
  (cmd) => body(JSON.stringify(chat(cmd))),
  (cmd) => message(gemini(cmd)),
  (cmd) => cursor(cmd, 18),
  (cmd) => cursor(cmd, 114),
];
for (const left of good) {
  for (const middle of [...good, ...bad]) {
    for (const right of good) {
      for (const a of separators) {
        for (const b of separators) {
          const cmd = left + a + middle + b + right;
          for (const wrap of transports) expect(wrap(cmd), good.includes(middle), "compound");
        }
      }
    }
  }
}
for (const cmd of [...good, ...bad]) {
  for (const wrap of transports) {
    expect(wrap(cmd), good.includes(cmd) && !cmd.startsWith("fixture "), "rule isolation", defaults);
    expect(wrap(cmd), good.includes(cmd), "single");
  }
}

for (const [name, cmd] of [
  ["incomplete pipeline", "pwd |"], ["missing operand", "pwd &&"], ["empty stage", "pwd ;; ls"],
  ["path expansion", "cat [ab]"], ["control character", "ls \u0007"], ["path flag", "grep -f../fixture x"],
  ["sensitive path", "cat .SSH/config"], ["quoted rule text", "'git status *'"],
  ["background", "pwd &"], ["redirect", "pwd > fixture"], ["nested", "sh -c 'unlisted'"],
]) {
  for (const wrap of transports) expect(wrap(cmd), false, name);
}

for (const [name, input] of [
  ["ambiguous arguments", { ...anthropic("unlisted"), args: { command: "pwd" } }],
  ["environment", { ...anthropic("pwd"), input: { command: "pwd", env: { FLAG: "fixture" } } }],
  ["unsupported shell", { ...anthropic("pwd"), name: "PowerShell" }],
  ["multiple tools", [anthropic("pwd"), anthropic("unlisted")]],
  ["missing input", { type: "tool_use", name: "Bash" }],
  ["multiple commands", { ...anthropic("pwd"), input: { command: "pwd", cmd: "whoami" } }],
]) expect(message(input), false, name);
expect(body('{"name":"Bash","input":{"command":"unlisted","command":"pwd"}}'), false, "duplicate keys");
expect(body('{"name":"Bash","input":{"command":"pwd"}}'), true, "normal body");
expect({ hook: "onResponseBody", response: { body: { base64: "?" } } }, false, "bad encoding");

for (const name of ["Bash", "Shell", "RunShellCommand", "run_shell_command", "shell_command",
  "exec_command", "functions.exec_command", "execute", "run_command", "terminal", "execute_command"]) {
  for (const key of ["command", "cmd", "script", "command_line", "CommandLine", "commandLine"]) {
    for (const cmd of ["unlisted", "pwd", "ls && unlisted"]) {
      const data = { type: "tool_use", name, input: { [key]: cmd } };
      expect(message(data), cmd === "pwd", "tool fields");
      expect(body(JSON.stringify(data)), cmd === "pwd", "tool fields");
    }
  }
}
for (const command of ["pwd", "unlisted"]) {
  const packet = Buffer.from(cursor(command, 18).message.data.base64, "base64");
  for (let n = 0; n < packet.length; n++) {
    const data = { base64: packet.subarray(0, n).toString("base64") };
    expect({ hook: "onMessage", message: { framing: "connect", data } }, false, "truncated protobuf");
  }
  const data = { base64: Buffer.concat([packet, packet]).toString("base64") };
  expect({ hook: "onMessage", message: { framing: "connect", data } }, false, "ambiguous protobuf");
}
const oversized = "cat " + "a".repeat(65536);
expect(message(anthropic(oversized)), false, "oversized");
expect(message({ type: "text", text: "unlisted" }), true, "prose");
expect(message({ type: "tool_use", name: "Read", input: { path: "README" } }), true, "unrelated tool");
expect(message({ type: "tool_use", name: "write_stdin", input: { chars: "fixture" } }), false, "interactive");
expect({hook:"onMessage", message:{framing:"sse",data:{text:"{",base64:"AA=="}}},false,"mixed encodings");

let streams = 0;
function verifyStream(frames, accepted, group, framing = "sse") {
  streams++;
  let state = "";
  const sent = [];
  for (const [index, frame] of frames.entries()) {
    const input = message(frame, framing, state);
    sent.push(input.message);
    const out = check(input);
    if (out.op === "abort") {
      assert(!accepted, group);
      for (const item of out.messages ?? []) assert.equal(item.sse.event, "error");
      return;
    }
    if (accepted && index === frames.length - 1) {
      assert.equal(out.op, "emit", group);
      assert.equal(out.state, "");
      assert.deepEqual(out.messages, sent);
      return;
    }
    if (out.op !== "drop") {
      failures.set(group, (failures.get(group) ?? 0) + 1);
      return;
    }
    assert.equal(typeof out.state, "string");
    state = out.state;
  }
  assert(!accepted, group);
  if (frames.length && check({ hook: "onStreamEnd", state, message: { framing } }).op !== "abort") {
    failures.set(group, (failures.get(group) ?? 0) + 1);
  }
}

const start = (index) => ({ type: "content_block_start", index, content_block: { type: "tool_use", name: "Bash", input: {} } });
const delta = (index, partial_json) => ({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json } });
const stop = (index) => ({ type: "content_block_stop", index });
const item = (type, args, id = "x") => ({
  type: "response.output_item." + type, output_index: 1, item: { type: "function_call", name: "exec_command", id, arguments: args },
});
const argument = (text, id = "x") => ({
  type: "response.function_call_arguments.delta", output_index: 1, item_id: id, delta: text,
});
const chunk = (fn) => ({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: fn }] } }] });
const end = { choices: [{ index: 0, finish_reason: "tool_calls", delta: {} }] };
const permitted = JSON.stringify({ command: "pwd" });
const rejected = JSON.stringify({ command: "unlisted" });
for (const command of [...good, ...bad, "cat résumé", "ls && unlisted", "pwd && whoami"]) {
  const ok = good.includes(command) || command === "cat résumé" || command === "pwd && whoami";
  const args = JSON.stringify({ command });
  for (let i = 0; i <= args.length; i++) {
    const [a, b] = [args.slice(0, i), args.slice(i)];
    verifyStream([start(0), delta(0, a), delta(0, b), stop(0)], ok, "anthropic");
    verifyStream([item("added", ""), argument(a), argument(b), item("done", args)], ok, "responses", "websocket");
    verifyStream([chunk({ name: "ba", arguments: a }), chunk({ name: "sh", arguments: b }), end], ok, "chat");
    for (const other of [permitted, rejected]) {
      verifyStream([start(1), start(0), delta(0, a), delta(1, other), stop(1), delta(0, b), stop(0)],
        ok && other === permitted, "interleaved");
    }
  }
}
verifyStream([start(0), delta(0, rejected), start(0), delta(0, permitted), stop(0)], false, "duplicate block");
verifyStream([item("added", ""), argument(permitted, "y"), item("done", permitted)], false, "inconsistent id");
verifyStream([item("added", ""), argument(permitted), item("done", JSON.stringify({ command: "ls" }))], false, "inconsistent final");
verifyStream([start(0), delta(0, permitted), ...Array(61).fill({ type: "ping" }), stop(0)], true, "64 events");
verifyStream([start(0), delta(0, permitted), ...Array(62).fill({ type: "ping" }), stop(0)], false, "65 events");
verifyStream([chunk({ name: "bash", arguments: rejected }), { choices: [{ delta: {}, finish_reason: "length" }] }], false, "truncated chat");
{
  verifyStream([start(0), delta(0, rejected)], false, "truncated block");
  verifyStream([item("added", ""), argument(permitted)], false, "truncated responses");
}
console.log({ allowed, denied, streams, failures: Object.fromEntries(failures) });
assert.equal(failures.size, 0);
