/**
 * Requests, answers and events as JSON over a sealed channel. Symmetric: either end can ask.
 *
 * A request carries its parameters as a string (`ps`), exactly the bytes a phone signs when the
 * request needs a signature (see `auth.ts`), so what was checked is what runs.
 */

import { text, utf8 } from "./bytes";
import type { Auth } from "./auth";

type Wire =
  | { i: number; m: string; ps: string; a?: Auth }
  | { i: number; ok: true; r?: unknown }
  | { i: number; ok: false; e: string }
  | { ev: string; d?: unknown };

export type RpcHandler = (method: string, params: unknown) => Promise<unknown> | unknown;

export class RpcError extends Error {}

export type RpcOptions = {
  transmit: (message: Uint8Array) => void;
  handle: RpcHandler;
  onEvent: (event: string, data: unknown) => void;
  /** The phone: the proof a request needs, made before the request goes out. */
  prove?: (method: string, paramsText: string) => Promise<Auth | undefined>;
  /** The computer: runs before a request is handled; rejects to refuse it. */
  check?: (method: string, paramsText: string, auth: Auth | undefined) => Promise<void>;
  timeoutMs?: number;
};

export class Rpc {
  private next = 1;
  private waiting = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  /** Requests leave one at a time, in the order they were made: their proofs are numbered in that order. */
  private outgoing: Promise<unknown> = Promise.resolve();

  constructor(private readonly o: RpcOptions) {}

  request<T = unknown>(method: string, params?: unknown, timeoutMs = this.o.timeoutMs ?? 30_000): Promise<T> {
    const id = this.next++;
    const paramsText = JSON.stringify(params ?? null);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new RpcError(`${method} timed out`));
      }, timeoutMs);
      this.waiting.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      const send = this.outgoing.then(async () => {
        if (!this.waiting.has(id)) {
          return;
        }
        const auth = this.o.prove ? await this.o.prove(method, paramsText) : undefined;
        if (!this.waiting.has(id)) {
          return;
        }
        const wire: Wire = auth ? { i: id, m: method, ps: paramsText, a: auth } : { i: id, m: method, ps: paramsText };
        this.o.transmit(utf8(JSON.stringify(wire)));
      });
      this.outgoing = send.catch(() => undefined);
      send.catch((error: unknown) => {
        const entry = this.waiting.get(id);
        if (entry) {
          this.waiting.delete(id);
          clearTimeout(entry.timer);
          entry.reject(error instanceof Error ? error : new RpcError(String(error)));
        }
      });
    });
  }

  emit(event: string, data?: unknown): void {
    this.o.transmit(utf8(JSON.stringify({ ev: event, d: data } satisfies Wire)));
  }

  /** Fails every request still waiting (the connection went away). */
  abort(reason: string): void {
    for (const [id, entry] of this.waiting) {
      clearTimeout(entry.timer);
      entry.reject(new RpcError(reason));
      this.waiting.delete(id);
    }
  }

  async receive(bytes: Uint8Array): Promise<void> {
    let message: Wire;
    try {
      message = JSON.parse(text(bytes));
    } catch {
      return;
    }
    if (typeof message !== "object" || message === null) {
      return;
    }
    if ("ev" in message) {
      if (typeof message.ev === "string") {
        this.o.onEvent(message.ev, message.d);
      }
      return;
    }
    if ("m" in message && typeof message.m === "string" && typeof message.i === "number") {
      const id = message.i;
      const reply = (wire: Wire) => this.o.transmit(utf8(JSON.stringify(wire)));
      try {
        if (typeof message.ps !== "string") {
          throw new Error("The request has no parameters.");
        }
        if (this.o.check) {
          await this.o.check(message.m, message.ps, message.a);
        }
        const result = await this.o.handle(message.m, JSON.parse(message.ps));
        reply({ i: id, ok: true, r: result ?? null });
      } catch (error) {
        reply({ i: id, ok: false, e: error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    if ("ok" in message && typeof message.i === "number") {
      const entry = this.waiting.get(message.i);
      if (!entry) {
        return;
      }
      this.waiting.delete(message.i);
      clearTimeout(entry.timer);
      if (message.ok) {
        entry.resolve(message.r);
      } else {
        entry.reject(new RpcError(message.e));
      }
    }
  }
}
