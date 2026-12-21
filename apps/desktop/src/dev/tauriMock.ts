import type { Job, JobDraft } from "../automations/api";
// Browser-only stand-in for the Tauri IPC so the UI can be reviewed with `pnpm dev`.
// Never loaded inside the real app (main.tsx checks for __TAURI_INTERNALS__).
import { handleInsights, removeFile, searchableInsights } from "./insightsMock";
import { handleHarness } from "./harnessMock";
import { handleWorkbench } from "./workbenchMock";
import type { SearchRequest, SearchResult } from "../lib/search";

export {};

const terminals = new Map<string, { workspace: unknown; tree: unknown; tab: number }>();
const now = new Date().toISOString();
const repo = { id: "r1", root: "/Users/dev/archipelago-backend", name: "archipelago-backend", created_at: now, updated_at: now };
const worktrees = [
  // `?branch=` previews a long branch name; `?branch=none` a worktree with no branch.
  { id: "w1", repository_id: "r1", path: "/Users/dev/archipelago-backend", branch: (() => { const given = new URLSearchParams(window.location.search).get("branch"); return given === "none" ? null : (given ?? "feature/course-mask"); })(), head: "d76d97b4", created_at: now, updated_at: now },
  { id: "w2", repository_id: "r1", path: "/Users/dev/archipelago-backend", branch: "main", head: "a1b2c3d4", created_at: now, updated_at: now },
  { id: "w3", repository_id: "r2", path: "/Users/dev/ataraxia-ui", branch: "main", head: "9f8e7d6c", created_at: now, updated_at: now },
];
const session = { id: "s1", repository_id: "r1", worktree_id: "w1", provider: "claude", title: "Add caching and tests", status: "ready", model: null as string | null, effort: null as string | null, agent: null as string | null, created_at: now, updated_at: now, last_opened_at: now };

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

// s2 to s4 are the workers of the run s1 manages (see multitask_roster), each in a different state.
const sessions = [
  session,
  { ...session, id: "s2", worktree_id: "w1", title: "Redis cache", status: "working", updated_at: minutesAgo(1) },
  { ...session, id: "s3", worktree_id: "w2", title: "Service tests", status: "waiting-permission", updated_at: minutesAgo(7) },
  { ...session, id: "s4", worktree_id: "w2", title: "API docs", updated_at: minutesAgo(26) },
];

// The developer's tasks, kept in memory for the browser preview.
const devTasks: { number: number; title: string; notes: string; status: string; created_at: string; updated_at: string }[] = [
  { number: 2, title: "Retry failed uploads", notes: "The uploader gives up after one failure.", status: "ready", created_at: now, updated_at: now },
  { number: 1, title: "Rename the dispatcher", notes: "", status: "draft", created_at: now, updated_at: now },
];

// What the agents remember, kept in memory for the browser preview.
type DevMemory = { id: string; kind: string; workspaceId: string | null; title: string; body: string; tags: string[]; source: string; author: string; expiresAt: string | null; createdAt: string; updatedAt: string };
type DevMemoryLink = { fromId: string; toId: string; relation: string; createdAt: string };
let memoryEnabled = true;
type DevContext = { kind: string; workspaceId: string | null; body: string; version: number; updatedAt: string; updatedBy: string };
const devContext: DevContext[] = [
  { kind: "user", workspaceId: null, body: "Prefers short answers and Portuguese.", version: 1, updatedAt: "2026-12-01T10:00:00Z", updatedBy: "agent" },
];
const contextOf = (kind: string, workspaceId: string | null): DevContext[] =>
  devContext.filter((item) => item.kind === kind && (kind === "user" || item.workspaceId === workspaceId)).sort((a, b) => b.version - a.version);
const contextView = (kind: string, workspaceId: string | null) => {
  const [head, ...history] = contextOf(kind, workspaceId);
  const doc = head ?? { kind, workspaceId: kind === "user" ? null : workspaceId, body: "", version: 0, updatedAt: "", updatedBy: "agent" };
  return { ...doc, tokens: Math.ceil(doc.body.length / 3), maxTokens: kind === "user" ? 1000 : 2000, enabled: true, history };
};
const mem = (id: string, kind: string, workspaceId: string | null, title: string, body: string, tags: string[], source = "observed", author = "agent"): DevMemory =>
  ({ id, kind, workspaceId, title, body, tags, source, author, expiresAt: kind === "working" ? "2099-01-01T00:00:00Z" : null, createdAt: now, updatedAt: now });
const devMemories: DevMemory[] = [
  mem("m1", "semantic", null, "Answers in Portuguese", "The developer writes in Portuguese and wants the answers, TLDRs and questions in Portuguese too. Code and identifiers stay in English.", ["language"], "user"),
  mem("m2", "procedural", null, "Run the linter before every commit", "Run pnpm lint and pnpm typecheck before committing; CI rejects a push that fails either.", ["workflow"], "user"),
  mem("m3", "semantic", "ws1", "Tokens are hashed with SHA-256", "Tokens are random, so there is nothing to brute-force: a fast hash is enough and a slow one only costs latency.", ["auth"]),
  mem("m4", "episodic", "ws1", "Uploads failed after the 0.9 deploy", "The uploader gave up after one failure because the retry count came from an env var that was not set in production. Fixed by a default of 3.", ["uploads", "incident"]),
  mem("m5", "semantic", "ws1", "Retries default to 3", "The dispatcher retries three times with backoff unless RETRY_COUNT says otherwise.", ["uploads"]),
  mem("m6", "semantic", "ws1", "Retries default to 5", "Older note: the dispatcher retries five times.", ["uploads"], "inferred"),
  mem("m7", "working", "ws1", "Migrating the settings screen", "Three of five panels moved to the new layout; Voice and Sound are left.", ["ui"]),
  mem("m8", "procedural", "ws2", "Storybook is the source of truth for components", "Build a component in Storybook first; the screens only compose them.", ["ui"], "user"),
];
const devMemoryLinks: DevMemoryLink[] = [
  { fromId: "m4", toId: "m5", relation: "caused_by", createdAt: now },
  { fromId: "m5", toId: "m6", relation: "contradicts", createdAt: now },
  { fromId: "m5", toId: "m6", relation: "supersedes", createdAt: now },
  { fromId: "m3", toId: "m4", relation: "relates_to", createdAt: now },
  { fromId: "m2", toId: "m1", relation: "relates_to", createdAt: now },
  { fromId: "m7", toId: "m8", relation: "depends_on", createdAt: now },
];

// `?state=empty|permission|question|working|fresh` previews other UI states in the browser.
const mode = new URLSearchParams(window.location.search).get("state");

// `?workspace=multi` opens a workspace of two repositories; by default each repository is its own.
const multi = new URLSearchParams(window.location.search).get("workspace") === "multi";
// Automations (Settings > Automations): saved rules are kept here for the life of the page.
let sampleRules: unknown[] = [
  {
    id: "rule-limit", name: "Wrap up before the 5-hour limit", enabled: true, target: "working", join: "and", updatedAt: 0,
    conditions: [{ id: "c1", kind: "usage.five_hour", op: ">=", value: 90 }],
    actions: [{ type: "prompt", text: "You are near the usage limit. Finish what you are doing, commit, and write down where you stopped." }],
  },
  {
    id: "rule-context", name: "Compact a long conversation", enabled: true, target: "open", join: "or", updatedAt: 0,
    conditions: [{ id: "c2", kind: "context.percent", op: ">=", value: 80 }, { id: "c3", kind: "context.tokens", op: ">=", value: 150000 }],
    actions: [{ type: "skill", name: "compact", args: "" }],
  },
  {
    id: "rule-night", name: "Hand off when the day ends", enabled: false, target: "all", join: "and", updatedAt: 0,
    conditions: [{ id: "c4", kind: "time.of_day", op: ">=", value: 1080 }, { id: "c5", kind: "agent.idle_for", op: ">=", value: 30 }],
    actions: [{ type: "handoff" }],
  },
];

