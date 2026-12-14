/**
 * The classical, hardware half of a phone's signature: a WebAuthn credential kept by the phone's
 * platform authenticator (the Secure Enclave on an iPhone, the secure element on Android), which
 * signs only after the person's face or fingerprint.
 *
 * The computer checks what the phone sends without trusting any of it: the origin and the
 * relying party have to be the ones of the page that serves the app, the challenge has to be the
 * one the computer asked for, and the person has to have been verified. The credential's public key
 * is the one that was pinned at pairing.
 *
 * The same credential gives a secret only the authenticator can make (the PRF extension), and the
 * phone wraps its ML-DSA key with it (see `vault.ts`).
 */

import { b64u, concat, equal, fromB64u, text, utf8 } from "./bytes";
import { derToRaw, sha256, verify } from "./crypto";

type Bytes = Uint8Array<ArrayBuffer>;

/** Where the app is served from. A phone's credential is for this page and no other. */
export const DEFAULT_ORIGIN = "https://remote.useataraxia.com";

export const FLAG = { up: 0x01, uv: 0x04, be: 0x08, bs: 0x10, at: 0x40 } as const;

export function rpIdOf(origin: string): string {
  return new URL(origin).hostname;
}

export type AuthData = {
  rpIdHash: Bytes;
  flags: number;
  counter: number;
  /** Only when the data comes from creating a credential. */
  credentialId: Bytes | null;
  /** Raw CBOR-encoded COSE public key from attestedCredentialData, if present. */
  credentialPublicKey: Bytes | null;
};

/** DER SubjectPublicKeyInfo prefix for an uncompressed NIST P-256 public key (65 bytes). */
const P256_SPKI_PREFIX = new Uint8Array([
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a,
  0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
]);

/** Minimal CBOR decoder for COSE ES256 public keys in WebAuthn attestedCredentialData. */
function coseEs256ToSpki(cbor: Uint8Array): Bytes {
  let at = 0;
  const readHead = (): { major: number; val: number } => {
    if (at >= cbor.length) {
      throw new Error("truncated CBOR");
    }
    const initial = cbor[at++]!;
    const major = initial >> 5;
    const info = initial & 0x1f;
    let val: number;
    if (info < 24) {
      val = info;
    } else if (info === 24) {
      if (at >= cbor.length) throw new Error("truncated CBOR");
      val = cbor[at++]!;
    } else if (info === 25) {
      if (at + 2 > cbor.length) throw new Error("truncated CBOR");
      val = (cbor[at++]! << 8) | cbor[at++]!;
    } else if (info === 26) {
      if (at + 4 > cbor.length) throw new Error("truncated CBOR");
      val = ((cbor[at++]! << 24) | (cbor[at++]! << 16) | (cbor[at++]! << 8) | cbor[at++]!) >>> 0;
    } else {
      throw new Error("unsupported CBOR integer");
    }
    return { major, val };
  };
  const readItem = (depth = 0): unknown => {
    if (depth > 4) throw new Error("CBOR too deep");
    const { major, val } = readHead();
    switch (major) {
      case 0:
        return val;
      case 1:
        return -1 - val;
      case 2: {
        if (at + val > cbor.length) throw new Error("truncated CBOR bytes");
        const bytes = cbor.slice(at, at + val) as Bytes;
        at += val;
        return bytes;
      }
      case 3: {
        if (at + val > cbor.length) throw new Error("truncated CBOR text");
        const str = text(cbor.subarray(at, at + val));
        at += val;
        return str;
      }
      case 4: {
        const arr: unknown[] = [];
        for (let i = 0; i < val; i++) arr.push(readItem(depth + 1));
        return arr;
      }
      case 5: {
        const map = new Map<unknown, unknown>();
        for (let i = 0; i < val; i++) {
          const k = readItem(depth + 1);
          map.set(k, readItem(depth + 1));
        }
        return map;
      }
      default:
        throw new Error("unsupported CBOR type");
    }
  };
  const parsed = readItem();
  if (!(parsed instanceof Map)) {
    throw new Error("COSE key is not a map");
  }
  const kty = parsed.get(1);
  const alg = parsed.get(3);
  const crv = parsed.get(-1);
  const x = parsed.get(-2);
  const y = parsed.get(-3);
  if (
    kty !== 2 ||
    alg !== -7 ||
    crv !== 1 ||
    !(x instanceof Uint8Array) ||
    x.length !== 32 ||
    !(y instanceof Uint8Array) ||
    y.length !== 32
  ) {
    throw new Error("The credential public key is not an ES256 P-256 key.");
  }
  return concat(P256_SPKI_PREFIX, new Uint8Array([0x04]), x, y);
}

