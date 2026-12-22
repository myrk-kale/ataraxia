// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { blankRule, type Rule } from "./model";
import { RulesSettings } from "./RulesSettings";
import { resetRulesForTests } from "./store";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

function saved(patch: Partial<Rule>): Rule {
  return {
    ...blankRule(),
    conditions: [{ id: "a", kind: "usage.five_hour", op: ">=", value: 90 }],
    actions: [{ type: "prompt", text: "wrap up" }],
    ...patch,
  };
}

let kept: Rule[] = [];
let host: HTMLDivElement;
let root: Root;
const animations = Object.getOwnPropertyDescriptor(Element.prototype, "getAnimations");

beforeEach(() => {
  resetRulesForTests();
  invoke.mockReset();
  invoke.mockImplementation((command: string, args?: { rules?: Rule[] }) => {
    if (command === "rules_list") return Promise.resolve(kept);
    if (command === "rules_save") {
      kept = args?.rules ?? [];
      return Promise.resolve(kept);
    }
    if (command === "resources_list") return Promise.resolve({ skills: [], mcps: [], problems: [] });
    throw new Error(`Unexpected command ${command}`);
  });
  HTMLElement.prototype.showPopover ??= function () {};
  HTMLElement.prototype.hidePopover ??= function () {};
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
  Object.defineProperty(Element.prototype, "getAnimations", { configurable: true, value: () => [] });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  if (animations) Object.defineProperty(Element.prototype, "getAnimations", animations);
  else Reflect.deleteProperty(Element.prototype, "getAnimations");
});

const render = () => act(async () => root.render(<RulesSettings repository={null} workspace={null} />));
const button = (name: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
const savedCalls = () => invoke.mock.calls.filter(([command]) => command === "rules_save").map(([, args]) => (args as { rules: Rule[] }).rules);

it("says so when there are no rules yet", async () => {
  kept = [];
  await render();
  expect(host.textContent).toContain("No rules yet");
});

it("shows each rule as IF and THEN, with the command in plain sight", async () => {
  kept = [
    saved({
      id: "r1",
      name: "Cool down",
      join: "or",
      conditions: [
        { id: "a", kind: "usage.five_hour", op: ">=", value: 90 },
        { id: "b", kind: "context.percent", op: ">", value: 80 },
      ],
      actions: [
        { type: "prompt", text: "wrap up" },
        { type: "shell", command: "say 'limit reached'" },
      ],
    }),
  ];
  await render();
  const text = host.textContent ?? "";
  expect(text).toContain("IF 5-hour usage limit ≥ 90% OR Conversation context used > 80%");
  expect(text).toContain("THEN Send “wrap up”");
  expect(host.querySelector("code")?.textContent).toBe("say 'limit reached'");
});

it("turns a rule off and saves it", async () => {
  kept = [saved({ id: "r1", name: "A", enabled: true })];
  await render();
  const toggle = host.querySelector<HTMLInputElement>('input[type="checkbox"]');
  await act(async () => toggle?.click());
  expect(savedCalls().at(-1)?.[0]).toMatchObject({ id: "r1", enabled: false });
});

it("moves a rule down and deletes another after a second click", async () => {
  kept = [saved({ id: "r1", name: "First" }), saved({ id: "r2", name: "Second" })];
  await render();
  await act(async () => button("Move First down")?.click());
  expect(savedCalls().at(-1)?.map((rule) => rule.id)).toEqual(["r2", "r1"]);

  await act(async () => button("Delete First")?.click());
  expect(savedCalls()).toHaveLength(1);
  const confirm = [...host.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === "Delete");
  await act(async () => confirm?.click());
  expect(savedCalls().at(-1)?.map((rule) => rule.id)).toEqual(["r2"]);
});

it("creates a rule from the form and refuses one that cannot work", async () => {
  kept = [];
  await render();
  await act(async () => {
    [...host.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.includes("New rule"))?.click();
  });
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog).not.toBeNull();
  const submit = () => [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === "Add rule");
  expect(submit()?.disabled).toBe(true);
  expect(document.body.textContent).toContain("Write the message to send.");

  const message = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]');
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    set?.call(message, "Wrap up now");
    message?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(submit()?.disabled).toBe(false);
  await act(async () => submit()?.click());
  expect(savedCalls().at(-1)?.[0]).toMatchObject({
    enabled: true,
    target: "open",
    join: "and",
    conditions: [{ kind: "usage.five_hour", op: ">=", value: 90 }],
    actions: [{ type: "prompt", text: "Wrap up now" }],
  });
  expect(host.textContent).toContain("Send “Wrap up now”");
});

it("saves a message that skips the queue, and says so in the summary", async () => {
  kept = [saved({ id: "r1", name: "Compact", actions: [{ type: "prompt", text: "/compact" }] })];
  await render();
  await act(async () => button("Edit Compact")?.click());
  await act(async () => document.querySelector<HTMLInputElement>('input[aria-label="Send now"]')?.click());
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === "Save rule")?.click());
  expect(savedCalls().at(-1)?.[0]?.actions).toEqual([{ type: "prompt", text: "/compact", now: true }]);
  expect(host.textContent).toContain("Send “/compact” now");
});
