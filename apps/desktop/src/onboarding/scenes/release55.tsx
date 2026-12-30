import { ClipboardList, GitPullRequest, MessageSquare, Users } from "lucide-react";
import { useCurrentFrame } from "remotion";
import { Appear, Pop, Scene, Window } from "./kit";

const MODES = [
  { label: "Chat", icon: MessageSquare },
  { label: "Plan & Execute", icon: ClipboardList },
  { label: "Multitask", icon: Users },
];

export function RemoteModesScene() {
  const frame = useCurrentFrame();
  const picked = frame >= 60;
  return (
    <Scene label="On the phone, Plan & Execute is picked above the message box; the plan's steps appear in the chat and end as Virtual PRs.">
      <Window title="Ataraxia on your phone" className="w-[380px]">
        <div className="flex h-[360px] flex-col justify-end gap-3 p-5 text-[15px]">
          {picked ? (
            <Pop at={66}>
              <div className="rounded-cg-md border border-cg-line bg-cg-tint px-4 py-3">
                <p className="font-semibold">Pair from a link</p>
                <Appear at={84} lift={4}>
                  <p className="mt-2 text-cg-muted-strong">#1 Read the code</p>
                </Appear>
                <Appear at={96} lift={4}>
                  <p className="text-cg-muted-strong">#2 Clear the address</p>
                </Appear>
              </div>
            </Pop>
          ) : null}
          <Appear at={130} lift={6}>
            <div className="flex items-center gap-2 rounded-cg-md border border-cg-line px-4 py-3">
              <GitPullRequest aria-hidden="true" className="text-cg-accent" size={16} />
              Virtual PRs
              <span className="ml-auto font-mono text-[13px] text-cg-add-fg">+24</span>
              <span className="font-mono text-[13px] text-cg-del-fg">-6</span>
            </div>
          </Appear>
          <div className="flex gap-2">
            {MODES.map(({ label, icon: Icon }, at) => (
              <Appear key={label} at={10 + at * 8} lift={4}>
                <span
                  className={`flex items-center gap-1.5 rounded-full border px-3 py-2 text-[13px] ${
                    (picked ? at === 1 : at === 0) ? "border-cg-accent bg-cg-accent-bg font-semibold text-cg-accent" : "border-cg-line text-cg-muted-strong"
                  }`}
                >
                  <Icon aria-hidden="true" size={13} />
                  {label}
                </span>
              </Appear>
            ))}
          </div>
          <p className="rounded-full bg-cg-tint px-4 py-3 text-cg-muted">Ask Claude Code…</p>
        </div>
      </Window>
    </Scene>
  );
}
