import { describe, expect, it } from "vitest";
import type { ChatView } from "@ataraxia/remote-core";
import { initialState, reducer, type ChatState } from "./model";

const view: ChatView = {
  chat: {
    id: "c1",
    title: "Fix the build",
    provider: "claude",
    status: "ready",
    model: null,
    workspaceId: null,
    repositoryId: "r",
    worktreeId: "w",
    updatedAt: "2026-12-10T10:00:00Z",
    lastOpenedAt: null,
  },
  items: [{ kind: "message", id: "m1", role: "user", text: "hi", turnId: "t0" }],
  hiddenEarlier: 0,
  status: "ready",
  pendingPermission: null,
  contextUsage: null,
  queue: [],
  options: null,
};

const loaded = (): ChatState => reducer(initialState, { type: "loaded", view });
const event = (state: ChatState, body: Record<string, unknown>) =>
  reducer(state, { type: "event", event: { sessionId: "c1", ...body } as never });

describe("the phone's transcript", () => {
  it("loads the computer's view", () => {
    const state = loaded();
    expect(state.loaded).toBe(true);
    expect(state.title).toBe("Fix the build");
    expect(state.items).toHaveLength(1);
  });

  it("streams a reply into one message", () => {
    let state = loaded();
    state = event(state, { type: "delta", turnId: "t1", role: "assistant", text: "Hel" });
    state = event(state, { type: "delta", turnId: "t1", role: "assistant", text: "lo" });
    const last = state.items.at(-1)!;
    expect(last.kind === "message" && last.text).toBe("Hello");
    expect(state.items).toHaveLength(2);
  });

  it("starts another message when the role or the turn changes", () => {
    let state = loaded();
    state = event(state, { type: "delta", turnId: "t1", role: "reasoning", text: "hm" });
    state = event(state, { type: "delta", turnId: "t1", role: "assistant", text: "ok" });
    state = event(state, { type: "delta", turnId: "t2", role: "assistant", text: "again" });
    expect(state.items).toHaveLength(4);
  });

  it("shows a message at once and lets the computer's report take its place", () => {
    let state = loaded();
    state = reducer(state, { type: "optimistic", id: "local-1", text: "run the tests" });
    expect(state.status).toBe("working");
    expect(state.items.at(-1)).toMatchObject({ pending: true, role: "user" });
    state = event(state, { type: "delta", turnId: "t9", role: "user", text: "run the tests" });
    expect(state.items).toHaveLength(2);
    expect(state.items.at(-1)).toMatchObject({ pending: false, turnId: "t9" });
  });

  it("takes a message back when the send failed", () => {
    let state = reducer(loaded(), { type: "optimistic", id: "local-1", text: "x" });
    state = reducer(state, { type: "rollback", id: "local-1" });
    expect(state.items).toHaveLength(1);
    expect(state.status).toBe("ready");
  });

  it("follows a tool from its call to its result, and settles one the turn left open", () => {
    let state = loaded();
    state = event(state, { type: "tool", turnId: "t1", callId: "a", name: "Bash", input: "{}" });
    state = event(state, { type: "tool", turnId: "t1", callId: "b", name: "Read", input: "{}" });
    state = event(state, { type: "toolResult", callId: "a", output: "done", ok: true });
    state = event(state, { type: "turnDone", turnId: "t1", ok: false });
    const tools = state.items.filter((item) => item.kind === "tool");
    expect(tools[0]).toMatchObject({ status: "done", output: "done" });
    expect(tools[1]).toMatchObject({ status: "failed" });
  });

  it("asks for a permission and stops asking when the status moves on", () => {
    let state = loaded();
    state = event(state, { type: "permission", turnId: "t1", requestId: "q1", toolName: "Bash", detail: "rm -rf x" });
    state = event(state, { type: "status", status: "waiting-permission" });
    expect(state.pending?.requestId).toBe("q1");
    state = event(state, { type: "status", status: "working" });
    expect(state.pending).toBeNull();
  });
});

describe("queue copies", () => {
  it("does not bring back a message that already went out when an older copy arrives last", () => {
    const sent = reducer(initialState, { type: "queue", queue: { items: [], paused: false, revision: 11 } });
    const stale = reducer(sent, {
      type: "queue",
      queue: { items: [{ id: "q1", text: "next" }], paused: false, revision: 10 },
    });
    expect(stale.queue.items).toEqual([]);
    const later = reducer(stale, {
      type: "queue",
      queue: { items: [{ id: "q2", text: "again" }], paused: false, revision: 12 },
    });
    expect(later.queue.items.map((item) => item.id)).toEqual(["q2"]);
  });

  it("skips the messages the app sent the agent without telling the developer", () => {
    const state = event(loaded(), { type: "delta", turnId: "t1", role: "notice", text: "[Checklist] items are open" });
    expect(state.items).toHaveLength(1);
    const shown = reducer(initialState, {
      type: "loaded",
      view: { ...view, items: [...view.items, { kind: "message", id: "n", role: "notice", text: "[Checklist]", turnId: "t1" } as never] },
    });
    expect(shown.items).toHaveLength(1);
  });
});
