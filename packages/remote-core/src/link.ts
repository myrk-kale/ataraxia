/**
 * One session between a computer and a paired phone, from the moment their handshake finished.
 *
 * The two ends negotiate a WebRTC data channel by exchanging the offer, the answer and the ICE
 * candidates *sealed* (the `signal` channel), so the signaling server sees neither the addresses
 * nor the certificate fingerprints, and cannot swap them for its own. Once the data channel is
 * open the application's messages travel on it, peer to peer, sealed a second time (the `app`
 * channel) on top of DTLS.
 *
 * When no data channel opens in time (a carrier's NAT, a firewall that drops UDP) the phone asks
 * for the relay: the same sealed `app` frames go through the signaling server instead. The server
 * can see that traffic exists and how much, never what it says. The transport is chosen once per
 * session; if it dies, the session ends and the phone connects again.
 */

import { text, utf8 } from "./bytes";
import { CHANNEL, SecureChannel } from "./channel";
import type { SessionKeys } from "./handshake";

type Bytes = Uint8Array<ArrayBuffer>;

export type TransportKind = "p2p" | "relay";

/** What goes over the sealed signal channel. */
type Signal =
  | { t: "offer" | "answer"; sdp: string }
  | { t: "ice"; c: RTCIceCandidateInit | null }
  | { t: "relay" }
  | { t: "relay-ok" }
  /** The sender is ending the session, and says why. */
  | { t: "bye"; reason: string };

export type RtcConfig = { iceServers: RTCIceServer[] };

export type LinkOptions = {
  role: "client" | "host";
  keys: SessionKeys;
  /** Puts a raw frame on the signaling server's relay, toward the other end. */
  relay: (frame: Uint8Array) => boolean;
  /** One whole application message arrived. */
  onMessage: (message: Bytes) => void;
  onTransport: (kind: TransportKind) => void;
  /** Fired once when the first valid authenticated encrypted frame from the peer opens. */
  onAuthenticatedFrame?: () => void;
  /** The session is over. */
  onClose: (reason: string) => void;
  /** The STUN and TURN servers to try, or a function that fetches them when the session needs them. */
  iceServers?: RTCIceServer[] | (() => Promise<RTCIceServer[]>);
  /** `null` to never try WebRTC (Node, a test, a network known to block it). */
  RTCPeerConnection?: (new (config: RtcConfig) => RTCPeerConnection) | null;
  /** How long to wait for the data channel before using the relay. */
  p2pTimeoutMs?: number;
};

export const DEFAULT_ICE: RTCIceServer[] = [{ urls: "stun:stun.cloudflare.com:3478" }];

export class Link {
  kind: TransportKind | null = null;
  private readonly signal: SecureChannel;
  private readonly app: SecureChannel;
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private authenticated = false;
  private remoteSet = false;
  private queuedIce: (RTCIceCandidateInit | null)[] = [];

  constructor(private readonly o: LinkOptions) {
    this.signal = new SecureChannel(CHANNEL.signal, o.keys.sig.send, o.keys.sig.recv);
    this.app = new SecureChannel(CHANNEL.app, o.keys.app.send, o.keys.app.recv);
  }

  private get rtc() {
    return this.o.RTCPeerConnection === undefined ? (globalThis.RTCPeerConnection ?? null) : this.o.RTCPeerConnection;
  }

  /** The phone starts: it offers a data channel, or asks for the relay when it cannot. */
  async start(): Promise<void> {
    if (this.o.role !== "client") {
      return;
    }
    const Rtc = this.rtc;
    if (!Rtc) {
      await this.sendSignal({ t: "relay" });
      return;
    }
    const pc = await this.createPeer(Rtc);
    const dc = pc.createDataChannel("ataraxia", { ordered: true });
    this.adopt(dc);
    await pc.setLocalDescription(await pc.createOffer());
    await this.sendSignal({ t: "offer", sdp: pc.localDescription!.sdp });
    this.timer = setTimeout(() => {
      if (!this.kind) {
        void this.sendSignal({ t: "relay" });
      }
    }, this.o.p2pTimeoutMs ?? 8_000);
  }

  private async servers(): Promise<RTCIceServer[]> {
    const wanted = this.o.iceServers;
    try {
      const servers = typeof wanted === "function" ? await wanted() : wanted;
      return servers && servers.length > 0 ? servers : DEFAULT_ICE;
    } catch {
      return DEFAULT_ICE;
    }
  }

