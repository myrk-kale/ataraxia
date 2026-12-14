/**
 * The two handshakes of remote mode. Both run over the signaling server, which only carries the
 * bytes: it can drop them but it cannot read or forge them.
 *
 * Everything that is agreed is agreed twice, with one classical and one post-quantum scheme:
 * the shared secret comes from X25519 *and* ML-KEM-768 (a recording made today stays closed to a
 * quantum computer of the future, and to a flaw in either scheme), and every signature is
 * ECDSA/WebAuthn *and* ML-DSA-65, both required.
 *
 * **Pairing** introduces a phone and a computer once. The computer shows a link (a QR code); its
 * 256-bit secret `s` rides in the link's fragment, which no server ever receives. Both sides
 * turn `s` into a room and a MAC key. The phone's message and the computer's reply each carry a
 * MAC under that key, so only someone who read the link can have written them: the signaling
 * server cannot put itself in the middle. The link also carries the fingerprint of the computer's
 * keys, so the phone knows whose keys it is given. Each side leaves with the other's public keys;
 * the computer's person then approves the phone (both screens show the same six digits).
 *
 * **A session** is what happens every time a paired phone connects: a hybrid key agreement whose
 * whole transcript is signed by both sides, the phone's signature including a WebAuthn assertion
 * (so the person was verified) and an ML-DSA signature from the key only the phone holds.
 */

import { b64u, concat, equal, frame, fromB64u, hex, random, text, utf8 } from "./bytes";
import {
  hkdf,
  hmac,
  hmacVerify,
  importAesKey,
  importP256,
  open,
  seal,
  sha256,
  shortCode,
  sign,
  verify,
  type Identity,
} from "./crypto";
import {
  SIZES,
  dsaSign,
  dsaVerify,
  kemDecapsulate,
  kemEncapsulate,
  kemGenerate,
  x25519Agree,
  x25519Generate,
} from "./pq";
import { checkRegistration, verifyAssertion, type Assertion } from "./webauthn";

type Bytes = Uint8Array<ArrayBuffer>;

export const PROTOCOL = 1;

const CTX_HOST = utf8("ataraxia/remote/host/v1");
const CTX_DEVICE = utf8("ataraxia/remote/device/v1");
/** The context of a request's ML-DSA signature (see `auth.ts`). */
export const CTX_REQUEST = utf8("ataraxia/remote/request/v1");
export { CTX_DEVICE, CTX_HOST };

const MAX_NAME = 64;

