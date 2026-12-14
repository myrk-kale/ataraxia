/**
 * The computer's side of remote mode: keeps itself reachable at the signaling server, pairs new
 * phones, and serves the ones already paired. It knows nothing of Tauri or of chats; what a phone
 * may ask is the `connect` function the embedder passes in (see `apps/desktop/src/remote`).
 *
 * Every paired phone has a room of its own on the signaling server. Removing a phone is leaving
 * its room: it keeps knowing a name nobody answers at.
 */

import { b64u, concat, random, text, utf8 } from "./bytes";
import { CHANNEL } from "./channel";
import { RequestChecker } from "./auth";
import {
  generateIdentity,
  generateWrapKey,
  hmac,
  unwrap,
  wrap,
  type Identity,
  type Wrapped,
} from "./crypto";
import {
  PairingResponder,
  answerHello,
  generatePairingLink,
  hostFingerprint,
  pairingKeys,
  pairingUrl,
  type DeviceRecord,
  type Finish,
  type Hello,
  type Pair1,
  type PairingRequest,
  type PendingSession,
  type Refusal,
} from "./handshake";
import { DEFAULT_ICE, Link, type TransportKind } from "./link";
import { dsaGenerate, dsaKeysFromSeed } from "./pq";
import { Rpc, type RpcHandler } from "./rpc";
import { Signaling, type SignalingState } from "./signaling";
import { DEFAULT_ORIGIN } from "./webauthn";

export type { DeviceRecord };

/**
 * What the computer keeps between runs. The ML-DSA seed and the secret that proves a room is the
 * computer's are sealed with a key that cannot be read out of the store.
 */
export type HostRecord = {
  identity: Identity;
  /** ML-DSA-65 public key. */
  pq: Uint8Array<ArrayBuffer>;
  vault: { key: CryptoKey; wrapped: Wrapped };
  devices: DeviceRecord[];
  /**
   * Rooms of phones that were removed. The computer keeps answering in them, "I do not know you",
   * for a while, so a removed phone learns it was removed instead of waiting for a computer that
   * is there.
   */
  revoked?: { room: string; deviceId: string; at: number }[];
};

/** A record an earlier build of remote mode left (other keys, other fields) is not one this protocol can use: it is replaced. */
function current(record: HostRecord | null): record is HostRecord {
  return (
    record !== null &&
    typeof record === "object" &&
    record.identity?.privateKey instanceof CryptoKey &&
    record.pq instanceof Uint8Array &&
    record.vault?.key instanceof CryptoKey &&
    record.vault.wrapped !== undefined &&
    Array.isArray(record.devices)
  );
}

export type HostStore = {
  load(): Promise<HostRecord | null>;
  save(record: HostRecord): Promise<void>;
};

export type HostConnection = { id: string; name: string; kind: TransportKind; since: number };

export type DeviceView = Pick<
  DeviceRecord,
  "id" | "name" | "pairedAt" | "lastSeenAt" | "hardwareVault" | "syncedPasskey" | "maxLevel"
>;

export type HostState = {
  running: boolean;
  signaling: SignalingState;
  devices: DeviceView[];
  connections: HostConnection[];
  pairing: {
    /** What the QR code carries and what is copied: the page, with the secret in its fragment. */
    url: string;
    expiresAt: number;
    /** A phone read the link and waits to be let in. */
    request: { name: string; sas: string; hardwareVault: boolean; syncedPasskey: boolean } | null;
  } | null;
};

export type HostOptions = {
  /** `wss://remote.useataraxia.com`. */
  server: string;
  /** The page phones open (`https://remote.useataraxia.com`): where the pairing link points, and the one origin a credential may belong to. */
  origin?: string;
  /** More origins to trust, for development. */
  extraOrigins?: string[];
  store: HostStore;
  /** The name the computer gives itself on the phone. */
  hostName: () => string;
  /** What a connected device may ask. Called once per session. */
  connect: (device: { id: string; name: string }, emit: (event: string, data?: unknown) => void) => RpcHandler;
  onState: (state: HostState) => void;
  /** Called when a session ends, so the embedder can drop what it kept for it. */
  onDisconnect?: (device: { id: string; name: string }) => void;
  iceServers?: (room: string) => Promise<RTCIceServer[]>;
  WebSocket?: typeof WebSocket;
  RTCPeerConnection?: (new (config: RTCConfiguration) => RTCPeerConnection) | null;
  p2pTimeoutMs?: number;
};

