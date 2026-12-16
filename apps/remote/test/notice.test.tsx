// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ClientStatus } from "@ataraxia/remote-core";
import { ConnectionNotice } from "../src/ui/ConnectionNotice";

let status: ClientStatus = { kind: "connected", transport: "relay" };
const retryNow = vi.fn();
vi.mock("../src/lib/connection", () => ({ useConnection: () => ({ status, client: { retryNow } }) }));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  retryNow.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function draw() {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<ConnectionNotice />));
  return { host, root, again: async () => act(async () => root.render(<ConnectionNotice />)) };
}

it("says nothing while the link is made again, and a red bar with a retry only when that is a problem", async () => {
  status = { kind: "connecting", step: "signaling" };
  const { host, again, root } = await draw();
  expect(host.textContent).toBe("");
  // Slow: still connecting after a long while.
  await act(async () => void vi.advanceTimersByTime(13_000));
  expect(host.textContent).toContain("Still trying to reach your computer");
  await act(async () => host.querySelector<HTMLButtonElement>("button")!.click());
  expect(retryNow).toHaveBeenCalledTimes(1);

  status = { kind: "offline", reason: "Lost the connection to the signaling server.", retryAt: null };
  await again();
  expect(host.textContent).toContain("Can't reach your computer");
  expect(host.textContent).not.toContain("signaling");
  expect(host.querySelector('[role="alert"]')?.getAttribute("title")).toContain("signaling");

  status = { kind: "connected", transport: "relay" };
  await again();
  expect(host.textContent).toBe("");
  await act(async () => root.unmount());
  host.remove();
});
