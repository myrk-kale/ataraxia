import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startServer } from "./server";

// Rooms outlive a run in the local state, so each run uses names of its own.
const RUN = Math.random().toString(36).slice(2, 8);

let server: Awaited<ReturnType<typeof startServer>>;
beforeAll(async () => {
  server = await startServer(8799);
});
afterAll(() => server?.stop());

const wsUrl = (room: string) => `${server.url.replace("http", "ws")}/signal/${room}`;
const TOKEN = "t".repeat(24);

type Seen = { messages: Record<string, unknown>[]; closed: Promise<number>; ws: WebSocket };

function connect(room: string, join: Record<string, unknown> | null): Promise<Seen> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl(room));
    const messages: Record<string, unknown>[] = [];
    let onClose!: (code: number) => void;
    const closed = new Promise<number>((done) => (onClose = done));
    ws.onmessage = (event) => messages.push(JSON.parse(String(event.data)));
    ws.onclose = (event) => onClose(event.code);
    ws.onerror = () => reject(new Error("socket error"));
    ws.onopen = () => {
      if (join) {
        ws.send(JSON.stringify(join));
      }
      resolve({ messages, closed, ws });
    };
  });
}

async function until(check: () => boolean, what = "condition") {
  for (let index = 0; index < 100; index++) {
    if (check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe("the signaling server", () => {
  it("answers a health check and refuses a bad room name", async () => {
    expect((await fetch(`${server.url}/health`)).status).toBe(200);
    expect((await fetch(`${server.url}/signal/x`)).status).toBe(400);
  });

  it("puts a host and a peer in touch and relays between them", async () => {
    const room = `room-relay-0001-${RUN}`;
    const host = await connect(room, { t: "join", role: "host", token: TOKEN });
    await until(() => host.messages.length >= 1, "host joined");
    expect(host.messages[0]).toMatchObject({ t: "joined", role: "host", host: true });

    const peer = await connect(room, { t: "join", role: "peer" });
    await until(() => peer.messages.length >= 1, "peer joined");
    const joined = peer.messages[0]!;
    expect(joined).toMatchObject({ t: "joined", role: "peer", host: true });
    const id = joined.peer as string;
    await until(() => host.messages.some((m) => m.t === "peer"), "host told of the peer");
    expect(host.messages.find((m) => m.t === "peer")).toMatchObject({ id, online: true });

    peer.ws.send(JSON.stringify({ t: "msg", d: "aGVsbG8" }));
    await until(() => host.messages.some((m) => m.t === "msg"), "peer to host");
    expect(host.messages.find((m) => m.t === "msg")).toEqual({ t: "msg", from: id, d: "aGVsbG8" });

    host.ws.send(JSON.stringify({ t: "msg", to: id, d: "d29ybGQ" }));
    await until(() => peer.messages.some((m) => m.t === "msg"), "host to peer");
    expect(peer.messages.find((m) => m.t === "msg")).toEqual({ t: "msg", d: "d29ybGQ" });

    // A host message that names nobody goes nowhere.
    host.ws.send(JSON.stringify({ t: "msg", d: "bm9ib2R5" }));
    host.ws.send(JSON.stringify({ t: "msg", to: "nobody", d: "bm9ib2R5" }));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(peer.messages.filter((m) => m.t === "msg")).toHaveLength(1);

    host.ws.close();
    await until(() => peer.messages.some((m) => m.t === "host" && m.online === false), "host offline");
    peer.ws.close();
  });

  it("tells a peer who arrives first when the host comes", async () => {
    const room = `room-early-0002-${RUN}`;
    const peer = await connect(room, { t: "join", role: "peer" });
    await until(() => peer.messages.length >= 1);
    expect(peer.messages[0]).toMatchObject({ host: false });
    const host = await connect(room, { t: "join", role: "host", token: TOKEN });
    await until(() => peer.messages.some((m) => m.t === "host" && m.online === true), "host online");
    await until(() => host.messages.some((m) => m.t === "peer"), "peer listed");
    host.ws.close();
    peer.ws.close();
  });

  it("keeps the host role for the token that claimed it", async () => {
    const room = `room-claim-0003-${RUN}`;
    const owner = await connect(room, { t: "join", role: "host", token: TOKEN });
    await until(() => owner.messages.length >= 1);
    const thief = await connect(room, { t: "join", role: "host", token: "x".repeat(24) });
    expect(await thief.closed).toBe(4401);
    // The owner is untouched.
    expect(owner.ws.readyState).toBe(WebSocket.OPEN);
    // The owner coming back with its token replaces its older socket.
    const again = await connect(room, { t: "join", role: "host", token: TOKEN });
    expect(await owner.closed).toBe(4000);
    await until(() => again.messages.length >= 1);
    again.ws.close();
  });

  it("refuses a host with no token and a peer past the limit", async () => {
    const bare = await connect(`room-bare-0004-${RUN}`, { t: "join", role: "host" });
    expect(await bare.closed).toBe(4401);
    const room = `room-full-0005-${RUN}`;
    const peers = await Promise.all(Array.from({ length: 8 }, () => connect(room, { t: "join", role: "peer" })));
    await until(() => peers.every((peer) => peer.messages.length >= 1));
    const ninth = await connect(room, { t: "join", role: "peer" });
    expect(await ninth.closed).toBe(4408);
    peers.forEach((peer) => peer.ws.close());
  });

  it("closes a socket that sends too much", async () => {
    const peer = await connect(`room-big-00006-${RUN}`, { t: "join", role: "peer" });
    peer.ws.send(JSON.stringify({ t: "msg", d: "A".repeat(70_000) }));
    expect(await peer.closed).toBe(4413);
  });

  it("hands out ICE servers only for a room a computer has claimed", async () => {
    const room = `room-turn-0007-${RUN}`;
    expect((await fetch(`${server.url}/turn?room=${room}`)).status).toBe(404);
    const host = await connect(room, { t: "join", role: "host", token: TOKEN });
    await until(() => host.messages.length >= 1);
    const response = await fetch(`${server.url}/turn?room=${room}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
    const body = (await response.json()) as { iceServers: { urls: string }[] };
    expect(body.iceServers[0]!.urls).toContain("stun:");

    const allowed = await fetch(`${server.url}/turn?room=${room}`, {
      headers: { Origin: "https://remote.useataraxia.com" },
    });
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("access-control-allow-origin")).toBe("https://remote.useataraxia.com");
    expect(allowed.headers.get("vary")).toBe("Origin");

    const denied = await fetch(`${server.url}/turn?room=${room}`, {
      headers: { Origin: "https://evil.example" },
    });
    expect(denied.status).toBe(403);
    host.ws.close();
  });
});
