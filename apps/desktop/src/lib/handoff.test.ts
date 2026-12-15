import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatItem, ChatSnapshot, MessageQueue, SubagentView } from "./agent";
import type { ChatSession } from "./workspace";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import {
  buildHandoff,
  stopAllAndHandoff,
  isWritingHandoff,
  wasWorking,
  writeHandoffNow,
  type HandoffInput,
} from "./handoff";

function message(id: string, role: "user" | "assistant", text: string): ChatItem {
  return { kind: "message", id, role, text, turnId: "t" };
}

function input(overrides: Partial<HandoffInput> = {}): HandoffInput {
  return {
    title: "Fix the parser",
    status: "working",
    items: [
      message("1", "user", "Make the parser accept trailing commas."),
      message("2", "assistant", "Reading the tokenizer."),
      message("3", "user", "Also cover arrays."),
      message("4", "assistant", "Editing parse_list now."),
      { kind: "tool", callId: "a", turnId: "t", name: "Read", input: "tokenizer.rs", output: "ok", status: "done" },
      { kind: "tool", callId: "b", turnId: "t", name: "Edit", input: "parser.rs", output: null, status: "running" },
    ],
    subagents: [],
    queue: { items: [], paused: false },
    pendingPermission: null,
    reason: "usage limit reached (Claude: 5-hour limit at 96%).",
    resetsAt: null,
    ...overrides,
  };
}

describe("buildHandoff", () => {
  it("says the goal, where it stopped and what was cut short", () => {
    const text = buildHandoff(input());
    expect(text).toContain("# Handoff: Fix the parser");
    expect(text).toContain("Stopped: usage limit reached (Claude: 5-hour limit at 96%).");
    expect(text).toContain("## Goal\nMake the parser accept trailing commas.");
    expect(text).toContain("## Latest request\nAlso cover arrays.");
    expect(text).toContain("Last thing the agent said: Editing parse_list now.");
    expect(text).toContain("Cut short while running: Edit parser.rs");
    expect(text).toContain("## Next steps");
    expect(text).toContain("git status");
  });

  it("lists subagents, queued messages and a pending approval", () => {
    const subagent: SubagentView = {
      id: "s",
      title: "Write tests",
      status: "running",
      items: [message("x", "assistant", "Two cases written.")],
    };
    const queue: MessageQueue = { items: [{ id: "q", text: "Then update the docs", images: [] }], paused: false };
    const text = buildHandoff(
      input({
        subagents: [subagent],
        queue,
        pendingPermission: { requestId: "r", turnId: "t", toolName: "Bash", detail: "rm -rf build" },
      }),
    );
    expect(text).toContain("- Write tests (stopped while running): Two cases written.");
    expect(text).toContain("## Queued, not sent\n1. Then update the docs");
    expect(text).toContain("Waiting for approval of Bash: rm -rf build");
    expect(text).toContain("queued messages above");
  });

  it("says when the limit resets and copes with an empty chat", () => {
    const text = buildHandoff(input({ items: [], resetsAt: 1_800_000_000 }));
    expect(text).toContain("The limit starts over at");
    expect(text).toContain("The chat had no request yet.");
    expect(text).toContain("The agent had not answered yet.");
  });
});

describe("wasWorking", () => {
  const idle = { status: "ready" as const, subagents: [], queue: { items: [], paused: false } };
  it("is true for a busy status, a running subagent or a queued message", () => {
    expect(wasWorking(idle)).toBe(false);
    expect(wasWorking({ ...idle, status: "waiting-permission" })).toBe(true);
    expect(wasWorking({ ...idle, subagents: [{ id: "s", title: "t", status: "running", items: [] }] })).toBe(true);
    expect(wasWorking({ ...idle, queue: { items: [{ id: "q", text: "x", images: [] }], paused: false } })).toBe(true);
  });
});

