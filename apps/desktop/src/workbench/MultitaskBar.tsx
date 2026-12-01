import { Users } from "lucide-react";
import type { MultitaskState } from "../lib/workbench";
import { Button } from "../ui/Button";
import { plural } from "./model";

/**
 * Above the composer of a chat that is on a multitask run: what the chat is in it, and the way to
 * the workbench. The manager can end the run from here too (`/multitask off`).
 */
export function MultitaskBar({
  state,
  onOpenWorkbench,
  onStop,
}: {
  state: MultitaskState | null;
  onOpenWorkbench?: () => void;
  onStop: () => void;
}) {
  if (!state) {
    return null;
  }
  const manager = state.role === "manager";
  return (
    <section aria-label="Multitask" className="mb-2 flex items-center justify-between gap-3 rounded-cg-md border border-cg-line bg-cg-tint py-1.5 pr-1.5 pl-3">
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
        {manager ? (
          <Button size="sm" variant="quiet" onClick={onStop}>
            End
          </Button>
        ) : null}
      </div>
    </section>
  );
}
