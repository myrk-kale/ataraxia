/**
 * The classical primitives remote mode is built from, all of them WebCrypto (the same API in the
 * desktop's webview, in a phone's browser and in Node, so the host and the PWA run one
 * implementation). The post-quantum ones are in `pq.ts`.
 *
 * - ECDSA P-256 identity of the computer: the private half is non-extractable, so a script cannot
 *   read it out of the page, only ask it to sign.
 * - HKDF-SHA256 to split a shared secret into keys, HMAC-SHA256 to authenticate the pairing.
 * - AES-256-GCM to seal what is sent.
 */

import { b64u, concat, equal, fromB64u, hex, u64, utf8 } from "./bytes";

type Bytes = Uint8Array<ArrayBuffer>;

const subtle = (): SubtleCrypto => globalThis.crypto.subtle;

/** The computer's classical identity: who signs for it, next to its ML-DSA key. */
export type Identity = {
  /** Non-extractable; only `sign` can use it. */
  privateKey: CryptoKey;
  /** The public key, SPKI. */
  spki: Bytes;
};

export async function generateIdentity(): Promise<Identity> {
  const pair = await subtle().generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const spki = new Uint8Array(await subtle().exportKey("spki", pair.publicKey)) as Bytes;
  return { privateKey: pair.privateKey, spki };
}

export async function sha256(...parts: Uint8Array[]): Promise<Bytes> {
  return new Uint8Array(await subtle().digest("SHA-256", concat(...parts))) as Bytes;
}

/** ECDSA P-256 signature as 64 bytes (r then s), the form WebCrypto produces and checks. */
export async function sign(identity: Identity, data: Uint8Array): Promise<Bytes> {
  return new Uint8Array(
    await subtle().sign({ name: "ECDSA", hash: "SHA-256" }, identity.privateKey, data as Bytes),
  ) as Bytes;
}