function cleanName(name: unknown, fallback: string): string {
  return (typeof name === "string" ? name : "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, MAX_NAME) || fallback;
}

function field(value: unknown, length: number | [number, number], what: string): Bytes {
  if (typeof value !== "string" || value.length > 16_384) {
    throw new Error(`${what} is missing.`);
  }
  let bytes: Bytes;
  try {
    bytes = fromB64u(value);
  } catch {
    throw new Error(`${what} is not valid.`);
  }
  const [min, max] = Array.isArray(length) ? length : [length, length];
  if (bytes.length < min || bytes.length > max) {
    throw new Error(`${what} has the wrong size.`);
  }
  return bytes;
}

// -- The keys a computer is known by ------------------------------------------------------------

/** What a phone pins about a computer: both public keys. */
export type HostPublic = { ec: Bytes; pq: Bytes };

/** What the computer signs with in-process (tests, Node). */
export type HostSecrets = HostPublic & { identity: Identity; pqSecret: Uint8Array };

/**
 * Host signing delegated to a native vault (Rust/Keychain on the desktop): private keys never
 * enter the JavaScript runtime. `t1` is the 32-byte SHA-256 handshake transcript hash.
 */
export type HostSigner = HostPublic & {
  sign: (t1: Bytes) => Promise<{ se: Bytes; sp: Bytes }>;
};

export async function hostFingerprint(host: HostPublic): Promise<Bytes> {
  return sha256(frame("ataraxia/host-fp/v1", host.ec, host.pq));
}

// -- The link a phone opens ---------------------------------------------------------------------

export type PairingLink = {
  /** 256 bits; never sent to a server. */
  secret: Bytes;
  /** The fingerprint of the computer's keys. */
  host: Bytes;
};

export function generatePairingLink(host: Bytes): PairingLink {
  return { secret: random(32), host };
}

/** `https://remote.useataraxia.com/#v=1&s=…&h=…`: the secret is in the fragment. */
export function pairingUrl(origin: string, link: PairingLink): string {
  return `${origin.replace(/\/$/, "")}/#v=${PROTOCOL}&s=${b64u(link.secret)}&h=${b64u(link.host)}`;
}

/** Reads a link, a fragment, or the part after the `#`; `null` when it is not one. */
export function parsePairingLink(input: string): PairingLink | null {
  const hash = input.includes("#") ? input.slice(input.indexOf("#") + 1) : input;
  const params = new URLSearchParams(hash.replace(/^[#?]/, ""));
  if (params.get("v") !== String(PROTOCOL)) {
    return null;
  }
  try {
    const secret = fromB64u(params.get("s") ?? "");
    const host = fromB64u(params.get("h") ?? "");
    return secret.length === 32 && host.length === 32 ? { secret, host } : null;
  } catch {
    return null;
  }
}

/** What the link turns into: the room the two meet in and the key that proves each read it. */
export type PairingKeys = {
  /** Where the pairing happens on the signaling server. The server never sees the secret. */
  room: string;
  mac: Bytes;
};

export async function pairingKeys(secret: Uint8Array): Promise<PairingKeys> {
  const room = await hkdf(secret, new Uint8Array(0), "ataraxia/remote/pair/v2/room", 16);
  const mac = await hkdf(secret, new Uint8Array(0), "ataraxia/remote/pair/v2/mac", 32);
  return { room: `p-${hex(room)}`, mac };
}

// -- Pairing -----------------------------------------------------------------------------------

/** What a phone says about itself while pairing. */
export type DeviceHello = {
  name: string;
  /** The WebAuthn credential's public key (SPKI, ES256). */
  es: Bytes;
  /** The WebAuthn credential id. */
  cid: Bytes;
  /** The phone's ML-DSA-65 public key. */
  pq: Bytes;
  /** What WebAuthn returned while making the credential. */
  authData: Bytes;
  clientData: Bytes;
  /** The phone's ML-DSA key is wrapped by the hardware (the PRF extension), not by a key in storage. */
  hardwareVault: boolean;
};

export type Pair1 = {
  k: "pair1";
  v: number;
  x: string;
  ek: string;
  n: string;
  name: string;
  es: string;
  cid: string;
  pq: string;
  ad: string;
  cd: string;
  hw: boolean;
  mac: string;
};
export type Pair2 = { k: "pair2"; x: string; ct: string; n: string; ec: string; pq: string; name: string; mac: string };
/** `why`, on a refusal, tells the phone what went wrong: `used` the link already served another attempt, `invalid` its message could not be read. */
export type Pair3 = { k: "pair3"; ok: boolean; ct?: string; why?: "used" | "invalid" };

function pair1Bytes(m: {
  x: Bytes;
  ek: Bytes;
  n: Bytes;
  name: string;
  es: Bytes;
  cid: Bytes;
  pq: Bytes;
  ad: Bytes;
  cd: Bytes;
  hw: boolean;
}): Bytes {
  return frame(
    "ataraxia/pair1/v2",
    m.x,
    m.ek,
    m.n,
    m.name,
    m.es,
    m.cid,
    m.pq,
    m.ad,
    m.cd,
    m.hw ? "hw" : "sw",
  );
}

async function pair2Bytes(
  p1: Bytes,
  m: { x: Bytes; ct: Bytes; n: Bytes; ec: Bytes; pq: Bytes; name: string },
): Promise<Bytes> {
  return frame("ataraxia/pair2/v2", await sha256(p1), m.x, m.ct, m.n, m.ec, m.pq, m.name);
}

async function pairSecrets(xShared: Bytes, kemShared: Bytes, p1: Bytes, p2: Bytes) {
  const ikm = concat(xShared, kemShared);
  const salt = await sha256(p1, p2);
  const sasBits = await hkdf(ikm, salt, "ataraxia/remote/pair/v2/sas", 4);
  const confirm = await hkdf(ikm, salt, "ataraxia/remote/pair/v2/confirm", 36);
  return { sas: shortCode(sasBits), confirm };
}

export type PairedHost = {
  /** The computer's public keys, pinned from now on. */
  host: HostPublic;
  fingerprint: Bytes;
  name: string;
  /** What the computer calls this phone, and the room it is reachable in. */
  deviceId: string;
  room: string;
};

/** The phone's half of pairing. */
export class PairingInitiator {
  private constructor(
    private readonly link: PairingLink,
    private readonly keys: PairingKeys,
    private readonly x: { publicKey: Bytes; secretKey: Bytes },
    private readonly kem: { publicKey: Bytes; secretKey: Bytes },
    private readonly p1: Bytes,
  ) {}

  static async begin(
    link: PairingLink,
    device: DeviceHello,
  ): Promise<{ initiator: PairingInitiator; message: Pair1 }> {
    const keys = await pairingKeys(link.secret);
    const x = x25519Generate();
    const kem = kemGenerate();
    const body = {
      x: x.publicKey,
      ek: kem.publicKey,
      n: random(16),
      name: cleanName(device.name, "Phone"),
      es: device.es,
      cid: device.cid,
      pq: device.pq,
      ad: device.authData,
      cd: device.clientData,
      hw: device.hardwareVault,
    };
    const p1 = pair1Bytes(body);
    const message: Pair1 = {
      k: "pair1",
      v: PROTOCOL,
      x: b64u(body.x),
      ek: b64u(body.ek),
      n: b64u(body.n),
      name: body.name,
      es: b64u(body.es),
      cid: b64u(body.cid),
      pq: b64u(body.pq),
      ad: b64u(body.ad),
      cd: b64u(body.cd),
      hw: body.hw,
      mac: b64u(await hmac(keys.mac, p1)),
    };
    return { initiator: new PairingInitiator(link, keys, x, kem, p1), message };
  }

  /** Checks the computer's reply. Throws when it was not written by someone who read the link, or is not the computer the link names. */
  async receive(reply: Pair2): Promise<{
    sas: string;
    host: HostPublic;
    name: string;
    open: (answer: Pair3) => Promise<PairedHost | null>;
  }> {
    const parts = {
      x: field(reply.x, SIZES.x25519, "The computer's key"),
      ct: field(reply.ct, SIZES.kemCipher, "The computer's key"),
      n: field(reply.n, 16, "The computer's nonce"),
      ec: field(reply.ec, [60, 200], "The computer's identity"),
      pq: field(reply.pq, SIZES.dsaPublic, "The computer's identity"),
      name: cleanName(reply.name, "Computer"),
    };
    const p2 = await pair2Bytes(this.p1, parts);
    if (!(await hmacVerify(this.keys.mac, p2, field(reply.mac, 32, "The computer's proof")))) {
      throw new Error("The link did not match: this is not the computer that showed it.");
    }
    const host: HostPublic = { ec: parts.ec, pq: parts.pq };
    const fingerprint = await hostFingerprint(host);
    if (!equal(fingerprint, this.link.host)) {
      throw new Error("These are not the keys the link named.");
    }
    const xShared = x25519Agree(this.x.secretKey, parts.x);
    const kemShared = kemDecapsulate(parts.ct, this.kem.secretKey);
    this.x.secretKey.fill(0);
    this.kem.secretKey.fill(0);
    const { sas, confirm } = await pairSecrets(xShared, kemShared, this.p1, p2);
    return {
      sas,
      host,
      name: parts.name,
      open: async (answer) => {
        if (!answer.ok || !answer.ct) {
          return null;
        }
        const key = await importAesKey(confirm.slice(0, 32));
        const plain = await open(key, confirm.slice(32), 0, field(answer.ct, [32, 2048], "The approval"), utf8("ataraxia/pair3"));
        if (!plain) {
          throw new Error("The computer's approval could not be verified.");
        }
        const { id, room } = JSON.parse(text(plain)) as { id?: unknown; room?: unknown };
        if (typeof id !== "string" || id.length < 8 || id.length > 64 || typeof room !== "string" || room.length < 8 || room.length > 128) {
          throw new Error("The computer's approval was malformed.");
        }
        return { host, fingerprint, name: parts.name, deviceId: id, room };
      },
    };
  }
}

/** What the computer records about an approved phone. */
export type DeviceRecord = {
  id: string;
  name: string;
  es: Bytes;
  cid: Bytes;
  pq: Bytes;
  hardwareVault: boolean;
  /** The passkey can be synced to other devices of the person, so it is not "this phone only". */
  syncedPasskey: boolean;
  room: string;
  pairedAt: number;
  lastSeenAt: number | null;
  /** The most the phone may do: 0 read, 1 write messages, 2 everything. */
  maxLevel: 0 | 1 | 2;
  desktop?: boolean;
  /** Last seen WebAuthn authenticator signCount (for clone/rollback detection). */
  signCount?: number;
};

export type PairingRequest = {
  device: Pick<DeviceRecord, "name" | "es" | "cid" | "pq" | "hardwareVault" | "syncedPasskey">;
  /** Six digits, the same on the phone. */
  sas: string;
  reply: Pair2;
  /** The person said yes: the message that tells the phone its id and the room to use from now on. */
  approve: (deviceId: string, room: string) => Promise<Pair3>;
  deny: () => Pair3;
};

/** The computer's half of pairing, for one link. It answers the first valid message only. */
export class PairingResponder {
  /** Messages that failed the MAC; a link that gets too many is burned by the caller. */
  failures = 0;
  private used = false;

  /** A valid message already came in: this link serves no other. */
  get spent(): boolean {
    return this.used;
  }

  constructor(
    private readonly keys: PairingKeys,
    private readonly host: HostPublic,
    private readonly hostName: string,
    private readonly origins: readonly string[],
  ) {}

  async receive(message: Pair1): Promise<PairingRequest | null> {
    if (this.used) {
      return null;
    }
    let p1Parts: Parameters<typeof pair1Bytes>[0];
    try {
      if (message.v !== PROTOCOL) {
        throw new Error("version");
      }
      p1Parts = {
        x: field(message.x, SIZES.x25519, "x"),
        ek: field(message.ek, SIZES.kemPublic, "ek"),
        n: field(message.n, 16, "n"),
        name: cleanName(message.name, "Phone"),
        es: field(message.es, [60, 200], "es"),
        cid: field(message.cid, [16, 1023], "cid"),
        pq: field(message.pq, SIZES.dsaPublic, "pq"),
        ad: field(message.ad, [37, 2048], "ad"),
        cd: field(message.cd, [2, 4096], "cd"),
        hw: message.hw === true,
      };
    } catch {
      this.failures += 1;
      return null;
    }
    const p1 = pair1Bytes(p1Parts);
    let macOk = false;
    try {
      macOk = await hmacVerify(this.keys.mac, p1, field(message.mac, 32, "mac"));
    } catch {
      macOk = false;
    }
    if (!macOk) {
      this.failures += 1;
      return null;
    }
    this.used = true;
    // The phone proved it read the link. What it says about its credential is still checked.
    let registration;
    try {
      await importP256(p1Parts.es);
      registration = await checkRegistration({
        authData: p1Parts.ad,
        clientData: p1Parts.cd,
        credentialId: p1Parts.cid,
        spki: p1Parts.es,
        origins: this.origins,
      });
    } catch (error) {
      throw new Error(`This phone's credential was refused: ${error instanceof Error ? error.message : "not valid"}`);
    }
    const x = x25519Generate();
    const xShared = x25519Agree(x.secretKey, p1Parts.x);
    x.secretKey.fill(0);
    const { cipherText, sharedSecret: kemShared } = kemEncapsulate(p1Parts.ek);
    const body = {
      x: x.publicKey,
      ct: cipherText,
      n: random(16),
      ec: this.host.ec,
      pq: this.host.pq,
      name: cleanName(this.hostName, "Computer"),
    };
    const p2 = await pair2Bytes(p1, body);
    const reply: Pair2 = {
      k: "pair2",
      x: b64u(body.x),
      ct: b64u(body.ct),
      n: b64u(body.n),
      ec: b64u(body.ec),
      pq: b64u(body.pq),
      name: body.name,
      mac: b64u(await hmac(this.keys.mac, p2)),
    };
    const { sas, confirm } = await pairSecrets(xShared, kemShared, p1, p2);
    return {
      device: {
        name: p1Parts.name,
        es: p1Parts.es,
        cid: p1Parts.cid,
        pq: p1Parts.pq,
        hardwareVault: p1Parts.hw,
        syncedPasskey: registration.backupEligible,
      },
      sas,
      reply,
      approve: async (deviceId, room) => {
        const key = await importAesKey(confirm.slice(0, 32));
        const sealed = await seal(key, confirm.slice(32), 0, utf8(JSON.stringify({ id: deviceId, room })), utf8("ataraxia/pair3"));
        return { k: "pair3", ok: true, ct: b64u(sealed) };
      },
      deny: () => ({ k: "pair3", ok: false }),
    };
  }
}

// -- Sessions ----------------------------------------------------------------------------------

/** The phone's WebAuthn assertion over its own hello, base64url. */
export type HelloProof = { ad: string; cd: string; se: string };

export type Hello = { k: "s1"; v: number; dev: string; x: string; ek: string; n: string; wa?: HelloProof };
export type HelloAck = { k: "s2"; x: string; ct: string; n: string; se: string; sp: string };
export type Finish = { k: "s3"; sp: string };
export type Confirm = { k: "s4"; c: string };
/** `confirm`: the phone has to be verified again (its face or fingerprint) before this computer will talk to it. */
export type Refusal = { k: "no"; reason: "unknown-device" | "bad-signature" | "busy" | "malformed" | "confirm" };

/** The keys of one session: a pair for each of its two channels, one per direction. */
export type SessionKeys = {
  /** Names this session in what the phone signs. */
  id: string;
  sig: ChannelKeys;
  app: ChannelKeys;
};

export type ChannelKeys = {
  send: { key: CryptoKey; prefix: Bytes };
  recv: { key: CryptoKey; prefix: Bytes };
};

type Role = "client" | "host";

async function sessionKeys(ikm: Bytes, t2: Bytes, role: Role): Promise<{ keys: SessionKeys; confirm: Bytes }> {
  async function direction(label: string) {
    const material = await hkdf(ikm, t2, `ataraxia/remote/session/v3/${label}`, 36);
    return { key: await importAesKey(material.slice(0, 32)), prefix: material.slice(32) as Bytes };
  }
  const [sigC2H, sigH2C, appC2H, appH2C, id, confirm] = await Promise.all([
    direction("sig-c2h"),
    direction("sig-h2c"),
    direction("app-c2h"),
    direction("app-h2c"),
    hkdf(ikm, t2, "ataraxia/remote/session/v3/id", 16),
    hkdf(ikm, t2, "ataraxia/remote/session/v3/confirm", 32),
  ]);
  const client = role === "client";
  return {
    keys: {
      id: b64u(id),
      sig: { send: client ? sigC2H : sigH2C, recv: client ? sigH2C : sigC2H },
      app: { send: client ? appC2H : appH2C, recv: client ? appH2C : appC2H },
    },
    confirm,
  };
}

type HelloFields = { dev: string; x: Bytes; ek: Bytes; n: Bytes };

/** What the phone's WebAuthn assertion is made over: its own hello, which only it knows the secrets of. */
async function helloChallenge(hello: HelloFields): Promise<Bytes> {
  return sha256(frame("ataraxia/hello/v3", hello.dev, hello.x, hello.ek, hello.n));
}

function proofBytes(proof: { ad: Uint8Array; cd: Uint8Array; se: Uint8Array } | null): Bytes {
  return proof ? frame("wa", proof.ad, proof.cd, proof.se) : frame("none");
}

async function transcript1(
  fp: Bytes,
  hello: HelloFields,
  proof: Bytes,
  ack: { x: Bytes; ct: Bytes; n: Bytes },
): Promise<Bytes> {
  return sha256(frame("ataraxia/session/v3", fp, hello.dev, hello.x, hello.ek, hello.n, proof, ack.x, ack.ct, ack.n));
}

function hostMessage(t1: Bytes): Bytes {
  return frame("ataraxia/host-sig/v3", t1);
}

async function transcript2(t1: Bytes, se: Bytes, sp: Bytes): Promise<Bytes> {
  return sha256(frame("ataraxia/session/v4", t1, se, sp));
}

function deviceMessage(t2: Bytes): Bytes {
  return frame("ataraxia/device-sig/v3", t2);
}

const CONFIRM_LABEL = utf8("ataraxia/remote/s4/host");

/** What the phone has to sign to finish a session. */
export type SessionStep = {
  /** What the ML-DSA key signs, with `CTX_DEVICE`. */
  pqMessage: Bytes;
  finish: (proof: { pq: Uint8Array }) => { message: Finish; accept: (confirm: Confirm) => Promise<SessionKeys> };
};

/** A hello that waits for the person: `challenge` is what their passkey signs, if the computer needs that. */
export type PreparedHello = {
  challenge: Bytes;
  attach: (assertion: Assertion | null) => { initiator: SessionInitiator; message: Hello };
};

/** The phone's side of a session handshake. */
export class SessionInitiator {
  private constructor(
    private readonly host: HostPublic,
    private readonly x: { publicKey: Bytes; secretKey: Bytes },
    private readonly kem: { publicKey: Bytes; secretKey: Bytes },
    private readonly hello: HelloFields,
    private readonly proof: { ad: Bytes; cd: Bytes; se: Bytes } | null,
  ) {}

  /**
   * Makes the keys of one session. The passkey's assertion over `challenge` is optional: the
   * computer asks for it (answers `confirm`) when it has not seen the person on this phone lately.
   */
  static prepare(device: { id: string }, host: HostPublic): Promise<PreparedHello> {
    const x = x25519Generate();
    const kem = kemGenerate();
    const hello: HelloFields = { dev: device.id, x: x.publicKey, ek: kem.publicKey, n: random(16) };
    return helloChallenge(hello).then((challenge) => ({
      challenge,
      attach: (assertion) => {
        const proof = assertion ? { ad: assertion.authData as Bytes, cd: assertion.clientData as Bytes, se: assertion.signature as Bytes } : null;
        const message: Hello = {
          k: "s1",
          v: PROTOCOL,
          dev: hello.dev,
          x: b64u(hello.x),
          ek: b64u(hello.ek),
          n: b64u(hello.n),
          ...(proof ? { wa: { ad: b64u(proof.ad), cd: b64u(proof.cd), se: b64u(proof.se) } } : {}),
        };
        return { initiator: new SessionInitiator(host, x, kem, hello, proof), message };
      },
    }));
  }

  /** Checks the computer's two signatures against the keys pinned at pairing; throws when it is not the computer paired with. */
  async receive(ack: HelloAck): Promise<SessionStep> {
    const parts = {
      x: field(ack.x, SIZES.x25519, "The computer's key"),
      ct: field(ack.ct, SIZES.kemCipher, "The computer's key"),
      n: field(ack.n, 16, "The computer's nonce"),
    };
    const se = field(ack.se, 64, "The computer's signature");
    const sp = field(ack.sp, SIZES.dsaSignature, "The computer's signature");
    const t1 = await transcript1(await hostFingerprint(this.host), this.hello, proofBytes(this.proof), parts);
    const message = hostMessage(t1);
    const classical = await verify(this.host.ec, message, se);
    const postQuantum = dsaVerify(this.host.pq, message, sp, CTX_HOST);
    if (!classical || !postQuantum) {
      throw new Error("The computer's signature did not match the one it paired with.");
    }
    const ikm = concat(x25519Agree(this.x.secretKey, parts.x), kemDecapsulate(parts.ct, this.kem.secretKey));
    this.x.secretKey.fill(0);
    this.kem.secretKey.fill(0);
    const t2 = await transcript2(t1, se, sp);
    return {
      pqMessage: deviceMessage(t2),
      finish: ({ pq }) => ({
        message: { k: "s3", sp: b64u(pq) },
        accept: async (confirm) => {
          const { keys, confirm: key } = await sessionKeys(ikm, t2, "client");
          if (!(await hmacVerify(key, CONFIRM_LABEL, field(confirm.c, 32, "The computer's confirmation")))) {
            throw new Error("The computer did not derive the same keys.");
          }
          return keys;
        },
      }),
    };
  }
}

/** A device the computer knows by id. */
export type KnownDevice = Pick<DeviceRecord, "id" | "es" | "pq" | "signCount">;

/** A session the computer has answered and waits for the phone to sign. */
export class PendingSession {
  constructor(
    readonly device: KnownDevice,
    /** The phone's passkey signed this hello: the person was verified just now. */
    readonly asserted: boolean,
    /** WebAuthn authenticator signCount from the hello assertion (0 if none or unsupported). */
    readonly signCount: number,
    /** Base64url digest of this hello's challenge, for replay tracking. */
    readonly challengeId: string,
    private readonly ikm: Bytes,
    private readonly t2: Bytes,
  ) {}

  /** Verifies the phone's ML-DSA signature over everything said so far. Throws, with a message to show, when it is not the paired phone. */
  async finish(message: Finish): Promise<{ keys: SessionKeys; confirm: Confirm }> {
    let sp: Bytes;
    try {
      sp = field(message.sp, SIZES.dsaSignature, "sp");
    } catch {
      throw new Error("malformed");
    }
    if (!dsaVerify(this.device.pq, deviceMessage(this.t2), sp, CTX_DEVICE)) {
      throw new Error("The phone's post-quantum signature is not valid.");
    }
    const { keys, confirm } = await sessionKeys(this.ikm, this.t2, "host");
    return { keys, confirm: { k: "s4", c: b64u(await hmac(confirm, CONFIRM_LABEL)) } };
  }
}

/**
 * The computer's answer to a phone's hello. `known` looks up a paired device by id; `null` when
 * the computer does not know it (never paired, or removed). `requireAssertion`: the computer has
 * not seen the person on this phone lately, so the hello has to carry a passkey assertion.
 */
export async function answerHello(
  message: Hello,
  host: HostSecrets | HostSigner,
  known: (id: string) => KnownDevice | null,
  origins: readonly string[],
  requireAssertion = true,
  isReplayed?: (challengeId: string) => boolean,
): Promise<{ ack: HelloAck; pending: PendingSession } | Refusal> {
  if (message.v !== PROTOCOL || typeof message.dev !== "string" || message.dev.length > 64) {
    return { k: "no", reason: "malformed" };
  }
  const device = known(message.dev);
  if (!device) {
    return { k: "no", reason: "unknown-device" };
  }
  let hello: HelloFields;
  let proof: { ad: Bytes; cd: Bytes; se: Bytes } | null = null;
  try {
    hello = {
      dev: message.dev,
      x: field(message.x, SIZES.x25519, "x"),
      ek: field(message.ek, SIZES.kemPublic, "ek"),
      n: field(message.n, 16, "n"),
    };
    if (message.wa) {
      proof = {
        ad: field(message.wa.ad, [37, 2048], "ad"),
        cd: field(message.wa.cd, [2, 4096], "cd"),
        se: field(message.wa.se, [8, 128], "se"),
      };
    }
  } catch {
    return { k: "no", reason: "malformed" };
  }
  const challenge = await helloChallenge(hello);
  const challengeId = b64u(challenge);
  if (isReplayed?.(challengeId)) {
    return { k: "no", reason: "bad-signature" };
  }
  let signCount = 0;
  if (proof) {
    try {
      const verified = await verifyAssertion({
        spki: device.es,
        challenge,
        assertion: { authData: proof.ad, clientData: proof.cd, signature: proof.se },
        origins,
        minCounter: device.signCount,
      });
      signCount = verified.counter;
    } catch {
      return { k: "no", reason: "bad-signature" };
    }
  } else if (requireAssertion) {
    return { k: "no", reason: "confirm" };
  }
  let xShared: Bytes;
  let sealed: { cipherText: Bytes; sharedSecret: Bytes };
  const x = x25519Generate();
  try {
    xShared = x25519Agree(x.secretKey, hello.x);
    sealed = kemEncapsulate(hello.ek);
  } catch {
    return { k: "no", reason: "malformed" };
  } finally {
    x.secretKey.fill(0);
  }
  const body = { x: x.publicKey, ct: sealed.cipherText, n: random(16) };
  const t1 = await transcript1(await hostFingerprint(host), hello, proofBytes(proof), body);
  let se: Bytes;
  let sp: Bytes;
  if ("sign" in host) {
    ({ se, sp } = await host.sign(t1));
  } else {
    const signed = hostMessage(t1);
    se = await sign(host.identity, signed);
    sp = dsaSign(host.pqSecret, signed, CTX_HOST);
  }
  const t2 = await transcript2(t1, se, sp);
  return {
    ack: { k: "s2", x: b64u(body.x), ct: b64u(body.ct), n: b64u(body.n), se: b64u(se), sp: b64u(sp) },
    pending: new PendingSession(device, proof !== null, signCount, challengeId, concat(xShared, sealed.sharedSecret), t2),
  };
}
