/**
 * What a paired phone may ask of this computer, and nothing else: each request is one of the
 * app's own commands, with its arguments checked, and a phone may only act on a chat it has
 * opened (which the computer checks is one of the developer's chats, not a hidden one).
 */

import { invoke } from "@tauri-apps/api/core";
import type {
  ChatView,
  MethodName,
  Overview,
  RemoteBranchList,
  RemoteChat,
  RemoteChatMode,
  RemoteComposerResource,
  RemoteItem,
  RemoteMentionChat,
  RemoteMentionPath,
  RemoteProfile,
  RemoteProvider,
  RemotePushStatus,
  RemoteQueueState,
  RemoteSharedFile,
  RemoteUsage,
} from "@ataraxia/remote-core";
import type { PlanRun } from "../lib/planExecute";
import type { MultitaskState, RosterEntry, WorkbenchView } from "../lib/workbench";
import { sendTestPush } from "./push";

/** What the host keeps for one connected phone. */
export type Connection = {
  /** Chats the phone has open: the only ones it may act on, and the ones whose events it gets. */
  open: Set<string>;
  /** For each open chat, the last event number already in what the phone was sent. */
  synced: Map<string, number>;
};

export type Context = {
  connection: Connection;
  /** The paired device making these requests, used to scope push subscriptions. */
  deviceId?: string;
  /** The number of the last agent event the app sent. */
  lastSeq: () => number;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHARE_ID = /^[0-9a-f]{64}$/i;
const ATTACHMENT_ID = /^[A-Za-z0-9._-]{1,128}$/;
const SAFE_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const PROVIDERS: RemoteProvider[] = ["claude", "codex", "opencode", "cursor", "antigravity"];
/** A long conversation is cut to its end: a phone shows the part that matters now. */
const MAX_ITEMS = 200;
const MAX_TOOL_TEXT = 4_000;
const MAX_PROMPT = 100_000;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
/** The newest messages of a crew: what its log on a phone shows. */
const MAX_CREW_ENTRIES = 100;
const MODES: RemoteChatMode[] = ["chat", "plan_execute", "multitask"];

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
  effort?: string | null;
  profile?: string | null;
  agent: string | null;
  workspace_id?: string | null;
  repository_id: string;
  worktree_id: string;
  updated_at: string;
  last_opened_at: string | null;
};

type RawBranchList = {
  branches: { name: string; current: boolean; worktree_id: string | null }[];
  remotes: string[];
};

type RawWorkspaceSnapshot = {
  selected_worktree_id: string | null;
  worktrees: { id: string; branch: string | null }[];
};

type RawQueue = {
  items: { id: string; text: string; images?: string[] }[];
  paused?: boolean;
  reason?: string | null;
  revision?: number;
};

function mapQueue(raw: RawQueue | null | undefined): RemoteQueueState {
  const items = Array.isArray(raw?.items)
    ? raw.items.map(({ id, text, images }) => ({
        id,
        text,
        ...(Array.isArray(images) && images.length > 0 ? { images } : {}),
      }))
    : [];
  return {
    items,
    paused: raw?.paused === true,
    reason: typeof raw?.reason === "string" ? raw.reason : null,
    ...(typeof raw?.revision === "number" ? { revision: raw.revision } : {}),
  };
}

function queueItemId(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 128) {
    throw new Error("That queued message is not valid.");
  }
  return value;
}

function mapBranches(list: RawBranchList): RemoteBranchList {
  return {
    branches: list.branches.map((branch) => ({
      name: branch.name,
      current: branch.current,
      worktreeId: branch.worktree_id,
    })),
    remotes: list.remotes,
  };
}

function selectedWorktreeResult(snapshot: RawWorkspaceSnapshot, fallbackId: string): { worktreeId: string; branch: string | null } {
  const id = snapshot.selected_worktree_id ?? fallbackId;
  const found = snapshot.worktrees.find((item) => item.id === id);
  return { worktreeId: found?.id ?? id, branch: found?.branch ?? null };
}

function gitRefName(value: unknown, what: string): string {
  if (typeof value !== "string") {
    throw new Error(`${what} is not valid.`);
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 200 || /[\0\r\n]/.test(trimmed)) {
    throw new Error(`${what} is not valid.`);
  }
  return trimmed;
}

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

function planRef(value: unknown, what: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 1_000 || value.includes("\0")) {
    throw new Error(`${what} is not valid.`);
  }
  return value;
}

