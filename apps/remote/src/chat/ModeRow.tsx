import { useEffect, useState } from "react";
import { ModeSelect, type ChatMode } from "../../../desktop/src/chat/ModeSelect";
import { PlanExecuteBar } from "../../../desktop/src/chat/PlanExecuteBar";
import { isPlanPhaseActive, type PlanRun } from "../../../desktop/src/lib/planExecute";
import { CrewOrbs } from "../../../desktop/src/workbench/CrewOrbs";
import { Feed } from "../../../desktop/src/workbench/Feed";
import { newerThan } from "../../../desktop/src/workbench/model";
import { MultitaskBar } from "../../../desktop/src/workbench/MultitaskBar";
import { Overlaps } from "../../../desktop/src/workbench/Overlaps";
import { useEndRun } from "../../../desktop/src/workbench/useEndRun";
import type { WorkerFate } from "../../../desktop/src/lib/workbench";
import { useConnection } from "../lib/connection";
import { go } from "../lib/route";
import type { Work } from "../lib/useWork";
import { Sheet } from "../ui/Sheet";
import { useSnackbar } from "../ui/snackbar";

export function activeRun(work: Work | null): PlanRun | null {
  return [...(work?.runs ?? [])].reverse().find((run) => isPlanPhaseActive(run.phase)) ?? null;
}

/**
 * Above the message field: the chat's mode, what it is doing in it, and, on a Multitask run, its
 * crew. It is drawn once the computer has said what the mode is.
 */
export function ModeRow({
  sessionId,
  work,
  disabled,
  onChanged,
}: {
  sessionId: string;
  work: Work;
  disabled: boolean;
  onChanged: () => Promise<void>;
}) {
  const { call } = useConnection();
  const snackbar = useSnackbar();
  const [switching, setSwitching] = useState(false);
  const run = activeRun(work);
  const { multitask, crew } = work;
  const mode: ChatMode = multitask ? "multitask" : run ? "plan_execute" : "chat";

  async function setMode(next: ChatMode, cleanup = false) {
    setSwitching(true);
    try {
      await call("chat.setMode", { sessionId, mode: next, cleanup });
      await onChanged();
    } catch (reason) {
      snackbar.show(reason instanceof Error ? reason.message : "Could not change the mode.");
    } finally {
      setSwitching(false);
    }
  }

  const endRun = useEndRun({
    onPlan: async () => (await call("chat.cleanupPlan", { sessionId })) as WorkerFate[],
    onEnd: (cleanup) => void setMode("chat", cleanup),
  });

  const workers = crew?.members.filter((member) => member.role === "worker") ?? [];
  const [logOpen, setLogOpen] = useState(false);
  const [seen, setSeen] = useState(0);
  const latest = crew?.latestSeq ?? 0;
  useEffect(() => {
    if (logOpen) setSeen(latest);
  }, [logOpen, latest]);

  return (
    <div className="cg-work mx-auto w-full max-w-[800px] flex-none px-3 pt-2 sm:px-8">
      <MultitaskBar
        state={multitask}
        ending={endRun}
        onOpenManager={(manager) => go(`/chat/${manager}`)}
      />
      <PlanExecuteBar run={run} ending={switching || disabled} onEnd={() => void setMode("chat")} />
      <div className="flex min-w-0 items-center gap-1">
        <ModeSelect
          className="min-h-11 shrink-0 rounded-full border border-line bg-panel px-3 text-[13px] font-medium"
          busy={switching || endRun.asking || disabled}
          lock={multitask?.role === "worker" ? { kind: "worker" } : undefined}
          mode={mode}
          onChange={(next) => {
            if (next === "chat" && multitask) {
              void endRun.ask();
            } else {
              void setMode(next);
            }
          }}
        />
        {crew && workers.length > 0 ? (
          <div className="cg-strip relative flex min-w-0 flex-1 items-center overflow-x-auto">
            <CrewOrbs
              workers={workers}
              members={crew.members}
              selected={null}
              logOpen={logOpen}
              newMessages={newerThan(crew.entries, seen)}
              collisions={crew.shared.filter((row) => row.severity === "collision").length}
              shared={crew.shared.length}
              onSelect={(id) => go(`/chat/${id}`)}
              onToggleLog={() => setLogOpen((open) => !open)}
            />
          </div>
        ) : null}
      </div>
      {crew ? (
        <Sheet open={logOpen} title="What the crew said" onClose={() => setLogOpen(false)}>
          <div className="cg-work flex min-h-0 flex-col" data-selectable>
            <Overlaps members={crew.members} rows={crew.shared} />
            <div className="flex h-[55vh] flex-col">
              {crew.entries.length === 0 ? (
                <p className="m-auto text-[13.5px] text-muted">Nothing said yet.</p>
              ) : (
                <Feed
                  entries={crew.entries}
                  members={crew.members}
                  now={Date.now()}
                  onOpenChat={(id) => {
                    setLogOpen(false);
                    go(`/chat/${id}`);
                  }}
                  onOpenFile={() => snackbar.show("Open the file on your computer")}
                />
              )}
            </div>
          </div>
        </Sheet>
      ) : null}
    </div>
  );
}