const MAX_SESSIONS = 4;
const IDLE_MS = 70_000;
/** A pairing link works once and for this long: long enough to add the app to an iPhone's home screen. */
export const LINK_TTL_MS = 300_000;
const MAX_PAIRING_FAILURES = 3;
/** A phone that gets the handshake wrong this often in a row is ignored for a while. */
const MAX_HANDSHAKE_FAILURES = 5;
const COOLDOWN_MS = 30_000;
const HANDSHAKE_MS = 60_000;
/** After a phone's person was verified, it may reconnect without being asked again for this long. */
export const ASSERT_WINDOW_MS = 10 * 60_000;
const SECRET_AAD = "ataraxia/remote/host/v2";
const REVOKED_KEEP_MS = 30 * 24 * 3600_000;
const MAX_REVOKED = 8;

type Session = {
  key: string;
  deviceId: string;
  peer: string;
  name: string;
  link: Link;
  rpc: Rpc;
  since: number;
  lastActivity: number;
  ready: boolean;
};

type Pairing = {
  expiresAt: number;
  url: string;
  signaling: Signaling;
  responder: PairingResponder;
  peer: string | null;
  request: PairingRequest | null;
  timer: ReturnType<typeof setTimeout>;
};

type Room = {
  deviceId: string;
  signaling: Signaling;
  handshakes: Map<string, { pending: PendingSession; timer: ReturnType<typeof setTimeout> }>;
  failures: number;
  coolUntil: number;
  /** When this phone's person was last verified: while pairing, and by every hello that carried a passkey assertion. */
  verifiedAt: number;
};

function handshakeFrame(message: object): Uint8Array {
  return concat(new Uint8Array([CHANNEL.handshake]), utf8(JSON.stringify(message)));
}

export class HostService {
  private record: HostRecord | null = null;
  /** The secrets, open, while the computer runs. */
  private secrets: { pqSecret: Uint8Array; pq: Uint8Array<ArrayBuffer>; roomSecret: Uint8Array } | null = null;
  private rooms = new Map<string, Room>();
  private sessions = new Map<string, Session>();
  private pairing: Pairing | null = null;
  private running = false;
  private signalingState: SignalingState = "closed";
  private sweep: ReturnType<typeof setInterval> | null = null;
  private readonly origin: string;
  private readonly origins: string[];

  constructor(private readonly o: HostOptions) {
    this.origin = (o.origin ?? DEFAULT_ORIGIN).replace(/\/$/, "");
    this.origins = [this.origin, ...(o.extraOrigins ?? [])];
  }

  state(): HostState {
    return {
      running: this.running,
      signaling: this.signalingState,
      devices: (this.record?.devices ?? []).map(
        ({ id, name, pairedAt, lastSeenAt, hardwareVault, syncedPasskey, maxLevel }): DeviceView => ({
          id,
          name,
          pairedAt,
          lastSeenAt,
          hardwareVault,
          syncedPasskey,
          maxLevel,
        }),
      ),
      connections: [...this.sessions.values()]
        .filter((session) => session.ready)
        .map((session) => ({ id: session.deviceId, name: session.name, kind: session.link.kind ?? "relay", since: session.since })),
      pairing: this.pairing
        ? {
            url: this.pairing.url,
            expiresAt: this.pairing.expiresAt,
            request: this.pairing.request
              ? {
                  name: this.pairing.request.device.name,
                  sas: this.pairing.request.sas,
                  hardwareVault: this.pairing.request.device.hardwareVault,
                  syncedPasskey: this.pairing.request.device.syncedPasskey,
                }
              : null,
          }
        : null,
    };
  }