  private async createPeer(Rtc: new (config: RtcConfig) => RTCPeerConnection): Promise<RTCPeerConnection> {
    const pc = new Rtc({ iceServers: await this.servers() });
    this.pc = pc;
    pc.onicecandidate = (event) => {
      void this.sendSignal({ t: "ice", c: event.candidate ? event.candidate.toJSON() : null });
    };
    pc.ondatachannel = (event) => this.adopt(event.channel);
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed" || pc.connectionState === "closed") {
        if (this.kind === "p2p") {
          this.close("The connection was lost.");
        }
      }
    };
    return pc;
  }

  private adopt(dc: RTCDataChannel) {
    this.dc = dc;
    dc.binaryType = "arraybuffer";
    dc.onopen = () => {
      if (this.kind) {
        return;
      }
      this.use("p2p");
    };
    dc.onmessage = (event) => {
      if (this.kind === "p2p" && event.data instanceof ArrayBuffer) {
        this.receiveApp(new Uint8Array(event.data));
      }
    };
    dc.onclose = () => {
      if (this.kind === "p2p") {
        this.close("The connection was lost.");
      }
    };
  }

  private use(kind: TransportKind) {
    this.kind = kind;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.o.onTransport(kind);
  }

  private markAuthenticated() {
    if (!this.authenticated) {
      this.authenticated = true;
      this.o.onAuthenticatedFrame?.();
    }
  }

  /** A frame that came through the signaling server. */
  async receive(frame: Uint8Array): Promise<void> {
    try {
      if (frame[0] === CHANNEL.signal) {
        const plain = await this.signal.decode(frame);
        if (plain) {
          this.markAuthenticated();
          await this.onSignal(JSON.parse(text(plain)) as Signal);
        }
      } else if (frame[0] === CHANNEL.app && this.kind === "relay") {
        this.receiveApp(frame);
      }
    } catch (error) {
      this.close(error instanceof Error ? error.message : "The session failed.");
    }
  }

  private receiveApp(frame: Uint8Array) {
    this.app
      .decode(frame)
      .then((message) => {
        if (message) {
          this.markAuthenticated();
          this.o.onMessage(message);
        }
      })
      .catch((error) => this.close(error instanceof Error ? error.message : "The session failed."));
  }

  private async onSignal(signal: Signal): Promise<void> {
    switch (signal.t) {
      case "offer": {
        const Rtc = this.rtc;
        if (this.o.role !== "host" || !Rtc || this.pc) {
          return;
        }
        const pc = await this.createPeer(Rtc);
        await pc.setRemoteDescription({ type: "offer", sdp: signal.sdp });
        this.remoteSet = true;
        await pc.setLocalDescription(await pc.createAnswer());
        await this.sendSignal({ t: "answer", sdp: pc.localDescription!.sdp });
        await this.flushIce();
        return;
      }
      case "answer":
        if (this.o.role === "client" && this.pc && !this.remoteSet) {
          await this.pc.setRemoteDescription({ type: "answer", sdp: signal.sdp });
          this.remoteSet = true;
          await this.flushIce();
        }
        return;
      case "ice":
        if (!this.pc) {
          return;
        }
        if (!this.remoteSet) {
          this.queuedIce.push(signal.c);
        } else {
          await this.addIce(signal.c);
        }
        return;
      case "relay":
        if (this.o.role === "host" && !this.kind) {
          this.use("relay");
          await this.sendSignal({ t: "relay-ok" });
        }
        return;
      case "bye":
        this.close(typeof signal.reason === "string" ? signal.reason.slice(0, 200) : "Closed.", false);
        return;
      case "relay-ok":
        if (this.o.role === "client" && !this.kind) {
          this.use("relay");
        }
        return;
    }
  }

  private async flushIce() {
    const queued = this.queuedIce;
    this.queuedIce = [];
    for (const candidate of queued) {
      await this.addIce(candidate);
    }
  }

  private async addIce(candidate: RTCIceCandidateInit | null) {
    try {
      await this.pc?.addIceCandidate(candidate ?? undefined);
    } catch {
      // A candidate that arrives late or is not usable is not a reason to end the session.
    }
  }

  private async sendSignal(signal: Signal, force = false): Promise<void> {
    if (this.closed && !force) {
      return;
    }
    for (const frame of await this.signal.encode(utf8(JSON.stringify(signal)))) {
      this.o.relay(frame);
    }
  }

  /** Sends one application message on whichever transport the session ended up with. */
  async send(message: Uint8Array): Promise<void> {
    if (this.closed || !this.kind) {
      throw new Error("The session is not connected.");
    }
    for (const frame of await this.app.encode(message)) {
      if (this.kind === "p2p") {
        if (this.dc?.readyState !== "open") {
          throw new Error("The session is not connected.");
        }
        this.dc.send(frame as Bytes);
      } else {
        this.o.relay(frame);
      }
    }
  }

  /** Ends the session. `notify`: tell the other end why, unless it was the one that ended it. */
  close(reason = "Closed.", notify = true): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    if (notify) {
      void this.sendSignal({ t: "bye", reason }, true).catch(() => undefined);
    }
    if (this.timer) {
      clearTimeout(this.timer);
    }
    try {
      this.dc?.close();
      this.pc?.close();
    } catch {
      // Already gone.
    }
    this.o.onClose(reason);
  }
}

