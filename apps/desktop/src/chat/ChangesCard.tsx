import { ChevronRight, ListTree, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { chatChangeDiff, type ChangeRepo, type ChangeSummary, type FileChange } from "../lib/insights";
import type { ChangedFile } from "../lib/insights";
import { errorText } from "../lib/useInsightEvents";
import { Dialog } from "../ui/Overlay";
import { FILE_PAGE, ShowMore } from "../ui/ShowMore";
import { agentFilesFirst, isAgentFile } from "./agentFiles";
import { parseUnifiedDiff, rowCount, sideBySide, type DiffHunk } from "./diffHunks";

/** A change that takes more rows than this side by side opens in a window instead of in the list. */
export const INLINE_MAX_ROWS = 60;

const CHANGE_LABEL: Record<FileChange, string> = {
  added: "Added",
  modified: "Modified",
  deleted: "Deleted",
  renamed: "Renamed",
};

type Entry = { repo: ChangeRepo; file: ChangedFile };

function entriesOf(summary: ChangeSummary): Entry[] {
  const entries = summary.repositories.flatMap((repo) => repo.files.map((file) => ({ repo, file })));
  return agentFilesFirst(entries, (entry) => entry.file.path);
}

function Counts({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <span className="flex-none font-mono tabular-nums">
      <span className="text-cg-add-fg">+{additions}</span> <span className="text-cg-del-fg">-{deletions}</span>
    </span>
  );
}

function totals(entries: readonly Entry[]) {
  return entries.reduce(
    (sum, { file }) => ({ additions: sum.additions + file.additions, deletions: sum.deletions + file.deletions }),
    { additions: 0, deletions: 0 },
  );
}

const plural = (count: number) => `${count} ${count === 1 ? "file" : "files"}`;

/** The hunks of one file, each with what was there on the left and what is there now on the right. */
export function HunkList({ hunks }: { hunks: readonly DiffHunk[] }) {
  return (
    <div className="flex flex-col gap-2.5 font-mono text-small leading-5">
      {hunks.map((hunk) => (
        <section key={`${hunk.oldStart}:${hunk.newStart}`} aria-label={`Lines from ${hunk.newStart}`} className="overflow-hidden rounded-cg-sm border border-cg-line">
          <div className="border-b border-cg-line bg-cg-sidebar px-2.5 py-1 text-cg-muted">{hunk.header}</div>
          {sideBySide(hunk).map((row, at) => (
            <div key={at} className="grid grid-cols-2 divide-x divide-cg-line">
              <Cell cell={row.left} />
              <Cell cell={row.right} />
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

function Cell({ cell }: { cell: { no: number; text: string; kind: "add" | "del" | "context" } | null }) {
  const tone = cell === null ? "bg-cg-sidebar/40" : cell.kind === "add" ? "bg-cg-add-bg" : cell.kind === "del" ? "bg-cg-del-bg" : "";
  return (
    <div className={`flex min-w-0 gap-2 px-2 ${tone}`}>
      <span aria-hidden="true" className="w-8 flex-none text-right text-cg-muted select-none">
        {cell?.no ?? ""}
      </span>
      <span className="min-w-0 flex-1 break-words whitespace-pre-wrap text-cg-ink">{cell?.text ?? ""}</span>
    </div>
  );
}

type Diff = { kind: "loading" } | { kind: "failed"; message: string } | { kind: "ready"; hunks: DiffHunk[] };

function useFileDiff(sessionId: string, entry: Entry, active: boolean): Diff {
  const [diff, setDiff] = useState<Diff>({ kind: "loading" });
  useEffect(() => {
    if (!active || entry.file.binary) return;
    let current = true;
    chatChangeDiff(sessionId, entry.repo, entry.file.path)
      .then((text) => current && setDiff({ kind: "ready", hunks: parseUnifiedDiff(text) }))
      .catch((error: unknown) => current && setDiff({ kind: "failed", message: errorText(error) }));
    return () => {
      current = false;
    };
  }, [active, sessionId, entry]);
  return diff;
}

function DiffBody({ diff, binary, inline, onOpenWindow }: { diff: Diff; binary: boolean; inline: boolean; onOpenWindow: () => void }) {
  if (binary) return <p className="px-3.5 py-3 text-small text-cg-muted">A binary file: there is no text to compare.</p>;
  if (diff.kind === "loading") return <p className="px-3.5 py-3 text-small text-cg-muted">Reading the change…</p>;
  if (diff.kind === "failed") return <p className="px-3.5 py-3 text-small text-cg-del-fg" role="alert">Could not read the change: {diff.message}</p>;
  if (diff.hunks.length === 0) return <p className="px-3.5 py-3 text-small text-cg-muted">Nothing to compare in this file.</p>;
  const rows = rowCount(diff.hunks);
  if (inline && rows > INLINE_MAX_ROWS) {
    return (
      <p className="px-3.5 py-3 text-small text-cg-muted-strong">
        A large change ({rows} lines side by side).{" "}
        <button className="cursor-pointer text-cg-accent underline" type="button" onClick={onOpenWindow}>
          Open it in a window
        </button>
      </p>
    );
  }
  return (
    <div className="px-3.5 py-3">
      <div className="mb-1.5 grid grid-cols-2 gap-2 text-small font-semibold text-cg-muted">
        <span>Before</span>
        <span>After</span>
      </div>
      <HunkList hunks={diff.hunks} />
    </div>
  );
}

function FileRow({ entry, sessionId, showRepository }: { entry: Entry; sessionId: string; showRepository: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const [windowOpen, setWindowOpen] = useState(false);
  const { file, repo } = entry;
  const diff = useFileDiff(sessionId, entry, expanded || windowOpen);
  const name = showRepository ? `${repo.name}/${file.path}` : file.path;
  const forAgents = isAgentFile(file.path);

  return (
    <li className="border-t border-cg-line first:border-t-0">
      <div className="flex items-center gap-1 pr-2">
        <button
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 py-2.5 pl-3.5 text-left text-small hover:bg-cg-sidebar"
          type="button"
          onClick={() => setExpanded((open) => !open)}
        >
          <ChevronRight aria-hidden="true" className={`flex-none text-cg-muted transition-transform ${expanded ? "rotate-90" : ""}`} size={13} />
          <span className="min-w-0 flex-1 truncate font-mono text-cg-ink" title={name}>
            {name}
          </span>
          {forAgents ? (
            <span className="flex-none text-cg-amber-text" title="Agents read this file or are checked against it">
              For agents
            </span>
          ) : null}
          <span className="flex-none text-cg-muted">{CHANGE_LABEL[file.change]}</span>
          <Counts additions={file.additions} deletions={file.deletions} />
        </button>
        {file.binary ? null : (
          <button
            aria-label={`Open the changes of ${file.path} in a window`}
            className="grid h-7 w-7 flex-none cursor-pointer place-items-center rounded-cg-sm text-cg-muted hover:bg-cg-line hover:text-cg-ink"
            type="button"
            onClick={() => setWindowOpen(true)}
          >
            <ListTree aria-hidden="true" size={14} />
          </button>
        )}
      </div>
      {expanded ? <DiffBody binary={file.binary} diff={diff} inline onOpenWindow={() => setWindowOpen(true)} /> : null}
      <Dialog className="max-h-[88vh] w-[min(1100px,94vw)] max-w-none" isOpen={windowOpen} label={`Changes of ${file.path}`} size="lg" onClose={() => setWindowOpen(false)}>
        <div className="flex items-center gap-3 border-b border-cg-line px-4 py-3">
          <h2 className="min-w-0 flex-1 truncate font-mono text-ui font-semibold text-cg-ink">{name}</h2>
          <span className="text-small text-cg-muted">{CHANGE_LABEL[file.change]}</span>
          <Counts additions={file.additions} deletions={file.deletions} />
          <button
            aria-label="Close"
            className="grid h-7 w-7 cursor-pointer place-items-center rounded-cg-sm text-cg-muted hover:bg-cg-line hover:text-cg-ink"
            type="button"
            onClick={() => setWindowOpen(false)}
          >
            <X aria-hidden="true" size={14} />
          </button>
        </div>
        <div className="max-h-[calc(88vh-3.5rem)] overflow-auto">
          <DiffBody binary={file.binary} diff={diff} inline={false} onOpenWindow={() => undefined} />
        </div>
      </Dialog>
    </li>
  );
}

/**
 * The files the agent changed since the last list this chat showed. The newest list is open; an
 * older one is a line that opens it. A file opens in place to its hunks, side by side, and a change
 * too large for that opens in a window that scrolls.
 */
export function ChangesCard({ summary, sessionId, latest }: { summary: ChangeSummary; sessionId: string; latest: boolean }) {
  const entries = useMemo(() => entriesOf(summary), [summary]);
  const [open, setOpen] = useState(latest);
  const [shown, setShown] = useState(FILE_PAGE);
  const omitted = summary.repositories.reduce((sum, repo) => sum + (repo.omitted ?? 0), 0);
  const count = entries.length + omitted;
  const { additions, deletions } = totals(entries);
  const several = summary.repositories.length > 1;
  if (entries.length === 0) return null;

  if (!open) {
    return (
      <button
        className="flex max-w-[680px] cursor-pointer items-center gap-2 self-start rounded-cg-md border border-cg-line bg-cg-panel px-3.5 py-2 text-small text-cg-ink hover:bg-cg-sidebar"
        type="button"
        onClick={() => setOpen(true)}
      >
        {plural(count)} changed <Counts additions={additions} deletions={deletions} />
      </button>
    );
  }
  return (
    <section aria-label="Changed files" className="max-w-[680px] min-w-0 overflow-hidden rounded-cg-md border border-cg-line bg-cg-panel">
      <button
        aria-expanded
        className="flex w-full cursor-pointer items-center justify-between border-b border-cg-line px-3.5 py-2.5 text-left text-small hover:bg-cg-sidebar"
        type="button"
        onClick={() => setOpen(false)}
      >
        <span className="font-semibold text-cg-ink">{plural(count)} changed</span>
        <Counts additions={additions} deletions={deletions} />
      </button>
      <ul>
        {entries.slice(0, shown).map((entry) => (
          <FileRow key={`${entry.repo.repositoryId}:${entry.file.path}`} entry={entry} sessionId={sessionId} showRepository={several} />
        ))}
      </ul>
      <ShowMore hidden={entries.length - shown} onClick={() => setShown((now) => now + FILE_PAGE)} />
      {omitted > 0 ? <p className="border-t border-cg-line px-3.5 py-2.5 text-small text-cg-muted">{plural(omitted)} more not listed.</p> : null}
    </section>
  );
}
