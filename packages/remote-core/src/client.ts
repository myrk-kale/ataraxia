/**
 * The phone's side of remote mode: pairs with a computer, then keeps a session to it alive,
 * coming back on its own when the network or the computer goes away and returns.
 */

import { concat, text, utf8 } from "./bytes";
import { RequestAuthor } from "./auth";
import { CHANNEL } from "./channel";
import {
  CTX_DEVICE,
  CTX_REQUEST,
  PairingInitiator,
  SessionInitiator,
  pairingKeys,
  parsePairingLink,
  type Confirm,
  type HelloAck,
  type SessionKeys,
  type HostPublic,
  type Pair2,
  type Pair3,
  type PairedHost,
  type PairingLink,
  type Refusal,
} from "./handshake";
import { DEFAULT_ICE, Link, type TransportKind } from "./link";
import { Rpc } from "./rpc";
import { Signaling } from "./signaling";
import { Vault, type VaultRecord } from "./vault";
import type { Authenticator } from "./webauthn";

/** What the phone keeps between visits. */
export type ClientRecord = {
  /** What this phone calls itself on the computer. */
  deviceName: string;
  paired: {
    host: HostPublic;
    name: string;
    deviceId: string;
    room: string;
    vault: VaultRecord;
  } | null;
};

export type ClientStore = {
  load(): Promise<ClientRecord | null>;
  save(record: ClientRecord): Promise<void>;
};

export type ClientStatus =
  /** Nothing paired. */
  | { kind: "unpaired" }
  /** Looking for the computer: the signaling server, then the handshake. */
  | { kind: "connecting"; step: "signaling" | "waiting-for-host" | "handshake" | "transport" }
  | { kind: "connected"; transport: TransportKind }
  /** The phone needs its person's face or fingerprint before it connects: show a button, and call `connect(true)` from it. */
  | { kind: "locked" }
  /** Was connected or tried to; will try again at `retryAt`. */
  | { kind: "offline"; reason: string; retryAt: number | null };

export type PairProgress =
  /** The phone is making its credential: the person is asked for their face or fingerprint. */
  | { step: "credential" }
  /** One more confirmation is needed to protect the key with the passkey: show a button, and call `continuePairing()` from it. */
  | { step: "tap" }
  | { step: "finding" }
  | { step: "approval"; sas: string }
  | { step: "done"; host: PairedHost };

export type ClientOptions = {
  /** `wss://remote.useataraxia.com`, no path. */
  server: string;
  /** The page's origin: what the passkey is bound to. */
  origin: string;
  authenticator: Authenticator;
  store: ClientStore;
  onStatus: (status: ClientStatus) => void;
  onEvent: (event: string, data: unknown) => void;
  iceServers?: (room: string) => Promise<RTCIceServer[]>;
  WebSocket?: typeof WebSocket;
  RTCPeerConnection?: (new (config: RTCConfiguration) => RTCPeerConnection) | null;
  p2pTimeoutMs?: number;
  /** Milliseconds without signing before the phone's key is erased from memory. */
  idleMs?: number;
};

const RETRY_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000];
const PING_MS = 15_000;
/**
 * How long after the phone's page leaves the screen a lost connection is only a pause, not an
 * outage. A browser freezes a page in the background and closes its sockets within seconds, so the
 * link is gone by the time the person comes back; for this long that is retried at once and shown
 * as "connecting", never as "offline".
 */
export const AWAY_GRACE_MS = 5 * 60_000;
/** After coming back the phone gets this long to reconnect before a failure counts as an outage. */
const RETURN_GRACE_MS = 30_000;
/**
 * How long a reconnection waits for a direct (peer to peer) link before it takes the relay. A
 * phone on mobile data often cannot get one, and waiting the usual eight seconds for it on every
 * return to the app is what the person feels as the connection being slow.
 */
