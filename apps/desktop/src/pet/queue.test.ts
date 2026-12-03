import { describe, expect, it } from "vitest";
import type { AgentEvent } from "../lib/agent";
import type { SessionId } from "../lib/workspace";
import { applyToQueue, describe as describeRequest, dismissed, TEXT_MAX, withoutSession, type AttentionItem } from "./queue";

const a = "a" as SessionId;
const b = "b" as SessionId;
const title = (id: SessionId) => (id === a ? "Alpha" : "Beta");

const permission = (sessionId: SessionId, requestId: string, over: Partial<Extract<AgentEvent, { type: "permission" }>> = {}): AgentEvent => ({
  type: "permission",
  sessionId,
  turnId: "t",
  requestId,
  toolName: "Bash",
  detail: "rm -rf build",
  ...over,
});

describe("what waits for the person", () => {
  it("queues requests in the order they came, each once", () => {
    let queue: readonly AttentionItem[] = [];
    queue = applyToQueue(queue, permission(a, "1"), title);
    queue = applyToQueue(queue, permission(b, "2"), title);
    queue = applyToQueue(queue, permission(a, "1"), title);
    expect(queue.map((item) => item.key)).toEqual(["1", "2"]);
  });

  it("says a permission by what the agent wants to run, and a question by the question", () => {
    expect(describeRequest(permission(a, "1") as never, "Alpha")).toMatchObject({ kind: "permission", text: "Bash: rm -rf build", title: "Alpha" });
    const asked = permission(a, "2", { questions: [{ question: "Which branch?", header: "", options: [], multiSelect: false }] }) as never;
    expect(describeRequest(asked, "Alpha")).toMatchObject({ kind: "question", text: "Which branch?" });
  });

  it("keeps the line short", () => {
    const long = permission(a, "1", { detail: "x ".repeat(300) }) as never;
    expect(describeRequest(long, "Alpha").text.length).toBeLessThanOrEqual(TEXT_MAX);
  });

  it("lets a request go when the agent goes on, the turn ends or fails, and only for that chat", () => {
    const base = [permission(a, "1"), permission(b, "2")].reduce<readonly AttentionItem[]>((queue, event) => applyToQueue(queue, event, title), []);
    const worked = applyToQueue(base, { type: "status", sessionId: a, status: "working" }, title);
    expect(worked.map((item) => item.key)).toEqual(["2"]);
    expect(applyToQueue(base, { type: "turnDone", sessionId: b, turnId: "t", ok: true }, title).map((item) => item.key)).toEqual(["1"]);
    expect(applyToQueue(base, { type: "error", sessionId: a, message: "x" }, title).map((item) => item.key)).toEqual(["2"]);
  });

  it("is told nothing of what is not a request: no status, no progress, no finishing", () => {
    const base = applyToQueue([], permission(a, "1"), title);
    expect(applyToQueue(base, { type: "delta", sessionId: b, turnId: "t", role: "assistant", text: "hi" }, title)).toBe(base);
    expect(applyToQueue([], { type: "turnDone", sessionId: b, turnId: "t", ok: true }, title)).toEqual([]);
    expect(applyToQueue([], { type: "status", sessionId: b, status: "ready" }, title)).toEqual([]);
  });

  it("drops what the person was told of, and what belongs to a chat they open", () => {
    const base = [permission(a, "1"), permission(a, "2"), permission(b, "3")].reduce<readonly AttentionItem[]>((queue, event) => applyToQueue(queue, event, title), []);
    expect(dismissed(base, "1").map((item) => item.key)).toEqual(["2", "3"]);
    expect(withoutSession(base, a).map((item) => item.key)).toEqual(["3"]);
    expect(dismissed(base, "nope")).toBe(base);
  });
});
