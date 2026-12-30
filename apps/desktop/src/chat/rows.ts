import type { ChatItem } from "../lib/agent";
import type { ChangeSummary, Decision } from "../lib/insights";
import { isPlanPhaseExecuting, type PlanRun } from "../lib/planExecute";
import { toBlocks } from "./blocks";

/** The space between two things said by the same side of the conversation, and between turns. */
export const GROUP_GAP = 12;
export const TURN_GAP = 38;

/**
 * One thing in the transcript: a message or a tool call. The list is cut here, not by turn,
 * because one turn of the agent can run to dozens of tool calls and screens of text.
 */
export type MessageRow = {
  key: string;
  item: ChatItem;
  /** Space below it, so a row's own height carries its share of the gap. */
  after: number;
  /** The divider "earlier messages are shown for reference" goes above this one. */
  notice: boolean;
  copyText?: string;
};

export type DecisionRow = {
  key: string;
  decisions: readonly Decision[];
  after: number;
};

/** The list of files the agent changed, after the turn it followed. */
export type ChangesRow = {
  key: string;
  changes: ChangeSummary;
  /** The newest list of the chat: shown open, the others as a line. */
  latest: boolean;
  after: number;
};

/** The Plan & Execute plan card, anchored where the agent published it. */
export type PlanRow = {
  key: string;
  planRun: PlanRun;
  after: number;
};

/** Live execution progress during Plan & Execute (shown without review controls). */
export type PlanProgressRow = {
  key: string;
  progressRun: PlanRun;
  after: number;
};

/** Single unified Virtual PRs component presented after Plan & Execute finishes. */
export type VirtualPrsRow = {
  key: string;
  virtualPrsRun: PlanRun;
  after: number;
};

export type Row = MessageRow | DecisionRow | ChangesRow | PlanRow | PlanProgressRow | VirtualPrsRow;

/**
 * The rows of a transcript. `restoredSplit` is the index of the first item the running agent
 * process produced (the notice goes before it), or -1 when there is no split.
 */
export function toRows(items: ChatItem[], restoredSplit: number): MessageRow[] {
  const rows: MessageRow[] = [];
  let seen = 0;
  for (const block of toBlocks(items, restoredSplit)) {
    const members = block.kind === "agent" ? block.items : [block.item];
    const notice = restoredSplit > 0 && seen === restoredSplit;
    seen += members.length;
    members.forEach((item, at) => {
      rows.push({
        key: item.kind === "tool" ? item.callId : item.id,
        item,
        after: at === members.length - 1 ? TURN_GAP : GROUP_GAP,
        notice: notice && at === 0,
      });
    });
  }
  const isUser = (row: MessageRow) => row.item.kind === "message" && row.item.role === "user";
  let start = 0;
  while (start < rows.length) {
    if (isUser(rows[start]!)) {
      start += 1;
      continue;
    }
    let end = start;
    while (end < rows.length && !isUser(rows[end]!)) end += 1;
    const messages = rows.slice(start, end).filter((row) => row.item.kind === "message" && (row.item.role === "assistant" || row.item.role === "reasoning") && row.item.text.trim());
    const last = messages.at(-1);
    if (last) {
      last.copyText = messages.map((row) => row.item.kind === "message" ? row.item.text : "").join("\n\n");
    }
    start = end;
  }
  if (rows.length > 0) {
    rows[rows.length - 1] = { ...rows[rows.length - 1]!, after: 0 };
  }
  return rows;
}

/**
 * Place decisions, and the lists of changed files, after the last message or tool of the turn
 * they came from. The list of changed files goes first, next to the work it describes.
 */