async function work(sessionId: string) {
  const [runs, multitask] = await Promise.all([
    invoke<PlanRun[]>("plan_execute_list", { sessionId }),
    invoke<MultitaskState | null>("multitask_state", { sessionId }),
  ]);
  let crew: WorkbenchView["crew"] = null;
  if (multitask?.role === "manager") {
    const workspaceId = (await chatOf(sessionId)).workspace_id;
    if (workspaceId) {
      const view = await invoke<WorkbenchView>("workbench_view", { workspaceId, sessionId, crewId: multitask.crewId });
      crew = view.crew ? { ...view.crew, entries: view.crew.entries.slice(-MAX_CREW_ENTRIES) } : null;
    }
  }
  return { runs, multitask, crew };
}

/** The same steps the desktop's mode picker takes. */
async function setMode(sessionId: string, mode: RemoteChatMode, cleanup: boolean): Promise<void> {
  const [runs, multitask] = await Promise.all([
    invoke<PlanRun[]>("plan_execute_list", { sessionId }),
    invoke<MultitaskState | null>("multitask_state", { sessionId }),
  ]);
  if (multitask?.role === "worker") {
    throw new Error("A worker of a run: the manager sets its mode.");
  }
  const planning = runs.some((run) => run.phase !== "ended");
  if (mode === "plan_execute") {
    if (multitask) {
      throw new Error("End the active Multitask run before switching to Plan & Execute.");
    }
    await invoke("plan_execute_start", { sessionId });
    return;
  }
  if (planning) {
    await invoke("plan_execute_end", { sessionId });
  }
  if (mode === "multitask") {
    await invoke("multitask_start", { sessionId, goal: null });
  } else if (multitask) {
    await invoke("multitask_end", { sessionId, cleanup });
  }
}

