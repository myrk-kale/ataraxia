import clsx from "clsx";
import { Check, ChevronRight, Copy, Loader2, X } from "lucide-react";
import { memo, useEffect, useMemo, useState } from "react";
import { withDecisionRows, type Row } from "../../../desktop/src/chat/rows";
import type { ChatItem } from "../../../desktop/src/lib/agent";
import type { PlanRun } from "../../../desktop/src/lib/planExecute";
import { summarizeTool } from "../lib/format";
import { useConnection } from "../lib/connection";
import { Loader } from "../ui/primitives";
import { Markdown } from "./Markdown";
import type { Item, ItemImage } from "./model";
import { PlanBlock, type PlanActions } from "./PlanBlocks";

const NO_RUNS: readonly PlanRun[] = [];

/** The messages, with each plan, its progress and its Virtual PRs where the desktop puts them. */
function rowsOf(items: Item[], runs: readonly PlanRun[]): Row[] {
  const messages = items.map((item) => ({
    key: item.kind === "tool" ? `tool-${item.callId}` : `msg-${item.id}`,
    item: item as unknown as ChatItem,
    after: 0,
    notice: false,
  }));
  return withDecisionRows(messages, [], false, [], runs);
}

const SAFE_DATA_IMAGE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i;

function Photo({ sessionId, image }: { sessionId: string; image: ItemImage }) {
  const { call, status } = useConnection();
  const [loaded, setSrc] = useState<string | null>(null);
  // What the phone made of the picture is shown at once; the computer's copy replaces it once it arrives.
  const src = loaded ?? image.src ?? null;
  const connected = status.kind === "connected";
  useEffect(() => {
    if (!connected || loaded || image.src) {
      return;
    }
    let live = true;
    call("chat.attachment", { sessionId, id: image.id }).then(
      (url) => {
        if (live && typeof url === "string" && SAFE_DATA_IMAGE.test(url)) {
          setSrc(url);
        }
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [call, connected, image.id, image.src, loaded, sessionId]);
  return src ? (
    <img src={src} alt={image.name} className="max-h-60 rounded-2xl border border-line object-cover shadow-lift" />
  ) : (
    <span className="rounded-xl border border-line bg-panel px-3 py-1.5 text-[12px] font-medium text-muted shadow-lift">
      {image.name}
    </span>
  );
}

type DiffLine = { kind: "add" | "remove" | "context"; text: string };

function pairDiff(oldStr: string, newStr: string): DiffLine[] {
  const lines: DiffLine[] = [];
  for (const line of oldStr.split("\n")) lines.push({ kind: "remove", text: line });
  for (const line of newStr.split("\n")) lines.push({ kind: "add", text: line });
  return lines;
}

function unifiedDiff(raw: string): DiffLine[] {
  return raw.split("\n").map((line) => {
    if (line.startsWith("+") && !line.startsWith("+++")) return { kind: "add", text: line.slice(1) };
    if (line.startsWith("-") && !line.startsWith("---")) return { kind: "remove", text: line.slice(1) };
    return { kind: "context", text: line };
  });
}

function DiffBlock({ lines }: { lines: DiffLine[] }) {
  return (
    <pre className="max-h-64 overflow-auto rounded-xl border border-line bg-tint py-2 font-mono text-[12px] leading-5">
      {lines.map((line, index) => (
        <div
          key={index}
          className={clsx(
            "whitespace-pre-wrap px-3 [overflow-wrap:anywhere]",
            line.kind === "add" && "bg-add text-add-fg",
            line.kind === "remove" && "bg-del text-del-fg",
            line.kind === "context" && "text-muted-strong",
          )}
        >
          {line.kind === "add" ? "+" : line.kind === "remove" ? "-" : " "} {line.text}
        </div>
      ))}
    </pre>
  );
}

function CopyOutputButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }
  return (
    <button
      type="button"
      aria-label={copied ? "Copied output" : "Copy output"}
      onClick={() => void copy()}
      className="grid size-8 place-items-center rounded-lg text-muted transition-colors hover:bg-tint hover:text-ink active:scale-95"
    >
      {copied ? <Check aria-hidden="true" className="size-3.5 text-green" /> : <Copy aria-hidden="true" className="size-3.5" />}
    </button>
  );
}

function ToolInputView({ input }: { input: string }) {
  if (!input.trim()) return null;
  try {
    const parsed = JSON.parse(input) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const entries = Object.entries(parsed as Record<string, unknown>);
      const map = new Map(entries);
      const oldStr = map.get("old_string");
      const newStr = map.get("new_string");
      const hasPair = typeof oldStr === "string" && typeof newStr === "string";
      const diff = map.get("diff");
      return (
        <div className="space-y-3">
          {entries
            .filter(([k]) => !(hasPair && (k === "old_string" || k === "new_string")) && k !== "diff")
            .map(([key, value]) => {
              const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
              const long = text.includes("\n") || text.length > 80;
              return (
                <div key={key}>
                  <div className="mb-1 text-[11.5px] font-semibold uppercase tracking-[0.03em] text-muted">{key}</div>
                  {long ? (
                    <pre className="max-h-56 overflow-auto whitespace-pre-wrap rounded-xl border border-line bg-tint p-3 font-mono text-[12px] leading-5 [overflow-wrap:anywhere]">
                      {text}
                    </pre>
                  ) : (
                    <div className="break-all font-mono text-[12.5px] text-ink">{text}</div>
                  )}
                </div>
              );
            })}
          {hasPair ? (
            <div>
              <div className="mb-1 text-[11.5px] font-semibold uppercase tracking-[0.03em] text-muted">change</div>
              <DiffBlock lines={pairDiff(oldStr, newStr)} />
            </div>
          ) : null}
          {typeof diff === "string" ? (
            <div>
              <div className="mb-1 text-[11.5px] font-semibold uppercase tracking-[0.03em] text-muted">diff</div>
              <DiffBlock lines={unifiedDiff(diff)} />
            </div>
          ) : null}
        </div>
      );
    }
  } catch {
    // Plain text tool input.
  }
  return (
    <pre className="max-h-56 overflow-auto whitespace-pre-wrap rounded-xl border border-line bg-tint p-3 font-mono text-[12px] leading-5 text-muted-strong [overflow-wrap:anywhere]">
      {input}
    </pre>
  );
}

