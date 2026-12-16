import { useEffect, useMemo, useState } from "react";
import type { MemberView, MultitaskState } from "../lib/workbench";
import type { SessionId, WorkspaceId } from "../lib/workspace";
import { useWorkbench } from "./useWorkbench";

/**
 * The workers of the run a chat manages, kept fresh while the chat is open, and which of them is on
 * screen. A chat that is not the manager of a run has none and reads nothing. `pick` is a worker's
 * chat id, or null for the manager's own conversation.
 */
export function useCrew(workspaceId: WorkspaceId | null, sessionId: SessionId, state: MultitaskState | null) {
  const manages = state?.role === "manager";
  const board = useWorkbench(manages ? workspaceId : null, sessionId, true, state?.crewId ?? null);
  const crew = manages ? (board.view?.crew ?? null) : null;
  const workers = useMemo<MemberView[]>(() => crew?.members.filter((member) => member.role === "worker") ?? [], [crew]);
  const [pick, setPick] = useState<SessionId | null>(null);

  // Another chat, or a run that ended and cleared its workers: nobody is open.
  useEffect(() => setPick(null), [sessionId]);
  const open = workers.find((member) => member.sessionId === pick) ?? null;
  useEffect(() => {
    if (pick !== null && open === null && board.view !== null) {
      setPick(null);
    }
  }, [pick, open, board.view]);

  return { crew, workers, open, pick: open?.sessionId ?? null, setPick, reload: board.reload };
}

export type Crew = ReturnType<typeof useCrew>;
