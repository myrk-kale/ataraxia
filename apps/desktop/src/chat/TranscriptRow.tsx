import { CopyButton } from "./CopyButton";
import { Bot, Clock, Eye, GitFork } from "lucide-react";
import { memo } from "react";
import { parseMonitorMessage, parseScheduledMessage, type ChatItem } from "../lib/agent";
import { parseBtwReport } from "./btwReport";
import { parseSubagentUpdate } from "./subagentUpdate";
import { Markdown } from "./Markdown";
import { MessageImages } from "./MessageImages";
import type { MessageRow } from "./rows";
import { ToolCard } from "./ToolCard";

const RESTORED_NOTICE = (
  <div
    className="flex items-center gap-3 text-small text-cg-muted"
    role="note"
  >
    <span className="h-px flex-1 bg-cg-line" />
    <span>Earlier messages are shown for reference; the agent starts fresh.</span>
    <span className="h-px flex-1 bg-cg-line" />
  </div>
);

function BtwReport({ text }: { text: string }) {
  const report = parseBtwReport(text);
  if (!report) {
    return null;
  }
  return (
    <section
      aria-label="BTW update"
      className="flex max-w-[680px] min-w-0 flex-col gap-3 rounded-cg-lg border border-cg-line px-5 py-4"
    >
      <h4 className="text-small font-semibold text-cg-muted-strong">BTW update</h4>
      {report.map((entry, index) => (
        <div key={`${index}:${entry.asked}`} className="flex min-w-0 flex-col gap-1.5">
          <p className="text-ui font-medium break-words text-cg-ink [overflow-wrap:anywhere]">{entry.asked}</p>
          {entry.summary ? (
            <div className="min-w-0 text-body leading-[1.7] break-words [overflow-wrap:anywhere]">
              <Markdown text={entry.summary} />
            </div>
          ) : null}
        </div>
      ))}
    </section>
  );
}

function Item({ item, sessionId }: { item: ChatItem; sessionId: string }) {
  if (item.kind === "tool") {
    return (
      <div className="max-w-[680px]">
        <ToolCard tool={item} />
      </div>
    );
  }
  if (item.role === "system") {
    return (
      <div className="flex items-center gap-3 text-small text-cg-muted" role="note">
        <span className="h-px flex-1 bg-cg-line" />
        <span>{item.text}</span>
        <span className="h-px flex-1 bg-cg-line" />
      </div>
    );
  }
  if (item.role === "reasoning") {
    return <details open className="max-w-[680px] min-w-0 text-small text-cg-muted-strong"><summary className="cursor-pointer font-medium">Thinking</summary><div className="mt-2 break-words whitespace-pre-wrap [overflow-wrap:anywhere]">{item.text}</div></details>;
  }
  if (item.role === "user") {
    if (parseBtwReport(item.text)) {
      return <BtwReport text={item.text} />;
    }
    const scheduled = parseScheduledMessage(item.text);
    if (scheduled) {
      // Sent by the app on a schedule the agent made, not typed: a line, not the user's bubble.
      return (
        <div className="flex max-w-[680px] min-w-0 items-start gap-2 self-start text-small text-cg-muted-strong">
          <Clock aria-hidden="true" className="mt-0.5 flex-none" size={13} />
          <p className="min-w-0 break-words [overflow-wrap:anywhere]">
            <span className="font-medium text-cg-ink">Scheduled</span>
            {scheduled.prompt ? ` · ${scheduled.prompt}` : ""}
          </p>
        </div>
      );
    }
    const subagent = parseSubagentUpdate(item.text);
    if (subagent) {
      // Sent by the app when a subagent the agent started ended: a line with its answer to open.
      return (
        <details className="max-w-[680px] min-w-0 self-start text-small text-cg-muted-strong">
          <summary className="flex cursor-pointer items-start gap-2 marker:content-none">
            <Bot aria-hidden="true" className="mt-0.5 flex-none" size={13} />
            <span className="min-w-0 break-words [overflow-wrap:anywhere]">
              <span className="font-medium text-cg-ink">Subagent</span> · {subagent.harness} · {subagent.name}{" "}
              {subagent.outcome}
            </span>
          </summary>
          <div className="mt-2 ml-5 flex min-w-0 flex-col gap-2">
            {subagent.task ? <p className="break-words [overflow-wrap:anywhere]">Task: {subagent.task}</p> : null}
            <div className="break-words text-cg-ink [overflow-wrap:anywhere]">
              <Markdown text={subagent.answer} />
            </div>
          </div>
        </details>
      );
    }
    const monitored = parseMonitorMessage(item.text);
    if (monitored) {
      // Sent by the app when something the agent waited on ended: a line, not the user's bubble.
      return (
        <div className="flex max-w-[680px] min-w-0 items-start gap-2 self-start text-small text-cg-muted-strong">
          <Eye aria-hidden="true" className="mt-0.5 flex-none" size={13} />
          <p className="min-w-0 break-words [overflow-wrap:anywhere]">
            <span className="font-medium text-cg-ink">Monitor</span> · {monitored.summary}
          </p>
        </div>
      );
    }
    return (
      <div className="max-w-[min(80%,600px)] min-w-0 self-end rounded-cg-lg bg-cg-bubble px-5.5 py-4.5 text-body leading-[1.7] break-words whitespace-pre-wrap [overflow-wrap:anywhere]">
        {item.images && item.images.length > 0 ? (
          <MessageImages images={item.images} sessionId={sessionId} />
        ) : null}
        {item.text}
      </div>
    );
  }
  return (
    <div className="max-w-[680px] min-w-0 text-body leading-[1.7] break-words [overflow-wrap:anywhere]">
      <Markdown text={item.text} />
    </div>
  );
}

/**
 * One row of the transcript. A row is drawn again only when its own item changed, so while a
 * reply streams in, the rows above it cost nothing.
 */
export const TranscriptRow = memo(
  function TranscriptRow({ row, sessionId, onFork }: { row: MessageRow; sessionId: string; onFork?: (messageId: string) => void }) {
    const forkable = onFork && row.item.kind === "message" && row.item.role === "assistant" ? row.item.id : null;
    return (
      <div className={`flex flex-col ${row.notice ? "gap-9.5" : "gap-3"}`}>
        {row.notice ? RESTORED_NOTICE : null}
        <Item item={row.item} sessionId={sessionId} />
        {row.copyText ? (
          <div className="flex items-center gap-2 self-start">
            <CopyButton inline what="interaction" read={() => ({ text: row.copyText ?? "" })} />
            {forkable ? (
              <button
                aria-label="Fork the chat from this reply"
                className="flex items-center gap-1 rounded-cg-sm border border-cg-line-strong bg-cg-panel px-2 py-1 text-small text-cg-muted-strong hover:text-cg-ink"
                title="Continue from this reply in a new chat"
                type="button"
                onClick={() => onFork?.(forkable)}
              >
                <GitFork aria-hidden="true" size={12} />
                Fork
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  },
  (before, after) =>
    before.row.item === after.row.item &&
    before.row.notice === after.row.notice &&
    before.row.copyText === after.row.copyText &&
    before.sessionId === after.sessionId &&
    before.onFork === after.onFork,
);
