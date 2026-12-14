// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Overview, RemoteChat } from "@ataraxia/remote-core";
import { resetPrefs } from "../src/lib/prefs";
import { Chrome } from "../src/ui/Chrome";
import { useMenuSource } from "../src/ui/menu";
import { SessionsList } from "../src/ui/SessionsList";

const call = vi.fn(async () => null);
const vibrate = vi.fn(() => true);
vi.mock("../src/lib/connection", () => ({
  useConnection: () => ({ host: { hostName: "Computer" }, status: { kind: "connected" }, call }),
}));
vi.mock("../src/ui/ConnectionBar", () => ({ ConnectionPill: () => null }));

const chat = (id: string, status: RemoteChat["status"] = "ready"): RemoteChat => ({
  id, title: `Chat ${id}`, status, workspaceId: "w", provider: "claude", model: null,
  repositoryId: "r", worktreeId: "t", updatedAt: "2026-01-01T00:00:00Z", lastOpenedAt: null,
});
const data: Overview = {
  host: { name: "Computer", version: "1" }, repositories: [], worktrees: [], providers: [],
  workspaces: [{ id: "w", name: "Work", repositoryIds: [] }],
  chats: [chat("a"), chat("b"), chat("c", "working")],
};

class TestPointerEvent extends MouseEvent {
  pointerType: string;
  isPrimary: boolean;
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerType = init.pointerType ?? "mouse";
    this.isPrimary = init.isPrimary ?? true;
  }
}

let host: HTMLDivElement;
let root: Root;
let screenKeys: string[];
const onScreenKey = (event: KeyboardEvent) => screenKeys.push(event.key);

function AppMenu() {
  useMenuSource("app", { items: () => [{ id: "settings", label: "Settings", run: () => undefined }] });
  return null;
}

async function mount(extra?: ReactNode) {
  await act(async () =>
    root.render(
      <Chrome>
        <AppMenu />
        <SessionsList variant="screen" data={data} error={null} loading={false} connected reload={async () => {}} workspaceId="w" onSelectWorkspace={() => undefined} />
        {extra}
        <p id="empty">Nothing here</p>
        <input id="field" />
        <p id="prose" data-selectable>Some words to read</p>
      </Chrome>,
    ),
  );
}

const row = (id: string) => host.querySelector<HTMLElement>(`[data-menu="session:${id}"]`)!;
const rowButton = (id: string) => row(id).querySelector<HTMLElement>("a, button")!;
const pointer = (target: Element, type: string, init: PointerEventInit = {}) =>
  act(async () => void target.dispatchEvent(new TestPointerEvent(type, { bubbles: true, cancelable: true, pointerType: "touch", ...init })));
const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));
/** A finger held on a row and lifted again, with the pause before the next tap. */
async function longPress(target: Element) {
  await pointer(target, "pointerdown", { clientX: 50, clientY: 50 });
  await wait(460);
  // The row turned into a button under the finger, so the lift is heard from the page, not the old row.
  await pointer(document.body, "pointerup", { clientX: 50, clientY: 50 });
  await wait(500);
}
const selectedCount = () => host.querySelector('[aria-live="polite"]')?.textContent ?? "";
const menu = () => document.querySelector<HTMLDialogElement>("dialog.cg-menu")!;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("PointerEvent", TestPointerEvent);
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }));
  // jsdom has no modal dialog: enough of one to open, close and tell what is open.
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute("open"); this.dispatchEvent(new Event("close")); };
  vi.useFakeTimers();
  Object.defineProperty(navigator, "vibrate", { configurable: true, value: vibrate });
  localStorage.clear();
  resetPrefs();
  call.mockClear();
  vibrate.mockClear();
  screenKeys = [];
  window.addEventListener("keydown", onScreenKey);
  location.hash = "#/";
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  window.removeEventListener("keydown", onScreenKey);
  host.remove();
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("a long press on a row starts a selection, and the click that ends the press does not open the chat", async () => {
  await mount();
  const target = rowButton("a");
  await pointer(target, "pointerdown", { clientX: 50, clientY: 50 });
  await wait(449);
  expect(host.textContent).not.toContain("selected");
  await wait(2);
  expect(selectedCount()).toBe("1 selected");
  expect(vibrate).toHaveBeenCalledTimes(1);
  await pointer(target, "pointerup", { clientX: 50, clientY: 50 });
  // The row became a button while the finger was down: the lift lands on the new one.
  const click = new MouseEvent("click", { bubbles: true, cancelable: true });
  await act(async () => void rowButton("a").dispatchEvent(click));
  expect(click.defaultPrevented).toBe(true);
  expect(location.hash).toBe("#/");
});