const workspaces = [
  { id: "ws1", name: "archipelago-backend", repository_ids: ["r1"], created_at: now, updated_at: now },
  { id: "ws2", name: "ataraxia-ui", repository_ids: ["r2"], created_at: now, updated_at: now },
  ...(multi ? [{ id: "ws3", name: "acme", repository_ids: ["r1", "r2"], created_at: now, updated_at: now }] : []),
];
const snapshot: { selected_worktree_id: string | null; [key: string]: unknown; sessions: typeof sessions; repositories: Array<typeof repo>; selected_workspace_id: string | null; selected_repository_id: string | null; workspaces: typeof workspaces; worktrees: typeof worktrees; selected_session_id: string | null } = {
  repositories: [repo, { ...repo, id: "r2", root: "/Users/dev/ataraxia-ui", name: "ataraxia-ui" }],
  workspaces,
  selected_workspace_id: multi ? "ws3" : "ws1",
  selected_repository_id: "r1",
  worktrees,
  selected_worktree_id: "w1",
  sessions,
  selected_session_id: mode === "empty" ? null : "s1",
};
if (mode === "empty") {
  snapshot.sessions = [];
}

// Every answer is a fresh copy, as it is over IPC: React must see a new object to redraw.
const view = () => JSON.parse(JSON.stringify(snapshot)) as typeof snapshot;

const chat: { items: unknown[]; subagents: unknown[]; restoredCount: number; status: string; pendingPermission: unknown } = {
  subagents: [],
  items: [
    { kind: "message", id: "m1", role: "user", text: "Implement asynchronous document generation. Keep the API consistent and add regression tests.", turnId: "t1" },
    { kind: "message", id: "m2", role: "assistant", text: "I'll make generation asynchronous.\n\n- `POST /documents` now returns **202 Accepted**\n- a worker persists progress\n\n```python\nasync def dispatch(job_id: int) -> None:\n    await worker.enqueue(job_id)\n```", turnId: "t1" },
    { kind: "tool", callId: "c1", turnId: "t1", name: "Bash", input: JSON.stringify({ command: "pytest tests/documents -q" }), output: "18 passed in 2.41s", status: "done" },
    { kind: "tool", callId: "c2", turnId: "t1", name: "Edit", input: JSON.stringify({ file_path: "src/studio/documents/repositories.py", old_string: "return result.scalar()", new_string: "return result.scalar_one_or_none()" }), output: "ok", status: "done" },
    { kind: "message", id: "m4", role: "assistant", text: "How the pieces fit:\n\n| Part | Role | Status |\n| --- | --- | --- |\n| API | accepts the request | done |\n| Worker | persists progress | done |\n| Poller | reads the status | todo |\n\n```mermaid\nflowchart LR\n  A[Client] -->|POST /documents| B(API)\n  B --> C{Queue}\n  C --> D[Worker]\n  D --> E[(Database)]\n```\n\nAnd one that is not a diagram:\n\n```mermaid\nthis is not mermaid\n```", turnId: "t1" },
    { kind: "message", id: "m3", role: "assistant", text: "Implemented asynchronous generation. The request now returns 202 Accepted and the worker persists progress. I updated the repository and added tests.", turnId: "t1" },
  ],
  restoredCount: mode === "restored" ? 2 : 0,
  status: mode === "permission" || mode === "question" ? "waiting-permission" : mode === "working" ? "working" : "ready",
  pendingPermission:
    mode === "permission"
      ? { requestId: "p1", turnId: "t1", toolName: "Bash", detail: "Allow running pytest tests/documents -q in the selected worktree?" }
      : mode === "question"
        ? {
            requestId: "p2",
            turnId: "t1",
            toolName: "AskUserQuestion",
            detail: "Claude has a question for you",
            questions: [
              {
                question: "Which approach do you want?",
                header: "Approach",
                multiSelect: false,
                options: [
                  { label: "Real resume", description: "The agent keeps its context." },
                  { label: "Hide the notice", description: "Only the screen changes." },
                ],
              },
            ],
          }
        : null,
};
if (mode === "fresh") {
  chat.items = [];
}
// `?state=diagrams` is one reply with a diagram of each kind: flowcharts that are drawn as text,
// and others that go to the Mermaid library.
if (mode === "diagrams") {
  const fence = (body: string) => "```mermaid\n" + body + "\n```";
  chat.items = [
    { kind: "message", id: "d0", role: "user", text: "Draw the architecture.", turnId: "t0" },
    {
      kind: "message",
      id: "d1",
      role: "assistant",
      turnId: "t0",
      text: [
        "A pipeline:",
        fence("flowchart LR\n  C[Client] --> G[API Gateway]\n  G --> Q[Queue]\n  Q --> W[Worker]\n  W --> D[(Database)]"),
        "A decision with labelled links, top down:",
        fence("flowchart TD\n  S([Start]) --> Q{Valid?}\n  Q -->|yes| P[Process]\n  Q -->|no| E[Reject]\n  P --> F([Done])\n  E --> F"),
        "A fan-out with a link that skips a stage, and a retry that loops back:",
        fence("flowchart LR\n  I[Incoming] --> V[Validate]\n  V --> R[Router]\n  R --> A[Service A]\n  R --> B[Service B]\n  A --> D[Storage]\n  B --> D\n  I --> D\n  D -.-> R"),
        "A sequence diagram, which is not a flowchart:",
        fence("sequenceDiagram\n  Alice->>Bob: Hello\n  Bob-->>Alice: Hi"),
        "A flowchart with a subgraph, which the text drawing leaves to the library:",
        fence("flowchart LR\n  subgraph one\n    A --> B\n  end\n  B --> C"),
      ].join("\n\n"),
    },
  ];
}
// `?state=dgascii` and `?state=dgsvg` hold the same five-node chain; the second ends in a link the
// text drawing does not draw, so the Mermaid library draws it. For comparing the two.
if (mode === "dgascii" || mode === "dgsvg") {
  const last = mode === "dgsvg" ? "W <--> D[(Database)]" : "W --> D[(Database)]";
  chat.items = [
    { kind: "message", id: "c0", role: "assistant", turnId: "t0", text: "```mermaid\nflowchart LR\n  C[Client] --> G[API Gateway]\n  G --> Q[Queue]\n  Q --> W[Worker]\n  " + last + "\n```" },
  ];
}
// `?state=long` is a chat that has been going for a long time: 400 turns, each with a question,
// some tool calls and a reply, now and then with a table or a diagram.
if (mode === "long") {
  const paragraph = "This part of the work changes how the request is validated before it reaches the worker, and keeps the old behaviour for callers that still send the previous shape. ";
  chat.items = Array.from({ length: 400 }, (_, n) => {
    const turnId = `lt${n}`;
    const table = n % 7 === 3 ? "\n\n| Part | Role | Status |\n| --- | --- | --- |\n| API | accepts the request | done |\n| Worker | persists progress | todo |" : "";
    const diagram = n % 50 === 10 ? "\n\n```mermaid\nflowchart LR\n  A[Client] --> B(API)\n  B --> C[Worker]\n```" : "";
    const code = n % 5 === 0 ? "\n\n```ts\nexport function step" + n + "(input: string) {\n  return input.trim();\n}\n```" : "";
    return [
      { kind: "message", id: `lu${n}`, role: "user", text: `Question ${n}: how should step ${n} behave when the input is empty?`, turnId: null },
      { kind: "message", id: `la${n}`, role: "assistant", text: `Answer ${n}. ` + paragraph.repeat(1 + (n % 4)) + table + code + diagram, turnId },
      { kind: "tool", callId: `lc${n}a`, turnId, name: "Bash", input: JSON.stringify({ command: `pytest tests/step_${n} -q` }), output: `${n % 9} passed in 1.${n % 10}s\n`.repeat(20), status: "done" },
      { kind: "tool", callId: `lc${n}b`, turnId, name: "Edit", input: JSON.stringify({ file_path: `src/step_${n}.py`, old_string: "return a", new_string: "return b" }), output: "ok", status: "done" },
      { kind: "message", id: `lf${n}`, role: "assistant", text: `Done with step ${n}.`, turnId },
    ];
  }).flat();
}
// `?state=subagents` shows the subagent switcher with a finished and a running subagent.
if (mode === "subagents") {
  const t = "t1";
  chat.subagents = [
    { id: "sa1", title: "Explore the repo", status: "done", items: [
      { kind: "tool", callId: "sc1", turnId: t, name: "Grep", input: JSON.stringify({ pattern: "fn main" }), output: "src/main.rs", status: "done" },
      { kind: "message", id: "sm1", role: "assistant", text: "Found **one** entry point in `src/main.rs`.", turnId: null },
    ] },
    { id: "sa2", title: "Review the diff", status: "running", items: [
      { kind: "tool", callId: "sc2", turnId: t, name: "Bash", input: JSON.stringify({ command: "git diff" }), output: null, status: "running" },
    ] },
  ];
}

