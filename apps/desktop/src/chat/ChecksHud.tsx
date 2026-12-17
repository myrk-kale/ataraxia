import { ChevronDown, ListChecks, Loader2 } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { ChecksStatus, Finding } from "../lib/insights";
import { place, viewChecks, type ChecksView, type PassState } from "./checksView";

/** The findings the panel lists before it says how many more there are. */
const SHOWN_FINDINGS = 8;

const SEVERITY_TONE: Record<string, string> = {
  error: "text-cg-del-fg",
  warning: "text-cg-amber-text",
};

function State({ state }: { state: PassState }) {
  if (state.kind === "none") return <span className="text-cg-muted">not run</span>;
  if (state.kind === "working") {
    return (
      <span className="flex min-w-0 items-center gap-1 text-cg-muted-strong">
        <Loader2 aria-hidden="true" className="flex-none animate-spin" size={11} />
        <span className="truncate">{state.text}</span>
      </span>
    );
  }
  if (state.kind === "found") return <span className="font-semibold text-cg-amber-text">{state.text}</span>;
  return <span className="text-cg-muted">{state.text}</span>;
}

function Stat({ label, count, children }: { label: string; count?: number; children?: React.ReactNode }) {
  return (
    <div className="contents">
      <dt className="text-cg-muted">{label}</dt>
      <dd className="text-right font-mono text-cg-ink tabular-nums">{count ?? ""}</dd>
      <dd className="flex min-w-0 justify-end truncate">{children}</dd>
    </div>
  );
}

function Stats({ view }: { view: ChecksView }) {
  return (
    <dl className="grid grid-cols-[auto_auto_minmax(0,1fr)] items-baseline gap-x-2.5 gap-y-1.5 text-small">
      <Stat count={view.linters} label="Linters">
        {view.linters > 0 ? <State state={view.lint} /> : null}
      </Stat>
      <Stat count={view.judges} label="Judges">
        {view.judges > 0 ? <State state={view.judge} /> : null}
      </Stat>
      <Stat count={view.skills} label="Skills" />
      <Stat label="Instructions">
        <span className="truncate font-mono text-cg-muted-strong" title={view.instructions.join(", ")}>
          {view.instructions.length > 0 ? view.instructions.join(" ") : <span className="font-sans text-cg-muted">none</span>}
        </span>
      </Stat>
    </dl>
  );
}

function FindingItem({ finding, several }: { finding: Finding; several: boolean }) {
  return (
    <li className="grid gap-0.5">
      <span className="truncate font-mono text-cg-ink" title={place(finding, several)}>
        {place(finding, several)}
      </span>
      <span className="text-cg-muted-strong">
        <span className={SEVERITY_TONE[finding.severity] ?? "text-cg-muted"}>{finding.severity}</span>
        <span className="text-cg-muted"> · {finding.check} · </span>
        {finding.message}
      </span>
    </li>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="grid gap-1.5">
      <h3 className="text-small font-semibold text-cg-muted">{title}</h3>
      {children}
    </section>
  );
}

