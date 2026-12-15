import { beforeEach, describe, expect, it, vi } from "vitest";
import { b64u, random } from "@ataraxia/remote-core";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

import { createPushDispatcher } from "./push";

const CHAT = "11111111-1111-4111-8111-111111111111";

async function fakeSub() {
  const kp = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  return {
    deviceId: "dev-1",
    endpoint: "https://fcm.googleapis.com/fcm/send/example",
    p256dh: b64u(pub),
    auth: b64u(random(16)),
    updatedAt: Date.now(),
  };
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
  }
}

beforeEach(() => invoke.mockReset());

describe("background Web Push dispatcher", () => {
  it("dispatches encrypted pushes for permissions, questions, queue pauses and decisions", async () => {
    const sub = await fakeSub();
    invoke.mockImplementation(async (command: string) => {
      if (command === "remote_push_list") return [sub];
      if (command === "session_get") return { id: CHAT, kind: "chat", title: "Fix login" };
      if (command === "remote_push_send") return { ok: true, status: 201 };
      return null;
    });

    const dispatcher = createPushDispatcher();
    dispatcher.onAgentEvent({ type: "permission", sessionId: CHAT, toolName: "Bash", detail: "pnpm test" });
    dispatcher.onAgentEvent({
      type: "permission",
      sessionId: CHAT,
      toolName: "ask_user",
      detail: "",
      questions: [{ question: "Deploy to prod?" }],
    });
    dispatcher.onInsightEvent({ type: "queue", sessionId: CHAT, queue: { paused: true, reason: "Needs decision" } });
    // Duplicate paused update should not re-trigger
    dispatcher.onInsightEvent({ type: "queue", sessionId: CHAT, queue: { paused: true, reason: "Needs decision" } });
    dispatcher.onInsightEvent({ type: "decisions", sessionId: CHAT });

    const sentCalls = () => invoke.mock.calls.filter(([cmd]) => cmd === "remote_push_send");
    await vi.waitFor(() => expect(sentCalls()).toHaveLength(4), { timeout: 5_000 });
    await flush();
    const sent = sentCalls();
    expect(sent).toHaveLength(4);
    for (const [, args] of sent) {
      expect((args as { deviceId: string; endpoint: string; bodyBase64: string }).deviceId).toBe("dev-1");
      expect((args as { bodyBase64: string }).bodyBase64.length).toBeGreaterThan(80);
    }
  });

  it("ignores hidden non-chat sessions (btw, delegate)", async () => {
    const sub = await fakeSub();
    invoke.mockImplementation(async (command: string) => {
      if (command === "remote_push_list") return [sub];
      if (command === "session_get") return { id: CHAT, kind: "btw", title: "Side question" };
      return null;
    });

    const dispatcher = createPushDispatcher();
    dispatcher.onAgentEvent({ type: "permission", sessionId: CHAT, toolName: "Bash", detail: "ls" });
    await flush();
    expect(invoke.mock.calls.filter(([cmd]) => cmd === "remote_push_send")).toHaveLength(0);
  });
});
