// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QueuedMessage } from "../lib/agent";
import { QueuedMessages } from "./QueuedMessages";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ITEMS: QueuedMessage[] = [
  { id: "a", text: "write the tests", images: [] },
  { id: "b", text: "then update the docs", images: [] },
  { id: "c", text: "and open the PR", images: [] },
];

let host: HTMLDivElement;
let root: Root;
const onMove = vi.fn();

function show(items: QueuedMessage[] = ITEMS) {
  act(() =>
    root.render(
      <QueuedMessages
        queue={{ items, paused: false }}
        onMove={onMove}
        onRemove={() => {}}
        onSendNow={() => {}}
        onSetPaused={() => {}}
      />,
    ),
  );
}

const rows = () => [...host.querySelectorAll<HTMLLIElement>("li")];
const handle = (index: number) => rows()[index].querySelector<HTMLButtonElement>("[data-handle]")!;

function drag(type: string, target: Element) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { dataTransfer: { setData: () => {}, effectAllowed: "", dropEffect: "" } });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

function press(target: Element, key: string) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

beforeEach(() => {
  onMove.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("reordering the queue by dragging", () => {
  it("moves the dragged message to the place it is dropped on", () => {
    show();
    drag("dragstart", rows()[0]);
    expect(drag("dragover", rows()[2]).defaultPrevented).toBe(true);
    drag("drop", rows()[2]);
    expect(onMove).toHaveBeenCalledWith("a", 2);
  });

  it("moves a message up as well", () => {
    show();
    drag("dragstart", rows()[2]);
    drag("drop", rows()[0]);
    expect(onMove).toHaveBeenCalledWith("c", 0);
  });

  it("does nothing when it is dropped where it was, or when nothing was being dragged", () => {
    show();
    drag("dragstart", rows()[1]);
    drag("drop", rows()[1]);
    drag("drop", rows()[0]);
    expect(onMove).not.toHaveBeenCalled();
    expect(drag("dragover", rows()[0]).defaultPrevented).toBe(false);
  });

  it("does not let a message that is still being added be dragged or dropped on", () => {
    show([...ITEMS.slice(0, 2), { id: "pending:1", text: "just sent", images: [], pending: true }]);
    expect(rows()[2].draggable).toBe(false);
    expect(rows()[0].draggable).toBe(true);
    drag("dragstart", rows()[0]);
    drag("drop", rows()[2]);
    expect(onMove).not.toHaveBeenCalled();
  });

  it("has nothing to reorder with a single message", () => {
    show(ITEMS.slice(0, 1));
    expect(rows()[0].draggable).toBe(false);
    expect(host.querySelector("[data-handle]")).toBeNull();
  });
});

describe("reordering the queue from the keyboard", () => {
  it("moves a message down and up with the arrows on its handle, and says where it went", () => {
    show();
    expect(press(handle(0), "ArrowDown").defaultPrevented).toBe(true);
    expect(onMove).toHaveBeenLastCalledWith("a", 1);
    expect(host.querySelector('[role="status"]')?.textContent).toBe("Moved to position 2 of 3");
    press(handle(2), "ArrowUp");
    expect(onMove).toHaveBeenLastCalledWith("c", 1);
  });

  it("stops at both ends and leaves other keys alone", () => {
    show();
    press(handle(0), "ArrowUp");
    press(handle(2), "ArrowDown");
    expect(press(handle(1), "Enter").defaultPrevented).toBe(false);
    expect(onMove).not.toHaveBeenCalled();
  });

  it("does not move a message past one that is still being added", () => {
    show([...ITEMS.slice(0, 2), { id: "pending:1", text: "just sent", images: [], pending: true }]);
    press(handle(1), "ArrowDown");
    expect(onMove).not.toHaveBeenCalled();
  });

  it("keeps the handle focused after the message changed places", () => {
    show();
    handle(0).focus();
    press(handle(0), "ArrowDown");
    show([ITEMS[1], ITEMS[0], ITEMS[2]]);
    expect(document.activeElement).toBe(handle(1));
    expect(handle(1).dataset.handle).toBe("a");
  });
});
