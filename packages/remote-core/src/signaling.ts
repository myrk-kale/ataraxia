/**
 * The client of the signaling server (a Cloudflare Worker, see `apps/remote/worker`).
 *
 * The server is a rendezvous and a dumb relay: it puts a host and the peers that come to its
 * room in touch and hands opaque messages from one to the other. Everything of substance in them
 * is signed or sealed by the ends (see `handshake.ts`), so a server that misbehaves can only
 * refuse service.
 *
 * Wire (JSON text frames):
 *   to the server   { t: "join", role: "host" | "peer", token? }   first, once
 *                   { t: "msg", to?, d }                           d: base64url, opaque
 *   from the server { t: "joined", role, peer?, host }             answer to join
 *                   { t: "peer", id, online }                      to the host
 *                   { t: "host", online }                          to a peer
 *                   { t: "msg", from?, d }
 *                   { t: "error", code }
 */

import { b64u, fromB64u } from "./bytes";

export type SignalingEvents = {
  /** The socket is joined (again, after a reconnection). `host`: a host is in the room. */
  onJoined?: (info: { peer: string | null; host: boolean }) => void;
  onPeer?: (peer: string, online: boolean) => void;
  onHost?: (online: boolean) => void;
  onMessage: (frame: Uint8Array, from: string | null) => void;
  /** The server said no and will not change its mind (a bad token, a full room). */
  onRefused?: (code: string) => void;
  onState?: (state: SignalingState) => void;
};

export type SignalingState = "connecting" | "open" | "closed";

export type SignalingOptions = {
  /** `wss://remote.useataraxia.com`, no path. */
  server: string;
  room: string;
  role: "host" | "peer";
  /** The host's secret for this room: whoever claims a room first keeps it. */
  token?: string;
  WebSocket?: typeof WebSocket;
  /** Reconnect after the socket drops. The host does; a peer decides for itself. */
  reconnect?: boolean;
} & SignalingEvents;

const HEARTBEAT_MS = 20_000;
const PONG_GRACE_MS = 10_000;
const BACKOFF_MS = [500, 1_000, 2_000, 5_000, 10_000, 20_000];
/** Close codes the server uses to mean "do not come back with this". */
const REFUSED = new Map<number, string>([
  [4401, "bad-token"],
  [4403, "forbidden"],
  [4408, "room-full"],
  [4413, "too-large"],
  [4429, "rate-limited"],
]);

export class Signaling {
  private socket: WebSocket | null = null;
  private attempt = 0;
  private closed = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private beat: ReturnType<typeof setInterval> | null = null;
  private pingSentAt: number | null = null;
  state: SignalingState = "closed";

  constructor(private readonly options: SignalingOptions) {}

  connect(): void {
    this.closed = false;
    this.open();
  }

  /**
   * Called after wake-from-sleep, network changes, or Rust keepalives: immediately reconnects a
   * stalled socket or sends a ping if the connection is open.
   */
  poke(): void {
    if (this.closed) {
      return;
    }
    if (!this.socket) {
      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = null;
      }
      this.attempt = 0;
      this.open();
      return;
    }
    if (this.socket.readyState === 1) {
      this.heartbeat(this.socket);
    }
  }

  private setState(state: SignalingState) {
    if (this.state !== state) {
      this.state = state;
      this.options.onState?.(state);
    }
  }

  private open() {
    if (this.closed || this.socket) {
      return;
    }
    const Impl = this.options.WebSocket ?? globalThis.WebSocket;
    this.setState("connecting");
    const url = `${this.options.server.replace(/\/$/, "")}/signal/${encodeURIComponent(this.options.room)}`;
    const socket = new Impl(url);
    this.socket = socket;
    socket.onopen = () => {
      this.attempt = 0;
      this.pingSentAt = null;
      const join: Record<string, unknown> = { t: "join", role: this.options.role };
      if (this.options.token) {
        join.token = this.options.token;
      }
      socket.send(JSON.stringify(join));
      this.beat = setInterval(() => this.heartbeat(socket), HEARTBEAT_MS);
    };
    socket.onmessage = (event) => {
      if (typeof event.data !== "string") {
        return;
      }
      this.pingSentAt = null;
      if (event.data === "pong") {
        return;
      }
      this.receive(event.data);
    };
    socket.onclose = (event) => this.dropped(socket, event.code);
    socket.onerror = () => undefined;
  }

  private heartbeat(socket: WebSocket) {
    const now = Date.now();
    // Only declare the socket dead when an actual ping went unanswered past the grace period;
    // a single delayed timer after OS sleep/throttling probes first instead of killing a live link.
    if (this.pingSentAt !== null && now - this.pingSentAt > Math.max(HEARTBEAT_MS, PONG_GRACE_MS)) {
      socket.close();
      this.dropped(socket, 4000);
      return;
    }
    if (socket.readyState === 1) {
      this.pingSentAt ??= now;
      socket.send("ping");
    }
  }

  private dropped(socket: WebSocket, code: number) {
    if (this.socket !== socket) {
      return;
    }
    this.socket = null;
    if (this.beat) {
      clearInterval(this.beat);
      this.beat = null;
    }
    const refused = REFUSED.get(code);
    if (refused) {
      this.closed = true;
      this.setState("closed");
      this.options.onRefused?.(refused);
      return;
    }
    if (this.closed || !this.options.reconnect) {
      this.setState("closed");
      return;
    }
    this.setState("connecting");
    const wait = BACKOFF_MS[Math.min(this.attempt++, BACKOFF_MS.length - 1)]!;
    this.timer = setTimeout(() => this.open(), wait);
  }

  private receive(raw: string) {
    let message: { t?: string; [key: string]: unknown };
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    switch (message.t) {
      case "joined":
        this.setState("open");
        this.options.onJoined?.({
          peer: typeof message.peer === "string" ? message.peer : null,
          host: message.host === true,
        });
        break;
      case "peer":
        if (typeof message.id === "string") {
          this.options.onPeer?.(message.id, message.online === true);
        }
        break;
      case "host":
        this.options.onHost?.(message.online === true);
        break;
      case "msg":
        if (typeof message.d === "string") {
          try {
            this.options.onMessage(fromB64u(message.d), typeof message.from === "string" ? message.from : null);
          } catch {
            // Not base64url: not ours.
          }
        }
        break;
      case "error":
        break;
    }
  }

  /** Sends a frame to the host (from a peer) or to one peer (from the host). */
  send(frame: Uint8Array, to?: string): boolean {
    if (this.socket?.readyState !== 1 || this.state !== "open") {
      return false;
    }
    const message: Record<string, unknown> = { t: "msg", d: b64u(frame) };
    if (to) {
      message.to = to;
    }
    this.socket.send(JSON.stringify(message));
    return true;
  }

  close(): void {
    this.closed = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.beat) {
      clearInterval(this.beat);
      this.beat = null;
    }
    const socket = this.socket;
    this.socket = null;
    socket?.close(1000);
    this.setState("closed");
  }
}
