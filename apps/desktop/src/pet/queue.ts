import { useCallback, useEffect, useRef, useState } from "react";
import { listenAgentEvents, type AgentEvent } from "../lib/agent";
import type { SessionId } from "../lib/workspace";

/** One thing that waits for the person: an agent asking a question, or asking leave to do something. */
export type AttentionItem = {
  /** The request's own id, so the same one is never queued twice. */
  key: string;
  sessionId: SessionId;
  /** The chat it is in. */
  title: string;
  kind: "question" | "permission";
  /** What is asked, in a line or two. */
  text: string;
};

/** The longest line the companion's bubble carries. */
export const TEXT_MAX = 140;

const oneLine = (text: string) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > TEXT_MAX ? `${flat.slice(0, TEXT_MAX - 1).trimEnd()}…` : flat;
};

/** What the bubble says for a request: the question itself, or what the agent wants to run. */
export function describe(event: Extract<AgentEvent, { type: "permission" }>, title: string): AttentionItem {
  const question = event.questions?.find((item) => item.question.trim() !== "");
  return {
    key: event.requestId,
    sessionId: event.sessionId,
    title,
    kind: question ? "question" : "permission",
    text: oneLine(question ? question.question : [event.toolName, event.detail].filter(Boolean).join(": ")),
  };
}

/**
 * What an event of an agent does to the queue. A request goes to the end of it, behind the ones
 * that came first. It leaves when the agent goes on (the person answered), the turn ends or
 * fails: nothing is waiting any more.
 */
export function applyToQueue(
  queue: readonly AttentionItem[],
  event: AgentEvent,
  titleOf: (id: SessionId) => string,
): readonly AttentionItem[] {
  switch (event.type) {
    case "permission":
      return queue.some((item) => item.key === event.requestId) ? queue : [...queue, describe(event, titleOf(event.sessionId))];
    case "status":
      return event.status === "working" ? withoutSession(queue, event.sessionId) : queue;
    case "turnDone":
    case "error":
      return withoutSession(queue, event.sessionId);
    default:
      return queue;
  }
}

/** Takes one request out, because the person was told of it. */
export const dismissed = (queue: readonly AttentionItem[], key: string): readonly AttentionItem[] =>
  queue.some((item) => item.key === key) ? queue.filter((item) => item.key !== key) : queue;

/** Drops what belongs to a chat that is gone or that the person is now looking at. */
export const withoutSession = (queue: readonly AttentionItem[], id: SessionId): readonly AttentionItem[] =>
  queue.some((item) => item.sessionId === id) ? queue.filter((item) => item.sessionId !== id) : queue;

/**
 * What waits for the person across every chat, in the order it came, and whether any agent is
 * working (which the companion shows in how it looks, never in words). A chat the person has on
 * screen, in a window they are using, is not queued: they can see it.
 */
export function useAttentionQueue(
  chats: readonly { id: SessionId; title: string }[],
  viewing: SessionId | null,
): { queue: readonly AttentionItem[]; working: boolean; dismiss: (key: string) => void } {
  const [queue, setQueue] = useState<readonly AttentionItem[]>([]);
  const [busy, setBusy] = useState<ReadonlySet<SessionId>>(new Set());
  const titles = useRef(new Map<SessionId, string>());
  titles.current = new Map(chats.map((chat) => [chat.id, chat.title]));
  const viewingRef = useRef(viewing);
  viewingRef.current = viewing;

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listenAgentEvents((event) => {
      if (event.type === "usage" || !("sessionId" in event)) return;
      const id = event.sessionId;
      if (event.type === "status") {
        setBusy((now) => {
          const next = new Set(now);
          if (event.status === "working" || event.status === "starting") next.add(id);
          else next.delete(id);
          return next.size === now.size && [...next].every((one) => now.has(one)) ? now : next;
        });
      }
      const seen = event.type === "permission" && id === viewingRef.current && document.hasFocus();
      setQueue((now) => (seen ? now : applyToQueue(now, event, (one) => titles.current.get(one) ?? "A chat")));
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // Opening a chat is looking at what it asks.
  useEffect(() => {
    if (viewing) setQueue((now) => withoutSession(now, viewing));
  }, [viewing]);

  // A chat that was deleted asks nothing.
  const alive = chats.map((chat) => chat.id).join("|");
  useEffect(() => {
    const ids = new Set(alive.split("|"));
    setQueue((now) => (now.every((item) => ids.has(item.sessionId)) ? now : now.filter((item) => ids.has(item.sessionId))));
  }, [alive]);

  const dismiss = useCallback((key: string) => setQueue((now) => dismissed(now, key)), []);
  return { queue, working: busy.size > 0, dismiss };
}
