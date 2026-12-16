// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDLE_ATTRIBUTE, useWindowIdle } from "./useWindowIdle";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Probe() {
  useWindowIdle();
  return null;
}

describe("a window that is not in use", () => {
  let root: Root;
  let host: HTMLDivElement;
  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  it("is marked while it has no focus and unmarked when it has it again", () => {
    const focused = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    act(() => root.render(<Probe />));
    expect(document.documentElement.hasAttribute(IDLE_ATTRIBUTE)).toBe(true);
    focused.mockReturnValue(true);
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(document.documentElement.hasAttribute(IDLE_ATTRIBUTE)).toBe(false);
    focused.mockReturnValue(false);
    act(() => void window.dispatchEvent(new Event("blur")));
    expect(document.documentElement.hasAttribute(IDLE_ATTRIBUTE)).toBe(true);
  });

  it("stops only the decoration: the loader, the spinners and the recording dot keep moving", () => {
    const css = readFileSync(resolve(process.cwd(), "src/styles/index.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const rules = [...css.matchAll(/([^{}]*data-window-idle[^{}]*)\{([^}]*)\}/g)].filter(([, , body]) => body.includes("animation-play-state"));
    expect(rules.length).toBeGreaterThan(0);
    for (const [, selectors] of rules) {
      expect(selectors).not.toMatch(/\*/);
      expect(selectors).not.toMatch(/cg-loader|animate-spin|cg-rec-dot/);
      expect(selectors).toContain(".ascii-drift");
    }
  });
});
