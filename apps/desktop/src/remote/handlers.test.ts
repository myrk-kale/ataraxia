import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

import { createHandler, type Connection } from "./handlers";

const CHAT = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

function setup() {
  const connection: Connection = { open: new Set(), synced: new Map() };
  const handle = createHandler({ connection, lastSeq: () => 42 });
  return { connection, handle };
}

const session = (kind = "chat") => ({
  id: CHAT,
  kind,
  title: "Chat",
  provider: "claude",
  model: null,
  agent: null,
  repository_id: "r",
  worktree_id: "w",
  updated_at: "now",
  last_opened_at: null,
});

beforeEach(() => invoke.mockReset());

describe("what a phone may ask", () => {
  it("refuses a request it does not know", async () => {
    await expect(setup().handle("shell.run", { command: "rm -rf /" })).rejects.toThrow(/Unknown request/);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("refuses to act on a chat the phone has not opened", async () => {
    const { handle } = setup();
    for (const method of ["chat.prompt", "chat.cancel", "chat.permission", "chat.queue", "chat.attachment", "chat.configure"]) {
      await expect(handle(method, { sessionId: CHAT, text: "x", requestId: OTHER, id: "a" })).rejects.toThrow(/Open the chat first/);
    }
    expect(invoke).not.toHaveBeenCalled();
  });

  it("changes a chat's profile and harness only for a chat the phone opened, and checks what it is told", async () => {
    const { handle, connection } = setup();
    await expect(handle("chat.setProfile", { sessionId: CHAT, profile: null })).rejects.toThrow(/Open the chat first/);
    await expect(handle("chat.switchProvider", { sessionId: CHAT, provider: "codex" })).rejects.toThrow(/Open the chat first/);
    connection.open.add(CHAT);
    await expect(handle("chat.setProfile", { sessionId: CHAT, profile: "../x" })).rejects.toThrow(/not valid/);
    await expect(handle("chat.switchProvider", { sessionId: CHAT, provider: "fake" })).rejects.toThrow(/not valid/);
    expect(invoke).not.toHaveBeenCalled();
    await handle("chat.setProfile", { sessionId: CHAT, profile: OTHER });
    expect(invoke).toHaveBeenLastCalledWith("agent_set_profile", { sessionId: CHAT, profile: OTHER });
    await handle("chat.setProfile", { sessionId: CHAT, profile: null });
    expect(invoke).toHaveBeenLastCalledWith("agent_set_profile", { sessionId: CHAT, profile: null });
    await handle("chat.switchProvider", { sessionId: CHAT, provider: "codex" });
    expect(invoke).toHaveBeenLastCalledWith("agent_switch_provider", { sessionId: CHAT, provider: "codex" });
  });

  it("tells the phone the provider limits without needing an open chat", async () => {
    const usage = [{ provider: "codex", profile: null, plan: "pro", windows: [], updatedAt: 1 }];
    invoke.mockResolvedValueOnce(usage);
    await expect(setup().handle("usage", undefined)).resolves.toEqual(usage);
    expect(invoke).toHaveBeenCalledWith("agent_usage");
  });

  it("refuses an identifier that is not one", async () => {
    await expect(setup().handle("chat.open", { sessionId: "../../etc/passwd" })).rejects.toThrow(/not valid/);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("does not open a hidden chat (a BTW, a decision's discussion)", async () => {
    invoke.mockResolvedValueOnce(session("btw"));
    const { connection, handle } = setup();
    await expect(handle("chat.open", { sessionId: CHAT })).rejects.toThrow(/not one of your chats/);
    expect(connection.open.size).toBe(0);
  });

  it("opens a chat, remembers where the stream stood, and then lets the phone act on it", async () => {
    invoke.mockImplementation(async (command: string) => {
      switch (command) {
        case "session_get":
          return session();
        case "agent_get_snapshot":
          return { items: [], status: "ready", pendingPermission: null, contextUsage: null };
        case "agent_queue":
          return { items: [] };
        case "agent_get_options":
          return { models: [{ id: "m", label: "M" }], efforts: [] };
        default:
          return null;
      }
    });
    const { connection, handle } = setup();
    const view = (await handle("chat.open", { sessionId: CHAT })) as { chat: { id: string } };
    expect(view.chat.id).toBe(CHAT);
    expect(connection.open.has(CHAT)).toBe(true);
    expect(connection.synced.get(CHAT)).toBe(42);

    await handle("chat.prompt", { sessionId: CHAT, text: "hello" });
    expect(invoke).toHaveBeenLastCalledWith("agent_prompt", { sessionId: CHAT, text: "hello", images: [] });
    await handle("chat.close", { sessionId: CHAT });
    await expect(handle("chat.prompt", { sessionId: CHAT, text: "again" })).rejects.toThrow(/Open the chat first/);
  });

  it("cuts a long tool output and a long conversation", async () => {
    const items = Array.from({ length: 250 }, (_, index) => ({
      kind: "tool",
      callId: `c${index}`,
      turnId: "t",
      name: "Bash",
      input: "{}",
      output: "x".repeat(10_000),
      status: "done",
    }));
    invoke.mockImplementation(async (command: string) =>
      command === "session_get"
        ? session()
        : command === "agent_get_snapshot"
          ? { items, status: "ready", pendingPermission: null, contextUsage: null }
          : command === "agent_queue"
            ? { items: [] }
            : null,
    );
    const view = (await setup().handle("chat.open", { sessionId: CHAT })) as {
      items: { output: string }[];
      hiddenEarlier: number;
    };
    expect(view.items).toHaveLength(200);
    expect(view.hiddenEarlier).toBe(50);
    expect(view.items[0]!.output.length).toBeLessThan(4_100);
  });

  it("refuses an agent it does not know and a picture that is not one", async () => {
    const { handle, connection } = setup();
    await expect(
      handle("chat.create", { repositoryId: CHAT, worktreeId: OTHER, provider: "fake" }),
    ).rejects.toThrow(/not available/);
    connection.open.add(CHAT);
    await expect(
      handle("chat.prompt", { sessionId: CHAT, text: "x", images: [{ name: "a", mime: "text/html", data: "PHA+" }] }),
    ).rejects.toThrow(/cannot be sent/);
    await expect(
      handle("chat.prompt", { sessionId: CHAT, text: "x", images: [{ name: "x.svg", mime: "image/svg+xml", data: "PHN2Zz4=" }] }),
    ).rejects.toThrow(/cannot be sent/);
    await expect(
      handle("chat.attachment", { sessionId: CHAT, id: "../../etc/passwd" }),
    ).rejects.toThrow(/not valid/);
    await handle("chat.permission", { sessionId: CHAT, requestId: OTHER, allow: false, instruction: "Use pnpm instead" });
    expect(invoke).toHaveBeenLastCalledWith("agent_resolve_permission", {
      sessionId: CHAT,
      requestId: OTHER,
      allow: false,
      answers: null,
      remember: false,
      instruction: "Use pnpm instead",
    });
  });

  it("exposes effort, picker items, shared files and git branch/worktree operations safely", async () => {
    const { handle, connection } = setup();
    await expect(handle("chat.picker", { sessionId: CHAT, kind: "command" })).rejects.toThrow(/Open the chat first/);
    await expect(handle("file.read", { id: "not-hex" })).rejects.toThrow(/not valid/);

    connection.open.add(CHAT);
    invoke.mockImplementation(async (command: string) => {
      switch (command) {
        case "agent_list_composer_resources":
          return [{ kind: "command", name: "compact", description: "Compact", hint: null, source: null }];
        case "agent_list_mcp_composer_items":
          return [{ kind: "mcp-prompt", name: "review", description: "Review", hint: null, source: "mcp" }];
        case "session_paths":
          return [{ path: "src/app.ts", dir: false, repository: null }];
        case "session_chats":
          return [{ id: OTHER, title: "Prior chat", updated_at: "2026-12-14T10:00:00Z" }];
        case "remote_read_share":
          return { name: "preview.html", mime: "text/html; charset=utf-8", data: "PGgxPkhpPC9oMT4=" };
        case "workspace_list_branches":
          return { branches: [{ name: "main", current: true, worktree_id: OTHER }], remotes: ["origin/dev"] };
        case "workspace_create_branch":
          return { selected_worktree_id: OTHER, worktrees: [{ id: OTHER, branch: "feat/x" }] };
        default:
          return null;
      }
    });

    const cmds = (await handle("chat.picker", { sessionId: CHAT, kind: "command" })) as { resources: unknown[] };
    expect(cmds.resources).toHaveLength(2);

    const mentions = (await handle("chat.picker", { sessionId: CHAT, kind: "mention" })) as {
      paths: unknown[];
      chats: { updatedAt: string }[];
    };
    expect(mentions.paths).toHaveLength(1);
    expect(mentions.chats[0]?.updatedAt).toBe("2026-12-14T10:00:00Z");

    const fileId = "a".repeat(64);
    const file = (await handle("file.read", { id: fileId })) as { name: string };
    expect(file.name).toBe("preview.html");

    const branches = (await handle("git.branches", { worktreeId: OTHER })) as {
      branches: { name: string; worktreeId: string | null }[];
      remotes: string[];
    };
    expect(branches.branches[0]).toEqual({ name: "main", current: true, worktreeId: OTHER });
    expect(branches.remotes).toEqual(["origin/dev"]);

    const created = (await handle("git.createWorktree", {
      worktreeId: OTHER,
      name: "feat/x",
      base: "main",
    })) as { worktreeId: string; branch: string | null };
    expect(created).toEqual({ worktreeId: OTHER, branch: "feat/x" });

    invoke.mockImplementation(async (command: unknown) => {
      if (typeof command === "string" && command.startsWith("agent_queue")) {
        return { items: [{ id: "q1", text: "next", images: [] }], paused: command === "agent_queue_set_paused", reason: null };
      }
      return null;
    });
    await expect(handle("chat.queueMove", { sessionId: CHAT, id: "q1", to: 0 })).resolves.toMatchObject({
      items: [{ id: "q1", text: "next" }],
      paused: false,
    });
    expect(invoke).toHaveBeenCalledWith("agent_queue_move", { sessionId: CHAT, id: "q1", to: 0 });
    await handle("chat.queueRemove", { sessionId: CHAT, id: "q1" });
    expect(invoke).toHaveBeenCalledWith("agent_queue_remove", { sessionId: CHAT, id: "q1" });
    await handle("chat.queueSendNow", { sessionId: CHAT, id: "q1" });
    expect(invoke).toHaveBeenCalledWith("agent_queue_send_now", { sessionId: CHAT, id: "q1" });
    await handle("chat.queuePause", { sessionId: CHAT, paused: true });
    expect(invoke).toHaveBeenCalledWith("agent_queue_set_paused", { sessionId: CHAT, paused: true });
  });
});

describe("the chats a phone lists", () => {
  it("leaves out the workers of a Multitask run, flags the run's chats and shows a worker's wait on the manager", async () => {
    const chatOf = (id: string, status = "ready") => ({ id, title: id, provider: "claude", status });
    invoke.mockImplementation(async (command: string) => {
      switch (command) {
        case "remote_overview":
          return {
            host: { name: "Mac", version: "0" },
            repositories: [],
            workspaces: [{ id: "w", name: "W", repositoryIds: [] }],
            worktrees: [],
            chats: [chatOf("m"), chatOf("k", "waiting-permission"), chatOf("plain")],
          };
        case "multitask_roster":
          return [
            { sessionId: "m", crewId: "c", manager: "m", role: "manager", reported: false },
            { sessionId: "k", crewId: "c", manager: "m", role: "worker", reported: false },
          ];
        case "agent_list_providers":
          return [];
        case "profiles_list":
          return { profiles: [] };
        default:
          return null;
      }
    });
    const overview = (await setup().handle("overview", undefined)) as { chats: { id: string; status: string; multitask?: boolean }[] };
    expect(overview.chats.map((item) => item.id)).toEqual(["m", "plain"]);
    expect(overview.chats[0]).toMatchObject({ status: "waiting-permission", multitask: true });
    expect(overview.chats[1]?.multitask).toBeUndefined();
  });

  it("changes the mode as the desktop's picker does", async () => {
    const run = { id: "run", phase: "refining" };
    const manager = { crewId: "c", role: "manager", manager: CHAT, goal: "", workers: 1 };
    let runs: unknown[] = [];
    let multitask: unknown = null;
    invoke.mockImplementation(async (command: string) =>
      command === "plan_execute_list" ? runs : command === "multitask_state" ? multitask : null,
    );
    const { handle, connection } = setup();
    await expect(handle("chat.setMode", { sessionId: CHAT, mode: "multitask" })).rejects.toThrow(/Open the chat first/);
    connection.open.add(CHAT);
    await expect(handle("chat.setMode", { sessionId: CHAT, mode: "yolo" })).rejects.toThrow(/not valid/);
    const changes = () => invoke.mock.calls.filter(([command]) => !["plan_execute_list", "multitask_state"].includes(command as string));

    runs = [run];
    await handle("chat.setMode", { sessionId: CHAT, mode: "multitask" });
    expect(changes()).toEqual([
      ["plan_execute_end", { sessionId: CHAT }],
      ["multitask_start", { sessionId: CHAT, goal: null }],
    ]);

    invoke.mockClear();
    runs = [];
    multitask = manager;
    await expect(handle("chat.setMode", { sessionId: CHAT, mode: "plan_execute" })).rejects.toThrow(/Multitask/);
    await handle("chat.setMode", { sessionId: CHAT, mode: "chat", cleanup: true });
    expect(changes()).toEqual([["multitask_end", { sessionId: CHAT, cleanup: true }]]);

    multitask = { ...manager, role: "worker" };
    await expect(handle("chat.setMode", { sessionId: CHAT, mode: "chat" })).rejects.toThrow(/worker/);
  });
});
