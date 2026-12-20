import { useEffect, useState } from "react";
import { checklistList, type ChecklistItem } from "../lib/agent";
import { listenInsightEvents } from "../lib/insights";
import type { SessionId } from "../lib/workspace";

/**
 * The checklist the chat's agent keeps. It lives in the backend (the agent writes it through a
 * tool), so it is read when the chat opens and follows its change events.
 */
export function useChecklist(sessionId: SessionId): ChecklistItem[] {
  const [items, setItems] = useState<ChecklistItem[]>([]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    setItems([]);
    void (async () => {
      unlisten = await listenInsightEvents((event) => {
        if (event.type === "checklist" && event.sessionId === sessionId) {
          setItems(event.items);
        }
      });
      if (disposed) {
        unlisten();
        return;
      }
      try {
        const current = await checklistList(sessionId);
        if (!disposed) {
          setItems(current ?? []);
        }
      } catch {
        // What cannot be read is shown as no checklist; the next change event corrects it.
      }
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [sessionId]);

  return items;
}
