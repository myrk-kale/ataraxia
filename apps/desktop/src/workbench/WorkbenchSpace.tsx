import { Lock, Users } from "lucide-react";
import { useMemo } from "react";
import type { CrewDetail, CrewId, CrewSummary } from "../lib/workbench";
import { Button } from "../ui/Button";
import { Chip } from "../ui/Chip";
import { QuietSelect } from "../ui/QuietSelect";
import { Loading, StateMessage } from "../ui/State";
import { EmptyBoard } from "./EmptyBoard";
import { Feed } from "./Feed";
import { ageOf, summaryText } from "./model";
import { Overlaps } from "./Overlaps";
import { Roster } from "./Roster";
import { useNow, type WorkbenchBoard } from "./useWorkbench";

const STATE_TONE: Record<CrewSummary["state"], { word: string; tone: "info" | "neutral" | "attention" }> = {
  running: { word: "Running", tone: "info" },
  finished: { word: "Ready to join", tone: "attention" },
  ended: { word: "Ended", tone: "neutral" },
};

/** A run in the list of runs: when it began and what it was for. */
function runLabel(crew: CrewSummary, now: number): string {
  const what = crew.goal || crew.managerTitle || "Multitask";
  return `${what.length > 48 ? `${what.slice(0, 47)}…` : what} · ${ageOf(crew.createdAt, now)}`;
}

/**
 * The workbench: where the agents of a multitask run are followed, read as a chat. At the top, the
 * run and who is on it; below, everything the agents said to each other, oldest first. Nothing on
 * this screen can be answered: the developer speaks to the manager, in its own chat.
 */
export function WorkbenchSpace({
  board,
  crewId,
  onPickCrew,
  visible,
  onOpenChat,
  onOpenFile,
}: {
  /** The run, read by the shell so the nav can tell when a worker waits for the developer. */
  board: WorkbenchBoard;
  /** The run asked for; `null` is the one that goes on, else the latest. */
  crewId: CrewId | null;
  onPickCrew: (crewId: CrewId | null) => void;
  visible: boolean;
  onOpenChat: (sessionId: string) => void;
  onOpenFile: (path: string, line: number | null, endLine: number | null) => void;
}) {
  const { view, state, stale, reload } = board;
  const now = useNow(visible);
  const crew = view?.crew ?? null;
  const options = useMemo(
    () => (view?.crews ?? []).map((run) => ({ value: run.id, label: runLabel(run, now) })),
    [view?.crews, now],
  );

  if (!view) {
    return state.kind === "failed" ? (
      <StateMessage text={state.message} title="Workbench" tone="failed">
        <Button size="sm" variant="secondary" onClick={() => void reload()}>
          Try again
        </Button>
      </StateMessage>
    ) : (
      <StateMessage text="Reading the run…" title="Workbench" tone="loading" />
    );
  }
  if (!crew) {
    return (
      <div className="h-full overflow-y-auto">
        <EmptyBoard />
      </div>
    );
  }
  return (
    <section aria-label="Workbench" className="flex h-full min-h-0 flex-col">
      <Header
        crew={crew}
        crewId={crewId ?? crew.id}
        options={options}
        stale={stale}
        onPickCrew={onPickCrew}
      />
      <Roster members={crew.members} onOpenChat={onOpenChat} />
      <Overlaps members={crew.members} rows={crew.shared} />
      {crew.entries.length === 0 ? (
        <div className="flex-1">
          <Loading text="Nothing said yet." />
        </div>
      ) : (
        <Feed entries={crew.entries} members={crew.members} now={now} onOpenChat={onOpenChat} onOpenFile={onOpenFile} />
      )}
      <footer className="flex flex-none items-center justify-between gap-3 border-t border-cg-line px-4 py-2.5">
        <p className="flex min-w-0 items-center gap-2 text-small text-cg-muted">
          <Lock aria-hidden="true" className="flex-none" size={12} />
          <span className="truncate">Read-only. You speak to the manager, {crew.managerTitle || "the chat that started the run"}, in its chat.</span>
        </p>
        {crew.members.some((member) => member.sessionId === crew.manager) ? (
          <Button size="sm" variant="secondary" onClick={() => onOpenChat(crew.manager)}>
            Open the manager's chat
          </Button>
        ) : null}
      </footer>
    </section>
  );
}

function Header({
  crew,
  crewId,
  options,
  stale,
  onPickCrew,
}: {
  crew: CrewDetail;
  crewId: CrewId;
  options: { value: string; label: string }[];
  stale: string | null;
  onPickCrew: (crewId: CrewId | null) => void;
}) {
  const { word, tone } = STATE_TONE[crew.state];
  return (
    <header className="flex flex-none flex-col gap-1 border-b border-cg-line px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="flex items-center gap-2 text-heading font-semibold text-cg-ink">
          <Users aria-hidden="true" className="flex-none text-cg-muted-strong" size={16} />
          Multitask
        </h1>
        <Chip tone={tone}>{word}</Chip>
        <span className="text-small text-cg-muted-strong">{summaryText(crew)}</span>
        {stale ? (
          <span className="text-small text-cg-del-fg" role="status" title={stale}>
            Could not refresh: showing what was read before
          </span>
        ) : null}
        <span className="ml-auto flex items-center gap-2">
          {options.length > 1 ? (
            <QuietSelect aria-label="Run" options={options} value={crewId} variant="chip" onChange={(value) => onPickCrew(value === options[0].value ? null : value)} />
          ) : null}
        </span>
      </div>
      {crew.goal ? (
        <p className="line-clamp-2 text-ui leading-6 text-cg-muted-strong" title={crew.goal}>
          {crew.goal}
        </p>
      ) : null}
    </header>
  );
}
