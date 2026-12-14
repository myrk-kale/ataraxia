/**
 * Where a phone keeps the key that makes it *this* phone: an ML-DSA-65 key.
 *
 * Neither browsers nor Cloudflare have ML-DSA in WebCrypto yet, and the platform authenticators
 * that hold their keys in hardware sign with classical schemes only. So the phone has two keys and
 * both are needed (see `auth.ts`): the passkey, whose private half never leaves the secure
 * hardware and is released by the person's face or fingerprint; and this ML-DSA key, whose 32-byte
 * seed rests in the browser's storage *encrypted with a secret that only that passkey can
 * produce* (the WebAuthn PRF extension). Someone who copies the storage gets ciphertext. The seed
 * is in memory only while the vault is unlocked, and is erased when it locks.
 *
 * Where the authenticator has no PRF the seed is encrypted with a non-extractable key kept next to
 * it instead; that still stops a script from reading the key out, but not whoever can run the
 * page, so the computer is told and shows it ("no hardware vault").
 */

import { b64u, random, utf8 } from "./bytes";
import {
  generateWrapKey,
  sha256,
  unwrap,
  wrap,
  wrapKeyFrom,
  type Wrapped,
} from "./crypto";
import { dsaGenerate, dsaKeysFromSeed, dsaSign, SIZES, type DsaKeys } from "./pq";
import type { Assertion, Authenticator } from "./webauthn";

type Bytes = Uint8Array<ArrayBuffer>;

const WRAP_INFO = "ataraxia/remote/vault/v1/wrap";

export type VaultRecord = {
  credentialId: Bytes;
  /** The passkey's public key (SPKI). */
  es: Bytes;
  /** The ML-DSA-65 public key. */
  pq: Bytes;
  wrap:
    | { kind: "prf"; wrapped: Wrapped }
    | { kind: "software"; key: CryptoKey; wrapped: Wrapped };
};

export type VaultOptions = {
  authenticator: Authenticator;
  origin: string;
  /** Milliseconds of not signing before the key is erased from memory. */
  idleMs?: number;
  /**
   * Some authenticators give their secret only when the credential is used, not made, and a
   * browser only lets a page use one right after the person did something. This resolves when the
   * person has tapped again.
   */
  onNeedTap?: () => Promise<void>;
};

async function prfSalt(): Promise<Bytes> {
  return sha256(utf8("ataraxia/remote/vault/v1/salt"));
}

function aad(credentialId: Uint8Array): string {
  return `ataraxia/remote/vault/v1/${b64u(credentialId)}`;
}

export class Vault {
  private keys: DsaKeys | null = null;
  private idle: ReturnType<typeof setTimeout> | null = null;
  private unlocking: Promise<void> | null = null;

  private constructor(
    readonly record: VaultRecord,
    private readonly o: VaultOptions,
  ) {}

  /**
   * Makes the phone's credential and key. The person is asked for their face or fingerprint once
   * or twice (making the credential, and, where the authenticator does not give its secret while
   * making it, using it). Returns the vault unlocked, with what the computer must be told.
   */
  static async create(
    o: VaultOptions & { name: string },
  ): Promise<{
    vault: Vault;
    registration: { authData: Bytes; clientData: Bytes };
    hardwareVault: boolean;
  }> {
    const salt = await prfSalt();
    const created = await o.authenticator.create({ origin: o.origin, name: o.name, userId: random(16), prfSalt: salt });
    let prf = created.prf;
    if (!prf) {
      // Some authenticators give their secret only when the credential is used, not made.
      try {
        await o.onNeedTap?.();
        const used = await o.authenticator.get({
          origin: o.origin,
          credentialId: created.credentialId,
          challenge: random(32),
          prfSalt: salt,
        });
        prf = used.prf;
      } catch {
        prf = null;
      }
    }
    const keys = dsaGenerate();
    const id = aad(created.credentialId);
    let wrapRecord: VaultRecord["wrap"];
    if (prf) {
      wrapRecord = { kind: "prf", wrapped: await wrap(await wrapKeyFrom(prf, WRAP_INFO), keys.seed, id) };
    } else {
      const key = await generateWrapKey();
      wrapRecord = { kind: "software", key, wrapped: await wrap(key, keys.seed, id) };
    }
    const vault = new Vault({ credentialId: created.credentialId, es: created.spki, pq: keys.publicKey, wrap: wrapRecord }, o);
    vault.hold(keys);
    return {
      vault,
      registration: { authData: created.authData, clientData: created.clientData },
      hardwareVault: wrapRecord.kind === "prf",
    };
  }

  static load(record: VaultRecord, o: VaultOptions): Vault {
    return new Vault(record, o);
  }

  get unlocked(): boolean {
    return this.keys !== null;
  }

  get hardwareVault(): boolean {
    return this.record.wrap.kind === "prf";
  }

  private hold(keys: DsaKeys) {
    this.keys = keys;
    this.touch();
  }

  private touch() {
    if (this.idle) {
      clearTimeout(this.idle);
    }
    if (this.o.idleMs === 0) return;
    this.idle = setTimeout(() => this.lock(), this.o.idleMs ?? 10 * 60_000);
  }

  /** Erases the key from memory. The next signature asks the person again. */
  lock(): void {
    if (this.idle) {
      clearTimeout(this.idle);
      this.idle = null;
    }
    this.keys?.seed.fill(0);
    this.keys?.secretKey.fill(0);
    this.keys = null;
  }

  private async open(prf: Uint8Array | null): Promise<DsaKeys> {
    const id = aad(this.record.credentialId);
    const { wrap: sealed } = this.record;
    let seed: Bytes | null;
    if (sealed.kind === "prf") {
      if (!prf) {
        throw new Error("This phone did not release the key: its secret was not given.");
      }
      seed = await unwrap(await wrapKeyFrom(prf, WRAP_INFO), sealed.wrapped, id);
    } else {
      seed = await unwrap(sealed.key, sealed.wrapped, id);
    }
    if (!seed || seed.length !== SIZES.dsaSeed) {
      throw new Error("This phone's key could not be unlocked.");
    }
    const keys = dsaKeysFromSeed(seed);
    if (keys.publicKey.length !== this.record.pq.length || keys.publicKey.some((byte, index) => byte !== this.record.pq[index])) {
      keys.seed.fill(0);
      keys.secretKey.fill(0);
      throw new Error("This phone's key does not match the one the computer knows.");
    }
    return keys;
  }

  /**
   * A WebAuthn assertion for `challenge`, which also unlocks the key: one face or fingerprint
   * gives both. Used while connecting, and for what needs the person's confirmation.
   */
  async assert(challenge: Uint8Array): Promise<Assertion> {
    const got = await this.o.authenticator.get({
      origin: this.o.origin,
      credentialId: this.record.credentialId,
      challenge,
      prfSalt: await prfSalt(),
    });
    if (!this.keys) {
      this.hold(await this.open(got.prf));
    } else {
      this.touch();
    }
    return { authData: got.authData, clientData: got.clientData, signature: got.signature };
  }

  /** Signs with the ML-DSA key, asking the person to unlock it first if it is locked. */
  async signPq(message: Uint8Array, context: Uint8Array): Promise<Uint8Array> {
    if (!this.keys) {
      this.unlocking ??= this.assert(random(32))
        .then(() => undefined)
        .finally(() => {
          this.unlocking = null;
        });
      await this.unlocking;
    }
    if (!this.keys) {
      throw new Error("The key is locked.");
    }
    this.touch();
    return dsaSign(this.keys.secretKey, message, context);
  }
}
