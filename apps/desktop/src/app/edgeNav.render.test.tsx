// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EdgeNav } from "./EdgeNav";
import { nextSpace, SPACES } from "./spaces";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("the dots that move between spaces", () => {
  it("has a dot for each space, and steps through them in a circle", () => {
    expect(SPACES.map((space) => space.id)).toEqual(["chat", "code", "browser"]);
    expect(nextSpace("browser", 1)).toBe("chat");
    expect(nextSpace("chat", -1)).toBe("browser");
  });

  it("says in words, and with a mark, that something waits for the person in a space", async () => {
    const onSelect = vi.fn();
    await act(async () => root.render(<EdgeNav attention={{ code: 2 }} space="chat" onSelect={onSelect} />));
    const waiting = host.querySelector<HTMLButtonElement>('button[aria-label="Code, 2 waiting for you"]');
    expect(waiting).toBeTruthy();
    expect(waiting!.textContent).toContain("Code · 2 waiting for you");
    // Only that dot is marked.
    expect(host.querySelector('button[aria-label="Chat"]')).toBeTruthy();
    expect(host.querySelectorAll("button .bg-cg-amber")).toHaveLength(1);
    await act(async () => waiting!.click());
    expect(onSelect).toHaveBeenCalledWith("code");
  });

  it("marks nothing when nothing waits", async () => {
    await act(async () => root.render(<EdgeNav attention={{ code: 0 }} space="chat" onSelect={() => undefined} />));
    expect(host.querySelector('button[aria-label="Code"]')).toBeTruthy();
    expect(host.querySelectorAll("button .bg-cg-amber")).toHaveLength(0);
  });
});
