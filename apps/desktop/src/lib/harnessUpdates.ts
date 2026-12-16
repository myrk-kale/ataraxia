import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { ProviderKind } from "./workspace";

/** What the app knows about one installed agent CLI and its makers' newest release. */
export type HarnessRelease = {
  provider: ProviderKind;
  name: string;
  /** Null when the version could not be read. */
  installed: string | null;
  /** Null when the newest release could not be looked up. */
  latest: string | null;
  outdated: boolean;
  /** What would run, as it is typed. Null when it cannot be updated from here. */
  command: string | null;
};

export type HarnessUpdateDone = { provider: ProviderKind; ok: boolean; message: string; installed: string | null };

/** The first look waits, so it does not compete with the app opening; then every few hours. */
export const HARNESS_FIRST_CHECK_MS = import.meta.env.DEV ? 1_500 : 25_000;
export const HARNESS_RECHECK_MS = 6 * 60 * 60 * 1000;

export const harnessUpdatesCheck = () => invoke<HarnessRelease[]>("harness_updates_check");
export const harnessUpdateRun = (provider: ProviderKind) => invoke<void>("harness_update_run", { provider });

export const onHarnessUpdates = (handler: (found: HarnessRelease[]) => void): Promise<UnlistenFn> =>
  listen<HarnessRelease[]>("harness://updates", (event) => handler(event.payload));
export const onHarnessUpdateLine = (handler: (line: { provider: ProviderKind; line: string }) => void): Promise<UnlistenFn> =>
  listen<{ provider: ProviderKind; line: string }>("harness://update-line", (event) => handler(event.payload));
export const onHarnessUpdateDone = (handler: (done: HarnessUpdateDone) => void): Promise<UnlistenFn> =>
  listen<HarnessUpdateDone>("harness://update-done", (event) => handler(event.payload));

// "Later" is for one version of one agent: a newer release asks again.
const DISMISSED_KEY = "ataraxia.harnessUpdates.dismissed";
export type Dismissed = Readonly<Partial<Record<ProviderKind, string>>>;

export function loadDismissed(): Dismissed {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(DISMISSED_KEY) ?? "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Dismissed) : {};
  } catch {
    return {};
  }
}

export function saveDismissed(dismissed: Dismissed): void {
  try {
    window.localStorage.setItem(DISMISSED_KEY, JSON.stringify(dismissed));
  } catch {
    // The reminder simply comes back next time.
  }
}

/** The agents to remind the person about: behind, and not put off for the version that is out now. */
export function remindersOf(found: readonly HarnessRelease[], dismissed: Dismissed): HarnessRelease[] {
  return found.filter((item) => item.outdated && item.latest !== null && dismissed[item.provider] !== item.latest);
}
