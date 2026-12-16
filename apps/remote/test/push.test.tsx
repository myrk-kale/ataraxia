// @vitest-environment jsdom
import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { isPushOptedIn } from "../src/lib/push";

const call = vi.fn();
const requestPermission = vi.fn();
let kind: string;
let host: HTMLElement;
let root: Root;

vi.mock("../src/lib/connection", () => ({
  useConnection: () => ({ loaded: true, status: { kind }, call }),
}));
vi.mock("../src/Desktop", () => ({ Desktop: () => null }));
vi.mock("../src/ui/ConnectionNotice", () => ({ ConnectionNotice: () => null }));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(display-mode: standalone)" }));
  vi.stubGlobal("Notification", { permission: "default", requestPermission });
  vi.stubGlobal("PushManager", class {});
  vi.stubGlobal("navigator", { serviceWorker: {} });
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  localStorage.clear();
  call.mockReset();
  requestPermission.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function render(status: string) {
  kind = status;
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  return host.querySelector("dialog[open]");
}

it("offers push once after connecting, without asking the OS on dismissal or reconnect", async () => {
  expect(await render("connecting")).toBeNull();
  const prompt = await render("connected");
  expect(prompt?.textContent).toContain("Allow notifications");
  await act(async () => prompt?.querySelector<HTMLButtonElement>("button:last-child")?.click());
  expect(host.querySelector("dialog")).toBeNull();
  await render("offline");
  expect(await render("connected")).toBeNull();
  expect(requestPermission).not.toHaveBeenCalled();
});

it("only requests permission on tap and registers the subscription on the computer", async () => {
  const sub = { endpoint: "https://push.example/device", getKey: () => new Uint8Array([1]).buffer };
  const registration = { pushManager: { getSubscription: async () => null, subscribe: async () => sub } };
  vi.stubGlobal("navigator", {
    standalone: true,
    serviceWorker: { getRegistration: async () => registration, ready: Promise.resolve(registration) },
  });
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  requestPermission.mockResolvedValue("granted");
  call.mockResolvedValueOnce({ vapidPublicKey: "AQ", subscribed: false });
  const prompt = await render("connected");
  expect(requestPermission).not.toHaveBeenCalled();
  await act(async () => prompt?.querySelector("button")?.click());
  expect(requestPermission).toHaveBeenCalledOnce();
  expect(call).toHaveBeenCalledWith("push.subscribe", { endpoint: sub.endpoint, p256dh: "AQ", auth: "AQ" });
  expect(isPushOptedIn()).toBe(true);
  expect(host.querySelector("dialog")).toBeNull();
});

it("leaves the offer available for the installed app after a browser visit", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  expect(await render("connected")).toBeNull();
  await render("offline");
  vi.stubGlobal("navigator", { standalone: true, serviceWorker: {} });
  expect(await render("connected")).not.toBeNull();
});

it.each(["denied", "granted"])("skips the offer when permission is %s", async (permission) => {
  vi.stubGlobal("Notification", { permission, requestPermission });
  expect(await render("connected")).toBeNull();
});

it("skips the offer without service worker support", async () => {
  vi.stubGlobal("navigator", { standalone: true });
  expect(await render("connected")).toBeNull();
});

it("respects a dismissed system prompt even if permission stays undecided", async () => {
  requestPermission.mockResolvedValue("default");
  const prompt = await render("connected");
  await act(async () => prompt?.querySelector("button")?.click());
  expect(requestPermission).toHaveBeenCalledOnce();
  expect(call).not.toHaveBeenCalled();
  expect(host.querySelector("dialog")).toBeNull();
  await render("offline");
  expect(await render("connected")).toBeNull();
});
