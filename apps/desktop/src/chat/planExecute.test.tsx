// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  formatApprovalPrompt,
  formatComposerReferencesPrompt,
  formatPlanCommentsPrompt,
  referenceLabel,
  type ComposerReference,
  type PlanComment,
  type PlanRun,
} from "../lib/planExecute";
import { PlanCard } from "./PlanCard";
import { PlanComposerBar } from "./PlanComposerBar";
import { PlanExecuteBar } from "./PlanExecuteBar";
import { PlanProgressCard } from "./PlanProgressCard";
import { withDecisionRows, type MessageRow } from "./rows";
import { VirtualPrsCard } from "./VirtualPrsCard";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function sampleRun(overrides: Partial<PlanRun> = {}): PlanRun {
  return {
    id: "run-1",
    sessionId: "s1",
    phase: "refining",
    plan: {
      version: 1,
      title: "Add rate limiting",
      overview: "Introduces a token bucket limiter.\n\n```html\n<div>Diagram</div>\n```",
      functionalBehaviors: ["Returns HTTP 429 when burst is exceeded"],
      nonFunctionalBehaviors: ["Adds under 1ms p99 latency"],
      attentionPoints: ["Requires synchronized clock across nodes"],
      bodyMarkdown: "",
    },
    steps: [
      {
        id: "s1",
        order: 1,
        title: "Core token bucket",
        objective: "Implement in-memory token bucket state",
        summary: "Added TokenBucket struct and unit tests.",
        filesPlanned: ["src/limit.rs", "src/lib.rs"],
        mechanical: false,
        dependsOn: [],
        parallelGroup: "core",
        behaviorBefore: "Requests are never throttled.",
        behaviorAfter: "Requests above rate return HTTP 429.",
        status: "done",
        subagent: "codex",
        startedAt: "2026-12-20T10:00:00Z",
        finishedAt: "2026-12-20T10:05:00Z",
        repositories: [
          {
            repositoryId: "r1",
            worktreeId: "w1",
            name: "api",
            baseRev: "base1",
            headRev: "head1",
            files: [
              {
                path: "src/limit.rs",
                old_path: null,
                change: "added",
                additions: 48,
                deletions: 0,
                binary: false,
              },
            ],
          },
        ],
      },
      {
        id: "s2",
        order: 2,
        title: "HTTP middleware",
        objective: "Attach limiter middleware to public routes",
        summary: "Wired middleware into router.",
        filesPlanned: ["src/router.rs"],
        mechanical: false,
        dependsOn: ["s1"],
        parallelGroup: null,
        behaviorBefore: null,
        behaviorAfter: null,
        status: "pending",
        subagent: null,
        startedAt: null,
        finishedAt: null,
        repositories: [
          {
            repositoryId: "r1",
            worktreeId: "w1",
            name: "api",
            baseRev: "head1",
            headRev: "head2",
            files: [
              {
                path: "src/router.rs",
                old_path: null,
                change: "modified",
                additions: 12,
                deletions: 2,
                binary: false,
              },
            ],
          },
        ],
      },
    ],
    planTurnId: "t1",
    reviewTurnId: "t2",
    integrationSummary: "Merged all steps and ran cargo test (100% passing).",
    createdAt: "2026-12-20T10:00:00Z",
    updatedAt: "2026-12-20T10:10:00Z",
    ...overrides,
  };
}

