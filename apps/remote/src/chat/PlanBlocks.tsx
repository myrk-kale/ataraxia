import { lazy, Suspense, type ComponentProps } from "react";
import { PlanProgressCard } from "../../../desktop/src/chat/PlanProgressCard";
import type { Row } from "../../../desktop/src/chat/rows";
import type { ComposerReferenceDraft, PlanComment, PlanRun, PlanStep } from "../../../desktop/src/lib/planExecute";
import type { ChangeRepo } from "../../../desktop/src/lib/insights";
import { FullDialog } from "../ui/FullDialog";
import { Loader } from "../ui/primitives";
import { Markdown } from "./Markdown";

// The desktop's own cards, fetched when a chat first has a plan to show.
const PlanCard = lazy(() => import("../../../desktop/src/chat/PlanCard").then((module) => ({ default: module.PlanCard })));
const VirtualPrsCard = lazy(() =>
  import("../../../desktop/src/chat/VirtualPrsCard").then((module) => ({ default: module.VirtualPrsCard })),
);

export type PlanActions = {
  comments: readonly PlanComment[];
  busy: boolean;
  onAddComment: (comment: Omit<PlanComment, "id" | "createdAt">) => void;
  onRemoveComment: (id: string) => void;
  onExecute: (run: PlanRun) => void;
  onAddReference: (ref: ComposerReferenceDraft) => void;
  loadDiff: (sessionId: string, runId: string, stepId: PlanStep["id"], repo: ChangeRepo, path: string) => Promise<string>;
};

/** What Plan & Execute puts among the messages: the plan, its progress and its Virtual PRs. */
export function PlanBlock({ sessionId, row, actions }: { sessionId: string; row: Row; actions: PlanActions }) {
  const dialog = FullDialog as ComponentProps<typeof PlanCard>["Dialog"];
  return (
    <div className="cg-work min-w-0">
      <Suspense fallback={<Loader label="Opening the plan" />}>
        {"planRun" in row ? (
          <PlanCard
            run={row.planRun}
            comments={actions.comments}
            busy={actions.busy}
            onAddComment={actions.onAddComment}
            onRemoveComment={actions.onRemoveComment}
            onExecute={actions.onExecute}
            Markdown={Markdown}
            Dialog={dialog}
          />
        ) : "progressRun" in row ? (
          <PlanProgressCard run={row.progressRun} />
        ) : "virtualPrsRun" in row ? (
          <VirtualPrsCard
            run={row.virtualPrsRun}
            sessionId={sessionId}
            onAddReference={actions.onAddReference}
            loadDiff={actions.loadDiff}
            Dialog={dialog}
          />
        ) : null}
      </Suspense>
    </div>
  );
}
