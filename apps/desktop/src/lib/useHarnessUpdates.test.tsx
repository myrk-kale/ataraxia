// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessRelease } from "./harnessUpdates";
import { useHarnessUpdates, type HarnessUpdatesState } from "./useHarnessUpdates";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const calls: { cmd: string; args?: Record<string, unknown> }[] = [];
let found: HarnessRelease[] = [];
const listeners = new Map<string, (event: { payload: unknown }) => void>();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: Record<string, unknown>) => {
    calls.push({ cmd, args });
    return Promise.resolve(cmd === "harness_updates_check" ? found : null);
  },
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: (name: string, handler: (event: { payload: unknown }) => void) => {
    listeners.set(name, handler);
    return Promise.resolve(() => listeners.delete(name));
  },
}));

const claude: HarnessRelease = { provider: "claude", name: "Claude Code", installed: "2.1.325", latest: "2.1.348", outdated: true, command: "claude update" };
let current: HarnessUpdatesState;
function Probe() {
  current = useHarnessUpdates();
  return null;
}

let root: Root;
let host: HTMLDivElement;
async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
}
const send = (name: string, payload: unknown) => act(() => void listeners.get(name)?.({ payload }));

beforeEach(async () => {
  vi.useFakeTimers();
  window.localStorage.clear();
  calls.length = 0;
  listeners.clear();
  found = [claude];
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(<Probe />));
  await settle();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe("the reminders of newer agents", () => {
  it("looks soon after the app opens and offers what is behind", () => {
    expect(calls.filter((call) => call.cmd === "harness_updates_check")).toHaveLength(1);
    expect(current.updates.map((item) => item.provider)).toEqual(["claude"]);
    expect(current.behind).toBe(1);
  });

  it("puts a release off, keeps it off, and brings it back when asked", async () => {
    act(() => current.later("claude"));
    expect(current.updates).toEqual([]);
    expect(current.behind).toBe(1);
    expect(JSON.parse(window.localStorage.getItem("ataraxia.harnessUpdates.dismissed") ?? "{}")).toEqual({ claude: "2.1.348" });
    act(() => current.reopen());
    expect(current.updates).toHaveLength(1);
  });

  it("follows an update from its first line to its end, keeps the row until it is read, then lets it go", () => {
    act(() => current.run("claude"));
    expect(calls.at(-1)).toEqual({ cmd: "harness_update_run", args: { provider: "claude" } });
    expect(current.runs.claude).toEqual({ kind: "running", line: null });
    send("harness://update-line", { provider: "claude", line: "Installing…" });
    expect(current.runs.claude).toEqual({ kind: "running", line: "Installing…" });
    // Up to date now, yet still on the card, saying so.
    send("harness://updates", [{ ...claude, installed: "2.1.348", outdated: false }]);
    send("harness://update-done", { provider: "claude", ok: true, message: "ok", installed: "2.1.348" });
    expect(current.runs.claude).toEqual({ kind: "done", installed: "2.1.348" });
    expect(current.updates.map((item) => item.provider)).toEqual(["claude"]);
    act(() => current.clear("claude"));
    expect(current.updates).toEqual([]);
    expect(current.behind).toBe(0);
  });

  it("keeps the failure to be read, and does not look again while an update runs", async () => {
    act(() => current.run("claude"));
    send("harness://update-done", { provider: "claude", ok: false, message: "EACCES", installed: null });
    expect(current.runs.claude).toEqual({ kind: "failed", message: "EACCES" });
    act(() => current.run("claude"));
    const looks = calls.filter((call) => call.cmd === "harness_updates_check").length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000 + 1000);
    });
    expect(calls.filter((call) => call.cmd === "harness_updates_check")).toHaveLength(looks);
  });
});
