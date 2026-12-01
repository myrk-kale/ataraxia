import { MAX_THRESHOLD, MIN_THRESHOLD, useUsageLimit } from "../lib/usageLimit";
import { Toggle } from "../ui/Overlay";
import { SettingRow } from "./appearance/AppearanceSettings";

export function UsageLimitPanel() {
  const limit = useUsageLimit();
  return (
    <>
      <SettingRow
        hint="When the 5-hour or the weekly limit of a provider reaches the level below, every running chat, subagent and queue stops at once and each gets a handoff to continue from once the limit resets. It happens once each time a limit gets there."
        title="Stop everything near the limit"
      >
        <Toggle hideLabel isSelected={limit.enabled} label="Stop everything near the limit" onChange={(enabled) => limit.set({ enabled })} />
      </SettingRow>
      <SettingRow hint="The share of a limit that has been used. 100 waits until it is full." title="Stop at">
        <input
          aria-label="Usage level that stops everything"
          aria-valuetext={`${limit.threshold} percent`}
          className="h-1.5 w-40 cursor-pointer accent-[var(--cg-ink)] disabled:cursor-not-allowed disabled:opacity-40"
          disabled={!limit.enabled}
          max={MAX_THRESHOLD}
          min={MIN_THRESHOLD}
          step={1}
          type="range"
          value={limit.threshold}
          onChange={(event) => limit.set({ threshold: Number(event.target.value) })}
        />
        <span className="w-10 text-right text-small text-cg-muted-strong tabular-nums">{limit.threshold}%</span>
      </SettingRow>
    </>
  );
}
