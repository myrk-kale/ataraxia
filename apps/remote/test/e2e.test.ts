/**
 * The whole of remote mode over a real signaling server (wrangler dev), with the data channel left
 * out (Node has no WebRTC): a phone pairs, is approved, connects, asks, and is told things, all
 * through the relay. The phone's passkey is a software stand-in that makes real WebAuthn data, so
 * the computer's checks run as they do against a phone. The WebRTC path is exercised in a
 * browser; see docs/remote.md.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  HostService,
  RemoteClient,
  generatePairingLink,
  pairingUrl,
  type ClientRecord,
  type ClientStatus,
  type HostRecord,
  type HostState,
} from "@ataraxia/remote-core";
import { SoftwareAuthenticator, type SoftwareOptions } from "@ataraxia/remote-core/testing";
import { startServer } from "./server";

const ORIGIN = "https://remote.test";

let server: Awaited<ReturnType<typeof startServer>>;
beforeAll(async () => {
  // `E2E_SERVER=https://remote.useataraxia.com` runs the same checks against a deployed server.
  server = process.env.E2E_SERVER ? { url: process.env.E2E_SERVER, stop: () => undefined } : await startServer(8798);
});
afterAll(() => server?.stop());

async function until(check: () => boolean, what: string, ms = 8_000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function makeHost(saved: HostRecord | null = null) {
  let record: HostRecord | null = saved;
  let state!: HostState;
  const calls: string[] = [];
  const host = new HostService({
    server: server.url.replace("http", "ws"),
    origin: ORIGIN,
    store: { load: async () => record, save: async (next) => void (record = next) },
    hostName: () => "Studio Mac",
    onState: (next) => (state = next),
    connect: (device) => (method, params) => {
      calls.push(`${device.name}:${method}`);
      if (method === "chat.open") {
        return params;
      }
      if (method === "chat.close") {
        throw new Error("nope");
      }
      if (method === "chat.attachment") {
        return "x".repeat(200_000);
      }
      if (method === "chat.prompt" || method === "chat.permission") {
        return { ran: method };
      }
      throw new Error(`unknown method ${method}`);
    },
    RTCPeerConnection: null,
  });
  return { host, calls, state: () => state, saved: () => record };
}

/** A phone whose network never gives a direct link (mobile data behind a carrier NAT): it offers one and hears nothing. */
class DeafPeer {
  localDescription = { sdp: "offer" };
  onicecandidate: unknown = null;
  ondatachannel: unknown = null;
  onconnectionstatechange: unknown = null;
  connectionState = "new";
  createDataChannel() {
    return { close() {}, send() {} };
  }
  async createOffer() {
    return { sdp: "offer", type: "offer" };
  }
  async setLocalDescription() {}
  close() {}
}

function makePhone(options: SoftwareOptions = {}, events: [string, unknown][] = [], rtc: unknown = null) {
  let saved: ClientRecord | null = null;
  let status!: ClientStatus;
  const authenticator = new SoftwareAuthenticator(options);
  const client = new RemoteClient({
    server: server.url.replace("http", "ws"),
    origin: ORIGIN,
    authenticator,
    store: { load: async () => saved, save: async (record) => void (saved = record) },
    onStatus: (next) => (status = next),
    onEvent: (event, data) => events.push([event, data]),
    RTCPeerConnection: rtc as never,
  });
  return { client, authenticator, status: () => status };
}

async function pairPhone(pc: ReturnType<typeof makeHost>, phone: ReturnType<typeof makePhone>, name: string) {
  const link = pc.state().pairing!.url;
  await phone.client.load();
  await phone.client.setDeviceName(name);
  let sas = "";
  const pairing = phone.client.pair(link, (progress) => {
    if (progress.step === "approval") {
      sas = progress.sas;
    }
  });
  await until(() => pc.state().pairing?.request != null && sas !== "", "the pairing request on both sides");
  return { pairing, sas: () => sas };
}

