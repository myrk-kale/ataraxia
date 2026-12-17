import { Circle, CircleCheck, CircleDot, CircleMinus, CirclePause, ListChecks } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { ChecklistItem, ChecklistStatus } from "../lib/agent";

const STATUS: Record<ChecklistStatus, { label: string; Icon: typeof Circle; tone: string }> = {
  pending: { label: "pending", Icon: Circle, tone: "text-cg-muted-strong" },
  in_progress: { label: "in progress", Icon: CircleDot, tone: "text-cg-accent" },
  done: { label: "done", Icon: CircleCheck, tone: "text-cg-muted" },
  blocked: { label: "blocked, waiting for you", Icon: CirclePause, tone: "text-cg-amber-text" },
  dropped: { label: "dropped", Icon: CircleMinus, tone: "text-cg-muted" },
};

/** What the developer sees of the pill: items done out of those that still count (a dropped one does not). */
export function progress(items: ChecklistItem[]): { done: number; total: number } {
  const counted = items.filter((item) => item.status !== "dropped");
  return { done: counted.filter((item) => item.status === "done").length, total: counted.length };
}

/**
 * A quiet count of the checklist the agent keeps for the chat ("3/5"), opening the list. Nothing
 * is shown for a chat whose agent keeps none.
 */
export function ChecklistPill({ items }: { items: ChecklistItem[] }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [box, setBox] = useState({ left: 0, bottom: 0 });
  if (items.length === 0) {
    return null;
  }
  const { done, total } = progress(items);
  const blocked = items.filter((item) => item.status === "blocked").length;

  function show() {
    const rect = button.current?.getBoundingClientRect();
    if (!rect) return;
    // The list opens above the pill: the composer is at the bottom of the window.
    setBox({ left: Math.max(8, Math.min(rect.left, window.innerWidth - 396)), bottom: window.innerHeight - rect.top + 6 });
    panel.current?.showPopover();
  }

  return (
    <div className="mb-2 flex">
      <button
        ref={button}
        type="button"
        aria-controls={id}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`Checklist: ${done} of ${total} done${blocked > 0 ? `, ${blocked} blocked` : ""}. Show items`}
        title="Checklist"
        className="inline-flex cursor-pointer items-center gap-1.5 rounded-cg-sm px-1.5 py-1 text-small text-cg-muted-strong tabular-nums hover:bg-cg-line focus-visible:outline focus-visible:outline-2 focus-visible:outline-cg-ink"
        onClick={show}
      >
        <ListChecks aria-hidden="true" size={13} />
        {done}/{total}
        {blocked > 0 ? <span aria-hidden="true" className="size-1.5 rounded-full bg-cg-amber-text" /> : null}
      </button>
      <div
        ref={panel}
        id={id}
        role="dialog"
        aria-label="Checklist"
        popover="auto"
        className="fixed inset-auto m-0 w-[380px] max-w-[calc(100vw-16px)] rounded-cg-lg border border-cg-line bg-cg-panel p-3.5 text-cg-ink shadow-cg-pop"
        style={{ left: box.left, bottom: box.bottom, top: "auto", right: "auto" }}
        onToggle={(event) => setOpen((event.nativeEvent as ToggleEvent).newState === "open")}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            panel.current?.hidePopover();
            button.current?.focus();
          }
        }}
      >
        <h2 className="text-ui font-semibold">
          Checklist <span className="font-normal text-cg-muted tabular-nums">{done}/{total}</span>
        </h2>
        <ul className="mt-2.5 flex max-h-[320px] flex-col gap-1.5 overflow-y-auto">
          {items.map((item) => {
            const { label, Icon, tone } = STATUS[item.status];
            const settled = item.status === "done" || item.status === "dropped";
            return (
              <li key={item.id} className="flex items-start gap-2 text-small">
                <Icon aria-hidden="true" className={`mt-0.5 flex-none ${tone}`} size={13} />
                <span className={settled ? "text-cg-muted" : "text-cg-ink"} title={item.origin === "developer" ? "You asked for this" : undefined}>
                  <span className="sr-only">{label}: </span>
                  <span className={item.status === "dropped" ? "line-through" : undefined}>{item.text}</span>
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