export function createHandler(context: Context) {
  return async (method: string, raw: unknown): Promise<unknown> => {
    switch (method as MethodName) {
      case "overview": {
        const [overview, providers, profiles] = await Promise.all([
          invoke<Omit<Overview, "providers" | "profiles">>("remote_overview"),
          invoke<{ kind: RemoteProvider; display_name: string; available: boolean }[]>("agent_list_providers"),
          invoke<{ profiles: (RemoteProfile & { command?: string })[] }>("profiles_list").catch(() => null),
        ]);
        // The phone lists the chats the developer opens, so a Multitask run is its manager alone: its workers
        // are left out, and a worker waiting for approval shows on the manager.
        const roster = (
          await Promise.all(
            overview.workspaces.map((workspace) =>
              invoke<RosterEntry[]>("multitask_roster", { workspaceId: workspace.id }).catch(() => [] as RosterEntry[]),
            ),
          )
        ).flat();
        const workers = new Set(roster.filter((entry) => entry.role === "worker").map((entry) => entry.sessionId));
        const inRun = new Set(roster.map((entry) => entry.sessionId));
        const waiting = new Set(
          roster
            .filter((entry) => entry.role === "worker" && overview.chats.some((chat) => chat.id === entry.sessionId && chat.status === "waiting-permission"))
            .map((entry) => entry.manager),
        );
        return {
          ...overview,
          chats: overview.chats
            .filter((chat) => !workers.has(chat.id))
            .map((chat) => ({
              ...chat,
              ...(waiting.has(chat.id) ? { status: "waiting-permission" as const } : {}),
              ...(inRun.has(chat.id) ? { multitask: true } : {}),
            })),
          profiles: (profiles?.profiles ?? []).map(({ id, provider, name, color }) => ({ id, provider, name, color })),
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
        const rawQueue = await invoke<RawQueue>("agent_queue", { sessionId });
        const queueState = mapQueue(rawQueue);
        const [liveOptions, providers] = await Promise.all([
          invoke<{
            models: { id: string; label: string; efforts?: string[] }[];
            default_model?: string | null;
            efforts: string[];
          }>("agent_get_options", { sessionId }).catch(() => null),
          invoke<
            {
              kind: RemoteProvider;
              settings?: {
                configurable?: boolean;
                models?: { id: string; label: string; efforts?: string[] }[];
                efforts?: string[];
              };
            }[]
          >("agent_list_providers").catch(() => null),
        ]);
        const providerSettings = Array.isArray(providers)
          ? providers.find((item) => item.kind === session.provider)?.settings
          : undefined;
        const modelsSource =
          liveOptions && liveOptions.models.length > 0
            ? liveOptions.models
            : providerSettings?.configurable === false
              ? []
              : (providerSettings?.models ?? []);
        const effortsSource =
          liveOptions && liveOptions.efforts.length > 0
            ? liveOptions.efforts
            : providerSettings?.configurable === false
              ? []
              : (providerSettings?.efforts ?? []);
        const options: ChatView["options"] =
          liveOptions || modelsSource.length > 0 || effortsSource.length > 0
            ? {
                models: modelsSource.map(({ id, label, efforts }) =>
                  efforts && efforts.length > 0 ? { id, label, efforts } : { id, label },
                ),
                defaultModel: liveOptions?.default_model ?? null,
                efforts: effortsSource,
              }
            : null;
        const multitask = await invoke<unknown | null>("multitask_state", { sessionId }).catch(() => null);
        const { items, hiddenEarlier } = lighten(snapshot.items);
        const chat: RemoteChat = {
          id: session.id,
          title: session.title,
          provider: session.provider,
          status: snapshot.status,
          model: session.model,
          effort: session.effort ?? null,
          profile: session.profile ?? null,
          workspaceId: session.workspace_id ?? null,
          repositoryId: session.repository_id,
          worktreeId: session.worktree_id,
          updatedAt: session.updated_at,
          lastOpenedAt: session.last_opened_at,
          ...(multitask ? { multitask: true } : {}),
        };
        return {
          chat,
          items,
          hiddenEarlier,
          status: snapshot.status,
          pendingPermission: snapshot.pendingPermission,
          contextUsage: snapshot.contextUsage ?? null,
          queue: queueState.items,
          queueState,
          options,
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
        const images = Array.isArray(params.images) ? params.images.slice(0, 4).map(checkedImage) : [];
        const queue = await invoke<RawQueue>("agent_enqueue", {
          sessionId,
          text,
          images,
        });
        return mapQueue(queue);
      }

      case "chat.queueRemove": {
        const params = record(raw);
        const sessionId = opened(context, params);
        const queue = await invoke<RawQueue>("agent_queue_remove", {
          sessionId,
          id: queueItemId(params.id),
        });
        return mapQueue(queue);
      }

      case "chat.queueMove": {
        const params = record(raw);
        const sessionId = opened(context, params);
        const to = params.to;
        if (typeof to !== "number" || !Number.isInteger(to) || to < 0 || to > 1000) {
          throw new Error("That queue position is not valid.");
        }
        const queue = await invoke<RawQueue>("agent_queue_move", {
          sessionId,
          id: queueItemId(params.id),
          to,
        });
        return mapQueue(queue);
      }

      case "chat.queuePause": {
        const params = record(raw);
        const sessionId = opened(context, params);
        const queue = await invoke<RawQueue>("agent_queue_set_paused", {
          sessionId,
          paused: params.paused === true,
        });
        return mapQueue(queue);
      }

      case "chat.queueSendNow": {
        const params = record(raw);
        const sessionId = opened(context, params);
        const queue = await invoke<RawQueue>("agent_queue_send_now", {
          sessionId,
          id: queueItemId(params.id),
        });
        return mapQueue(queue);
      }

      case "chat.cancel":
        await invoke("agent_cancel", { sessionId: opened(context, record(raw)), turnId: null });
        return null;

      case "chat.work":
        return work(opened(context, record(raw)));

      case "chat.setMode": {
        const params = record(raw);
        const sessionId = opened(context, params);
        const mode = params.mode as RemoteChatMode;
        if (!MODES.includes(mode)) {
          throw new Error("That mode is not valid.");
        }
        await setMode(sessionId, mode, params.cleanup === true);
        return null;
      }

      case "chat.cleanupPlan":
        return invoke("multitask_cleanup_plan", { sessionId: opened(context, record(raw)) });

      case "chat.approvePlan": {
        const params = record(raw);
        const sessionId = opened(context, params);
        await invoke("plan_execute_approve", { sessionId, runId: planRef(params.runId, "The plan") });
        return null;
      }

      case "chat.planDiff": {
        const params = record(raw);
        const sessionId = opened(context, params);
        // The computer only reads a file a step of this chat recorded, at those revisions.
        return invoke<string>("plan_execute_diff", {
          sessionId,
          runId: planRef(params.runId, "The plan"),
          stepId: planRef(params.stepId, "The step"),
          worktreeId: uuid(params.worktreeId, "The worktree"),
          baseRev: planRef(params.baseRev, "The revision"),
          headRev: planRef(params.headRev, "The revision"),
          path: planRef(params.path, "The file"),
        });
      }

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

      case "chat.setProfile": {
        const params = record(raw);
        const sessionId = opened(context, params);
        const profile = params.profile === null ? null : uuid(params.profile, "The profile");
        await invoke("agent_set_profile", { sessionId, profile });
        return null;
      }

      case "chat.switchProvider": {
        const params = record(raw);
        const sessionId = opened(context, params);
        if (typeof params.provider !== "string" || !PROVIDERS.includes(params.provider as RemoteProvider)) {
          throw new Error("That agent is not valid.");
        }
        await invoke("agent_switch_provider", { sessionId, provider: params.provider });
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

      case "chat.picker": {
        const params = record(raw);
        const sessionId = opened(context, params);
        if (params.kind === "command") {
          const [resources, mcpPrompts] = await Promise.all([
            invoke<RemoteComposerResource[]>("agent_list_composer_resources", { sessionId }).catch(() => []),
            invoke<RemoteComposerResource[]>("agent_list_mcp_composer_items", { sessionId, resources: false }).catch(() => []),
          ]);
          return {
            resources: [
              ...(Array.isArray(resources) ? resources : []),
              ...(Array.isArray(mcpPrompts) ? mcpPrompts : []),
            ],
          };
        }
        if (params.kind === "mention") {
          const [paths, chats, mcpResources] = await Promise.all([
            invoke<RemoteMentionPath[]>("session_paths", { sessionId }).catch(() => []),
            invoke<{ id: string; title: string; updated_at: string }[]>("session_chats", { sessionId }).catch(() => []),
            invoke<RemoteComposerResource[]>("agent_list_mcp_composer_items", { sessionId, resources: true }).catch(() => []),
          ]);
          return {
            paths: Array.isArray(paths) ? paths : [],
            chats: Array.isArray(chats)
              ? chats.map((item): RemoteMentionChat => ({ id: item.id, title: item.title, updatedAt: item.updated_at }))
              : [],
            resources: Array.isArray(mcpResources) ? mcpResources : [],
          };
        }
        throw new Error("That picker kind is not valid.");
      }

      case "file.read": {
        const params = record(raw);
        if (typeof params.id !== "string" || !SHARE_ID.test(params.id)) {
          throw new Error("That file reference is not valid.");
        }
        return invoke<RemoteSharedFile>("remote_read_share", { id: params.id.toLowerCase() });
      }

      case "git.branches": {
        const worktreeId = uuid(record(raw).worktreeId, "The worktree");
        const list = await invoke<RawBranchList>("workspace_list_branches", { worktreeId });
        return mapBranches(list);
      }

      case "git.fetch": {
        const worktreeId = uuid(record(raw).worktreeId, "The worktree");
        const list = await invoke<RawBranchList>("workspace_fetch_branches", { worktreeId });
        return mapBranches(list);
      }

      case "git.switch": {
        const params = record(raw);
        const worktreeId = uuid(params.worktreeId, "The worktree");
        const branch = gitRefName(params.branch, "The branch");
        const snapshot =
          params.remote === true
            ? await invoke<RawWorkspaceSnapshot>("workspace_checkout_remote_branch", { worktreeId, remote: branch })
            : await invoke<RawWorkspaceSnapshot>("workspace_select_branch", { worktreeId, name: branch });
        return selectedWorktreeResult(snapshot, worktreeId);
      }

      case "git.createWorktree": {
        const params = record(raw);
        const worktreeId = uuid(params.worktreeId, "The worktree");
        const name = gitRefName(params.name, "The branch name");
        const base = gitRefName(params.base, "The starting branch");
        const snapshot = await invoke<RawWorkspaceSnapshot>("workspace_create_branch", { worktreeId, name, base });
        return selectedWorktreeResult(snapshot, worktreeId);
      }

      case "push.status": {
        const deviceId = context.deviceId;
        if (!deviceId) {
          throw new Error("This device is not identified.");
        }
        const [vapidPublicKey, subscribed] = await Promise.all([
          invoke<string>("remote_push_vapid_public"),
          invoke<boolean>("remote_push_has", { deviceId }),
        ]);
        return { vapidPublicKey, subscribed } satisfies RemotePushStatus;
      }

      case "push.subscribe": {
        const deviceId = context.deviceId;
        if (!deviceId) {
          throw new Error("This device is not identified.");
        }
        const params = record(raw);
        if (typeof params.endpoint !== "string" || typeof params.p256dh !== "string" || typeof params.auth !== "string") {
          throw new Error("That push subscription is not valid.");
        }
        await invoke("remote_push_save", {
          deviceId,
          endpoint: params.endpoint,
          p256dh: params.p256dh,
          auth: params.auth,
        });
        return null;
      }

      case "push.unsubscribe": {
        const deviceId = context.deviceId;
        if (!deviceId) {
          throw new Error("This device is not identified.");
        }
        await invoke("remote_push_remove", { deviceId });
        return null;
      }

      case "push.test": {
        const deviceId = context.deviceId;
        if (!deviceId) {
          throw new Error("This device is not identified.");
        }
        return sendTestPush(deviceId);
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
