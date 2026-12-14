/**
 * A sealed, ordered channel between the two ends of a session, whatever carries its bytes.
 *
 * Every frame is `[channel][number: 8 bytes][AES-GCM ciphertext]`. The number is the GCM nonce
 * and is also the replay guard: a frame whose number is not above the last one opened is dropped,
 * so neither a recording nor the signaling server can repeat or reorder what was sent. Messages
 * larger than a frame are cut into pieces, each sealed on its own, and put back together.
 */

import { concat, readU64, u64 } from "./bytes";
import { open, seal } from "./crypto";

type Bytes = Uint8Array<ArrayBuffer>;

/** The first byte of every frame: which stream it belongs to. */
export const CHANNEL = { handshake: 0, signal: 1, app: 2 } as const;

/** How much of a message goes in one frame: below what every browser's data channel accepts. */
export const FRAME_PAYLOAD = 12 * 1024;
/** The largest message that is put back together; anything bigger is a mistake or an attack. */
export const MAX_MESSAGE = 8 * 1024 * 1024;

export type Direction = { key: CryptoKey; prefix: Bytes };

export class SecureChannel {
  private sendSeq = 0;
  private lastSeen = 0;
  private pieces: Bytes[] = [];
  private pending = 0;
  /** Frames are sealed and opened one at a time, in the order they came: the numbers depend on it. */
  private sending: Promise<unknown> = Promise.resolve();
  private receiving: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly tag: number,
    private readonly send: Direction,
    private readonly recv: Direction,
  ) {}

  private aad(seq: number): Bytes {
    return concat(new Uint8Array([this.tag]), u64(seq));
  }

  /** The frames that carry a message, in order. */
  encode(message: Uint8Array): Promise<Bytes[]> {
    const run = this.sending.then(() => this.encodeNow(message));
    this.sending = run.catch(() => undefined);
    return run;
  }

  private async encodeNow(message: Uint8Array): Promise<Bytes[]> {
    const frames: Bytes[] = [];
    const count = Math.max(1, Math.ceil(message.length / FRAME_PAYLOAD));
    for (let index = 0; index < count; index++) {
      const piece = message.subarray(index * FRAME_PAYLOAD, (index + 1) * FRAME_PAYLOAD);
      const last = index === count - 1;
      const seq = ++this.sendSeq;
      const sealed = await seal(this.send.key, this.send.prefix, seq, concat(new Uint8Array([last ? 0 : 1]), piece), this.aad(seq));
      frames.push(concat(new Uint8Array([this.tag]), u64(seq), sealed));
    }
    return frames;
  }

  /**
   * Takes one frame. Returns the whole message when this frame completes one, `null` when more is
   * to come, and throws when the frame must not be trusted (the caller closes the session).
   */
  decode(frame: Uint8Array): Promise<Bytes | null> {
    const run = this.receiving.then(() => this.decodeNow(frame));
    this.receiving = run.catch(() => undefined);
    return run;
  }

  private async decodeNow(frame: Uint8Array): Promise<Bytes | null> {
    if (frame.length < 1 + 8 + 16 + 1 || frame[0] !== this.tag) {
      throw new Error("malformed frame");
    }
    const seq = readU64(frame, 1);
    if (seq <= this.lastSeen) {
      throw new Error("replayed or reordered frame");
    }
    const plain = await open(this.recv.key, this.recv.prefix, seq, frame.subarray(9), this.aad(seq));
    if (!plain || plain.length < 1) {
      throw new Error("frame did not authenticate");
    }
    this.lastSeen = seq;
    const piece = plain.subarray(1);
    this.pending += piece.length;
    if (this.pending > MAX_MESSAGE) {
      throw new Error("message too large");
    }
    this.pieces.push(piece);
    if (plain[0] === 1) {
      return null;
    }
    const whole = concat(...this.pieces);
    this.pieces = [];
    this.pending = 0;
    return whole;
  }
}
