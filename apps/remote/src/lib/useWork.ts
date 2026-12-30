import type { RemoteChat } from "@ataraxia/remote-core";
import { useCallback, useEffect, useRef, useState } from "react";
import type { PlanRun } from "../../../desktop/src/lib/planExecute";
import type { CrewDetail, MultitaskState } from "../../../desktop/src/lib/workbench";
import { useConnection } from "./connection";

export type Work = { runs: PlanRun[]; multitask: MultitaskState | null; crew: CrewDetail | null };

/** What the workers do to their files is read from git, so it has no event of its own. */
const CREW_EVERY_MS = 8_000;

/**
 * The mode of an open chat and what it has to show, read again whenever the computer says it changed.
 * `work` stays null until the computer answers, and for good on one too old to be asked.
 */
export function useWork(sessionId: string, chat: RemoteChat | null) {
  const { call, listen, status } = useConnection();
  const connected = status.kind === "connected";
  const [work, setWork] = useState<Work | null>(null);
  const current = useRef(work);
  current.current = work;

  const reload = useCallback(
    () =>
      call("chat.work", { sessionId }).then(
        (next) => setWork(next as Work),
        () => undefined,
      ),
    [call, sessionId],
  );

  // A chat read again (the first time, or after the connection came back) is read with its mode.
  const opened = chat !== null;
  useEffect(() => {
    if (connected && opened) void reload();
  }, [connected, opened, chat, reload]);

  useEffect(
    () =>
      listen((name, data) => {
        const event = data as { sessionId?: string | null; type?: string } | null;
        const mine = event?.sessionId === sessionId;
        if (name === "work" ? mine || event?.sessionId === null : name === "agent" && mine && event?.type === "turnDone") {
          void reload();
        } else if (name === "overview" && current.current?.multitask) {
          void reload();
        }
      }),
    [listen, sessionId, reload],
  );

  const managing = work?.multitask?.role === "manager";
  useEffect(() => {
    if (!managing || !connected) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) void reload();
    }, CREW_EVERY_MS);
    return () => window.clearInterval(timer);
  }, [managing, connected, reload]);

  return { work, reload };
}
