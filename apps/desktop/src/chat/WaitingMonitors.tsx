import { Eye, X } from "lucide-react";
import type { Monitor } from "../lib/agent";

/** "3 min", "1 h 20 min": how long a monitor has been running. */
export function elapsedLabel(startedAt: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - startedAt) / 60));
  if (minutes < 1) {
    return "just started";
  }
  if (minutes < 60) {
    return `${minutes} min`;
  }
  const rest = minutes % 60;
  return rest === 0 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 60)} h ${rest} min`;
}

/**
 * What the agent is waiting on (a CI run, a build), run by the app outside the agent's turn. When
 * one ends for any reason the agent is sent a message and gets a turn. Each can be cancelled here.
 */
export function WaitingMonitors({
  monitors,
  now = Date.now() / 1000,
  onCancel,
}: {
  monitors: Monitor[];
  now?: number;
  onCancel: (id: string) => void;
}) {
  if (monitors.length === 0) {
    return null;
  }
  return (
    <section aria-label="Waiting on" className="mb-2 flex flex-col gap-1.5">
      <p className="px-1 text-small text-cg-muted">
        Waiting on ({monitors.length}). The agent is told when each ends, whatever the reason.
      </p>
      <ul className="flex flex-col gap-1">
        {monitors.map((item) => (
          <li
            key={item.id}
            className="flex items-center gap-2 rounded-cg-md border border-cg-line bg-cg-tint py-1.5 pr-1.5 pl-3"
          >
            <Eye aria-hidden="true" className="flex-none text-cg-muted" size={13} />
            <span className="min-w-0 flex-1 truncate text-ui text-cg-ink" title={item.command}>
              {item.description}
            </span>
            <span className="flex-none text-small text-cg-muted-strong tabular-nums">
              {item.until ? "checking · " : ""}
              {elapsedLabel(item.started_at, now)}
            </span>
            <button
              aria-label={`Cancel waiting on: ${item.description}`}
              className="grid h-6 w-6 flex-none place-items-center rounded-cg-sm text-cg-muted hover:bg-cg-line hover:text-cg-ink"
              title="Stop waiting (the agent is told)"
              type="button"
              onClick={() => onCancel(item.id)}
            >
              <X aria-hidden="true" size={13} />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
