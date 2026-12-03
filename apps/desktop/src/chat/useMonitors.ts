import { useEffect, useState } from "react";
import { monitorList, type Monitor } from "../lib/agent";
import { listenInsightEvents } from "../lib/insights";
import type { SessionId } from "../lib/workspace";

/**
 * What a chat is waiting on through monitors. They live in the backend (the agents register them
 * through the local API), so the list is read when the chat opens and follows its change events.
 */
export function useMonitors(sessionId: SessionId): Monitor[] {
  const [monitors, setMonitors] = useState<Monitor[]>([]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    setMonitors([]);
    void (async () => {
      unlisten = await listenInsightEvents((event) => {
        if (event.type === "monitors" && event.sessionId === sessionId) {
          setMonitors(event.monitors);
        }
      });
      if (disposed) {
        unlisten();
        return;
      }
      try {
        const current = await monitorList(sessionId);
        if (!disposed) {
          setMonitors(current ?? []);
        }
      } catch {
        // What cannot be read is shown as nothing waited on; the next change event corrects it.
      }
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [sessionId]);

  return monitors;
}
