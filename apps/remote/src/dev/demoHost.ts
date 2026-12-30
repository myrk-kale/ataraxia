/**
 * A pretend computer for working on the screens (`pnpm dev`, then open `/#demo`): it pairs this
 * browser with itself and answers with made-up chats, so every screen can be seen without Ataraxia
 * running. Never part of the build.
 */

import { HostService, type HostRecord, type Overview, type RemoteItem } from "@ataraxia/remote-core";

const now = new Date().toISOString();
const chat = (id: string, title: string, status: string, workspaceId = "w1", provider = "claude") => ({
  id,
  title,
  provider,
  status,
  model: "opus",
  effort: "high",
  workspaceId,
  repositoryId: "r1",
  worktreeId: "t1",
  updatedAt: now,
  lastOpenedAt: null,
});

const overview = {
  host: { name: "Studio Mac", version: "demo" },
  repositories: [{ id: "r1", name: "ataraxia" }],
  workspaces: [
    { id: "w1", name: "Ataraxia", repositoryIds: ["r1"] },
    { id: "w2", name: "Landing site", repositoryIds: ["r1"] },
  ],
  worktrees: [{ id: "t1", repositoryId: "r1", branch: "main" }],
  chats: [
    chat("c1", "Add remote mode", "waiting-permission"),
    chat("c2", "Fix the flaky queue test", "working", "w1", "codex"),
    chat("c3", "Rewrite the hero copy", "ready", "w2"),
    chat("c4", "Bump dependencies", "failed", "w2", "opencode"),
  ],
  providers: [
    { kind: "claude", name: "Claude Code", available: true },
    { kind: "codex", name: "Codex", available: true },
  ],
  profiles: [
    { id: "00000000-0000-4000-8000-000000000001", provider: "claude", name: "Work", color: "#3b82f6" },
    { id: "00000000-0000-4000-8000-000000000002", provider: "claude", name: "Personal", color: "#22c55e" },
  ],
} as unknown as Overview;

const items: RemoteItem[] = [
  { kind: "message", id: "m1", role: "user", text: "Can you make the pairing screen accept the code from the URL?", turnId: "t1" },
  { kind: "message", id: "m2", role: "reasoning", text: "The fragment is never sent to a server, so it is the right place for the code.", turnId: "t1" },
  { kind: "tool", callId: "k1", turnId: "t1", name: "Read", input: JSON.stringify({ file_path: "apps/remote/src/screens/Pair.tsx" }), output: "export function Pair() { … }", status: "done" },
  {
    kind: "message",
    id: "m3",
    role: "assistant",
    turnId: "t1",
    text: "Done. The page now reads `#pair=CODE` once and **removes it from the address**, so it is not kept in history.\n\n- Fragment stays on the device\n- The form is filled and submitted\n\n```ts\nhistory.replaceState(null, \"\", location.pathname);\n```\n\n| Step | Where |\n| --- | --- |\n| Read | `Pair.tsx` |\n| Clear | `history` |",
  },
  { kind: "tool", callId: "k2", turnId: "t1", name: "Bash", input: JSON.stringify({ command: "pnpm --filter @ataraxia/remote test" }), output: "7 passed", status: "running" },
];

const stamp = { createdAt: now, updatedAt: now };
const step = (order: number, title: string, status: string, files: string[]) => ({
  id: `s${order}`,
  order,
  title,
  objective: `${title} without changing how pairing behaves today.`,
  summary: status === "done" ? "Done and checked with the existing tests." : null,
  filesPlanned: files,
  mechanical: false,
  dependsOn: order > 1 ? ["s1"] : [],
  parallelGroup: null,
  behaviorBefore: "The code is typed by hand.",
  behaviorAfter: "The code arrives from the link.",
  status,
  subagent: null,
  startedAt: null,
  finishedAt: null,
  repositories: [
    {
      repositoryId: "r1",
      worktreeId: "t1",
      name: "ataraxia",
      baseRev: "a",
      headRev: "b",
      files: files.map((path) => ({ path, change: "modified", additions: 12, deletions: 3, binary: false, oldPath: null })),
    },
  ],
});

