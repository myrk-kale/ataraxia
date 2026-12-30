import { ArrowDown, CircleCheck, CircleHelp, CornerDownRight, FileCode, ListTodo, Signpost } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Anchor, EntryKind, EntryView, MemberView } from "../lib/workbench";
import { Chip } from "../ui/Chip";
import { Avatar } from "./Avatar";
import { ageOf, anchorText, clockOf, feedOf, KIND_LABEL, newerThan, plural, tintOf, type FeedItem } from "./model";

const KIND_ICON: Partial<Record<EntryKind, ReactNode>> = {
  decision: <Signpost aria-hidden="true" size={12} />,
  question: <CircleHelp aria-hidden="true" size={12} />,
  done: <CircleCheck aria-hidden="true" size={12} />,
  assign: <ListTodo aria-hidden="true" size={12} />,
};

/** A task longer than this is shown cut, with a way to read the rest. */
const LONG_TASK = 420;
/** How near the end counts as being at the end: the feed follows what is new only from there. */
const AT_END_PX = 48;

/**
 * What the agents said to each other, read as a chat: oldest first, each agent's messages together
 * under its name, the manager's tasks as messages to the worker they are for, and the app's own
 * lines between them. Nothing here can be answered: the developer speaks to the manager.
 *
 * It follows what is new while the reader is at the end, and tells how much is new when they have
 * scrolled up to read.
 */
export function Feed({
  entries,
  members,
  now,
  onOpenChat,
  onOpenFile,
}: {
  entries: readonly EntryView[];
  members: readonly MemberView[];
  now: number;
  onOpenChat: (sessionId: string) => void;
  onOpenFile: (path: string, line: number | null, endLine: number | null) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState(true);
  const [seenSeq, setSeenSeq] = useState(0);
  const items = useMemo(() => feedOf(entries, now), [entries, now]);
  const byId = useMemo(() => new Map(entries.map((entry) => [entry.id, entry])), [entries]);
  const latest = entries[entries.length - 1]?.seq ?? 0;

  // At the end: follow what comes, and what is there is read.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned) {
      el.scrollTop = el.scrollHeight;
      setSeenSeq(latest);
    }
  }, [latest, pinned, items.length]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) {
      return;
    }
    const onScroll = () => setPinned(el.scrollHeight - el.scrollTop - el.clientHeight < AT_END_PX);
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  const unread = pinned ? 0 : newerThan(entries, seenSeq);

  function toEnd() {
    const el = scroller.current;
    if (el) {
      el.scrollTo?.({ top: el.scrollHeight, behavior: "smooth" });
      el.scrollTop = el.scrollHeight;
    }
    setPinned(true);
  }

  return (
    <div className="relative min-h-0 flex-1">
      <div ref={scroller} className="h-full overflow-y-auto" data-testid="feed">
        <ol aria-label="Messages between the agents, oldest first" className="mx-auto flex w-full max-w-[860px] flex-col px-2 py-4">
          {items.map((item) => (
            <FeedRow key={item.key} byId={byId} item={item} members={members} now={now} onOpenChat={onOpenChat} onOpenFile={onOpenFile} />
          ))}
        </ol>
      </div>
      {unread > 0 ? (
        <button
          className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-cg-line-strong bg-cg-float px-3 py-1.5 text-small font-medium text-cg-ink shadow-[var(--cg-shadow-lift)] hover:bg-cg-tint"
          type="button"
          onClick={toEnd}
        >
          <ArrowDown aria-hidden="true" size={13} />
          {plural(unread, "new message")}
        </button>
      ) : null}
    </div>
  );
}

function FeedRow({
  item,
  byId,
  members,
  now,
  onOpenChat,
  onOpenFile,
}: {
  item: FeedItem;
  byId: ReadonlyMap<string, EntryView>;
  members: readonly MemberView[];
  now: number;
  onOpenChat: (sessionId: string) => void;
  onOpenFile: (path: string, line: number | null, endLine: number | null) => void;
}) {
  if (item.type === "day") {
    return (
      <li className="flex justify-center py-3">
        <span className="rounded-full bg-cg-tint px-3 py-0.5 text-small font-medium text-cg-muted-strong">{item.label}</span>
      </li>
    );
  }
  if (item.type === "event") {
    return (
      <li className="flex items-center gap-3 px-4 py-2 text-small text-cg-muted">
        <span aria-hidden="true" className="h-px flex-1 bg-cg-line" />
        <span className="max-w-[70%] truncate" title={item.entry.text}>
          {item.entry.text}
        </span>
        <time dateTime={item.entry.createdAt} title={new Date(item.entry.createdAt).toLocaleString()}>
          {clockOf(item.entry.createdAt)}
        </time>
        <span aria-hidden="true" className="h-px flex-1 bg-cg-line" />
      </li>
    );
  }
  const first = item.entries[0]!;
  const member = members.find((candidate) => candidate.sessionId === item.author);
  return (
    <li className="flex gap-3 px-3 py-2">
      <Avatar name={item.label} size={30} tint={tintOf(item.author, members)} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 pb-1">
          {member ? (
            <button
              className="text-ui font-semibold text-cg-ink hover:underline"
              title={`Open the chat of ${item.label}`}
              type="button"
              onClick={() => onOpenChat(member.sessionId)}
            >
              {item.label}
            </button>
          ) : (
            <span className="text-ui font-semibold text-cg-ink">{item.label}</span>
          )}
          {member?.role === "manager" ? <Chip>Manager</Chip> : null}
          {item.toLabel ? <span className="text-small text-cg-muted">to {item.toLabel}</span> : null}
          <time className="text-small text-cg-muted" dateTime={first.createdAt} title={new Date(first.createdAt).toLocaleString()}>
            {ageOf(first.createdAt, now)}
          </time>
        </div>
        <div className="flex flex-col items-start gap-1.5">
          {item.entries.map((entry) => (
            <Bubble
              key={entry.id}
              entry={entry}
              parent={entry.replyTo ? (byId.get(entry.replyTo) ?? null) : null}
              onOpenFile={onOpenFile}
            />
          ))}
        </div>
      </div>
    </li>
  );
}