export function parseAuthData(data: Uint8Array): AuthData {
  if (data.length < 37) {
    throw new Error("The authenticator data is too short.");
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const flags = data[32]!;
  let credentialId: Bytes | null = null;
  let credentialPublicKey: Bytes | null = null;
  if (flags & FLAG.at) {
    if (data.length < 55) {
      throw new Error("The authenticator data is too short.");
    }
    const length = view.getUint16(53);
    if (length < 1 || length > 1023 || data.length < 55 + length) {
      throw new Error("The credential id is not valid.");
    }
    credentialId = data.slice(55, 55 + length) as Bytes;
    const keyStart = 55 + length;
    if (keyStart < data.length) {
      credentialPublicKey = data.slice(keyStart) as Bytes;
    }
  }
  return { rpIdHash: data.slice(0, 32) as Bytes, flags, counter: view.getUint32(33), credentialId, credentialPublicKey };
}

type ClientData = { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown };

function parseClientData(raw: Uint8Array): ClientData {
  if (raw.length > 4096) {
    throw new Error("The client data is too large.");
  }
  try {
    const parsed = JSON.parse(text(raw)) as unknown;
    if (typeof parsed !== "object" || parsed === null) {
      throw new Error("not an object");
    }
    return parsed as ClientData;
  } catch {
    throw new Error("The client data is not valid.");
  }
}

async function checkCommon(
  kind: "webauthn.create" | "webauthn.get",
  authData: Uint8Array,
  clientData: Uint8Array,
  origins: readonly string[],
): Promise<{ parsed: AuthData; origin: string }> {
  const client = parseClientData(clientData);
  if (client.type !== kind) {
    throw new Error("The credential was used for something else.");
  }
  if (client.crossOrigin !== undefined && client.crossOrigin !== false) {
    throw new Error("The credential was used from another page.");
  }
  if (typeof client.origin !== "string" || !origins.includes(client.origin)) {
    throw new Error("The credential belongs to a page this computer does not trust.");
  }
  const parsed = parseAuthData(authData);
  if (!equal(parsed.rpIdHash, await sha256(utf8(rpIdOf(client.origin))))) {
    throw new Error("The credential belongs to another site.");
  }
  if (!(parsed.flags & FLAG.up) || !(parsed.flags & FLAG.uv)) {
    throw new Error("The person was not verified on the phone.");
  }
  return { parsed, origin: client.origin };
}

/** What the computer learns about a credential the phone has just made. */
export type Registration = {
  origin: string;
  /** The passkey can be synced to the person's other devices (iCloud Keychain, Google Password Manager). */
  backupEligible: boolean;
};

export async function checkRegistration(input: {
  authData: Uint8Array;
  clientData: Uint8Array;
  credentialId: Uint8Array;
  spki?: Uint8Array;
  origins: readonly string[];
}): Promise<Registration> {
  const { parsed, origin } = await checkCommon("webauthn.create", input.authData, input.clientData, input.origins);
  if (!(parsed.flags & FLAG.at) || !parsed.credentialId || !equal(parsed.credentialId, input.credentialId)) {
    throw new Error("The credential does not match the one announced.");
  }
  if (input.spki) {
    if (!parsed.credentialPublicKey) {
      throw new Error("The credential public key is missing from authenticator data.");
    }
    const derived = coseEs256ToSpki(parsed.credentialPublicKey);
    if (!equal(derived, input.spki)) {
      throw new Error("The credential public key does not match authenticator data.");
    }
  }
  return { origin, backupEligible: Boolean(parsed.flags & FLAG.be) };
}

export type Assertion = { authData: Uint8Array; clientData: Uint8Array; signature: Uint8Array };

/** Throws, with a message that can be shown, unless the assertion is a fresh one for `challenge` from the credential `spki`. */
export async function verifyAssertion(input: {
  spki: Uint8Array;
  challenge: Uint8Array;
  assertion: Assertion;
  origins: readonly string[];
  /** Previous authenticator signCount, when non-zero; rejects rollback/cloning. */
  minCounter?: number;
}): Promise<{ origin: string; counter: number }> {
  const { authData, clientData, signature } = input.assertion;
  const { parsed, origin } = await checkCommon("webauthn.get", authData, clientData, input.origins);
  if (input.minCounter && input.minCounter > 0 && parsed.counter > 0 && parsed.counter <= input.minCounter) {
    throw new Error("The phone's authenticator counter did not advance.");
  }
  const client = parseClientData(clientData);
  if (typeof client.challenge !== "string" || client.challenge !== b64u(input.challenge)) {
    throw new Error("The phone answered another challenge.");
  }
  let raw: Bytes;
  try {
    raw = derToRaw(signature);
  } catch {
    throw new Error("The signature is not valid.");
  }
  if (!(await verify(input.spki, concat(authData, await sha256(clientData)), raw))) {
    throw new Error("The signature is not valid.");
  }
  return { origin, counter: parsed.counter };
}

// -- The phone's side -----------------------------------------------------------------------

export type CreateResult = {
  credentialId: Bytes;
  /** The credential's public key, SPKI (ES256). */
  spki: Bytes;
  authData: Bytes;
  clientData: Bytes;
  /** The PRF secret, when the authenticator gives it while creating. */
  prf: Bytes | null;
};

export type GetResult = {
  authData: Bytes;
  clientData: Bytes;
  /** DER. */
  signature: Bytes;
  /** The PRF secret for the salt that was asked for, when the authenticator has the extension. */
  prf: Bytes | null;
};

/** The phone's authenticator. The browser's is `BrowserAuthenticator`; tests use `testing.ts`. */
export interface Authenticator {
  create(options: { origin: string; name: string; userId: Uint8Array; prfSalt: Uint8Array }): Promise<CreateResult>;
  get(options: {
    origin: string;
    credentialId: Uint8Array;
    challenge: Uint8Array;
    prfSalt: Uint8Array;
  }): Promise<GetResult>;
}

function bytesOf(buffer: ArrayBuffer | ArrayBufferView): Bytes {
  return (buffer instanceof ArrayBuffer
    ? new Uint8Array(buffer.slice(0))
    : new Uint8Array(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength))) as Bytes;
}

