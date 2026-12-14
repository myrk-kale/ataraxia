import clsx from "clsx";
import { Check, ChevronRight, Loader2, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { RemoteImage } from "@ataraxia/remote-core";
import { summarizeTool } from "../lib/format";
import { useConnection } from "../lib/connection";
import { Typing } from "../ui/primitives";
import { Markdown } from "./Markdown";
import type { Item } from "./model";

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
      (url) => live && setSrc(url),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [call, connected, image.id, sessionId, src]);
  return src ? (
    <img src={src} alt={image.name} className="max-h-56 rounded-md border border-line object-cover" />
  ) : (
    <span className="rounded-md border border-line px-2 py-1 text-[13px] text-muted">{image.name}</span>
  );
}

function Tool({ item }: { item: Extract<Item, { kind: "tool" }> }) {
  const summary = summarizeTool(item.name, item.input);
  const Icon = item.status === "running" ? Loader2 : item.status === "done" ? Check : X;
  return (
    <details className="group rounded-md border border-line bg-panel text-[14px]">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 [&::-webkit-details-marker]:hidden">
        <Icon
          aria-hidden
          className={clsx(
            "size-4 shrink-0",
            item.status === "running" && "animate-spin text-accent motion-reduce:animate-none",
            item.status === "done" && "text-green",
            item.status === "failed" && "text-red",
          )}
        />
        <span className="shrink-0 font-medium">{item.name}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-muted">{summary}</span>
        <span className="sr-only">{item.status}</span>
        <ChevronRight aria-hidden className="size-4 shrink-0 text-muted transition-transform group-open:rotate-90" />
      </summary>
      <div className="space-y-2 border-t border-line px-3 py-2">
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-[12.5px] text-muted-strong">{item.input}</pre>
        {item.output ? (
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-sm bg-tint p-2 font-mono text-[12.5px]">
            {item.output.length > 6000 ? `${item.output.slice(0, 6000)}\n… ${item.output.length - 6000} more characters on your computer` : item.output}
          </pre>
        ) : null}
      </div>
    </details>
  );
}

function Message({ item, sessionId }: { item: Extract<Item, { kind: "message" }>; sessionId: string }) {
  if (item.role === "user") {
    return (
      <div className={clsx("ml-auto flex max-w-[88%] flex-col items-end gap-1.5", item.pending && "opacity-70")}>
        {item.images?.length ? (
          <div className="flex flex-wrap justify-end gap-1.5">
            {item.images.map((image) => (
              <Photo key={image.id} sessionId={sessionId} image={image} />
            ))}
          </div>
        ) : null}
        {item.text ? (
          <p className="whitespace-pre-wrap break-words rounded-lg bg-bubble px-3.5 py-2 text-[16px]">{item.text}</p>
        ) : null}
      </div>
    );
  }
  if (item.role === "reasoning") {
    return (
      <details className="text-[14px] text-muted-strong">
        <summary className="min-h-8 cursor-pointer select-none">Thinking</summary>
        <p className="mt-1 whitespace-pre-wrap border-l-2 border-line-strong pl-3">{item.text}</p>
      </details>
    );
  }
  if (item.role === "system") {
    return <p className="text-center text-[13px] text-muted">{item.text}</p>;
  }
  return <Markdown text={item.text} />;
}

export function Transcript({
  sessionId,
  items,
  hiddenEarlier,
  working,
}: {
  sessionId: string;
  items: Item[];
  hiddenEarlier: number;
  working: boolean;
}) {
  return (
    <ol className="flex flex-col gap-3 px-4 py-4" aria-label="Conversation">
      {hiddenEarlier > 0 ? (
        <li className="text-center text-[13px] text-muted">{hiddenEarlier} earlier items are on your computer</li>
      ) : null}
      {items.map((item) => (
        <li key={item.kind === "tool" ? `tool-${item.callId}` : `msg-${item.id}`}>
          {item.kind === "tool" ? <Tool item={item} /> : <Message item={item} sessionId={sessionId} />}
        </li>
      ))}
      {working ? (
        <li>
          <Typing />
        </li>
      ) : null}
    </ol>
  );
}
