import {
  agentCancel,
  agentGetSnapshot,
  agentQueue,
  agentQueueSetPaused,
  agentSaveHandoff,
  EMPTY_QUEUE,
  type ChatItem,
  type ChatMessage,
  type MessageQueue,
  type PendingPermission,
  type SubagentView,
} from "./agent";
import type { ChatSession, SessionId, SessionStatus } from "./workspace";

const BUSY: readonly SessionStatus[] = ["starting", "working", "waiting-permission", "stopping"];

function excerpt(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

function said(item: ChatItem, role: ChatMessage["role"]): item is ChatMessage {
  return item.kind === "message" && item.role === role && !item.pending && item.text.trim() !== "";
}

export type HandoffInput = {
  title: string;
  status: SessionStatus;
  items: readonly ChatItem[];
  subagents: readonly SubagentView[];
  queue: MessageQueue;
  pendingPermission: PendingPermission | null;
  /** Why everything was stopped, in a sentence. */
  reason: string;
  /** When the limit starts over, in Unix seconds, when known. */
  resetsAt: number | null;
};

/** Whether the chat was doing, or had lined up, something that stopping cuts short. */
export function wasWorking(input: Pick<HandoffInput, "status" | "subagents" | "queue">): boolean {
  return (
    BUSY.includes(input.status) ||
    input.subagents.some((item) => item.status === "running") ||
    (input.queue.items.length > 0 && !input.queue.paused)
  );
}

/**
 * The note to continue a chat from after a limit resets: what it was after, where it stopped, what
 * was left and what to do first. It is written from the conversation as it is, with no model, since
 * the point is that the limit is about spent.
 */
export function buildHandoff(input: HandoffInput): string {
  const asked = input.items.filter((item): item is ChatMessage => said(item, "user"));
  const answers = input.items.filter((item): item is ChatMessage => said(item, "assistant"));
  const tools = input.items.flatMap((item) => (item.kind === "tool" ? [item] : []));
  const cut = tools.filter((item) => item.status === "running");
  const lastDone = tools.filter((item) => item.status !== "running").slice(-6);
  const goal = asked[0];
  const latest = asked.at(-1);
  const lines: string[] = [`# Handoff: ${input.title}`, "", `Stopped: ${input.reason}`];
  if (input.resetsAt !== null) {
    lines.push(`The limit starts over at ${new Date(input.resetsAt * 1000).toLocaleString("en-GB")}.`);
  }

  lines.push("", "## Goal", goal ? excerpt(goal.text, 600) : "The chat had no request yet.");
  if (latest && latest !== goal) {
    lines.push("", "## Latest request", excerpt(latest.text, 600));
  }

  lines.push("", "## State when it stopped");
  const answer = answers.at(-1);
  lines.push(answer ? `- Last thing the agent said: ${excerpt(answer.text, 700)}` : "- The agent had not answered yet.");
  if (lastDone.length > 0) {
    lines.push(`- Last steps done: ${lastDone.map((item) => `${item.name}${item.status === "failed" ? " (failed)" : ""}`).join(", ")}`);
  }
  for (const item of cut) {
    lines.push(`- Cut short while running: ${item.name} ${excerpt(item.input, 160)}`.trimEnd());
  }
  if (input.pendingPermission) {
    lines.push(`- Waiting for approval of ${input.pendingPermission.toolName}: ${excerpt(input.pendingPermission.detail, 200)}`);
  }

  const running = input.subagents.filter((item) => item.status === "running");
  if (input.subagents.length > 0) {
    lines.push("", "## Subagents");
    for (const item of input.subagents) {
      const last = item.items.filter((entry): entry is ChatMessage => said(entry, "assistant")).at(-1);
      const tail = last ? `: ${excerpt(last.text, 200)}` : "";
      lines.push(`- ${item.title} (${item.status === "running" ? "stopped while running" : item.status})${tail}`);
    }
  }

  if (input.queue.items.length > 0) {
    lines.push("", "## Queued, not sent");
    input.queue.items.forEach((item, at) => lines.push(`${at + 1}. ${excerpt(item.text, 300)}`));
  }

  lines.push("", "## Next steps", "1. Check the worktree (`git status`, `git diff`): the step that was cut short may have left a change half made.");
  let step = 2;
  if (cut.length > 0 || running.length > 0) {
    lines.push(`${step++}. Redo what was cut short${running.length > 0 ? " and what the subagents above were doing" : ""}, checking first what already happened.`);
  }
  if (input.queue.items.length > 0) {
    lines.push(`${step++}. Go on with the queued messages above, in order.`);
  }
  lines.push(`${step}. Carry on with the goal from where the last thing the agent said leaves it.`);
  return lines.join("\n");
}

/** What was stopped in one chat, and the note to continue it. */
export type StoppedChat = {
  sessionId: SessionId;
  title: string;
  handoff: string;
};

const stopping = new Map<SessionId, Promise<StoppedChat | null>>();
const stoppedTurns = new Map<SessionId, string>();

/**
 * Stops everything running in `sessions` (their turns and subagents; queued messages are held, so
 * stopping does not send the next one) and writes a handoff for each chat that was working. Chats
 * that were idle are left alone. Reusable by anything that has to stop the work at once: the usage
 * limit today, rules that act on it or on the context size.
 */
export async function stopAllAndHandoff(
  sessions: readonly ChatSession[],
  reason: string,
  options: { resetsAt?: number | null } = {},
): Promise<StoppedChat[]> {
  const settled = await Promise.allSettled(
    sessions.map((session): Promise<StoppedChat | null> => {
      const pending = stopping.get(session.id);
      if (pending) return pending;
      const work = stopSession(session, reason, options).finally(() => stopping.delete(session.id));
      stopping.set(session.id, work);
      return work;
    }),
  );
  const failures = settled.flatMap((item) => item.status === "rejected" ? [String(item.reason)] : []);
  if (failures.length > 0) throw new Error(failures.join("; "));
  return settled.flatMap((item) => item.status === "fulfilled" && item.value ? [item.value] : []);
}

async function stopSession(
  session: ChatSession,
  reason: string,
  options: { resetsAt?: number | null },
): Promise<StoppedChat | null> {
  const [snapshot, queue] = await Promise.all([
    agentGetSnapshot(session.id).catch(() => null),
    agentQueue(session.id).catch(() => EMPTY_QUEUE),
  ]);
  if (!snapshot || !wasWorking({ status: snapshot.status, subagents: snapshot.subagents, queue })) {
    return null;
  }
  const turn = snapshot.items.at(-1)?.turnId;
  // Cancel acknowledgement can arrive after the next usage report.
  if (turn && queue.paused && stoppedTurns.get(session.id) === turn) {
    return null;
  }
  const handoff = buildHandoff({
    title: session.title,
    status: snapshot.status,
    items: snapshot.items,
    subagents: snapshot.subagents,
    queue,
    pendingPermission: snapshot.pendingPermission,
    reason,
    resetsAt: options.resetsAt ?? null,
  });
  // The queue is held before the cancel, or the cancel would let the next message go out.
  await agentQueueSetPaused(session.id, true);
  try {
    await agentSaveHandoff(session.id, handoff);
  } finally {
    await agentCancel(session.id);
  }
  if (turn) stoppedTurns.set(session.id, turn);
  return { sessionId: session.id, title: session.title, handoff };
}
