import {
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  GitBranch,
  Layers,
  Maximize2,
  MessageSquarePlus,
  Play,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useRef, useState, type ComponentType, type KeyboardEvent } from "react";
import type { PlanComment, PlanDocument, PlanRun, PlanStep } from "../lib/planExecute";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Overlay";
import { Markdown as ChatMarkdown } from "./Markdown";
import { isCoarsePointer, useTouchSelection } from "./useTouchSelection";

/** What draws the plan's text and its fullscreen view: the desktop's own, unless a screen brings others. */
type PlanMarkdown = ComponentType<{ text: string; allowHtmlDiagrams?: boolean }>;

type TextSelectionAnchor = {
  quote: string;
  section: string | null;
  x: number;
  y: number;
  /** Where the selection ends, for a touch screen: the system's own menu sits above it. */
  below: number;
};

function findSectionLabel(node: Node | null, root: HTMLElement): string | null {
  let current: HTMLElement | null = node instanceof HTMLElement ? node : node?.parentElement ?? null;
  while (current && current !== root) {
    const label = current.dataset.planSection;
    if (label) {
      return label;
    }
    current = current.parentElement;
  }
  return null;
}

function readSelectionIn(root: HTMLElement | null): TextSelectionAnchor | null {
  if (!root) return null;
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;
  const quote = selection.toString().trim();
  if (!quote) return null;
  const rect = range.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;
  const host = root.getBoundingClientRect();
  return {
    quote,
    section: findSectionLabel(range.startContainer, root),
    x: Math.max(12, Math.min(rect.left - host.left + rect.width / 2, host.width - 140)),
    y: Math.max(8, rect.top - host.top - 8),
    below: rect.bottom - host.top + 12,
  };
}

function StepItem({ step }: { step: PlanStep }) {
  const hasBeforeAfter = Boolean(step.behaviorBefore || step.behaviorAfter);
  return (
    <li
      className="rounded-cg-md border border-cg-line bg-cg-sidebar/50 px-3.5 py-3"
      data-plan-section={`Step #${step.order}: ${step.title}`}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="font-mono text-small font-semibold text-cg-accent">#{step.order}</span>
          <h4 className="text-ui font-semibold text-cg-ink">{step.title}</h4>
          <span className="font-mono text-small text-cg-muted">{step.id}</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-small">
          {step.mechanical ? (
            <span className="rounded-cg-sm bg-cg-tint px-1.5 py-0.5 text-cg-muted-strong">
              Mechanical
            </span>
          ) : null}
          {step.parallelGroup ? (
            <span className="inline-flex items-center gap-1 rounded-cg-sm bg-cg-accent-bg px-1.5 py-0.5 text-cg-accent">
              <Layers aria-hidden="true" size={11} />
              parallel: {step.parallelGroup}
            </span>
          ) : null}
          {step.dependsOn.length > 0 ? (
            <span className="inline-flex items-center gap-1 rounded-cg-sm bg-cg-tint px-1.5 py-0.5 font-mono text-cg-muted-strong">
              <GitBranch aria-hidden="true" size={11} />
              after {step.dependsOn.join(", ")}
            </span>
          ) : null}
        </div>
      </div>

      <p className="mt-1.5 text-small leading-relaxed text-cg-ink">{step.objective}</p>

      {hasBeforeAfter ? (
        <div className="mt-2.5 grid gap-2 rounded-cg-sm border border-cg-line bg-cg-panel p-2.5 text-small sm:grid-cols-2">
          {step.behaviorBefore ? (
            <div>
              <span className="font-semibold text-cg-muted">Before</span>
              <p className="mt-0.5 text-cg-muted-strong">{step.behaviorBefore}</p>
            </div>
          ) : null}
          {step.behaviorAfter ? (
            <div>
              <span className="inline-flex items-center gap-1 font-semibold text-cg-green">
                <ArrowRight aria-hidden="true" size={11} />
                After
              </span>
              <p className="mt-0.5 text-cg-ink">{step.behaviorAfter}</p>
            </div>
          ) : null}
        </div>
      ) : null}

      {step.filesPlanned.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {step.filesPlanned.map((file) => (
            <code
              key={file}
              className="rounded-cg-sm border border-cg-line bg-cg-panel px-1.5 py-0.5 font-mono text-[11px] text-cg-muted-strong"
            >
              {file}
            </code>
          ))}
        </div>
      ) : null}
    </li>
  );
}

