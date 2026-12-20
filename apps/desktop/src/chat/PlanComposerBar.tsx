import { Code2, FileCode2, GitPullRequest, MessageSquare, X } from "lucide-react";
import {
  referenceLabel,
  type ComposerReference,
  type PlanComment,
} from "../lib/planExecute";
import { Button } from "../ui/Button";

function RefIcon({ kind }: { kind: ComposerReference["kind"] }) {
  switch (kind) {
    case "pr":
      return <GitPullRequest aria-hidden="true" className="flex-none text-cg-accent" size={12} />;
    case "file":
      return <FileCode2 aria-hidden="true" className="flex-none text-cg-accent" size={12} />;
    case "snippet":
      return <Code2 aria-hidden="true" className="flex-none text-cg-accent" size={12} />;
  }
}

/**
 * Contextual actions inside the composer for Plan & Execute:
 * - "Resolve N comments" button for queued comments made while reading the Plan
 * - Structured reference chips added via "Add to chat" from Virtual PRs, files or code selections
 */
export function PlanComposerBar({
  comments,
  references,
  disabled,
  onResolveComments,
  onClearComments,
  onRemoveReference,
}: {
  comments: readonly PlanComment[];
  references: readonly ComposerReference[];
  disabled: boolean;
  onResolveComments: () => void;
  onClearComments: () => void;
  onRemoveReference: (id: string) => void;
}) {
  if (comments.length === 0 && references.length === 0) {
    return null;
  }

  const commentCount = comments.length;
  const resolveLabel = `Resolve ${commentCount} ${commentCount === 1 ? "comment" : "comments"}`;

  return (
    <div className="mb-2.5 flex flex-col gap-2">
      {commentCount > 0 ? (
        <div
          aria-label="Queued plan comments"
          className="flex flex-wrap items-center justify-between gap-2 rounded-cg-md border border-cg-accent/35 bg-cg-accent-bg/55 px-3 py-2 text-small"
        >
          <span className="flex min-w-0 items-center gap-2 text-cg-ink">
            <MessageSquare aria-hidden="true" className="flex-none text-cg-accent" size={13} />
            <span className="truncate">
              {commentCount} queued plan {commentCount === 1 ? "comment" : "comments"} ready to send
            </span>
          </span>
          <div className="flex flex-none items-center gap-1.5">
            <Button disabled={disabled} size="sm" variant="primary" onClick={onResolveComments}>
              {resolveLabel}
            </Button>
            <button
              aria-label="Clear queued comments"
              className="grid h-6 w-6 cursor-pointer place-items-center rounded-cg-sm text-cg-muted-strong hover:bg-cg-line hover:text-cg-ink"
              title="Discard queued comments"
              type="button"
              onClick={onClearComments}
            >
              <X aria-hidden="true" size={12} />
            </button>
          </div>
        </div>
      ) : null}

      {references.length > 0 ? (
        <ul aria-label="Virtual PR references" className="flex flex-wrap gap-1.5">
          {references.map((ref) => {
            const label = referenceLabel(ref);
            const title =
              ref.kind === "snippet"
                ? `${label}\n\n${ref.excerpt}`
                : label;
            return (
              <li
                key={ref.id}
                className="inline-flex max-w-full items-center gap-1.5 rounded-cg-md border border-cg-line-strong bg-cg-panel py-1 pr-1 pl-2 text-small text-cg-ink"
                title={title}
              >
                <RefIcon kind={ref.kind} />
                <span className="max-w-[260px] truncate font-mono text-[11px]">{label}</span>
                <button
                  aria-label={`Remove reference ${label}`}
                  className="grid h-4 w-4 flex-none cursor-pointer place-items-center rounded-cg-sm text-cg-muted hover:bg-cg-tint hover:text-cg-ink"
                  type="button"
                  onClick={() => onRemoveReference(ref.id)}
                >
                  <X aria-hidden="true" size={11} />
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
