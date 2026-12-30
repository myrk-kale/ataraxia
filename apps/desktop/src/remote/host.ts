/**
 * The page of the hidden window (`index.html?remote`): it keeps this computer reachable by the
 * phones that were paired, and answers them. It draws nothing.
 *
 * Why a page and not Rust: a webview ships a complete WebRTC stack and WebCrypto, the same
 * implementations a phone's browser has, so the two ends are known to interoperate, and every
 * command the app already has is one `invoke` away.
 */

import { desktopRequest } from "./desktopAccess";
import { emit, listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { HostService, type HostState } from "@ataraxia/remote-core";
import { createHandler, type Connection } from "./handlers";
import { createPushDispatcher } from "./push";
import { purgeLegacyBrowserKeys, rustHostVault } from "./rustVault";
import { COMMAND_EVENT, SERVER, SERVER_WS, STATE_EVENT, type RemoteCommand } from "./shared";

type AgentEvent = { seq?: number; type: string; sessionId?: string; [key: string]: unknown };

/** Events that change what the list of chats shows. */
const LIST_EVENTS = new Set(["status", "turnDone", "error", "permission"]);
/** A streamed word per message would be hundreds of messages a second: they go out in batches. */
const BATCH_MS = 60;

async function iceServers(room: string): Promise<RTCIceServer[]> {
  const response = await fetch(`${SERVER}/turn?room=${encodeURIComponent(room)}`, { cache: "no-store" });
  if (!response.ok) {
    throw new Error("no ice servers");
  }
  return ((await response.json()) as { iceServers: RTCIceServer[] }).iceServers;
}

export async function startRemoteHost(): Promise<void> {
  const connections = new Map<string, Connection>();
  const push = createPushDispatcher();
  let lastSeq = 0;
  let hostName = "This computer";
  let service!: HostService;

  const publish = (state: HostState) => void emit(STATE_EVENT, state);

  purgeLegacyBrowserKeys();

  service = new HostService({
    server: SERVER_WS,
    origin: SERVER,
    vault: rustHostVault,
    hostName: () => hostName,
    iceServers,
    onState: publish,
    connect: (device) => {
      const connection: Connection = { open: new Set(), synced: new Map() };
      connections.set(device.id, connection);
      const chat = createHandler({ connection, deviceId: device.id, lastSeq: () => lastSeq });
      return (method, params) => {
        if (method === "desktop.available") return service.canUseDesktop(device.id);
        if (method !== "desktop.invoke") return chat(method, params);
        if (!service.canUseDesktop(device.id)) throw new Error("Desktop access denied.");
        const { command, args } = desktopRequest(params, device.id);
        return invoke(command, args);
      };
    },
    onDisconnect: (device) => {
      connections.delete(device.id);
      pending.delete(device.id);
    },
  });

  // Streamed text is gathered for a moment and sent as one message; anything else goes after it.
  const pending = new Map<string, { event: AgentEvent; timer: ReturnType<typeof setTimeout> | null }[]>();
  const flush = (fp: string) => {
    const queue = pending.get(fp);
    if (!queue) {
      return;
    }
    pending.delete(fp);
    for (const entry of queue) {
      if (entry.timer) {
        clearTimeout(entry.timer);
      }
      service.broadcast("agent", entry.event, (device) => device.id === fp);
    }
  };
  const send = (fp: string, event: AgentEvent) => {
    const queue = pending.get(fp) ?? [];
    const last = queue[queue.length - 1];
    const joinable =
      event.type === "delta" &&
      last?.event.type === "delta" &&
      last.event.sessionId === event.sessionId &&
      last.event.turnId === event.turnId &&
      last.event.role === event.role &&
      !event.images;
    if (joinable && last) {
      last.event = { ...last.event, text: String(last.event.text) + String(event.text), seq: event.seq };
      return;
    }
    if (event.type !== "delta") {
      // Order matters: what came before goes first.
      queue.push({ event, timer: null });
      pending.set(fp, queue);
      flush(fp);
      return;
    }
    queue.push({ event, timer: null });
    pending.set(fp, queue);
    if (queue.length === 1) {
      queue[0]!.timer = setTimeout(() => flush(fp), BATCH_MS);
    }
  };

  let listTimer: ReturnType<typeof setTimeout> | null = null;
  const listChanged = () => {
    if (!listTimer) {
      listTimer = setTimeout(() => {
        listTimer = null;
        service.broadcast("overview", null);
      }, 500);
    }
  };

  for (const event of [
    "agent://event", "insight://event", "browser://event", "lsp://diagnostics",
    "terminal://exit", "terminal://output", "workspace://changed", "worktree://files-changed",
    "speech://download", "update://progress", "windows://host",
  ]) {
    await listen(event, ({ payload }) => {
      service.broadcast("desktop.event", { event, payload }, device => service.canUseDesktop(device.id));
    });
  }

  await listen<AgentEvent>("agent://event", ({ payload }) => {
    if (typeof payload.seq === "number") {
      lastSeq = Math.max(lastSeq, payload.seq);
    }
    if (payload.type === "usage") {
      return;
    }
    const sessionId = payload.sessionId;
    if (sessionId) {
      for (const [fp, connection] of connections) {
        const synced = connection.synced.get(sessionId) ?? 0;
        if (connection.open.has(sessionId) && (payload.seq ?? Number.POSITIVE_INFINITY) > synced) {
          send(fp, payload);
        }
      }
    }
    if (LIST_EVENTS.has(payload.type)) {
      listChanged();
    }
    push.onAgentEvent(payload);
  });
  const workChanged = (sessionId: string | null) => {
    service.broadcast("work", { sessionId }, (device) => {
      const open = connections.get(device.id)?.open;
      return sessionId === null ? Boolean(open?.size) : open?.has(sessionId) === true;
    });
  };
  await listen<Record<string, unknown>>("insight://event", ({ payload }) => {
    // A chat was made, renamed or removed somewhere.
    if (typeof payload === "object" && payload !== null) {
      const kind = (payload as { type?: string }).type ?? "";
      if (["sessions", "sessionTitle"].includes(kind)) {
        listChanged();
      }
      if (kind === "planExecute" && typeof payload.sessionId === "string") {
        workChanged(payload.sessionId);
      }
      // A workbench event names a workspace, not a chat.
      if (kind === "workbench") {
        workChanged(null);
      }
      if (kind === "queue" && typeof payload.sessionId === "string" && payload.queue && typeof payload.queue === "object") {
        const sessionId = payload.sessionId;
        const raw = payload.queue as {
          items?: { id: string; text: string; images?: string[] }[];
          paused?: boolean;
          reason?: string | null;
          revision?: number;
        };
        const queue = {
          items: Array.isArray(raw.items)
            ? raw.items.map(({ id, text, images }) => ({
                id,
                text,
                ...(Array.isArray(images) && images.length > 0 ? { images } : {}),
              }))
            : [],
          paused: raw.paused === true,
          reason: typeof raw.reason === "string" ? raw.reason : null,
          ...(typeof raw.revision === "number" ? { revision: raw.revision } : {}),
        };
        service.broadcast(
          "queue",
          { sessionId, queue },
          (device) => connections.get(device.id)?.open.has(sessionId) === true,
        );
      }
      push.onInsightEvent(payload);
    }
  });
  await listen("workspace://changed", () => {
    listChanged();
  });

  await listen("remote://keepalive", () => {
    service.poke();
  });
  if (typeof window !== "undefined") {
    window.addEventListener("online", () => service.poke());
  }

  await listen<RemoteCommand>(COMMAND_EVENT, ({ payload }) => {
    void (async () => {
      try {
        switch (payload.cmd) {
          case "startPairing":
            await service.startPairing();
            break;
          case "cancelPairing":
            service.cancelPairing();
            break;
          case "approve":
            await service.approvePairing(payload.level);
            break;
          case "deny":
            service.denyPairing();
            break;
          case "desktop":
            await service.setDesktop(payload.id, payload.enabled);
            break;
          case "revoke":
            await service.revoke(payload.id);
            break;
          case "rename":
            await service.rename(payload.id, payload.name);
            break;
          case "setLevel":
            await service.setLevel(payload.id, payload.level);
            break;
          case "state":
            break;
        }
      } finally {
        publish(service.state());
      }
    })();
  });

  try {
    const overview = await invoke<{ host: { name: string } }>("remote_overview");
    hostName = overview.host.name;
  } catch {
    // The default name stands.
  }
  await service.start();
  publish(service.state());
}
