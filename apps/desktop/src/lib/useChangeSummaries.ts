import { useCallback, useEffect, useState } from "react";
import { chatChangeSummaries, type ChangeSummary } from "./insights";
import { useInsightEvents } from "./useInsightEvents";
import type { SessionId } from "./workspace";

const NONE: ChangeSummary[] = [];

/** The lists of changed files a chat has shown, kept current as it shows new ones. */
export function useChangeSummaries(sessionId: SessionId | null): readonly ChangeSummary[] {
  const [summaries, setSummaries] = useState<ChangeSummary[]>(NONE);
  const load = useCallback(() => {
    if (!sessionId) {
      setSummaries(NONE);
      return;
    }
    chatChangeSummaries(sessionId)
      .then((list) => setSummaries(list.length === 0 ? NONE : list))
      .catch(() => undefined);
  }, [sessionId]);

  useEffect(() => {
    setSummaries(NONE);
    load();
  }, [load]);

  useInsightEvents((event) => {
    if ((event.type === "changeSummary" || event.type === "cleared") && event.sessionId === sessionId) {
      load();
    }
  });
  return summaries;
}