function PlanBody({
  plan,
  steps,
  canComment,
  onAddComment,
  Markdown,
}: {
  Markdown: PlanMarkdown;
  plan: PlanDocument;
  steps: readonly PlanStep[];
  canComment: boolean;
  onAddComment: (quote: string, section: string | null, text: string) => void;
}) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<TextSelectionAnchor | null>(null);
  const [composing, setComposing] = useState(false);
  const [commentText, setCommentText] = useState("");

  const handleSelectEnd = useCallback(() => {
    if (!canComment || composing) return;
    const anchor = readSelectionIn(surfaceRef.current);
    setSelection(anchor);
  }, [canComment, composing]);
  useTouchSelection(handleSelectEnd, canComment);
  const touch = isCoarsePointer();

  function handleOpenComposer() {
    if (!selection) return;
    setComposing(true);
    setCommentText("");
  }

  function handleCancelComment() {
    setComposing(false);
    setSelection(null);
    setCommentText("");
    window.getSelection()?.removeAllRanges();
  }

  function handleSubmitComment() {
    const trimmed = commentText.trim();
    if (!selection || !trimmed) return;
    onAddComment(selection.quote, selection.section, trimmed);
    handleCancelComment();
  }

  function handleCommentKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      handleCancelComment();
    } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey || !event.shiftKey)) {
      event.preventDefault();
      handleSubmitComment();
    }
  }

  return (
    <div
      ref={surfaceRef}
      className="relative flex flex-col gap-5 px-4 py-4 select-text"
      onKeyUp={handleSelectEnd}
      onMouseUp={handleSelectEnd}
    >
      {canComment && selection ? (
        <div
          className={touch ? "absolute right-2 left-2 z-20 flex justify-center" : "absolute z-20 -translate-x-1/2 -translate-y-full"}
          style={touch ? { top: selection.below } : { left: selection.x, top: selection.y }}
          onMouseDown={(event) => {
            event.stopPropagation();
            // Pressing the button must not take the selection away before the press lands.
            if (!composing) event.preventDefault();
          }}
          onMouseUp={(event) => event.stopPropagation()}
        >
          {composing ? (
            <div
              aria-label="Add plan comment"
              className="w-80 max-w-[85vw] rounded-cg-md border border-cg-line-strong bg-cg-panel p-2.5 shadow-cg-pop"
              role="dialog"
            >
              <p className="line-clamp-2 border-l-2 border-cg-accent pl-2 text-[11px] text-cg-muted">
                “{selection.quote}”
              </p>
              <textarea
                autoFocus
                aria-label="Comment on selected plan text"
                className="mt-2 block w-full resize-none rounded-cg-sm border border-cg-line bg-cg-tint px-2.5 py-1.5 text-small text-cg-ink outline-none focus:border-cg-accent"
                placeholder="Write a comment to queue for the agent…"
                rows={2}
                value={commentText}
                onChange={(event) => setCommentText(event.currentTarget.value)}
                onKeyDown={handleCommentKeyDown}
              />
              <div className="mt-2 flex items-center justify-end gap-1.5">
                <Button size="sm" variant="quiet" onClick={handleCancelComment}>
                  Cancel
                </Button>
                <Button
                  disabled={!commentText.trim()}
                  size="sm"
                  variant="primary"
                  onClick={handleSubmitComment}
                >
                  Queue comment
                </Button>
              </div>
            </div>
          ) : (
            <button
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-cg-md border border-cg-line-strong bg-cg-primary px-2.5 py-1 text-small font-medium text-cg-on-primary shadow-cg-lift hover:bg-cg-primary-hover"
              type="button"
              onClick={handleOpenComposer}
            >
              <MessageSquarePlus aria-hidden="true" size={12} />
              Add comment
            </button>
          )}
        </div>
      ) : null}

      <div className="min-w-0 text-body leading-[1.65]" data-plan-section="Overview">
        <Markdown allowHtmlDiagrams text={plan.overview} />
      </div>

      {plan.functionalBehaviors.length > 0 || plan.nonFunctionalBehaviors.length > 0 ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {plan.functionalBehaviors.length > 0 ? (
            <div
              className="rounded-cg-md border border-cg-line bg-cg-sidebar/50 p-3"
              data-plan-section="Functional behaviors"
            >
              <h4 className="text-small font-semibold text-cg-ink">Functional behaviors</h4>
              <ul className="mt-1.5 list-disc space-y-1 pl-4 text-small text-cg-muted-strong">
                {plan.functionalBehaviors.map((item, index) => (
                  <li key={`${index}:${item}`}>{item}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {plan.nonFunctionalBehaviors.length > 0 ? (
            <div
              className="rounded-cg-md border border-cg-line bg-cg-sidebar/50 p-3"
              data-plan-section="Non-functional behaviors"
            >
              <h4 className="text-small font-semibold text-cg-ink">Non-functional behaviors</h4>
              <ul className="mt-1.5 list-disc space-y-1 pl-4 text-small text-cg-muted-strong">
                {plan.nonFunctionalBehaviors.map((item, index) => (
                  <li key={`${index}:${item}`}>{item}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}

      {plan.attentionPoints.length > 0 ? (
        <div
          className="rounded-cg-md border border-cg-line bg-cg-tint/70 p-3"
          data-plan-section="Attention points"
        >
          <h4 className="flex items-center gap-1.5 text-small font-semibold text-cg-amber-text">
            <AlertTriangle aria-hidden="true" size={13} />
            Attention points
          </h4>
          <ul className="mt-1.5 list-disc space-y-1 pl-4 text-small text-cg-ink">
            {plan.attentionPoints.map((item, index) => (
              <li key={`${index}:${item}`}>{item}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {plan.bodyMarkdown.trim() ? (
        <div className="min-w-0 text-body leading-[1.65]" data-plan-section="Diagrams & notes">
          <Markdown allowHtmlDiagrams text={plan.bodyMarkdown} />
        </div>
      ) : null}

      {steps.length > 0 ? (
        <div data-plan-section="Steps">
          <h4 className="mb-2 text-small font-semibold text-cg-muted-strong">
            Implementation steps ({steps.length})
          </h4>
          <ol className="flex flex-col gap-2.5">
            {steps.map((step) => (
              <StepItem key={step.id} step={step} />
            ))}
          </ol>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Dedicated Plan component rendered inside the Chat transcript:
 * - Expands to fullscreen
 * - Lets the developer select any text to queue comments via a contextual menu without interrupting reading
 * - Offers a direct "Execute plan" action while refining
 */
export function PlanCard({
  run,
  comments,
  busy,
  onAddComment,
  onRemoveComment,
  onExecute,
  Markdown = ChatMarkdown,
  Dialog: Fullscreen = Dialog,
}: {
  Markdown?: PlanMarkdown;
  Dialog?: typeof Dialog;
  run: PlanRun;
  comments: readonly PlanComment[];
  busy: boolean;
  onAddComment: (comment: Omit<PlanComment, "id" | "createdAt">) => void;
  onRemoveComment: (id: string) => void;
  onExecute: (run: PlanRun) => void;
}) {
  const plan = run.plan;
  const [expanded, setExpanded] = useState(false);
  const [collapsed, setCollapsed] = useState(run.phase === "reviewing" || run.phase === "ended");
  const [commentsOpen, setCommentsOpen] = useState(false);

  if (!plan) return null;

  const canComment = run.phase === "refining" || run.phase === "planning";
  const canExecute = run.phase === "refining" && !busy && run.steps.length > 0;
  const runComments = comments.filter((item) => item.runId === run.id);

  function handleAddComment(quote: string, section: string | null, text: string) {
    if (!plan) return;
    onAddComment({
      runId: run.id,
      version: plan.version,
      quote,
      section,
      text,
    });
  }

  return (
    <section
      aria-label={`Plan: ${plan.title}`}
      className="max-w-[680px] min-w-0 overflow-hidden rounded-cg-lg border border-cg-line bg-cg-panel"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-cg-line px-4 py-3">
        <button
          aria-expanded={!collapsed}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left max-sm:basis-full"
          type="button"
          onClick={() => setCollapsed((current) => !current)}
        >
          {collapsed ? (
            <ChevronRight aria-hidden="true" className="flex-none text-cg-muted" size={14} />
          ) : (
            <ChevronDown aria-hidden="true" className="flex-none text-cg-muted" size={14} />
          )}
          <ClipboardList aria-hidden="true" className="flex-none text-cg-accent" size={14} />
          <h3 className="min-w-0 truncate text-ui font-semibold text-cg-ink">{plan.title}</h3>
          <span className="flex-none rounded-cg-sm bg-cg-tint px-1.5 py-0.5 font-mono text-[11px] text-cg-muted-strong">
            v{plan.version}
          </span>
          <span className="flex-none text-small text-cg-muted">
            {run.steps.length} {run.steps.length === 1 ? "step" : "steps"}
          </span>
        </button>

        <div className="flex flex-none items-center gap-1.5">
          {canExecute ? (
            <Button size="sm" variant="primary" onClick={() => onExecute(run)}>
              <Play aria-hidden="true" size={11} />
              Execute plan
            </Button>
          ) : null}
          <Button
            aria-label="Expand plan to fullscreen"
            size="sm"
            variant="quiet"
            onClick={() => setExpanded(true)}
          >
            <Maximize2 aria-hidden="true" size={12} />
            Fullscreen
          </Button>
        </div>
      </div>

      {!collapsed ? (
        <>
          {canComment ? (
            <div className="border-b border-cg-line bg-cg-sidebar/60 px-4 py-1.5 text-[11px] text-cg-muted">
              Select any text below to queue a comment without interrupting your reading.
            </div>
          ) : null}
          <PlanBody
            Markdown={Markdown}
            canComment={canComment}
            plan={plan}
            steps={run.steps}
            onAddComment={handleAddComment}
          />
        </>
      ) : null}

      {runComments.length > 0 ? (
        <div className="border-t border-cg-line bg-cg-tint/60 px-4 py-2">
          <button
            aria-expanded={commentsOpen}
            className="flex w-full cursor-pointer items-center justify-between text-small font-medium text-cg-ink"
            type="button"
            onClick={() => setCommentsOpen((open) => !open)}
          >
            <span>
              {runComments.length} queued {runComments.length === 1 ? "comment" : "comments"}
            </span>
            <span className="text-cg-muted">{commentsOpen ? "Hide" : "Review"}</span>
          </button>
          {commentsOpen ? (
            <ul className="mt-2 flex flex-col gap-1.5">
              {runComments.map((item) => (
                <li
                  key={item.id}
                  className="flex items-start justify-between gap-2 rounded-cg-sm border border-cg-line bg-cg-panel px-2.5 py-2 text-small"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[11px] text-cg-muted">
                      “{item.quote}”{item.section ? ` · ${item.section}` : ""}
                    </p>
                    <p className="mt-0.5 text-cg-ink">{item.text}</p>
                  </div>
                  <button
                    aria-label="Remove queued comment"
                    className="grid h-6 w-6 flex-none cursor-pointer place-items-center rounded-cg-sm text-cg-muted hover:bg-cg-tint hover:text-cg-del-fg"
                    type="button"
                    onClick={() => onRemoveComment(item.id)}
                  >
                    <Trash2 aria-hidden="true" size={12} />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <Fullscreen
        className="m-auto flex h-[90vh] w-[min(1160px,94vw)] max-w-none flex-col overflow-hidden p-0"
        isOpen={expanded}
        label={`Plan: ${plan.title}`}
        size="full"
        onClose={() => setExpanded(false)}
      >
        <div className="flex items-center justify-between gap-3 border-b border-cg-line px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <ClipboardList aria-hidden="true" className="flex-none text-cg-accent" size={16} />
            <h2 className="truncate text-heading font-semibold text-cg-ink">{plan.title}</h2>
            <span className="rounded-cg-sm bg-cg-tint px-1.5 py-0.5 font-mono text-small text-cg-muted-strong">
              v{plan.version}
            </span>
            {runComments.length > 0 ? (
              <span className="rounded-cg-sm bg-cg-accent-bg px-2 py-0.5 text-small font-medium text-cg-accent">
                {runComments.length} queued {runComments.length === 1 ? "comment" : "comments"}
              </span>
            ) : null}
          </div>
          <div className="flex flex-none items-center gap-2">
            {canExecute ? (
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  setExpanded(false);
                  onExecute(run);
                }}
              >
                <Play aria-hidden="true" size={11} />
                Execute plan
              </Button>
            ) : null}
            <button
              aria-label="Close fullscreen plan"
              className="grid h-7 w-7 cursor-pointer place-items-center rounded-cg-sm text-cg-muted hover:bg-cg-line hover:text-cg-ink"
              type="button"
              onClick={() => setExpanded(false)}
            >
              <X aria-hidden="true" size={15} />
            </button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
          <div className="mx-auto max-w-[900px]">
            <PlanBody
              Markdown={Markdown}
              canComment={canComment}
              plan={plan}
              steps={run.steps}
              onAddComment={handleAddComment}
            />
          </div>
        </div>
      </Fullscreen>
    </section>
  );
}
