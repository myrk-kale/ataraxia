// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { RemoteWindows } from "../src/windows";
import { desktopRequest } from "../../desktop/src/remote/desktopAccess";
import { connectDesktop, invoke, open } from "../src/desktopBridge";
import pageScript from "../../../src-tauri/src/adapters/tauri_api/remote_page.js?raw";

it("keeps workspace selections separate and reuses a tab for an open chat", async () => {
  const windows = new RemoteWindows();
  windows.describe(0, { sessions: [{ id: "a", title: "First" }], selected_session_id: "a" });
  const create = vi.fn().mockResolvedValue(null);
  await windows.open({ sessionId: "b" }, create);
  expect(create).toHaveBeenCalledWith({ sessionId: "b", remoteView: 0, targetView: 1 });
  expect(windows.snapshot().active).toBe(1);
  await windows.open({ sessionId: "a" }, create);
  expect(create).toHaveBeenCalledTimes(1);
  expect(windows.snapshot().active).toBe(0);
  windows.close(0);
  expect(windows.snapshot().active).toBe(1);
  await expect(windows.open({}, async () => { throw new Error("offline"); })).rejects.toThrow();
  expect(windows.snapshot().views).toHaveLength(1);
});

it("scopes every view to the authenticated device and rejects host labels", () => {
  const command = "workspace_bootstrap";
  const input = { command, args: { remoteView: 3 } };
  expect(desktopRequest(input, "a").args.remoteView).toBe("a-3");
  expect(desktopRequest(input, "b").args.remoteView).toBe("b-3");
  expect(() => desktopRequest({ command, args: { remoteView: "main" } }, "a")).toThrow();
  expect(() => desktopRequest({ command: "window_open", args: {} }, "a")).toThrow();
});

it("cancels a pending picker when the device is locked", async () => {
  const stop = connectDesktop(vi.fn(), () => () => {}, new RemoteWindows(), vi.fn());
  const selection = open();
  stop();
  expect(await selection).toBeNull();
  await expect(invoke("remote_folders")).rejects.toThrow("Disconnected");
});

it("applies input to the focused element and refuses stale coordinates or URLs", () => {
  const act = new Function("return (" + pageScript + ")")();
  const input = document.createElement("input");
  document.body.append(input);
  const args = { url: location.href, x: 0.5, y: 0.5 };
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => input });
  expect(act({ ...args, action: "click" })).toBe("field");
  expect(act({ ...args, action: "fill", text: "hello" })).toBe("");
  expect(input.value).toBe("hello");
  input.blur();
  expect(act({ ...args, action: "fill", text: "wrong" })).toMatch(/changed/);
  expect(act({ ...args, action: "click", url: "https://example.org" })).toMatch(/changed/);
  expect(input.value).toBe("hello");
  input.remove();
});

it("supports touch scrolling in the closest scrollable panel and refuses password input after focus moves", () => {
  const act = new Function("return (" + pageScript + ")")();
  const panel = document.createElement("section");
  panel.style.overflowY = "auto";
  panel.scrollBy = vi.fn();
  Object.defineProperties(panel, { scrollHeight: { value: 900 }, clientHeight: { value: 400 } });
  const input = document.createElement("input");
  input.type = "password";
  panel.append(input);
  document.body.append(panel);
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => input });
  const point = { x: 0.1, y: 0.3, url: location.href };
  expect(act({ ...point, action: "down" })).toBe("");
  expect(panel.scrollBy).toHaveBeenCalledWith(0, 320);
  expect(act({ ...point, action: "click" })).toBe("password");
  input.blur();
  expect(act({ ...point, action: "fill", text: "example" })).toMatch(/changed/);
  expect(input.value).toBe("");
  panel.remove();
});
