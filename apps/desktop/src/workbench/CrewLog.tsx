import { Eraser, X } from "lucide-react";
import { useState } from "react";
import { errorText } from "../lib/useInsightEvents";
import { workbenchClear, type CrewDetail } from "../lib/workbench";
import { Button } from "../ui/Button";
import { Feed } from "./Feed";
import { summaryText } from "./model";
import { Overlaps } from "./Overlaps";

/**
 * What the agents of the run said to each other, read as a chat, and the files more than one of them
 * changed. It rises over the transcript from the crew's row and nothing in it can be answered: the
 * developer speaks to the manager, in its own chat.
 */
export function CrewLog({
  crew,
  now,
  onClose,
  onOpenChat,
  onOpenFile,
  onCleared,
}: {
  crew: CrewDetail;
  now: number;
  onClose: () => void;
  onOpenChat: (sessionId: string) => void;
  onOpenFile: (path: string, line: number | null, endLine: number | null) => void;
  onCleared: () => void;
}) {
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
    <div className="pointer-events-none absolute right-0 bottom-full left-0 z-20 mb-1.5 px-8">
      <section
        aria-label="Crew log"
        className="crew-sheet pointer-events-auto mx-auto flex max-w-[780px] flex-col overflow-hidden rounded-cg-lg border border-cg-line bg-cg-panel shadow-cg-pop"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <header className="flex flex-none items-center gap-2 border-b border-cg-line py-1.5 pr-1.5 pl-4">
          <h2 className="text-ui font-semibold text-cg-ink">What the crew said</h2>
          <span className="min-w-0 flex-1 truncate text-small text-cg-muted-strong">{summaryText(crew)}</span>
          {problem ? (
            <span className="truncate text-small text-cg-del-fg" role="alert" title={problem}>
              Could not clear: {problem}
            </span>
          ) : null}
          {confirming ? (
            <>
              <span className="text-small text-cg-muted-strong">Clear it?</span>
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
          <Button aria-label="Close the log" title="Close (Esc)" variant="icon" onClick={onClose}>
            <X aria-hidden="true" size={14} />
          </Button>
        </header>
        <Overlaps members={crew.members} rows={crew.shared} />
        <div className="flex h-[min(40vh,360px)] flex-col">
          {crew.entries.length === 0 ? (
            <p className="m-auto text-small text-cg-muted">Nothing said yet.</p>
          ) : (
            <Feed entries={crew.entries} members={crew.members} now={now} onOpenChat={onOpenChat} onOpenFile={onOpenFile} />
          )}
        </div>
      </section>
    </div>
  );
}
