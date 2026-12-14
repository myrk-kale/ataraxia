// @vitest-environment node
/**
 * The window that keeps remote mode's connection, run for real against a real signaling server
 * (`wrangler dev`) with a phone that signs like the real one: Tauri's `invoke` and events are
 * stand-ins, everything else is what the app runs. It checks what the hidden window must do for
 * a phone to pair, be approved from Settings, ask the app something, and be removed.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  CTX_HOST,
  RemoteClient,
  b64u,
  dsaGenerate,
  dsaSign,
  frame,
  fromB64u,
  generateIdentity,
  hmac,
  random,
  sign,
  utf8,
  type ClientRecord,
  type ClientStatus,
  type HostState,
} from "@ataraxia/remote-core";
import { SoftwareAuthenticator } from "@ataraxia/remote-core/testing";
import { startServer } from "../../../remote/test/server";

type Listener = (event: { payload: unknown }) => void;
const listeners = new Map<string, Set<Listener>>();
const emitted: { name: string; payload: unknown }[] = [];
const dispatch = (name: string, payload: unknown) => {
  emitted.push({ name, payload });
  for (const listener of listeners.get(name) ?? []) {
    listener({ payload });
  }
};

// In-memory stand-in for the Rust RemoteKeyVault Tauri commands.
let mockVaultPromise: Promise<{
  identity: Awaited<ReturnType<typeof generateIdentity>>;
  pq: ReturnType<typeof dsaGenerate>;
  roomSecret: Uint8Array<ArrayBuffer>;
}> | null = null;
const mockVault = () => (mockVaultPromise ??= generateIdentity().then((identity) => ({ identity, pq: dsaGenerate(), roomSecret: random(32) })));
let mockRegistry: { devices: unknown[]; revoked: unknown[] } = { devices: [], revoked: [] };

const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
  switch (command) {
    case "remote_host_public": {
      const v = await mockVault();
      return { ec: b64u(v.identity.spki), pq: b64u(v.pq.publicKey), storage: "keychain" };
    }
    case "remote_host_sign_handshake": {
      const v = await mockVault();
      const t1 = fromB64u(String(args?.transcriptHash ?? ""));
      const message = frame("ataraxia/host-sig/v3", t1);
      const se = await sign(v.identity, message);
      const sp = dsaSign(v.pq.secretKey, message, CTX_HOST);
      return { se: b64u(se), sp: b64u(sp) };
    }
    case "remote_room_token": {
      const v = await mockVault();
      return b64u(await hmac(v.roomSecret, utf8(`ataraxia/remote/room/${String(args?.room ?? "")}`)));
    }
    case "remote_registry_load":
      return mockRegistry;
    case "remote_registry_save":
      mockRegistry = args?.registry as { devices: unknown[]; revoked: unknown[] };
      return null;
    case "remote_folders":
      return { path: "/work", parent: "/", separator: "/", folders: ["project"] };
    case "remote_view_open":
      return null;
    case "workspace_bootstrap":
      return { sessions: [], selected_session_id: null };
    case "remote_overview":
      return {
        host: { name: "Test Mac", version: "0.0.0" },
        repositories: [{ id: "r1", name: "ataraxia" }],
        workspaces: [],
        worktrees: [],
        chats: [{ id: "c1", title: "A chat", provider: "claude", status: "ready" }],
      };
    case "agent_list_providers":
      return [{ kind: "claude", display_name: "Claude Code", available: true }];
    case "session_get":
      return { id: args?.sessionId, kind: "chat", title: "A chat", provider: "claude", model: null, agent: null, repository_id: "r1", worktree_id: "w1", updated_at: "now", last_opened_at: null };
    case "agent_start_session":
      return null;
    case "agent_get_snapshot":
      return { items: [], status: "ready", pendingPermission: null, contextUsage: null };
    case "agent_queue":
      return { items: [] };
    case "agent_get_options":
      return { models: [], efforts: [] };
    case "agent_prompt":
      return null;
    default:
      throw new Error(`unexpected command ${command}`);
  }
});

vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...(args as [string, Record<string, unknown>?])) }));
vi.mock("@tauri-apps/api/event", () => ({
  emit: async (name: string, payload: unknown) => dispatch(name, payload),
  listen: async (name: string, listener: Listener) => {
    const set = listeners.get(name) ?? new Set<Listener>();
    set.add(listener);
    listeners.set(name, set);
    return () => set.delete(listener);
  },
}));

let server: Awaited<ReturnType<typeof startServer>>;

// It starts a real server (`wrangler dev`), so it runs on request: `pnpm test:remote-e2e`.
const enabled = Boolean(process.env.REMOTE_E2E);

beforeAll(async () => {
  if (!enabled) {
    return;
  }
  server = await startServer(8797);
  vi.stubEnv("VITE_REMOTE_SERVER", server.url);
});
afterAll(() => server?.stop());

async function until(check: () => boolean, what: string, ms = 10_000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe.skipIf(!enabled)("the window that keeps remote mode's connection", () => {
  it("pairs a phone from Settings, answers its requests through the app's commands, and removes it", async () => {
    const { startRemoteHost } = await import("./host");
    const { STATE_EVENT, COMMAND_EVENT } = await import("./shared");
    let state: HostState | null = null;
    (listeners.get(STATE_EVENT) ?? (listeners.set(STATE_EVENT, new Set()), listeners.get(STATE_EVENT)!)).add(({ payload }) => (state = payload as HostState));
    await startRemoteHost();
    await until(() => state?.signaling === "open", "the host to reach the server");

    dispatch(COMMAND_EVENT, { cmd: "startPairing" });
    await until(() => state?.pairing != null, "a pairing link");
    const link = state!.pairing!.url;
    expect(link.startsWith(server.url)).toBe(true);

    let record: ClientRecord | null = null;
    let status!: ClientStatus;
    const authenticator = new SoftwareAuthenticator();
    const phone = new RemoteClient({
      server: server.url.replace("http", "ws"),
      origin: server.url,
      authenticator,
      store: { load: async () => record, save: async (next) => void (record = next) },
      onStatus: (next) => (status = next),
      onEvent: () => undefined,
      RTCPeerConnection: null,
    });
    await phone.load();
    await phone.setDeviceName("Test phone");
    const pairing = phone.pair(link, () => undefined);
    await until(() => state?.pairing?.request != null, "the request in Settings");
    expect(state!.pairing!.request!.name).toBe("Test phone");
    dispatch(COMMAND_EVENT, { cmd: "approve", level: 1 });
    await pairing;
    expect(state!.devices.map((device) => device.name)).toEqual(["Test phone"]);
    expect(state!.devices[0]!.maxLevel).toBe(1);

    await phone.connect();
    await until(() => status.kind === "connected", "the session", 15_000);

    dispatch(COMMAND_EVENT, { cmd: "desktop", id: state!.devices[0]!.id, enabled: true });
    expect(await phone.request("desktop.available")).toBe(false);
    await expect(phone.request("desktop.invoke", { command: "terminal_write", args: {} })).rejects.toThrow(/denied/);
    const overview = (await phone.request("overview")) as { host: { name: string }; providers: { name: string }[] };
    expect(overview.host.name).toBe("Test Mac");
    expect(overview.providers).toEqual([{ kind: "claude", name: "Claude Code", available: true }]);

    const chat = "11111111-1111-4111-8111-111111111111";
    await phone.request("chat.open", { sessionId: chat });
    await phone.request("chat.prompt", { sessionId: chat, text: "hello from the phone" });
    expect(invoke).toHaveBeenCalledWith("agent_prompt", { sessionId: chat, text: "hello from the phone", images: [] });
    // Level 1 is this phone's ceiling: allowing a command is refused before the app is asked.
    await expect(phone.request("chat.permission", { sessionId: chat, requestId: chat, allow: true })).rejects.toThrow(/may not do that/);
    expect(invoke).not.toHaveBeenCalledWith("agent_resolve_permission", expect.anything());

    // What the app's agents do reaches an open chat on the phone.
    const events: unknown[] = [];
    phone.disconnect();
    const watcher = new RemoteClient({
      server: server.url.replace("http", "ws"),
      origin: server.url,
      authenticator,
      store: { load: async () => record, save: async () => undefined },
      onStatus: (next) => (status = next),
      onEvent: (event, data) => events.push([event, data]),
      RTCPeerConnection: null,
    });
    await watcher.load();
    await watcher.connect(true);
    await until(() => status.kind === "connected", "the second session", 15_000);
    await watcher.request("chat.open", { sessionId: chat });
    dispatch("agent://event", { seq: 99, type: "turnDone", sessionId: chat });
    await until(() => events.some((entry) => (entry as [string, { type?: string }])[0] === "agent"), "the app's event on the phone");

    const id = state!.devices[0]!.id;
    dispatch(COMMAND_EVENT, { cmd: "setLevel", id, level: 2 });
    await until(() => state!.devices[0]!.maxLevel === 2, "full chat permissions");
    expect(await watcher.request("desktop.available")).toBe(false);
    dispatch(COMMAND_EVENT, { cmd: "desktop", id, enabled: true });
    expect(await watcher.request("desktop.available")).toBe(true);
    const count = authenticator.counter;
    await watcher.request("desktop.invoke", { command: "remote_view_open", args: { remoteView: 0, targetView: 1, sessionId: chat } });
    expect(invoke).toHaveBeenCalledWith("remote_view_open", { remoteView: `${id}-0`, targetView: `${id}-1`, sessionId: chat });
    await watcher.request("desktop.invoke", { command: "workspace_bootstrap", args: { remoteView: 1 } });
    expect(invoke).toHaveBeenCalledWith("workspace_bootstrap", { remoteView: `${id}-1` });
    expect(await watcher.request("desktop.invoke", { command: "remote_folders", args: { path: null } }))
      .toMatchObject({ folders: ["project"] });
    expect(authenticator.counter).toBe(count);
    const providers = { command: "agent_list_providers", args: {} };
    expect(await watcher.request("desktop.invoke", providers)).toMatchObject([{ kind: "claude" }]);
    await expect(watcher.request("desktop.invoke", { command: "remote_registry_load", args: {} })).rejects.toThrow(/denied/);
    dispatch("terminal://output", { data: "test" });
    await until(() => events.some(entry => (entry as [string])[0] === "desktop.event"), "desktop event");
    dispatch(COMMAND_EVENT, { cmd: "desktop", id, enabled: false });
    await expect(watcher.request("desktop.invoke", providers)).rejects.toThrow(/denied/);
    dispatch(COMMAND_EVENT, { cmd: "revoke", id });
    await until(() => status.kind === "unpaired", "the phone to learn it was removed", 20_000);
    expect(state!.devices).toEqual([]);
    watcher.disconnect();
  }, 90_000);
});
