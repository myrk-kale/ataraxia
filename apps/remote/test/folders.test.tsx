// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { FolderDialog } from "../src/FolderDialog";
import { connectDesktop } from "../src/desktopBridge";
import { RemoteWindows } from "../src/windows";

it("browses the computer, hides dotfolders initially, goes back and selects the current path", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  HTMLDialogElement.prototype.showModal = vi.fn();
  HTMLDialogElement.prototype.close = vi.fn();
  const finish = vi.fn();
  const call = vi.fn().mockResolvedValueOnce({ path: "/work", parent: "/", folders: ["project", ".cache"], separator: "/" })
    .mockResolvedValueOnce({ path: "/work/project", parent: "/work", folders: [], separator: "/" })
    .mockResolvedValueOnce({ path: "/work", parent: "/", folders: ["project"], separator: "/" });
  const stop = connectDesktop(call, () => () => {}, new RemoteWindows(), vi.fn());
  try {
    await act(async () => root.render(<FolderDialog request={{ path: null, title: "Open folder", finish }} />));
    expect(host.textContent).not.toContain(".cache");
    await act(async () => host.querySelector<HTMLInputElement>("input[type=checkbox]")!.click());
    expect(host.textContent).toContain(".cache");
    await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === "project")!.click());
    expect(call).toHaveBeenLastCalledWith("desktop.invoke", { command: "remote_folders", args: { path: "/work/project" } });
    await act(async () => host.querySelector<HTMLButtonElement>("[aria-label='Parent folder']")!.click());
    await act(async () => host.querySelector<HTMLButtonElement>("footer button")!.click());
    expect(finish).toHaveBeenCalledWith("/work");
  } finally {
    stop();
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
