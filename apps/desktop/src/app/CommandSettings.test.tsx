// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { CommandSettings } from "./CommandSettings";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

it("checks draft rules without saving or executing a command", async () => {
  invoke.mockImplementation(async (command: string) => {
    if (command === "command_policy") return { settings: { enabled: true, rules: ["npm test"] }, defaults: ["pwd"] };
    if (command === "command_policy_check") return "Blocked. No matching rule.";
    if (command === "command_policy_save") return;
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
    await act(async () => root.render(<CommandSettings />));
    expect(host.textContent).toContain("pwd");
    expect(host.textContent).toContain("own sandbox");
    expect(host.querySelector("textarea")?.value).toBe("npm test");
    act(() => change(host.querySelector("textarea"), " cargo check * \n\nnpm test"));
    act(() => change(host.querySelector("form input"), "git push"));
    await act(async () => host.querySelector<HTMLButtonElement>("form button")?.click());
    const rules = ["cargo check *", "npm test"];
    expect(invoke).toHaveBeenLastCalledWith("command_policy_check", { rules, command: "git push" });
    expect(host.textContent).toContain("Blocked");
    expect(invoke).toHaveBeenCalledTimes(2);
    const save = [...host.querySelectorAll("button")].find((button) => button.textContent === "Save changes");
    await act(async () => save?.click());
    expect(invoke).toHaveBeenLastCalledWith("command_policy_save", { settings: { enabled: true, rules } });
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
