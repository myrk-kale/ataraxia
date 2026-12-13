import { Check, ShieldAlert } from "lucide-react";
import { useCurrentFrame } from "remotion";
import { Appear, Scene, Window, progress } from "./kit";

export function AntigravityReviewScene() {
  return (
    <Scene label="Antigravity runs a memory search and receives a refusal for an out-of-scope command">
      <Window title="Antigravity" className="w-[460px]">
        <div className="grid gap-3 p-5 text-[15px]">
          <Appear at={12} lift={6}>
            <div className="flex items-center gap-3 rounded-lg bg-cg-tint px-4 py-3">
              <Check aria-hidden="true" className="text-cg-green" size={18} />
              <span>Search workspace memory</span>
            </div>
          </Appear>
          <Appear at={52} lift={6}>
            <div className="flex items-center gap-3 rounded-lg bg-cg-tint px-4 py-3">
              <ShieldAlert aria-hidden="true" className="text-cg-amber" size={18} />
              <span>Production deploy refused</span>
            </div>
          </Appear>
          <div className="border-t border-cg-line pt-3 text-cg-muted">Personal · Gemini · High</div>
        </div>
      </Window>
    </Scene>
  );
}

const GROUPS = [
  { name: "Gemini Models", limits: [42, 18] },
  { name: "Claude and GPT models", limits: [12, 7] },
] as const;

function QuotaBar({ percent, at }: { percent: number; at: number }) {
  const frame = useCurrentFrame();
  return (
    <div className="h-1.5 overflow-hidden rounded-full bg-cg-line">
      <div
        className="h-full rounded-full bg-cg-accent"
        style={{ width: `${progress(frame, at, 24) * percent}%` }}
      />
    </div>
  );
}

export function AntigravityQuotasScene() {
  return (
    <Scene label="Antigravity limits for five hours and one week, shown separately for each model group">
      <Window title="Antigravity limits" className="w-[390px]">
        <div className="grid gap-4 p-4">
          {GROUPS.map((group, index) => {
            const at = 12 + index * 32;
            return (
              <Appear key={group.name} at={at} lift={6}>
                <h3 className="mb-2 text-[15px] font-semibold">{group.name}</h3>
                {group.limits.map((percent, limit) => (
                  <div key={limit} className="grid gap-1 py-1">
                    <div className="flex justify-between text-[13px] text-cg-muted-strong">
                      <span>{limit === 0 ? "5-hour limit" : "Weekly limit"}</span>
                      <span>{percent}% used</span>
                    </div>
                    <QuotaBar at={at + 4} percent={percent} />
                  </div>
                ))}
              </Appear>
            );
          })}
        </div>
      </Window>
    </Scene>
  );
}
