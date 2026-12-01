import { useCallback, useEffect, useState } from "react";
import { useInsightEvents } from "../lib/useInsightEvents";
import { multitaskState, type MultitaskState } from "../lib/workbench";

/**
 * Where a chat stands on multitask: the manager of a run, a worker of one, or neither. Read when the
 * chat opens and again whenever the app says something changed on a workbench (a run began or ended,
 * a worker was made); `set` is for the one that just did it.
 */
export function useMultitask(sessionId: string) {
  const [state, setState] = useState<MultitaskState | null>(null);
  const load = useCallback(() => {
    multitaskState(sessionId)
      .then(setState)
      .catch(() => setState(null));
  }, [sessionId]);
  useEffect(() => {
    setState(null);
    load();
  }, [load]);
  useInsightEvents((event) => {
    if (event.type === "workbench") {
      load();
    }
  });
  return { state, set: setState };
}
