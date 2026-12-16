import type { MethodName, Methods } from "@ataraxia/remote-core";

const OPT_IN_KEY = "ataraxia.remote.push";
const PROMPT_KEY = "ataraxia.remote.pushPromptShown";

type CallFn = <M extends MethodName>(method: M, params: Methods[M]["params"]) => Promise<Methods[M]["result"]>;

export type PushSupport =
  | { supported: true; permission: NotificationPermission }
  | { supported: false; reason: "ios-install" | "unsupported" };

function isIos(): boolean {
  if (typeof navigator === "undefined") return false;
  return /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

export function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true || window.matchMedia?.("(display-mode: standalone)").matches === true;
}

export function shouldOfferPush(): boolean {
  const support = getPushSupport();
  if (!support.supported || support.permission !== "default" || !isStandalone()) return false;
  try {
    return localStorage.getItem(PROMPT_KEY) === null;
  } catch {
    return false;
  }
}

export function markPushPromptShown(): void {
  try {
    localStorage.setItem(PROMPT_KEY, "1");
  } catch {
    // Storage may be full even when reads work.
  }
}

export function getPushSupport(): PushSupport {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return { supported: false, reason: "unsupported" };
  }
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    if (isIos() && !isStandalone()) {
      return { supported: false, reason: "ios-install" };
    }
    return { supported: false, reason: "unsupported" };
  }
  return { supported: true, permission: Notification.permission };
}

function fromBase64Url(input: string): Uint8Array<ArrayBuffer> {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toBase64Url(buffer: ArrayBuffer | null): string | null {
  if (!buffer) return null;
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function keysEqual(a: ArrayBuffer | null, b: Uint8Array): boolean {
  if (!a || a.byteLength !== b.byteLength) return false;
  const view = new Uint8Array(a);
  for (let i = 0; i < view.length; i += 1) {
    if (view[i] !== b[i]) return false;
  }
  return true;
}

function extractSubscription(sub: PushSubscription): { endpoint: string; p256dh: string; auth: string } {
  const p256dh = toBase64Url(sub.getKey("p256dh"));
  const auth = toBase64Url(sub.getKey("auth"));
  if (!sub.endpoint || !p256dh || !auth) {
    throw new Error("The browser did not provide Web Push encryption keys.");
  }
  return { endpoint: sub.endpoint, p256dh, auth };
}

async function ensureRegistration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration();
  if (existing) {
    return navigator.serviceWorker.ready;
  }
  await navigator.serviceWorker.register("/sw.js");
  return navigator.serviceWorker.ready;
}

export function isPushOptedIn(): boolean {
  try {
    return localStorage.getItem(OPT_IN_KEY) === "1";
  } catch {
    return false;
  }
}

function setPushOptIn(enabled: boolean): void {
  try {
    if (enabled) {
      localStorage.setItem(OPT_IN_KEY, "1");
    } else {
      localStorage.removeItem(OPT_IN_KEY);
    }
  } catch {
    // Ignore storage quota issues.
  }
}

/** Requests OS notification permission, subscribes to Web Push with the host's VAPID key, and registers on the host. */
export async function enablePush(call: CallFn): Promise<void> {
  const support = getPushSupport();
  if (!support.supported) {
    throw new Error(
      support.reason === "ios-install"
        ? "Add Ataraxia Remote to your Home Screen first to enable iOS push notifications."
        : "This browser does not support background Web Push notifications.",
    );
  }
  let permission = Notification.permission;
  if (permission === "default") {
    permission = await Notification.requestPermission();
  }
  if (permission !== "granted") {
    throw new Error("Notification permission was denied in your browser settings.");
  }
  const status = await call("push.status", undefined);
  const applicationServerKey = fromBase64Url(status.vapidPublicKey);
  const registration = await ensureRegistration();
  let sub = await registration.pushManager.getSubscription();
  if (sub && !keysEqual(sub.options.applicationServerKey, applicationServerKey)) {
    await sub.unsubscribe().catch(() => undefined);
    sub = null;
  }
  if (!sub) {
    sub = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey,
    });
  }
  await call("push.subscribe", extractSubscription(sub));
  setPushOptIn(true);
}

/** Unsubscribes locally and removes the push subscription from the host computer. */
export async function disablePush(call: CallFn): Promise<void> {
  setPushOptIn(false);
  if ("serviceWorker" in navigator) {
    const registration = await navigator.serviceWorker.getRegistration().catch(() => undefined);
    const sub = await registration?.pushManager?.getSubscription().catch(() => null);
    if (sub) {
      await sub.unsubscribe().catch(() => undefined);
    }
  }
  await call("push.unsubscribe", undefined).catch(() => undefined);
}

/** Silently re-syncs an existing granted push subscription on connect so host restarts never drop notifications. */
export async function syncPushIfEnabled(call: CallFn): Promise<void> {
  const support = getPushSupport();
  if (!support.supported || support.permission !== "granted" || !isPushOptedIn()) {
    return;
  }
  try {
    const status = await call("push.status", undefined);
    const applicationServerKey = fromBase64Url(status.vapidPublicKey);
    const registration = await ensureRegistration();
    let sub = await registration.pushManager.getSubscription();
    if (sub && !keysEqual(sub.options.applicationServerKey, applicationServerKey)) {
      await sub.unsubscribe().catch(() => undefined);
      sub = null;
    }
    if (!sub) {
      sub = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey,
      });
    }
    if (!status.subscribed || !sub) {
      await call("push.subscribe", extractSubscription(sub));
    }
  } catch {
    // Host may not support push yet or browser declined silent renewal; Settings shows exact state.
  }
}
