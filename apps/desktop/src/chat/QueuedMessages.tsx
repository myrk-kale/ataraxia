import { CornerDownRight, GripVertical, Pause, Play, X } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import type { MessageQueue } from "../lib/agent";

/**
 * Messages typed while the agent was working, in the order they will be sent. Each can be sent
 * at once (which stops the running turn) or taken back out, and the queue as a whole can be held
 * so it does not go on by itself (after a /compact, say) and let go on again. The order can be
 * changed by dragging a message or, from the keyboard, with the arrows on its handle.
 */
export function QueuedMessages({
  queue,
  onSendNow,
  onRemove,
  onSetPaused,
  onMove,
}: {
  queue: MessageQueue;
  onSendNow: (id: string) => void;
  onRemove: (id: string) => void;
  onSetPaused: (paused: boolean) => void;
  onMove: (id: string, to: number) => void;
}) {
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [moved, setMoved] = useState("");
  const list = useRef<HTMLOListElement>(null);
  const keep = useRef<string | null>(null);
  const from = dragging === null ? -1 : queue.items.findIndex((item) => item.id === dragging);

  // Moving a row may take the focus off its handle: the handle gets it back once the new order shows.
  useEffect(() => {
    const id = keep.current;
    if (id === null) {
      return;
    }
    keep.current = null;
    const handle = [...(list.current?.querySelectorAll<HTMLButtonElement>("[data-handle]") ?? [])].find(
      (button) => button.dataset.handle === id,
    );
    handle?.focus();
  }, [queue.items]);

  function end() {
    setDragging(null);
    setOver(null);
  }

  function move(id: string, to: number) {
    onMove(id, to);
    setMoved(`Moved to position ${to + 1} of ${queue.items.length}`);
  }

  function onHandleKey(event: KeyboardEvent<HTMLButtonElement>, id: string, index: number) {
    const to = event.key === "ArrowUp" ? index - 1 : event.key === "ArrowDown" ? index + 1 : index;
    if (to === index) {
      return;
    }
    event.preventDefault();
    if (to >= 0 && to < queue.items.length && !queue.items[to].pending) {
      keep.current = id;
      move(id, to);
    }
  }

  if (queue.items.length === 0) {
    return null;
  }
  return (
    <section aria-label="Queued messages" className="mb-2 flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-3 px-1">
        <p className="text-small text-cg-muted">
          {queue.paused
            ? queue.reason
              ? `Paused by the agent: ${queue.reason.replace(/[.!?\s]+$/, "")}. Resume, or send one of these now, to carry on.`
              : "Paused: nothing is sent until you resume or send one now."
            : `Queued (${queue.items.length}). Sent one after another when the agent finishes.`}
        </p>
        <button
          className="flex flex-none items-center gap-1 rounded-cg-sm px-2 py-1 text-small text-cg-muted-strong hover:bg-cg-line hover:text-cg-ink"
          title={
            queue.paused
              ? "Let the queue go on: the next message is sent when the agent is free"
              : "Hold the queue: nothing is sent by itself, not even after a /compact"
          }
          type="button"
          onClick={() => onSetPaused(!queue.paused)}
        >
          {queue.paused ? <Play aria-hidden="true" size={12} /> : <Pause aria-hidden="true" size={12} />}
          {queue.paused ? "Resume" : "Pause"}
        </button>
      </div>
      <ol ref={list} className="flex max-h-[30vh] flex-col gap-1 overflow-y-auto">
        {queue.items.map((item, index) => (
          <li
            key={item.id}
            className={`flex items-center gap-2 rounded-cg-md border bg-cg-tint py-1.5 pr-1.5 pl-1.5 ${
              over === index && from !== index
                ? `border-cg-accent ${from < index ? "border-b-2" : "border-t-2"}`
                : "border-cg-line"
            } ${dragging === item.id ? "opacity-50" : ""}`}
            draggable={item.pending !== true && queue.items.length > 1}
            onDragEnd={end}
            onDragOver={(event) => {
              if (dragging !== null) {
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                setOver(index);
              }
            }}
            onDragStart={(event) => {
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("text/plain", item.id);
              setDragging(item.id);
            }}
            onDrop={(event) => {
              event.preventDefault();
              if (dragging !== null && from !== index && !queue.items[index].pending) {
                move(dragging, index);
              }
              end();
            }}
          >
            {queue.items.length > 1 ? (
              <button
                aria-label={`Move in the queue: ${item.text || "images"}`}
                className="grid h-6 w-5 flex-none cursor-grab place-items-center rounded-cg-sm text-cg-muted hover:text-cg-ink active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:text-cg-muted"
                data-handle={item.id}
                disabled={item.pending === true}
                title={item.pending ? "Being added to the queue" : "Drag to reorder, or press the up and down arrows"}
                type="button"
                onKeyDown={(event) => onHandleKey(event, item.id, index)}
              >
                <GripVertical aria-hidden="true" size={14} />
              </button>
            ) : null}
            <span aria-hidden="true" className="w-4 flex-none text-small text-cg-muted tabular-nums">
              {index + 1}
            </span>
            <span className="min-w-0 flex-1 truncate text-ui text-cg-ink" title={item.text}>
              {item.text || "(images only)"}
              {item.images.length > 0 ? (
                <span className="text-cg-muted-strong">
                  {" "}
                  · {item.images.length} {item.images.length === 1 ? "image" : "images"}
                </span>
              ) : null}
            </span>
            <button
              aria-label={`Send now: ${item.text || "images"}`}
              className="flex flex-none items-center gap-1 rounded-cg-sm px-2 py-1 text-small text-cg-muted-strong hover:bg-cg-line hover:text-cg-ink disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
              disabled={item.pending === true}
              title={item.pending ? "Being added to the queue" : "Stop the running turn and send this message now"}
              type="button"
              onClick={() => onSendNow(item.id)}
            >
              <CornerDownRight aria-hidden="true" size={12} />
              Send now
            </button>
            <button
              aria-label={`Remove from the queue: ${item.text || "images"}`}
              className="grid h-6 w-6 flex-none place-items-center rounded-cg-sm text-cg-muted hover:bg-cg-line hover:text-cg-ink disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
              disabled={item.pending === true}
              title={item.pending ? "Being added to the queue" : "Remove from the queue"}
              type="button"
              onClick={() => onRemove(item.id)}
            >
              <X aria-hidden="true" size={12} />
            </button>
          </li>
        ))}
      </ol>
      <p aria-live="polite" className="sr-only" role="status">
        {moved}
      </p>
    </section>
  );
}