describe("Plan & Execute prompt formatters", () => {
  it("formats queued plan comments into a single refinement message", () => {
    const comments: PlanComment[] = [
      {
        id: "c1",
        runId: "run-1",
        version: 1,
        quote: "Returns HTTP 429",
        section: "Functional behaviors",
        text: "Include Retry-After header too.",
        createdAt: "2026-12-20T10:00:00Z",
      },
      {
        id: "c2",
        runId: "run-1",
        version: 1,
        quote: "src/limit.rs",
        section: "Step #1: Core token bucket",
        text: "Split storage trait from implementation.",
        createdAt: "2026-12-20T10:01:00Z",
      },
    ];
    const prompt = formatPlanCommentsPrompt("Add rate limiting", 1, comments, "Keep diffs small.");
    expect(prompt).toContain("[Plan review — Add rate limiting (v1) · 2 comments]");
    expect(prompt).toContain('1. On "Returns HTTP 429" (Functional behaviors):');
    expect(prompt).toContain("Include Retry-After header too.");
    expect(prompt).toContain("Additional note:\nKeep diffs small.");
    expect(prompt).toContain("plan_write");
  });

  it("formats approval and structured Virtual PR references cleanly", () => {
    expect(formatApprovalPrompt("Add rate limiting", 2)).toContain("2 steps");
    const refs: ComposerReference[] = [
      { id: "1", kind: "pr", runId: "r", stepId: "s1", prNumber: 1, title: "Core token bucket" },
      { id: "2", kind: "file", runId: "r", stepId: "s2", prNumber: 2, title: "HTTP middleware", path: "src/router.rs" },
      {
        id: "3",
        kind: "snippet",
        runId: "r",
        stepId: "s1",
        prNumber: 1,
        title: "Core token bucket",
        path: "src/limit.rs",
        startLine: 10,
        endLine: 18,
        excerpt: "fn allow(&mut self) -> bool",
      },
    ];
    expect(referenceLabel(refs[0])).toBe("PR #1 · Core token bucket");
    expect(referenceLabel(refs[1])).toBe("PR #2 · src/router.rs");
    expect(referenceLabel(refs[2])).toBe("PR #1 · src/limit.rs:10-18");

    const prompt = formatComposerReferencesPrompt(refs, "Can we make this lock-free?");
    expect(prompt).toContain("[Virtual PR references]");
    expect(prompt).toContain("Virtual PR #1 (s1): Core token bucket");
    expect(prompt).toContain("`src/limit.rs` lines 10-18:");
    expect(prompt).toContain("fn allow(&mut self) -> bool");
    expect(prompt).toContain("Can we make this lock-free?");
  });
});

