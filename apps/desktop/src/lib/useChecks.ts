import { useCallback, useEffect, useState } from "react";
import { chatChecks, type ChecksStatus } from "./insights";
import { useInsightEvents } from "./useInsightEvents";
import type { SessionId } from "./workspace";

/** The checks, instructions and skills of a chat's repositories, and how its last passes went. */
export function useChecks(sessionId: SessionId | null): ChecksStatus | null {
  const [status, setStatus] = useState<ChecksStatus | null>(null);
  const load = useCallback(() => {
    if (!sessionId) {
      setStatus(null);
      return;
    }
    chatChecks(sessionId)
      .then(setStatus)
      .catch(() => undefined);
  }, [sessionId]);

  useEffect(() => {
    setStatus(null);
    load();
  }, [load]);

  useInsightEvents((event) => {
    const mine = "sessionId" in event && event.sessionId === sessionId;
    // A turn that changed files may have changed `.agents/` too, so the lists are read again.
    if (mine && (event.type === "checks" || event.type === "changeSummary" || event.type === "cleared")) {
      load();
    }
  });
  return status;
}