function Details({ status, view }: { status: ChecksStatus; view: ChecksView }) {
  const hidden = view.findings.length - SHOWN_FINDINGS;
  const rules = status.repositories.flatMap((repo) => repo.linters.map((rule) => ({ repo: repo.name, rule })));
  const judges = status.repositories.flatMap((repo) => repo.judges.map((judge) => ({ repo: repo.name, judge })));
  return (
    <div className="grid gap-3.5 text-small">
      {view.problems.length > 0 ? (
        <Section title="Could not be read">
          <ul className="grid gap-1">
            {view.problems.map((problem) => (
              <li key={problem} className="break-words text-cg-amber-text">
                {problem}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      {view.findings.length > 0 ? (
        <Section title="Found in the last change">
          <ul className="grid gap-2">
            {view.findings.slice(0, SHOWN_FINDINGS).map((finding, at) => (
              <FindingItem key={at} finding={finding} several={view.several} />
            ))}
          </ul>
          {hidden > 0 ? <p className="text-cg-muted">and {hidden} more</p> : null}
        </Section>
      ) : null}
      {rules.length > 0 ? (
        <Section title="Linters">
          <ul className="grid gap-1">
            {rules.map(({ repo, rule }) => (
              <li key={`${repo}:${rule.file}:${rule.id}`} className="flex min-w-0 items-baseline gap-2" title={rule.message || rule.file}>
                <span className={`min-w-0 flex-1 truncate font-mono ${rule.severity === "off" ? "text-cg-muted line-through" : "text-cg-ink"}`}>{rule.id}</span>
                <span className="flex-none text-cg-muted">{rule.language}</span>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      {judges.length > 0 ? (
        <Section title="Judges">
          <ul className="grid gap-1.5">
            {judges.map(({ repo, judge }) => (
              <li key={`${repo}:${judge.file}`} className="grid gap-0.5">
                <span className="truncate font-mono text-cg-ink">{judge.name}</span>
                {judge.description ? <span className="text-cg-muted-strong">{judge.description}</span> : null}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      <p className="text-cg-muted">
        Kept in <span className="font-mono">.agents/</span> of each repository. Ask the agent to add or change one.
      </p>
    </div>
  );
}

/**
 * What the repositories of a chat give their agents and how the checks went, in the empty side of
 * the chat. A few lines of stats; they open to the findings and the lists.
 */
export function ChecksHud({ status }: { status: ChecksStatus }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const view = viewChecks(status);
  if (view.empty) return null;
  return (
    <aside aria-label="Checks" className="w-[212px] rounded-cg-md border border-cg-line bg-cg-panel/85 px-3 py-2.5 text-cg-ink">
      <button
        aria-controls={id}
        aria-expanded={open}
        className="-mx-1 mb-2 flex w-[calc(100%+0.5rem)] cursor-pointer items-center justify-between rounded-cg-sm px-1 text-small font-semibold text-cg-muted hover:text-cg-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-cg-ink"
        type="button"
        onClick={() => setOpen((value) => !value)}
      >
        <span>
          Checks
          {view.attention ? <span className="font-normal text-cg-amber-text"> · needs a look</span> : null}
        </span>
        <ChevronDown aria-hidden="true" className={`transition-transform ${open ? "rotate-180" : ""}`} size={13} />
      </button>
      <Stats view={view} />
      {open ? (
        <div className="mt-3 max-h-[55vh] overflow-y-auto border-t border-cg-line pt-3" id={id}>
          <Details status={status} view={view} />
        </div>
      ) : null}
    </aside>
  );
}

/** The same panel behind a button in the header, for a window too narrow to keep it at the side. */
export function ChecksButton({ status }: { status: ChecksStatus }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [box, setBox] = useState({ left: 0, top: 0 });
  const view = viewChecks(status);
  if (view.empty) return null;
  function show() {
    const rect = button.current?.getBoundingClientRect();
    if (!rect) return;
    setBox({ left: Math.max(8, Math.min(rect.left, window.innerWidth - 316)), top: rect.bottom + 6 });
    panel.current?.showPopover();
  }
  return (
    <>
      <button
        ref={button}
        aria-controls={id}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={view.attention ? "Checks: something needs a look. Show details" : "Checks. Show details"}
        className="relative grid h-8 w-8 flex-none cursor-pointer place-items-center rounded-cg-sm text-cg-muted-strong hover:bg-cg-line focus-visible:outline focus-visible:outline-2 focus-visible:outline-cg-ink"
        title="Checks"
        type="button"
        onClick={show}
      >
        <ListChecks aria-hidden="true" size={15} />
        {view.attention ? <span aria-hidden="true" className="absolute top-1 right-1 h-2 w-2 rounded-full border border-cg-panel bg-cg-amber" /> : null}
      </button>
      <div
        ref={panel}
        aria-label="Checks"
        className="fixed inset-auto m-0 max-h-[70vh] w-[300px] overflow-y-auto rounded-cg-lg border border-cg-line bg-cg-panel p-3.5 text-cg-ink shadow-cg-pop"
        id={id}
        popover="auto"
        role="dialog"
        style={{ left: box.left, top: box.top, bottom: "auto", right: "auto" }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            panel.current?.hidePopover();
            button.current?.focus();
          }
        }}
        onToggle={(event) => setOpen((event.nativeEvent as ToggleEvent).newState === "open")}
      >
        <h2 className="mb-3 text-ui font-semibold">Checks</h2>
        <Stats view={view} />
        <div className="mt-3 border-t border-cg-line pt-3">
          <Details status={status} view={view} />
        </div>
      </div>
    </>
  );
}
