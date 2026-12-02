import { useCallback, useEffect, useRef, useState } from "react";
import { errorText, useInsightEvents } from "../lib/useInsightEvents";
import { workbenchView, type CrewId, type WorkbenchView } from "../lib/workbench";
import type { SessionId } from "../lib/workspace";
import { LOADING, READY, type LoadState } from "../ui/State";
import { statusOf } from "./model";

/** How often the run is read while it is on screen and an agent is working, and while nothing moves. */
export const BUSY_EVERY_MS = 3_000;
export const CALM_EVERY_MS = 8_000;
/** And while it is not on screen: only to know whether a worker waits for the developer's approval. */
export const BACKGROUND_EVERY_MS = 15_000;

/**
 * The multitask run of a chat, kept fresh: read when the app opens, again whenever the app says
 * something changed, and on a timer (what the workers did to their files is read from git, so it has
 * no event of its own). While the screen is `live` that is every few seconds; away from it, every so
 * often and only while a run goes on, so the nav can say that a worker waits for the developer.
 *
 * A read that fails keeps what is already on screen and says so in `stale`: one hiccup should not
 * wipe what somebody is reading.
 */
export function useWorkbench(workspaceId: string | null, sessionId: SessionId | null, live: boolean, crewId: CrewId | null = null) {
  const [view, setView] = useState<WorkbenchView | null>(null);
  const [state, setState] = useState<LoadState>(LOADING);
  const [stale, setStale] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const current = useRef({ workspaceId, sessionId, crewId });
  const busy = useRef(false);
  const inFlight = useRef(false);
  const again = useRef(false);
  /** Whether a run goes on, once the workspace has been read. */
  const running = useRef<boolean | null>(null);
  const isLive = useRef(live);
  isLive.current = live;

  useEffect(() => {
    current.current = { workspaceId, sessionId, crewId };
    // Another chat is another board; another run of the same chat keeps what is shown until the next read.
    running.current = null;
    setView(null);
    setStale(null);
    setUpdatedAt(null);
    setState(LOADING);
  }, [workspaceId, sessionId]);

  useEffect(() => {
    current.current = { workspaceId, sessionId, crewId };
  }, [workspaceId, sessionId, crewId]);

  const load = useCallback(async () => {
    if (!workspaceId) {
      return;
    }
    // A read already under way is followed by one more, not by a pile of them.
    if (inFlight.current) {
      again.current = true;
      return;
    }
    inFlight.current = true;
    try {
      do {
        again.current = false;
        const asked = current.current;
        try {
          const next = await workbenchView(workspaceId, asked.sessionId, asked.crewId);
          if (current.current.workspaceId !== workspaceId || current.current.sessionId !== asked.sessionId) {
            return;
          }
          // The run was changed while this read was on its way: read again.
          if (current.current.crewId !== asked.crewId) {
            again.current = true;
            continue;
          }
          busy.current = next.crew?.members.some((member) => statusOf(member).tone === "working") ?? false;
          running.current = next.crew !== null && next.crew.state !== "ended";
          setView(next);
          setState(READY);
          setStale(null);
          setUpdatedAt(Date.now());
        } catch (err) {
          if (current.current.workspaceId !== workspaceId || current.current.sessionId !== asked.sessionId) {
            return;
          }
          const message = errorText(err);
          setState((now) => (now.kind === "ready" ? now : { kind: "failed", message }));
          setStale(message);
        }
      } while (again.current);
    } finally {
      inFlight.current = false;
    }
  }, [workspaceId]);

  // Another chat, or another run asked for: read it now.
  useEffect(() => {
    void load();
  }, [sessionId, crewId, load]);

  useEffect(() => {
    if (!workspaceId) {
      return;
    }
    let stopped = false;
    let timer: number | undefined;
    const wait = () => (live ? (busy.current ? BUSY_EVERY_MS : CALM_EVERY_MS) : BACKGROUND_EVERY_MS);
    const tick = () => {
      if (stopped) {
        return;
      }
      if (!document.hidden && (live || running.current !== false)) {
        void load();
      }
      timer = window.setTimeout(tick, wait());
    };
    void load();
    timer = window.setTimeout(tick, live ? BUSY_EVERY_MS : BACKGROUND_EVERY_MS);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [workspaceId, live, load]);

  // A run that begins, a worker made, a message posted: the app says so, and it is read at once.
  useInsightEvents((event) => {
    if (event.type === "workbench" && event.workspaceId === current.current.workspaceId) {
      void load();
    }
  });

  return { view, state, stale, updatedAt, reload: load };
}

/** The time, ticking every `every` ms while `active`, so "3 min ago" keeps up without a read. */
export function useNow(active: boolean, every = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) {
      return;
    }
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), every);
    return () => window.clearInterval(timer);
  }, [active, every]);
  return now;
}

/** What the screen reads from the board. */
export type WorkbenchBoard = ReturnType<typeof useWorkbench>;
