/**
 * A software stand-in for a phone's authenticator, for tests and for the demo page. It makes real
 * WebAuthn data (authenticator data, client data JSON, ES256 signatures in DER, a PRF secret) so
 * the computer's checks run exactly as they do against a phone; it only keeps its key in memory.
 */

import { b64u, concat, utf8 } from "./bytes";
import { hmac, sha256 } from "./crypto";
import { FLAG, rpIdOf, type Authenticator, type CreateResult, type GetResult } from "./webauthn";

type Bytes = Uint8Array<ArrayBuffer>;

function rawToDer(raw: Uint8Array): Bytes {
  const integer = (part: Uint8Array) => {
    let start = 0;
    while (start < part.length - 1 && part[start] === 0) {
      start += 1;
    }
    let body = part.slice(start);
    if (body[0]! & 0x80) {
      body = concat(new Uint8Array([0]), body);
    }
    return concat(new Uint8Array([0x02, body.length]), body);
  };
  const body = concat(integer(raw.slice(0, 32)), integer(raw.slice(32)));
  return concat(new Uint8Array([0x30, body.length]), body);
}

export type SoftwareOptions = {
  /** Make credentials that sync (the BE flag), like iCloud Keychain's. */
  backupEligible?: boolean;
  /** Give the PRF secret. Default true. */
  prf?: boolean;
  /** Report that the person was not verified. */
  skipUserVerification?: boolean;
  /** Called on every use, to see what the person would have been asked. */
  onUse?: (what: "create" | "get") => void;
};

type Stored = { key: CryptoKey; secret: Bytes };

export class SoftwareAuthenticator implements Authenticator {
  private credentials = new Map<string, Stored>();
  counter = 0;
  /** What to do with the challenge of the next `get`: lets a test make the authenticator answer another one. */
  overrideChallenge: Uint8Array | null = null;
  /** The origin to put in the client data: lets a test make it a different page. */
  overrideOrigin: string | null = null;

  constructor(private readonly options: SoftwareOptions = {}) {}

  private flags(extra = 0): number {
    return (
      FLAG.up |
      (this.options.skipUserVerification ? 0 : FLAG.uv) |
      (this.options.backupEligible ? FLAG.be | FLAG.bs : 0) |
      extra
    );
  }

  private clientData(type: string, challenge: Uint8Array, origin: string): Bytes {
    return utf8(JSON.stringify({ type, challenge: b64u(challenge), origin: this.overrideOrigin ?? origin, crossOrigin: false }));
  }

  async create(o: { origin: string; name: string; userId: Uint8Array; prfSalt: Uint8Array }): Promise<CreateResult> {
    this.options.onUse?.("create");
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey)) as Bytes;
    const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
    const credentialId = crypto.getRandomValues(new Uint8Array(32)) as Bytes;
    const secret = crypto.getRandomValues(new Uint8Array(32)) as Bytes;
    this.credentials.set(b64u(credentialId), { key: pair.privateKey, secret });
    const x = Uint8Array.from(atob((jwk.x ?? "").replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    const y = Uint8Array.from(atob((jwk.y ?? "").replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    const cose = concat(new Uint8Array([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]), x, new Uint8Array([0x22, 0x58, 0x20]), y);
    const counter = new Uint8Array(4);
    const length = new Uint8Array([credentialId.length >> 8, credentialId.length & 0xff]);
    const authData = concat(
      await sha256(utf8(rpIdOf(o.origin))),
      new Uint8Array([this.flags(FLAG.at)]),
      counter,
      new Uint8Array(16),
      length,
      credentialId,
      cose,
    );
    return {
      credentialId,
      spki,
      authData,
      clientData: this.clientData("webauthn.create", crypto.getRandomValues(new Uint8Array(32)), o.origin),
      prf: this.options.prf === false ? null : await this.prfOf(secret, o.prfSalt),
    };
  }

  private async prfOf(secret: Bytes, salt: Uint8Array): Promise<Bytes> {
    return hmac(secret, concat(utf8("WebAuthn PRF\0"), salt));
  }

  async get(o: { origin: string; credentialId: Uint8Array; challenge: Uint8Array; prfSalt: Uint8Array }): Promise<GetResult> {
    this.options.onUse?.("get");
    const stored = this.credentials.get(b64u(o.credentialId));
    if (!stored) {
      throw new Error("This authenticator does not have that credential.");
    }
    this.counter += 1;
    const counter = new Uint8Array(4);
    new DataView(counter.buffer).setUint32(0, this.options.backupEligible ? 0 : this.counter);
    const authData = concat(await sha256(utf8(rpIdOf(o.origin))), new Uint8Array([this.flags()]), counter);
    const clientData = this.clientData("webauthn.get", this.overrideChallenge ?? o.challenge, o.origin);
    const raw = new Uint8Array(
      await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, stored.key, concat(authData, await sha256(clientData))),
    );
    return {
      authData,
      clientData,
      signature: rawToDer(raw),
      prf: this.options.prf === false ? null : await this.prfOf(stored.secret, o.prfSalt),
    };
  }
}

