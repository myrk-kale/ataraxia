// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { CommandSettings } from "./CommandSettings";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

it("edits global and workspace CLI whitelists and checks commands without running them", async () => {
  invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    if (command === "command_policy") {
      return { defaults: ["git", "cargo"], global: ["gh"], workspace: ["az"] };
    }
    if (command === "command_policy_check") {
      return "Blocked. `aws` is not in the allowed CLI list.";
    }
    if (command === "command_policy_save") {
      return args?.clis ?? [];
    }
    throw new Error(command);
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  function change(field: HTMLTextAreaElement | HTMLInputElement | null, text: string) {
    if (!field) throw new Error("Missing field");
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set;
    setter?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }
  try {
    await act(async () =>
      root.render(<CommandSettings workspace={{ id: "ws-1", name: "Platform" }} />),
    );
    expect(invoke).toHaveBeenCalledWith("command_policy", { workspaceId: "ws-1" });
    expect(host.textContent).toContain("git");
    expect(host.textContent).toContain("OpenCode stays online");
    expect(host.textContent).toContain("native shell is disabled");
    const globalArea = host.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Global additional CLIs"]',
    );
    const workspaceArea = host.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Workspace additional CLIs"]',
    );
    expect(globalArea?.value).toBe("gh");
    expect(workspaceArea?.value).toBe("az");

    act(() => change(globalArea, "gh\ncurl"));
    act(() => change(workspaceArea, "az\nkubectl"));
    act(() => change(host.querySelector("form input"), "aws s3 ls"));
    await act(async () => host.querySelector<HTMLButtonElement>("form button")?.click());
    expect(invoke).toHaveBeenLastCalledWith("command_policy_check", {
      clis: ["gh", "curl", "az", "kubectl"],
      command: "aws s3 ls",
    });
    expect(host.textContent).toContain("Blocked");

    const saveGlobal = [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "Save global",
    );
    await act(async () => saveGlobal?.click());
    expect(invoke).toHaveBeenLastCalledWith("command_policy_save", {
      scope: "global",
      workspaceId: null,
      clis: ["gh", "curl"],
    });

    const saveWorkspace = [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "Save workspace",
    );
    await act(async () => saveWorkspace?.click());
    expect(invoke).toHaveBeenLastCalledWith("command_policy_save", {
      scope: "workspace",
      workspaceId: "ws-1",
      clis: ["az", "kubectl"],
    });
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
