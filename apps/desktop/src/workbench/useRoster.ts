import { useCallback, useEffect, useRef, useState } from "react";
import { useInsightEvents } from "../lib/useInsightEvents";
import { multitaskRoster, type RosterEntry } from "../lib/workbench";
import type { WorkspaceId } from "../lib/workspace";

/**
 * Who is on the runs that go on in a workspace. Read again whenever the app says something changed
 * on a workbench or among the chats (a worker was made, a run ended and its workers were cleared).
 */
export function useRoster(
  workspaceId: WorkspaceId | null,
): readonly RosterEntry[] {
  const [saved, setSaved] = useState<{
    workspaceId: WorkspaceId | null;
    entries: readonly RosterEntry[];
  }>({ workspaceId: null, entries: [] });
  const request = useRef(0);
  const load = useCallback(() => {
    const mine = ++request.current;
    if (!workspaceId) {
      setSaved({ workspaceId, entries: [] });
      return;
    }
    multitaskRoster(workspaceId)
      .then((entries) => {
        if (mine === request.current) setSaved({ workspaceId, entries });
      })
      .catch(() => {
        if (mine === request.current) setSaved({ workspaceId, entries: [] });
      });
  }, [workspaceId]);
  useEffect(() => {
    load();
    return () => {
      request.current += 1;
    };
  }, [load]);
  useInsightEvents((event) => {
    if (
      (event.type === "workbench" || event.type === "sessions") &&
      event.workspaceId === workspaceId
    ) {
      load();
    }
  });
  return saved.workspaceId === workspaceId ? saved.entries : [];
}