const m = (id: string, label: string, efforts: string[] = []) => ({ id, label, efforts });
const providers = [
  { kind: "fake", display_name: "Fake", capabilities: { rewind: false, fork: "none", compact: false, compact_instructions: false, thread_goal: false, context_usage: false, image_prompts: false, steering: "none", approval_enforcement: "host", child_sessions: false }, available: true, detail: null, settings: { configurable: true, models: [m("fake-fast", "Fake fast")], efforts: ["low", "medium", "high"], custom_model: false, dynamic: false, agents: true, subagent_messages: true } },
  { kind: "claude", display_name: "Claude Code", capabilities: { rewind: true, fork: "checkpoint", compact: true, compact_instructions: true, thread_goal: false, context_usage: true, image_prompts: true, steering: "inject", approval_enforcement: "provider", child_sessions: true }, available: true, detail: null, settings: { configurable: true, models: [m("sonnet", "Sonnet"), m("opus", "Opus"), m("haiku", "Haiku"), m("fable", "Fable")], efforts: ["low", "medium", "high", "xhigh", "max"], custom_model: true, dynamic: false, agents: true, subagent_messages: true } },
  { kind: "codex", display_name: "Codex", capabilities: { rewind: true, fork: "checkpoint", compact: true, compact_instructions: false, thread_goal: true, context_usage: true, image_prompts: true, steering: "inject", approval_enforcement: "provider", child_sessions: true }, available: true, detail: null, settings: { configurable: true, models: [], efforts: ["low", "medium", "high", "xhigh"], custom_model: true, dynamic: true, agents: true, subagent_messages: true } },
  { kind: "opencode", display_name: "OpenCode", capabilities: { rewind: false, fork: "tip", compact: true, compact_instructions: false, thread_goal: false, context_usage: true, image_prompts: true, steering: "queue", approval_enforcement: "host", child_sessions: true }, available: true, detail: null, settings: { configurable: true, models: [], efforts: [], custom_model: false, dynamic: true, agents: true, subagent_messages: true } },
  { kind: "antigravity", display_name: "Antigravity", capabilities: { rewind: false, fork: "none", compact: true, compact_instructions: false, thread_goal: false, context_usage: true, image_prompts: true, steering: "queue", approval_enforcement: "host", child_sessions: false }, available: true, detail: null, settings: { configurable: true, models: [], efforts: [], custom_model: false, dynamic: true, agents: false, subagent_messages: false } },
  { kind: "cursor", display_name: "Grok Build", capabilities: { rewind: false, fork: "none", compact: false, compact_instructions: false, thread_goal: false, context_usage: true, image_prompts: false, steering: "queue", approval_enforcement: "host", child_sessions: false }, available: true, detail: null, settings: { configurable: true, models: [], efforts: [], custom_model: false, dynamic: true, agents: true, subagent_messages: false } },
];

// What each live session would report; Codex, OpenCode and Cursor discover theirs from the provider.
const optionsByProvider: Record<string, unknown> = {
  fake: { models: [], default_model: null, efforts: [], agents: [{ id: "reviewer", label: "reviewer", description: "Reviews the change" }] },
  claude: { models: [m("sonnet", "Sonnet"), m("opus", "Opus"), m("haiku", "Haiku"), m("fable", "Fable")], default_model: null, efforts: ["low", "medium", "high", "xhigh", "max"], agents: [{ id: "code-reviewer", label: "code-reviewer", description: "Reviews diffs for bugs" }, { id: "explorer", label: "explorer", description: null }] },
  codex: { models: [m("gpt-6.1-sol", "GPT 6.1 Sol", ["low", "medium", "high", "xhigh"]), m("gpt-6.1-mini", "GPT 6.1 Mini", ["low", "medium"])], default_model: "gpt-6.1-sol", efforts: ["low", "medium", "high", "xhigh"], agents: [{ id: "pr_explorer", label: "pr_explorer", description: "Maps the affected code paths" }] },
  opencode: { models: ["Daybreak Blue", "Daybreak Red", "GPT-4.1", "GPT-4.1 Fast", "GPT-4.1 mini", "GPT-4.1 mini Fast", "GPT-4o", "GPT-4o (2024-08-06)", "GPT-4o (2024-11-20)", "GPT-4o Fast", "GPT-5", "GPT-5 mini", "o3", "o4-mini"].map((n) => m("openai/" + n, "openai/" + n)).concat([m("anthropic/claude-sonnet-5-5", "anthropic/Claude Sonnet 5.5")]), default_model: "anthropic/claude-sonnet-5-5", efforts: ["low", "high"], agents: [{ id: "build", label: "build", description: "Full access" }, { id: "plan", label: "plan", description: "Read-only planning" }] },
  antigravity: { models: [m("gemini-4-hydrogen", "Gemini 4 Hydrogen")], default_model: "gemini-4-hydrogen", efforts: ["low", "medium", "high", "xhigh"], agents: [] },
  cursor: { models: [m("auto", "Auto"), m("gpt-5", "GPT-5", ["low", "medium", "high"]), m("sonnet-4.5", "Sonnet 4.5")], default_model: "auto", efforts: ["low", "medium", "high"], agents: [{ id: "agent", label: "Agent", description: null }, { id: "plan", label: "Plan", description: null }, { id: "ask", label: "Ask", description: null }] },
};

const callbacks = new Map<number, (event: unknown) => void>();
const listeners: Record<string, number[]> = {};
// A pretend agent for previewing the message queue: a turn lasts a few seconds (`?turn=ms`).
const TURN_MS = Number(new URLSearchParams(window.location.search).get("turn") ?? 3000);
const turns = new Map<string, ReturnType<typeof setTimeout>>();
const queues = new Map<string, { items: { id: string; text: string; images: { name: string; mime: string; data: string }[] }[]; paused: boolean }>();
const pictures = new Map<string, string>();
const forced = new Set<string>();
let queueCounter = 0;
let pictureCounter = 0;
let turnCounter = 0;
let previousWorkspaceId: string | null = null;

function stateOf(sessionId: string) {
  let queue = queues.get(sessionId);
  if (!queue) {
    queue = { items: [], paused: false };
    queues.set(sessionId, queue);
  }
  return queue;
}

function queueOf(sessionId: string) {
  const { items, paused } = stateOf(sessionId);
  return { items: items.map((item) => ({ id: item.id, text: item.text, images: item.images.map((image) => image.name) })), paused };
}

function announceQueue(sessionId: string) {
  emit("insight://event", { type: "queue", sessionId, queue: queueOf(sessionId) });
}

type Upload = { name: string; mime: string; data: string };

function startTurn(sessionId: string, text: string, uploads: Upload[] = []) {
  const turnId = `t${Date.now()}-${++turnCounter}`;
  const images = uploads.map((upload) => {
    const id = `img${++pictureCounter}`;
    pictures.set(`${sessionId}:${id}`, `data:${upload.mime};base64,${upload.data}`);
    return { id, name: upload.name, mime: upload.mime };
  });
  emit("agent://event", { type: "delta", sessionId, turnId, role: "user", text, ...(images.length > 0 ? { images } : {}) });
  emit("agent://event", { type: "status", sessionId, status: "working" });
  turns.set(sessionId, setTimeout(() => finishTurn(sessionId, true), TURN_MS));
  return turnId;
}

function finishTurn(sessionId: string, ok: boolean) {
  clearTimeout(turns.get(sessionId));
  turns.delete(sessionId);
  emit("agent://event", { type: "turnDone", sessionId, turnId: "t", ok });
  emit("agent://event", { type: "status", sessionId, status: "ready" });
  advanceQueue(sessionId, ok);
}

function advanceQueue(sessionId: string, ok: boolean) {
  const queue = queues.get(sessionId);
  if (!queue || queue.items.length === 0) {
    return;
  }
  if (!ok && !forced.has(sessionId)) {
    queue.paused = true;
    announceQueue(sessionId);
    return;
  }
  forced.delete(sessionId);
  queue.paused = false;
  const [next, ...rest] = queue.items;
  queue.items = rest;
  announceQueue(sessionId);
  startTurn(sessionId, next!.text, next!.images);
}