describe("Plan & Execute UI components", () => {
  let root: Root | null = null;
  let host: HTMLElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
  });

  it("renders PlanCard with behaviors, attention points, before/after, sandboxed HTML diagram and Execute action", () => {
    const html = renderToStaticMarkup(
      <PlanCard
        busy={false}
        comments={[]}
        run={sampleRun()}
        onAddComment={() => {}}
        onExecute={() => {}}
        onRemoveComment={() => {}}
      />,
    );
    expect(html).toContain("Add rate limiting");
    expect(html).toContain("Functional behaviors");
    expect(html).toContain("Non-functional behaviors");
    expect(html).toContain("Attention points");
    expect(html).toContain("Requests are never throttled.");
    expect(html).toContain("Requests above rate return HTTP 429.");
    expect(html).toContain("parallel: core");
    expect(html).toContain("after s1");
    expect(html).toContain("Execute plan");
    expect(html).toContain("Fullscreen");
    expect(html).toContain('sandbox=""');
  });

  it("renders PlanProgressCard with progress only and no review controls", () => {
    const html = renderToStaticMarkup(
      <PlanProgressCard run={sampleRun({ phase: "integrating" })} />,
    );
    expect(html).toContain("Integrating &amp; validating");
    expect(html).toContain("Core token bucket");
    expect(html).toContain("codex");
    expect(html).not.toContain("Add to chat");
    expect(html).not.toContain("Approve");
  });

  it("renders PlanExecuteBar showing the five-stage lifecycle", () => {
    const html = renderToStaticMarkup(
      <PlanExecuteBar ending={false} run={sampleRun({ phase: "executing" })} onEnd={() => {}} />,
    );
    for (const stage of ["Plan", "Refine", "Execute", "Integrate", "Review"]) {
      expect(html).toContain(stage);
    }
    expect(html).toContain('aria-current="step"');
  });

  it("renders PlanComposerBar with Resolve N comments contextual action and Virtual PR chips", () => {
    const resolve = vi.fn();
    const removeRef = vi.fn();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    const comments: PlanComment[] = [
      { id: "1", runId: "run-1", version: 1, quote: "a", section: null, text: "fix a", createdAt: "" },
      { id: "2", runId: "run-1", version: 1, quote: "b", section: null, text: "fix b", createdAt: "" },
      { id: "3", runId: "run-1", version: 1, quote: "c", section: null, text: "fix c", createdAt: "" },
    ];
    const refs: ComposerReference[] = [
      { id: "ref-1", kind: "pr", runId: "run-1", stepId: "s1", prNumber: 1, title: "Core token bucket" },
    ];
    act(() =>
      root!.render(
        <PlanComposerBar
          comments={comments}
          disabled={false}
          references={refs}
          onClearComments={() => {}}
          onRemoveReference={removeRef}
          onResolveComments={resolve}
        />,
      ),
    );
    const resolveButton = [...host.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Resolve 3 comments"),
    );
    expect(resolveButton).toBeTruthy();
    act(() => resolveButton!.click());
    expect(resolve).toHaveBeenCalledOnce();

    const removeButton = host.querySelector<HTMLButtonElement>('button[aria-label^="Remove reference"]');
    expect(removeButton).toBeTruthy();
    act(() => removeButton!.click());
    expect(removeRef).toHaveBeenCalledWith("ref-1");
  });

  it("navigates VirtualPrsCard, triggers Add to chat without approval controls", () => {
    const added = vi.fn();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() =>
      root!.render(
        <VirtualPrsCard
          run={sampleRun({ phase: "reviewing" })}
          sessionId="s1"
          onAddReference={added}
        />,
      ),
    );

    expect(host.textContent).toContain("Virtual PRs");
    expect(host.textContent).toContain("Core token bucket");
    expect(host.textContent).toContain("src/limit.rs");
    expect(host.textContent).not.toContain("Approve");
    expect(host.textContent).not.toContain("Reject");
    expect(host.textContent).not.toContain("Request changes");

    // Click PR-level Add to chat
    const addButtons = [...host.querySelectorAll("button")].filter((btn) =>
      btn.textContent?.includes("Add to chat"),
    );
    expect(addButtons.length).toBeGreaterThanOrEqual(2);
    act(() => addButtons[0].click());
    expect(added).toHaveBeenCalledWith({
      kind: "pr",
      runId: "run-1",
      stepId: "s1",
      prNumber: 1,
      title: "Core token bucket",
    });

    // Click file-level Add to chat
    act(() => addButtons[1].click());
    expect(added).toHaveBeenCalledWith({
      kind: "file",
      runId: "run-1",
      stepId: "s1",
      prNumber: 1,
      title: "Core token bucket",
      path: "src/limit.rs",
      repoName: undefined,
    });

    // Navigate to Virtual PR #2
    const nextBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Next Virtual PR"]');
    act(() => nextBtn!.click());
    expect(host.textContent).toContain("HTTP middleware");
    expect(host.textContent).toContain("src/router.rs");
  });

  it("anchors PlanRow, hides review cards during execution, and renders single VirtualPrsRow after completion", () => {
    const msgRow = (id: string, turnId: string): MessageRow => ({
      key: id,
      item: { kind: "message", id, role: "assistant", text: "ok", turnId },
      after: 0,
      notice: false,
    });
    const base = [msgRow("m1", "t1"), msgRow("m2", "t2")];

    const executingRows = withDecisionRows(
      base,
      [],
      false,
      [
        {
          id: "ch1",
          sessionId: "s1",
          turnId: "t2",
          createdAt: "",
          repositories: [],
        },
      ],
      [sampleRun({ phase: "executing" })],
    );
    expect(executingRows.some((row) => "planRun" in row)).toBe(true);
    expect(executingRows.some((row) => "progressRun" in row)).toBe(true);
    expect(executingRows.some((row) => "changes" in row)).toBe(false);
    expect(executingRows.some((row) => "virtualPrsRun" in row)).toBe(false);

    const reviewRows = withDecisionRows(
      base,
      [],
      false,
      [],
      [sampleRun({ phase: "reviewing" })],
    );
    expect(reviewRows.some((row) => "planRun" in row)).toBe(true);
    expect(reviewRows.some((row) => "progressRun" in row)).toBe(false);
    expect(reviewRows.filter((row) => "virtualPrsRun" in row)).toHaveLength(1);
  });
});