/** A plan at the phase asked for in the chat's title, so every card can be seen. */
function demoWork(mode: string) {
  if (mode === "multitask") {
    const member = (sessionId: string, title: string, role: string, status: string, reported: boolean) => ({
      sessionId,
      title,
      role,
      status,
      reported,
      provider: "claude",
      branch: "multitask/pairing",
      worktree: null,
      filesChanged: 3,
      additions: 41,
      deletions: 7,
      lastPostAt: null,
      readSeq: 0,
      problem: null,
    });
    return {
      runs: [],
      multitask: { crewId: "w", role: "manager", manager: "c1", goal: "Pairing", workers: 3 },
      crew: {
        id: "w",
        manager: "c1",
        latestSeq: 1,
        shared: [],
        members: [
          member("c1", "Manager", "manager", "working", false),
          member("c2", "Pairing screen", "worker", "working", false),
          member("c3", "Protocol tests", "worker", "ready", true),
          member("c4", "Docs", "worker", "waiting-permission", false),
        ],
        entries: [
          {
            ...stamp,
            id: "e1",
            shortId: "e1",
            seq: 1,
            crewId: "w",
            author: "c3",
            authorLabel: "Protocol tests",
            kind: "done",
            state: "active",
            topic: null,
            text: "The protocol tests pass.",
            why: null,
            paths: [],
            anchor: null,
            to: null,
            toLabel: null,
            replyTo: null,
          },
        ],
      },
    };
  }
  if (mode === "chat") return { runs: [], multitask: null, crew: null };
  const status = mode === "refining" ? ["pending", "pending"] : mode === "executing" ? ["done", "in_progress"] : ["done", "done"];
  return {
    multitask: null,
    crew: null,
    runs: [
      {
        ...stamp,
        id: "run",
        sessionId: "c1",
        phase: mode,
        planTurnId: "t1",
        reviewTurnId: "t1",
        integrationSummary: mode === "reviewing" ? "Merged and tested." : null,
        plan: {
          version: 2,
          title: "Pair from a link",
          overview: "Read the pairing code from the **link fragment** and remove it from the address.",
          functionalBehaviors: ["The code is filled in from the link"],
          nonFunctionalBehaviors: ["The fragment never reaches a server"],
          attentionPoints: ["Old links keep working"],
          bodyMarkdown: "```mermaid\nflowchart LR\n  A[\"Link\"] --> B[\"Read\"] --> C[\"Pair\"]\n```",
        },
        steps: [
          step(1, "Read the code", status[0]!, ["apps/remote/src/screens/Pair.tsx"]),
          step(2, "Clear the address", status[1]!, ["apps/remote/src/lib/pairingLink.ts"]),
        ],
      },
    ],
  };
}