export async function importP256(spki: Uint8Array): Promise<CryptoKey> {
  return subtle().importKey("spki", spki as Bytes, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
}

/** `signature`: 64 bytes, r then s. */
export async function verify(spki: Uint8Array, data: Uint8Array, signature: Uint8Array): Promise<boolean> {
  try {
    return await subtle().verify(
      { name: "ECDSA", hash: "SHA-256" },
      await importP256(spki),
      signature as Bytes,
      data as Bytes,
    );
  } catch {
    return false;
  }
}

/** A DER ECDSA signature (what WebAuthn returns) as the 64 bytes WebCrypto checks. Throws when it is not one. */
export function derToRaw(der: Uint8Array): Bytes {
  let at = 0;
  const byte = () => {
    if (at >= der.length) {
      throw new Error("short DER");
    }
    return der[at++]!;
  };
  const length = () => {
    const first = byte();
    if (first < 0x80) {
      return first;
    }
    const count = first & 0x7f;
    if (count < 1 || count > 2) {
      throw new Error("bad DER length");
    }
    let value = 0;
    for (let index = 0; index < count; index++) {
      value = (value << 8) | byte();
    }
    return value;
  };
  if (byte() !== 0x30) {
    throw new Error("not a DER sequence");
  }
  if (length() !== der.length - at) {
    throw new Error("bad DER sequence length");
  }
  const out = new Uint8Array(64);
  for (const offset of [0, 32]) {
    if (byte() !== 0x02) {
      throw new Error("not a DER integer");
    }
    let size = length();
    if (size < 1 || at + size > der.length) {
      throw new Error("bad DER integer");
    }
    let start = at;
    at += size;
    while (size > 32 && der[start] === 0) {
      start += 1;
      size -= 1;
    }
    if (size > 32) {
      throw new Error("DER integer too large");
    }
    out.set(der.subarray(start, start + size), offset + 32 - size);
  }
  if (at !== der.length) {
    throw new Error("trailing DER bytes");
  }
  return out as Bytes;
}

export async function hkdf(secret: Uint8Array, salt: Uint8Array, info: string, length = 32): Promise<Bytes> {
  const key = await subtle().importKey("raw", secret as Bytes, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(
    await subtle().deriveBits({ name: "HKDF", hash: "SHA-256", salt: salt as Bytes, info: utf8(info) }, key, length * 8),
  ) as Bytes;
}

export async function hmac(key: Uint8Array, data: Uint8Array): Promise<Bytes> {
  const imported = await subtle().importKey("raw", key as Bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await subtle().sign("HMAC", imported, data as Bytes)) as Bytes;
}

export async function hmacVerify(key: Uint8Array, data: Uint8Array, mac: Uint8Array): Promise<boolean> {
  return equal(await hmac(key, data), mac);
}

/** An AES-256-GCM key for one direction of a channel. */
export async function importAesKey(raw: Uint8Array): Promise<CryptoKey> {
  return subtle().importKey("raw", raw as Bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** The 96-bit nonce of a message: its direction's fixed prefix, then its number. Never reused. */
function nonce(prefix: Uint8Array, seq: number): Bytes {
  return concat(prefix.slice(0, 4), u64(seq));
}

export async function seal(
  key: CryptoKey,
  prefix: Uint8Array,
  seq: number,
  plain: Uint8Array,
  aad: Uint8Array,
): Promise<Bytes> {
  return new Uint8Array(
    await subtle().encrypt(
      { name: "AES-GCM", iv: nonce(prefix, seq), additionalData: aad as Bytes, tagLength: 128 },
      key,
      plain as Bytes,
    ),
  ) as Bytes;
}

/** Returns `null` when the message was altered, came from another key, or has another number. */
export async function open(
  key: CryptoKey,
  prefix: Uint8Array,
  seq: number,
  sealed: Uint8Array,
  aad: Uint8Array,
): Promise<Bytes | null> {
  try {
    return new Uint8Array(
      await subtle().decrypt(
        { name: "AES-GCM", iv: nonce(prefix, seq), additionalData: aad as Bytes, tagLength: 128 },
        key,
        sealed as Bytes,
      ),
    ) as Bytes;
  } catch {
    return null;
  }
}

/** A fresh non-extractable AES-GCM key, for wrapping a secret that has to rest in storage. */
export async function generateWrapKey(): Promise<CryptoKey> {
  return subtle().generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

/** A wrapping key made from a secret the hardware hands out (the WebAuthn PRF output). */
export async function wrapKeyFrom(secret: Uint8Array, info: string): Promise<CryptoKey> {
  return importAesKey(await hkdf(secret, new Uint8Array(0), info, 32));
}

export type Wrapped = { iv: Bytes; ct: Bytes };

export async function wrap(key: CryptoKey, plain: Uint8Array, aad: string): Promise<Wrapped> {
  const iv = new Uint8Array(12) as Bytes;
  globalThis.crypto.getRandomValues(iv);
  const ct = new Uint8Array(
    await subtle().encrypt({ name: "AES-GCM", iv, additionalData: utf8(aad), tagLength: 128 }, key, plain as Bytes),
  ) as Bytes;
  return { iv, ct };
}

export async function unwrap(key: CryptoKey, wrapped: Wrapped, aad: string): Promise<Bytes | null> {
  try {
    return new Uint8Array(
      await subtle().decrypt(
        { name: "AES-GCM", iv: wrapped.iv as Bytes, additionalData: utf8(aad), tagLength: 128 },
        key,
        wrapped.ct as Bytes,
      ),
    ) as Bytes;
  } catch {
    return null;
  }
}

/** Six digits two people can compare out loud, derived from what both sides computed. */
export function shortCode(material: Uint8Array): string {
  const view = new DataView(material.buffer, material.byteOffset, material.byteLength);
  const value = view.getUint32(0) % 1_000_000;
  const digits = String(value).padStart(6, "0");
  return `${digits.slice(0, 3)} ${digits.slice(3)}`;
}

export { b64u, fromB64u, hex };
