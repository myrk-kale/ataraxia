/**
 * What a phone may ask, and the proof each kind of request needs.
 *
 * The encrypted session already keeps a request from being read or altered on the way. On top of it
 * every request that *changes* something is signed by the phone, and the computer checks the
 * signature before it does anything:
 *
 *   level 0  read      what a chat says. The session is enough.
 *   level 1  write     send a message, stop an agent. An ML-DSA-65 signature from the key only this
 *                      phone holds, over this request, this session and a number that only grows.
 *   level 2  decide    allow what an agent asks to run, start a chat. Same signature, higher device ceiling.
 *                      Older hosts additionally require a per-request passkey assertion.
 *
 * Each device also has a ceiling the computer's person set. A request above it is refused before
 * anything else is looked at.
 */

import { b64u, frame, fromB64u, u64, utf8 } from "./bytes";
import { sha256 } from "./crypto";
import { CTX_REQUEST } from "./handshake";
import { dsaVerify, SIZES } from "./pq";
import { verifyAssertion, type Assertion } from "./webauthn";

type Bytes = Uint8Array<ArrayBuffer>;

export type Level = 0 | 1 | 2;

const LEVELS: Record<string, Level> = {
  ping: 0,
  "session.auth": 0,
  "desktop.available": 0,
  overview: 0,
  "chat.open": 0,
  "chat.close": 0,
  "chat.attachment": 0,
  "chat.picker": 0,
  "chat.work": 0,
  "chat.cleanupPlan": 0,
  "chat.planDiff": 0,
  "file.read": 0,
  "git.branches": 0,
  "push.status": 0,
  usage: 0,
  "chat.prompt": 1,
  "chat.queue": 1,
  "chat.queueRemove": 1,
  "chat.queueMove": 1,
  "chat.queuePause": 1,
  "chat.queueSendNow": 1,
  "chat.cancel": 1,
  "chat.setMode": 1,
  "chat.approvePlan": 1,
  "chat.configure": 1,
  "chat.setProfile": 1,
  "chat.switchProvider": 1,
  "git.fetch": 1,
  "git.switch": 1,
  "git.createWorktree": 1,
  "push.subscribe": 1,
  "push.unsubscribe": 1,
  "push.test": 1,
  "chat.create": 2,
};

/** The level of a request. Denying a permission is a write; allowing one is a decision. Anything unknown is the highest. */
export function levelOf(method: string, paramsText: string): Level {
  if (method === "desktop.invoke") {
    try {
      const { command } = JSON.parse(paramsText);
      return ["agent_resolve_permission", "workspace_create_session", "workspace_fork_session"].includes(command) ? 2 : 1;
    } catch {
      return 2;
    }
  }
  if (method === "chat.permission") {
    try {
      const params = JSON.parse(paramsText) as { allow?: unknown } | null;
      return params && params.allow === true ? 2 : 1;
    } catch {
      return 2;
    }
  }
  return LEVELS[method] ?? 2;
}

/** What goes with a request that has to be proven. */
export type Auth = {
  /** Grows with every proven request of a session. */
  n: number;
  /** ML-DSA-65 signature, base64url. */
  sp?: string;
  /** WebAuthn assertion, for level 2. */
  ad?: string;
  cd?: string;
  se?: string;
};

/** The bytes that are signed: this session, this number, this request. */
export function requestMessage(sessionId: string, n: number, method: string, hash: Uint8Array): Bytes {
  return frame("ataraxia/request/v1", sessionId, u64(n), method, hash);
}

export async function requestDigest(paramsText: string): Promise<Bytes> {
  return sha256(utf8(paramsText));
}

/** What the phone signs with: the ML-DSA key (asking for the unlock when it is locked) and the authenticator. */
export type RequestSigner = {
  sessionId: string;
  /** ML-DSA-65 signature over `message`, with `CTX_REQUEST`. */
  signPq: (message: Uint8Array) => Promise<Uint8Array>;
  /** A fresh WebAuthn assertion with this challenge. */
  assert: (challenge: Uint8Array) => Promise<Assertion>;
};

export class RequestAuthor {
  private n = 0;
  sessionVerified = false;

  constructor(private readonly signer: RequestSigner) {}

  /** The proof for a request, or `undefined` for one that needs none. Requests are numbered in the order they are made. */
  async prove(method: string, paramsText: string): Promise<Auth | undefined> {
    const level = levelOf(method, paramsText);
    if (level === 0) {
      return undefined;
    }
    const n = ++this.n;
    const message = requestMessage(this.signer.sessionId, n, method, await requestDigest(paramsText));
    const auth: Auth = { n, sp: b64u(await this.signer.signPq(message)) };
    if (level === 2 && !this.sessionVerified) {
      const assertion = await this.signer.assert(await sha256(message));
      auth.ad = b64u(assertion.authData);
      auth.cd = b64u(assertion.clientData);
      auth.se = b64u(assertion.signature);
    }
    return auth;
  }
}

export type DeviceKeys = { es: Uint8Array; pq: Uint8Array; maxLevel: Level; signCount?: number };

/** The computer's side of one session: checks each request before anything runs. */
export class RequestChecker {
  private last = 0;
  /** Requests are checked one at a time, in the order they came, because their numbers depend on it. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly sessionId: string,
    private readonly device: () => DeviceKeys | null,
    private readonly origins: readonly string[],
    private readonly onSignCount?: (counter: number) => void,
    private readonly sessionVerified = false,
  ) {}

  /** Resolves when the request may run; rejects with a message that can be shown to the phone. */
  check(method: string, paramsText: string, auth: Auth | undefined): Promise<void> {
    const run = this.queue.then(() => this.checkNow(method, paramsText, auth));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async checkNow(method: string, paramsText: string, auth: Auth | undefined): Promise<void> {
    const device = this.device();
    if (!device) {
      throw new Error("This phone was removed.");
    }
    const level = levelOf(method, paramsText);
    if (level > device.maxLevel) {
      throw new Error(
        device.maxLevel === 0
          ? "This phone may only read: change that in Settings > Remote on the computer."
          : "This phone may not do that: change it in Settings > Remote on the computer.",
      );
    }
    if (level === 0) {
      return;
    }
    if (!auth || !Number.isSafeInteger(auth.n) || auth.n <= this.last || typeof auth.sp !== "string") {
      throw new Error("The request was not signed.");
    }
    const hash = await requestDigest(paramsText);
    const message = requestMessage(this.sessionId, auth.n, method, hash);
    let signature: Bytes;
    try {
      signature = fromB64u(auth.sp);
    } catch {
      throw new Error("The request was not signed.");
    }
    if (signature.length !== SIZES.dsaSignature || !dsaVerify(device.pq, message, signature, CTX_REQUEST)) {
      throw new Error("The request's signature is not valid.");
    }
    if (level === 2 && (!this.sessionVerified || auth.ad !== undefined)) {
      if (typeof auth.ad !== "string" || typeof auth.cd !== "string" || typeof auth.se !== "string") {
        throw new Error("This needs the person's face or fingerprint on the phone.");
      }
      try {
        const verified = await verifyAssertion({
          spki: device.es,
          challenge: await sha256(message),
          assertion: { authData: fromB64u(auth.ad), clientData: fromB64u(auth.cd), signature: fromB64u(auth.se) },
          origins: this.origins,
          minCounter: device.signCount,
        });
        if (verified.counter > 0) {
          this.onSignCount?.(verified.counter);
        }
      } catch (error) {
        throw new Error(error instanceof Error ? error.message : "The confirmation on the phone is not valid.");
      }
    }
    // Only a request that proved itself uses up a number.
    this.last = auth.n;
  }
}