it("a finger that slides more than 10 px is a scroll, not a long press", async () => {
  await mount();
  const target = rowButton("a");
  await pointer(target, "pointerdown", { clientX: 50, clientY: 50 });
  await pointer(target, "pointermove", { clientX: 50, clientY: 61 });
  await wait(600);
  expect(host.textContent).not.toContain("selected");
});

it("a small tremor under 10 px still counts as holding", async () => {
  await mount();
  const target = rowButton("a");
  await pointer(target, "pointerdown", { clientX: 50, clientY: 50 });
  await pointer(target, "pointermove", { clientX: 54, clientY: 53 });
  await wait(460);
  expect(selectedCount()).toBe("1 selected");
});

it("a mouse press never starts a selection", async () => {
  await mount();
  await pointer(rowButton("a"), "pointerdown", { pointerType: "mouse" });
  await wait(900);
  expect(host.textContent).not.toContain("selected");
});

it("while selecting, a tap marks and unmarks, and unmarking the last row leaves the selection", async () => {
  await mount();
  await pointer(rowButton("a"), "pointerdown");
  await wait(460);
  await pointer(rowButton("a"), "pointerup");
  await wait(500);
  await act(async () => rowButton("b").click());
  expect(selectedCount()).toBe("2 selected");
  await act(async () => rowButton("b").click());
  await act(async () => rowButton("a").click());
  expect(host.textContent).not.toContain("selected");
});

it("the phone's Back button leaves the selection instead of the screen", async () => {
  await mount();
  const before = history.length;
  await pointer(rowButton("a"), "pointerdown");
  await wait(460);
  expect(history.length).toBe(before + 1);
  await act(async () => void window.dispatchEvent(new PopStateEvent("popstate")));
  expect(host.textContent).not.toContain("selected");
  expect(location.hash).toBe("#/");
});

it("leaving by the interface takes the history entry away", async () => {
  await mount();
  const back = vi.spyOn(history, "back");
  await longPress(rowButton("a"));
  await act(async () => void [...host.querySelectorAll("button")].find((button) => button.textContent === "Cancel")!.click());
  expect(back).toHaveBeenCalledTimes(1);
  expect(host.textContent).not.toContain("selected");
});

it("Escape cancels and Ctrl+A marks every row", async () => {
  await mount();
  await pointer(rowButton("a"), "pointerdown");
  await wait(460);
  await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true, cancelable: true })));
  expect(selectedCount()).toBe("3 selected");
  await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
  expect(host.textContent).not.toContain("selected");
});

it("hiding is immediate and Undo brings the sessions back; the choice stays on the phone", async () => {
  await mount();
  await longPress(rowButton("a"));
  await act(async () => void [...host.querySelectorAll("button")].find((button) => button.textContent === "Hide")!.click());
  expect(host.textContent).not.toContain("Chat a");
  expect(document.body.textContent).toContain("Hid 1 session on this phone");
  expect(JSON.parse(localStorage.getItem("ataraxia-remote-hidden")!)).toEqual(["a"]);
  await act(async () => void [...document.querySelectorAll("button")].find((button) => button.textContent === "Undo")!.click());
  expect(host.textContent).toContain("Chat a");
  expect(JSON.parse(localStorage.getItem("ataraxia-remote-hidden")!)).toEqual([]);
  expect(call).not.toHaveBeenCalled();
});

it("the notice with Undo goes away by itself after about six seconds", async () => {
  await mount();
  await longPress(rowButton("a"));
  await act(async () => void [...host.querySelectorAll("button")].find((button) => button.textContent === "Hide")!.click());
  await wait(5900);
  expect(document.body.textContent).toContain("Undo");
  await wait(200);
  expect(document.body.textContent).not.toContain("Undo");
});

it("stopping agents asks the computer, only for the ones running", async () => {
  await mount();
  await longPress(rowButton("c"));
  await act(async () => void [...host.querySelectorAll("button")].find((button) => button.textContent === "Stop")!.click());
  expect(call).toHaveBeenCalledWith("chat.cancel", { sessionId: "c" });
  expect(call).toHaveBeenCalledTimes(1);
});

