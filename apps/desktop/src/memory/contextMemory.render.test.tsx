// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContextView } from "../lib/memory";
import { ContextMemory } from "./ContextMemory";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const view = (over: Partial<ContextView> = {}): ContextView => ({
  kind: "user",
  workspaceId: null,
  body: "likes terse answers",
  version: 3,
  updatedAt: "2026-12-01T10:00:00Z",
  updatedBy: "agent",
  tokens: 7,
  maxTokens: 1000,
  enabled: true,
  history: [{ kind: "user", workspaceId: null, body: "older text", version: 2, updatedAt: "2026-11-30T10:00:00Z", updatedBy: "developer" }],
  ...over,
});

let current: ContextView;
let failWith: string | null = null;
const calls: { cmd: string; args: Record<string, unknown> | undefined }[] = [];

vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => undefined) }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: Record<string, unknown>) => {
    calls.push({ cmd, args });
    if (failWith && cmd === "memory_context_write") {
      return Promise.reject(failWith);
    }
    switch (cmd) {
      case "memory_context_snapshot":
        return Promise.resolve([current]);
      case "memory_context_write":
        current = view({ body: String(args?.body), version: Number(args?.baseVersion) + 1, history: [] });
        return Promise.resolve(current);
      case "memory_context_restore":
        current = view({ body: "older text", version: 4, history: [] });
        return Promise.resolve(current);
      default:
        return Promise.resolve(null);
    }
  },
}));

let host: HTMLDivElement;
let root: Root;
const errors: string[] = [];
const onError = (message: string) => errors.push(message);

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}
function type(field: HTMLTextAreaElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}
const button = (text: string) => [...host.querySelectorAll("button")].find((item) => item.textContent?.trim() === text) as HTMLButtonElement;

beforeEach(async () => {
  current = view();
  failWith = null;
  calls.length = 0;
  errors.length = 0;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<ContextMemory workspaceId={null} onError={onError} />));
  await flush();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("the contextual memory documents in Settings", () => {
  it("shows the text, its size against the limit and its version", () => {
    expect((host.querySelector("textarea") as HTMLTextAreaElement).value).toBe("likes terse answers");
    expect(host.textContent).toContain("/ 1000 tokens · version 3");
  });

  it("saves an edit against the version that was shown", async () => {
    expect(button("Save").disabled).toBe(true);
    await act(async () => type(host.querySelector("textarea")!, "likes terse answers and tests"));
    expect(button("Save").disabled).toBe(false);
    await act(async () => button("Save").click());
    await flush();
    const write = calls.find((call) => call.cmd === "memory_context_write");
    expect(write?.args).toMatchObject({ kind: "user", baseVersion: 3, body: "likes terse answers and tests" });
    expect(button("Save").disabled).toBe(true);
  });

  it("does not let an over-limit text be saved", async () => {
    await act(async () => type(host.querySelector("textarea")!, "x".repeat(3001)));
    expect(button("Save").disabled).toBe(true);
    expect(host.querySelector("[role='alert']")?.textContent).toContain("1001 / 1000");
  });

  it("puts an earlier version back", async () => {
    await act(async () => button("Restore").click());
    await flush();
    expect(calls.find((call) => call.cmd === "memory_context_restore")?.args).toMatchObject({ kind: "user", version: 2 });
    expect((host.querySelector("textarea") as HTMLTextAreaElement).value).toBe("older text");
  });

  it("says why a save failed and keeps what was typed", async () => {
    failWith = "An agent changed this document while you were editing.";
    await act(async () => type(host.querySelector("textarea")!, "my edit"));
    await act(async () => button("Save").click());
    await flush();
    expect(errors).toContain(failWith);
    expect((host.querySelector("textarea") as HTMLTextAreaElement).value).toBe("my edit");
  });
});
