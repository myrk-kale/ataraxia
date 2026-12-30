import {
  ChevronLeft,
  ChevronRight,
  FileCode2,
  GitPullRequest,
  Maximize2,
  MessageSquarePlus,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import type { ChangeRepo, ChangedFile, FileChange } from "../lib/insights";
import {
  planExecuteDiff,
  type ComposerReferenceDraft,
  type PlanRun,
  type PlanStep,
} from "../lib/planExecute";
import { errorText } from "../lib/useInsightEvents";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Overlay";
import { parseUnifiedDiff, sideBySide, type DiffHunk } from "./diffHunks";
import { isCoarsePointer, useTouchSelection } from "./useTouchSelection";

/** Reads one file's diff of a step: through the app's own command, unless a screen reads it another way. */
type LoadDiff = typeof planExecuteDiff;

const CHANGE_LABEL: Record<FileChange, string> = {
  added: "Added",
  modified: "Modified",
  deleted: "Deleted",
  renamed: "Renamed",
};

type StepFileEntry = { repo: ChangeRepo; file: ChangedFile };

function entriesOfStep(step: PlanStep): StepFileEntry[] {
  return step.repositories.flatMap((repo) => repo.files.map((file) => ({ repo, file })));
}

function stepTotals(entries: readonly StepFileEntry[]): { additions: number; deletions: number } {
  return entries.reduce(
    (sum, { file }) => ({
      additions: sum.additions + file.additions,
      deletions: sum.deletions + file.deletions,
    }),
    { additions: 0, deletions: 0 },
  );
}

function Counts({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <span className="flex-none font-mono tabular-nums">
      <span className="text-cg-add-fg">+{additions}</span>{" "}
      <span className="text-cg-del-fg">-{deletions}</span>
    </span>
  );
}

type DiffState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "failed"; message: string }
  | { kind: "ready"; hunks: DiffHunk[] };

function useVirtualPrDiff(
  sessionId: string,
  runId: string,
  stepId: string,
  entry: StepFileEntry | null,
  active: boolean,
  loadDiff: LoadDiff,
): DiffState {
  const [diff, setDiff] = useState<DiffState>({ kind: "idle" });
  const key = entry
    ? `${sessionId}:${runId}:${stepId}:${entry.repo.worktreeId}:${entry.repo.baseRev}:${entry.repo.headRev}:${entry.file.path}`
    : "";

  useEffect(() => {
    if (!active || !entry || entry.file.binary) return;
    let current = true;
    setDiff({ kind: "loading" });
    loadDiff(sessionId, runId, stepId, entry.repo, entry.file.path)
      .then((text) => {
        if (current) setDiff({ kind: "ready", hunks: parseUnifiedDiff(text) });
      })
      .catch((error: unknown) => {
        if (current) setDiff({ kind: "failed", message: errorText(error) });
      });
    return () => {
      current = false;
    };
  }, [active, key]);

  return diff;
}

type CodeSelection = {
  excerpt: string;
  startLine: number | null;
  endLine: number | null;
  x: number;
  y: number;
  below: number;
};

function findLineNumber(node: Node | null, root: HTMLElement): number | null {
  let current: HTMLElement | null = node instanceof HTMLElement ? node : node?.parentElement ?? null;
  while (current && current !== root) {
    const raw = current.dataset.diffLine;
    if (raw) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    current = current.parentElement;
  }
  return null;
}

