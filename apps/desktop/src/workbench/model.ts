import { formatAge } from "../chat/usageView";
import type { Anchor, Cleanup, CrewDetail, EntryKind, EntryView, MemberView, WorkerFate } from "../lib/workbench";

/** What a kind is called on a message. A note is plain talk and an event is the app: no label. */
export const KIND_LABEL: Record<EntryKind, string> = {
  decision: "Decision",
  question: "Question",
  done: "Done",
  note: "",
  assign: "Task",
  event: "",
};

/** How many tints there are: past this many agents two share one. */
export const TINTS = 6;

/** An agent's tint, 1 to `TINTS`, by its place on the run (the manager first); `null` for the app or a chat that left. */
export function tintOf(sessionId: string | null, members: readonly { sessionId: string }[]): number | null {
  if (!sessionId) {
    return null;
  }
  const index = members.findIndex((member) => member.sessionId === sessionId);
  return index < 0 ? null : (index % TINTS) + 1;
}

/** The first letter or digit of a name, for the avatar. */
export function initialOf(name: string): string {
  const found = /[\p{L}\p{N}]/u.exec(name);
  return found ? found[0].toUpperCase() : "?";
}

/** "just now", "12 min ago", "3 h ago", "2 d ago". */
export function ageOf(iso: string, now: number = Date.now()): string {
  const then = Date.parse(iso);
  return Number.isNaN(then) ? "" : formatAge(then / 1000, now / 1000);
}

/** "14:05" in the reader's own clock. */
export function clockOf(iso: string): string {
  const then = new Date(iso);
  return Number.isNaN(then.getTime()) ? "" : then.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** "Today", "Yesterday", or the date. */
export function dayLabel(iso: string, now: number = Date.now()): string {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) {
    return "";
  }
  const today = new Date(now);
  if (sameDay(then, today)) {
    return "Today";
  }
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  return sameDay(then, yesterday) ? "Yesterday" : then.toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });
}

export type Tone = "working" | "needs" | "idle" | "done" | "bad";

/** What an agent is doing, in a word and a tone. The word always says it: colour never has to. */
export function statusOf(member: Pick<MemberView, "status" | "reported" | "role">): { word: string; tone: Tone } {
  if (member.role === "worker" && member.reported) {
    return { word: "Done", tone: "done" };
  }
  switch (member.status) {
    case "working":
    case "starting":
      return { word: "Working", tone: "working" };
    case "waiting-permission":
      return { word: "Needs your approval", tone: "needs" };
    case "failed":
      return { word: "Failed", tone: "bad" };
    case "stopped":
    case "stopping":
      return { word: "Stopped", tone: "idle" };
    default:
      return { word: member.role === "manager" ? "Waiting" : "Idle", tone: "idle" };
  }
}

/** What ending the run does with a worker, in a few words: it goes, or it stays and why. */
export function fateLine(worker: Pick<WorkerFate, "fate" | "note">): string {
  switch (worker.fate) {
    case "merged":
      return "merged: its chat, worktree and branch are cleared away";
    case "working":
      return "still working: it finishes as an ordinary chat";
    case "unmerged":
      return `${worker.note ?? "commits that are not merged"}: it stays`;
    case "uncommitted":
      return `${worker.note ?? "changes nobody committed"}: it stays`;
    default:
      return `${worker.note ?? "left as it is"}: it stays`;
  }
}

