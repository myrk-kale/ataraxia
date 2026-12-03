import { describe, expect, it } from "vitest";
import { ONBOARDING_KEY } from "../onboarding/store";
import type { Slide } from "../onboarding/slides";
import { PAGES } from "./pages";
import { WHATS_NEW_KEY, markWhatsNewSeen, shouldShowWhatsNew, unseenPages } from "./store";

function memory(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return { getItem: (key: string) => data[key] ?? null, setItem: (key: string, value: string) => void (data[key] = value), data };
}

const page = (id: string): Slide => ({ id, eyebrow: "New", title: id, problem: "", points: [], visual: { scene: "welcome" } });
const THREE = [page("a"), page("b"), page("c")];

describe("the pages", () => {
  it("each have an id of their own, which is what is remembered", () => {
    expect(new Set(PAGES.map((item) => item.id)).size).toBe(PAGES.length);
    expect(new Set(PAGES.map((item) => item.visual.scene)).size).toBe(PAGES.length);
  });
});

describe("which pages of What's new are shown", () => {
  it("is every page to somebody who saw the tour long ago and never saw What's new", () => {
    const store = memory({ [ONBOARDING_KEY]: "1" });
    expect(shouldShowWhatsNew(store, THREE)).toBe(true);
    expect(unseenPages(store, THREE).map((item) => item.id)).toEqual(["a", "b", "c"]);
  });

  it("is only the pages not seen yet, whichever order they were seen in", () => {
    const store = memory({ [ONBOARDING_KEY]: "1" });
    markWhatsNewSeen(["b"], store);
    expect(unseenPages(store, THREE).map((item) => item.id)).toEqual(["a", "c"]);
    markWhatsNewSeen(["a"], store);
    expect(unseenPages(store, THREE).map((item) => item.id)).toEqual(["c"]);
    markWhatsNewSeen(["c"], store);
    expect(shouldShowWhatsNew(store, THREE)).toBe(false);
  });

  it("is only the page a later release adds, once the earlier ones were seen", () => {
    const store = memory({ [ONBOARDING_KEY]: "1" });
    markWhatsNewSeen(["a", "b", "c"], store);
    expect(unseenPages(store, [page("d"), ...THREE]).map((item) => item.id)).toEqual(["d"]);
  });

  it("is not shown to somebody who has not seen the tour: they get the tour, which covers everything", () => {
    expect(shouldShowWhatsNew(memory(), THREE)).toBe(false);
  });

  it("marking keeps what was marked and writes a list of ids", () => {
    const store = memory();
    markWhatsNewSeen(["a"], store);
    markWhatsNewSeen(["b"], store);
    expect(JSON.parse(store.data[WHATS_NEW_KEY]!)).toEqual(["a", "b"]);
    markWhatsNewSeen(undefined, store);
    expect(new Set(JSON.parse(store.data[WHATS_NEW_KEY]!))).toEqual(new Set(["a", "b", ...PAGES.map((item) => item.id)]));
  });

  it("does not trip on a broken mark, or on storage that cannot be used", () => {
    expect(unseenPages(memory({ [WHATS_NEW_KEY]: "{nope" }), THREE)).toHaveLength(3);
    expect(unseenPages(memory({ [WHATS_NEW_KEY]: '{"a":1}' }), THREE)).toHaveLength(3);
    expect(unseenPages(null, THREE)).toEqual([]);
    expect(shouldShowWhatsNew(null, THREE)).toBe(false);
    const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(shouldShowWhatsNew(broken, THREE)).toBe(false);
    expect(() => markWhatsNewSeen(["a"], broken)).not.toThrow();
    expect(() => markWhatsNewSeen(["a"], null)).not.toThrow();
  });
});
