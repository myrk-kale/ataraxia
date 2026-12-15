import type { RemoteQueueState } from "@ataraxia/remote-core";
import clsx from "clsx";
import { ChevronDown, ChevronUp, Clock, CornerDownRight, GripVertical, Pause, Play, X } from "lucide-react";
import { type KeyboardEvent, useState } from "react";

/**
 * Queued messages waiting for the agent: mirrors desktop's `QueuedMessages` with touch-friendly
 * controls to reorder (up/down buttons on mobile + drag & arrow keys on desktop), send immediately,
 * remove from the queue, and pause/resume the queue.
 */
export function QueuedMessages({
  queue,
  disabled = false,
  onSendNow,
  onRemove,
  onMove,
  onSetPaused,
}: {
  queue: RemoteQueueState;
  disabled?: boolean;
  onSendNow: (id: string) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
  onMove: (id: string, to: number) => Promise<void>;
  onSetPaused: (paused: boolean) => Promise<void>;
}) {
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  if (queue.items.length === 0) {
    return null;
  }

  const from = dragging === null ? -1 : queue.items.findIndex((item) => item.id === dragging);
  const locked = disabled || busyKey !== null;

  async function run(key: string, fn: () => Promise<void>) {
    if (locked) return;
    setBusyKey(key);
    try {
      await fn();
    } finally {
      setBusyKey(null);
    }
  }

  function endDrag() {
    setDragging(null);
    setOver(null);
  }

  function onHandleKey(event: KeyboardEvent<HTMLButtonElement>, id: string, index: number) {
    const to = event.key === "ArrowUp" ? index - 1 : event.key === "ArrowDown" ? index + 1 : index;
    if (to === index || to < 0 || to >= queue.items.length) {
      return;
    }
    event.preventDefault();
    void run(`move:${id}`, () => onMove(id, to));
  }

  const pausedLabel = queue.reason
    ? `Paused: ${queue.reason.replace(/[.!?\s]+$/, "")}`
    : "Queue paused · waiting for you";

  return (
    <section
      aria-label="Queued messages"
      className="mx-auto w-full max-w-[800px] flex-none px-3 pb-1 sm:px-8"
    >
      <div
        className={clsx(
          "overflow-hidden rounded-2xl border shadow-lift",
          queue.paused ? "border-amber-line bg-amber-bg/70" : "border-line bg-tint/85",
        )}
      >
        <div className="flex items-center justify-between gap-2 border-b border-line/80 px-3.5 py-2">
          <div className="flex min-w-0 items-center gap-2 text-[12px] font-medium">
            <Clock
              aria-hidden="true"
              className={clsx("size-3.5 shrink-0", queue.paused ? "text-amber-text" : "text-accent")}
            />
            <span className={clsx("truncate", queue.paused ? "font-semibold text-amber-text" : "text-muted-strong")}>
              {queue.paused ? pausedLabel : `Queued (${queue.items.length})`}
            </span>
          </div>
          <button
            type="button"
            disabled={locked}
            onClick={() => void run("pause", () => onSetPaused(!queue.paused))}
            className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-full border border-line bg-panel px-2.5 text-[12px] font-semibold text-ink shadow-lift transition-colors hover:bg-tint active:scale-95 disabled:opacity-45"
          >
            {queue.paused ? <Play aria-hidden="true" className="size-3" /> : <Pause aria-hidden="true" className="size-3" />}
            <span>{queue.paused ? "Resume" : "Pause"}</span>
          </button>
        </div>

        <ol className="max-h-[30dvh] divide-y divide-line/70 overflow-y-auto overscroll-contain">
          {queue.items.map((item, index) => {
            const imagesCount = item.images?.length ?? 0;
            const canMoveUp = index > 0;
            const canMoveDown = index < queue.items.length - 1;
            const isOver = over === index && from !== index;
            return (
              <li
                key={item.id}
                draggable={!locked && queue.items.length > 1}
                onDragEnd={endDrag}
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/plain", item.id);
                  setDragging(item.id);
                }}
                onDragOver={(event) => {
                  if (dragging !== null) {
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "move";
                    setOver(index);
                  }
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  if (dragging !== null && from !== index) {
                    const target = dragging;
                    endDrag();
                    void run(`move:${target}`, () => onMove(target, index));
                    return;
                  }
                  endDrag();
                }}
                className={clsx(
                  "flex items-center gap-1.5 px-2.5 py-2 transition-colors sm:px-3",
                  dragging === item.id && "opacity-45",
                  isOver && (from < index ? "border-b-2 border-b-accent" : "border-t-2 border-t-accent"),
                )}
              >
                {queue.items.length > 1 ? (
                  <button
                    type="button"
                    aria-label={`Reorder: ${item.text || "images"}`}
                    disabled={locked}
                    onKeyDown={(event) => onHandleKey(event, item.id, index)}
                    className="hidden size-7 shrink-0 cursor-grab place-items-center rounded-lg text-muted hover:bg-panel hover:text-ink active:cursor-grabbing disabled:opacity-40 sm:grid"
                  >
                    <GripVertical aria-hidden="true" className="size-3.5" />
                  </button>
                ) : null}

                <span
                  aria-hidden="true"
                  className="grid size-5 shrink-0 place-items-center rounded-full bg-panel font-mono text-[11px] font-semibold text-muted tabular-nums"
                >
                  {index + 1}
                </span>

                <span className="min-w-0 flex-1 truncate text-[13.5px] text-ink" title={item.text}>
                  {item.text || "(images only)"}
                  {imagesCount > 0 ? (
                    <span className="text-muted"> · {imagesCount} {imagesCount === 1 ? "image" : "images"}</span>
                  ) : null}
                </span>

                <div className="flex shrink-0 items-center gap-0.5">
                  {queue.items.length > 1 ? (
                    <>
                      <button
                        type="button"
                        aria-label={`Move up: ${item.text || "images"}`}
                        disabled={locked || !canMoveUp}
                        onClick={() => void run(`up:${item.id}`, () => onMove(item.id, index - 1))}
                        className="grid size-8 place-items-center rounded-lg text-muted-strong transition-colors hover:bg-panel hover:text-ink active:scale-95 disabled:opacity-30"
                      >
                        <ChevronUp aria-hidden="true" className="size-4" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Move down: ${item.text || "images"}`}
                        disabled={locked || !canMoveDown}
                        onClick={() => void run(`down:${item.id}`, () => onMove(item.id, index + 1))}
                        className="grid size-8 place-items-center rounded-lg text-muted-strong transition-colors hover:bg-panel hover:text-ink active:scale-95 disabled:opacity-30"
                      >
                        <ChevronDown aria-hidden="true" className="size-4" />
                      </button>
                    </>
                  ) : null}

                  <button
                    type="button"
                    aria-label={`Send now: ${item.text || "images"}`}
                    disabled={locked}
                    onClick={() => void run(`send:${item.id}`, () => onSendNow(item.id))}
                    className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-line bg-panel px-2 text-[12px] font-semibold text-ink shadow-lift transition-colors hover:bg-tint active:scale-95 disabled:opacity-45"
                  >
                    <CornerDownRight aria-hidden="true" className="size-3.5 text-accent" />
                    <span>Send</span>
                  </button>

                  <button
                    type="button"
                    aria-label={`Remove from queue: ${item.text || "images"}`}
                    disabled={locked}
                    onClick={() => void run(`rm:${item.id}`, () => onRemove(item.id))}
                    className="grid size-8 place-items-center rounded-lg text-muted-strong transition-colors hover:bg-del hover:text-del-fg active:scale-95 disabled:opacity-45"
                  >
                    <X aria-hidden="true" className="size-4" />
                  </button>
                </div>
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}
