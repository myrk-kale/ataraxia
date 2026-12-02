// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ModeSelect, type ChatMode, type ModeLock } from "./ModeSelect";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function html(props: { mode?: ChatMode; lock?: ModeLock; busy?: boolean } = {}) {
  return renderToStaticMarkup(<ModeSelect busy={props.busy ?? false} lock={props.lock} mode={props.mode ?? "chat"} onChange={() => {}} />);
}

describe("the mode selector of the message field", () => {
  it("is a named list that shows the mode in force and says what each mode is for", () => {
    const out = html();
    expect(out).toContain('aria-label="Mode"');
    expect(out).toContain('aria-haspopup="listbox"');
    expect(out).toContain(">Chat<");
    expect(out).toContain(">Multitask<");
    expect(out).toContain("One agent works on what you ask.");
    expect(out).toContain("Ctrl/⌘ Shift E");
    expect(out).toContain('aria-selected="true"');
  });

  it("marks the mode of a chat on a run, and the trigger carries its name", () => {
    const out = html({ mode: "multitask" });
    expect(out).toMatch(/<button[^>]*aria-label="Mode"[^>]*>[\s\S]*?Multitask/);
    expect(out).toContain("font-semibold");
  });

  it("is locked on a worker, with the reason in its tooltip", () => {
    const out = html({ mode: "multitask", lock: { kind: "worker" } });
    expect(out).toMatch(/<button[^>]*aria-label="Mode"[^>]*disabled=""/);
    expect(out).toContain("A worker of a run: the manager sets its mode.");
  });

  it("turns Multitask off, saying why in the row, where there is no workbench to follow a run in", () => {
    const out = html({ lock: { kind: "unavailable" } });
    expect(out).toContain("Not available in this window");
    expect(out).toMatch(/<button[^>]*aria-disabled="true"[^>]*disabled=""[^>]*role="option"[^>]*>[\s\S]*?Multitask/);
    expect(out).not.toMatch(/<button[^>]*aria-label="Mode"[^>]*disabled=""/);
  });

  it("holds still while a change is being applied", () => {
    expect(html({ busy: true })).toMatch(/<button[^>]*aria-label="Mode"[^>]*disabled=""/);
  });
});

describe("choosing a mode", () => {
  let root: Root | null = null;
  let host: HTMLElement | null = null;
  beforeEach(() => {
    HTMLElement.prototype.showPopover ??= function () {};
    HTMLElement.prototype.hidePopover ??= function () {};
  });
  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
  });

  function mount(mode: ChatMode, onChange: (mode: ChatMode) => void) {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(<ModeSelect busy={false} mode={mode} onChange={onChange} />));
    return host;
  }

  const option = (host: HTMLElement, name: string) =>
    [...host.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((item) => item.textContent?.includes(name))!;

  it("tells the caller the mode picked, and nothing when the one in force is picked again", () => {
    const picked = vi.fn();
    const view = mount("chat", picked);
    act(() => option(view, "Chat").click());
    expect(picked).not.toHaveBeenCalled();
    act(() => option(view, "Multitask").click());
    expect(picked).toHaveBeenCalledWith("multitask");
  });

  it("goes back to Chat from Multitask", () => {
    const picked = vi.fn();
    const view = mount("multitask", picked);
    act(() => option(view, "Chat").click());
    expect(picked).toHaveBeenCalledWith("chat");
  });
});