const QUICK_P2P_MS = 2_500;
/** Away at least this long, the old link is taken as lost without asking it. */
const LOST_AFTER_MS = 10_000;
/** Retries made quietly (one second apart) before the usual backoff takes over. */
const QUIET_RETRIES = 8;
/** How long a person has to approve a new phone on the computer. */
const APPROVAL_MS = 120_000;
/**
 * How long after the person was verified the phone reconnects without asking again. The
 * computer's window (`ASSERT_WINDOW_MS` in host.ts) is a little longer, so the two never disagree.
 */
const ASSERT_WINDOW_MS = 8 * 60_000;

const NO_REPLY = "The computer saw the link but did not answer. Make a new pairing link on it and try again.";
/** What the computer says when it turns a phone away before the person is asked. */
const REFUSALS: Record<string, string> = {
  used: "This link was already used by an earlier attempt. Make a new pairing link on the computer and try again.",
  invalid: "The computer could not read this phone's message. Make a new pairing link on it and try again.",
};

function hs(message: object): Uint8Array {
  return concat(new Uint8Array([CHANNEL.handshake]), utf8(JSON.stringify(message)));
}

function parseHandshake<T>(frame: Uint8Array): T | null {
  if (frame[0] !== CHANNEL.handshake) {
    return null;
  }
  try {
    return JSON.parse(text(frame.subarray(1))) as T;
  } catch {
    return null;
  }
}

export class RemoteClient {
  private record: ClientRecord | null = null;
  private vault: Vault | null = null;
  private status: ClientStatus = { kind: "unpaired" };
  private signaling: Signaling | null = null;
  private link: Link | null = null;
  private rpc: Rpc | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private pinger: ReturnType<typeof setInterval> | null = null;
  private attempt = 0;
  private wanted = false;
  /** When the computer last saw this phone's person verified. */
  private verifiedAt = 0;
  /** Bumped on every connection attempt, so a late callback of an old one is ignored. */
  private generation = 0;
  /** When the page left the screen, while it is away. */
  private awayAt: number | null = null;
  /** Until when a failure after coming back is still treated as a pause. */
  private returnUntil = 0;
  /** How the last session was carried: a phone that had to use the relay will need it again. */
  private lastTransport: TransportKind | null = null;

  constructor(private readonly o: ClientOptions) {}

  async load(): Promise<ClientRecord> {
    if (!this.record) {
      this.record = (await this.o.store.load()) ?? { deviceName: "My phone", paired: null };
    }
    this.setStatus(this.record.paired ? { kind: "offline", reason: "Not connected yet.", retryAt: null } : { kind: "unpaired" });
    return this.record;
  }

  get paired(): { hostName: string; hardwareVault: boolean } | null {
    const paired = this.record?.paired;
    return paired ? { hostName: paired.name, hardwareVault: paired.vault.wrap.kind === "prf" } : null;
  }

  get deviceName(): string {
    return this.record?.deviceName ?? "My phone";
  }

  async setDeviceName(name: string): Promise<void> {
    const record = await this.load();
    record.deviceName = name.trim().slice(0, 64) || record.deviceName;
    await this.o.store.save(record);
  }

  private setStatus(status: ClientStatus) {
    this.status = status;
    this.o.onStatus(status);
  }

  private vaultFor(record: VaultRecord): Vault {
    this.vault ??= Vault.load(record, { authenticator: this.o.authenticator, origin: this.o.origin, idleMs: this.o.idleMs });
    return this.vault;
  }

  private tap: (() => void) | null = null;

  /** The person tapped the button `pair` asked for (`{ step: "tap" }`). */
  continuePairing(): void {
    const tap = this.tap;
    this.tap = null;
    tap?.();
  }

  /** Erases the phone's key from memory (the page went to the background, or the person asked). */
  lock(): void {
    this.disconnect();
    this.verifiedAt = 0;
    if (this.record?.paired) this.setStatus({ kind: "locked" });
    this.vault?.lock();
  }

  // -- Pairing -----------------------------------------------------------------------------