function SelectableDiff({
  diff,
  binary,
  onAddSnippet,
}: {
  diff: DiffState;
  binary: boolean;
  onAddSnippet: (excerpt: string, startLine: number | null, endLine: number | null) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState<CodeSelection | null>(null);

  const readSelection = useCallback(() => {
    const root = containerRef.current;
    if (!root) return;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      setPicked(null);
      return;
    }
    const range = selection.getRangeAt(0);
    if (!root.contains(range.commonAncestorContainer)) {
      setPicked(null);
      return;
    }
    const excerpt = selection.toString().trim();
    if (!excerpt) {
      setPicked(null);
      return;
    }
    const rect = range.getBoundingClientRect();
    const host = root.getBoundingClientRect();
    const startLine = findLineNumber(range.startContainer, root);
    const endLine = findLineNumber(range.endContainer, root);
    const orderedStart =
      startLine !== null && endLine !== null ? Math.min(startLine, endLine) : startLine ?? endLine;
    const orderedEnd =
      startLine !== null && endLine !== null ? Math.max(startLine, endLine) : endLine ?? startLine;

    setPicked({
      excerpt,
      startLine: orderedStart,
      endLine: orderedEnd,
      x: Math.max(60, Math.min(rect.left - host.left + rect.width / 2, host.width - 70)),
      y: Math.max(6, rect.top - host.top - 6),
      below: rect.bottom - host.top + 12,
    });
  }, []);
  useTouchSelection(readSelection);
  const touch = isCoarsePointer();

  if (binary) {
    return <p className="px-3.5 py-3 text-small text-cg-muted">Binary file: no text diff available.</p>;
  }
  if (diff.kind === "loading" || diff.kind === "idle") {
    return <p className="px-3.5 py-3 text-small text-cg-muted">Loading isolated diff…</p>;
  }
  if (diff.kind === "failed") {
    return (
      <p className="px-3.5 py-3 text-small text-cg-del-fg" role="alert">
        Could not load diff: {diff.message}
      </p>
    );
  }
  if (diff.hunks.length === 0) {
    return <p className="px-3.5 py-3 text-small text-cg-muted">No text hunks recorded for this file.</p>;
  }

  return (
    <div
      ref={containerRef}
      className="relative px-3.5 py-3 select-text"
      onMouseUp={readSelection}
    >
      {picked ? (
        <div
          className={touch ? "absolute right-2 left-2 z-20 flex justify-center" : "absolute z-20 -translate-x-1/2 -translate-y-full"}
          style={touch ? { top: picked.below } : { left: picked.x, top: picked.y }}
          onMouseDown={(event) => {
            event.stopPropagation();
            event.preventDefault();
          }}
          onMouseUp={(event) => event.stopPropagation()}
        >
          <button
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-cg-md border border-cg-line-strong bg-cg-primary px-2.5 py-1 text-small font-medium text-cg-on-primary shadow-cg-lift hover:bg-cg-primary-hover"
            type="button"
            onClick={() => {
              onAddSnippet(picked.excerpt, picked.startLine, picked.endLine);
              setPicked(null);
              window.getSelection()?.removeAllRanges();
            }}
          >
            <MessageSquarePlus aria-hidden="true" size={12} />
            Add to chat
          </button>
        </div>
      ) : null}

      <div className="mb-1.5 grid grid-cols-2 gap-2 text-small font-semibold text-cg-muted max-sm:hidden">
        <span>Before</span>
        <span>After</span>
      </div>
      <div className="flex flex-col gap-2.5 font-mono text-small leading-5">
        {diff.hunks.map((hunk) => (
          <section
            key={`${hunk.oldStart}:${hunk.newStart}`}
            aria-label={`Lines from ${hunk.newStart}`}
            className="overflow-hidden rounded-cg-sm border border-cg-line"
          >
            <div className="border-b border-cg-line bg-cg-sidebar px-2.5 py-1 text-cg-muted">
              {hunk.header}
            </div>
            {sideBySide(hunk).map((row, at) => (
              <div key={at} className="grid grid-cols-2 divide-x divide-cg-line max-sm:grid-cols-1 max-sm:divide-x-0">
                <DiffCell cell={row.left} repeated={row.left?.kind === "context"} />
                <DiffCell cell={row.right} />
              </div>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}

function DiffCell({
  cell,
  repeated = false,
}: {
  cell: { no: number; text: string; kind: "add" | "del" | "context" } | null;
  /** The other column says the same: one column shows it once. */
  repeated?: boolean;
}) {
  const tone =
    cell === null
      ? "bg-cg-sidebar/40"
      : cell.kind === "add"
        ? "bg-cg-add-bg"
        : cell.kind === "del"
          ? "bg-cg-del-bg"
          : "";
  return (
    <div className={`flex min-w-0 gap-2 px-2 ${tone} ${cell === null || repeated ? "max-sm:hidden" : ""}`} data-diff-line={cell?.no ?? undefined}>
      <span aria-hidden="true" className="w-8 flex-none text-right text-cg-muted select-none">
        {cell?.no ?? ""}
      </span>
      <span className="min-w-0 flex-1 break-words whitespace-pre-wrap text-cg-ink">
        {cell?.text ?? ""}
      </span>
    </div>
  );
}

function VirtualPrFileRow({
  sessionId,
  runId,
  step,
  entry,
  showRepository,
  defaultOpen,
  onAddReference,
  loadDiff,
}: {
  loadDiff: LoadDiff;
  sessionId: string;
  runId: string;
  step: PlanStep;
  entry: StepFileEntry;
  showRepository: boolean;
  defaultOpen: boolean;
  onAddReference: (ref: ComposerReferenceDraft) => void;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const diff = useVirtualPrDiff(sessionId, runId, step.id, entry, open, loadDiff);
  const displayName = showRepository ? `${entry.repo.name}/${entry.file.path}` : entry.file.path;

  function addFileToChat() {
    onAddReference({
      kind: "file",
      runId,
      stepId: step.id,
      prNumber: step.order,
      title: step.title,
      path: entry.file.path,
      repoName: showRepository ? entry.repo.name : undefined,
    });
  }

  return (
    <li className="border-t border-cg-line first:border-t-0">
      <div
        className="flex items-center gap-1 pr-2"
        onContextMenu={(event: MouseEvent<HTMLDivElement>) => {
          event.preventDefault();
          addFileToChat();
        }}
      >
        <button
          aria-expanded={open}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 py-2.5 pl-3.5 text-left text-small hover:bg-cg-sidebar"
          type="button"
          onClick={() => setOpen((current) => !current)}
        >
          <ChevronRight
            aria-hidden="true"
            className={`flex-none text-cg-muted transition-transform ${open ? "rotate-90" : ""}`}
            size={13}
          />
          <FileCode2 aria-hidden="true" className="flex-none text-cg-muted" size={13} />
          <span className="min-w-0 flex-1 truncate font-mono text-cg-ink" title={displayName}>
            {displayName}
          </span>
          <span className="flex-none text-cg-muted max-sm:hidden">{CHANGE_LABEL[entry.file.change]}</span>
          <Counts additions={entry.file.additions} deletions={entry.file.deletions} />
        </button>
        <button
          aria-label={`Add ${displayName} to chat`}
          className="inline-flex flex-none cursor-pointer items-center gap-1 rounded-cg-sm px-2 py-1 text-[11px] text-cg-muted-strong hover:bg-cg-tint hover:text-cg-ink"
          title="Add file reference to chat"
          type="button"
          onClick={addFileToChat}
        >
          <MessageSquarePlus aria-hidden="true" size={12} />
          <span className="max-sm:hidden">Add to chat</span>
        </button>
      </div>
      {open ? (
        <SelectableDiff
          binary={entry.file.binary}
          diff={diff}
          onAddSnippet={(excerpt, startLine, endLine) =>
            onAddReference({
              kind: "snippet",
              runId,
              stepId: step.id,
              prNumber: step.order,
              title: step.title,
              path: entry.file.path,
              repoName: showRepository ? entry.repo.name : undefined,
              startLine,
              endLine,
              excerpt,
            })
          }
        />
      ) : null}
    </li>
  );
}

function VirtualPrDetail({
  sessionId,
  runId,
  step,
  defaultExpandFirst,
  onAddReference,
  loadDiff,
}: {
  loadDiff: LoadDiff;
  sessionId: string;
  runId: string;
  step: PlanStep;
  defaultExpandFirst: boolean;
  onAddReference: (ref: ComposerReferenceDraft) => void;
}) {
  const entries = useMemo(() => entriesOfStep(step), [step]);
  const { additions, deletions } = stepTotals(entries);
  const severalRepos = step.repositories.length > 1;

  function addPrToChat() {
    onAddReference({
      kind: "pr",
      runId,
      stepId: step.id,
      prNumber: step.order,
      title: step.title,
    });
  }

  return (
    <div className="flex min-w-0 flex-col">
      <div
        className="flex flex-wrap items-start justify-between gap-3 border-b border-cg-line bg-cg-sidebar/40 px-4 py-3.5"
        onContextMenu={(event: MouseEvent<HTMLDivElement>) => {
          event.preventDefault();
          addPrToChat();
        }}
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-small font-semibold text-cg-accent">
              PR #{step.order}
            </span>
            <h4 className="text-ui font-semibold text-cg-ink">{step.title}</h4>
            {entries.length > 0 ? (
              <span className="text-small text-cg-muted">
                · {entries.length} {entries.length === 1 ? "file" : "files"}{" "}
                <Counts additions={additions} deletions={deletions} />
              </span>
            ) : null}
          </div>
          <p className="mt-1 text-small text-cg-muted-strong">
            <span className="font-medium text-cg-ink">Objective:</span> {step.objective}
          </p>
          {step.summary ? (
            <p className="mt-1 text-small text-cg-ink">
              <span className="font-medium text-cg-muted-strong">Summary:</span> {step.summary}
            </p>
          ) : null}
        </div>
        <Button size="sm" variant="quiet" onClick={addPrToChat}>
          <MessageSquarePlus aria-hidden="true" size={12} />
          Add to chat
        </Button>
      </div>

      {entries.length === 0 ? (
        <p className="px-4 py-4 text-small text-cg-muted">
          No file diff snapshot recorded for this step.
        </p>
      ) : (
        <ul>
          {entries.map((entry, index) => (
            <VirtualPrFileRow
              loadDiff={loadDiff}
              key={`${step.id}:${entry.repo.repositoryId}:${entry.file.path}`}
              defaultOpen={defaultExpandFirst && index === 0}
              entry={entry}
              runId={runId}
              sessionId={sessionId}
              showRepository={severalRepos}
              step={step}
              onAddReference={onAddReference}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Single unified Virtual PRs component presented in the Chat once Plan & Execute finishes:
 * - One Virtual PR per plan step with objective, summary, modified files and isolated diff
 * - Navigate between Virtual PRs and expand to fullscreen
 * - Contextual "Add to chat" action on any Virtual PR, file, or selected code snippet
 * - No formal approve / reject / request-changes workflow: discussion happens naturally in chat
 */
export function VirtualPrsCard({
  run,
  sessionId,
  onAddReference,
  loadDiff = planExecuteDiff,
  Dialog: Fullscreen = Dialog,
}: {
  loadDiff?: LoadDiff;
  Dialog?: typeof Dialog;
  run: PlanRun;
  sessionId: string;
  onAddReference: (ref: ComposerReferenceDraft) => void;
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);

  const steps = run.steps;
  const clampedIndex = Math.min(activeIndex, Math.max(0, steps.length - 1));
  const currentStep = steps[clampedIndex] ?? null;

  const summary = useMemo(() => {
    const allEntries = steps.flatMap(entriesOfStep);
    return {
      files: allEntries.length,
      ...stepTotals(allEntries),
    };
  }, [steps]);

  if (steps.length === 0 || !currentStep) {
    return null;
  }

  return (
    <section
      aria-label="Virtual PRs"
      className="max-w-[680px] min-w-0 overflow-hidden rounded-cg-lg border border-cg-line bg-cg-panel"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-cg-line px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <GitPullRequest aria-hidden="true" className="flex-none text-cg-accent" size={15} />
          <h3 className="text-ui font-semibold text-cg-ink">Virtual PRs</h3>
          <span className="text-small text-cg-muted">
            {steps.length} {steps.length === 1 ? "PR" : "PRs"} · {summary.files}{" "}
            {summary.files === 1 ? "file" : "files"}
          </span>
          {summary.files > 0 ? (
            <span className="text-small">
              <Counts additions={summary.additions} deletions={summary.deletions} />
            </span>
          ) : null}
        </div>
        <div className="flex flex-none items-center gap-1.5">
          <button
            aria-label="Previous Virtual PR"
            className="grid h-7 w-7 cursor-pointer place-items-center rounded-cg-sm border border-cg-line text-cg-muted-strong hover:bg-cg-tint hover:text-cg-ink disabled:cursor-not-allowed disabled:opacity-40"
            disabled={clampedIndex <= 0}
            type="button"
            onClick={() => setActiveIndex((idx) => Math.max(0, idx - 1))}
          >
            <ChevronLeft aria-hidden="true" size={14} />
          </button>
          <span className="font-mono text-small text-cg-muted-strong tabular-nums">
            {clampedIndex + 1}/{steps.length}
          </span>
          <button
            aria-label="Next Virtual PR"
            className="grid h-7 w-7 cursor-pointer place-items-center rounded-cg-sm border border-cg-line text-cg-muted-strong hover:bg-cg-tint hover:text-cg-ink disabled:cursor-not-allowed disabled:opacity-40"
            disabled={clampedIndex >= steps.length - 1}
            type="button"
            onClick={() => setActiveIndex((idx) => Math.min(steps.length - 1, idx + 1))}
          >
            <ChevronRight aria-hidden="true" size={14} />
          </button>
          <Button
            aria-label="Expand Virtual PRs to fullscreen"
            size="sm"
            variant="quiet"
            onClick={() => setFullscreen(true)}
          >
            <Maximize2 aria-hidden="true" size={12} />
            Fullscreen
          </Button>
        </div>
      </div>

      {run.integrationSummary ? (
        <div className="border-b border-cg-line bg-cg-tint/50 px-4 py-2 text-small text-cg-muted-strong">
          <span className="font-medium text-cg-ink">Integration:</span> {run.integrationSummary}
        </div>
      ) : null}

      <div
        aria-label="Virtual PR list"
        className="flex gap-1.5 overflow-x-auto border-b border-cg-line bg-cg-sidebar px-3 py-2"
        role="tablist"
      >
        {steps.map((step, index) => {
          const selected = index === clampedIndex;
          const entries = entriesOfStep(step);
          return (
            <button
              key={step.id}
              aria-selected={selected}
              className={`flex flex-none cursor-pointer items-center gap-1.5 rounded-cg-md border px-2.5 py-1 text-small transition-colors ${
                selected
                  ? "border-cg-accent bg-cg-accent-bg font-semibold text-cg-accent"
                  : "border-cg-line bg-cg-panel text-cg-muted-strong hover:border-cg-line-strong hover:text-cg-ink"
              }`}
              role="tab"
              type="button"
              onClick={() => setActiveIndex(index)}
            >
              <span className="font-mono">#{step.order}</span>
              <span className="max-w-[160px] truncate">{step.title}</span>
              {entries.length > 0 ? (
                <span className="font-mono text-[11px] opacity-75">{entries.length}</span>
              ) : null}
            </button>
          );
        })}
      </div>

      <VirtualPrDetail
        key={currentStep.id}
        loadDiff={loadDiff}
        defaultExpandFirst={false}
        runId={run.id}
        sessionId={sessionId}
        step={currentStep}
        onAddReference={onAddReference}
      />

      <Fullscreen
        className="m-auto flex h-[90vh] w-[min(1260px,95vw)] max-w-none flex-col overflow-hidden p-0"
        isOpen={fullscreen}
        label="Virtual PRs"
        size="full"
        onClose={() => setFullscreen(false)}
      >
        <div className="flex items-center justify-between gap-3 border-b border-cg-line px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <GitPullRequest aria-hidden="true" className="flex-none text-cg-accent" size={16} />
            <h2 className="truncate text-heading font-semibold text-cg-ink">
              Virtual PRs{run.plan ? ` · ${run.plan.title}` : ""}
            </h2>
            <span className="text-small text-cg-muted">
              {steps.length} {steps.length === 1 ? "PR" : "PRs"} · {summary.files}{" "}
              {summary.files === 1 ? "file" : "files"}
            </span>
          </div>
          <button
            aria-label="Close fullscreen Virtual PRs"
            className="grid h-7 w-7 cursor-pointer place-items-center rounded-cg-sm text-cg-muted hover:bg-cg-line hover:text-cg-ink"
            type="button"
            onClick={() => setFullscreen(false)}
          >
            <X aria-hidden="true" size={15} />
          </button>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-[260px_minmax(0,1fr)] max-md:grid-cols-1 max-md:grid-rows-[auto_minmax(0,1fr)]">
          <aside className="overflow-y-auto border-r border-cg-line bg-cg-sidebar p-2.5 max-md:max-h-40 max-md:border-r-0 max-md:border-b">
            <ul className="flex flex-col gap-1">
              {steps.map((step, index) => {
                const selected = index === clampedIndex;
                const entries = entriesOfStep(step);
                const counts = stepTotals(entries);
                return (
                  <li key={step.id}>
                    <button
                      aria-current={selected ? "true" : undefined}
                      className={`flex w-full cursor-pointer flex-col gap-0.5 rounded-cg-md px-2.5 py-2 text-left text-small ${
                        selected
                          ? "bg-cg-accent-bg text-cg-accent"
                          : "text-cg-ink hover:bg-cg-tint"
                      }`}
                      type="button"
                      onClick={() => setActiveIndex(index)}
                    >
                      <span className="flex items-center justify-between gap-2 font-semibold">
                        <span className="truncate">
                          #{step.order} {step.title}
                        </span>
                      </span>
                      <span className="flex items-center justify-between text-[11px] text-cg-muted">
                        <span>
                          {entries.length} {entries.length === 1 ? "file" : "files"}
                        </span>
                        {entries.length > 0 ? (
                          <Counts additions={counts.additions} deletions={counts.deletions} />
                        ) : null}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </aside>

          <div className="min-h-0 overflow-y-auto">
            <VirtualPrDetail
              key={`full:${currentStep.id}`}
              loadDiff={loadDiff}
              defaultExpandFirst
              runId={run.id}
              sessionId={sessionId}
              step={currentStep}
              onAddReference={onAddReference}
            />
          </div>
        </div>
      </Fullscreen>
    </section>
  );
}
