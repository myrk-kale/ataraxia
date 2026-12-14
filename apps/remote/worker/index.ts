/**
 * The signaling server of Ataraxia's remote mode, and the front door of its PWA.
 *
 *   /signal/<room>   a WebSocket into the room's Durable Object (see room.ts)
 *   /turn?room=…     ICE servers: Cloudflare's STUN, plus a TURN relay when keys are configured
 *   /health          for a monitor
 *
 * Everything else is the PWA, served from the assets without waking this Worker.
 */

import { Room, type Env } from "./room";

export { Room };

const ROOM_NAME = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * Who may open a connection from a browser: the app's own page, the desktop app's window, and a
 * development server. A page of anyone else's gets nothing, so a stranger's website cannot use a
 * visitor's browser to knock on rooms. Clients that are not browsers send no origin.
 */
const ORIGINS = new Set([
  "https://remote.useataraxia.com",
  "tauri://localhost",
  "http://tauri.localhost",
  "https://tauri.localhost",
]);

function allowedOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (origin === null || ORIGINS.has(origin)) {
    return true;
  }
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}

async function withinLimit(request: Request, env: Env): Promise<boolean> {
  if (!env.LIMITER) {
    return true;
  }
  const key = request.headers.get("cf-connecting-ip") ?? "unknown";
  return (await env.LIMITER.limit({ key })).success;
}
const STUN = { urls: "stun:stun.cloudflare.com:3478" };

const CORS = {
  // The computer's page runs on its own origin (tauri://localhost) and asks for ICE servers.
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, OPTIONS",
  "cache-control": "no-store",
};

async function iceServers(env: Env): Promise<unknown[]> {
  if (!env.TURN_KEY_ID || !env.TURN_KEY_API_TOKEN) {
    return [STUN];
  }
  try {
    const response = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ ttl: 2 * 3600 }),
      },
    );
    if (!response.ok) {
      return [STUN];
    }
    const body = (await response.json()) as { iceServers?: unknown };
    const servers = Array.isArray(body.iceServers) ? body.iceServers : body.iceServers ? [body.iceServers] : [];
    return servers.length > 0 ? servers : [STUN];
  } catch {
    return [STUN];
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      return new Response("ok", { headers: { "cache-control": "no-store" } });
    }

    if (url.pathname.startsWith("/signal/")) {
      if (!allowedOrigin(request)) {
        return new Response("Not allowed.", { status: 403 });
      }
      if (!(await withinLimit(request, env))) {
        return new Response("Slow down.", { status: 429 });
      }
      const room = decodeURIComponent(url.pathname.slice("/signal/".length));
      if (!ROOM_NAME.test(room)) {
        return new Response("Bad room.", { status: 400 });
      }
      const stub = env.ROOMS.get(env.ROOMS.idFromName(room));
      return stub.fetch(request);
    }

    if (url.pathname === "/turn") {
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: CORS });
      }
      const room = url.searchParams.get("room") ?? "";
      if (!ROOM_NAME.test(room)) {
        return new Response("Bad room.", { status: 400, headers: CORS });
      }
      if (!(await withinLimit(request, env))) {
        return new Response("Slow down.", { status: 429, headers: CORS });
      }
      // Credentials cost money: only a room that a computer has claimed gets them.
      const stub = env.ROOMS.get(env.ROOMS.idFromName(room));
      const claimed = (await (await stub.fetch("https://room/exists")).json()) as { claimed: boolean };
      if (!claimed.claimed) {
        return new Response("Unknown room.", { status: 404, headers: CORS });
      }
      return Response.json({ iceServers: await iceServers(env) }, { headers: CORS });
    }

    return new Response("Not found.", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
