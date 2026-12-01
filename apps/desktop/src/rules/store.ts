import { useSyncExternalStore } from "react";
import { rulesList, rulesSave } from "../lib/rules";
import { parseRules, type Rule } from "./model";

export type RuleLogEntry = {
  id: string;
  /** Milliseconds since the epoch. */
  at: number;
  ruleId: string;
  ruleName: string;
  chatTitle: string;
  ok: boolean;
  message: string;
  /** More to read, such as the handoff of each chat that was stopped. */
  detail?: string;
};

const MAX_LOG = 50;

type State = { rules: Rule[]; loaded: boolean; log: RuleLogEntry[] };

let state: State = { rules: [], loaded: false, log: [] };
const listeners = new Set<() => void>();
let loading: Promise<void> | null = null;

function set(next: Partial<State>) {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Reads the saved rules once; everything that needs them asks, and they are shared. */
export function loadRules(): Promise<void> {
  loading ??= rulesList()
    .then((raw) => set({ rules: parseRules(raw), loaded: true }))
    .catch((err: unknown) => {
      loading = null;
      throw err;
    });
  return loading;
}

/** Saves the whole list. What is shown changes only once the app has kept it. */
export async function saveRules(next: Rule[]): Promise<void> {
  set({ rules: parseRules(await rulesSave(next)), loaded: true });
}

export function rulesSnapshot(): Rule[] {
  return state.rules;
}

export function logRuleRun(entry: Omit<RuleLogEntry, "id">) {
  set({ log: [{ ...entry, id: `${entry.at}-${state.log.length}` }, ...state.log].slice(0, MAX_LOG) });
}

export function useRules(): { rules: Rule[]; loaded: boolean } {
  const rules = useSyncExternalStore(subscribe, () => state.rules);
  const loaded = useSyncExternalStore(subscribe, () => state.loaded);
  return { rules, loaded };
}

export function useRuleLog(): RuleLogEntry[] {
  return useSyncExternalStore(subscribe, () => state.log);
}

export function resetRulesForTests() {
  state = { rules: [], loaded: false, log: [] };
  loading = null;
}
