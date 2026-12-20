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

export async function startDemo(): Promise<void> {
  let hostRecord: HostRecord | null = null;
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
  (window as unknown as { __demo: unknown }).__demo = { host, link };
  // Approve whoever uses the link, as a person at the computer would, then hand the link to the page.
  const approve = setInterval(() => {
    if (host.state().pairing?.request) {
      clearInterval(approve);
      void host.approvePairing();
    }
  }, 200);
  location.hash = new URL(link).hash;
}
