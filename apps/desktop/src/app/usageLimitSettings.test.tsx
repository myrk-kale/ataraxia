// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import { readUsageLimit, resetUsageLimit } from "../lib/usageLimit";
import { UsageLimitPanel } from "./UsageLimitSettings";
import { UsageLimitNotice } from "./UsageLimitGuard";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
// The real dialog is a portal with focus handling that jsdom does not need to prove here.
vi.mock("../ui/Overlay", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../ui/Overlay")>()),
  Dialog: ({ isOpen, children }: { isOpen: boolean; children: ReactNode }) => (isOpen ? <div role="dialog">{children}</div> : null),
}));

beforeEach(() => {
  window.localStorage.clear();
  resetUsageLimit();
});

function change(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

it("shows 95 by default, saves a new level and can be turned off", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<UsageLimitPanel />));
    const slider = host.querySelector<HTMLInputElement>('input[type="range"]');
    expect(slider?.value).toBe("95");
    expect(slider?.min).toBe("50");
    expect(slider?.max).toBe("100");
    expect(host.textContent).toContain("95%");

    await act(async () => change(slider!, "80"));
    expect(readUsageLimit().threshold).toBe(80);
    expect(JSON.parse(window.localStorage.getItem("ataraxia.usageLimit") ?? "{}")).toEqual({ enabled: true, threshold: 80 });
    expect(host.textContent).toContain("80%");

    const toggle = host.querySelector<HTMLInputElement>('input[type="checkbox"], [role="switch"]');
    await act(async () => toggle?.click());
    expect(readUsageLimit().enabled).toBe(false);
    expect(host.querySelector<HTMLInputElement>('input[type="range"]')?.disabled).toBe(true);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("tells the developer what stopped and gives each handoff", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const opened: string[] = [];
  await act(async () =>
    root.render(
      <UsageLimitNotice
      stop={{
        crossings: [{ provider: "claude", profile: null, kind: "five_hour", name: "5-hour limit", percent: 96, resetsAt: null }],
        stopped: [{ sessionId: "s", title: "Fix the parser", handoff: "# Handoff: Fix the parser" }],
      }}
      onClose={() => undefined}
      onOpenSession={(id) => opened.push(id)}
    />,
    ),
  );
  try {
    const text = host.textContent ?? "";
    expect(text).toContain("Usage limit reached");
    expect(text).toContain("Claude Code: 5-hour limit at 96%");
    expect(text).toContain("Fix the parser");
    expect(text).toContain("Copy handoff");
    const open = [...host.querySelectorAll("button")].find((item) => item.textContent === "Open chat");
    act(() => open?.click());
    expect(opened).toEqual(["s"]);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
