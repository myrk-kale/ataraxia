import { ClipboardList } from "lucide-react";
import type { PlanPhase, PlanRun } from "../lib/planExecute";
import { Button } from "../ui/Button";

type Stage = { id: string; label: string; phases: readonly PlanPhase[] };

const STAGES: readonly Stage[] = [
  { id: "plan", label: "Plan", phases: ["idle", "planning"] },
  { id: "refine", label: "Refine", phases: ["refining"] },
  { id: "execute", label: "Execute", phases: ["executing"] },
  { id: "integrate", label: "Integrate", phases: ["integrating"] },
  { id: "review", label: "Review", phases: ["reviewing"] },
];

function stageIndex(phase: PlanPhase): number {
  return STAGES.findIndex((stage) => stage.phases.includes(phase));
}

function statusSummary(run: PlanRun): string {
  const total = run.steps.length;
  const done = run.steps.filter((step) => step.status === "done" || step.status === "skipped").length;
  switch (run.phase) {
    case "idle":
    case "planning":
      return "Describe what you want to build — the agent drafts a structured plan first.";
    case "refining":
      return "Select text in the plan to queue comments, or execute when ready.";
    case "executing": {
      const current = run.steps.find((step) => step.status === "in_progress");
      return current ? `Executing ${done}/${total} · ${current.title}` : `Executing ${done}/${total} steps…`;
    }
    case "integrating":
      return "Integrating changes, resolving conflicts and validating…";
    case "reviewing":
      return `${total} Virtual ${total === 1 ? "PR" : "PRs"} ready — select code or PRs to discuss in chat.`;
    case "ended":
      return "";
  }
}

/**
 * Compact status bar above the composer when Plan & Execute mode is active: shows the five-stage
 * lifecycle (Plan · Refine · Execute · Integrate · Review) and lets the developer leave the mode.
 */
export function PlanExecuteBar({
  run,
  ending,
  onEnd,
}: {
  run: PlanRun | null;
  ending: boolean;
  onEnd: () => void;
}) {
  if (!run || run.phase === "ended") {
    return null;
  }
  const activeStage = stageIndex(run.phase);

  return (
    <section aria-label="Plan & Execute" className="mb-2">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-cg-md border border-cg-line bg-cg-tint py-1.5 pr-1.5 pl-3">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-small">
          <span className="flex items-center gap-1.5 font-semibold text-cg-ink">
            <ClipboardList aria-hidden="true" className="text-cg-accent" size={13} />
            Plan &amp; Execute
          </span>
          <ol aria-label="Plan & Execute stages" className="flex items-center gap-1 text-small">
            {STAGES.map((stage, index) => {
              const current = index === activeStage;
              const passed = activeStage > index;
              return (
                <li key={stage.id} className="flex items-center gap-1">
                  {index > 0 ? <span aria-hidden="true" className="text-cg-line-strong">·</span> : null}
                  <span
                    aria-current={current ? "step" : undefined}
                    className={
                      current
                        ? "rounded-cg-sm bg-cg-accent-bg px-1.5 py-0.5 font-semibold text-cg-accent"
                        : passed
                          ? "text-cg-ink"
                          : "text-cg-muted"
                    }
                  >
                    {stage.label}
                  </span>
                </li>
              );
            })}
          </ol>
          <span className="min-w-0 truncate text-cg-muted-strong max-sm:whitespace-normal">{statusSummary(run)}</span>
        </div>
        <Button disabled={ending} size="sm" variant="quiet" onClick={onEnd}>
          End
        </Button>
      </div>
    </section>
  );
}
