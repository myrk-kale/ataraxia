/**
 * A check of the real transport, run by hand in a browser (see docs/remote.md): a computer and a
 * phone in one page, introduced by the running signaling server, over a real WebRTC data channel.
 * Node has no WebRTC, so the automated tests use the relay; this is the other path.
 */

import { HostService, RemoteClient, type ClientRecord, type HostRecord } from "@ataraxia/remote-core";
import { SoftwareAuthenticator } from "@ataraxia/remote-core/testing";

export async function loopback(options: { forceRelay?: boolean } = {}) {
  const server = location.origin.replace(/^http/, "ws");
  let hostRecord: HostRecord | null = null;
  let clientRecord: ClientRecord | null = null;
  const log: string[] = [];
  const rtc = options.forceRelay ? null : undefined;

  const host = new HostService({
    server,
    origin: location.origin,
    store: { load: async () => hostRecord, save: async (record) => void (hostRecord = record) },
    hostName: () => "Loopback computer",
    onState: () => undefined,
    connect: () => async (method, params) => {
      if (method === "chat.attachment") {
        return "x".repeat(300_000);
      }
      return params;
    },
    RTCPeerConnection: rtc as never,
  });
  await host.start();
  await host.startPairing();
  const link = host.state().pairing!.url;

  let status = "";
  const client = new RemoteClient({
    server,
    origin: location.origin,
    authenticator: new SoftwareAuthenticator(),
    store: { load: async () => clientRecord, save: async (record) => void (clientRecord = record) },
    onStatus: (next) => {
      status = next.kind === "connected" ? `connected:${next.transport}` : next.kind;
      log.push(status);
    },
    onEvent: (event) => log.push(`event:${event}`),
    RTCPeerConnection: rtc as never,
  });
  await client.load();
  const pairing = client.pair(link, () => undefined);
  while (!host.state().pairing?.request) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  await host.approvePairing();
  await pairing;
  await client.connect();
  const deadline = Date.now() + 20_000;
  while (!status.startsWith("connected") && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const echoed = await client.request("chat.open", { hello: "webrtc" });
  const big = (await client.request("chat.attachment")) as string;
  host.broadcast("overview", null);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const result = { status, echoed, bigLength: big.length, log };
  client.disconnect();
  host.stop();
  return result;
}