export async function startDemo(): Promise<void> {
  let hostRecord: HostRecord | null = null;
  // `__demo.mode("refining")` in the console shows a chat in that mode or phase.
  let mode = "chat";
  const host = new HostService({
    server: location.origin.replace(/^http/, "ws"),
    origin: location.origin,
    store: { load: async () => hostRecord, save: async (record) => void (hostRecord = record) },
    hostName: () => "Studio Mac",
    onState: () => undefined,
    RTCPeerConnection: null,
    connect: (_device, emit) => async (method, params) => {
      const p = (params ?? {}) as Record<string, unknown>;
      switch (method) {
        case "desktop.available":
          // The demo has no desktop to mirror: show the phone's own interface.
          return false;
        case "overview":
          return overview;
        case "chat.open": {
          const found = overview.chats.find((item) => item.id === p.sessionId) ?? overview.chats[0]!;
          const waiting = found.status === "waiting-permission";
          return {
            chat: found,
            items: found.id === "c1" ? items : items.slice(0, 1),
            hiddenEarlier: 0,
            status: found.status,
            pendingPermission: waiting
              ? { requestId: "q1", turnId: "t1", toolName: "Bash", detail: "pnpm --filter @ataraxia/remote deploy", allowAlways: "pnpm *" }
              : null,
            contextUsage: null,
            queue: [],
            options: {
              models: [
                { id: "opus", label: "Claude Opus", efforts: ["low", "medium", "high", "max"] },
                { id: "sonnet", label: "Claude Sonnet", efforts: ["low", "medium", "high"] },
              ],
              defaultModel: "opus",
              efforts: ["low", "medium", "high", "max"],
            },
          };
        }
        case "chat.work":
          return demoWork(mode);
        case "chat.setMode":
          mode = p.mode === "plan_execute" ? "refining" : String(p.mode);
          return null;
        case "chat.cleanupPlan":
          return [{ sessionId: "c3", name: "Protocol tests", branch: "multitask/tests", fate: "merged", note: null }];
        case "chat.approvePlan":
          mode = "executing";
          return null;
        case "chat.planDiff":
          return "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,4 +1,4 @@\n const code = readFragment();\n-if (code) submit(code);\n+if (code) {\n+  history.replaceState(null, \"\", location.pathname);\n+  submit(code);\n+}\n done();\n";
        case "chat.picker":
          return p.kind === "command"
            ? {
                resources: [
                  { kind: "command", name: "compact", description: "Compact conversation context", hint: null, source: "builtin" },
                  { kind: "skill", name: "mobile-app-ui-design", description: "Mobile UI design guidelines", hint: null, source: "user" },
                  { kind: "mcp", name: "Chrome", description: "Browser DevTools MCP server", hint: null, source: "mcp" },
                ],
              }
            : {
                paths: [
                  { path: "apps/remote/src/chat/Composer.tsx", dir: false, repository: null },
                  { path: "apps/remote/src/chat/Markdown.tsx", dir: false, repository: null },
                  { path: "apps/remote/src/ui/BranchSheet.tsx", dir: false, repository: null },
                ],
                chats: [
                  { id: "c1", title: "Add remote mode", updatedAt: now },
                  { id: "c2", title: "Fix the flaky queue test", updatedAt: now },
                ],
                resources: [],
              };
        case "git.branches":
        case "git.fetch":
          return {
            branches: [
              { name: "main", current: true, worktreeId: "t1" },
              { name: "feat/remote-mobile-ui", current: false, worktreeId: null },
            ],
            remotes: ["origin/develop"],
          };
        case "git.switch":
        case "git.createWorktree":
          return { worktreeId: "t1", branch: String(p.branch ?? p.name ?? "main") };
        case "push.status":
          return { vapidPublicKey: "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U", subscribed: false };
        case "chat.setProfile":
        case "chat.switchProvider":
          return null;
        case "push.subscribe":
        case "push.unsubscribe":
          return null;
        case "push.test":
          return { ok: true, status: 201 };
        case "chat.queueRemove":
        case "chat.queueMove":
        case "chat.queuePause":
        case "chat.queueSendNow":
          return { items: [], paused: false, reason: null };
        case "chat.permission":
          emit("agent", { type: "status", sessionId: p.sessionId, status: "ready" });
          return null;
        case "chat.prompt":
          setTimeout(() => {
            for (const [index, word] of "Working on it, one moment.".split(" ").entries()) {
              setTimeout(() => emit("agent", { type: "delta", sessionId: p.sessionId, turnId: "t9", role: "assistant", text: `${word} ` }), index * 250);
            }
          }, 300);
          return null;
        case "chat.create":
          return { sessionId: "c1" };
        default:
          return null;
      }
    },
  });
  await host.start();
  await host.startPairing();
  const link = host.state().pairing!.url;
  (window as unknown as { __demo: unknown }).__demo = {
    host,
    link,
    mode: (next: string) => {
      mode = next;
      host.broadcast("work", { sessionId: null });
    },
  };
  // Approve whoever uses the link, as a person at the computer would, then hand the link to the page.
  const approve = setInterval(() => {
    if (host.state().pairing?.request) {
      clearInterval(approve);
      void host.approvePairing();
    }
  }, 200);
  location.hash = new URL(link).hash;
}
