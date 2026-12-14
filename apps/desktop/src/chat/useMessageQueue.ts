import { useCallback, useEffect, useState } from "react";
import { agentQueue, EMPTY_QUEUE, newerQueue, type MessageQueue } from "../lib/agent";
import { listenInsightEvents } from "../lib/insights";
import type { SessionId } from "../lib/workspace";

/**
 * What a chat has waiting for the agent to finish. The queue lives in the backend, so it is read
 * when the chat opens and follows its change events; it keeps going while another chat is open.
 * Every copy that arrives (an event, the answer to a request) replaces it only if it is not older.
 */
export function useMessageQueue(sessionId: SessionId): [MessageQueue, (queue: MessageQueue) => void] {
  const [queue, setQueue] = useState<MessageQueue>(EMPTY_QUEUE);
  const accept = useCallback((next: MessageQueue) => setQueue((current) => newerQueue(current, next)), []);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    setQueue(EMPTY_QUEUE);
    void (async () => {
      unlisten = await listenInsightEvents((event) => {
        if (event.type === "queue" && event.sessionId === sessionId) {
          accept(event.queue);
        }
      });
      if (disposed) {
        unlisten();
        return;
      }
      try {
        const current = await agentQueue(sessionId);
        if (!disposed) {
          accept(current);
        }
      } catch {
        // A queue that cannot be read is shown as empty; adding to it reports the real error.
      }
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [sessionId, accept]);

  return [queue, accept];
}
