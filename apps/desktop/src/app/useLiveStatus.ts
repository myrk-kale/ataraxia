import { useEffect, useState } from "react";
import { listenAgentEvents } from "../lib/agent";
import type { ChatSession, SessionId, SessionStatus } from "../lib/workspace";

/**
 * What each chat's agent is doing right now, for the chats that are not on screen too: the status the
 * list was read with, moved on by every status the app announces. The chat on screen has its own.
 */
export function useLiveStatus(sessions: readonly Pick<ChatSession, "id" | "status">[]): ReadonlyMap<SessionId, SessionStatus> {
  const [live, setLive] = useState<ReadonlyMap<SessionId, SessionStatus>>(new Map());
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let cancelled = false;
    void listenAgentEvents((event) => {
      if (event.type === "status") {
        setLive((current) => {
          if (current.get(event.sessionId) === event.status) {
            return current;
          }
          const next = new Map(current);
          next.set(event.sessionId, event.status);
          return next;
        });
      }
    }).then((stop) => {
      if (cancelled) {
        stop();
      } else {
        unlisten = stop;
      }
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);
  // A status announced is newer than the one the list was read with; a chat not announced yet
  // keeps the one it was read with.
  const merged = new Map<SessionId, SessionStatus>();
  for (const session of sessions) {
    merged.set(session.id, live.get(session.id) ?? session.status);
  }
  return merged;
}
