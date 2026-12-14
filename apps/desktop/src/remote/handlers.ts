/**
 * What a paired phone may ask of this computer, and nothing else: each request is one of the
 * app's own commands, with its arguments checked, and a phone may only act on a chat it has
 * opened (which the computer checks is one of the developer's chats, not a hidden one).
 */

import { invoke } from "@tauri-apps/api/core";
import type { ChatView, MethodName, Overview, RemoteChat, RemoteItem, RemoteProvider, RemoteUsage } from "@ataraxia/remote-core";

/** What the host keeps for one connected phone. */
export type Connection = {
  /** Chats the phone has open: the only ones it may act on, and the ones whose events it gets. */
  open: Set<string>;
  /** For each open chat, the last event number already in what the phone was sent. */
  synced: Map<string, number>;
};

export type Context = {
  connection: Connection;
  /** The number of the last agent event the app sent. */
  lastSeq: () => number;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ATTACHMENT_ID = /^[A-Za-z0-9._-]{1,128}$/;
const SAFE_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const PROVIDERS: RemoteProvider[] = ["claude", "codex", "opencode", "cursor", "antigravity"];
/** A long conversation is cut to its end: a phone shows the part that matters now. */
const MAX_ITEMS = 200;
const MAX_TOOL_TEXT = 4_000;
const MAX_PROMPT = 100_000;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

type Params = Record<string, unknown>;

function record(value: unknown): Params {
  if (typeof value !== "object" || value === null) {
    throw new Error("The request has no parameters.");
  }
  return value as Params;
}

function uuid(value: unknown, what: string): string {
  if (typeof value !== "string" || !UUID.test(value)) {
    throw new Error(`${what} is not valid.`);
  }
  return value;
}

function cut(text: string | null, max: number): string | null {
  return text !== null && text.length > max ? `${text.slice(0, max)}\n… ${text.length - max} more characters` : text;
}

type AppItem =
  | { kind: "message"; id: string; role: string; text: string; turnId: string | null; images?: { id: string; name: string; mime: string }[] }
  | { kind: "tool"; callId: string; turnId: string; name: string; input: string; output: string | null; status: string };

function lighten(items: AppItem[]): { items: RemoteItem[]; hiddenEarlier: number } {
  const hiddenEarlier = Math.max(0, items.length - MAX_ITEMS);
  const kept = items.slice(hiddenEarlier).map((item): RemoteItem => {
    if (item.kind === "tool") {
      return {
        ...item,
        input: cut(item.input, MAX_TOOL_TEXT) ?? "",
        output: cut(item.output, MAX_TOOL_TEXT),
      } as RemoteItem;
    }
    return item as RemoteItem;
  });
  return { items: kept, hiddenEarlier };
}

type Session = {
  id: string;
  kind?: string;
  title: string;
  provider: RemoteProvider;
  model: string | null;
  agent: string | null;
  workspace_id?: string | null;
  repository_id: string;
  worktree_id: string;
  updated_at: string;
  last_opened_at: string | null;
};

async function chatOf(sessionId: string): Promise<Session> {
  const session = await invoke<Session>("session_get", { sessionId });
  if ((session.kind ?? "chat") !== "chat") {
    throw new Error("That is not one of your chats.");
  }
  return session;
}

function opened(context: Context, params: Params): string {
  const id = uuid(params.sessionId, "The chat");
  if (!context.connection.open.has(id)) {
    throw new Error("Open the chat first.");
  }
  return id;
}

export function createHandler(context: Context) {
  return async (method: string, raw: unknown): Promise<unknown> => {
    switch (method as MethodName) {
      case "overview": {
        const [overview, providers] = await Promise.all([
          invoke<Omit<Overview, "providers">>("remote_overview"),
          invoke<{ kind: RemoteProvider; display_name: string; available: boolean }[]>("agent_list_providers"),
        ]);
        return {
          ...overview,
          providers: providers.map((provider) => ({
            kind: provider.kind,
            name: provider.display_name,
            available: provider.available,
          })),
        } satisfies Overview;
      }

      case "chat.open": {
        const sessionId = uuid(record(raw).sessionId, "The chat");
        const session = await chatOf(sessionId);
        context.connection.open.add(sessionId);
        await invoke("agent_start_session", { sessionId });
        const snapshot = await invoke<{
          items: AppItem[];
          status: ChatView["status"];
          pendingPermission: ChatView["pendingPermission"];
          contextUsage: ChatView["contextUsage"];
        }>("agent_get_snapshot", { sessionId });
        // What the snapshot holds is what the app had sent up to here: the events that follow it
        // are new to the phone.
        context.connection.synced.set(sessionId, context.lastSeq());
        const queue = await invoke<{ items: { id: string; text: string }[] }>("agent_queue", { sessionId });
        const options = await invoke<{ models: { id: string; label: string }[]; efforts: string[] }>("agent_get_options", {
          sessionId,
        }).catch(() => null);
        const { items, hiddenEarlier } = lighten(snapshot.items);
        const chat: RemoteChat = {
          id: session.id,
          title: session.title,
          provider: session.provider,
          status: snapshot.status,
          model: session.model,
          workspaceId: session.workspace_id ?? null,
          repositoryId: session.repository_id,
          worktreeId: session.worktree_id,
          updatedAt: session.updated_at,
          lastOpenedAt: session.last_opened_at,
        };
        return {
          chat,
          items,
          hiddenEarlier,
          status: snapshot.status,
          pendingPermission: snapshot.pendingPermission,
          contextUsage: snapshot.contextUsage ?? null,
          queue: queue.items.map(({ id, text }) => ({ id, text })),
          options: options ? { models: options.models.map(({ id, label }) => ({ id, label })), efforts: options.efforts } : null,
        } satisfies ChatView;
      }

      case "chat.close": {
        const sessionId = uuid(record(raw).sessionId, "The chat");
        context.connection.open.delete(sessionId);
        context.connection.synced.delete(sessionId);
        return null;
      }

      case "chat.create": {
        const params = record(raw);
        const provider = params.provider as RemoteProvider;
        if (!PROVIDERS.includes(provider)) {
          throw new Error("That agent is not available.");
        }
        const title = typeof params.title === "string" ? params.title.slice(0, 120) : null;
        const sessionId = await invoke<string>("remote_create_session", {
          repositoryId: uuid(params.repositoryId, "The project"),
          worktreeId: uuid(params.worktreeId, "The worktree"),
          provider,
          title,
          workspaceId: params.workspaceId == null ? null : uuid(params.workspaceId, "The workspace"),
        });
        return { sessionId };
      }

      case "chat.prompt": {
        const params = record(raw);
        const sessionId = opened(context, params);
        const text = typeof params.text === "string" ? params.text : "";
        if (text.length > MAX_PROMPT) {
          throw new Error("That message is too long.");
        }
        const images = Array.isArray(params.images) ? params.images.slice(0, 4).map(checkedImage) : [];
        await invoke("agent_prompt", { sessionId, text, images });
        return null;
      }

      case "chat.queue": {
        const params = record(raw);
        const sessionId = opened(context, params);
        const text = typeof params.text === "string" ? params.text.slice(0, MAX_PROMPT) : "";
        const queue = await invoke<{ items: { id: string; text: string }[] }>("agent_enqueue", {
          sessionId,
          text,
          images: [],
        });
        return queue.items.map(({ id, text: queued }) => ({ id, text: queued }));
      }

      case "chat.cancel":
        await invoke("agent_cancel", { sessionId: opened(context, record(raw)), turnId: null });
        return null;

      case "chat.permission": {
        const params = record(raw);
        const sessionId = opened(context, params);
        const answers =
          typeof params.answers === "object" && params.answers !== null
            ? Object.fromEntries(
                Object.entries(params.answers as Record<string, unknown>)
                  .filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[0].length <= 500)
                  .slice(0, 20)
                  .map(([k, v]) => [k, v.slice(0, 4_000)]),
              )
            : null;
        const instruction =
          typeof params.instruction === "string" && params.instruction.trim().length > 0
            ? params.instruction.trim().slice(0, 4_000)
            : null;
        await invoke("agent_resolve_permission", {
          sessionId,
          requestId: uuid(params.requestId, "The request"),
          allow: params.allow === true,
          answers,
          remember: params.remember === true,
          instruction,
        });
        return null;
      }

      case "chat.configure": {
        const params = record(raw);
        const sessionId = opened(context, params);
        const session = await chatOf(sessionId);
        await invoke("agent_configure_session", {
          sessionId,
          model: typeof params.model === "string" ? params.model.slice(0, 128) : null,
          effort: typeof params.effort === "string" ? params.effort.slice(0, 128) : null,
          agent: session.agent,
        });
        return null;
      }

      case "usage":
        return invoke<RemoteUsage[]>("agent_usage");

      case "chat.attachment": {
        const params = record(raw);
        const sessionId = opened(context, params);
        if (typeof params.id !== "string" || !ATTACHMENT_ID.test(params.id)) {
          throw new Error("That picture is not valid.");
        }
        return invoke<string>("agent_attachment", { sessionId, id: params.id });
      }

      default:
        throw new Error(`Unknown request: ${method}`);
    }
  };
}

function checkedImage(value: unknown): { name: string; mime: string; data: string } {
  const image = record(value);
  if (
    typeof image.name !== "string" ||
    typeof image.mime !== "string" ||
    typeof image.data !== "string" ||
    !SAFE_IMAGE_MIMES.has(image.mime.toLowerCase()) ||
    image.data.length === 0 ||
    image.data.length > Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 4 ||
    !BASE64_RE.test(image.data)
  ) {
    throw new Error("That picture cannot be sent.");
  }
  return { name: image.name.slice(0, 120), mime: image.mime.toLowerCase(), data: image.data };
}