/** Tactile collapsible tool execution card with color-coded status badge. */
const ToolCard = memo(function ToolCard({ item }: { item: Extract<Item, { kind: "tool" }> }) {
  const [open, setOpen] = useState(false);
  const summary = summarizeTool(item.name, item.input);
  const shownSummary = summary === item.name ? "" : summary;

  return (
    <details
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="group max-w-[660px] min-w-0 overflow-hidden rounded-2xl border border-line bg-panel text-[13px] shadow-lift transition-colors hover:border-line-strong open:border-line-strong"
    >
      <summary className="flex min-h-12 min-w-0 cursor-pointer list-none items-center gap-2.5 px-3.5 py-2.5 [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 text-muted transition-transform duration-200 group-open:rotate-90"
        />
        <span className="max-w-[45%] min-w-0 truncate font-mono text-[12.5px] font-semibold text-ink">{item.name}</span>
        {shownSummary ? (
          <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-muted">{shownSummary}</span>
        ) : (
          <span className="flex-1" />
        )}
        <span
          className={clsx(
            "ml-auto grid size-6 shrink-0 place-items-center rounded-full",
            item.status === "running" && "bg-accent-bg text-accent",
            item.status === "done" && "bg-green-bg text-green",
            item.status === "failed" && "bg-del text-red",
          )}
        >
          {item.status === "running" ? (
            <Loader2 aria-label="running" className="size-3.5 animate-spin" />
          ) : item.status === "done" ? (
            <Check aria-label="done" className="size-3.5" strokeWidth={2.5} />
          ) : (
            <X aria-label="failed" className="size-3.5" strokeWidth={2.5} />
          )}
        </span>
      </summary>
      {open ? (
        <div className="space-y-3 border-t border-line bg-canvas/50 px-4 py-3.5">
          <ToolInputView input={item.input} />
          {item.output !== null && item.output.length > 0 ? (
            <div>
              <div className="mb-1 flex items-center justify-between">
                <span className="text-[11.5px] font-semibold uppercase tracking-[0.03em] text-muted">Output</span>
                <CopyOutputButton text={item.output} />
              </div>
              <pre
                className={clsx(
                  "max-h-64 overflow-auto whitespace-pre-wrap rounded-xl border border-line bg-tint p-3 font-mono text-[12px] leading-5 [overflow-wrap:anywhere]",
                  item.status === "failed" && "text-del-fg",
                )}
              >
                {item.output.length > 6000
                  ? `${item.output.slice(0, 6000)}\n… ${item.output.length - 6000} more characters on your computer`
                  : item.output}
              </pre>
            </div>
          ) : null}
          {item.status === "running" && item.output === null ? (
            <p className="text-[12.5px] text-muted">Waiting for the result…</p>
          ) : null}
        </div>
      ) : null}
    </details>
  );
});