  private publish() {
    this.o.onState(this.state());
  }

  private async persist() {
    if (this.record) {
      await this.o.store.save(this.record);
    }
  }

  private async makeRecord(): Promise<{ record: HostRecord; secrets: NonNullable<HostService["secrets"]> }> {
    const keys = dsaGenerate();
    const roomSecret = random(32);
    const key = await generateWrapKey();
    const wrapped = await wrap(key, concat(keys.seed, roomSecret), SECRET_AAD);
    const record: HostRecord = { identity: await generateIdentity(), pq: keys.publicKey, vault: { key, wrapped }, devices: [] };
    return { record, secrets: { pqSecret: keys.secretKey, pq: keys.publicKey, roomSecret } };
  }

  private async openSecrets(record: HostRecord): Promise<NonNullable<HostService["secrets"]>> {
    const blob = await unwrap(record.vault.key, record.vault.wrapped, SECRET_AAD);
    if (!blob || blob.length !== 64) {
      throw new Error("This computer's remote keys could not be opened.");
    }
    const keys = dsaKeysFromSeed(blob.slice(0, 32));
    return { pqSecret: keys.secretKey, pq: record.pq, roomSecret: blob.slice(32) };
  }

  /** The keys phones pin: shown nowhere, but part of every pairing link. */
  async fingerprint(): Promise<Uint8Array<ArrayBuffer>> {
    if (!this.record) {
      throw new Error("Remote access is off.");
    }
    return hostFingerprint({ ec: this.record.identity.spki, pq: this.record.pq });
  }

  private async token(room: string): Promise<string> {
    return b64u(await hmac(this.secrets!.roomSecret, utf8(`ataraxia/remote/room/${room}`)));
  }

  async start(): Promise<void> {
    if (this.running) {
      return;
    }
    let record = await this.o.store.load();
    if (!current(record)) {
      record = null;
    }
    if (!record) {
      const made = await this.makeRecord();
      record = made.record;
      await this.o.store.save(record);
      this.secrets = made.secrets;
    } else {
      this.secrets = await this.openSecrets(record);
    }
    this.record = record;
    this.running = true;
    const now = Date.now();
    record.revoked = (record.revoked ?? []).filter((entry) => now - entry.at < REVOKED_KEEP_MS);
    for (const device of record.devices) {
      void this.listen({ id: device.id, room: device.room, pairedAt: device.pairedAt });
    }
    for (const entry of record.revoked) {
      void this.listen({ id: entry.deviceId, room: entry.room, pairedAt: 0 });
    }
    this.sweep = setInterval(() => this.reap(), 15_000);
    this.updateSignaling();
    this.publish();
  }

  stop(): void {
    this.running = false;
    this.cancelPairing();
    for (const key of [...this.sessions.keys()]) {
      this.drop(key, "Remote access was turned off.");
    }
    for (const room of this.rooms.values()) {
      for (const entry of room.handshakes.values()) {
        clearTimeout(entry.timer);
      }
      room.signaling.close();
    }
    this.rooms.clear();
    if (this.sweep) {
      clearInterval(this.sweep);
      this.sweep = null;
    }
    this.secrets?.pqSecret.fill(0);
    this.secrets?.roomSecret.fill(0);
    this.secrets = null;
    this.signalingState = "closed";
    this.publish();
  }

  private reap() {
    const now = Date.now();
    for (const [key, session] of this.sessions) {
      if (now - session.lastActivity > IDLE_MS) {
        this.drop(key, "The phone stopped answering.");
      }
    }
  }

  /** "open" when every phone's room is, "connecting" while one is not. */
  private updateSignaling() {
    const states = [...this.rooms.values()].map((room) => room.signaling.state);
    const next: SignalingState =
      !this.running ? "closed" : states.length === 0 ? "open" : states.every((state) => state === "open") ? "open" : states.some((state) => state === "connecting") ? "connecting" : "closed";
    if (next !== this.signalingState) {
      this.signalingState = next;
      this.publish();
    }
  }

