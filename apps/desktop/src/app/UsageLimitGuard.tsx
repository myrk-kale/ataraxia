import { useEffect, useRef, useState } from "react";
import { CopyButton } from "../chat/CopyButton";
import { listenAgentEvents, PROVIDER_LABELS } from "../lib/agent";
import { stopAllAndHandoff, type StoppedChat } from "../lib/handoff";
import { agentUsage } from "../lib/usage";
import { createLimitGuard, readUsageLimit, type LimitCrossing } from "../lib/usageLimit";
import type { ChatSession, SessionId } from "../lib/workspace";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Overlay";

export type LimitStop = { crossings: LimitCrossing[]; stopped: StoppedChat[] };

/** "Claude's 5-hour limit is at 96%", for the several limits that crossed together. */
export function describeCrossings(crossings: readonly LimitCrossing[]): string {
  return crossings
    .map((item) => `${PROVIDER_LABELS[item.provider]}: ${item.name.toLowerCase()} at ${item.percent}%`)
    .join("; ");
}

/**
 * Watches the limits every provider reports, for the whole window. When one reaches the threshold
 * set in Settings it stops all work and writes a handoff, once for that crossing; the limit has
 * to drop under the threshold before it can act again.
 */
export function useUsageLimitStop(sessions: readonly ChatSession[], onStop: (stop: LimitStop) => void) {
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const onStopRef = useRef(onStop);
  onStopRef.current = onStop;

  useEffect(() => {
    const guard = createLimitGuard();
    let disposed = false;
    let unlisten: (() => void) | null = null;

    async function act(crossings: LimitCrossing[]) {
      const resets = crossings.map((item) => item.resetsAt).filter((at): at is number => at !== null);
      const reason = `usage limit reached (${describeCrossings(crossings)}).`;
      const stopped = await stopAllAndHandoff(sessionsRef.current, reason, {
        resetsAt: resets.length > 0 ? Math.max(...resets) : null,
      });
      if (!disposed) {
        onStopRef.current({ crossings, stopped });
      }
    }

    void (async () => {
      unlisten = await listenAgentEvents((event) => {
        if (event.type !== "usage") {
          return;
        }
        const { enabled, threshold } = readUsageLimit();
        const now = Math.floor(Date.now() / 1000);
        if (!enabled) {
          guard.prime(event.usage, now, threshold);
          return;
        }
        const crossings = guard.observe(event.usage, now, threshold);
        if (crossings.length > 0) {
          void act(crossings);
        }
      });
      if (disposed) {
        unlisten();
        return;
      }
      try {
        const known = await agentUsage();
        const now = Math.floor(Date.now() / 1000);
        // Where the limits stood when the app opened is not a crossing.
        known.forEach((item) => guard.prime(item, now, readUsageLimit().threshold));
      } catch {
        // The limits are a convenience; the app works without them.
      }
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
}

/** What the person is told when the limit stopped everything, with each chat's handoff to take. */
export function UsageLimitNotice({
  stop,
  onOpenSession,
  onClose,
}: {
  stop: LimitStop | null;
  onOpenSession: (id: SessionId) => void;
  onClose: () => void;
}) {
  const [shown, setShown] = useState<LimitStop | null>(stop);
  useEffect(() => {
    if (stop) {
      setShown(stop);
    }
  }, [stop]);
  const current = stop ?? shown;
  if (!current) {
    return null;
  }
  const { crossings, stopped } = current;
  return (
    <Dialog isOpen={stop !== null} label="Usage limit reached" size="lg" onClose={onClose}>
      <div className="flex max-h-[80vh] flex-col gap-4 p-6">
        <header className="flex flex-col gap-1">
          <h2 className="text-heading font-semibold text-cg-ink">Usage limit reached</h2>
          <p className="text-ui text-cg-muted-strong">{describeCrossings(crossings)}.</p>
          <p className="text-small text-cg-muted">
            {stopped.length === 0
              ? "Nothing was running, so there was nothing to stop."
              : `${stopped.length === 1 ? "The chat that was working was stopped and its queue held" : `${stopped.length} chats that were working were stopped and their queues held`}. Each has a handoff to continue from once the limit resets.`}
          </p>
        </header>
        <ul className="flex min-h-0 flex-col gap-3 overflow-y-auto">
          {stopped.map((item) => (
            <li key={item.sessionId} className="flex flex-col gap-2 rounded-cg-md border border-cg-line p-3">
              <div className="flex items-center justify-between gap-3">
                <h3 className="min-w-0 truncate text-ui font-medium text-cg-ink">{item.title}</h3>
                <div className="flex flex-none items-center gap-2">
                  <CopyButton inline label="Copy handoff" read={() => ({ text: item.handoff })} what={`handoff of ${item.title}`} />
                  <Button size="sm" onClick={() => onOpenSession(item.sessionId)}>
                    Open chat
                  </Button>
                </div>
              </div>
              <pre className="max-h-48 overflow-y-auto text-small leading-5 whitespace-pre-wrap text-cg-muted-strong">{item.handoff}</pre>
            </li>
          ))}
        </ul>
        <footer className="flex justify-end">
          <Button variant="primary" onClick={onClose}>
            Got it
          </Button>
        </footer>
      </div>
    </Dialog>
  );
}
