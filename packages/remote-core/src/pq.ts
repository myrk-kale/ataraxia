/**
 * The post-quantum half of remote mode: ML-KEM-768 (FIPS 203) to agree on a key, ML-DSA-65
 * (FIPS 204) to sign, next to classical X25519 and ECDSA. Every secret and every signature of the
 * protocol needs both halves, so it holds while either family is unbroken.
 *
 * These are `@noble/post-quantum` and `@noble/curves`: plain JavaScript, so the same code runs in
 * the desktop's webview, in every phone's browser and in Node. Neither browsers nor Cloudflare
 * Workers have them in WebCrypto yet (checked in December 2026), and the phone's secret has to
 * be one this code can hold anyway.
 */

import { x25519 } from "@noble/curves/ed25519.js";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";

type Bytes = Uint8Array<ArrayBuffer>;

export const SIZES = {
  x25519: 32,
  kemPublic: 1184,
  kemCipher: 1088,
  dsaPublic: 1952,
  dsaSignature: 3309,
  dsaSeed: 32,
} as const;

function fill(length: number): Bytes {
  const out = new Uint8Array(length) as Bytes;
  globalThis.crypto.getRandomValues(out);
  return out;
}

// -- ML-DSA-65 -----------------------------------------------------------------------------

export type DsaKeys = { seed: Bytes; publicKey: Bytes; secretKey: Bytes };

/** The key a 32-byte seed makes. Keep the seed; the rest is derived from it. */
export function dsaKeysFromSeed(seed: Uint8Array): DsaKeys {
  if (seed.length !== SIZES.dsaSeed) {
    throw new Error("An ML-DSA seed is 32 bytes.");
  }
  const { publicKey, secretKey } = ml_dsa65.keygen(seed);
  return { seed: new Uint8Array(seed) as Bytes, publicKey: publicKey as Bytes, secretKey: secretKey as Bytes };
}

export function dsaGenerate(): DsaKeys {
  return dsaKeysFromSeed(fill(SIZES.dsaSeed));
}

/** `context` separates what the signature is for: a signature for one purpose never checks for another. */
export function dsaSign(secretKey: Uint8Array, message: Uint8Array, context: Uint8Array): Bytes {
  return ml_dsa65.sign(message, secretKey, { context }) as Bytes;
}

export function dsaVerify(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array, context: Uint8Array): boolean {
  if (publicKey.length !== SIZES.dsaPublic || signature.length !== SIZES.dsaSignature) {
    return false;
  }
  try {
    return ml_dsa65.verify(signature, message, publicKey, { context });
  } catch {
    return false;
  }
}

// -- ML-KEM-768 ----------------------------------------------------------------------------

export type KemKeys = { publicKey: Bytes; secretKey: Bytes };

export function kemGenerate(): KemKeys {
  const { publicKey, secretKey } = ml_kem768.keygen();
  return { publicKey: publicKey as Bytes, secretKey: secretKey as Bytes };
}

export function kemEncapsulate(publicKey: Uint8Array): { cipherText: Bytes; sharedSecret: Bytes } {
  if (publicKey.length !== SIZES.kemPublic) {
    throw new Error("Not an ML-KEM-768 public key.");
  }
  const { cipherText, sharedSecret } = ml_kem768.encapsulate(publicKey);
  return { cipherText: cipherText as Bytes, sharedSecret: sharedSecret as Bytes };
}

export function kemDecapsulate(cipherText: Uint8Array, secretKey: Uint8Array): Bytes {
  if (cipherText.length !== SIZES.kemCipher) {
    throw new Error("Not an ML-KEM-768 ciphertext.");
  }
  return ml_kem768.decapsulate(cipherText, secretKey) as Bytes;
}

// -- X25519 --------------------------------------------------------------------------------

export type X25519Keys = { publicKey: Bytes; secretKey: Bytes };

export function x25519Generate(): X25519Keys {
  const secretKey = fill(SIZES.x25519);
  return { secretKey, publicKey: x25519.getPublicKey(secretKey) as Bytes };
}

/** The shared secret; throws on a point that gives an all-zero result (a low-order key). */
export function x25519Agree(secretKey: Uint8Array, peerPublic: Uint8Array): Bytes {
  if (peerPublic.length !== SIZES.x25519) {
    throw new Error("Not an X25519 public key.");
  }
  const shared = x25519.getSharedSecret(secretKey, peerPublic) as Bytes;
  let any = 0;
  for (const byte of shared) {
    any |= byte;
  }
  if (any === 0) {
    throw new Error("The X25519 key is not usable.");
  }
  return shared;
}
