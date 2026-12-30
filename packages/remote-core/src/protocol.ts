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
  effort?: string | null;
  /** The launch profile (usually an account) the chat's harness starts with; null is the default. */
  profile?: string | null;
  workspaceId: string | null;
  repositoryId: string;
  worktreeId: string;
  updatedAt: string;
  lastOpenedAt: string | null;
  /** The chat is the manager or a worker of a Multitask run: its agent cannot be changed meanwhile. */
  multitask?: boolean;
};

export type RemoteRepository = { id: string; name: string };
export type RemoteWorkspace = { id: string; name: string; repositoryIds: string[] };
export type RemoteWorktree = { id: string; repositoryId: string; branch: string | null };

/** A way of starting a harness the person set up on the computer. The command it runs stays there. */
export type RemoteProfile = { id: string; provider: RemoteProvider; name: string; color: string };

export type Overview = {
  host: { name: string; version: string };
  repositories: RemoteRepository[];
  workspaces: RemoteWorkspace[];
  worktrees: RemoteWorktree[];
  chats: RemoteChat[];
  providers: { kind: RemoteProvider; name: string; available: boolean }[];
  profiles?: RemoteProfile[];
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

export type RemoteComposerResource = {
  kind: "command" | "skill" | "mcp" | "mcp-prompt" | "mcp-resource";
  name: string;
  description: string;
  hint: string | null;
  source: string | null;
};

export type RemoteMentionPath = {
  path: string;
  dir: boolean;
  repository: string | null;
};

export type RemoteMentionChat = {
  id: string;
  title: string;
  updatedAt: string;
};

export type RemoteBranch = {
  name: string;
  current: boolean;
  worktreeId: string | null;
};

export type RemoteBranchList = {
  branches: RemoteBranch[];
  remotes: string[];
};

export type RemoteSharedFile = {
  name: string;
  mime: string;
  data: string;
};

export type RemotePushSubscription = {
  endpoint: string;
  p256dh: string;
  auth: string;
};

export type RemotePushStatus = {
  vapidPublicKey: string;
  subscribed: boolean;
};

export type RemoteQueuedItem = {
  id: string;
  text: string;
  images?: string[];
};

export type RemoteQueueState = {
  items: RemoteQueuedItem[];
  paused: boolean;
  reason?: string | null;
  /** Rises with every change on the computer: of two copies, the higher one is current. */
  revision?: number;
};

export type ChatView = {
  chat: RemoteChat;
  items: RemoteItem[];
  /** Items before the ones sent: the phone shows the last part of a long conversation. */
  hiddenEarlier: number;
  status: RemoteStatus;
  pendingPermission: RemotePermission | null;
  contextUsage: { used: number; size: number } | null;
  queue: RemoteQueuedItem[];
  queueState?: RemoteQueueState;
  options: {
    models: { id: string; label: string; efforts?: string[] }[];
    defaultModel?: string | null;
    efforts: string[];
  } | null;
};

/** The agent events a phone is told about while it has a chat open: the desktop's own, as they are. */
export type RemoteAgentEvent = { type: string; sessionId: string; [key: string]: unknown };

/** How a chat works from its next message on, as the desktop's mode picker says it. */
export type RemoteChatMode = "chat" | "plan_execute" | "multitask";

/**
 * What a chat's mode has to show: its Plan & Execute runs, where it stands on a Multitask run and,
 * for the manager, the run's crew. The shapes are the desktop's own, which draws them.
 */
export type RemoteWork = { runs: unknown[]; multitask: unknown; crew: unknown };

/** One file of a step of a plan, at the two revisions the step recorded. */
export type RemotePlanFile = {
  runId: string;
  stepId: string;
  worktreeId: string;
  baseRev: string;
  headRev: string;
  path: string;
};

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
  "chat.work": { params: { sessionId: string }; result: RemoteWork };
  /** Changes the mode. Leaving a Multitask run with `cleanup` clears away the workers that are merged. */
  "chat.setMode": { params: { sessionId: string; mode: RemoteChatMode; cleanup?: boolean }; result: null };
  /** What ending the chat's Multitask run would do with each worker. */
  "chat.cleanupPlan": { params: { sessionId: string }; result: unknown[] };
  /** Validates the plan so it can be executed; the message that starts the execution is sent after it. */
  "chat.approvePlan": { params: { sessionId: string; runId: string }; result: null };
  "chat.planDiff": { params: { sessionId: string } & RemotePlanFile; result: string };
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
  "chat.queue": {
    params: { sessionId: string; text: string; images?: { name: string; mime: string; data: string }[] };
    result: RemoteQueuedItem[] | RemoteQueueState;
  };
  "chat.queueRemove": { params: { sessionId: string; id: string }; result: RemoteQueueState };
  "chat.queueMove": { params: { sessionId: string; id: string; to: number }; result: RemoteQueueState };
  "chat.queuePause": { params: { sessionId: string; paused: boolean }; result: RemoteQueueState };
  "chat.queueSendNow": { params: { sessionId: string; id: string }; result: RemoteQueueState };
  "chat.configure": { params: { sessionId: string; model: string | null; effort: string | null }; result: null };
  /** The profile the chat's harness starts with from its next message on (null: the default). */
  "chat.setProfile": { params: { sessionId: string; profile: string | null }; result: null };
  /** Moves the chat to another harness; the computer saves the conversation for the new one to read. */
  "chat.switchProvider": { params: { sessionId: string; provider: RemoteProvider }; result: null };
  "chat.attachment": { params: { sessionId: string; id: string }; result: string };
  /** Commands, skills, MCP items, files, and conversations for `/` and `@` pickers. */
  "chat.picker": {
    params: { sessionId: string; kind: "command" | "mention" };
    result: {
      resources?: RemoteComposerResource[];
      paths?: RemoteMentionPath[];
      chats?: RemoteMentionChat[];
    };
  };
  /** Read a file shared on Ataraxia's local file server (`object` block). */
  "file.read": { params: { id: string }; result: RemoteSharedFile };
  /** List local & remote branches for a worktree's repository. */
  "git.branches": { params: { worktreeId: string }; result: RemoteBranchList };
  /** Fetch remotes and list branches again. */
  "git.fetch": { params: { worktreeId: string }; result: RemoteBranchList };
  /** Switch to a local or remote branch (opens/reuses a worktree when needed). */
  "git.switch": {
    params: { worktreeId: string; branch: string; remote?: boolean };
    result: { worktreeId: string; branch: string | null };
  };
  /** Create a new branch in a separate worktree (using git parhel). */
  "git.createWorktree": {
    params: { worktreeId: string; name: string; base: string };
    result: { worktreeId: string; branch: string | null };
  };
  /** Check Web Push status and retrieve the host's VAPID public key. */
  "push.status": { params: undefined; result: RemotePushStatus };
  /** Register or update this device's Web Push subscription on the computer. */
  "push.subscribe": { params: RemotePushSubscription; result: null };
  /** Remove this device's Web Push subscription from the computer. */
  "push.unsubscribe": { params: undefined; result: null };
  /** Trigger an immediate Web Push test notification to this device. */
  "push.test": { params: undefined; result: { ok: boolean; status: number } };
  /** The subscription limits each provider last reported, as the desktop shows them. */
  usage: { params: undefined; result: RemoteUsage[] };
  ping: { params: undefined; result: "pong" };
};

export type MethodName = keyof Methods;

/** The events the computer sends. */
export type Events = {
  /** Something a chat the phone has open did. */
  agent: RemoteAgentEvent;
  /** The queued messages of an open chat changed (added, popped, reordered, paused). */
  queue: { sessionId: string; queue: RemoteQueueState };
  /** The list of chats changed (a status, a title, a new chat): the phone asks for `overview` again. */
  overview: null;
  /** A plan or a Multitask run changed (`sessionId` null: maybe any chat's): the phone asks for `chat.work` again. */
  work: { sessionId: string | null };
};
