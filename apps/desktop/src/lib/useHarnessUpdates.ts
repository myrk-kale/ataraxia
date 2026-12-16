import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  HARNESS_FIRST_CHECK_MS,
  HARNESS_RECHECK_MS,
  harnessUpdateRun,
  harnessUpdatesCheck,
  loadDismissed,
  onHarnessUpdateDone,
  onHarnessUpdateLine,
  onHarnessUpdates,
  remindersOf,
  saveDismissed,
  type Dismissed,
  type HarnessRelease,
} from "./harnessUpdates";
import { errorText } from "./useInsightEvents";
import type { ProviderKind } from "./workspace";

/** Where one agent's update stands, as the card shows it. */
export type UpdateRun =
  | { kind: "running"; line: string | null }
  | { kind: "done"; installed: string | null }
  | { kind: "failed"; message: string };

/**
 * The newer releases of the agents installed here: looked up a little after the app opens and every
 * few hours, quietly (offline, nothing is said). `updates` is what to remind the person of; `run`
 * updates one agent and follows it until it ends; `later` puts one release off, and `reopen` brings
 * the reminders back.
 */
export function useHarnessUpdates() {
  const [found, setFound] = useState<HarnessRelease[]>([]);
  const [dismissed, setDismissed] = useState<Dismissed>(loadDismissed);
  const [runs, setRuns] = useState<Partial<Record<ProviderKind, UpdateRun>>>({});
  // What was being updated stays on the card until it is read, even though it is no longer outdated.
  const [shown, setShown] = useState<readonly ProviderKind[]>([]);
  const running = useRef(false);
  running.current = Object.values(runs).some((run) => run.kind === "running");

  useEffect(() => {
    let live = true;
    function look() {
      if (running.current) {
        return;
      }
      harnessUpdatesCheck()
        .then((next) => live && setFound(next))
        .catch(() => {
          // Offline, or nothing to read: the next look tries again.
        });
    }
    const first = window.setTimeout(look, HARNESS_FIRST_CHECK_MS);
    const again = window.setInterval(look, HARNESS_RECHECK_MS);
    return () => {
      live = false;
      window.clearTimeout(first);
      window.clearInterval(again);
    };
  }, []);

  useEffect(() => {
    let live = true;
    const stops: (() => void)[] = [];
    const keep = (listening: Promise<() => void>) =>
      void listening.then((stop) => (live ? stops.push(stop) : stop()));
    keep(onHarnessUpdates((next) => live && setFound(next)));
    keep(
      onHarnessUpdateLine(({ provider, line }) =>
        live && setRuns((current) => (current[provider]?.kind === "running" ? { ...current, [provider]: { kind: "running", line } } : current)),
      ),
    );
    keep(
      onHarnessUpdateDone((done) =>
        live &&
        setRuns((current) => ({
          ...current,
          [done.provider]: done.ok ? { kind: "done", installed: done.installed } : { kind: "failed", message: done.message },
        })),
      ),
    );
    return () => {
      live = false;
      stops.forEach((stop) => stop());
    };
  }, []);

  const run = useCallback((provider: ProviderKind) => {
    setRuns((current) => ({ ...current, [provider]: { kind: "running", line: null } }));
    setShown((current) => (current.includes(provider) ? current : [...current, provider]));
    harnessUpdateRun(provider).catch((err: unknown) =>
      setRuns((current) => ({ ...current, [provider]: { kind: "failed", message: errorText(err) } })),
    );
  }, []);

  const later = useCallback(
    (provider: ProviderKind) => {
      const release = found.find((item) => item.provider === provider);
      if (!release?.latest) {
        return;
      }
      setDismissed((current) => {
        const next = { ...current, [provider]: release.latest! };
        saveDismissed(next);
        return next;
      });
    },
    [found],
  );

  const reopen = useCallback(() => {
    setDismissed({});
    saveDismissed({});
  }, []);

  /** An update that ended is read, then the row goes. */
  const clear = useCallback((provider: ProviderKind) => {
    setRuns((current) => {
      const { [provider]: _gone, ...rest } = current;
      return rest;
    });
    setShown((current) => current.filter((item) => item !== provider));
  }, []);

  const updates = useMemo(() => {
    const due = remindersOf(found, dismissed);
    // In the order they were found, so a row does not jump when its update ends.
    return found.filter((item) => shown.includes(item.provider) || due.some((other) => other.provider === item.provider));
  }, [found, dismissed, shown]);

  /** How many agents are behind, whether or not they were put off. */
  const behind = found.filter((item) => item.outdated).length;

  return { updates, runs, behind, run, later, reopen, clear };
}

export type HarnessUpdatesState = ReturnType<typeof useHarnessUpdates>;
