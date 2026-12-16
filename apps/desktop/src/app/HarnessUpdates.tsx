import { ArrowRight, Check, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ProviderMark } from "../chat/ProviderMark";
import type { HarnessRelease } from "../lib/harnessUpdates";
import type { HarnessUpdatesState, UpdateRun } from "../lib/useHarnessUpdates";
import { Button } from "../ui/Button";
import { tideRows, TIDE_ENERGY } from "./tide";

const COLS = 46;
const ROWS = 4;
/** An update that went well is read, then the row goes. */
export const DONE_LINGER_MS = 7000;

/** Waves of ASCII that go from quiet to full while an update runs and settle when it is over. */
function Tide({ mood }: { mood: keyof typeof TIDE_ENERGY }) {
  const [rows, setRows] = useState(() => tideRows(COLS, ROWS, 0, TIDE_ENERGY[mood]));
  const energy = useRef<number>(TIDE_ENERGY[mood]);
  const target = useRef<number>(TIDE_ENERGY[mood]);
  target.current = TIDE_ENERGY[mood];

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setRows(tideRows(COLS, ROWS, 0, TIDE_ENERGY[mood]));
      return;
    }
    const started = performance.now();
    const timer = window.setInterval(() => {
      // The energy eases toward what the mood asks for, so a change of mood is a swell, not a cut.
      energy.current += (target.current - energy.current) * 0.12;
      setRows(tideRows(COLS, ROWS, (performance.now() - started) / 1000, energy.current));
    }, 110);
    return () => window.clearInterval(timer);
  }, [mood]);

  return (
    <div aria-hidden="true" className="relative h-[58px] flex-none overflow-hidden border-b border-cg-line">
      <pre className="m-0 px-3 pt-1 font-mono text-[12px] leading-[14px] whitespace-pre text-cg-muted select-none">{rows.join("\n")}</pre>
      <span className="pointer-events-none absolute inset-0 bg-gradient-to-r from-cg-float via-transparent to-cg-float" />
    </div>
  );
}

function Versions({ item }: { item: HarnessRelease }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5 font-mono text-small text-cg-muted-strong">
      <span className="truncate">{item.installed ?? "unknown"}</span>
      <ArrowRight aria-hidden="true" className="flex-none text-cg-muted" size={12} />
      <span className="truncate font-semibold text-cg-accent">{item.latest}</span>
    </span>
  );
}

function Row({
  item,
  run,
  onRun,
  onLater,
  onClear,
}: {
  item: HarnessRelease;
  run: UpdateRun | undefined;
  onRun: () => void;
  onLater: () => void;
  onClear: () => void;
}) {
  const done = run?.kind === "done";
  useEffect(() => {
    if (!done) {
      return;
    }
    const timer = window.setTimeout(onClear, DONE_LINGER_MS);
    return () => window.clearTimeout(timer);
  }, [done, onClear]);

  return (
    <li className="flex flex-col gap-2 py-2.5 first:pt-0 last:pb-0" data-provider={item.provider}>
      <div className="flex items-center gap-2.5">
        <ProviderMark provider={item.provider} size={20} />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-ui font-semibold text-cg-ink">{item.name}</span>
          {done ? (
            <span className="font-mono text-small text-cg-green">
              {run.installed ? `Now on ${run.installed}` : "Updated"}
            </span>
          ) : (
            <Versions item={item} />
          )}
        </div>
        {done ? <Check aria-label="Updated" className="flex-none text-cg-green" role="img" size={16} /> : null}
        {!run || run.kind === "failed" ? (
          <div className="flex flex-none items-center gap-1.5">
            <Button size="sm" variant="quiet" onClick={run?.kind === "failed" ? onClear : onLater}>
              {run?.kind === "failed" ? "Close" : "Later"}
            </Button>
            {item.command ? (
              <Button size="sm" variant="primary" title={`Runs: ${item.command}`} onClick={onRun}>
                {run?.kind === "failed" ? "Try again" : "Update"}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      {run?.kind === "running" ? (
        <p aria-live="polite" className="truncate font-mono text-small text-cg-muted-strong" title={run.line ?? undefined}>
          {run.line ?? `${item.command ?? "updating"}…`}
        </p>
      ) : null}
      {run?.kind === "failed" ? (
        <p className="max-h-16 overflow-auto font-mono text-small break-words text-cg-red" role="alert">
          {run.message}
        </p>
      ) : null}
      {!run && !item.command ? (
        <p className="text-small text-cg-muted-strong">
          It was installed in a way Ataraxia cannot update. Update it the way you installed it.
        </p>
      ) : null}
      {run?.kind === "running" ? (
        <p className="text-small text-cg-muted">Chats already open keep the old version until they restart.</p>
      ) : null}
    </li>
  );
}

/**
 * Reminds the person that an agent they have installed has a newer release, and updates it when they
 * agree. The card opens on a band of ASCII waves, drawn in the same characters as the empty chat: nearly
 * still while it waits, rising while an update runs, settled when it ends. It says nothing when every
 * agent is up to date, when a lookup fails, and about a release the person put off.
 */
export function HarnessUpdates({ state }: { state: HarnessUpdatesState }) {
  const { updates, runs, run, later, clear } = state;
  if (updates.length === 0) {
    return null;
  }
  const running = updates.some((item) => runs[item.provider]?.kind === "running");
  const settled = updates.every((item) => runs[item.provider]?.kind === "done");
  const mood = running ? "running" : settled ? "settled" : "waiting";
  const plural = updates.length > 1;
  return (
    <section
      aria-label="Agent updates"
      className="harness-card fixed bottom-5 left-5 z-50 flex w-[380px] max-w-[calc(100vw-2.5rem)] flex-col overflow-hidden rounded-cg-lg border border-cg-line-strong bg-cg-float text-small leading-5 text-cg-ink shadow-cg-pop"
      role="status"
    >
      <Tide mood={mood} />
      <div className="flex flex-col gap-2.5 px-4 pt-3 pb-3.5">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <h2 className="text-ui font-semibold">{plural ? "New versions of your agents" : "A new version of your agent"}</h2>
            <p className="text-cg-muted-strong">Ataraxia keeps their own updaters off, so they stay as they are until you say.</p>
          </div>
          {!running ? (
            <Button
              aria-label="Put off all"
              title="Put off until a newer release"
              variant="icon"
              onClick={() => updates.forEach((item) => !runs[item.provider] && later(item.provider))}
            >
              <X aria-hidden="true" size={14} />
            </Button>
          ) : null}
        </div>
        <ul className="flex flex-col divide-y divide-cg-line">
          {updates.map((item) => (
            <Row
              key={item.provider}
              item={item}
              run={runs[item.provider]}
              onClear={() => clear(item.provider)}
              onLater={() => later(item.provider)}
              onRun={() => run(item.provider)}
            />
          ))}
        </ul>
      </div>
    </section>
  );
}
