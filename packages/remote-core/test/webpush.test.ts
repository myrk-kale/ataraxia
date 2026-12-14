import { describe, expect, it } from "vitest";
import { b64u, concat, random, text, utf8 } from "../src/bytes";
import { encryptWebPush } from "../src/webpush";

async function hkdf(ikm: Uint8Array<ArrayBuffer>, salt: Uint8Array<ArrayBuffer>, info: Uint8Array<ArrayBuffer>, bits: number) {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, bits));
}

/** Independent RFC 8291 recipient decryption to prove `encryptWebPush` is wire-accurate. */
async function decryptWebPush(
  uaPrivate: CryptoKey,
  uaPublic: Uint8Array<ArrayBuffer>,
  authSecret: Uint8Array<ArrayBuffer>,
  body: Uint8Array<ArrayBuffer>,
): Promise<string> {
  const salt = body.slice(0, 16);
  const rs = new DataView(body.buffer, body.byteOffset + 16, 4).getUint32(0, false);
  expect(rs).toBe(4096);
  const idlen = body[20]!;
  expect(idlen).toBe(65);
  const asPublic = body.slice(21, 21 + idlen);
  const ciphertext = body.slice(21 + idlen);

  const asKey = await crypto.subtle.importKey("raw", asPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: asKey }, uaPrivate, 256));
  const keyInfo = concat(utf8("WebPush: info\0"), uaPublic, asPublic);
  const ikm = await hkdf(ecdhSecret, authSecret, keyInfo, 256);
  const cekBytes = await hkdf(ikm, salt, utf8("Content-Encoding: aes128gcm\0"), 128);
  const nonce = await hkdf(ikm, salt, utf8("Content-Encoding: nonce\0"), 96);
  const cek = await crypto.subtle.importKey("raw", cekBytes, { name: "AES-GCM" }, false, ["decrypt"]);
  const padded = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, cek, ciphertext));
  expect(padded[padded.length - 1]).toBe(0x02);
  return text(padded.subarray(0, padded.length - 1));
}

describe("Web Push RFC 8291 aes128gcm encryption", () => {
  it("round-trips a JSON notification payload cleanly", async () => {
    const ua = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    const uaPublic = new Uint8Array(await crypto.subtle.exportKey("raw", ua.publicKey));
    const authSecret = random(16);
    const payload = JSON.stringify({
      title: "Approval needed · Fix tests",
      body: "Bash: pnpm test",
      url: "/#/chat/123",
    });

    const body = await encryptWebPush({ p256dh: b64u(uaPublic), auth: b64u(authSecret) }, utf8(payload));
    const decrypted = await decryptWebPush(ua.privateKey, uaPublic, authSecret, body);
    expect(decrypted).toBe(payload);
  });

  it("rejects invalid subscription keys and oversized payloads", async () => {
    await expect(encryptWebPush({ p256dh: b64u(new Uint8Array(4)), auth: b64u(random(16)) }, utf8("hi"))).rejects.toThrow(/p256dh/);
    const ua = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    const uaPublic = new Uint8Array(await crypto.subtle.exportKey("raw", ua.publicKey));
    await expect(encryptWebPush({ p256dh: b64u(uaPublic), auth: b64u(new Uint8Array(4)) }, utf8("hi"))).rejects.toThrow(/auth/);
    await expect(encryptWebPush({ p256dh: b64u(uaPublic), auth: b64u(random(16)) }, new Uint8Array(4000))).rejects.toThrow(/too large/);
  });
});
