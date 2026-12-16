// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessRelease } from "../lib/harnessUpdates";
import type { HarnessUpdatesState } from "../lib/useHarnessUpdates";
import { HarnessUpdates } from "./HarnessUpdates";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const claude: HarnessRelease = { provider: "claude", name: "Claude Code", installed: "2.1.325", latest: "2.1.348", outdated: true, command: "claude update" };
const codex: HarnessRelease = { provider: "codex", name: "Codex", installed: "0.167.0", latest: "0.178.0", outdated: true, command: null };

function state(over: Partial<HarnessUpdatesState> = {}): HarnessUpdatesState {
  return { updates: [claude, codex], runs: {}, behind: 2, run: vi.fn(), later: vi.fn(), reopen: vi.fn(), clear: vi.fn(), ...over };
}

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  window.matchMedia = ((query: string) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const show = (value: HarnessUpdatesState) => act(() => root.render(<HarnessUpdates state={value} />));
const button = (name: string) => [...host.querySelectorAll("button")].find((item) => item.textContent === name || item.getAttribute("aria-label") === name);

describe("the card that reminds of newer agents", () => {
  it("says nothing when every agent is up to date", () => {
    show(state({ updates: [], behind: 0 }));
    expect(host.textContent).toBe("");
  });

  it("shows what each agent has and what is out, and updates or puts off one at a time", () => {
    const value = state();
    show(value);
    expect(host.textContent).toContain("New versions of your agents");
    expect(host.textContent).toContain("2.1.325");
    expect(host.textContent).toContain("2.1.348");
    expect(host.querySelector("[aria-hidden=true] pre")?.textContent?.length).toBeGreaterThan(0);
    // Codex was installed in a way that cannot be updated from here: it can only be put off.
    expect(host.querySelector("[data-provider=codex]")?.textContent).toContain("Update it the way you installed it");
    expect(host.querySelectorAll("button[title^='Runs:']")).toHaveLength(1);
    expect(button("Update")?.title).toBe("Runs: claude update");
    act(() => button("Update")?.click());
    expect(value.run).toHaveBeenCalledWith("claude");
    act(() => host.querySelector<HTMLButtonElement>("[data-provider=codex] button")?.click());
    expect(value.later).toHaveBeenCalledWith("codex");
  });

  it("follows an update line by line, and holds the choice back while it runs", () => {
    show(state({ runs: { claude: { kind: "running", line: "Downloading 2.1.348 (84 MB)…" } } }));
    expect(host.querySelector("[data-provider=claude]")?.textContent).toContain("Downloading 2.1.348 (84 MB)…");
    expect(host.textContent).toContain("Chats already open keep the old version until they restart");
    expect(button("Update")).toBeUndefined();
    expect(button("Put off all")).toBeUndefined();
  });

  it("says what version it is on when it ends well, and lets go of the row a while after", () => {
    vi.useFakeTimers();
    const value = state({ runs: { claude: { kind: "done", installed: "2.1.348" } } });
    show(value);
    expect(host.querySelector("[data-provider=claude]")?.textContent).toContain("Now on 2.1.348");
    expect(value.clear).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(7100));
    expect(value.clear).toHaveBeenCalledWith("claude");
  });

  it("says why it failed and offers to try again or close", () => {
    const value = state({ runs: { claude: { kind: "failed", message: "EACCES: permission denied" } } });
    show(value);
    expect(host.querySelector("[data-provider=claude] [role=alert]")?.textContent).toBe("EACCES: permission denied");
    act(() => button("Try again")?.click());
    expect(value.run).toHaveBeenCalledWith("claude");
    act(() => button("Close")?.click());
    expect(value.clear).toHaveBeenCalledWith("claude");
  });
});