const Message = memo(function Message({ item, sessionId }: { item: Extract<Item, { kind: "message" }>; sessionId: string }) {
  if (item.role === "user") {
    return (
      <div className={clsx("ml-auto flex max-w-[min(86%,560px)] min-w-0 flex-col items-end gap-2", item.pending && "opacity-70")}>
        {item.images?.length ? (
          <div className="flex flex-wrap justify-end gap-2">
            {item.images.map((image) => (
              <Photo key={image.id} sessionId={sessionId} image={image} />
            ))}
          </div>
        ) : null}
        {item.text ? (
          <div className="min-w-0 max-w-full whitespace-pre-wrap rounded-[20px] rounded-br-md border border-line/70 bg-bubble px-4 py-3 text-[15px] leading-[1.6] text-ink shadow-lift [overflow-wrap:anywhere]">
            {item.text}
          </div>
        ) : null}
      </div>
    );
  }
  if (item.role === "reasoning") {
    return (
      <details className="group max-w-[660px] min-w-0 text-[13px] text-muted-strong">
        <summary className="inline-flex min-h-11 cursor-pointer list-none select-none items-center gap-1.5 rounded-full px-1 font-medium text-muted transition-colors hover:text-ink [&::-webkit-details-marker]:hidden">
          <ChevronRight
            aria-hidden="true"
            className="size-3.5 transition-transform duration-200 group-open:rotate-90"
          />
          <span>Thinking</span>
        </summary>
        <div className="mt-1 whitespace-pre-wrap rounded-r-xl border-l-2 border-line-strong bg-tint/45 py-2 pl-3.5 pr-3 leading-relaxed [overflow-wrap:anywhere]">
          {item.text}
        </div>
      </details>
    );
  }
  if (item.role === "system") {
    return (
      <div className="flex items-center gap-3 text-[12px] text-muted" role="note">
        <span className="h-px flex-1 bg-line" />
        <span className="rounded-full bg-tint px-3 py-0.5 font-medium">{item.text}</span>
        <span className="h-px flex-1 bg-line" />
      </div>
    );
  }
  return (
    <div className="w-full max-w-[640px] min-w-0">
      <Markdown text={item.text} />
    </div>
  );
});

export function Transcript({
  sessionId,
  items,
  hiddenEarlier,
  working,
  waitingPermission = false,
  runs = NO_RUNS,
  plan,
}: {
  runs?: readonly PlanRun[];
  plan?: PlanActions;
  sessionId: string;
  items: Item[];
  hiddenEarlier: number;
  working: boolean;
  waitingPermission?: boolean;
}) {
  const rows = useMemo(() => rowsOf(items, runs), [items, runs]);
  return (
    <ol className="flex flex-col gap-5" aria-label="Conversation">
      {hiddenEarlier > 0 ? (
        <li className="flex items-center gap-3 text-[12px] text-muted" role="note">
          <span className="h-px flex-1 bg-line" />
          <span className="rounded-full border border-line bg-tint px-3 py-1 font-medium">
            {hiddenEarlier} earlier items on your computer
          </span>
          <span className="h-px flex-1 bg-line" />
        </li>
      ) : null}
      {rows.map((row) => {
        if (!("item" in row)) {
          return plan ? (
            <li key={row.key} className="flex min-w-0 flex-col">
              <PlanBlock sessionId={sessionId} row={row} actions={plan} />
            </li>
          ) : null;
        }
        const item = row.item as unknown as Item;
        return (
          <li
            key={row.key}
            className="flex min-w-0 flex-col"
            data-menu={item.kind === "message" && (item.role === "user" || item.role === "assistant") ? `message:${item.id}` : undefined}
          >
            {item.kind === "tool" ? <ToolCard item={item} /> : <Message item={item} sessionId={sessionId} />}
          </li>
        );
      })}
      {working || waitingPermission ? (
        <li className="-mt-1 flex items-center gap-2.5">
          <Loader label={waitingPermission ? "Waiting for approval" : "Working"} />
          <span className="text-[12.5px] font-medium text-muted">
            {waitingPermission ? "Waiting for your approval…" : "Working…"}
          </span>
        </li>
      ) : null}
    </ol>
  );
}
