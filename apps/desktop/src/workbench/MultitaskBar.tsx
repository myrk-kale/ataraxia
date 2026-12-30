import { Users } from "lucide-react";
import type { MultitaskState } from "../lib/workbench";
import { Button } from "../ui/Button";
import { fateLine, plural } from "./model";
import type { EndRun } from "./useEndRun";

/**
 * Above the composer of a chat that is on a multitask run: what the chat is in it. A worker has the
 * way back to its manager; the manager's workers are in the row of its subagents. The manager ends the run from here (or by going back to Chat in the mode selector):
 * before it does, it is shown what that clears away (the workers that are merged) and what stays, so
 * ending never throws away work.
 */
export function MultitaskBar({
  state,
  onOpenManager,
  ending,
}: {
  state: MultitaskState | null;
  /** Opens the chat of the manager, from one of its workers. */
  onOpenManager?: (sessionId: string) => void;
  ending: EndRun;
}) {
  if (!state) {
    return null;
  }
  const manager = state.role === "manager";
  const { plan, asking, problem } = ending;

  const merged = plan?.filter((worker) => worker.fate === "merged").length ?? 0;
  return (
    <section aria-label="Multitask" className="mb-2 flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-3 rounded-cg-md border border-cg-line bg-cg-tint py-1.5 pr-1.5 pl-3">
        <p className="flex min-w-0 items-center gap-2 text-small text-cg-muted-strong">
          <Users aria-hidden="true" className="flex-none" size={13} />
          <span className="truncate max-sm:whitespace-normal">
            <span className="font-semibold text-cg-ink">Multitask</span>
            {manager
              ? state.workers === 0
                ? ": say what you want done and it is split among agents that work in parallel."
                : `: managing ${plural(state.workers, "worker")}. They work at the same time; you are told when they are done.`
              : ": a worker of a run. The manager gave it this task; talk to the manager for anything else."}
          </span>
        </p>
        <div className="flex flex-none items-center gap-1">
          {!manager && onOpenManager ? (
            <Button size="sm" variant="quiet" onClick={() => onOpenManager(state.manager)}>
              Open the manager
            </Button>
          ) : null}
          {manager && !plan ? (
            <Button disabled={asking} size="sm" variant="quiet" onClick={() => void ending.ask()}>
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
          <div className="flex flex-wrap items-center gap-1.5">
            {merged > 0 ? (
              <Button size="sm" variant="primary" onClick={() => ending.confirm(true)}>
                End and clear away {plural(merged, "worker")}
              </Button>
            ) : null}
            <Button size="sm" variant="quiet" onClick={() => ending.confirm(false)}>
              {merged > 0 ? "End, keep everything" : "End the run"}
            </Button>
            <Button size="sm" variant="quiet" onClick={ending.cancel}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