type PrfResults = { prf?: { enabled?: boolean; results?: { first?: ArrayBuffer } } };

export class BrowserAuthenticator implements Authenticator {
  /** Whether this browser can make and use a platform credential at all. */
  static async available(): Promise<boolean> {
    try {
      return (
        typeof PublicKeyCredential !== "undefined" &&
        (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable())
      );
    } catch {
      return false;
    }
  }

  async create(options: { origin: string; name: string; userId: Uint8Array; prfSalt: Uint8Array }): Promise<CreateResult> {
    const credential = (await navigator.credentials.create({
      publicKey: {
        rp: { id: rpIdOf(options.origin), name: "Ataraxia" },
        user: { id: options.userId as Bytes, name: options.name, displayName: options.name },
        challenge: globalThis.crypto.getRandomValues(new Uint8Array(32)),
        pubKeyCredParams: [{ type: "public-key", alg: -7 }],
        authenticatorSelection: {
          authenticatorAttachment: "platform",
          residentKey: "preferred",
          userVerification: "required",
        },
        attestation: "none",
        timeout: 120_000,
        extensions: { prf: { eval: { first: options.prfSalt as Bytes } } } as AuthenticationExtensionsClientInputs,
      },
    })) as PublicKeyCredential | null;
    if (!credential) {
      throw new Error("The phone did not create a credential.");
    }
    const response = credential.response as AuthenticatorAttestationResponse;
    const spki = response.getPublicKey();
    if (!spki || response.getPublicKeyAlgorithm() !== -7) {
      throw new Error("This phone's credential is not ES256.");
    }
    const results = credential.getClientExtensionResults() as PrfResults;
    return {
      credentialId: bytesOf(credential.rawId),
      spki: bytesOf(spki),
      authData: bytesOf(response.getAuthenticatorData()),
      clientData: bytesOf(response.clientDataJSON),
      prf: results.prf?.results?.first ? bytesOf(results.prf.results.first) : null,
    };
  }

  async get(options: { origin: string; credentialId: Uint8Array; challenge: Uint8Array; prfSalt: Uint8Array }): Promise<GetResult> {
    const credential = (await navigator.credentials.get({
      publicKey: {
        rpId: rpIdOf(options.origin),
        challenge: options.challenge as Bytes,
        allowCredentials: [{ type: "public-key", id: options.credentialId as Bytes }],
        userVerification: "required",
        timeout: 120_000,
        extensions: { prf: { eval: { first: options.prfSalt as Bytes } } } as AuthenticationExtensionsClientInputs,
      },
    })) as PublicKeyCredential | null;
    if (!credential) {
      throw new Error("The phone did not sign.");
    }
    const response = credential.response as AuthenticatorAssertionResponse;
    const results = credential.getClientExtensionResults() as PrfResults;
    return {
      authData: bytesOf(response.authenticatorData),
      clientData: bytesOf(response.clientDataJSON),
      signature: bytesOf(response.signature),
      prf: results.prf?.results?.first ? bytesOf(results.prf.results.first) : null,
    };
  }
}

export { fromB64u };
