import { Check, MessagesSquare, TriangleAlert } from "lucide-react";
import type { CSSProperties } from "react";
import type { MemberView } from "../lib/workbench";
import { Avatar } from "./Avatar";
import { plural, statusOf, tintOf, type Tone } from "./model";

/** The ring around an agent says what it is doing; the word is always there for a reader that cannot see colour. */
const RING: Record<Tone, string> = {
  working: "var(--cg-accent)",
  needs: "var(--cg-amber)",
  idle: "var(--cg-control)",
  done: "var(--cg-green)",
  bad: "var(--cg-red)",
};

const ORB = 22;
const RADIUS = 12;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/**
 * An agent as a small tinted disc inside a ring. While it works, an arc of the ring goes round; when it waits for the
 * developer the ring breathes; when it is done the ring closes. The disc keeps the tint it has on the whole run.
 */
function Orb({ member, tint }: { member: MemberView; tint: number | null }) {
  const { tone } = statusOf(member);
  const size = ORB + 8;
  const style: CSSProperties = { width: size, height: size };
  return (
    <span aria-hidden="true" className="relative grid flex-none place-items-center" style={style}>
      <svg
        className={tone === "working" ? "crew-orbit" : tone === "needs" ? "crew-breathe" : undefined}
        height={size}
        viewBox="0 0 32 32"
        width={size}
      >
        <circle cx="16" cy="16" fill="none" opacity={tone === "idle" ? 0.5 : 0.2} r={RADIUS} stroke={RING[tone]} strokeWidth="1.6" />
        <circle
          cx="16"
          cy="16"
          fill="none"
          opacity={tone === "idle" ? 0 : 1}
          r={RADIUS}
          stroke={RING[tone]}
          strokeDasharray={tone === "working" ? `${CIRCUMFERENCE * 0.28} ${CIRCUMFERENCE}` : `${CIRCUMFERENCE} 0`}
          strokeLinecap="round"
          strokeWidth="1.8"
          transform="rotate(-90 16 16)"
        />
      </svg>
      <span className="absolute inset-0 grid place-items-center">
        <Avatar name={member.title} size={ORB - 4} tint={tint} />
      </span>
      {tone === "done" ? (
        <span className="absolute -right-px -bottom-px grid h-3 w-3 place-items-center rounded-full bg-cg-green text-cg-panel ring-2 ring-cg-panel">
          <Check size={8} strokeWidth={3.5} />
        </span>
      ) : null}
    </span>
  );
}

function changes(member: MemberView) {
  return member.filesChanged === 0 ? (
    "no changes yet"
  ) : (
    <>
      {plural(member.filesChanged, "file")} <span className="text-cg-add-fg">+{member.additions}</span>{" "}
      <span className="text-cg-del-fg">−{member.deletions}</span>
    </>
  );
}

/**
 * The workers of a run, in the row where a chat's subagents are: one orb each, after a hairline that sets
 * them apart. The one on screen opens into a pill with what it has changed. At the end, the log: what the
 * agents said to each other and the files more than one of them changed.
 */
export function CrewOrbs({
  workers,
  members,
  selected,
  logOpen,
  newMessages,
  collisions,
  shared,
  onSelect,
  onToggleLog,
}: {
  workers: readonly MemberView[];
  /** The whole run, manager first: a worker's tint is its place in it. */
  members: readonly MemberView[];
  selected: string | null;
  logOpen: boolean;
  /** What the agents said since the log was last open. */
  newMessages: number;
  /** Files changed on the same lines by more than one worker. */
  collisions: number;
  /** Files changed by more than one worker. */
  shared: number;
  onSelect: (sessionId: string) => void;
  onToggleLog: () => void;
}) {
  const done = workers.filter((member) => member.reported).length;
  return (
    <div aria-label="Crew" className="flex flex-none items-center gap-1" role="group">
      <span aria-hidden="true" className="mx-1.5 h-4 w-px flex-none bg-cg-line-strong" />
      <span className="flex-none pr-0.5 text-small font-medium text-cg-muted tabular-nums" title={`${done} of ${plural(workers.length, "worker")} done`}>
        Crew {done}/{workers.length}
      </span>
      {workers.map((member) => {
        const { word, tone } = statusOf(member);
        const active = selected === member.sessionId;
        return (
          <button
            key={member.sessionId}
            aria-pressed={active}
            className={`flex max-w-[260px] flex-none items-center gap-1.5 rounded-full border py-px pr-2.5 pl-px text-small transition-colors ${
              active
                ? "border-cg-line-strong bg-cg-tint text-cg-ink"
                : "border-transparent text-cg-muted-strong hover:bg-cg-tint hover:text-cg-ink"
            }`}
            title={`${member.title}: ${word}${member.branch ? ` · ${member.branch}` : ""}`}
            type="button"
            onClick={() => onSelect(member.sessionId)}
          >
            <Orb member={member} tint={tintOf(member.sessionId, members)} />
            <span className={`truncate ${active ? "max-w-[120px]" : "max-w-[96px]"}`}>{member.title}</span>
            {active ? <span className="flex-none text-cg-muted tabular-nums">{changes(member)}</span> : null}
            {tone === "needs" ? <span className="flex-none text-cg-amber-text">needs you</span> : null}
            <span className="sr-only">{word}</span>
          </button>
        );
      })}
      <button
        aria-expanded={logOpen}
        aria-label={newMessages > 0 ? `Crew log, ${newMessages} new` : "Crew log"}
        className={`relative ml-0.5 grid h-7 w-7 flex-none place-items-center rounded-full transition-colors ${
          logOpen ? "bg-cg-tint text-cg-ink" : "text-cg-muted hover:bg-cg-tint hover:text-cg-ink"
        }`}
        title={shared > 0 ? `What they said · ${plural(shared, "file")} changed by more than one` : "What the agents said to each other"}
        type="button"
        onClick={onToggleLog}
      >
        {shared > 0 ? (
          <TriangleAlert aria-hidden="true" className={collisions > 0 ? "text-cg-amber-text" : undefined} size={13} />
        ) : (
          <MessagesSquare aria-hidden="true" size={13} />
        )}
        {newMessages > 0 ? <span aria-hidden="true" className="absolute top-0.5 right-0.5 h-1.5 w-1.5 rounded-full bg-cg-accent" /> : null}
      </button>
    </div>
  );
}