export function withDecisionRows(
  rows: MessageRow[],
  decisions: readonly Decision[],
  showActivity: boolean,
  changes: readonly ChangeSummary[] = [],
  planRuns: readonly PlanRun[] = [],
): Row[] {
  if (decisions.length === 0 && !showActivity && changes.length === 0 && planRuns.length === 0) return rows;

  const executingRun = [...planRuns].reverse().find((run) => isPlanPhaseExecuting(run.phase)) ?? null;

  const lastInTurn = new Map<string, number>();
  const firstReport = new Map<number, number>();
  for (const [index, { item }] of rows.entries()) {
    if (item.turnId) lastInTurn.set(item.turnId, index);
    if (item.kind !== "message" || item.role !== "user" || !item.text.startsWith("[Decision review, sent by Ataraxia when ")) {
      continue;
    }
    // Older decisions lack a turn ID. Their first review report still places them before the verdict.
    for (const match of item.text.matchAll(/^- (?:Approved )?#(\d+)(?=[: ])/gm)) {
      const seq = Number(match[1]);
      if (!firstReport.has(seq)) firstReport.set(seq, index);
    }
  }

  const groups = new Map<number, Decision[]>();
  // While Plan & Execute is executing, suppress review surfaces so only progress is shown.
  if (!executingRun) {
    for (const decision of decisions) {
      if (decision.state === "superseded") continue;
      const origin = decision.turn_id ? lastInTurn.get(decision.turn_id) : undefined;
      const beforeReport = firstReport.get(decision.seq);
      const slot = origin !== undefined ? origin + 1 : beforeReport ?? rows.length;
      const group = groups.get(slot);
      if (group) group.push(decision);
      else groups.set(slot, [decision]);
    }
  }
  // A list whose turn is no longer in the transcript is dropped, unless it is the newest.
  const lists = new Map<number, ChangeSummary[]>();
  if (!executingRun) {
    changes.forEach((summary, at) => {
      const origin = summary.turnId ? lastInTurn.get(summary.turnId) : undefined;
      if (origin === undefined && at !== changes.length - 1) return;
      const slot = origin !== undefined ? origin + 1 : rows.length;
      const list = lists.get(slot);
      if (list) list.push(summary);
      else lists.set(slot, [summary]);
    });
  }
  const newest = changes.at(-1)?.id;

  const planCards = new Map<number, PlanRun[]>();
  const virtualPrCards = new Map<number, PlanRun[]>();
  for (const run of planRuns) {
    if (run.plan) {
      const origin = run.planTurnId ? lastInTurn.get(run.planTurnId) : undefined;
      const slot = origin !== undefined ? origin + 1 : rows.length;
      const bucket = planCards.get(slot);
      if (bucket) bucket.push(run);
      else planCards.set(slot, [run]);
    }
    if ((run.phase === "reviewing" || (run.phase === "ended" && run.reviewTurnId !== null)) && run.steps.length > 0) {
      const origin = run.reviewTurnId ? lastInTurn.get(run.reviewTurnId) : undefined;
      const slot = origin !== undefined ? origin + 1 : rows.length;
      const bucket = virtualPrCards.get(slot);
      if (bucket) bucket.push(run);
      else virtualPrCards.set(slot, [run]);
    }
  }

  const transcript: Row[] = [];
  const add = (row: Row) => {
    const prior = transcript.at(-1);
    if (prior) transcript[transcript.length - 1] = { ...prior, after: GROUP_GAP };
    transcript.push(row);
  };
  for (let slot = 0; slot <= rows.length; slot += 1) {
    const tail = slot < rows.length ? TURN_GAP : 0;
    const pieces: Row[] = [];
    for (const run of planCards.get(slot) ?? []) {
      pieces.push({ key: `plan:${run.id}`, planRun: run, after: GROUP_GAP });
    }
    for (const summary of lists.get(slot) ?? []) {
      pieces.push({
        key: `changes:${summary.id}`,
        changes: summary,
        latest: summary.id === newest,
        after: GROUP_GAP,
      });
    }
    for (const run of virtualPrCards.get(slot) ?? []) {
      pieces.push({ key: `virtual-prs:${run.id}`, virtualPrsRun: run, after: GROUP_GAP });
    }
    const group = groups.get(slot);
    if (group) {
      pieces.push({ key: `decisions:${group[0]!.turn_id ?? group[0]!.id}`, decisions: group, after: GROUP_GAP });
    }
    pieces.forEach((piece, at) => add(at === pieces.length - 1 ? { ...piece, after: tail } : piece));
    if (slot < rows.length) transcript.push(rows[slot]!);
  }
  if (executingRun) {
    add({ key: `plan-progress:${executingRun.id}`, progressRun: executingRun, after: 0 });
  } else if (showActivity && !groups.has(rows.length)) {
    add({ key: "decisions:activity", decisions: [], after: 0 });
  }
  return transcript;
}

// Measured on the real rendering (the chat's text size, a 680 px reply column).
const TEXT_LINE = 24.7;
const CODE_LINE = 23.4;
const TABLE_ROW = 29;
const BLOCK_PADDING = 40;
const PARAGRAPH_GAP = 14;
const DIAGRAM = 200;
const REPLY_CHARS = 105;
const BUBBLE_CHARS = 68;

function wrapped(length: number, perLine: number): number {
  return Math.max(1, Math.ceil(length / perLine));
}

/** Roughly how tall rendered markdown is: text by its wrapped lines, code and tables by theirs. */
function markdownHeight(text: string, perLine: number): number {
  let height = 0;
  let fence: "code" | "diagram" | null = null;
  let inParagraph = false;
  for (const line of text.split("\n")) {
    if (line.startsWith("```")) {
      if (fence === null) {
        const language = line.slice(3).trim();
        fence = language === "mermaid" || language === "svg" ? "diagram" : "code";
        height += fence === "diagram" ? DIAGRAM : BLOCK_PADDING;
      } else {
        fence = null;
      }
      inParagraph = false;
      continue;
    }
    if (fence === "diagram") {
      continue;
    }
    if (fence === "code") {
      height += CODE_LINE;
      continue;
    }
    if (line.trim() === "") {
      inParagraph = false;
      continue;
    }
    if (line.startsWith("|")) {
      height += TABLE_ROW;
      inParagraph = false;
      continue;
    }
    // Margins between blocks do not stack, and the first and last have none.
    height += wrapped(line.length, perLine) * TEXT_LINE + (inParagraph || height === 0 ? 0 : PARAGRAPH_GAP);
    inParagraph = true;
  }
  return height;
}

/**
 * A guess at a row's height before it has been on screen. It only has to be near: the real
 * height replaces it the first time the row is drawn, and the nearer it is the less the page
 * moves under a reader who scrolls fast.
 */
export function estimateRow(row: Row): number {
  if ("decisions" in row) return 38 + row.after;
  if ("changes" in row) return (row.latest ? 60 + 40 * row.changes.repositories.reduce((n, repo) => n + repo.files.length, 0) : 38) + row.after;
  if ("planRun" in row) return 220 + row.planRun.steps.length * 72 + row.after;
  if ("progressRun" in row) return 72 + row.progressRun.steps.length * 40 + row.after;
  if ("virtualPrsRun" in row) return 280 + row.after;
  const { item } = row;
  let height: number;
  if (item.kind === "tool") {
    height = 38;
  } else if (item.role === "system") {
    height = 24;
  } else if (item.role === "reasoning") {
    height = 24 + item.text.split("\n").reduce((total, line) => total + wrapped(line.length, REPLY_CHARS), 0) * TEXT_LINE;
  } else if (item.role === "user") {
    const lines = item.text
      .split("\n")
      .reduce((total, line) => total + wrapped(line.length, BUBBLE_CHARS), 0);
    height = 31 + lines * TEXT_LINE + (item.images && item.images.length > 0 ? 140 : 0);
  } else {
    height = markdownHeight(item.text, REPLY_CHARS);
  }
  return height + (row.copyText ? 36 : 0) + (row.notice ? 60 : 0) + row.after;
}