// What the providers last said about their limits. Claude and Codex report them; OpenCode and
// the demo provider say nothing, so they show no meter.
const nowSeconds = () => Math.floor(Date.now() / 1000);
const usageReports: Record<string, unknown> = {
  claude: {
    provider: "claude",
    profile: null,
    plan: null,
    updatedAt: nowSeconds() - 120,
    windows: [
      { kind: "five_hour", usedPercent: 6, resetsAt: nowSeconds() + 3 * 3600 + 12 * 60 },
      { kind: "weekly", usedPercent: 76, resetsAt: nowSeconds() + 2 * 86400 + 4 * 3600 },
    ],
  },
  codex: {
    provider: "codex",
    profile: null,
    plan: "pro",
    updatedAt: nowSeconds() - 600,
    windows: [
      { kind: "five_hour", usedPercent: 12, resetsAt: nowSeconds() + 4 * 3600 },
      { kind: "weekly", usedPercent: 64, resetsAt: nowSeconds() + 5 * 86400 },
    ],
  },
};

let profileCounter = 0;
let profileBook: { profiles: { id: string; provider: string; name: string; color: string; command: string }[]; active: Record<string, string> } =
  mode === "profiles"
    ? {
        profiles: [
          { id: "pw", provider: "claude", name: "Work", color: "#3b82f6", command: "CLAUDE_CONFIG_DIR=~/.claude-work claude" },
          { id: "pp", provider: "claude", name: "Personal", color: "#ec4899", command: "CLAUDE_CONFIG_DIR=~/.claude-personal" },
        ],
        active: { claude: "pw" },
      }
    : { profiles: [], active: {} };

