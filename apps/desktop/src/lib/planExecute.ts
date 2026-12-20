import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";
import type { ChangeRepo } from "./insights";
import { useInsightEvents } from "./useInsightEvents";
import type { SessionId } from "./workspace";

export type PlanPhase =
  | "idle"
  | "planning"
  | "refining"
  | "executing"
  | "integrating"
  | "reviewing"
  | "ended";

export type PlanStepStatus = "pending" | "in_progress" | "done" | "failed" | "skipped";

export type PlanStep = {
  id: string;
  order: number;
  title: string;
  objective: string;
  summary: string | null;
  filesPlanned: string[];
  mechanical: boolean;
  dependsOn: string[];
  parallelGroup: string | null;
  behaviorBefore: string | null;
  behaviorAfter: string | null;
  status: PlanStepStatus;
  subagent: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  repositories: ChangeRepo[];
};

export type PlanDocument = {
  version: number;
  title: string;
  overview: string;
  functionalBehaviors: string[];
  nonFunctionalBehaviors: string[];
  attentionPoints: string[];
  bodyMarkdown: string;
};

export type PlanRun = {
  id: string;
  sessionId: SessionId;
  phase: PlanPhase;
  plan: PlanDocument | null;
  steps: PlanStep[];
  planTurnId: string | null;
  reviewTurnId: string | null;
  integrationSummary: string | null;
  createdAt: string;
  updatedAt: string;
};

/** A comment queued by the developer while reading the Plan component. */
export type PlanComment = {
  id: string;
  runId: string;
  version: number;
  quote: string;
  section: string | null;
  text: string;
  createdAt: string;
};

/** A structured reference added to the composer from a Virtual PR, file, or code selection. */
export type ComposerReferenceDraft =
  | {
      kind: "pr";
      runId: string;
      stepId: string;
      prNumber: number;
      title: string;
    }
  | {
      kind: "file";
      runId: string;
      stepId: string;
      prNumber: number;
      title: string;
      path: string;
      repoName?: string;
    }
  | {
      kind: "snippet";
      runId: string;
      stepId: string;
      prNumber: number;
      title: string;
      path: string;
      repoName?: string;
      startLine: number | null;
      endLine: number | null;
      excerpt: string;
    };

export type ComposerReference = ComposerReferenceDraft & { id: string };

export function planExecuteList(sessionId: SessionId): Promise<PlanRun[]> {
  return invoke<PlanRun[]>("plan_execute_list", { sessionId });
}

export function planExecuteStart(sessionId: SessionId): Promise<PlanRun> {
  return invoke<PlanRun>("plan_execute_start", { sessionId });
}

export function planExecuteEnd(sessionId: SessionId): Promise<PlanRun | null> {
  return invoke<PlanRun | null>("plan_execute_end", { sessionId });
}

export function planExecuteApprove(sessionId: SessionId, runId: string | null = null): Promise<PlanRun> {
  return invoke<PlanRun>("plan_execute_approve", { sessionId, runId });
}

export function planExecuteDiff(
  sessionId: SessionId,
  runId: string,
  stepId: string,
  repo: ChangeRepo,
  path: string,
): Promise<string> {
  return invoke<string>("plan_execute_diff", {
    sessionId,
    runId,
    stepId,
    worktreeId: repo.worktreeId,
    baseRev: repo.baseRev,
    headRev: repo.headRev,
    path,
  });
}

export function isPlanPhaseActive(phase: PlanPhase): boolean {
  return phase !== "ended";
}

export function isPlanPhaseExecuting(phase: PlanPhase): boolean {
  return phase === "executing" || phase === "integrating";
}

const NONE: PlanRun[] = [];

/** Live Plan & Execute runs of a chat, kept current through insight events. */
export function usePlanExecute(sessionId: SessionId | null): {
  runs: readonly PlanRun[];
  active: PlanRun | null;
  reload: () => void;
} {
  const [runs, setRuns] = useState<PlanRun[]>(NONE);
  const load = useCallback(() => {
    if (!sessionId) {
      setRuns(NONE);
      return;
    }
    planExecuteList(sessionId)
      .then((list) => setRuns(list.length === 0 ? NONE : list))
      .catch(() => undefined);
  }, [sessionId]);

  useEffect(() => {
    setRuns(NONE);
    load();
  }, [load]);

  useInsightEvents((event) => {
    if ((event.type === "planExecute" || event.type === "cleared") && event.sessionId === sessionId) {
      load();
    }
  });

  const active = [...runs].reverse().find((run) => isPlanPhaseActive(run.phase)) ?? null;
  return { runs, active, reload: load };
}

