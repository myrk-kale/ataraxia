import { Eraser, Users } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { errorText } from "../lib/useInsightEvents";
import { workbenchClear, type CrewDetail, type CrewId, type CrewSummary } from "../lib/workbench";
import { Button } from "../ui/Button";
import { Chip } from "../ui/Chip";
import { QuietSelect } from "../ui/QuietSelect";
import { Loading, StateMessage } from "../ui/State";
import { AgentDrawer } from "./AgentDrawer";
import { EmptyBoard } from "./EmptyBoard";
import { Feed } from "./Feed";
import { ageOf, summaryText, tintOf } from "./model";
import { Overlaps } from "./Overlaps";
import { Roster } from "./Roster";
import { Universe } from "./universe/Universe";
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
 * The workbench of a chat: where the agents of its multitask run are followed, read as a chat. At
 * the top, the run and who is on it; below, everything the agents said to each other, oldest first.
 * Nothing on this screen can be answered: the developer speaks to the manager, in its own chat.
 */
export function WorkbenchSpace({
  board,
  crewId,
  onPickCrew,
  visible,
  onOpenChat,
  onOpenFile,
  renderChat,
  initialView = "universe",
}: {
  /** The run, read by the shell so the nav can tell when a worker waits for the developer. */
  board: WorkbenchBoard;
  /** The run asked for; `null` is the one that goes on, else the latest. */
  crewId: CrewId | null;
  onPickCrew: (crewId: CrewId | null) => void;
  visible: boolean;
  onOpenChat: (sessionId: string) => void;
  onOpenFile: (path: string, line: number | null, endLine: number | null) => void;
  /** The whole chat of an agent, for the drawer that opens when its drop is pressed. */
  renderChat?: (sessionId: string) => ReactNode;
  initialView?: "universe" | "feed";
}) {
  const { view, state, stale, reload } = board;
  const [mode, setMode] = useState<"universe" | "feed">(initialView);
  const [selected, setSelected] = useState<string | null>(null);
  const now = useNow(visible);
  const crew = view?.crew ?? null;
  // Another run is another set of agents: nobody is open.
  useEffect(() => setSelected(null), [crew?.id]);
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
  const open = renderChat ? (crew.members.find((member) => member.sessionId === selected) ?? null) : null;
  return (
    <section aria-label="Workbench" className="flex h-full min-h-0">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <Header
          crew={crew}
          crewId={crewId ?? crew.id}
          mode={mode}
          options={options}
          stale={stale}
          onMode={setMode}
          onPickCrew={onPickCrew}
          onCleared={() => void reload()}
        />
        <Overlaps members={crew.members} rows={crew.shared} />
        {mode === "universe" ? (
          <Universe
            calm={crew.state === "ended"}
            entries={crew.entries}
            members={crew.members}
            selectedId={open?.sessionId ?? null}
            visible={visible}
            onSelect={(id) => (renderChat ? setSelected((current) => (current === id ? null : id)) : onOpenChat(id))}
          />
        ) : (
          <>
            <Roster members={crew.members} onOpenChat={onOpenChat} />
            {crew.entries.length === 0 ? (
              <div className="flex-1">
                <Loading text="Nothing said yet." />
              </div>
            ) : (
              <Feed entries={crew.entries} members={crew.members} now={now} onOpenChat={onOpenChat} onOpenFile={onOpenFile} />
            )}
          </>
        )}
      </div>
      {open && renderChat ? (
        <AgentDrawer key={open.sessionId} member={open} tint={tintOf(open.sessionId, crew.members)} onClose={() => setSelected(null)}>
          {renderChat(open.sessionId)}
        </AgentDrawer>
      ) : null}
    </section>
  );
}

function Header({
  crew,
  crewId,
  mode,
  options,
  stale,
  onMode,
  onPickCrew,
  onCleared,
}: {
  crew: CrewDetail;
  crewId: CrewId;
  mode: "universe" | "feed";
  options: { value: string; label: string }[];
  stale: string | null;
  onMode: (mode: "universe" | "feed") => void;
  onPickCrew: (crewId: CrewId | null) => void;
  onCleared: () => void;
}) {
  const { word, tone } = STATE_TONE[crew.state];
  const [confirming, setConfirming] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function clear() {
    setConfirming(false);
    setProblem(null);
    try {
      await workbenchClear(crew.id);
      onCleared();
    } catch (err) {
      setProblem(errorText(err));
    }
  }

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
        {problem ? (
          <span className="text-small text-cg-del-fg" role="alert" title={problem}>
            Could not clear: {problem}
          </span>
        ) : null}
        <span className="ml-auto flex items-center gap-2">
          <span aria-label="View" className="flex items-center gap-0.5 rounded-cg-md bg-cg-tint p-0.5" role="group">
            {(["universe", "feed"] as const).map((value) => (
              <button
                key={value}
                aria-pressed={mode === value}
                className={`rounded-cg-sm px-2 py-0.5 text-small transition-colors ${mode === value ? "bg-cg-panel font-medium text-cg-ink shadow-[var(--cg-shadow-lift)]" : "text-cg-muted hover:text-cg-ink"}`}
                type="button"
                onClick={() => onMode(value)}
              >
                {value === "universe" ? "Universe" : "Feed"}
              </button>
            ))}
          </span>
          {confirming ? (
            <>
              <span className="text-small text-cg-muted-strong">Clear what the agents said?</span>
              <Button size="sm" variant="secondary" onClick={() => void clear()}>
                Clear
              </Button>
              <Button size="sm" variant="quiet" onClick={() => setConfirming(false)}>
                Cancel
              </Button>
            </>
          ) : (
            <Button disabled={crew.entries.length === 0} size="sm" variant="quiet" onClick={() => setConfirming(true)}>
              <Eraser aria-hidden="true" size={13} />
              Clear
            </Button>
          )}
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
