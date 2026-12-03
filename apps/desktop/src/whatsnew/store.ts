import { hasSeenOnboarding } from "../onboarding/store";
import { PAGES } from "./pages";
import type { Slide } from "../onboarding/slides";

/**
 * Which pages of What's new have been seen, kept in the window's storage as a list of page ids. A page
 * is independent of the others: it is marked when it comes on screen, so somebody who leaves halfway
 * is shown only the rest next time, and a page added in a later release is the only one that is new.
 */
export const WHATS_NEW_KEY = "ataraxia.whatsnew.seen";

type Store = Pick<Storage, "getItem" | "setItem">;

function storage(): Store | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function read(store: Store | null): Set<string> {
  try {
    const parsed: unknown = JSON.parse(store?.getItem(WHATS_NEW_KEY) ?? "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : []);
  } catch {
    return new Set();
  }
}

/** The pages not seen yet, in the order they are shown. Without storage nothing can be remembered, so none. */
export function unseenPages(store: Store | null = storage(), pages: readonly Slide[] = PAGES): Slide[] {
  if (!store) {
    return [];
  }
  const seen = read(store);
  return pages.filter((page) => !seen.has(page.id));
}

/**
 * Whether to open What's new at start: only for whoever has been through the welcome tour (the others
 * get the tour, which covers everything) and has a page they have not seen.
 */
export function shouldShowWhatsNew(store: Store | null = storage(), pages: readonly Slide[] = PAGES): boolean {
  return hasSeenOnboarding(store) && unseenPages(store, pages).length > 0;
}

/** Marks some pages as seen (all of them by default), keeping the ones already marked. */
export function markWhatsNewSeen(ids: readonly string[] = PAGES.map((page) => page.id), store: Store | null = storage()): void {
  if (!store) {
    return;
  }
  try {
    const seen = read(store);
    ids.forEach((id) => seen.add(id));
    store.setItem(WHATS_NEW_KEY, JSON.stringify([...seen]));
  } catch {
    // Blocked storage: the pages come back next time, which is the lesser harm.
  }
}
