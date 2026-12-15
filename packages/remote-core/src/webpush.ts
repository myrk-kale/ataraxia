/**
 * RFC 8291 (`aes128gcm`) Web Push payload encryption using standard WebCrypto (ECDH P-256,
 * HKDF-SHA-256, AES-128-GCM). Runs in the desktop host webview with zero external dependencies
 * so push notifications are end-to-end encrypted directly from the user's computer to their
 * phone's browser push service.
 */

import { concat, fromB64u, random, utf8 } from "./bytes";

type Bytes = Uint8Array<ArrayBuffer>;

const MAX_PLAINTEXT_BYTES = 3_800;
const RECORD_SIZE = 4096;

export type PushEncryptionKeys = {
  /** Browser's uncompressed P-256 public key (65 bytes, base64url). */
  p256dh: string;
  /** Browser's 16-byte authentication secret (base64url). */
  auth: string;
};

async function hkdfBits(ikm: Bytes, salt: Bytes, info: Bytes, bits: number): Promise<Bytes> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const derived = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, bits);
  return new Uint8Array(derived);
}

function u32be(value: number): Bytes {
  const out = new Uint8Array(new ArrayBuffer(4));
  new DataView(out.buffer).setUint32(0, value, false);
  return out;
}

/**
 * Encrypts `payload` for a Web Push `PushSubscription` (`p256dh` + `auth`) using RFC 8291
 * `aes128gcm` content encoding. Returns the raw binary HTTP body ready to POST with
 * `Content-Encoding: aes128gcm`.
 */
export async function encryptWebPush(keys: PushEncryptionKeys, payload: Uint8Array): Promise<Bytes> {
  if (payload.length > MAX_PLAINTEXT_BYTES) {
    throw new Error("Push payload is too large.");
  }
  const uaPublic = fromB64u(keys.p256dh);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new Error("Push subscription p256dh key is not valid.");
  }
  const authSecret = fromB64u(keys.auth);
  if (authSecret.length !== 16) {
    throw new Error("Push subscription auth secret is not valid.");
  }

  const uaKey = await crypto.subtle.importKey(
    "raw",
    uaPublic,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const ephemeral = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", ephemeral.publicKey));
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, ephemeral.privateKey, 256),
  );

  // RFC 8291 Section 3.3: IKM = HKDF(salt=auth_secret, ikm=ecdh_secret, info="WebPush: info\0" || ua_pub || as_pub, 32)
  const keyInfo = concat(utf8("WebPush: info\0"), uaPublic, asPublic);
  const ikm = await hkdfBits(ecdhSecret, authSecret, keyInfo, 256);

  const salt = random(16);
  const cekBytes = await hkdfBits(ikm, salt, utf8("Content-Encoding: aes128gcm\0"), 128);
  const nonce = await hkdfBits(ikm, salt, utf8("Content-Encoding: nonce\0"), 96);

  const cek = await crypto.subtle.importKey("raw", cekBytes, { name: "AES-GCM" }, false, ["encrypt"]);
  // RFC 8188 Section 2: final record delimiter byte 0x02
  const padded = concat(payload, new Uint8Array([0x02]));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, cek, padded));

  // RFC 8188 Section 2.1 header: salt (16) || rs (4) || idlen (1) || keyid (65)
  return concat(salt, u32be(RECORD_SIZE), new Uint8Array([asPublic.length]), asPublic, ciphertext);
}
