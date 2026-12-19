// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OPEN_RULE, ruleSummary, sameRule, toggleTool, type ResourceContext, type ResourceList, type ToolRule } from "../lib/resources";
import { McpToolAccess } from "./McpToolAccess";
import { ResourcesSettings } from "./ResourcesSettings";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const context: ResourceContext = { scope: "global", workspaceId: null, repositoryId: null };
const TOOLS = [
  { name: "search", description: "Find pages." },
  { name: "delete_page", description: "Remove a page for good." },
  { name: "create_page", description: null },
];

let host: HTMLDivElement;
let root: Root;
const animations = Object.getOwnPropertyDescriptor(Element.prototype, "getAnimations");

beforeEach(() => {
  invoke.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  Object.defineProperty(Element.prototype, "getAnimations", { configurable: true, value: () => [] });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  if (animations) Object.defineProperty(Element.prototype, "getAnimations", animations);
});

let latest: ToolRule = OPEN_RULE;
function Harness({ start = OPEN_RULE }: { start?: ToolRule }) {
  const [rule, setRule] = useState(start);
  latest = rule;
  return <McpToolAccess context={context} rule={rule} server="docs" onChange={setRule} />;
}
const tab = (label: string) => [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find((item) => item.textContent === label)!;
const box = (label: string) => host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
const discovered = () => invoke.mock.calls.filter(([command]) => command === "resources_discover_mcp_tools");

describe("the rule of an MCP server's tools", () => {
  it("says nothing and starts no server while everything is allowed, which is the default", async () => {
    await act(async () => root.render(<Harness />));
    expect(host.textContent).toContain("Every tool of this server is allowed");
    expect(host.querySelector('ul[aria-label="Tools"]')).toBeNull();
    expect(discovered()).toHaveLength(0);
  });

  it("lists the tools of the server once a list is chosen, to tick the ones allowed", async () => {
    invoke.mockResolvedValue(TOOLS);
    await act(async () => root.render(<Harness />));
    await act(async () => tab("Only these").click());
    expect(invoke).toHaveBeenCalledWith("resources_discover_mcp_tools", { context, name: "docs", fresh: false });
    expect([...host.querySelectorAll('ul[aria-label="Tools"] li')].map((item) => item.textContent)).toEqual([
      "searchFind pages.",
      "delete_pageRemove a page for good.",
      "create_page",
    ]);
    expect(host.textContent).toContain("0 of 3 allowed");
    await act(async () => box("Allow search").click());
    expect(latest).toEqual({ mode: "allow", names: ["search"] });
    expect(box("Allow search").checked).toBe(true);
    expect(host.textContent).toContain("1 of 3 allowed");
    await act(async () => box("Allow search").click());
    expect(latest.names).toEqual([]);
    expect(host.textContent).toContain("With nothing ticked, agents can use no tool");
  });

  it("ticks what to block when it is every tool except some", async () => {
    invoke.mockResolvedValue(TOOLS);
    await act(async () => root.render(<Harness />));
    await act(async () => tab("All except").click());
    await act(async () => box("Block delete_page").click());
    expect(latest).toEqual({ mode: "deny", names: ["delete_page"] });
    expect(host.textContent).toContain("1 of 3 blocked");
    // The names are kept when the mode changes: the person decides what they mean.
    await act(async () => tab("Only these").click());
    expect(latest).toEqual({ mode: "allow", names: ["delete_page"] });
    expect(discovered()).toHaveLength(1);
  });

  it("selects and clears them all, and lets a name be typed when the server cannot be listed", async () => {
    invoke.mockResolvedValue(TOOLS);
    await act(async () => root.render(<Harness />));
    await act(async () => tab("Only these").click());
    const link = (label: string) => [...host.querySelectorAll("button")].find((item) => item.textContent === label)!;
    await act(async () => link("Select all").click());
    expect(latest.names).toEqual(["create_page", "delete_page", "search"]);
    await act(async () => link("Clear all").click());
    expect(latest.names).toEqual([]);
    act(() => root.unmount());

    root = createRoot(host);
    invoke.mockReset().mockRejectedValue("error[agent]: npm ERR! 404");
    await act(async () => root.render(<Harness start={{ mode: "deny", names: ["old_tool"] }} />));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("npm ERR! 404");
    // A name the rule holds that the server does not offer can be taken out; another can be typed.
    expect(host.textContent).toContain("The server does not offer it now");
    const field = host.querySelector<HTMLInputElement>('input[aria-label="Add a tool by name"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(field, "drop_table");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => link("Add").click());
    expect(latest.names).toEqual(["drop_table", "old_tool"]);
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Remove old_tool from the list"]')!.click());
    expect(latest.names).toEqual(["drop_table"]);
  });

  it("keeps long tool descriptions clamped and inside the dialog bounds", async () => {
    invoke.mockResolvedValue([
      {
        name: "notion-fetch",
        description:
          "Long unbroken token block://12345678-90ab-4def-8234-567890abcdef/abcd?space_id=fedcba98-7654-4321-8fed-cba987654321&name=very-long-value",
      },
    ]);
    await act(async () => root.render(<Harness start={{ mode: "allow", names: [] }} />));
    const fieldset = host.querySelector("fieldset");
    expect(fieldset?.className).toContain("min-w-0");
    const description = host.querySelector("ul[aria-label='Tools'] li span.line-clamp-2");
    expect(description).not.toBeNull();
    expect(description?.className.split(/\s+/)).not.toContain("block");
    expect(description?.className).toContain("[overflow-wrap:anywhere]");
  });

  it("reloads the list from the server when asked", async () => {
    invoke.mockResolvedValue(TOOLS);
    await act(async () => root.render(<Harness start={{ mode: "allow", names: ["search"] }} />));
    expect(discovered()).toHaveLength(1);
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Reload the tools from the server"]')!.click());
    expect(invoke).toHaveBeenLastCalledWith("resources_discover_mcp_tools", { context, name: "docs", fresh: true });
  });
});

describe("the helpers of a rule", () => {
  it("say it in words, only when it restricts something", () => {
    expect(ruleSummary(undefined)).toBeNull();
    expect(ruleSummary(OPEN_RULE)).toBeNull();
    expect(ruleSummary({ mode: "deny", names: [] })).toBeNull();
    expect(ruleSummary({ mode: "allow", names: ["a", "b", "c"] })).toBe("Only 3 tools allowed");
    expect(ruleSummary({ mode: "allow", names: [] })).toBe("Only 0 tools allowed");
    expect(ruleSummary({ mode: "deny", names: ["a"] })).toBe("1 tool blocked");
  });

  it("add and take out a name, and compare without caring for order", () => {
    const rule: ToolRule = { mode: "deny", names: ["b"] };
    expect(toggleTool(rule, "a", true).names).toEqual(["a", "b"]);
    expect(toggleTool(toggleTool(rule, "a", true), "b", false).names).toEqual(["a"]);
    expect(toggleTool(rule, "b", true).names).toEqual(["b"]);
    expect(sameRule({ mode: "deny", names: ["a", "b"] }, { mode: "deny", names: ["b", "a"] })).toBe(true);
    expect(sameRule({ mode: "deny", names: ["a"] }, { mode: "allow", names: ["a"] })).toBe(false);
    expect(sameRule(OPEN_RULE, { mode: "deny", names: [] })).toBe(true);
  });
});

describe("editing an MCP server", () => {
  const list: ResourceList = {
    skills: [],
    mcps: [
      {
        id: "docs",
        kind: "mcp",
        description: "npx -y docs-server",
        definedIn: "global",
        state: "on",
        effective: true,
        inherited: true,
        inheritedFrom: null,
        toolRule: { mode: "deny", names: ["delete_page"] },
      },
    ],
    problems: [],
  };

  async function open() {
    invoke.mockImplementation((command: string) => {
      switch (command) {
        case "resources_list": return Promise.resolve(list);
        case "resources_read_mcp": return Promise.resolve({ command: "npx", args: ["-y", "docs-server"] });
        case "resources_read_tool_rule": return Promise.resolve({ own: { mode: "deny", names: ["delete_page"] }, effective: { mode: "deny", names: ["delete_page"] } });
        case "resources_discover_mcp_tools": return Promise.resolve(TOOLS);
        default: return Promise.resolve(null);
      }
    });
    await act(async () => root.render(<ResourcesSettings workspace={null} repository={null} />));
    await act(async () => tab("MCP servers").click());
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === "Edit")!.click());
  }

  it("shows in the list what an agent may not use, and starts from the rule when it is edited", async () => {
    await open();
    expect(host.textContent).toContain("1 tool blocked");
    expect(document.body.textContent).toContain("Tools agents may use");
    expect(document.body.querySelector<HTMLInputElement>('input[aria-label="Block delete_page"]')?.checked).toBe(true);
    expect(document.body.querySelector<HTMLInputElement>('input[aria-label="Block search"]')?.checked).toBe(false);
  });

  it("saves the rule with the server when it was changed, and leaves it alone when it was not", async () => {
    await open();
    const save = () => [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === "Save server")!;
    await act(async () => save().click());
    expect(invoke.mock.calls.some(([command]) => command === "resources_save_mcp")).toBe(true);
    expect(invoke.mock.calls.some(([command]) => command === "resources_set_tool_rule")).toBe(false);

    invoke.mockClear();
    await open();
    await act(async () => document.body.querySelector<HTMLInputElement>('input[aria-label="Block search"]')!.click());
    await act(async () => save().click());
    expect(invoke).toHaveBeenCalledWith("resources_set_tool_rule", {
      context: { scope: "global", workspaceId: null, repositoryId: null },
      name: "docs",
      rule: { mode: "deny", names: ["delete_page", "search"] },
    });
  });
});
