import { Users } from "lucide-react";
import { useState } from "react";
import { errorText } from "../lib/useInsightEvents";
import type { MultitaskState, WorkerFate } from "../lib/workbench";
import { Button } from "../ui/Button";
import { fateLine, plural } from "./model";

/**
 * Above the composer of a chat that is on a multitask run: what the chat is in it, and the way to
 * the workbench. The manager ends the run from here: before it does, it is shown what that clears
 * away (the workers that are merged) and what stays, so ending never throws away work.
 */
export function MultitaskBar({
  state,
  onOpenWorkbench,
  onPlan,
  onEnd,
}: {
  state: MultitaskState | null;
  onOpenWorkbench?: () => void;
  /** What ending the run would do with each worker. */
  onPlan: () => Promise<WorkerFate[]>;
  /** Ends the run; with `cleanup`, the workers that are merged are cleared away. */
  onEnd: (cleanup: boolean) => void;
}) {
  const [plan, setPlan] = useState<WorkerFate[] | null>(null);
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (!state) {
    return null;
  }
  const manager = state.role === "manager";

  async function askToEnd() {
    setProblem(null);
    setAsking(true);
    try {
      const fates = await onPlan();
      // Nothing to clear away: there is nothing to decide, and the run simply ends.
      if (fates.every((worker) => worker.fate !== "merged")) {
        setPlan(fates.length === 0 ? null : fates);
        if (fates.length === 0) {
          onEnd(false);
          return;
        }
        return;
      }
      setPlan(fates);
    } catch (err) {
      setProblem(errorText(err));
    } finally {
      setAsking(false);
    }
  }

  const merged = plan?.filter((worker) => worker.fate === "merged").length ?? 0;
  return (
    <section aria-label="Multitask" className="mb-2 flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-3 rounded-cg-md border border-cg-line bg-cg-tint py-1.5 pr-1.5 pl-3">
        <p className="flex min-w-0 items-center gap-2 text-small text-cg-muted-strong">
          <Users aria-hidden="true" className="flex-none" size={13} />
          <span className="truncate">
            <span className="font-semibold text-cg-ink">Multitask</span>
            {manager
              ? state.workers === 0
                ? ": say what you want done and it is split among agents that work in parallel."
                : `: managing ${plural(state.workers, "worker")}. They work at the same time; you are told when they are done.`
              : ": a worker of a run. The manager gave it this task; talk to the manager for anything else."}
          </span>
        </p>
        <div className="flex flex-none items-center gap-1">
          {onOpenWorkbench ? (
            <Button size="sm" variant="quiet" onClick={onOpenWorkbench}>
              Follow
            </Button>
          ) : null}
          {manager && !plan ? (
            <Button disabled={asking} size="sm" variant="quiet" onClick={() => void askToEnd()}>
              End
            </Button>
          ) : null}
        </div>
      </div>
      {problem ? (
        <p className="px-1 text-small text-cg-del-fg" role="status">
          {problem}
        </p>
      ) : null}
      {plan ? (
        <div aria-label="End the multitask run" className="flex flex-col gap-2 rounded-cg-md border border-cg-line bg-cg-tint px-3 py-2.5" role="group">
          <p className="text-small font-semibold text-cg-ink">End this run?</p>
          <ul className="flex flex-col gap-1 text-small">
            {plan.map((worker) => (
              <li key={worker.sessionId} className="flex items-baseline gap-2">
                <span className="flex-none font-medium text-cg-ink">{worker.name}</span>
                <span className={worker.fate === "merged" ? "text-cg-green" : "text-cg-muted-strong"}>{fateLine(worker)}</span>
              </li>
            ))}
          </ul>
          <div className="flex items-center gap-1.5">
            {merged > 0 ? (
              <Button size="sm" variant="primary" onClick={() => onEnd(true)}>
                End and clear away {plural(merged, "worker")}
              </Button>
            ) : null}
            <Button size="sm" variant="quiet" onClick={() => onEnd(false)}>
              {merged > 0 ? "End, keep everything" : "End the run"}
            </Button>
            <Button size="sm" variant="quiet" onClick={() => setPlan(null)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
