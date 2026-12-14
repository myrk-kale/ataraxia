import { RemoteWindows } from "./windows";
import type { useConnection } from "./lib/connection";

type Connection = ReturnType<typeof useConnection>;
type Handler = (message: { event: string; payload: unknown }) => void;
const listeners = new Map<string, Set<Handler>>();
export type FolderRequest = { title: string; path: string | null; finish: (path: string | null) => void };
type Bridge = {
  call: Connection["call"];
  windows: RemoteWindows;
  show: (folder: FolderRequest | null) => void;
  pending?: FolderRequest;
};
let bridge: Bridge | undefined;

export function connectDesktop(call: Connection["call"], subscribe: Connection["listen"], windows: RemoteWindows, show: Bridge["show"]) {
  bridge = { call, windows, show };
  const stop = subscribe((name, data) => {
    if (name !== "desktop.event") return;
    const message = data as Parameters<Handler>[0];
    listeners.get(message.event)?.forEach(handler => handler(message));
  });
  return () => {
    stop();
    listeners.clear();
    bridge?.pending?.finish(null);
    bridge = undefined;
  };
}

export async function invoke(command: string, args: Record<string, unknown> = {}) {
  if (!bridge) throw new Error("Disconnected");
  if (command === "browser_set_visible") return;
  const { call, windows } = bridge;
  const slot = windows.snapshot().active;
  if (command === "window_label") return `remote-${slot}`;
  if (command === "window_open") {
    const target = await windows.open(args, params => call("desktop.invoke", { command: "remote_view_open", args: params }));
    return `remote-${target}`;
  }
  if (command.startsWith("workspace_")) {
    const result = await call("desktop.invoke", { command, args: { ...args, remoteView: slot } });
    windows.describe(slot, result);
    return result;
  }
  return call("desktop.invoke", { command, args });
}

export async function listen(event: string, handler: Handler) {
  const handlers = listeners.get(event) ?? new Set<Handler>();
  listeners.set(event, handlers);
  handlers.add(handler);
  return () => handlers.delete(handler);
}

export async function emit(event: string, payload: unknown) {
  listeners.get(event)?.forEach(handler => handler({ event, payload }));
}

export async function openUrl(url: string) {
  if (["http:", "https:"].includes(new URL(url).protocol)) window.open(url, "_blank", "noopener,noreferrer");
}

export async function open(options?: { title?: string }, path: string | null = null) {
  const current = bridge;
  if (!current || current.pending) return null;
  return new Promise<string | null>(resolve => {
    current.pending = {
      title: options?.title ?? "Open folder",
      path,
      finish: value => {
        current.pending = undefined;
        current.show(null);
        resolve(value);
      },
    };
    current.show(current.pending);
  });
}

export async function revealItemInDir(path: string) {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  await open({ title: path.slice(index + 1) }, path.slice(0, index + 1));
}