it("right click on a row opens that row's menu at the pointer, never the browser's", async () => {
  await mount();
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 30, clientY: 40 });
  await act(async () => void rowButton("c").dispatchEvent(event));
  expect(event.defaultPrevented).toBe(true);
  expect(menu().hasAttribute("open")).toBe(true);
  expect(menu().getAttribute("role")).toBe("menu");
  const labels = [...menu().querySelectorAll('[role="menuitem"]')].map((item) => item.textContent);
  expect(labels).toEqual(["Open", "Pin to top", "Copy link", "Select", "Hide on this phone", "Stop agent"]);
  expect(menu().querySelector(".cg-menu-danger")?.textContent).toBe("Stop agent");
  expect(menu().querySelector('[role="separator"]')).not.toBeNull();
  expect(menu().classList.contains("cg-menu-pop")).toBe(true);
  expect(menu().querySelector('[role="menuitem"]:last-of-type')).not.toBeNull();
  expect(document.activeElement?.textContent).toBe("Open");
});

it("the menu owns the keyboard: arrows move, Escape closes, nothing behind hears it, focus goes back", async () => {
  await mount();
  const opener = rowButton("a");
  opener.focus();
  await act(async () => void opener.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 1, clientY: 1 })));
  const press = (key: string) => act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
  await press("ArrowDown");
  expect(document.activeElement?.textContent).toBe("Pin to top");
  await press("End");
  expect(document.activeElement?.textContent).toBe("Hide on this phone");
  await press("ArrowDown");
  expect(document.activeElement?.textContent).toBe("Open");
  await press("Home");
  await press("ArrowUp");
  expect(document.activeElement?.textContent).toBe("Hide on this phone");
  await press("Escape");
  expect(screenKeys).toEqual([]);
  await act(async () => void menu().close());
  expect(document.activeElement).toBe(opener);
});

it("right click on empty ground opens the app's general menu", async () => {
  await mount();
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 });
  await act(async () => void host.querySelector("#empty")!.dispatchEvent(event));
  expect(event.defaultPrevented).toBe(true);
  expect([...menu().querySelectorAll('[role="menuitem"]')].map((item) => item.textContent)).toEqual(["Settings"]);
});

it("text fields and selected text keep the system menu", async () => {
  await mount();
  const field = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  await act(async () => void host.querySelector("#field")!.dispatchEvent(field));
  expect(field.defaultPrevented).toBe(false);
  expect(menu().hasAttribute("open")).toBe(false);

  const prose = host.querySelector("#prose")!;
  const range = document.createRange();
  range.selectNodeContents(prose);
  getSelection()!.removeAllRanges();
  getSelection()!.addRange(range);
  const selected = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  await act(async () => void prose.dispatchEvent(selected));
  expect(selected.defaultPrevented).toBe(false);
  getSelection()!.removeAllRanges();
});

it("on a touch screen a long press on empty ground opens the general menu as a sheet with Cancel", async () => {
  await mount();
  await pointer(host.querySelector("#empty")!, "pointerdown");
  await wait(460);
  expect(menu().classList.contains("cg-menu-sheet")).toBe(true);
  const labels = [...menu().querySelectorAll('[role="menuitem"]')].map((item) => item.textContent);
  expect(labels).toEqual(["Settings", "Cancel"]);
});

it("a long press on text or in a field is left to the system: no selection, no menu", async () => {
  await mount();
  await pointer(host.querySelector("#prose")!, "pointerdown");
  await pointer(host.querySelector("#field")!, "pointerdown");
  await wait(900);
  expect(menu().hasAttribute("open")).toBe(false);
  expect(host.textContent).not.toContain("selected");
});

it("the context-menu event Android sends after a long press is ignored", async () => {
  await mount();
  await pointer(rowButton("a"), "pointerdown");
  await wait(460);
  const echo = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  await act(async () => void rowButton("a").dispatchEvent(echo));
  expect(echo.defaultPrevented).toBe(true);
  expect(menu().hasAttribute("open")).toBe(false);
});

it("while a menu is open, a long press does not start another one behind it", async () => {
  await mount();
  await act(async () => void rowButton("a").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 1, clientY: 1 })));
  await pointer(menu().querySelector('[role="menuitem"]')!, "pointerdown");
  await wait(900);
  expect(host.textContent).not.toContain("selected");
});

it("a screen that fails to draw shows a notice instead of a white page", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  function Broken(): never {
    throw new Error("boom");
  }
  await act(async () => root.render(<Chrome><Broken /></Chrome>));
  expect(host.textContent).toContain("Something went wrong");
  expect(host.textContent).toContain("Start again");
  error.mockRestore();
});
