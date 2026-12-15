import { invoke } from "@tauri-apps/api/core";
import { encryptWebPush, utf8 } from "@ataraxia/remote-core";

export type StoredPushSubscription = {
  deviceId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  updatedAt: number;
};

export type PushNotificationPayload = {
  kind: "permission" | "question" | "queue-paused" | "decisions" | "error" | "rate-limit" | "test";
  title: string;
  body: string;
  tag: string;
  url: string;
  sessionId?: string;
};

type AgentEventLike = {
  type: string;
  sessionId?: string;
  toolName?: unknown;
  detail?: unknown;
  questions?: unknown;
  message?: unknown;
};

type InsightEventLike = {
  type?: string;
  sessionId?: string;
  queue?: { paused?: boolean; reason?: string | null; items?: unknown[] };
};

type SessionSummary = {
  id: string;
  kind?: string;
  title: string;
};

const DEDUP_MS = 5_000;

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

export async function sendPushToSubscription(
  sub: StoredPushSubscription,
  payload: PushNotificationPayload,
): Promise<{ ok: boolean; status: number }> {
  const encrypted = await encryptWebPush({ p256dh: sub.p256dh, auth: sub.auth }, utf8(JSON.stringify(payload)));
  return invoke<{ ok: boolean; status: number }>("remote_push_send", {
    deviceId: sub.deviceId,
    endpoint: sub.endpoint,
    bodyBase64: toBase64(encrypted),
    ttl: 86_400,
    urgency: "high",
  });
}

export async function sendTestPush(deviceId: string): Promise<{ ok: boolean; status: number }> {
  const list = await invoke<StoredPushSubscription[]>("remote_push_list");
  const sub = list.find((item) => item.deviceId === deviceId);
  if (!sub) {
    throw new Error("Push notifications are not enabled for this device yet.");
  }
  return sendPushToSubscription(sub, {
    kind: "test",
    title: "Ataraxia Remote",
    body: "Push notifications are working in the background.",
    tag: "ataraxia-test",
    url: "/#/settings",
  });
}

/**
 * Watches desktop agent & insight events from the hidden `?remote` window and sends encrypted
 * Web Push alerts whenever an agent needs a decision, pauses the queue, or hits a blocker.
 */
export function createPushDispatcher() {
  const pausedSessions = new Set<string>();
  const recent = new Map<string, number>();

  function shouldSend(key: string): boolean {
    const now = Date.now();
    const last = recent.get(key) ?? 0;
    if (now - last < DEDUP_MS) {
      return false;
    }
    recent.set(key, now);
    if (recent.size > 100) {
      for (const [k, at] of recent) {
        if (now - at > DEDUP_MS * 4) recent.delete(k);
      }
    }
    return true;
  }

  async function dispatchForSession(
    sessionId: string,
    kind: PushNotificationPayload["kind"],
    prefix: string,
    body: string,
  ): Promise<void> {
    if (!shouldSend(`${sessionId}:${kind}`)) {
      return;
    }
    const list = await invoke<StoredPushSubscription[]>("remote_push_list").catch(() => []);
    if (list.length === 0) {
      return;
    }
    const session = await invoke<SessionSummary>("session_get", { sessionId }).catch(() => null);
    if (!session || (session.kind ?? "chat") !== "chat") {
      return;
    }
    const chatTitle = clip(session.title || "Coding session", 64);
    const payload: PushNotificationPayload = {
      kind,
      title: `${prefix} · ${chatTitle}`,
      body: clip(body, 180),
      tag: `ataraxia:${sessionId}:${kind}`,
      url: `/#/chat/${sessionId}`,
      sessionId,
    };
    await Promise.allSettled(list.map((sub) => sendPushToSubscription(sub, payload)));
  }

  function onAgentEvent(event: AgentEventLike): void {
    const sessionId = typeof event.sessionId === "string" ? event.sessionId : null;
    if (!sessionId) {
      return;
    }
    if (event.type === "permission") {
      const questions = Array.isArray(event.questions) ? event.questions : [];
      if (questions.length > 0) {
        const first = questions[0] as { question?: unknown; header?: unknown } | undefined;
        const text =
          typeof first?.question === "string" && first.question.trim()
            ? first.question
            : typeof first?.header === "string" && first.header.trim()
              ? first.header
              : "The agent has a question for you.";
        void dispatchForSession(sessionId, "question", "Question", text);
      } else {
        const tool = typeof event.toolName === "string" && event.toolName.trim() ? event.toolName : "Command";
        const detail = typeof event.detail === "string" && event.detail.trim() ? `: ${event.detail}` : "";
        void dispatchForSession(sessionId, "permission", "Approval needed", `Approve ${tool}${detail}`);
      }
      return;
    }
    if (event.type === "error") {
      const message =
        typeof event.message === "string" && event.message.trim()
          ? event.message
          : "The agent stopped with an error.";
      void dispatchForSession(sessionId, "error", "Agent error", message);
      return;
    }
    if (event.type === "rateLimited") {
      void dispatchForSession(sessionId, "rate-limit", "Rate limit", "Provider rate limit reached.");
    }
  }

  function onInsightEvent(event: InsightEventLike): void {
    const sessionId = typeof event.sessionId === "string" ? event.sessionId : null;
    if (!sessionId) {
      return;
    }
    if (event.type === "queue") {
      const paused = event.queue?.paused === true;
      if (paused && !pausedSessions.has(sessionId)) {
        pausedSessions.add(sessionId);
        const reason =
          typeof event.queue?.reason === "string" && event.queue.reason.trim()
            ? event.queue.reason
            : "Queue paused — waiting for your decision.";
        void dispatchForSession(sessionId, "queue-paused", "Queue paused", reason);
      } else if (!paused) {
        pausedSessions.delete(sessionId);
      }
      return;
    }
    if (event.type === "decisions") {
      void dispatchForSession(sessionId, "decisions", "Decisions ready", "New decisions are waiting for your verdict.");
    }
  }

  return { onAgentEvent, onInsightEvent };
}
