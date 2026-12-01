import { useEffect, useRef } from "react";
import { listenAgentEvents, PROVIDER_LABELS } from "../lib/agent";
import { stopAllAndHandoff } from "../lib/handoff";
import { agentUsage } from "../lib/usage";
import { createLimitGuard, readUsageLimit, type LimitCrossing } from "../lib/usageLimit";
import { workspaceBootstrap, type ChatSession } from "../lib/workspace";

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
export function useUsageLimitStop(sessions: readonly ChatSession[], onError: (message: string) => void) {
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  useEffect(() => {
    const guard = createLimitGuard();
    let disposed = false;
    let unlisten: (() => void) | null = null;

    async function act(crossings: LimitCrossing[]) {
      const resets = crossings.map((item) => item.resetsAt).filter((at): at is number => at !== null);
      const reason = `usage limit reached (${describeCrossings(crossings)}).`;
      try {
        // A scheduled job may have just created a chat in another workspace.
        const snapshot = await workspaceBootstrap().catch(() => null);
        const sessions = new Map(sessionsRef.current.map((session) => [session.id, session]));
        for (const session of [...(snapshot?.sessions ?? []), ...(snapshot?.other_sessions ?? [])]) sessions.set(session.id, session);
        await stopAllAndHandoff([...sessions.values()], reason, {
          resetsAt: resets.length > 0 ? Math.max(...resets) : null,
        });
      } catch (error) {
        if (!disposed) {
          onErrorRef.current(`Could not save the usage-limit handoff: ${String(error)}`);
        }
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
