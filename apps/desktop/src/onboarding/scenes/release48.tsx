import { Check, ChevronDown, Smartphone } from "lucide-react";
import { useCurrentFrame } from "remotion";
import { Appear, Pop, Scene, progress } from "./kit";

/** The phone leaves for another app and comes back without a reconnect screen. */
export function RemoteAwayScene() {
  const frame = useCurrentFrame();
  const away = frame >= 30 && frame < 120;
  const minutes = Math.min(5, Math.floor(progress(frame, 30, 90) * 5 * 10) / 10);
  return (
    <Scene label="You leave the Ataraxia Remote app for another one; for five minutes the connection to your computer is kept and picked up again when you return">
      <div className="grid w-[340px] gap-3">
        <Appear at={4} lift={10}>
          <div className="flex items-center gap-3 rounded-2xl border border-cg-line-strong bg-cg-panel p-4">
            <Smartphone aria-hidden="true" className="text-cg-muted-strong" size={20} />
            <span className="flex-1 text-[14px] font-semibold">{away ? "In another app" : "Ataraxia Remote"}</span>
            <span className="font-mono text-[13px] tabular-nums text-cg-muted-strong">{away ? `${minutes.toFixed(1)} / 5 min` : ""}</span>
          </div>
        </Appear>
        <Appear at={40} lift={10}>
          <div className="flex items-center gap-2.5 rounded-xl bg-cg-tint px-4 py-3 text-[13.5px] text-cg-muted-strong">
            <span aria-hidden="true" className="h-2 w-2 rounded-full bg-cg-amber" />
            Kept for five minutes, no “Offline”
          </div>
        </Appear>
        <Appear at={125} lift={10}>
          <div className="flex items-center gap-2.5 rounded-xl border border-cg-line px-4 py-3 text-[13.5px]">
            <Pop at={128}><Check aria-hidden="true" className="text-cg-add-fg" size={16} /></Pop>
            Back in the chat, connected
          </div>
        </Appear>
      </div>
    </Scene>
  );
}

const CHOICES = ["Claude Code", "Claude Code · Work", "Codex"] as const;

/** The agent and profile picker of a chat on the phone. */
export function RemoteAgentScene() {
  return (
    <Scene label="On the phone, a chat that already exists can move to another agent or to another profile of the same agent">
      <div className="grid w-[340px] gap-2">
        <Appear at={4} lift={10}>
          <div className="flex items-center gap-2 rounded-2xl border border-cg-line-strong bg-cg-panel px-4 py-3 text-[14px] font-semibold">
            <span className="flex-1">Claude Code</span>
            <ChevronDown aria-hidden="true" className="text-cg-muted" size={16} />
          </div>
        </Appear>
        <Appear at={30} lift={8}>
          <div className="grid gap-1 rounded-2xl border border-cg-line bg-cg-panel p-2 text-[14px]">
            {CHOICES.map((choice, index) => (
              <Appear key={choice} at={36 + index * 8} lift={4}>
                <div className={`flex items-center gap-2 rounded-lg px-3 py-2 ${choice === "Claude Code · Work" ? "bg-cg-tint font-semibold" : ""}`}>
                  <span className="flex-1">{choice}</span>
                  {choice === "Claude Code · Work" ? <Pop at={78}><Check aria-hidden="true" className="text-cg-add-fg" size={15} /></Pop> : null}
                </div>
              </Appear>
            ))}
          </div>
        </Appear>
      </div>
    </Scene>
  );
}