function commentsKey(sessionId: SessionId): string {
  return `ataraxia.planComments:${sessionId}`;
}

export function loadPlanComments(sessionId: SessionId): PlanComment[] {
  try {
    const raw = window.localStorage.getItem(commentsKey(sessionId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PlanComment[]) : [];
  } catch {
    return [];
  }
}

export function savePlanComments(sessionId: SessionId, comments: readonly PlanComment[]): void {
  try {
    if (comments.length === 0) {
      window.localStorage.removeItem(commentsKey(sessionId));
    } else {
      window.localStorage.setItem(commentsKey(sessionId), JSON.stringify(comments));
    }
  } catch {
    // Storage quota or unavailable in tests: ignore silently.
  }
}

/** Formats all queued plan comments into a single structured message for the agent. */
export function formatPlanCommentsPrompt(
  planTitle: string,
  version: number,
  comments: readonly PlanComment[],
  extraNote = "",
): string {
  const count = comments.length;
  const header = `[Plan review — ${planTitle} (v${version}) · ${count} ${count === 1 ? "comment" : "comments"}]`;
  const lines = comments.map((item, index) => {
    const where = item.section ? ` (${item.section})` : "";
    const excerpt = item.quote.replace(/\s+/g, " ").trim();
    const quoted = excerpt ? `On "${excerpt.length > 220 ? `${excerpt.slice(0, 219)}…` : excerpt}"${where}:` : `Note${where}:`;
    return `${index + 1}. ${quoted}\n   ${item.text.trim()}`;
  });
  const parts = [header, lines.join("\n\n")];
  const note = extraNote.trim();
  if (note) {
    parts.push(`Additional note:\n${note}`);
  }
  parts.push("Please address these comments and update the plan with `plan_write`.");
  return parts.join("\n\n");
}

/** Message sent when the developer validates the plan and launches autonomous execution. */
export function formatApprovalPrompt(planTitle: string, stepCount: number): string {
  return `[Plan validated — ${planTitle}]\nThe plan (${stepCount} ${stepCount === 1 ? "step" : "steps"}) is approved. Begin executing autonomously: track each step with \`plan_step_start\` and \`plan_step_complete\`, integrate and validate, then call \`plan_finish\` to present the Virtual PRs.`;
}

/** Short label shown on a composer reference chip. */
export function referenceLabel(ref: ComposerReference): string {
  if (ref.kind === "pr") {
    return `PR #${ref.prNumber} · ${ref.title}`;
  }
  const fullPath = ref.repoName ? `${ref.repoName}/${ref.path}` : ref.path;
  if (ref.kind === "file") {
    return `PR #${ref.prNumber} · ${fullPath}`;
  }
  const lineRange =
    ref.startLine !== null
      ? ref.endLine !== null && ref.endLine !== ref.startLine
        ? `:${ref.startLine}-${ref.endLine}`
        : `:${ref.startLine}`
      : "";
  return `PR #${ref.prNumber} · ${fullPath}${lineRange}`;
}

/** Formats structured Virtual PR references ahead of the developer's chat message. */
export function formatComposerReferencesPrompt(
  refs: readonly ComposerReference[],
  message: string,
): string {
  if (refs.length === 0) return message;
  const blocks = refs.map((ref) => {
    if (ref.kind === "pr") {
      return `- Virtual PR #${ref.prNumber} (${ref.stepId}): ${ref.title}`;
    }
    const fullPath = ref.repoName ? `${ref.repoName}/${ref.path}` : ref.path;
    if (ref.kind === "file") {
      return `- Virtual PR #${ref.prNumber} (${ref.title}) · File: \`${fullPath}\``;
    }
    const range =
      ref.startLine !== null
        ? ref.endLine !== null && ref.endLine !== ref.startLine
          ? ` lines ${ref.startLine}-${ref.endLine}`
          : ` line ${ref.startLine}`
        : "";
    return `- Virtual PR #${ref.prNumber} (${ref.title}) · \`${fullPath}\`${range}:\n\`\`\`\n${ref.excerpt}\n\`\`\``;
  });
  const prefix = `[Virtual PR references]\n${blocks.join("\n")}`;
  const body = message.trim();
  return body ? `${prefix}\n\n${body}` : prefix;
}