/** What the chat says once a run has ended, with what was cleared away and what stayed. */
export function endNotice(report: Cleanup): string {
  const parts = ["Multitask ended."];
  if (report.removed.length > 0) {
    parts.push(`Cleared away ${plural(report.removed.length, "worker")} that ${report.removed.length === 1 ? "was" : "were"} merged: ${report.removed.join(", ")}.`);
  }
  if (report.kept.length > 0) {
    parts.push(`Left as they are: ${report.kept.map((worker) => (worker.note ? `${worker.name} (${worker.note})` : worker.name)).join("; ")}.`);
  }
  parts.push("What the agents said stays on the workbench.");
  return parts.join(" ");
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Where the run stands, in a line. */
export function summaryText(crew: Pick<CrewDetail, "state" | "workers" | "members">): string {
  if (crew.state === "ended") {
    return "Ended";
  }
  if (crew.workers === 0) {
    return "No workers yet";
  }
  const done = crew.members.filter((member) => member.role === "worker" && member.reported).length;
  if (crew.state === "finished") {
    return `All ${plural(crew.workers, "worker")} done, ready to join`;
  }
  return `${done} of ${plural(crew.workers, "worker")} done`;
}

/** How many workers wait for the developer to approve something: they cannot go on without it. */
export function waitingForApproval(crew: Pick<CrewDetail, "members"> | null | undefined): number {
  return crew ? crew.members.filter((member) => member.status === "waiting-permission").length : 0;
}

/** `path`, `path:3`, `path:3-9`, and the commit it was read at, when it has one. */
export function anchorText(anchor: Anchor): string {
  let text = anchor.path;
  if (anchor.startLine !== null) {
    text += anchor.endLine !== null && anchor.endLine !== anchor.startLine ? `:${anchor.startLine}-${anchor.endLine}` : `:${anchor.startLine}`;
  }
  return text;
}

/** `10-12, 40`: the lines an agent changed, at most three ranges. */
export function rangesText(ranges: readonly [number, number][]): string {
  return ranges
    .slice(0, 3)
    .map(([a, b]) => (a === b ? String(a) : `${a}-${b}`))
    .join(", ");
}

/** A path as its folder and its file name, so the name can be set apart. */
export function splitPath(path: string): { folder: string; name: string } {
  const cut = path.lastIndexOf("/");
  return cut < 0 ? { folder: "", name: path } : { folder: path.slice(0, cut + 1), name: path.slice(cut + 1) };
}

/** Messages by the same agent to the same one, close in time, read as one speaker. */
const SAME_SPEAKER_MS = 5 * 60_000;

export type FeedItem =
  | { type: "day"; key: string; label: string }
  | { type: "event"; key: string; entry: EntryView }
  | { type: "group"; key: string; author: string | null; label: string; to: string | null; toLabel: string | null; entries: EntryView[] };

/**
 * The run as a chat reads: the app's own lines on their own, a day marker when the day changes,
 * and each agent's consecutive messages together under one name. A task is always its own group:
 * it is addressed to somebody, and it is long.
 */
export function feedOf(entries: readonly EntryView[], now: number = Date.now()): FeedItem[] {
  const items: FeedItem[] = [];
  let day = "";
  for (const entry of entries) {
    const label = dayLabel(entry.createdAt, now);
    if (label && label !== day) {
      day = label;
      items.push({ type: "day", key: `day:${entry.id}`, label });
    }
    if (entry.kind === "event") {
      items.push({ type: "event", key: entry.id, entry });
      continue;
    }
    const last = items[items.length - 1];
    const joins =
      entry.kind !== "assign" &&
      last?.type === "group" &&
      last.author === entry.author &&
      last.to === entry.to &&
      last.entries[0].kind !== "assign" &&
      Date.parse(entry.createdAt) - Date.parse(last.entries[last.entries.length - 1].createdAt) < SAME_SPEAKER_MS;
    if (joins && last?.type === "group") {
      last.entries.push(entry);
      continue;
    }
    items.push({
      type: "group",
      key: entry.id,
      author: entry.author,
      label: entry.authorLabel,
      to: entry.to,
      toLabel: entry.toLabel,
      entries: [entry],
    });
  }
  return items;
}

/** Entries after `seq`, not counting the app's own lines. */
export function newerThan(entries: readonly EntryView[], seq: number): number {
  return entries.filter((entry) => entry.seq > seq && entry.kind !== "event").length;
}
