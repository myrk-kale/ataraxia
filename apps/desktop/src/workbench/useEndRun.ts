import { useState } from "react";
import { errorText } from "../lib/useInsightEvents";
import type { WorkerFate } from "../lib/workbench";

/** The way a manager ends its run: asks what ending would do, then lets the developer choose. */
export type EndRun = {
  /** What ending would do with each worker, once it is known and there is something to decide. */
  plan: WorkerFate[] | null;
  asking: boolean;
  problem: string | null;
  /** Asks what ending would do; with nothing to decide the run ends at once. */
  ask: () => Promise<void>;
  cancel: () => void;
  /** Ends the run; with `cleanup`, the workers that are merged are cleared away. */
  confirm: (cleanup: boolean) => void;
};

/**
 * The end of a run, shared by what can ask for it: the bar's End and the mode selector going back to
 * Chat. Both go through the same list, so ending never throws away work without it being shown.
 */
export function useEndRun({
  onPlan,
  onEnd,
}: {
  onPlan: () => Promise<WorkerFate[]>;
  onEnd: (cleanup: boolean) => void;
}): EndRun {
  const [plan, setPlan] = useState<WorkerFate[] | null>(null);
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function ask() {
    setProblem(null);
    setAsking(true);
    try {
      const fates = await onPlan();
      if (fates.length === 0) {
        setPlan(null);
        onEnd(false);
        return;
      }
      setPlan(fates);
    } catch (err) {
      setProblem(errorText(err));
    } finally {
      setAsking(false);
    }
  }

  return {
    plan,
    asking,
    problem,
    ask,
    cancel: () => setPlan(null),
    confirm: (cleanup) => {
      setPlan(null);
      onEnd(cleanup);
    },
  };
}