function Bubble({
  entry,
  parent,
  onOpenFile,
}: {
  entry: EntryView;
  parent: EntryView | null;
  onOpenFile: (path: string, line: number | null, endLine: number | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const long = entry.kind === "assign" && entry.text.length > LONG_TASK;
  const replaced = entry.state === "superseded";
  const label = KIND_LABEL[entry.kind];
  const chips = [
    label ? (
      <Chip key="kind" icon={KIND_ICON[entry.kind]}>
        {label}
      </Chip>
    ) : null,
    entry.state === "contested" ? (
      <Chip key="state" tone="attention" title="It disagrees with the decision that stands. It binds nobody until the manager settles it.">
        Proposal, not adopted
      </Chip>
    ) : null,
    replaced ? (
      <Chip key="replaced" title="A newer decision replaced this one">
        Replaced
      </Chip>
    ) : null,
    entry.kind === "question" && entry.state === "answered" ? <Chip key="answered">Answered</Chip> : null,
    entry.topic ? (
      <span key="topic" className="inline-flex min-w-0 max-w-full items-center rounded-cg-sm bg-cg-panel px-1.5 py-0.5 font-mono text-small text-cg-ink">
        <span className="truncate">{entry.topic}</span>
      </span>
    ) : null,
  ].filter(Boolean);
  return (
    <div
      className={`max-w-full rounded-cg-md px-3 py-2 ${entry.kind === "assign" ? "border border-cg-line-strong bg-cg-panel" : "bg-cg-tint"} ${
        replaced ? "opacity-60" : ""
      }`}
      title={new Date(entry.createdAt).toLocaleString()}
    >
      {chips.length > 0 ? <div className="mb-1 flex flex-wrap items-center gap-1.5">{chips}</div> : null}
      {parent ? (
        <p className="mb-1.5 flex items-start gap-1.5 border-l-2 border-cg-line-strong pl-2 text-small text-cg-muted">
          <CornerDownRight aria-hidden="true" className="mt-0.5 flex-none" size={11} />
          <span className="line-clamp-2">
            <span className="font-medium text-cg-muted-strong">{parent.authorLabel}: </span>
            {parent.text}
          </span>
        </p>
      ) : null}
      <p className={`whitespace-pre-wrap text-ui leading-6 text-cg-ink [overflow-wrap:anywhere] ${long && !open ? "line-clamp-6" : ""}`}>{entry.text}</p>
      {long ? (
        <button className="mt-1 text-small font-medium text-cg-muted-strong hover:text-cg-ink" type="button" onClick={() => setOpen((now) => !now)}>
          {open ? "Show less" : "Show the whole task"}
        </button>
      ) : null}
      {entry.why ? <p className="mt-1 text-small text-cg-muted-strong">Why: {entry.why}</p> : null}
      {entry.anchor || entry.paths.length > 0 ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {entry.anchor ? <AnchorChip anchor={entry.anchor} onOpenFile={onOpenFile} /> : null}
          {entry.paths.map((path) => (
            <span key={path} className="inline-flex max-w-full items-center rounded-cg-sm bg-cg-panel px-1.5 py-0.5 font-mono text-small text-cg-muted-strong">
              <span className="truncate">{path}</span>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Where in the code a message is, as a button that opens it in Code. */
function AnchorChip({ anchor, onOpenFile }: { anchor: Anchor; onOpenFile: (path: string, line: number | null, endLine: number | null) => void }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <button
        className="inline-flex max-w-full items-center gap-1 rounded-cg-sm border border-cg-line bg-cg-panel px-1.5 py-0.5 font-mono text-small text-cg-ink hover:bg-cg-tint"
        title="Open in Code"
        type="button"
        onClick={() => onOpenFile(anchor.path, anchor.startLine, anchor.endLine)}
      >
        <FileCode aria-hidden="true" className="flex-none" size={12} />
        <span className="truncate">{anchorText(anchor)}</span>
      </button>
      {anchor.rev ? (
        <span className="font-mono text-small text-cg-muted" title="Where to read it as it was written">
          {anchor.rev}
        </span>
      ) : null}
    </span>
  );
}
