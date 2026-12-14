import { useSyncExternalStore } from "react";

/**
 * What this phone remembers about the list, kept apart from the computer: which sessions are
 * pinned and which it hides. Only ids; nothing a chat says. Changing one never touches the computer.
 */
const KEYS = { pinned: "ataraxia-remote-pinned", hidden: "ataraxia-remote-hidden" } as const;
type Kind = keyof typeof KEYS;

const listeners = new Set<() => void>();
const cache = new Map<Kind, ReadonlySet<string>>();

function load(kind: Kind): ReadonlySet<string> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEYS[kind]) ?? "[]");
    return new Set(Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

function get(kind: Kind): ReadonlySet<string> {
  let value = cache.get(kind);
  if (!value) {
    value = load(kind);
    cache.set(kind, value);
  }
  return value;
}

/** Adds or removes ids; the same set object is returned until something really changes, as the store needs. */
export function setMembers(kind: Kind, ids: Iterable<string>, member: boolean): void {
  const next = new Set(get(kind));
  for (const id of ids) {
    if (member) next.add(id);
    else next.delete(id);
  }
  const current = get(kind);
  if (next.size === current.size && [...next].every((id) => current.has(id))) {
    return;
  }
  cache.set(kind, next);
  try {
    localStorage.setItem(KEYS[kind], JSON.stringify([...next]));
  } catch {
    // Storage full or blocked: the change lasts until the page closes.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function usePinned(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => get("pinned"));
}

export function useHidden(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => get("hidden"));
}

/** For tests: forget what was read so the next read goes to storage. */
export function resetPrefs(): void {
  cache.clear();
}
