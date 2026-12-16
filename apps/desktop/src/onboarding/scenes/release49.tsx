import { ArrowRight, Check } from "lucide-react";
import { useCurrentFrame } from "remotion";
import { tideRows } from "../../app/tide";
import { Appear, Pop, Scene, progress } from "./kit";

/** The card that says an agent has a newer version: waves of ASCII over its rows, then the update runs. */
export function AgentUpdatesScene() {
  const frame = useCurrentFrame();
  const running = frame >= 70 && frame < 140;
  const done = frame >= 140;
  const energy = done ? 0.1 : running ? 1 : 0.5;
  const rows = tideRows(40, 4, frame / 30, energy);
  return (
    <Scene label="A card says Claude Code has a newer version, shown as 2.1.325 to 2.1.348. Waves of ASCII rise while Update runs, and the card ends on the new version">
      <Appear at={4} lift={12}>
        <div className="w-[420px] overflow-hidden rounded-[18px] border border-cg-line-strong bg-cg-panel shadow-cg-float">
          <pre aria-hidden="true" className="m-0 h-[62px] overflow-hidden border-b border-cg-line px-3 pt-1 font-mono text-[12px] leading-[14px] text-cg-muted">
            {rows.join("\n")}
          </pre>
          <div className="grid gap-3 px-5 py-4">
            <p className="text-[15px] font-semibold">A new version of your agent</p>
            <div className="flex items-center gap-3">
              <span className="grid h-7 w-7 place-items-center rounded-md bg-cg-tint font-mono text-[12px] font-semibold">C</span>
              <div className="flex-1">
                <p className="text-[15px] font-semibold">Claude Code</p>
                {done ? (
                  <p className="font-mono text-[13px] text-cg-add-fg">Now on 2.1.348</p>
                ) : (
                  <p className="flex items-center gap-1.5 font-mono text-[13px] text-cg-muted-strong">
                    2.1.325 <ArrowRight aria-hidden="true" size={12} /> <span className="font-semibold text-cg-accent">2.1.348</span>
                  </p>
                )}
              </div>
              {done ? (
                <Pop at={142}><Check aria-hidden="true" className="text-cg-add-fg" size={20} /></Pop>
              ) : running ? null : (
                <span className="rounded-lg bg-cg-ink px-3.5 py-1.5 text-[13px] font-semibold text-cg-panel" style={{ opacity: 1 - 0.25 * progress(frame, 60, 8) }}>Update</span>
              )}
            </div>
            {running ? <p className="font-mono text-[13px] text-cg-muted-strong">Installing…</p> : null}
          </div>
        </div>
      </Appear>
    </Scene>
  );
}

const CREW = [
  { name: "Redis cache", tone: "var(--color-cg-accent)", mark: "R", note: "working" },
  { name: "Service tests", tone: "var(--color-cg-amber)", mark: "S", note: "needs you" },
  { name: "API docs", tone: "var(--color-cg-green)", mark: "A", note: "done" },
] as const;

/** The workers of a multitask run, in the row where the chat's subagents are. */
export function CrewInChatScene() {
  const frame = useCurrentFrame();
  const picked = frame >= 110;
  return (
    <Scene label="Under the manager's chat, the workers of a multitask run sit in the row of the subagents, each a disc inside a ring that says what it is doing. Picking one opens its chat">
      <div className="grid w-[470px] gap-4">
        <Appear at={4} lift={10}>
          <div className="grid gap-2 rounded-2xl border border-cg-line bg-cg-panel p-4 text-[14px]">
            <span className="font-semibold">{picked ? "Service tests" : "Manager"}</span>
            <span className="text-cg-muted-strong">{picked ? "Can I add a small error type to the cache module?" : "Splitting the work among three agents…"}</span>
          </div>
        </Appear>
        <Appear at={22} lift={10}>
          <div className="flex items-center gap-2 text-[13px]">
            <span className="rounded-full border border-cg-line-strong bg-cg-panel px-3 py-1">{picked ? "main" : "main ●"}</span>
            <span aria-hidden="true" className="h-4 w-px bg-cg-line-strong" />
            <span className="font-medium text-cg-muted">Crew 1/3</span>
            {CREW.map((worker, index) => (
              <Appear key={worker.name} at={34 + index * 10} lift={6}>
                <span className={`flex items-center gap-1.5 rounded-full border py-0.5 pr-2.5 pl-0.5 ${picked && index === 1 ? "border-cg-line-strong bg-cg-panel" : "border-transparent"}`}>
                  <span
                    aria-hidden="true"
                    className="grid h-6 w-6 place-items-center rounded-full border-2 text-[11px] font-semibold"
                    style={{ borderColor: worker.tone, rotate: index === 0 ? `${(frame * 12) % 360}deg` : undefined }}
                  >
                    <span style={{ rotate: index === 0 ? `${-((frame * 12) % 360)}deg` : undefined }}>{worker.mark}</span>
                  </span>
                  {worker.name}
                  {index === 1 && !picked ? <span className="text-cg-amber-text">needs you</span> : null}
                </span>
              </Appear>
            ))}
          </div>
        </Appear>
      </div>
    </Scene>
  );
}
