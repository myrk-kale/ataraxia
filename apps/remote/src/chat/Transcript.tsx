import clsx from "clsx";
import { Check, ChevronRight, Copy, Loader2, X } from "lucide-react";
import { memo, useEffect, useState } from "react";
import type { RemoteImage } from "@ataraxia/remote-core";
import { summarizeTool } from "../lib/format";
import { useConnection } from "../lib/connection";
import { Loader } from "../ui/primitives";
import { Markdown } from "./Markdown";
import type { Item } from "./model";

const SAFE_DATA_IMAGE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i;

function Photo({ sessionId, image }: { sessionId: string; image: RemoteImage }) {
  const { call, status } = useConnection();
  const [src, setSrc] = useState<string | null>(null);
  const connected = status.kind === "connected";
  useEffect(() => {
    if (!connected || src) {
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
  }, [call, connected, image.id, sessionId, src]);
  return src ? (
    <img src={src} alt={image.name} className="max-h-56 rounded-md border border-line object-cover" />
  ) : (
    <span className="rounded-sm border border-line bg-panel px-2 py-1 text-[12px] text-muted">{image.name}</span>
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
    <pre className="max-h-60 overflow-auto rounded-md bg-tint py-1.5 font-mono text-[12px] leading-5">
      {lines.map((line, index) => (
        <div
          key={index}
          className={clsx(
            "whitespace-pre-wrap break-words px-2.5 [overflow-wrap:anywhere]",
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
      className="rounded-sm p-1 text-muted hover:bg-tint hover:text-ink"
    >
      {copied ? <Check aria-hidden="true" className="size-3 text-green" /> : <Copy aria-hidden="true" className="size-3" />}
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
        <div className="space-y-2">
          {entries
            .filter(([k]) => !(hasPair && (k === "old_string" || k === "new_string")) && k !== "diff")
            .map(([key, value]) => {
              const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
              const long = text.includes("\n") || text.length > 80;
              return (
                <div key={key}>
                  <div className="mb-1 text-[12px] font-semibold text-muted">{key}</div>
                  {long ? (
                    <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-sm bg-tint p-2.5 font-mono text-[12px] leading-5 [overflow-wrap:anywhere]">
                      {text}
                    </pre>
                  ) : (
                    <div className="break-all font-mono text-[12px] text-ink">{text}</div>
                  )}
                </div>
              );
            })}
          {hasPair ? (
            <div>
              <div className="mb-1 text-[12px] font-semibold text-muted">change</div>
              <DiffBlock lines={pairDiff(oldStr, newStr)} />
            </div>
          ) : null}
          {typeof diff === "string" ? (
            <div>
              <div className="mb-1 text-[12px] font-semibold text-muted">diff</div>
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
    <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-sm bg-tint p-2.5 font-mono text-[12px] leading-5 text-muted-strong [overflow-wrap:anywhere]">
      {input}
    </pre>
  );
}

/** Matches Ataraxia desktop's `ToolCard.tsx`: chevron left, mono label + summary, status icon right. */
const ToolCard = memo(function ToolCard({ item }: { item: Extract<Item, { kind: "tool" }> }) {
  const [open, setOpen] = useState(false);
  const summary = summarizeTool(item.name, item.input);
  const shownSummary = summary === item.name ? "" : summary;

  return (
    <details
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="group max-w-[680px] min-w-0 overflow-hidden rounded-md border border-line bg-panel text-[12.5px] transition-colors hover:bg-sidebar open:bg-panel"
    >
      <summary className="flex min-h-11 min-w-0 cursor-pointer list-none items-center gap-2 px-3.5 py-2 [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted transition-transform group-open:rotate-90" />
        <span className="max-w-[45%] min-w-0 truncate font-mono font-semibold text-ink">{item.name}</span>
        {shownSummary ? (
          <span className="min-w-0 flex-1 truncate font-mono text-muted">{shownSummary}</span>
        ) : (
          <span className="flex-1" />
        )}
        <span className="ml-auto shrink-0 pl-1">
          {item.status === "running" ? (
            <Loader2 aria-label="running" className="size-3.5 animate-spin text-muted" />
          ) : item.status === "done" ? (
            <Check aria-label="done" className="size-3.5 text-green" />
          ) : (
            <X aria-label="failed" className="size-3.5 text-red" />
          )}
        </span>
      </summary>
      {open ? (
        <div className="space-y-3 border-t border-line px-3.5 py-3">
          <ToolInputView input={item.input} />
          {item.output !== null && item.output.length > 0 ? (
            <div>
              <div className="mb-1 flex items-center justify-between">
                <span className="text-[12px] font-semibold text-muted">Output</span>
                <CopyOutputButton text={item.output} />
              </div>
              <pre
                className={clsx(
                  "max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-sm bg-tint p-2.5 font-mono text-[12px] leading-5 [overflow-wrap:anywhere]",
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
            <p className="text-[12px] text-muted">Waiting for the result…</p>
          ) : null}
        </div>
      ) : null}
    </details>
  );
});

const Message = memo(function Message({ item, sessionId }: { item: Extract<Item, { kind: "message" }>; sessionId: string }) {
  if (item.role === "user") {
    return (
      <div className={clsx("ml-auto flex max-w-[min(85%,600px)] min-w-0 flex-col items-end gap-1.5", item.pending && "opacity-70")}>
        {item.images?.length ? (
          <div className="flex flex-wrap justify-end gap-1.5">
            {item.images.map((image) => (
              <Photo key={image.id} sessionId={sessionId} image={image} />
            ))}
          </div>
        ) : null}
        {item.text ? (
          <div className="min-w-0 whitespace-pre-wrap break-words rounded-lg bg-bubble px-4 py-3 text-[15px] leading-[1.65] text-ink [overflow-wrap:anywhere]">
            {item.text}
          </div>
        ) : null}
      </div>
    );
  }
  if (item.role === "reasoning") {
    return (
      <details className="max-w-[680px] min-w-0 text-[13px] text-muted-strong">
        <summary className="flex min-h-11 cursor-pointer select-none items-center font-medium">Thinking</summary>
        <div className="mt-1.5 whitespace-pre-wrap break-words border-l border-line-strong pl-3 leading-relaxed [overflow-wrap:anywhere]">
          {item.text}
        </div>
      </details>
    );
  }
  if (item.role === "system") {
    return (
      <div className="flex items-center gap-3 text-[12px] text-muted" role="note">
        <span className="h-px flex-1 bg-line" />
        <span>{item.text}</span>
        <span className="h-px flex-1 bg-line" />
      </div>
    );
  }
  return (
    <div className="max-w-[680px] min-w-0">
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
}: {
  sessionId: string;
  items: Item[];
  hiddenEarlier: number;
  working: boolean;
  waitingPermission?: boolean;
}) {
  return (
    <ol className="flex flex-col gap-5" aria-label="Conversation">
      {hiddenEarlier > 0 ? (
        <li className="flex items-center gap-3 text-[12px] text-muted" role="note">
          <span className="h-px flex-1 bg-line" />
          <span>{hiddenEarlier} earlier items on your computer</span>
          <span className="h-px flex-1 bg-line" />
        </li>
      ) : null}
      {items.map((item) => (
        <li
          key={item.kind === "tool" ? `tool-${item.callId}` : `msg-${item.id}`}
          className="flex flex-col"
          data-menu={item.kind === "message" && (item.role === "user" || item.role === "assistant") ? `message:${item.id}` : undefined}
        >
          {item.kind === "tool" ? <ToolCard item={item} /> : <Message item={item} sessionId={sessionId} />}
        </li>
      ))}
      {working || waitingPermission ? (
        <li className="-mt-1">
          <Loader label={waitingPermission ? "Waiting for approval" : "Working"} />
        </li>
      ) : null}
    </ol>
  );
}