  // -- Sessions ----------------------------------------------------------------------------

  /** Opens a paired phone's room and waits in it. */
  private async listen(device: { id: string; room: string; pairedAt: number }): Promise<void> {
    if (this.rooms.has(device.id) || !this.secrets) {
      return;
    }
    const token = await this.token(device.room);
    const room: Room = {
      deviceId: device.id,
      handshakes: new Map(),
      failures: 0,
      coolUntil: 0,
      verifiedAt: device.pairedAt,
      signaling: new Signaling({
        server: this.o.server,
        room: device.room,
        role: "host",
        token,
        reconnect: true,
        WebSocket: this.o.WebSocket,
        onState: () => this.updateSignaling(),
        onMessage: (frame, from) => from && void this.onFrame(room, frame, from),
        onPeer: (peer, online) => {
          if (!online) {
            this.drop(`${device.id}/${peer}`, "The phone went away.");
            const pending = room.handshakes.get(peer);
            if (pending) {
              clearTimeout(pending.timer);
              room.handshakes.delete(peer);
            }
          }
        },
      }),
    };
    this.rooms.set(device.id, room);
    room.signaling.connect();
  }

  private device(id: string): DeviceRecord | null {
    return this.record?.devices.find((device) => device.id === id) ?? null;
  }

  private async onFrame(room: Room, frame: Uint8Array, peer: string): Promise<void> {
    if (frame[0] === CHANNEL.handshake) {
      await this.onHandshake(room, frame, peer);
      return;
    }
    const session = this.sessions.get(`${room.deviceId}/${peer}`);
    if (session) {
      session.lastActivity = Date.now();
      await session.link.receive(frame);
    }
  }

  private async onHandshake(room: Room, frame: Uint8Array, peer: string): Promise<void> {
    const record = this.record;
    const secrets = this.secrets;
    if (!record || !secrets) {
      return;
    }
    let message: { k?: unknown };
    try {
      message = JSON.parse(text(frame.subarray(1)));
    } catch {
      return;
    }
    const refuse = (reason: Refusal["reason"]) => room.signaling.send(handshakeFrame({ k: "no", reason } satisfies Refusal), peer);
    if (Date.now() < room.coolUntil) {
      refuse("busy");
      return;
    }
    const failed = () => {
      room.failures += 1;
      if (room.failures >= MAX_HANDSHAKE_FAILURES) {
        room.failures = 0;
        room.coolUntil = Date.now() + COOLDOWN_MS;
      }
    };
    if (message?.k === "s1") {
      const hello = message as Hello;
      if (this.sessions.size >= MAX_SESSIONS && !this.sessions.has(`${room.deviceId}/${peer}`)) {
        refuse("busy");
        return;
      }
      const answer = await answerHello(
        hello,
        { ec: record.identity.spki, pq: secrets.pq, identity: record.identity, pqSecret: secrets.pqSecret },
        (id) => (id === room.deviceId ? this.device(id) : null),
        this.origins,
        Date.now() - room.verifiedAt > ASSERT_WINDOW_MS,
      );
      if ("k" in answer) {
        // Asking the phone to confirm is not a mistake of its own.
        if (answer.reason !== "confirm") {
          failed();
        }
        refuse(answer.reason);
        return;
      }
      const old = room.handshakes.get(peer);
      if (old) {
        clearTimeout(old.timer);
      }
      room.handshakes.set(peer, {
        pending: answer.pending,
        timer: setTimeout(() => room.handshakes.delete(peer), HANDSHAKE_MS),
      });
      room.signaling.send(handshakeFrame(answer.ack), peer);
      return;
    }
    if (message?.k === "s3") {
      const waiting = room.handshakes.get(peer);
      if (!waiting) {
        return;
      }
      clearTimeout(waiting.timer);
      room.handshakes.delete(peer);
      let done;
      try {
        done = await waiting.pending.finish(message as Finish);
      } catch {
        failed();
        refuse("bad-signature");
        return;
      }
      room.failures = 0;
      if (waiting.pending.asserted) {
        room.verifiedAt = Date.now();
      }
      this.open(room, peer, done.keys, done.confirm);
    }
  }

