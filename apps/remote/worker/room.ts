/**
 * One room of the signaling server: a computer (the host) and the phones paired with it.
 *
 * The room is a dumb relay. It hands a phone's messages to the host, and the host's messages to
 * the phone they name, and tells each side when the other comes and goes. It never looks inside a
 * message: everything a phone and a computer say to each other is signed or sealed by them, so
 * this code is trusted for availability only.
 *
 * What it does guard: the host role is claimed by the first token it sees and kept for that token
 * (so a stranger who learns the room's name cannot pose as the host), frames are small, each
 * socket has a rate, and a room has few phones.
 */

import { DurableObject } from "cloudflare:workers";

export type Env = {
  ROOMS: DurableObjectNamespace<Room>;
  /** A limit per address on new connections (see wrangler.jsonc). Absent in tests that do not set it up. */
  LIMITER?: RateLimit;
  /** Optional: Cloudflare Realtime TURN, for networks where a direct connection is impossible. */
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
};

type Attachment = { role: "host" | "peer" | null; id: string | null };

/** What one frame may weigh: a sealed 16 KiB piece is about 22 KiB in base64url, and then some. */
const MAX_MESSAGE = 64 * 1024;
const MAX_PEERS = 8;
/** Total WebSockets (joined + unjoined) permitted in one room at once. */
const MAX_SOCKETS = 16;
/** Frames a socket may send in a burst, and per second after that. */
const BURST = 200;
const PER_SECOND = 100;
const PAIRING_TTL_MS = 10 * 60_000;
const HOST_TTL_MS = 90 * 24 * 3600_000;

const buckets = new WeakMap<WebSocket, { tokens: number; at: number }>();

function allowed(ws: WebSocket): boolean {
  const now = Date.now();
  const bucket = buckets.get(ws) ?? { tokens: BURST, at: now };
  bucket.tokens = Math.min(BURST, bucket.tokens + ((now - bucket.at) / 1000) * PER_SECOND);
  bucket.at = now;
  buckets.set(ws, bucket);
  if (bucket.tokens < 1) {
    return false;
  }
  bucket.tokens -= 1;
  return true;
}

async function digest(token: string): Promise<string> {
  const bytes = new TextEncoder().encode(`ataraxia/room-token/v1:${token}`);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...hash].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function equalConstantTime(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(9));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_");
}

export class Room extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Heartbeats are answered without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/exists") {
      const claimed = (await this.ctx.storage.get("host")) !== undefined;
      return Response.json({ claimed });
    }
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected a WebSocket.", { status: 426 });
    }
    if (this.ctx.getWebSockets().length >= MAX_SOCKETS) {
      return new Response("Room busy.", { status: 503 });
    }
    // The room's own name is in the path; the pairing rooms (`p-…`) are forgotten sooner.
    let name: string;
    try {
      name = decodeURIComponent(url.pathname.split("/").pop() ?? "");
    } catch {
      return new Response("Bad room.", { status: 400 });
    }
    if ((await this.ctx.storage.get<string>("name")) === undefined) {
      await this.ctx.storage.put("name", name);
    }
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ role: null, id: null } satisfies Attachment);
    return new Response(null, { status: 101, webSocket: client });
  }

  private sockets(role: "host" | "peer"): WebSocket[] {
    return this.ctx.getWebSockets().filter((ws) => (ws.deserializeAttachment() as Attachment | null)?.role === role);
  }

  private send(ws: WebSocket, message: object) {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // The socket is closing; its close handler cleans up.
    }
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (typeof raw !== "string") {
      ws.close(1003, "text only");
      return;
    }
    if (raw.length > MAX_MESSAGE) {
      ws.close(4413, "too large");
      return;
    }
    if (!allowed(ws)) {
      ws.close(4429, "slow down");
      return;
    }
    let message: { t?: unknown; role?: unknown; token?: unknown; to?: unknown; d?: unknown };
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    const attachment = (ws.deserializeAttachment() as Attachment | null) ?? { role: null, id: null };
    if (message.t === "join") {
      await this.join(ws, attachment, message);
      return;
    }
    if (!attachment.role) {
      ws.close(4403, "join first");
      return;
    }
    if (message.t !== "msg" || typeof message.d !== "string") {
      return;
    }
    if (attachment.role === "peer") {
      for (const host of this.sockets("host")) {
        this.send(host, { t: "msg", from: attachment.id, d: message.d });
      }
    } else if (attachment.role === "host" && typeof message.to === "string") {
      const target = this.sockets("peer").find((peer) => (peer.deserializeAttachment() as Attachment).id === message.to);
      if (target) {
        this.send(target, { t: "msg", d: message.d });
      }
    }
  }

  private async join(ws: WebSocket, attachment: Attachment, message: { role?: unknown; token?: unknown }) {
    if (attachment.role) {
      return;
    }
    if (message.role === "host") {
      const token = message.token;
      if (typeof token !== "string" || token.length < 16 || token.length > 128) {
        ws.close(4401, "token required");
        return;
      }
      const hash = await digest(token);
      const stored = await this.ctx.storage.get<string>("host");
      if (stored === undefined) {
        await this.ctx.storage.put("host", hash);
      } else if (!equalConstantTime(stored, hash)) {
        ws.close(4401, "not this room's host");
        return;
      }
      // The same host coming back (a new socket before the old one noticed it died) wins.
      for (const old of this.sockets("host")) {
        old.close(4000, "replaced");
      }
      ws.serializeAttachment({ role: "host", id: null } satisfies Attachment);
      const name = (await this.ctx.storage.get<string>("name")) ?? "";
      await this.ctx.storage.setAlarm(Date.now() + (name.startsWith("p-") ? PAIRING_TTL_MS : HOST_TTL_MS));
      this.send(ws, { t: "joined", role: "host", host: true });
      for (const peer of this.sockets("peer")) {
        this.send(peer, { t: "host", online: true });
        this.send(ws, { t: "peer", id: (peer.deserializeAttachment() as Attachment).id, online: true });
      }
      return;
    }
    if (message.role === "peer") {
      if (this.sockets("peer").length >= MAX_PEERS) {
        ws.close(4408, "room full");
        return;
      }
      const id = randomId();
      ws.serializeAttachment({ role: "peer", id } satisfies Attachment);
      const hosts = this.sockets("host");
      this.send(ws, { t: "joined", role: "peer", peer: id, host: hosts.length > 0 });
      for (const host of hosts) {
        this.send(host, { t: "peer", id, online: true });
      }
      return;
    }
    ws.close(4403, "unknown role");
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    this.left(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.left(ws);
  }

  private left(ws: WebSocket) {
    const attachment = ws.deserializeAttachment() as Attachment | null;
    if (attachment?.role === "host") {
      // Another host socket may already have replaced this one.
      if (this.sockets("host").filter((other) => other !== ws).length === 0) {
        for (const peer of this.sockets("peer")) {
          this.send(peer, { t: "host", online: false });
        }
      }
    } else if (attachment?.role === "peer") {
      for (const host of this.sockets("host")) {
        this.send(host, { t: "peer", id: attachment.id, online: false });
      }
    }
  }

  /** A room nobody came back to is forgotten. */
  async alarm(): Promise<void> {
    if (this.ctx.getWebSockets().length === 0) {
      await this.ctx.storage.deleteAll();
    } else {
      await this.ctx.storage.setAlarm(Date.now() + PAIRING_TTL_MS);
    }
  }
}
