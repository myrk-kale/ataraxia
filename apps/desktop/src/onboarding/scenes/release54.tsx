import { Zap } from "lucide-react";
import { useCurrentFrame } from "remotion";
import { Appear, Pop, Scene, Window } from "./kit";

export function RulesSendNowScene() {
  const fired = useCurrentFrame() >= 70;
  return (
    <Scene label="While the agent works, a rule sends /compact right away: the turn stops, /compact runs, and the queued message stays in the queue.">
      <div className="flex w-[470px] flex-col gap-3">
        <Appear at={8}>
          <div className="flex items-center gap-2 rounded-cg-md border border-cg-line-strong bg-cg-panel px-4 py-3 text-[14px] shadow-cg-float">
            <Zap aria-hidden="true" className="text-cg-accent" size={15} />
            <span>Context used ≥ 40%</span>
            <span className="ml-auto rounded-cg-sm bg-cg-tint px-2 py-1 font-semibold">Send now</span>
          </div>
        </Appear>
        <Window title="Chat">
          <div className="flex h-[190px] flex-col gap-3 p-5 text-[14px]">
            <Appear at={20} lift={4}>
              <p className="text-cg-muted-strong">{fired ? "Turn stopped" : "Agent is working…"}</p>
            </Appear>
            {fired ? (
              <Pop at={70} className="self-end">
                <p className="rounded-cg-md bg-cg-tint px-3 py-2 font-mono">/compact</p>
              </Pop>
            ) : null}
            <Appear at={112} lift={4}>
              <p className="text-cg-add-fg">Conversation compacted</p>
            </Appear>
          </div>
        </Window>
        <Appear at={32}>
          <p className="rounded-cg-md border border-cg-line bg-cg-panel px-4 py-2.5 text-[13px] text-cg-muted-strong">
            Queued · Then update the docs
          </p>
        </Appear>
      </div>
    </Scene>
  );
}
