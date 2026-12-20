import { Bot, CheckCircle2, Circle, GitMerge, Loader2, MinusCircle, XCircle } from "lucide-react";
import type { PlanRun, PlanStep, PlanStepStatus } from "../lib/planExecute";

function StepIcon({ status }: { status: PlanStepStatus }) {
  switch (status) {
    case "in_progress":
      return <Loader2 aria-hidden="true" className="flex-none animate-spin text-cg-accent" size={14} />;
    case "done":
      return <CheckCircle2 aria-hidden="true" className="flex-none text-cg-green" size={14} />;
    case "failed":
      return <XCircle aria-hidden="true" className="flex-none text-cg-red" size={14} />;
    case "skipped":
      return <MinusCircle aria-hidden="true" className="flex-none text-cg-muted" size={14} />;
    case "pending":
      return <Circle aria-hidden="true" className="flex-none text-cg-muted" size={14} />;
  }
}

function fileCount(step: PlanStep): number {
  return step.repositories.reduce((sum, repo) => sum + repo.files.length, 0);
}

/**
 * Shown during Execution and Integration only: presents live progress across steps without
 * exposing diff inspection or review mechanisms until implementation finishes.
 */
export function PlanProgressCard({ run }: { run: PlanRun }) {
  const total = run.steps.length;
  const done = run.steps.filter((step) => step.status === "done" || step.status === "skipped").length;
  const integrating = run.phase === "integrating";

  return (
    <section
      aria-label="Execution progress"
      className="max-w-[680px] min-w-0 overflow-hidden rounded-cg-lg border border-cg-line bg-cg-panel"
    >
      <div className="flex items-center justify-between gap-3 border-b border-cg-line px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <Loader2 aria-hidden="true" className="flex-none animate-spin text-cg-accent" size={14} />
          <h3 className="truncate text-ui font-semibold text-cg-ink">
            {integrating ? "Integrating & validating" : "Executing plan"}
          </h3>
          {run.plan ? <span className="truncate text-small text-cg-muted">· {run.plan.title}</span> : null}
        </div>
        <span className="flex-none font-mono text-small text-cg-muted-strong tabular-nums">
          {done}/{total}
        </span>
      </div>

      <ol className="divide-y divide-cg-line">
        {run.steps.map((step) => {
          const changed = fileCount(step);
          return (
            <li key={step.id} className="flex items-center gap-3 px-4 py-2.5 text-small">
              <StepIcon status={step.status} />
              <span className="flex-none font-mono text-cg-muted">#{step.order}</span>
              <span
                className={`min-w-0 flex-1 truncate ${
                  step.status === "in_progress"
                    ? "font-semibold text-cg-ink"
                    : step.status === "done"
                      ? "text-cg-ink"
                      : "text-cg-muted-strong"
                }`}
              >
                {step.title}
              </span>
              {step.subagent ? (
                <span className="inline-flex flex-none items-center gap-1 rounded-cg-sm bg-cg-tint px-1.5 py-0.5 text-cg-muted-strong">
                  <Bot aria-hidden="true" size={11} />
                  {step.subagent}
                </span>
              ) : null}
              {changed > 0 ? (
                <span className="flex-none font-mono text-cg-muted tabular-nums">
                  {changed} {changed === 1 ? "file" : "files"}
                </span>
              ) : null}
            </li>
          );
        })}
        {integrating ? (
          <li className="flex items-center gap-3 bg-cg-accent-bg/40 px-4 py-2.5 text-small">
            <GitMerge aria-hidden="true" className="flex-none text-cg-accent" size={14} />
            <span className="font-medium text-cg-ink">
              {run.integrationSummary || "Merging subagent work, resolving conflicts and running validation…"}
            </span>
          </li>
        ) : null}
      </ol>
    </section>
  );
}