// Like the app, each agent event goes out with its number. `?dup=1` delivers every event twice,
// as a listener left over from a hot reload would; `?noseq=1` leaves the numbers off, as before.
let agentSeq = 0;
type DevTab = { id: number; url: string; title: string; loading: boolean; canGoBack: boolean; canGoForward: boolean; favicon: string | null; profile: "user" | "agent"; agentControl: boolean; errors: number; failedRequests: number; loadError: string | null };
let devTabCounter = 0;
const devTab = (url: string, over: Partial<DevTab> = {}): DevTab => ({ id: ++devTabCounter, url, title: url === "about:blank" ? "" : url.replace(/^https?:\/\//, ""), loading: false, canGoBack: false, canGoForward: false, favicon: null, profile: "user", agentControl: false, errors: 0, failedRequests: 0, loadError: null, ...over });
const browserMode = new URLSearchParams(window.location.search).get("browser");
const devTabs: DevTab[] = browserMode === "tabs"
  ? [devTab("https://shop.test/", { title: "Shop demo", errors: 3, failedRequests: 2, canGoBack: true }), devTab("https://docs.test/guide", { title: "Guide", profile: "agent", agentControl: true }), devTab("http://localhost:3000/", { title: "My app", agentControl: true })]
  : [];
let devActive: number | null = devTabs[0]?.id ?? null;
let devAgentsAllowed = true;
const devLogs = {
  console: browserMode === "tabs" ? [
    { seq: 1, level: "log", text: 'page booted {"version":3}', t: Date.now() - 9000, page: "" },
    { seq: 2, level: "warn", text: "Deprecated API used", t: Date.now() - 7000, page: "" },
    { seq: 3, level: "error", text: "login failed 401", t: Date.now() - 5000, page: "" },
  ] : [],
  errors: browserMode === "tabs" ? [{ seq: 4, kind: "exception", message: "TypeError: null is not an object (evaluating 'null.x')", t: Date.now() - 3000, page: "", source: "app.js", line: 24, column: 47, stack: "@https://shop.test/app.js:24:47" }] : [],
  net: browserMode === "tabs" ? [
    { id: "a", kind: "fetch", method: "POST", url: "https://shop.test/api/login", page: "https://shop.test/", t: 0, status: 401, statusText: "Unauthorized", done: true, duration: 13, reqHeaders: { "content-type": "application/json", "x-csrf-token": "csrf-xyz" }, reqBody: '{"email":"bad@example.com","password":"wrong"}', resHeaders: { "content-type": "application/json" }, resBody: '{"error":"bad credentials"}', resTruncated: false, resSize: 27, mime: "application/json", frames: [], seq: 5, initiator: "at submit (app.js:14:9)" },
    { id: "b", kind: "fetch", method: "GET", url: "https://shop.test/api/orders?page=1", page: "https://shop.test/", t: 0, status: 200, done: true, duration: 40, reqHeaders: {}, resHeaders: { "content-type": "application/json" }, resBody: '{"orders":[{"id":1001,"customer":"Ana"}]}', resTruncated: false, resSize: 121, mime: "application/json", frames: [], seq: 6 },
    { id: "c", kind: "fetch", method: "GET", url: "https://shop.test/api/missing", page: "https://shop.test/", t: 0, status: 404, done: true, duration: 3, reqHeaders: {}, resHeaders: {}, resTruncated: false, resSize: 21, mime: "application/json", frames: [], seq: 7 },
    { id: "d", kind: "resource", method: "GET", url: "https://shop.test/app.js", page: "https://shop.test/", t: 0, status: 200, done: true, duration: 20, reqHeaders: {}, resHeaders: {}, resTruncated: false, resSize: 1600, mime: "script", frames: [], seq: 8 },
  ] : [],
  mark: 8,
};
function browserState() { return { tabs: devTabs, active: devActive, agentsAllowed: devAgentsAllowed }; }
function announceBrowser() { emit("browser://event", { type: "tabs", tabs: devTabs, active: devActive }); }

function emit(event: string, payload: unknown) {
  const query = new URLSearchParams(window.location.search);
  const body =
    event === "agent://event" && !query.has("noseq") ? { ...(payload as object), seq: (agentSeq += 1) } : payload;
  const times = query.has("dup") ? 2 : 1;
  for (let round = 0; round < times; round += 1) {
    for (const handler of listeners[event] ?? []) {
      callbacks.get(handler)?.({ event, id: handler, payload: body });
    }
  }
}

let devJobs: Job[] = [];
let devSessionCounter = sessions.length;
let devRemoteEnabled = false;
const devCliPolicy: { defaults: string[]; global: string[]; workspace: Record<string, string[]> } = {
  defaults: ["git", "cargo", "pnpm", "node"],
  global: ["gh"],
  workspace: { ws1: ["pytest"] },
};
let devAutocomplete = { enabled: true, languages: ["en"], learn: true, symbols: true, phrases: true };

function handle(cmd: string, args?: Record<string, unknown>): unknown {
  switch (cmd) {
    case "window_label": return "main";
    case "command_policy": {
      const ws = (args?.workspaceId as string | null) ?? null;
      return { defaults: devCliPolicy.defaults, global: devCliPolicy.global, workspace: ws ? (devCliPolicy.workspace[ws] ?? []) : [] };
    }
    case "command_policy_save": {
      const clis = ((args?.clis as string[]) ?? []).map((item) => item.trim()).filter(Boolean);
      if (args?.scope === "workspace" && args?.workspaceId) {
        devCliPolicy.workspace[String(args.workspaceId)] = clis;
      } else {
        devCliPolicy.global = clis;
      }
      return clis;
    }
    case "command_policy_check": {
      const command = String(args?.command ?? "").trim();
      const first = command.split(/\s+/)[0] ?? "";
      const allowed = new Set([...devCliPolicy.defaults, ...((args?.clis as string[]) ?? [])]);
      return !first ? "Enter a command to check." : allowed.has(first) ? `Allowed. \`${first}\` is in the allowed CLI list.` : `Blocked. \`${first}\` is not in the allowed CLI list.`;
    }
    case "autocomplete_settings": return devAutocomplete;
    case "autocomplete_set_settings": devAutocomplete = { ...devAutocomplete, ...(args?.settings as typeof devAutocomplete) }; return devAutocomplete;
    case "autocomplete_languages": return [{ code: "en", name: "English" }, { code: "pt", name: "Português" }, { code: "es", name: "Español" }];
    case "autocomplete_forget": return null;
    case "remote_enabled": return devRemoteEnabled;
    case "remote_set_enabled": devRemoteEnabled = Boolean(args?.on); return null;
    case "agent_resolve_permission": {
      const sessionId = (args?.sessionId as string) ?? "s1";
      chat.pendingPermission = null;
      chat.status = "ready";
      emit("agent://event", { type: "status", sessionId, status: "ready" });
      return null;
    }
    case "automations_list": return devJobs;
    case "automation_save": {
      const draft = args?.draft as JobDraft;
      const previous = devJobs.find((job) => job.id === args?.id);
      const job: Job = { ...draft, id: previous?.id ?? crypto.randomUUID(), botSession: previous?.botSession ?? null, runs: previous?.runs ?? [] };
      devJobs = [...devJobs.filter((item) => item.id !== job.id), job];
      return job;
    }
    case "automation_delete": devJobs = devJobs.filter((item) => item.id !== args?.id); return null;
    case "automation_stop": devJobs = devJobs.map((item) => item.id === args?.id ? { ...item, enabled: false } : item); return null;
    case "multitask_roster":
      return new URLSearchParams(window.location.search).get("workbench") === "empty"
        ? []
        : [
            { sessionId: "s2", crewId: "c1", manager: "s1", role: "worker", reported: false },
            { sessionId: "s3", crewId: "c1", manager: "s1", role: "worker", reported: false },
            { sessionId: "s4", crewId: "c1", manager: "s1", role: "worker", reported: true },
          ];
    case "agent_write_handoff": return { byModel: true };
    case "core_status": return "ready";
    case "speech_status": return { ready: false, engine: "built-in Whisper", streaming: true, needs_model: true, downloading: false, model: "fast", model_megabytes: 190, model_url: "", models: [{ id: "fast", name: "Fast (small)", megabytes: 190, downloaded: false }, { id: "accurate", name: "Accurate (large-v3-turbo)", megabytes: 574, downloaded: false }], problem: null, command: "", language: "", languages: [{ code: "", name: "Detect it" }, { code: "en", name: "English" }, { code: "pt", name: "Português" }] };
    case "speech_set": return handle("speech_status");
    // `?update` previews the offer; the install only pretends.
    case "update_check": return new URLSearchParams(window.location.search).has("update") ? { version: "9.9.9", current: "0.19.0", notes: "### Added\n\n- A preview of the update prompt." } : null;
    case "update_install": return new Promise(() => {});
    case "wake_mode": return "display";
    case "wake_set_mode": return args?.mode ?? "display";
    case "memory_snapshot": return { enabled: memoryEnabled, memories: devMemories.slice(), links: devMemoryLinks.slice() };
    case "memory_set_enabled": memoryEnabled = Boolean(args?.enabled); return null;
    case "memory_context_snapshot": return [contextView("user", null), ...(args?.workspaceId ? [contextView("journal", String(args.workspaceId))] : [])];
    case "memory_context_write": {
      const kind = String(args?.kind);
      const workspaceId = (args?.workspaceId as string | null) ?? null;
      devContext.push({ kind, workspaceId: kind === "user" ? null : workspaceId, body: String(args?.body), version: Number(args?.baseVersion) + 1, updatedAt: new Date().toISOString(), updatedBy: "developer" });
      return contextView(kind, workspaceId);
    }
    case "memory_context_restore": {
      const kind = String(args?.kind);
      const workspaceId = (args?.workspaceId as string | null) ?? null;
      const old = contextOf(kind, workspaceId).find((item) => item.version === args?.version);
      const next = Math.max(0, ...contextOf(kind, workspaceId).map((item) => item.version)) + 1;
      if (old) devContext.push({ ...old, version: next, updatedBy: "developer", updatedAt: new Date().toISOString() });
      return contextView(kind, workspaceId);
    }
    case "memory_context_set_enabled": return null;
    case "memory_create": {
      const input = args?.input as Partial<DevMemory>;
      const made = mem(`m${devMemories.length + 1}-${Date.now()}`, String(input.kind), (input.workspaceId as string | null) ?? null, String(input.title), String(input.body), (input.tags as string[]) ?? [], "user", "developer");
      devMemories.unshift(made);
      return made;
    }
    case "memory_update": {
      const found = devMemories.find((item) => item.id === args?.id);
      if (!found) throw `error[not_found]: no memory with id ${String(args?.id)}`;
      Object.assign(found, args?.change as object, { updatedAt: new Date().toISOString() });
      return found;
    }
    case "memory_delete": {
      const at = devMemories.findIndex((item) => item.id === args?.id);
      if (at >= 0) devMemories.splice(at, 1);
      for (let index = devMemoryLinks.length - 1; index >= 0; index -= 1) {
        if (devMemoryLinks[index]!.fromId === args?.id || devMemoryLinks[index]!.toId === args?.id) devMemoryLinks.splice(index, 1);
      }
      return null;
    }
    case "memory_link": {
      const link = { fromId: String(args?.from), toId: String(args?.to), relation: String(args?.relation), createdAt: now };
      if (!devMemoryLinks.some((item) => item.fromId === link.fromId && item.toId === link.toId && item.relation === link.relation)) devMemoryLinks.push(link);
      return link;
    }
    case "memory_unlink": {
      const at = devMemoryLinks.findIndex((item) => item.fromId === args?.from && item.toId === args?.to && item.relation === args?.relation);
      if (at >= 0) devMemoryLinks.splice(at, 1);
      return null;
    }
    case "tasks_list": return devTasks.slice();
    case "task_create": {
      const made = { number: devTasks.reduce((top, item) => Math.max(top, item.number), 0) + 1, title: String(args?.title), notes: "", status: "draft", created_at: now, updated_at: now };
      devTasks.unshift(made);
      return made;
    }
    case "task_update": {
      const found = devTasks.find((item) => item.number === args?.number);
      if (found) Object.assign(found, args?.patch as object, { updated_at: now });
      return found;
    }
    case "task_delete": {
      const at = devTasks.findIndex((item) => item.number === args?.number);
      if (at >= 0) devTasks.splice(at, 1);
      return null;
    }
    case "agent_list_providers": return providers;
    case "agent_usage": return Object.values(usageReports);
    // Launch profiles: what the settings keep, with the checks the app would make.
    case "profiles_list": return profileBook;
    case "profile_save": {
      const profile = args?.profile as { id: string; provider: string; name: string; color: string; command: string };
      const name = profile.name.trim();
      if (!name) throw "a profile needs a name";
      if (!/^#[0-9a-fA-F]{6}$/.test(profile.color.trim())) throw "the colour is written as #rrggbb";
      if (!profile.command.trim()) throw "a profile needs a command";
      if (profileBook.profiles.some((other) => other.provider === profile.provider && other.id !== profile.id && other.name.toLowerCase() === name.toLowerCase())) throw `there is already a profile called ${name}`;
      const kept = { ...profile, name, id: profile.id || `p${++profileCounter}` };
      const at = profileBook.profiles.findIndex((other) => other.id === kept.id);
      profileBook = { ...profileBook, profiles: at >= 0 ? profileBook.profiles.map((other, i) => (i === at ? kept : other)) : [...profileBook.profiles, kept] };
      return profileBook;
    }
    case "profile_delete": {
      const id = args?.id as string;
      profileBook = { profiles: profileBook.profiles.filter((p) => p.id !== id), active: Object.fromEntries(Object.entries(profileBook.active).filter(([, v]) => v !== id)) };
      return profileBook;
    }
    case "agent_set_profile": {
      const target = snapshot.sessions.find((item) => item.id === args?.sessionId) ?? session;
      const id = (args?.profile as string | null) ?? null;
      (target as { profile?: string | null }).profile = id;
      const active = { ...profileBook.active };
      if (id) active[target.provider as string] = id; else delete active[target.provider as string];
      profileBook = { ...profileBook, active };
      return target;
    }
    case "profile_check": {
      const command = String(args?.command ?? "").trim();
      const words = command.split(/\s+/).filter((w) => w && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w));
      const settings = command.split(/\s+/).filter((w) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(w)).length;
      const withSettings = settings === 0 ? "" : settings === 1 ? " with 1 setting" : ` with ${settings} settings`;
      if (!command) return { ok: false, message: "a profile needs a command" };
      if (words.length === 0) return { ok: true, message: `Starts the usual program${withSettings}.` };
      if (/nowhere|missing/.test(words[0])) return { ok: false, message: `${words[0]} was not found.` };
      return { ok: true, message: `Runs /usr/local/bin/${words[0].split("/").pop()}${withSettings}.` };
    }
    // Test hook: the agent streams text into its current message.
    case "dev_agent_delta":
      emit("agent://event", { type: "delta", sessionId: args?.sessionId, turnId: args?.turnId ?? "ts", role: "assistant", text: args?.text ?? "" });
      return null;
    // Test hook: a provider reports new limits (`windows` replaces the old ones).
    case "dev_agent_usage": {
      const provider = String(args?.provider);
      const profile = (args?.profile as string | undefined) ?? null;
      const slot = profile ? `${provider}:${profile}` : provider;
      const report = { provider, profile, plan: null, ...(usageReports[slot] as object), ...(args?.report as object), updatedAt: nowSeconds() };
      usageReports[slot] = report;
      emit("agent://event", { type: "usage", usage: report });
      return null;
    }
    case "agent_get_snapshot": return chat;
    case "agent_cancel_rate_wait": return null;
    case "agent_repository_mcp_approval": return null;
    case "agent_trust_repository_mcp": return null;
    case "agent_start_session": return null;
    case "agent_list_mcp_composer_items": return [];
    case "agent_list_composer_resources": {
      const activeSession = sessions.find((item) => item.id === args?.sessionId) ?? session;
      const capabilities = providers.find((item) => item.kind === activeSession.provider)?.capabilities;
      return [
        { kind: "command", name: "help", description: "List Ataraxia commands", hint: null, source: "Ataraxia" },
        { kind: "command", name: "workspace", description: "Switch to the previous workspace", hint: null, source: "Ataraxia" },
        { kind: "command", name: "new", description: "Create a new chat and keep this one", hint: null, source: "Ataraxia" },
        {
          kind: "command",
          name: "compact",
          description: capabilities?.compact ? "Compact this conversation" : "Unavailable for this session",
          hint: capabilities?.compact_instructions ? "[instructions]" : null,
          source: "Ataraxia",
        },
        { kind: "command", name: "handoff", description: "Have this chat's model write a handoff of the conversation", hint: null, source: "Ataraxia" },
        { kind: "command", name: "stop", description: "Stop the current run", hint: null, source: "Ataraxia" },
      ];
    }
    case "session_paths":
      return [
        { path: "src/", dir: true, repository: null },
        { path: "src/chat/", dir: true, repository: null },
        { path: "src/chat/ChatPanel.tsx", dir: false, repository: null },
        { path: "src/chat/ComposerPicker.tsx", dir: false, repository: null },
        { path: "src-tauri/src/lib.rs", dir: false, repository: null },
        { path: "README.md", dir: false, repository: null },
      ];
    case "session_chats":
      return [
        { id: "7d1f0c2e-1111-4a5b-8c3d-000000000001", title: "Fix login redirect", updated_at: "2026-11-20T10:00:00Z" },
        { id: "7d1f0c2e-2222-4a5b-8c3d-000000000002", title: "Release 0.14", updated_at: "2026-11-19T10:00:00Z" },
      ];
    case "agent_get_options": {
      const target = snapshot.sessions.find((item) => item.id === args?.sessionId) ?? session;
      return optionsByProvider[target.provider];
    }
    case "agent_switch_provider": {
      const target = snapshot.sessions.find((item) => item.id === args?.sessionId) ?? session;
      target.provider = args?.provider as string;
      target.model = null;
      target.effort = null;
      target.agent = null;
      chat.restoredCount = chat.items.length;
      return target;
    }
    case "agent_configure_session": {
      const target = snapshot.sessions.find((item) => item.id === args?.sessionId) ?? session;
      target.model = (args?.model as string | null) ?? null;
      target.effort = (args?.effort as string | null) ?? null;
      target.agent = (args?.agent as string | null) ?? null;
      return target;
    }
    case "workspace_list_branches": {
      const current = worktrees.find((item) => item.id === args?.worktreeId)?.branch ?? "main";
      const names = ["main", "feature/course-mask", "fix/prohibited-question-feedback", "fix/node-24-cve-2025-55130", "feature/diff-target", "feature/spec-v1.1-remaining", "chore/bump-deps", "release/2.3", "hotfix/token-expiry", "dirty/conflicts-with-your-edits"];
      return { branches: names.map((name) => ({ name, current: name === current, worktree_id: worktrees.find((item) => item.branch === name && name !== current)?.id ?? null })), remotes: ["origin/feature/remote-only", "origin/release/2.4"], workspace: { ...snapshot, worktrees: worktrees.map((item) => ({ ...item })) } };
    }
    case "resources_list":
      return { skills: [{ id: "review-style", kind: "skill", description: "How we review code here", definedIn: "global", state: "inherit", effective: true, inherited: true, inheritedFrom: null }], mcps: [{ id: "docs", kind: "mcp", description: "npx -y @scope/docs", definedIn: "global", state: "inherit", effective: true, inherited: true, inheritedFrom: null }], problems: [] };
    case "resources_set_state":
    case "resources_save_skill":
    case "resources_delete_skill":
    case "resources_save_mcp":
    case "resources_delete_mcp":
    case "resources_set_tool_rule":
      return null;
    case "resources_read_tool_rule":
      return { own: null, effective: { mode: "all", names: [] } };
    case "resources_discover_mcp_tools":
      return [
        { name: "search_docs", description: "Find pages in the documentation." },
        { name: "read_page", description: "Read one page." },
        { name: "delete_page", description: "Remove a page for good." },
      ];
    case "resources_read_skill":
      return { description: "How we review code here", body: "Be kind and specific." };
    case "resources_read_mcp":
      return { command: "npx", args: ["-y", "@scope/docs"] };
    case "workspace_fetch_branches": {
      const current = worktrees.find((item) => item.id === args?.worktreeId)?.branch ?? "main";
      return { branches: [{ name: current, current: true, worktree_id: null }], remotes: ["origin/feature/remote-only"], workspace: { ...snapshot, worktrees: worktrees.map((item) => ({ ...item })) } };
    }
    case "workspace_checkout_remote_branch":
    case "workspace_create_branch": {
      const target = worktrees.find((item) => item.id === args?.worktreeId)!;
      target.branch = args?.name ? String(args.name) : String(args?.remote).replace(/^[^/]+\//, "");
      return { ...snapshot, worktrees: worktrees.map((item) => ({ ...item })) };
    }
    case "workspace_select_branch": {
      const name = String(args?.name);
      if (name === "dirty/conflicts-with-your-edits") {
        throw new Error("could not switch to `dirty/conflicts-with-your-edits`: error: Your local changes to the following files would be overwritten by checkout:\n\tsrc/studio/auth/tokens.py\nPlease commit your changes or stash them before you switch branches.");
      }
      const target = worktrees.find((item) => item.id === args?.worktreeId)!;
      const open = worktrees.find((item) => item.branch === name);
      if (open) {
        snapshot.selected_worktree_id = open.id;
      } else {
        target.branch = name;
      }
      return { ...snapshot, worktrees: worktrees.map((item) => ({ ...item })) };
    }
    case "workspace_select_repository": {
      const target = snapshot.repositories.find((item) => item.id === args?.repositoryId);
      if (target) {
        snapshot.selected_repository_id = target.id;
        snapshot.selected_worktree_id = worktrees.find((item) => item.repository_id === target.id)?.id ?? null;
      }
      return view();
    }
    case "workspace_previous_workspace":
    case "workspace_select_workspace": {
      const id = cmd === "workspace_previous_workspace" ? previousWorkspaceId : args?.workspaceId;
      const target = workspaces.find((item) => item.id === id);
      if (!target && cmd === "workspace_previous_workspace") throw new Error("No previous workspace is available");
      if (target) {
        if (target.id !== snapshot.selected_workspace_id) previousWorkspaceId = snapshot.selected_workspace_id;
        snapshot.selected_workspace_id = target.id;
        snapshot.selected_repository_id = target.repository_ids[0];
        snapshot.selected_worktree_id = worktrees.find((item) => item.repository_id === target.repository_ids[0])?.id ?? null;
      }
      return view();
    }
    case "workspace_register_repository": {
      const path = String(args?.path);
      const name = path.split("/").filter(Boolean).pop() ?? path;
      const added = { ...repo, id: `r${snapshot.repositories.length + 1}`, root: path, name };
      snapshot.repositories.push(added);
      return added;
    }
    case "workspace_create_workspace": {
      const name = String(args?.name).trim();
      if (workspaces.some((item) => item.name.toLowerCase() === name.toLowerCase())) {
        throw new Error(`a workspace named \`${name}\` already exists`);
      }
      const created = { id: `ws${workspaces.length + 1}`, name, repository_ids: args?.repositoryIds as string[], created_at: now, updated_at: now };
      workspaces.push(created);
      snapshot.selected_workspace_id = created.id;
      snapshot.selected_repository_id = created.repository_ids[0];
      return view();
    }
    case "workspace_update_workspace": {
      const target = workspaces.find((item) => item.id === args?.workspaceId)!;
      target.name = String(args?.name).trim();
      target.repository_ids = args?.repositoryIds as string[];
      if (!target.repository_ids.includes(snapshot.selected_repository_id!)) {
        snapshot.selected_repository_id = target.repository_ids[0];
      }
      return view();
    }
    case "workspace_delete_workspace": {
      const at = workspaces.findIndex((item) => item.id === args?.workspaceId);
      if (snapshot.sessions.length > 0 && snapshot.selected_workspace_id === args?.workspaceId) {
        throw new Error(`this workspace still has ${snapshot.sessions.length} chats: delete them first`);
      }
      workspaces.splice(at, 1);
      snapshot.selected_workspace_id = workspaces[0]?.id ?? null;
      return view();
    }
    case "rules_list": return sampleRules;
    case "rules_save": sampleRules = (args?.rules as unknown[]) ?? []; return sampleRules;
    case "code_repo_changes": return [
      { repositoryId: "r1", files: 2, unreviewed: 2 },
      { repositoryId: "r2", files: 3, unreviewed: 3 },
    ];
    case "global_search": {
      const request = args?.request as SearchRequest;
      const hits: SearchResult[] = [];
      const normalize = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
      const terms = normalize(request.query).match(/[\p{L}\p{N}]+/gu) ?? [];
      if (terms.length === 0) {
        return hits;
      }
      function add(candidate: Pick<SearchResult, "kind" | "itemId" | "title" | "excerpt" | "sessionId"> &
        Partial<Pick<SearchResult, "checkpointId">>) {
        const owner = snapshot.sessions.find((item) => item.id === candidate.sessionId);
        const scope = owner && workspaces.find((item) => item.id === "ws1");
        const repository = owner && snapshot.repositories.find((item) => item.id === owner.repository_id);
        if ((request.kind && request.kind !== candidate.kind) ||
            (request.workspaceId && request.workspaceId !== scope?.id) ||
            (request.repositoryId && request.repositoryId !== repository?.id)) {
          return;
        }
        const text = normalize(candidate.title + " " + candidate.excerpt);
        if (terms.every((term) => text.includes(term))) {
          hits.push({
            ...candidate, documentId: hits.length + 1, workspace: scope?.name ?? null,
            repository: repository?.name ?? null, repositoryId: repository?.id ?? null,
            path: null, line: null, btwId: null, checkpointId: candidate.checkpointId ?? null,
            worktreeId: candidate.checkpointId ? owner?.worktree_id ?? null : null,
          });
        }
      }
      for (const item of snapshot.sessions) {
        add({ kind: "chat", itemId: item.id, sessionId: item.id, title: item.title, excerpt: "" });
      }
      for (const item of chat.items) {
        const entry = item as { kind: string; id: string; text: string };
        if (entry.kind === "message" && snapshot.sessions.some((item) => item.id === session.id)) {
          add({ kind: "message", itemId: entry.id, sessionId: session.id, title: session.title, excerpt: entry.text });
        }
      }
      for (const task of devTasks) {
        add({ kind: "task", itemId: String(task.number), sessionId: null, title: `#${task.number} ${task.title}`, excerpt: task.notes });
      }
      for (const artifact of searchableInsights()) {
        add(artifact);
      }
      return hits.slice(0, 60);
    }
    case "workspace_open_session": {
      const selected = snapshot.sessions.find((item) => item.id === args?.sessionId);
      if (selected) {
        snapshot.selected_workspace_id = "ws1";
        snapshot.selected_session_id = selected.id;
        snapshot.selected_repository_id = selected.repository_id;
        snapshot.selected_worktree_id = selected.worktree_id;
      }
      return view();
    }
    case "workspace_go_to_branch": {
      const target = worktrees.find((item) => item.id === args?.worktreeId) ?? worktrees[0]!;
      target.branch = String(args?.name ?? target.branch ?? "main");
      return view();
    }
    case "workspace_bootstrap":
    case "workspace_select_worktree":
    case "workspace_fork_session":
    case "workspace_open_repository": return view();
    case "workspace_create_session": {
      const id = `s${++devSessionCounter}`;
      const created = {
        ...session,
        id,
        repository_id: (args?.repositoryId as string) ?? snapshot.selected_repository_id ?? "r1",
        worktree_id: (args?.worktreeId as string) ?? snapshot.selected_worktree_id ?? "w1",
        provider: (args?.provider as string) ?? "claude",
        title: "New chat",
        status: "ready",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        last_opened_at: new Date().toISOString(),
      };
      snapshot.sessions.unshift(created);
      snapshot.selected_session_id = id;
      return view();
    }
    case "workspace_delete_session": {
      const index = snapshot.sessions.findIndex((item) => item.id === args?.sessionId);
      if (index >= 0) {
        snapshot.sessions.splice(index, 1);
      }
      if (snapshot.selected_session_id === args?.sessionId) {
        snapshot.selected_session_id = null;
      }
      return view();
    }
    // The built-in browser: tabs and logs kept in memory, so its chrome can be reviewed here.
    case "browser_state": return browserState();
    case "browser_open": {
      const tab = devTab(String(args?.url ?? "") || "about:blank");
      devTabs.push(tab);
      devActive = tab.id;
      announceBrowser();
      return tab;
    }
    case "browser_close": {
      const at = devTabs.findIndex((tab) => tab.id === args?.id);
      if (at >= 0) devTabs.splice(at, 1);
      if (devActive === args?.id) devActive = devTabs.at(-1)?.id ?? null;
      announceBrowser();
      return null;
    }
    case "browser_activate": devActive = args?.id as number; announceBrowser(); return null;
    case "browser_navigate": {
      const tab = devTabs.find((item) => item.id === args?.id);
      if (tab) { tab.url = /^https?:/.test(String(args?.input)) ? String(args?.input) : `https://${args?.input}`; tab.title = tab.url.replace(/^https?:\/\//, ""); tab.canGoBack = true; }
      announceBrowser();
      return tab?.url ?? "";
    }
    case "browser_set_agent_control": {
      const tab = devTabs.find((item) => item.id === args?.id);
      if (tab) tab.agentControl = Boolean(args?.allowed);
      announceBrowser();
      return null;
    }
    case "browser_set_agents_allowed": devAgentsAllowed = Boolean(args?.allowed); announceBrowser(); return null;
    case "browser_logs": return devLogs;
    case "browser_clear_logs": devLogs.console = []; devLogs.errors = []; devLogs.net = []; return null;
    case "browser_request_as": return `curl 'https://shop.test/api/login' \\\n  -X POST`;
    case "browser_go": case "browser_stop": case "browser_set_bounds": case "browser_set_visible": case "browser_devtools": case "browser_clear_data": return null;
    case "browser_screenshot": return "";
    case "plugin:event|listen": {
      const target = args as { event: string; handler: number } | undefined;
      if (target) {
        (listeners[target.event] ??= []).push(target.handler);
      }
      return target?.handler ?? 1;
    }
    case "plugin:event|unlisten": {
      const target = args as { event: string; eventId: number } | undefined;
      if (target && listeners[target.event]) {
        listeners[target.event] = listeners[target.event]!.filter((handler) => handler !== target.eventId);
      }
      return null;
    }
    case "plugin:window|scale_factor": return 1;
    case "plugin:window|available_monitors": return [];
    case "plugin:window|primary_monitor": return null;
    case "plugin:window|cursor_position": return { x: 0, y: 0 };
    case "agent_prompt": {
      // A prompt starts the conversation: the user's message appears, as the real host reports it.
      const sessionId = (args?.sessionId as string) ?? "s1";
      const text = String(args?.text ?? "");
      // `?latency=700` makes the app slow to take a message in, as it is when it has to look at
      // git first; a message holding FAIL is refused after that time.
      const wait = Number(new URLSearchParams(window.location.search).get("latency") ?? 0);
      if (wait <= 0 && !text.includes("FAIL")) {
        return startTurn(sessionId, text, (args?.images as Upload[] | undefined) ?? []);
      }
      return new Promise((resolve, reject) =>
        setTimeout(() => {
          if (text.includes("FAIL")) {
            reject(new Error("the agent refused it"));
          } else {
            resolve(startTurn(sessionId, text, (args?.images as Upload[] | undefined) ?? []));
          }
        }, wait),
      );
    }
    case "agent_attachment": {
      const found = pictures.get(`${args?.sessionId}:${args?.id}`);
      if (!found) {
        throw new Error("image not found");
      }
      return found;
    }
    case "agent_cancel": {
      const sessionId = (args?.sessionId as string) ?? "s1";
      if (turns.has(sessionId)) {
        finishTurn(sessionId, false);
      }
      return null;
    }
    case "agent_queue": return queueOf((args?.sessionId as string) ?? "s1");
    case "chat_change_summaries":
      return [{
        id: "changes-1", sessionId: (args?.sessionId as string) ?? "s1", turnId: "t1", createdAt: "2026-01-01T00:00:00Z",
        repositories: [{
          repositoryId: "r1", worktreeId: "w1", name: "studio", baseRev: "a".repeat(40), headRev: "b".repeat(40),
          files: [
            { path: "src/studio/documents/repositories.py", old_path: null, change: "modified", additions: 3, deletions: 1, binary: false },
            { path: "src/studio/documents/worker.py", old_path: null, change: "added", additions: 4, deletions: 0, binary: false },
            { path: "tests/documents/test_async.py", old_path: null, change: "added", additions: 2, deletions: 0, binary: false },
            { path: ".agents/linters/python.yml", old_path: null, change: "added", additions: 9, deletions: 0, binary: false },
          ],
        }],
      }];
    case "chat_checks": {
      const sessionId = (args?.sessionId as string) ?? "s1";
      const run = { sessionId, turnId: "t1", createdAt: "2026-01-01T00:00:00Z", files: 4, sent: true };
      return {
        repositories: [{
          name: "studio",
          linters: [
            { id: "no-bare-except", file: ".agents/linters/python.yml", language: "Python", severity: "error", message: "Catch the error you expect" },
            { id: "no-print", file: ".agents/linters/python.yml", language: "Python", severity: "warning", message: "Use the logger" },
            { id: "core-no-apps", file: ".agents/linters/modules.yml", language: "Python", severity: "error", message: "core must not import apps" },
          ],
          judges: [
            { name: "naming", file: ".agents/judges/naming.md", description: "Names say what a thing is, not where it is used", paths: [] },
            { name: "no-shims", file: ".agents/judges/no-shims.md", description: "No adapters kept for an old caller", paths: ["src/**"] },
          ],
          instructions: ["AGENTS.md"],
          skills: ["release", "migrations"],
          problems: [],
        }],
        linted: { ...run, id: "lint-1", kind: "linter", checks: 3, findings: [
          { kind: "linter", check: "no-print", repository: "studio", path: "src/studio/documents/worker.py", line: 4, severity: "warning", message: "Use the logger" },
        ] },
        judged: null,
        judging: ["no-shims"],
      };
    }
    case "chat_change_diff":
      return args?.path === "src/studio/documents/worker.py"
        ? "@@ -0,0 +1,4 @@\n+async def dispatch(job_id: int) -> None:\n+    await worker.enqueue(job_id)\n+\n+# progress is persisted by the worker\n"
        : "@@ -10,5 +10,7 @@ class Repository:\n     async def status(self, job_id: int):\n         result = await self.session.execute(query)\n-        return result.scalar()\n+        row = result.scalar_one_or_none()\n+        if row is None:\n+            raise NotFound(job_id)\n+        return row\n \n";
    case "agent_enqueue": {
      const sessionId = (args?.sessionId as string) ?? "s1";
      const queue = stateOf(sessionId);
      queue.items.push({ id: `q${++queueCounter}`, text: String(args?.text ?? "").trim(), images: (args?.images as Upload[] | undefined) ?? [] });
      announceQueue(sessionId);
      if (!turns.has(sessionId) && !queue.paused) {
        advanceQueue(sessionId, true);
      }
      return queueOf(sessionId);
    }
    case "schedule_list": return [];
    case "schedule_cancel": return [];
    case "checklist_list": return [
      { id: "c1", text: "Make the retry delay configurable", status: "done", origin: "developer" },
      { id: "c2", text: "Read the dispatcher and find where the delay is set", status: "done", origin: "plan" },
      { id: "c3", text: "Add the setting and use it in the dispatcher", status: "in_progress", origin: "plan" },
      { id: "c4", text: "Cover it with a test", status: "pending", origin: "plan" },
      { id: "c5", text: "Which default should it have? Waiting for the developer", status: "blocked", origin: "plan" },
      { id: "c6", text: "Rename the old constant", status: "dropped", origin: "plan" },
    ];
    case "monitor_list": return [];
    case "monitor_cancel": return null;
    case "plan_execute_list": return [];
    case "plan_execute_start": {
      const sessionId = (args?.sessionId as string) ?? "s1";
      return {
        id: "pe-mock-1",
        sessionId,
        phase: "idle",
        plan: null,
        steps: [],
        planTurnId: null,
        reviewTurnId: null,
        integrationSummary: null,
        createdAt: now,
        updatedAt: now,
      };
    }
    case "plan_execute_end": return null;
    case "plan_execute_approve": return null;
    case "plan_execute_diff": return "";
    case "agent_queue_remove": {
      const sessionId = (args?.sessionId as string) ?? "s1";
      const queue = stateOf(sessionId);
      queue.items = queue.items.filter((item) => item.id !== args?.id);
      announceQueue(sessionId);
      return queueOf(sessionId);
    }
    case "agent_queue_move": {
      const sessionId = (args?.sessionId as string) ?? "s1";
      const queue = stateOf(sessionId);
      const from = queue.items.findIndex((item) => item.id === args?.id);
      if (from >= 0) {
        const [item] = queue.items.splice(from, 1);
        queue.items.splice(Math.min(Number(args?.to), queue.items.length), 0, item);
        announceQueue(sessionId);
      }
      return queueOf(sessionId);
    }
    case "agent_queue_set_paused": {
      const sessionId = (args?.sessionId as string) ?? "s1";
      const queue = stateOf(sessionId);
      queue.paused = Boolean(args?.paused);
      announceQueue(sessionId);
      if (!queue.paused && !turns.has(sessionId)) {
        advanceQueue(sessionId, true);
      }
      return queueOf(sessionId);
    }
    case "agent_queue_send_now": {
      const sessionId = (args?.sessionId as string) ?? "s1";
      const queue = stateOf(sessionId);
      const picked = queue.items.find((item) => item.id === args?.id);
      if (picked) {
        queue.items = [picked, ...queue.items.filter((item) => item !== picked)];
        queue.paused = false;
        forced.add(sessionId);
        announceQueue(sessionId);
        if (turns.has(sessionId)) {
          finishTurn(sessionId, false);
        } else {
          advanceQueue(sessionId, true);
        }
      }
      return queueOf(sessionId);
    }
    case "agent_list_mcp_processes": return [];
    case "agent_stop_mcp_process": return null;
    case "terminal_tabs":
      return [...terminals.values()]
        .filter(({ workspace, tree }) => workspace === args?.workspaceId && tree === args?.worktreeId)
        .map(({ tab }) => tab);
    case "terminal_ensure": {
      const tab = Number(args?.tab);
      const sessionId = [args?.workspaceId, args?.worktreeId, tab].join(":");
      const created = !terminals.has(sessionId);
      terminals.set(sessionId, { workspace: args?.workspaceId, tree: args?.worktreeId, tab });
      return { sessionId, created, replay: "", sequence: 0 };
    }
    case "terminal_kill":
      terminals.delete(String(args?.sessionId));
      return null;
    case "terminal_resize":
    case "terminal_write":
      return null;
    default: {
      const harness = handleHarness(cmd, args, emit);
      if (harness.handled) {
        return harness.value;
      }
      const board = handleWorkbench(cmd, args, emit);
      if (board.handled) {
        return board.value;
      }
      const result = handleInsights(cmd, args, emit);
      return result.handled ? result.value : null;
    }
  }
}

let callbackId = 0;
const w = window as unknown as Record<string, unknown>;
const windowLabel = new URLSearchParams(window.location.search).has("pet") ? "pet" : "main";
w.__TAURI_INTERNALS__ = {
  metadata: {
    currentWindow: { label: windowLabel },
    currentWebview: { label: windowLabel },
  },
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise.resolve(handle(cmd, args)),
  transformCallback: (callback: (event: unknown) => void) => {
    callbacks.set(++callbackId, callback);
    return callbackId;
  },
  unregisterCallback: () => undefined,
  convertFileSrc: (p: string) => p,
};
w.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => undefined };
// What a terminal does to the preview: `__ataraxiaMock.removeFile("README.md")` is a `git rm`.
w.__ataraxiaMock = {
  removeFile: (path: string) => {
    removeFile(path);
    emit("worktree://files-changed", { worktreeId: "w1" });
  },
};