  private open(room: Room, peer: string, keys: Awaited<ReturnType<PendingSession["finish"]>>["keys"], confirm: object) {
    const device = this.device(room.deviceId);
    if (!device) {
      return;
    }
    const key = `${device.id}/${peer}`;
    // A device that connects again replaces its own earlier session.
    for (const [other, session] of this.sessions) {
      if (session.deviceId === device.id) {
        this.drop(other, "Replaced by a newer connection.");
      }
    }
    const info = { id: device.id, name: device.name };
    const checker = new RequestChecker(keys.id, () => this.device(device.id), this.origins);
    let handler: RpcHandler | null = null;
    let session!: Session;
    const rpc = new Rpc({
      transmit: (message) => void session.link.send(message).catch(() => undefined),
      handle: (method, params) => {
        session.lastActivity = Date.now();
        if (method === "ping") {
          return "pong";
        }
        return handler ? handler(method, params) : Promise.reject(new Error("not ready"));
      },
      check: (method, paramsText, auth) => checker.check(method, paramsText, auth),
      onEvent: () => undefined,
    });
    const link = new Link({
      role: "host",
      keys,
      relay: (out) => room.signaling.send(out, peer),
      iceServers: () => (this.o.iceServers ? this.o.iceServers(device.room) : Promise.resolve(DEFAULT_ICE)),
      RTCPeerConnection: this.o.RTCPeerConnection as never,
      p2pTimeoutMs: this.o.p2pTimeoutMs,
      onMessage: (message) => {
        session.lastActivity = Date.now();
        void rpc.receive(message);
      },
      onTransport: () => {
        session.ready = true;
        const record = this.device(device.id);
        if (record) {
          record.lastSeenAt = Date.now();
        }
        void this.persist();
        this.publish();
      },
      onClose: (reason) => {
        if (this.sessions.get(key) === session) {
          this.sessions.delete(key);
          rpc.abort(reason);
          this.o.onDisconnect?.(info);
          this.publish();
        }
      },
    });
    session = { key, deviceId: device.id, peer, name: device.name, link, rpc, since: Date.now(), lastActivity: Date.now(), ready: false };
    this.sessions.set(key, session);
    handler = this.o.connect(info, (event, data) => {
      if (session.ready) {
        rpc.emit(event, data);
      }
    });
    room.signaling.send(handshakeFrame(confirm), peer);
  }

  /** Sends an event to every connected device the filter accepts. */
  broadcast(event: string, data: unknown, accept?: (device: { id: string }) => boolean): void {
    for (const session of this.sessions.values()) {
      if (session.ready && (!accept || accept({ id: session.deviceId }))) {
        session.rpc.emit(event, data);
      }
    }
  }

  private drop(key: string, reason: string) {
    this.sessions.get(key)?.link.close(reason);
  }

  async revoke(id: string): Promise<void> {
    if (!this.record) {
      return;
    }
    const gone = this.device(id);
    if (!gone) {
      return;
    }
    this.record.devices = this.record.devices.filter((device) => device.id !== id);
    this.record.revoked = [...(this.record.revoked ?? []), { room: gone.room, deviceId: id, at: Date.now() }].slice(-MAX_REVOKED);
    await this.persist();
    for (const [key, session] of this.sessions) {
      if (session.deviceId === id) {
        this.drop(key, "This device was removed.");
      }
    }
    // The room stays open: whoever comes to it is told this computer does not know them.
    const room = this.rooms.get(id);
    if (room) {
      for (const entry of room.handshakes.values()) {
        clearTimeout(entry.timer);
      }
      room.handshakes.clear();
    }
    this.publish();
  }

  async rename(id: string, name: string): Promise<void> {
    const device = this.device(id);
    if (device) {
      device.name = name.trim().slice(0, 64) || device.name;
      await this.persist();
      this.publish();
    }
  }