  /**
   * Pairs with the computer that made `link`. Resolves when the person approved the phone on the
   * computer; rejects with a message to show when the link was wrong, expired, or refused.
   */
  async pair(rawLink: string | PairingLink, onProgress: (progress: PairProgress) => void): Promise<PairedHost> {
    const record = await this.load();
    const link = typeof rawLink === "string" ? parsePairingLink(rawLink) : rawLink;
    if (!link) {
      throw new Error("That is not a pairing link from Ataraxia.");
    }
    onProgress({ step: "credential" });
    const { vault, registration, hardwareVault } = await Vault.create({
      authenticator: this.o.authenticator,
      origin: this.o.origin,
      idleMs: this.o.idleMs,
      name: record.deviceName,
      onNeedTap: () =>
        new Promise<void>((resolve) => {
          this.tap = resolve;
          onProgress({ step: "tap" });
        }),
    });
    const keys = await pairingKeys(link.secret);
    const { initiator, message } = await PairingInitiator.begin(link, {
      name: record.deviceName,
      es: vault.record.es,
      cid: vault.record.credentialId,
      pq: vault.record.pq,
      authData: registration.authData,
      clientData: registration.clientData,
      hardwareVault,
    });
    onProgress({ step: "finding" });

    return new Promise<PairedHost>((resolve, reject) => {
      let step: "find" | "reply" | "approval" = "find";
      let session: Awaited<ReturnType<PairingInitiator["receive"]>> | null = null;
      let settled = false;
      const finish = (error: Error | null, host?: PairedHost) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        signaling.close();
        if (error) {
          vault.lock();
          reject(error);
        } else {
          resolve(host!);
        }
      };
      let timer = setTimeout(() => finish(new Error("No computer is waiting for this link. It may have expired.")), 15_000);
      const restart = (ms: number, why: string) => {
        clearTimeout(timer);
        timer = setTimeout(() => finish(new Error(why)), ms);
      };
      const offer = () => {
        signaling.send(hs(message));
        step = "reply";
        restart(15_000, NO_REPLY);
      };
      const signaling = new Signaling({
        server: this.o.server,
        room: keys.room,
        role: "peer",
        WebSocket: this.o.WebSocket,
        onRefused: (code) => finish(new Error(code === "room-full" ? "Someone else is using this link." : "The server refused this link.")),
        onJoined: ({ host }) => {
          if (host) {
            offer();
          }
        },
        // The computer came back (or arrived): a message sent before that may have gone nowhere, so
        // say it again. The computer ignores the repeat of one it already answered.
        onHost: (online) => {
          if (online && (step === "find" || step === "reply")) {
            offer();
          }
        },
        onMessage: (frame) => {
          void (async () => {
            try {
              if (step === "reply") {
                const reply = parseHandshake<Pair2 | Pair3>(frame);
                if (reply?.k === "pair3" && !reply.ok) {
                  finish(new Error(REFUSALS[reply.why ?? ""] ?? "The computer did not accept this phone."));
                  return;
                }
                if (reply?.k !== "pair2") {
                  return;
                }
                session = await initiator.receive(reply);
                step = "approval";
                onProgress({ step: "approval", sas: session.sas });
                restart(APPROVAL_MS, "The computer did not approve this phone in time.");
              } else if (step === "approval" && session) {
                const answer = parseHandshake<Pair3>(frame);
                if (answer?.k !== "pair3") {
                  return;
                }
                const host = await session.open(answer);
                if (!host) {
                  finish(new Error("The computer declined this phone."));
                  return;
                }
                record.paired = { host: host.host, name: host.name, deviceId: host.deviceId, room: host.room, vault: vault.record };
                await this.o.store.save(record);
                this.vault = vault;
                this.verifiedAt = Date.now();
                onProgress({ step: "done", host });
                this.setStatus({ kind: "offline", reason: "Not connected yet.", retryAt: null });
                finish(null, host);
              }
            } catch (error) {
              finish(error instanceof Error ? error : new Error("Pairing failed."));
            }
          })();
        },
      });
      signaling.connect();
    });
  }

  /** Forgets the computer. The next visit starts from the pairing screen. */
  async unpair(): Promise<void> {
    this.disconnect();
    const record = await this.load();
    record.paired = null;
    this.vault?.lock();
    this.vault = null;
    await this.o.store.save(record);
    this.setStatus({ kind: "unpaired" });
  }

  // -- Session -----------------------------------------------------------------------------

  /**
   * Connects, and keeps trying until `disconnect`. `interactive`: this is the answer to a tap, so
   * the phone may ask its person for their face or fingerprint (a browser only allows that to
   * something the person just did); otherwise a phone that needs it goes to `locked` and waits.
   */
  async connect(interactive = false): Promise<void> {
    const record = this.record ?? (await this.load());
    if (!record.paired) {
      return;
    }
    this.wanted = true;
    this.attempt = 0;
    void this.begin(interactive);
  }

  /** The page came back (a tab shown again, the network returned): do not wait for the backoff. */
  nudge(): void {
    if (this.wanted && this.status.kind !== "connected" && this.status.kind !== "connecting" && this.status.kind !== "locked") {
      this.attempt = 0;
      void this.begin(false);
    }
  }

  /** The page left the screen (another app, a locked phone): the connection may be lost meanwhile. */
  away(): void {
    this.awayAt ??= Date.now();
  }

  /**
   * The page is back. A link that looks alive may be one the browser closed behind its back, so it
   * is probed at once instead of waiting for the next ping; a lost one is made again right away.
   */
  back(): void {
    const awayFor = this.awayAt === null ? null : Date.now() - this.awayAt;
    this.awayAt = null;
    if (awayFor !== null && awayFor < AWAY_GRACE_MS) {
      this.returnUntil = Date.now() + RETURN_GRACE_MS;
    }
    if (!this.wanted) {
      return;
    }
    if (this.status.kind === "connected" && this.rpc) {
      if (awayFor !== null && awayFor >= LOST_AFTER_MS) {
        // A browser closes what a page held in the background within seconds: do not wait to find out.
        this.attempt = 0;
        void this.begin(false);
        return;
      }
      const generation = this.generation;
      this.rpc.request("ping", undefined, 3_000).catch(() => {
        if (generation === this.generation && this.wanted) {
          this.attempt = 0;
          void this.begin(false);
        }
      });
      return;
    }
    // A quiet retry may be waiting out its second: do not make the person wait for it.
    if (this.retry) {
      clearTimeout(this.retry);
      this.retry = null;
      this.attempt = 0;
      void this.begin(false);
      return;
    }
    this.nudge();
  }

  /** The person asked to try again (the red bar): start over now, whatever it was doing. */
  retryNow(): void {
    if (!this.wanted) {
      return;
    }
    this.attempt = 0;
    void this.begin(false);
  }

  /** A failure now is a pause: the page is away for less than the grace, or has just come back. */
  private resuming(): boolean {
    const now = Date.now();
    return (this.awayAt !== null && now - this.awayAt < AWAY_GRACE_MS) || now < this.returnUntil;
  }

  disconnect(): void {
    this.wanted = false;
    this.teardown();
  }

  get connected(): boolean {
    return this.status.kind === "connected";
  }

  request<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
    if (!this.rpc || !this.connected) {
      return Promise.reject(new Error("Not connected to your computer."));
    }
    return this.rpc.request<T>(method, params, timeoutMs);
  }

  private teardown() {
    this.generation += 1;
    if (this.retry) {
      clearTimeout(this.retry);
      this.retry = null;
    }
    if (this.pinger) {
      clearInterval(this.pinger);
      this.pinger = null;
    }
    this.rpc?.abort("Disconnected.");
    this.rpc = null;
    const link = this.link;
    this.link = null;
    link?.close("Disconnected.");
    this.signaling?.close();
    this.signaling = null;
  }

  private async begin(interactive: boolean): Promise<void> {
    this.teardown();
    const paired = this.record?.paired;
    if (!paired || !this.wanted) {
      return;
    }
    const vault = this.vaultFor(paired.vault);
    const generation = this.generation;
    const live = () => generation === this.generation;
    this.setStatus({ kind: "connecting", step: "signaling" });
    // The passkey is needed when the key is locked, or the computer has not seen the person lately.
    const needsPerson = !vault.unlocked || Date.now() - this.verifiedAt > ASSERT_WINDOW_MS;
    if (needsPerson && !interactive) {
      this.setStatus({ kind: "locked" });
      return;
    }
    const prepared = await SessionInitiator.prepare({ id: paired.deviceId }, paired.host);
    let assertion = null;
    if (needsPerson) {
      try {
        // The first thing that happens after the tap: the browser counts it only while it is fresh.
        assertion = await vault.assert(prepared.challenge);
      } catch (error) {
        if (live()) {
          this.setStatus({ kind: "locked" });
          this.o.onEvent("unlock-failed", error instanceof Error ? error.message : "The phone was not unlocked.");
        }
        return;
      }
    }
    if (!live()) {
      return;
    }
    const { initiator: started, message: hello } = prepared.attach(assertion);
    let handshaking = false;
    let initiator: SessionInitiator | null = started;
    let accept: ((confirm: Confirm) => Promise<SessionKeys>) | null = null;
    let timeout: ReturnType<typeof setTimeout> | null = null;
    const fail = (reason: string, how: "retry" | "unpair" | "locked" = "retry") => {
      if (!live()) {
        return;
      }
      if (timeout) {
        clearTimeout(timeout);
      }
      this.teardown();
      if (how === "unpair") {
        void this.unpair();
        return;
      }
      if (how === "locked") {
        this.verifiedAt = 0;
        this.setStatus({ kind: "locked" });
        return;
      }
      if (this.resuming() && this.attempt < QUIET_RETRIES) {
        this.attempt += 1;
        this.setStatus({ kind: "connecting", step: "signaling" });
        if (this.wanted) {
          this.retry = setTimeout(() => void this.begin(false), 1_000);
        }
        return;
      }
      const wait = RETRY_MS[Math.min(this.attempt++, RETRY_MS.length - 1)]!;
      this.setStatus({ kind: "offline", reason, retryAt: Date.now() + wait });
      if (this.wanted) {
        this.retry = setTimeout(() => void this.begin(false), wait);
      }
    };
    const sendHello = () => {
      if (handshaking || !live()) {
        return;
      }
      handshaking = true;
      this.setStatus({ kind: "connecting", step: "handshake" });
      signaling.send(hs(hello));
      timeout = setTimeout(() => fail("Your computer did not answer."), 12_000);
    };
    const answerHello = async (ack: HelloAck, pending: SessionInitiator) => {
      try {
        const step = await pending.receive(ack);
        const pq = await vault.signPq(step.pqMessage, CTX_DEVICE);
        if (!live()) {
          return;
        }
        const done = step.finish({ pq });
        accept = done.accept;
        signaling.send(hs(done.message));
      } catch (error) {
        fail(
          error instanceof Error && /paired with|unlock|release|match/i.test(error.message)
            ? error.message
            : "This is not the computer this phone paired with.",
        );
      }
    };
    const start = (keys: SessionKeys) => {
      if (!live()) {
        return;
      }
      if (timeout) {
        clearTimeout(timeout);
      }
      if (assertion) {
        this.verifiedAt = Date.now();
      }
      this.setStatus({ kind: "connecting", step: "transport" });
      const author = new RequestAuthor({
        sessionId: keys.id,
        signPq: (message) => vault.signPq(message, CTX_REQUEST),
        assert: (challenge) => vault.assert(challenge),
      });
      const rpc = new Rpc({
        transmit: (bytes) => void link.send(bytes).catch(() => undefined),
        handle: () => Promise.reject(new Error("The phone does not answer requests.")),
        onEvent: (event, data) => this.o.onEvent(event, data),
        prove: (method, paramsText) => author.prove(method, paramsText),
      });
      const link: Link = new Link({
        role: "client",
        keys,
        relay: (out) => signaling.send(out),
        iceServers: () => (this.o.iceServers ? this.o.iceServers(paired.room) : Promise.resolve(DEFAULT_ICE)),
        // A phone that had to use the relay will need it again: asking for it at once saves the
        // wait for a direct link and the fetch of the servers it would try.
        RTCPeerConnection: (this.resuming() && this.lastTransport === "relay" ? null : this.o.RTCPeerConnection) as never,
        p2pTimeoutMs: this.o.p2pTimeoutMs ?? (this.resuming() || this.lastTransport === "relay" ? QUICK_P2P_MS : undefined),
        onMessage: (bytes) => void rpc.receive(bytes),
        onTransport: (transport) => {
          if (!live()) {
            return;
          }
          this.lastTransport = transport;
          this.link = link;
          this.rpc = rpc;
          this.attempt = 0;
          const negotiation = rpc.request("session.auth", undefined, 5000).catch(() => null);
          void negotiation.then(result => {
            if (!live()) return;
            author.sessionVerified = result === "verified";
            this.setStatus({ kind: "connected", transport });
          });
          this.pinger = setInterval(() => {
            rpc.request("ping", undefined, 10_000).then(() => {
              if (live() && author.sessionVerified) this.verifiedAt = Date.now();
            }).catch(() => fail("Your computer stopped answering."));
          }, PING_MS);
        },
        onClose: (reason) => fail(reason),
      });
      this.link = link;
      void link.start().catch(() => fail("Could not reach your computer."));
    };
    const signaling = new Signaling({
      server: this.o.server,
      room: paired.room,
      role: "peer",
      WebSocket: this.o.WebSocket,
      onState: (state) => {
        if (state === "closed" && live()) {
          fail("Lost the connection to the signaling server.");
        }
      },
      onRefused: (code) => fail(`The signaling server refused this connection (${code}).`),
      onJoined: ({ host: online }) => {
        if (online) {
          sendHello();
        } else if (live()) {
          this.setStatus({ kind: "connecting", step: "waiting-for-host" });
        }
      },
      onHost: (online) => {
        if (online) {
          sendHello();
        } else if (live()) {
          if (this.status.kind === "connected" || handshaking) {
            fail("Your computer went offline.");
          } else {
            this.setStatus({ kind: "connecting", step: "waiting-for-host" });
          }
        }
      },
      onMessage: (frame) => {
        if (!live()) {
          return;
        }
        if (frame[0] === CHANNEL.handshake) {
          const message = parseHandshake<HelloAck | Confirm | Refusal>(frame);
          if (message?.k === "no") {
            if (message.reason === "confirm") {
              fail("", "locked");
            } else if (message.reason === "unknown-device") {
              fail("Your computer no longer knows this phone.", "unpair");
            } else {
              fail(message.reason === "busy" ? "Your computer is busy with other devices." : "Your computer refused this phone.");
            }
          } else if (message?.k === "s2" && initiator) {
            const pending = initiator;
            initiator = null;
            void answerHello(message, pending);
          } else if (message?.k === "s4" && accept) {
            const finishing = accept;
            accept = null;
            void finishing(message).then(start, () => fail("This is not the computer this phone paired with."));
          }
          return;
        }
        void this.link?.receive(frame);
      },
    });
    this.signaling = signaling;
    signaling.connect();
    // Whatever step it is stuck on, give up the attempt and try again.
    timeout = setTimeout(() => {
      if (this.status.kind === "connecting" && this.status.step === "signaling") {
        fail("Could not reach the signaling server.");
      }
    }, 15_000);
  }
}
