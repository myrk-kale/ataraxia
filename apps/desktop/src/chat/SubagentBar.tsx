import { Check, Loader2, Square, X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import type { SubagentView } from "../lib/agent";
import type { ProviderKind } from "../lib/workspace";
import { ProviderMark } from "./ProviderMark";

/** Running, done and failed differ in shape as well as colour. */
function StatusGlyph({ status }: { status: SubagentView["status"] }) {
  switch (status) {
    case "running":
      return <Loader2 aria-hidden="true" className="flex-none animate-spin text-cg-muted-strong" size={12} />;
    case "failed":
      return <X aria-hidden="true" className="flex-none text-cg-red" size={12} />;
    default:
      return <Check aria-hidden="true" className="flex-none text-cg-green" size={12} />;
  }
}

const STATUS_LABEL: Record<SubagentView["status"], string> = {
  running: "working",
  done: "done",
  failed: "failed",
};

const FADE = "20px";

/**
 * Makes a row scroll sideways like an app's: the wheel moves it, a fade shows on the side with more,
 * and the chip that becomes the current one is brought into view. The scrollbar itself is hidden by `cg-strip`.
 */
function Strip({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) {
      return;
    }
    const fades = () => {
      const max = node.scrollWidth - node.clientWidth;
      node.style.setProperty("--fade-l", node.scrollLeft > 1 ? FADE : "0px");
      node.style.setProperty("--fade-r", node.scrollLeft < max - 1 ? FADE : "0px");
    };
    // A vertical wheel turns into a sideways scroll only while the row has room to move that way, so the page is never held.
    const onWheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) {
        return;
      }
      const max = node.scrollWidth - node.clientWidth;
      if (max <= 0 || (event.deltaY < 0 && node.scrollLeft <= 0) || (event.deltaY > 0 && node.scrollLeft >= max)) {
        return;
      }
      event.preventDefault();
      node.scrollLeft += event.deltaY;
    };
    const reveal = () => {
      const active = node.querySelector<HTMLElement>('[aria-current="true"], [aria-pressed="true"]');
      const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      active?.scrollIntoView({ inline: "nearest", block: "nearest", behavior: calm ? "auto" : "smooth" });
    };
    const resize = new ResizeObserver(fades);
    resize.observe(node);
    for (const child of Array.from(node.children)) {
      resize.observe(child);
    }
    // The crew's orbs and the subagents come and go, and the current one is marked by an attribute.
    const watch = new MutationObserver((records) => {
      fades();
      if (records.some((record) => record.type === "attributes")) {
        reveal();
      }
    });
    watch.observe(node, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-current", "aria-pressed"] });
    node.addEventListener("scroll", fades, { passive: true });
    node.addEventListener("wheel", onWheel, { passive: false });
    fades();
    reveal();
    return () => {
      resize.disconnect();
      watch.disconnect();
      node.removeEventListener("scroll", fades);
      node.removeEventListener("wheel", onWheel);
    };
  }, []);
  return (
    // The vertical padding is room for the focus rings, which the scroll box would otherwise cut.
    <div ref={ref} className="cg-strip -my-1 flex min-w-0 flex-1 items-center gap-1 overflow-x-auto px-1 py-1">
      {children}
    </div>
  );
}

/**
 * A minimal switcher between the main conversation and its subagents. BTW keeps its own writable
 * conversation; the main chip brings the composer back. The workers of a multitask run sit in the same
 * row, after the subagents, as `crew`; its log rises over the transcript as `crewSheet`.
 */
export function SubagentBar({
  subagents,
  selected,
  mainLabel,
  provider,
  busy,
  mainActive = selected === null,
  crew,
  crewSheet,
  onSelect,
  onClose,
  onStop,
}: {
  subagents: SubagentView[];
  /** The selected subagent id, or null for the main conversation. */
  selected: string | null;
  mainLabel: string;
  /** Which agent the main conversation belongs to, for its mark. */
  provider?: ProviderKind;
  busy: boolean;
  /** Whether the main conversation is the one on screen: not so while one of the crew's chats is. */
  mainActive?: boolean;
  crew?: ReactNode;
  crewSheet?: ReactNode;
  onSelect: (id: string | null) => void;
  onClose: (id: string) => void;
  onStop: () => void;
}) {
  if (subagents.length === 0 && !crew) {
    return null;
  }
  const chip = (active: boolean) =>
    `flex max-w-[200px] items-center gap-1.5 rounded-full border px-2.5 py-1 text-small ${
      active
        ? "border-cg-line-strong bg-cg-tint text-cg-ink"
        : "border-transparent text-cg-muted-strong hover:bg-cg-tint hover:text-cg-ink"
    }`;
  return (
    <div className="relative">
      {crewSheet}
      <nav aria-label="Subagents" className="mx-auto mb-2 flex w-full max-w-[780px] items-center gap-1 px-8">
        <button
          aria-current={mainActive ? "true" : undefined}
          className={`${chip(mainActive)} flex-none`}
          type="button"
          onClick={() => onSelect(null)}
        >
          {provider ? <ProviderMark provider={provider} size={16} /> : null}
          <span className="truncate">{mainLabel}</span>
        </button>
        <Strip>
          {subagents.map((item) => (
            <div
              key={item.id}
              className={`flex max-w-[240px] flex-none items-center rounded-full border px-1 py-0.5 ${
                selected === item.id
                  ? "border-cg-line-strong bg-cg-tint text-cg-ink"
                  : "border-transparent text-cg-muted-strong hover:bg-cg-tint hover:text-cg-ink"
              }`}
            >
              <button
                aria-current={selected === item.id ? "true" : undefined}
                className="flex min-w-0 flex-1 items-center gap-1.5 px-1.5 py-1 text-small"
                type="button"
                onClick={() => onSelect(item.id)}
              >
                <StatusGlyph status={item.status} />
                <span className="truncate">{item.title}</span>
                <span className="sr-only">{STATUS_LABEL[item.status]}</span>
              </button>
              <button
                aria-label={`Close ${item.title}`}
                className="grid h-6 w-6 flex-none place-items-center rounded-full text-cg-muted hover:bg-cg-line hover:text-cg-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-cg-accent"
                title={`Close ${item.title}`}
                type="button"
                onClick={() => onClose(item.id)}
              >
                <X aria-hidden="true" size={12} />
              </button>
            </div>
          ))}
          {crew}
        </Strip>
        {busy ? (
          <button
            aria-label="Stop"
            className="grid h-6 w-6 flex-none place-items-center rounded-cg-sm text-cg-muted hover:bg-cg-tint hover:text-cg-ink"
            title="Stop the running turn"
            type="button"
            onClick={onStop}
          >
            <Square fill="currentColor" size={10} />
          </button>
        ) : null}
      </nav>
    </div>
  );
}
