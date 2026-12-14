/**
 * What a phone may ask the computer, and what the computer tells it. The two apps share these
 * types; the handlers that answer are in `apps/desktop/src/remote`, the screens that ask in
 * `apps/remote`. Names mirror the desktop's own, trimmed to what a phone needs.
 */

export type RemoteProvider = "fake" | "opencode" | "claude" | "codex" | "cursor" | "antigravity";

export type RemoteStatus =
  | "idle"
  | "starting"
  | "ready"
  | "working"
  | "waiting-permission"
  | "stopping"
  | "stopped"
  | "failed";

export type RemoteChat = {
  id: string;
  title: string;
  provider: RemoteProvider;
  status: RemoteStatus;
  model: string | null;
  workspaceId: string | null;
  repositoryId: string;
  worktreeId: string;
  updatedAt: string;
  lastOpenedAt: string | null;
};

export type RemoteRepository = { id: string; name: string };
export type RemoteWorkspace = { id: string; name: string; repositoryIds: string[] };
export type RemoteWorktree = { id: string; repositoryId: string; branch: string | null };

export type Overview = {
  host: { name: string; version: string };
  repositories: RemoteRepository[];
  workspaces: RemoteWorkspace[];
  worktrees: RemoteWorktree[];
  chats: RemoteChat[];
  providers: { kind: RemoteProvider; name: string; available: boolean }[];
};

export type RemoteImage = { id: string; name: string; mime: string };

export type RemoteItem =
  | { kind: "message"; id: string; role: "user" | "assistant" | "reasoning" | "system"; text: string; turnId: string | null; images?: RemoteImage[] }
  | {
      kind: "tool";
      callId: string;
      turnId: string;
      name: string;
      input: string;
      output: string | null;
      status: "running" | "done" | "failed";
    };

export type RemoteQuestion = {
  question: string;
  header: string;
  options: { label: string; description: string }[];
  multiSelect: boolean;
};

export type RemotePermission = {
  requestId: string;
  turnId: string;
  toolName: string;
  detail: string;
  allowAlways?: string;
  questions?: RemoteQuestion[];
};

export type RemoteUsageWindow = { kind: "five_hour" | "weekly"; usedPercent: number; resetsAt: number | null };

export type RemoteUsage = {
  provider: RemoteProvider;
  profile: string | null;
  plan: string | null;
  windows: RemoteUsageWindow[];
  groups?: { name: string; windows: RemoteUsageWindow[] }[];
  warning?: string;
  updatedAt: number;
};

export type ChatView = {
  chat: RemoteChat;
  items: RemoteItem[];
  /** Items before the ones sent: the phone shows the last part of a long conversation. */
  hiddenEarlier: number;
  status: RemoteStatus;
  pendingPermission: RemotePermission | null;
  contextUsage: { used: number; size: number } | null;
  queue: { id: string; text: string }[];
  options: { models: { id: string; label: string }[]; efforts: string[] } | null;
};

/** The agent events a phone is told about while it has a chat open: the desktop's own, as they are. */
export type RemoteAgentEvent = { type: string; sessionId: string; [key: string]: unknown };

/** The requests a phone can make. Anything else is refused by the computer. */
export type Methods = {
  "desktop.available": { params: undefined; result: boolean };
  "desktop.invoke": { params: { command: string; args: Record<string, unknown> }; result: unknown };
  overview: { params: undefined; result: Overview };
  "chat.open": { params: { sessionId: string }; result: ChatView };
  "chat.close": { params: { sessionId: string }; result: null };
  "chat.create": {
    params: { repositoryId: string; worktreeId: string; provider: RemoteProvider; title?: string; workspaceId?: string };
    result: { sessionId: string };
  };
  "chat.prompt": {
    params: { sessionId: string; text: string; images?: { name: string; mime: string; data: string }[] };
    result: null;
  };
  "chat.cancel": { params: { sessionId: string }; result: null };
  "chat.permission": {
    params: {
      sessionId: string;
      requestId: string;
      allow: boolean;
      remember?: boolean;
      answers?: Record<string, string>;
      instruction?: string;
    };
    result: null;
  };
  "chat.queue": { params: { sessionId: string; text: string }; result: { id: string; text: string }[] };
  "chat.configure": { params: { sessionId: string; model: string | null; effort: string | null }; result: null };
  "chat.attachment": { params: { sessionId: string; id: string }; result: string };
  /** The subscription limits each provider last reported, as the desktop shows them. */
  usage: { params: undefined; result: RemoteUsage[] };
  ping: { params: undefined; result: "pong" };
};

export type MethodName = keyof Methods;

/** The events the computer sends. */
export type Events = {
  /** Something a chat the phone has open did. */
  agent: RemoteAgentEvent;
  /** The list of chats changed (a status, a title, a new chat): the phone asks for `overview` again. */
  overview: null;
};
