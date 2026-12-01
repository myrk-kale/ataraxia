import { useSyncExternalStore } from "react";
import { viewWindow } from "../chat/usageView";
import type { ProviderUsage, UsageWindowKind } from "./usage";
import type { ProviderKind } from "./workspace";

/** What happens when a subscription limit gets close: everything stops and a handoff is written. */
export type UsageLimitPrefs = {
  enabled: boolean;
  /** The share of a limit, in percent, at which it happens. */
  threshold: number;
};

export const MIN_THRESHOLD = 50;
export const MAX_THRESHOLD = 100;
export const DEFAULT_USAGE_LIMIT: UsageLimitPrefs = { enabled: true, threshold: 95 };

const KEY = "ataraxia.usageLimit";

/** Settings as stored, which may be missing or hand-edited, made whole and in range. */
export function normalizeUsageLimit(value: unknown): UsageLimitPrefs {
  const stored = value && typeof value === "object" ? (value as Partial<UsageLimitPrefs>) : {};
  const threshold =
    typeof stored.threshold === "number" && Number.isFinite(stored.threshold) ? stored.threshold : DEFAULT_USAGE_LIMIT.threshold;
  return {
    enabled: typeof stored.enabled === "boolean" ? stored.enabled : DEFAULT_USAGE_LIMIT.enabled,
    threshold: Math.min(MAX_THRESHOLD, Math.max(MIN_THRESHOLD, Math.round(threshold))),
  };
}

function load(): UsageLimitPrefs {
  try {
    const text = window.localStorage.getItem(KEY);
    return normalizeUsageLimit(text ? JSON.parse(text) : null);
  } catch {
    return DEFAULT_USAGE_LIMIT;
  }
}

let current: UsageLimitPrefs | null = null;
const listeners = new Set<() => void>();

export const readUsageLimit = (): UsageLimitPrefs => (current ??= load());

export function setUsageLimit(change: Partial<UsageLimitPrefs>) {
  current = normalizeUsageLimit({ ...readUsageLimit(), ...change });
  try {
    window.localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // Without storage the choice lasts until the window closes.
  }
  listeners.forEach((listener) => listener());
}

/** Forgets what was read, so the next read comes from storage again (for tests). */
export function resetUsageLimit() {
  current = null;
  listeners.forEach((listener) => listener());
}

export function useUsageLimit(): UsageLimitPrefs & { set: (change: Partial<UsageLimitPrefs>) => void } {
  const prefs = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    readUsageLimit,
    () => DEFAULT_USAGE_LIMIT,
  );
  return { ...prefs, set: setUsageLimit };
}

/** One limit that has just reached the threshold. */
export type LimitCrossing = {
  provider: ProviderKind;
  profile: string | null;
  kind: UsageWindowKind;
  /** The limit's name, as the meter says it. */
  name: string;
  percent: number;
  /** When the limit starts over, in Unix seconds. */
  resetsAt: number | null;
};

/**
 * Tells each crossing once. A limit is armed while it is under the threshold; the report that takes
 * it to the threshold is the crossing, and it stays quiet until a report puts it under again (the
 * window started over, or the provider says less is used). `prime` only learns where things stand,
 * so a limit already past the threshold when the app opens is not a crossing.
 */
export function createLimitGuard() {
  const over = new Set<string>();

  function scan(usage: ProviderUsage, now: number, threshold: number, report: boolean): LimitCrossing[] {
    const crossings: LimitCrossing[] = [];
    for (const window of usage.windows) {
      const view = viewWindow(window, now);
      const key = `${usage.provider}|${usage.profile ?? ""}|${window.kind}`;
      if (view.percent < threshold) {
        over.delete(key);
      } else if (!over.has(key)) {
        over.add(key);
        if (report) {
          crossings.push({
            provider: usage.provider,
            profile: usage.profile,
            kind: window.kind,
            name: view.name,
            percent: view.percent,
            resetsAt: window.resetsAt,
          });
        }
      }
    }
    return crossings;
  }

  return {
    observe: (usage: ProviderUsage, now: number, threshold: number) => scan(usage, now, threshold, true),
    prime: (usage: ProviderUsage, now: number, threshold: number) => void scan(usage, now, threshold, false),
  };
}