describe("stopAllAndHandoff", () => {
  const session = (id: string, title: string) => ({ id, title }) as ChatSession;
  const snapshot = (status: ChatSnapshot["status"]): ChatSnapshot => ({
    items: [message("1", "user", "Do it")],
    subagents: [],
    restoredCount: 0,
    status,
    pendingPermission: null,
  });

  beforeEach(() => {
    invoke.mockReset();
  });

  it("holds the queue and cancels the chats that were working, and leaves idle ones alone", async () => {
    const calls: string[] = [];
    invoke.mockImplementation((command: string, args: { sessionId: string }) => {
      calls.push(`${command}:${args.sessionId}`);
      if (command === "agent_get_snapshot") return Promise.resolve(snapshot(args.sessionId === "busy" ? "working" : "ready"));
      if (command === "agent_queue") return Promise.resolve({ items: [], paused: false });
      return Promise.resolve(undefined);
    });
    const stopped = await stopAllAndHandoff([session("busy", "Busy chat"), session("idle", "Idle chat")], "limit");
    expect(stopped).toHaveLength(1);
    expect(stopped[0]).toMatchObject({ sessionId: "busy", title: "Busy chat" });
    expect(stopped[0]?.handoff).toContain("# Handoff: Busy chat");
    expect(calls.indexOf("agent_queue_set_paused:busy")).toBeGreaterThan(-1);
    expect(calls.indexOf("agent_queue_set_paused:busy")).toBeLessThan(calls.indexOf("agent_cancel:busy"));
    expect(calls).not.toContain("agent_cancel:idle");
    expect(invoke).toHaveBeenCalledWith("agent_queue_set_paused", { sessionId: "busy", paused: true });
    // The chat's own model writes it once the work has stopped, with the app's note to fall back on.
    expect(calls.indexOf("agent_write_handoff:busy")).toBeGreaterThan(calls.indexOf("agent_cancel:busy"));
    expect(invoke).toHaveBeenCalledWith("agent_write_handoff", {
      sessionId: "busy",
      reason: "limit",
      summary: expect.stringContaining("# Handoff: Busy chat"),
    });
    expect(calls).not.toContain("agent_write_handoff:idle");
    expect(calls.every((call) => !call.startsWith("agent_prompt:"))).toBe(true);
  });

  it("shares an in-flight stop when the five-hour and weekly limits cross in succession", async () => {
    let release: (() => void) | undefined;
    const saving = new Promise<void>((resolve) => { release = resolve; });
    invoke.mockImplementation((command: string) => {
      if (command === "agent_get_snapshot") return Promise.resolve(snapshot("working"));
      if (command === "agent_queue") return Promise.resolve({ items: [], paused: false });
      if (command === "agent_write_handoff") return saving;
      return Promise.resolve();
    });
    const chats = [session("both", "Both limits")];
    const five = stopAllAndHandoff(chats, "5-hour at 95%");
    const weekly = stopAllAndHandoff(chats, "weekly at 95%");
    release?.();
    const results = await Promise.all([five, weekly]);
    expect(results[0]).toEqual(results[1]);
    expect(invoke.mock.calls.filter(([command]) => command === "agent_write_handoff")).toHaveLength(1);
    expect(invoke.mock.calls.filter(([command]) => command === "agent_cancel")).toHaveLength(1);
  });

  it("leaves an already stopped chat with a held queue alone on a later crossing", async () => {
    invoke.mockImplementation((command: string) => {
      if (command === "agent_get_snapshot") return Promise.resolve(snapshot("ready"));
      if (command === "agent_queue") return Promise.resolve({ items: [{ id: "q", text: "Next", images: [] }], paused: true });
      return Promise.resolve();
    });
    expect(await stopAllAndHandoff([session("held", "Held")], "weekly at 95%")).toEqual([]);
    expect(invoke.mock.calls.some(([command]) => command === "agent_write_handoff" || command === "agent_cancel")).toBe(false);
  });

  it("has already cancelled when the handoff cannot be written, and reports the failure", async () => {
    invoke.mockImplementation((command: string) => {
      if (command === "agent_get_snapshot") return Promise.resolve(snapshot("working"));
      if (command === "agent_queue") return Promise.resolve({ items: [], paused: false });
      if (command === "agent_write_handoff") return Promise.reject(new Error("disk full"));
      return Promise.resolve();
    });
    await expect(stopAllAndHandoff([session("disk", "Disk")], "limit")).rejects.toThrow("disk full");
    expect(invoke).toHaveBeenCalledWith("agent_cancel", { sessionId: "disk", turnId: null });
  });

  it("does not stop the same turn twice while cancel is being acknowledged, but can stop a new turn", async () => {
    let paused = false;
    let turn = "first";
    invoke.mockImplementation((command: string) => {
      if (command === "agent_get_snapshot") return Promise.resolve({ ...snapshot("working"), items: [{ ...message("user", "user", "Do it"), turnId: turn }] });
      if (command === "agent_queue") return Promise.resolve({ items: [], paused });
      if (command === "agent_queue_set_paused") paused = true;
      return Promise.resolve();
    });
    const chats = [session("slow-cancel", "Slow cancel")];
    await stopAllAndHandoff(chats, "five-hour");
    expect(await stopAllAndHandoff(chats, "weekly")).toEqual([]);
    turn = "next";
    expect(await stopAllAndHandoff(chats, "another crossing")).toHaveLength(1);
    expect(invoke.mock.calls.filter(([command]) => command === "agent_write_handoff")).toHaveLength(2);
  });

  it("shows the chat as working while its handoff is written, and not after", async () => {
    let release: (() => void) | undefined;
    const writing = new Promise<{ byModel: boolean }>((resolve) => { release = () => resolve({ byModel: true }); });
    invoke.mockImplementation((command: string) => {
      if (command === "agent_get_snapshot") return Promise.resolve(snapshot("working"));
      if (command === "agent_queue") return Promise.resolve({ items: [], paused: false });
      if (command === "agent_write_handoff") return writing;
      return Promise.resolve();
    });
    expect(isWritingHandoff("loader")).toBe(false);
    const stopping = stopAllAndHandoff([session("loader", "Loader")], "limit");
    await vi.waitFor(() => expect(isWritingHandoff("loader")).toBe(true));
    release?.();
    await stopping;
    expect(isWritingHandoff("loader")).toBe(false);
  });

  it("stops showing it even when the handoff fails", async () => {
    invoke.mockImplementation((command: string) => {
      if (command === "agent_get_snapshot") return Promise.resolve(snapshot("working"));
      if (command === "agent_queue") return Promise.resolve({ items: [], paused: false });
      if (command === "agent_write_handoff") return Promise.reject(new Error("no"));
      return Promise.resolve();
    });
    await expect(stopAllAndHandoff([session("failing", "Failing")], "limit")).rejects.toThrow("no");
    expect(isWritingHandoff("failing")).toBe(false);
  });

  it("goes on when one chat cannot be read", async () => {
    invoke.mockImplementation((command: string, args: { sessionId: string }) => {
      if (args.sessionId === "gone") return Promise.reject(new Error("not started"));
      if (command === "agent_get_snapshot") return Promise.resolve(snapshot("working"));
      if (command === "agent_queue") return Promise.resolve({ items: [], paused: false });
      return Promise.resolve(undefined);
    });
    const stopped = await stopAllAndHandoff([session("gone", "Gone"), session("ok", "Ok")], "limit");
    expect(stopped.map((item) => item.sessionId)).toEqual(["ok"]);
  });
});

