import { describe, expect, it } from "vitest";
import { b64u, fromB64u } from "../src/bytes";
import { derToRaw, generateIdentity, generateWrapKey, open, importAesKey, seal, sign, unwrap, verify, wrap } from "../src/crypto";
import { dsaGenerate, dsaSign, dsaVerify, kemDecapsulate, kemEncapsulate, kemGenerate, x25519Agree, x25519Generate } from "../src/pq";
import { utf8 } from "../src/bytes";

describe("classical primitives", () => {
  it("signs and verifies with ECDSA P-256, and refuses another message", async () => {
    const identity = await generateIdentity();
    const signature = await sign(identity, utf8("hello"));
    expect(signature).toHaveLength(64);
    expect(await verify(identity.spki, utf8("hello"), signature)).toBe(true);
    expect(await verify(identity.spki, utf8("hellp"), signature)).toBe(false);
  });

  it("reads DER signatures, with and without the padding byte", () => {
    const r = new Uint8Array(32).fill(0x81);
    const s = new Uint8Array(32).fill(0x22);
    const der = new Uint8Array([0x30, 0x45, 0x02, 0x21, 0x00, ...r, 0x02, 0x20, ...s]);
    const raw = derToRaw(der);
    expect([...raw.slice(0, 32)]).toEqual([...r]);
    expect([...raw.slice(32)]).toEqual([...s]);
    const short = new Uint8Array([0x30, 0x08, 0x02, 0x02, 0x01, 0x02, 0x02, 0x02, 0x03, 0x04]);
    const padded = derToRaw(short);
    expect(padded[30]).toBe(1);
    expect(padded[31]).toBe(2);
    expect(padded[62]).toBe(3);
    expect(padded[63]).toBe(4);
    expect(() => derToRaw(new Uint8Array([0x31, 0x00]))).toThrow();
    expect(() => derToRaw(new Uint8Array([0x30, 0x05, 0x02, 0x01, 0x01]))).toThrow();
    expect(() => derToRaw(new Uint8Array([...der, 0]))).toThrow();
  });

  it("seals with a number that cannot repeat, and opens only what was sealed", async () => {
    const key = await importAesKey(crypto.getRandomValues(new Uint8Array(32)));
    const prefix = crypto.getRandomValues(new Uint8Array(4));
    const sealed = await seal(key, prefix, 1, utf8("secret"), utf8("aad"));
    expect(await open(key, prefix, 1, sealed, utf8("aad"))).not.toBeNull();
    expect(await open(key, prefix, 2, sealed, utf8("aad"))).toBeNull();
    expect(await open(key, prefix, 1, sealed, utf8("other"))).toBeNull();
    const flipped = sealed.slice();
    flipped[0] = flipped[0]! ^ 1;
    expect(await open(key, prefix, 1, flipped, utf8("aad"))).toBeNull();
  });

  it("wraps a secret so that it opens only with its key and its label", async () => {
    const key = await generateWrapKey();
    const wrapped = await wrap(key, utf8("seed"), "label");
    expect(await unwrap(key, wrapped, "label")).not.toBeNull();
    expect(await unwrap(key, wrapped, "other")).toBeNull();
    expect(await unwrap(await generateWrapKey(), wrapped, "label")).toBeNull();
  });

  it("round trips base64url", () => {
    const bytes = crypto.getRandomValues(new Uint8Array(37));
    expect([...fromB64u(b64u(bytes))]).toEqual([...bytes]);
  });
});

describe("post-quantum primitives", () => {
  it("signs with ML-DSA-65, and a signature for one context fails in another", () => {
    const keys = dsaGenerate();
    const signature = dsaSign(keys.secretKey, utf8("message"), utf8("a"));
    expect(signature).toHaveLength(3309);
    expect(keys.publicKey).toHaveLength(1952);
    expect(dsaVerify(keys.publicKey, utf8("message"), signature, utf8("a"))).toBe(true);
    expect(dsaVerify(keys.publicKey, utf8("message"), signature, utf8("b"))).toBe(false);
    expect(dsaVerify(keys.publicKey, utf8("messagf"), signature, utf8("a"))).toBe(false);
    expect(dsaVerify(dsaGenerate().publicKey, utf8("message"), signature, utf8("a"))).toBe(false);
    expect(dsaVerify(keys.publicKey, utf8("message"), signature.slice(1), utf8("a"))).toBe(false);
  });

  it("agrees on a key with ML-KEM-768, and a wrong key gives another secret", () => {
    const keys = kemGenerate();
    const { cipherText, sharedSecret } = kemEncapsulate(keys.publicKey);
    expect(cipherText).toHaveLength(1088);
    expect([...kemDecapsulate(cipherText, keys.secretKey)]).toEqual([...sharedSecret]);
    expect([...kemDecapsulate(cipherText, kemGenerate().secretKey)]).not.toEqual([...sharedSecret]);
  });

  it("agrees on a key with X25519, and refuses a key that gives zero", () => {
    const a = x25519Generate();
    const b = x25519Generate();
    expect([...x25519Agree(a.secretKey, b.publicKey)]).toEqual([...x25519Agree(b.secretKey, a.publicKey)]);
    expect(() => x25519Agree(a.secretKey, new Uint8Array(32))).toThrow();
  });
});
