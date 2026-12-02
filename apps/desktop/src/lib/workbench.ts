import { invoke } from "@tauri-apps/api/core";
import type { ProviderKind, SessionId, SessionStatus, WorkspaceId } from "./workspace";

/** One multitask run: the chat where `/multitask` was typed, and the workers it made. */
export type CrewId = string;

/**
 * What an entry on the board is. `assign` is the manager giving a worker its task; `event` is the
 * app itself (a run began or ended).
 */
export type EntryKind = "decision" | "question" | "done" | "note" | "assign" | "event";

/**
 * Where an entry stands. A `contested` decision is a proposal against the one that stands: it binds
 * nobody until the manager settles it.
 */
export type EntryState = "active" | "superseded" | "contested" | "answered";

export type Role = "manager" | "worker";

/** A place in the code an entry is about. */
export type Anchor = { path: string; rev: string | null; startLine: number | null; endLine: number | null };

export type WorkbenchEntry = {
  id: string;
  seq: number;
  crewId: CrewId;
  /** `null` is the app itself. */
  author: SessionId | null;
  authorLabel: string;
  kind: EntryKind;
  state: EntryState;
  /** What it is about, as a short key: `type:UserDTO`, `route:/users`. */
  topic: string | null;
  text: string;
  why: string | null;
  paths: string[];
  anchor: Anchor | null;
  /** The id of the agent it is for; `null` is everyone. */
  to: string | null;
  replyTo: string | null;
  createdAt: string;
  updatedAt: string;
};

export type EntryView = WorkbenchEntry & {
  shortId: string;
  /** The name of the agent it is for. */
  toLabel: string | null;
};

/** A chat of the run. */
export type MemberView = {
  sessionId: SessionId;
  title: string;
  role: Role;
  provider: ProviderKind;
  status: SessionStatus;
  branch: string | null;
  worktree: string | null;
  filesChanged: number;
  additions: number;
  deletions: number;
  lastPostAt: string | null;
  /** The newest entry its agent has been handed: what is past it, addressed to it, it has not read yet. */
  readSeq: number;
  /** A worker whose last word is `done`. */
  reported: boolean;
  problem: string | null;
};

export type FileChange = "added" | "modified" | "deleted" | "renamed";

/** `shared`: several agents on a file, in other parts of it. `collision`: the same lines. */
export type Severity = "clear" | "shared" | "collision";

export type Toucher = {
  sessionId: SessionId;
  change: FileChange;
  additions: number;
  deletions: number;
  /** Lines of the file as it was, both ends included. Read only when the file is shared. */
  ranges: [number, number][];
  /** Its changes are on top of another agent's, or git cannot merge them. */
  clash: boolean;
};

export type FileRow = {
  repositoryId: string;
  repository: string;
  path: string;
  /** A lockfile or the like: regenerated when the work is joined, not merged by hand. */
  generated: boolean;
  severity: Severity;
  /** One agent deleted it, or it is binary: git cannot merge what several did to it. */
  destructive: boolean;
  touchers: Toucher[];
};

/** `running`: some worker has not reported. `finished`: all have. `ended`: the developer ended it. */
export type CrewState = "running" | "finished" | "ended";

export type CrewSummary = {
  id: CrewId;
  manager: SessionId;
  managerTitle: string;
  /** What the developer asked for when they started it; empty when they only typed the command. */
  goal: string;
  createdAt: string;
  closedAt: string | null;
  workers: number;
  state: CrewState;
};

export type CrewDetail = CrewSummary & {
  members: MemberView[];
  /** Oldest first: it is read as a chat. */
  entries: EntryView[];
  /** Files more than one worker changed. */
  shared: FileRow[];
  latestSeq: number;
};

export type WorkbenchView = {
  workspaceId: WorkspaceId;
  /** Every run of the workspace, the newest first. */
  crews: CrewSummary[];
  /** The one asked for, else the one that goes on, else the latest. */
  crew: CrewDetail | null;
};

/** Where a chat stands on multitask. */
export type MultitaskState = {
  crewId: CrewId;
  role: Role;
  /** The chat that started the run. */
  manager: SessionId;
  goal: string;
  workers: number;
};

/** The runs of one chat (the ones it started, or the one it works on) and one of them read as a chat. */
export const workbenchView = (workspaceId: WorkspaceId, sessionId: SessionId | null, crewId: CrewId | null = null) =>
  invoke<WorkbenchView>("workbench_view", { workspaceId, sessionId, crewId });

/** Wipes what the agents of a run said to each other; resolves to how many entries went. */
export const workbenchClear = (crewId: CrewId) => invoke<number>("workbench_clear", { crewId });

/** `/multitask`: the chat becomes the manager of a run. `goal` is what was typed after the command. */
export const multitaskStart = (sessionId: SessionId, goal: string | null = null) =>
  invoke<MultitaskState>("multitask_start", { sessionId, goal });

/** `/multitask off`: the manager ends its run, and keeps everything. */
export const multitaskStop = (sessionId: SessionId) => invoke<void>("multitask_stop", { sessionId });

/**
 * What becomes of a worker when its run ends. `merged` goes (its chat, worktree and branch); the
 * others stay: still `working`, `unmerged` commits, `uncommitted` changes, or `kept` for the reason
 * in `note`.
 */
export type Fate = "merged" | "working" | "unmerged" | "uncommitted" | "kept";

export type WorkerFate = {
  sessionId: SessionId;
  name: string;
  branch: string | null;
  fate: Fate;
  /** Why it stays, in a few words. */
  note: string | null;
};

/** What ending a run took away and what it left. */
export type Cleanup = { removed: string[]; kept: WorkerFate[] };

/** What ending the run would do with each worker, for the manager to decide knowing it. */
export const multitaskCleanupPlan = (sessionId: SessionId) =>
  invoke<WorkerFate[]>("multitask_cleanup_plan", { sessionId });

/** The manager ends its run; with `cleanup`, the workers that are merged are cleared away. */
export const multitaskEnd = (sessionId: SessionId, cleanup: boolean) =>
  invoke<Cleanup>("multitask_end", { sessionId, cleanup });

/** A chat that is on a run that goes on: the list of chats puts a worker under its manager. */
export type RosterEntry = {
  sessionId: SessionId;
  crewId: CrewId;
  /** The chat that started the run. */
  manager: SessionId;
  role: Role;
  /** A worker whose last word is `done`. */
  reported: boolean;
};

export const multitaskRoster = (workspaceId: WorkspaceId) => invoke<RosterEntry[]>("multitask_roster", { workspaceId });

/** The manager of a run, a worker of one, or neither (`null`). */
export const multitaskState = (sessionId: SessionId) => invoke<MultitaskState | null>("multitask_state", { sessionId });