describe("writeHandoffNow", () => {
  const chat = { id: "switching", title: "Switching" } as ChatSession;

  beforeEach(() => {
    invoke.mockReset();
  });

  it("has the model that is being left write it, from the app's note", async () => {
    invoke.mockImplementation((command: string) => {
      if (command === "agent_get_snapshot") {
        return Promise.resolve({ items: [message("1", "user", "Do it")], subagents: [], restoredCount: 0, status: "ready", pendingPermission: null });
      }
      if (command === "agent_queue") return Promise.resolve({ items: [], paused: false });
      return Promise.resolve({ byModel: true });
    });
    expect(await writeHandoffNow(chat, "the user asked for a handoff.")).toBe(true);
    expect(invoke).toHaveBeenCalledWith("agent_write_handoff", {
      sessionId: "switching",
      reason: "the user asked for a handoff.",
      summary: expect.stringContaining("Stopped: the user asked for a handoff."),
    });
    expect(invoke.mock.calls.some(([command]) => command === "agent_cancel")).toBe(false);
  });

  it("has nothing to hand off when nothing was said", async () => {
    invoke.mockImplementation((command: string) => {
      if (command === "agent_get_snapshot") {
        return Promise.resolve({ items: [], subagents: [], restoredCount: 0, status: "ready", pendingPermission: null });
      }
      if (command === "agent_queue") return Promise.resolve({ items: [], paused: false });
      return Promise.resolve();
    });
    expect(await writeHandoffNow(chat, "asked")).toBe(false);
    expect(invoke.mock.calls.some(([command]) => command === "agent_write_handoff")).toBe(false);
  });
});
