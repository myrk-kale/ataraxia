// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Onboarding } from "../onboarding/Onboarding";
import { ONBOARDING_KEY } from "../onboarding/store";
import { PAGES } from "./pages";
import { WHATS_NEW_KEY, shouldShowWhatsNew, unseenPages } from "./store";
import { WhatsNew } from "./WhatsNew";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("../onboarding/scenes", () => ({ default: ({ scene }: { scene: string }) => <div data-scene={scene} /> }));

let host: HTMLDivElement;
let root: Root;
const close = vi.fn();
const dialog = () => document.querySelector<HTMLElement>('[aria-label="What\'s new in Ataraxia"]');
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.getAttribute("aria-label") === label || item.textContent?.trim().startsWith(label))!;
const seen = () => new Set<string>(JSON.parse(window.localStorage.getItem(WHATS_NEW_KEY) ?? "[]"));

function show(all = false) {
  act(() => root.render(<WhatsNew all={all} isOpen onClose={close} />));
}

beforeEach(() => {
  close.mockClear();
  window.localStorage.clear();
  window.localStorage.setItem(ONBOARDING_KEY, "1");
  document.documentElement.setAttribute("data-theme", "dark");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("What's new", () => {
  it("opens on the first page of somebody who has seen the tour, in the same dialog as the tour", async () => {
    await act(async () => show());
    expect(dialog()).not.toBeNull();
    expect(dialog()!.textContent).toContain(PAGES[0]!.title);
    expect(dialog()!.textContent).toContain(PAGES[0]!.eyebrow);
    expect(document.querySelector(".bg-black\\/65")).not.toBeNull();
    expect(dialog()!.querySelector("[data-scene]")?.getAttribute("data-scene")).toBe(PAGES[0]!.visual.scene);
  });

  it("marks each page as seen when it comes on screen, and only that page", () => {
    show();
    expect([...seen()]).toEqual([PAGES[0]!.id]);
    act(() => button("Next").click());
    expect(seen()).toEqual(new Set([PAGES[0]!.id, PAGES[1]!.id]));
    expect(shouldShowWhatsNew()).toBe(true);
  });

  it("shows next time only the pages left when it was closed halfway through the last start", () => {
    show();
    act(() => button("Next").click());
    act(() => root.unmount());
    root = createRoot(host);
    expect(unseenPages().map((item) => item.id)).toEqual(PAGES.slice(2).map((item) => item.id));
    show();
    expect(dialog()!.textContent).toContain(PAGES[2]!.title);
    expect(dialog()!.textContent).not.toContain(PAGES[0]!.title);
    expect(document.querySelector('[aria-label="Page 1 of ' + (PAGES.length - 2) + '"]')).not.toBeNull();
  });

  it("skipping closes it and counts every page as seen", () => {
    show();
    act(() => button("Close what's new").click());
    expect(close).toHaveBeenCalledTimes(1);
    expect(shouldShowWhatsNew()).toBe(false);
    expect(seen()).toEqual(new Set(PAGES.map((item) => item.id)));
  });

  it("finishing the last page closes it", () => {
    show();
    act(() => button(`Go to ${PAGES.at(-1)!.title}`).click());
    act(() => button("Got it").click());
    expect(close).toHaveBeenCalledTimes(1);
    expect(shouldShowWhatsNew()).toBe(false);
  });

  it("shows nothing when every page was seen, but the replay shows all of them again", () => {
    window.localStorage.setItem(WHATS_NEW_KEY, JSON.stringify(PAGES.map((item) => item.id)));
    show();
    expect(dialog()).toBeNull();
    show(true);
    expect(dialog()!.textContent).toContain(PAGES[0]!.title);
    expect(document.querySelector('[aria-label="Page 1 of ' + PAGES.length + '"]')).not.toBeNull();
  });
});

describe("the welcome tour and What's new", () => {
  it("finishing the tour counts every page of What's new as seen, since the tour already tells about them", () => {
    window.localStorage.clear();
    act(() => root.render(<Onboarding isOpen onClose={close} />));
    act(() => button("Skip the tour").click());
    expect(seen()).toEqual(new Set(PAGES.map((item) => item.id)));
    expect(shouldShowWhatsNew()).toBe(false);
  });
});