  /** What the phone may do: 0 read, 1 write messages, 2 everything. Takes effect on the next request. */
  async setLevel(id: string, level: 0 | 1 | 2): Promise<void> {
    const device = this.device(id);
    if (device) {
      device.maxLevel = level;
      await this.persist();
      this.publish();
    }
  }

  // -- Pairing -----------------------------------------------------------------------------

  /** Makes a link and listens for the phone that opens it. Replaces a link still waiting. */
  async startPairing(): Promise<void> {
    if (!this.record || !this.running) {
      throw new Error("Remote access is off.");
    }
    this.cancelPairing();
    const link = generatePairingLink(await this.fingerprint());
    const keys = await pairingKeys(link.secret);
    const responder = new PairingResponder(
      keys,
      { ec: this.record.identity.spki, pq: this.record.pq },
      this.o.hostName(),
      this.origins,
    );
    const signaling = new Signaling({
      server: this.o.server,
      room: keys.room,
      role: "host",
      token: b64u(random(24)),
      reconnect: true,
      WebSocket: this.o.WebSocket,
      onMessage: (frame, from) => from && void this.onPairingFrame(frame, from),
    });
    this.pairing = {
      expiresAt: Date.now() + LINK_TTL_MS,
      url: pairingUrl(this.origin, link),
      signaling,
      responder,
      peer: null,
      request: null,
      timer: setTimeout(() => this.cancelPairing(), LINK_TTL_MS),
    };
    signaling.connect();
    this.publish();
  }

  cancelPairing(): void {
    const pairing = this.pairing;
    if (!pairing) {
      return;
    }
    clearTimeout(pairing.timer);
    // Let a last message (a refusal) go out before the socket closes.
    setTimeout(() => pairing.signaling.close(), 500);
    this.pairing = null;
    this.publish();
  }

  private async onPairingFrame(frame: Uint8Array, peer: string): Promise<void> {
    const pairing = this.pairing;
    if (!pairing || frame[0] !== CHANNEL.handshake) {
      return;
    }
    let message: Pair1;
    try {
      message = JSON.parse(text(frame.subarray(1)));
    } catch {
      return;
    }
    if (message?.k !== "pair1" || typeof message.mac !== "string") {
      return;
    }
    let request: PairingRequest | null;
    try {
      request = await pairing.responder.receive(message);
    } catch {
      // It read the link, but its credential is not acceptable: tell it, and burn the link.
      pairing.signaling.send(handshakeFrame({ k: "pair3", ok: false }), peer);
      this.cancelPairing();
      return;
    }
    if (this.pairing !== pairing) {
      return;
    }
    if (!request) {
      if (pairing.responder.failures >= MAX_PAIRING_FAILURES) {
        this.cancelPairing();
      }
      return;
    }
    pairing.peer = peer;
    pairing.request = request;
    pairing.signaling.send(handshakeFrame(request.reply), peer);
    this.publish();
  }

  /** The person confirmed the six digits match: the phone is let in. */
  async approvePairing(maxLevel: 0 | 1 | 2 = 2): Promise<void> {
    const pairing = this.pairing;
    if (!pairing?.request || !pairing.peer || !this.record) {
      return;
    }
    const { request, peer, signaling } = pairing;
    const device: DeviceRecord = {
      id: b64u(random(16)),
      name: request.device.name,
      es: request.device.es,
      cid: request.device.cid,
      pq: request.device.pq,
      hardwareVault: request.device.hardwareVault,
      syncedPasskey: request.device.syncedPasskey,
      room: `d-${b64u(random(16))}`,
      pairedAt: Date.now(),
      lastSeenAt: null,
      maxLevel,
    };
    this.record.devices.push(device);
    await this.persist();
    await this.listen(device);
    signaling.send(handshakeFrame(await request.approve(device.id, device.room)), peer);
    this.cancelPairing();
  }

  denyPairing(): void {
    const pairing = this.pairing;
    if (pairing?.request && pairing.peer) {
      pairing.signaling.send(handshakeFrame(pairing.request.deny()), pairing.peer);
    }
    this.cancelPairing();
  }
}