describe("remote mode, end to end", () => {
  it("starts again from scratch when what an earlier build saved is not usable", async () => {
    const legacy = { identity: { privateKey: {}, spki: new Uint8Array(1) }, room: "h-old", token: "old", devices: [{ fp: "x" }] } as unknown as HostRecord;
    const pc = makeHost(legacy);
    await pc.host.start();
    await until(() => pc.state().signaling === "open", "the computer to reach the server");
    expect(pc.state().devices).toEqual([]);
    expect(pc.saved()).not.toBe(legacy);
    pc.host.stop();
  });

  it("pairs a phone, serves it over the relay, proves its requests, and lets the computer revoke it", async () => {
    const pc = makeHost();
    await pc.host.start();
    await until(() => pc.state().signaling === "open", "the computer to reach the server");

    await pc.host.startPairing();
    expect(pc.state().pairing!.url).toMatch(/^https:\/\/remote\.test\/#v=1&s=[\w-]{43}&h=[\w-]{43}$/);

    const events: [string, unknown][] = [];
    const phone = makePhone({}, events);
    const { pairing, sas } = await pairPhone(pc, phone, "Pixel 9");
    expect(pc.state().pairing!.request).toEqual({ name: "Pixel 9", sas: sas(), hardwareVault: true, syncedPasskey: false });
    await pc.host.approvePairing();
    const paired = await pairing;
    expect(paired.name).toBe("Studio Mac");
    expect(pc.state().pairing).toBeNull();
    expect(pc.state().devices.map((device) => device.name)).toEqual(["Pixel 9"]);

    await phone.client.connect();
    await until(() => phone.status().kind === "connected", "the session", 12_000);
    expect(phone.status()).toEqual({ kind: "connected", transport: "relay" });
    await until(() => pc.state().connections.length === 1, "the computer to see the session");

    // Reading needs nothing; writing is signed; decisions reuse the verified session.
    const before = phone.authenticator.counter;
    expect(await phone.client.request("chat.open", { hello: "world" })).toEqual({ hello: "world" });
    await expect(phone.client.request("chat.close")).rejects.toThrow("nope");
    expect(((await phone.client.request("chat.attachment")) as string).length).toBe(200_000);
    expect(await phone.client.request("ping")).toBe("pong");
    expect(phone.authenticator.counter).toBe(before);
    expect(await phone.client.request("chat.prompt", { text: "hi" })).toEqual({ ran: "chat.prompt" });
    expect(phone.authenticator.counter).toBe(before);
    expect(await phone.client.request("chat.permission", { allow: true })).toEqual({ ran: "chat.permission" });
    expect(phone.authenticator.counter).toBe(before);
    expect(pc.calls).toContain("Pixel 9:chat.permission");

    pc.host.broadcast("overview", { changed: true });
    await until(() => events.length === 1, "an event");
    expect(events[0]).toEqual(["overview", { changed: true }]);

    // The computer removes the device: the session ends and the phone is told it is unknown.
    await pc.host.revoke(pc.state().devices[0]!.id);
    await until(() => phone.status().kind !== "connected", "the session to end");
    await until(() => phone.status().kind === "unpaired", "the phone to learn it was removed", 15_000);
    phone.client.disconnect();
    pc.host.stop();
  });

  it("holds a phone to the ceiling the computer's person set, and takes the change at once", async () => {
    const pc = makeHost();
    await pc.host.start();
    await pc.host.startPairing();
    const phone = makePhone();
    const { pairing } = await pairPhone(pc, phone, "Pixel");
    await pc.host.approvePairing(1);
    await pairing;
    await phone.client.connect();
    await until(() => phone.status().kind === "connected", "the session", 12_000);
    expect(await phone.client.request("chat.prompt", { text: "hi" })).toEqual({ ran: "chat.prompt" });
    await expect(phone.client.request("chat.permission", { allow: true })).rejects.toThrow(/may not do that/);
    await pc.host.setLevel(pc.state().devices[0]!.id, 0);
    await expect(phone.client.request("chat.prompt", { text: "hi" })).rejects.toThrow(/only read/);
    expect(await phone.client.request("chat.open", { fine: true })).toEqual({ fine: true });
    phone.client.disconnect();
    pc.host.stop();
  });

  it("does not pair a phone that had a link for another computer", async () => {
    const pc = makeHost();
    await pc.host.start();
    await pc.host.startPairing();
    const phone = makePhone();
    await phone.client.load();
    const stranger = pairingUrl(ORIGIN, generatePairingLink(new Uint8Array(32)));
    await expect(phone.client.pair(stranger, () => undefined)).rejects.toThrow(/No computer is waiting/);
    expect(pc.state().devices).toEqual([]);
    pc.host.stop();
  });

  it("tells the phone when the person says no, and burns the link", async () => {
    const pc = makeHost();
    await pc.host.start();
    await pc.host.startPairing();
    const phone = makePhone();
    const { pairing } = await pairPhone(pc, phone, "Pixel");
    pc.host.denyPairing();
    await expect(pairing).rejects.toThrow(/declined/);
    expect(pc.state().pairing).toBeNull();
    expect(pc.state().devices).toEqual([]);
    pc.host.stop();
  });

  it("refuses a phone whose passkey is for another page, and burns the link", async () => {
    const pc = makeHost();
    await pc.host.start();
    await pc.host.startPairing();
    const phone = makePhone();
    phone.authenticator.overrideOrigin = "https://evil.example";
    await phone.client.load();
    await expect(phone.client.pair(pc.state().pairing!.url, () => undefined)).rejects.toThrow(/did not accept/);
    expect(pc.state().devices).toEqual([]);
    expect(pc.state().pairing).toBeNull();
    pc.host.stop();
  });

  it("asks a phone that locked itself for its person, and connects after the tap", async () => {
    const pc = makeHost();
    await pc.host.start();
    await pc.host.startPairing();
    const phone = makePhone();
    const { pairing } = await pairPhone(pc, phone, "Pixel");
    await pc.host.approvePairing();
    await pairing;
    await phone.client.connect();
    await until(() => phone.status().kind === "connected", "the first session", 12_000);
    phone.client.disconnect();
    phone.client.lock();
    await phone.client.connect(false);
    await until(() => phone.status().kind === "locked", "the phone to ask for its person");
    const before = phone.authenticator.counter;
    await phone.client.connect(true);
    await until(() => phone.status().kind === "connected", "the session after the tap", 12_000);
    expect(phone.authenticator.counter).toBe(before + 1);
    phone.client.disconnect();
    pc.host.stop();
  });

  it("reconnects by itself when the computer comes back", async () => {
    const pc = makeHost();
    await pc.host.start();
    await pc.host.startPairing();
    const phone = makePhone();
    const { pairing } = await pairPhone(pc, phone, "Pixel");
    await pc.host.approvePairing();
    await pairing;

    await phone.client.connect();
    await until(() => phone.status().kind === "connected", "the first session", 12_000);
    pc.host.stop();
    await until(() => phone.status().kind !== "connected", "the phone to notice");

    // The same computer, started again from what it saved.
    const again = makeHost(pc.saved());
    await again.host.start();
    await until(() => phone.status().kind === "connected", "the phone to come back", 30_000);
    expect(await phone.client.request("chat.open", { again: true })).toEqual({ again: true });
    phone.client.disconnect();
    again.host.stop();
  });

  it("while the page is away a lost connection is only a pause, and coming back reconnects at once", async () => {
    const pc = makeHost();
    await pc.host.start();
    await pc.host.startPairing();
    const seen: string[] = [];
    const phone = makePhone();
    const { client } = phone;
    const { pairing } = await pairPhone(pc, phone, "Pixel");
    await pc.host.approvePairing();
    await pairing;

    await client.connect();
    await until(() => phone.status().kind === "connected", "the first session", 12_000);
    const watch = setInterval(() => seen.push(phone.status().kind), 5);
    client.away();
    pc.host.stop();
    await until(() => phone.status().kind !== "connected", "the phone to notice");
    // The computer is back while the page is still away.
    const again = makeHost(pc.saved());
    await again.host.start();
    client.back();
    await until(() => phone.status().kind === "connected", "the phone to come back", 30_000);
    clearInterval(watch);
    expect(seen).not.toContain("offline");
    client.disconnect();
    again.host.stop();
  });

  it("comes back from another app by the relay at once, not after the wait for a direct link", async () => {
    const pc = makeHost();
    await pc.host.start();
    await pc.host.startPairing();
    const phone = makePhone({}, [], DeafPeer);
    const { pairing } = await pairPhone(pc, phone, "Pixel");
    await pc.host.approvePairing();
    await pairing;

    await phone.client.connect();
    // The first connection waits the usual eight seconds for a direct link, then takes the relay.
    await until(() => phone.status().kind === "connected", "the first session", 20_000);
    phone.client.away();
    await new Promise((resolve) => setTimeout(resolve, 10_100));
    pc.host.stop();
    // While the page is away its link is lost, as a browser does to a page in the background.
    await until(() => phone.status().kind !== "connected", "the phone to notice");
    const again = makeHost(pc.saved());
    await again.host.start();
    const back = Date.now();
    phone.client.back();
    await until(() => phone.status().kind === "connected", "the phone to come back", 30_000);
    const took = Date.now() - back;
    // A phone that had to use the relay asks for it straight away: no direct-link wait, no wait on the retry timer.
    expect(took).toBeLessThan(2_000);
    phone.client.disconnect();
    again.host.stop();
  }, 60_000);
});
