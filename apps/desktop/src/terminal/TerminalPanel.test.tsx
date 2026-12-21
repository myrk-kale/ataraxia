// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { TerminalExitEvent, TerminalOutputEvent } from "../lib/terminal";
import { TerminalPanel } from "./TerminalPanel";

const shells = new Map<number, string>();
const output = new Set<(event: TerminalOutputEvent) => void>();
const exits = new Set<(event: TerminalExitEvent) => void>();
const kill = vi.fn(async (id: string) => {
  for (const [tab, session] of shells) {
    if (session === id) shells.delete(tab);
  }
});

vi.mock("../lib/terminal", async (original) => ({
  ...await original<typeof import("../lib/terminal")>(),
  terminalTabs: async () => [...shells.keys()],
  terminalKill: (id: string) => kill(id),
  terminalEnsure: async (worktreeId: string, _: string, __: string, cols: number, rows: number, tab: number) => {
    const sessionId = `shell-${tab}`;
    const created = !shells.has(tab);
    shells.set(tab, sessionId);
    const data = btoa(`prompt-${tab}`);
    for (const listener of output) {
      listener({ worktreeId, sessionId, data, sequence: 1 });
      listener({ worktreeId, sessionId, data: btoa(`:${cols}x${rows}`), sequence: 2 });
    }
    return { sessionId, created, sequence: 1, replay: data };
  },
  listenTerminalOutput: async (listener: (event: TerminalOutputEvent) => void) => {
    output.add(listener);
    return () => output.delete(listener);
  },
  listenTerminalExit: async (listener: (event: TerminalExitEvent) => void) => {
    exits.add(listener);
    return () => exits.delete(listener);
  },
}));

vi.mock("../app/appearance/store", () => ({
  useAppearance: () => ({ kind: "light", fonts: { terminal: { size: 13 } } }),
}));
vi.mock("../app/appearance/fonts", () => ({ familyFor: () => "monospace" }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    options = {};
    host?: HTMLElement;
    open(host: HTMLElement) { this.host = host; }
    write(data: string | Uint8Array) {
      if (typeof data !== "string") this.host?.append(new TextDecoder().decode(data));
    }
    focus() {}
    loadAddon() {}
    attachCustomKeyEventHandler() {}
    onData() {}
    dispose() {}
  },
}));

it("keeps shells across hide, deduplicates replay, and closes only the intended tab", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  Object.defineProperty(document, "fonts", { value: { load: async () => [] }, configurable: true });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const hide = vi.fn();
  const panel = <TerminalPanel cwd="/repo" workspaceName="Sandbox" worktreeId="tree" workspaceId="ws" onClose={hide} />;
  function button(label: string) {
    const el = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    if (!el) throw new Error(label);
    return el;
  }
  const click = (label: string) => act(async () => button(label).click());
  const active = () => container.querySelector('[role="tabpanel"]:not([hidden])')?.textContent;
  try {
    await act(async () => root.render(panel));
    expect(active()).toBe("prompt-1:80x24");
    await click("New terminal");
    expect(active()).toBe("prompt-2:80x24");
    await click("Hide terminal");
    expect(hide).toHaveBeenCalledOnce();
    await act(async () => root.render(null));
    expect(kill).not.toHaveBeenCalled();
    expect(output.size).toBe(0);
    expect(exits.size).toBe(0);
    await act(async () => root.render(panel));
    expect(active()).toBe("prompt-2:80x24");
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[role="tab"]')?.click();
    });
    expect(active()).toBe("prompt-1:80x24");
    await click("Kill terminal 1");
    expect(kill).toHaveBeenCalledWith("shell-1");
    expect(active()).toBe("prompt-2:80x24");
    await act(async () => {
      for (const listener of exits) listener({ worktreeId: "tree", sessionId: "shell-2", code: 0 });
    });
    expect(hide).toHaveBeenCalledTimes(2);
    expect(kill).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
