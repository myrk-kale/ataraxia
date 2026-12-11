import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import type { EntryView, MemberView } from "../../lib/workbench";
import { Button } from "../../ui/Button";
import { statusOf } from "../model";
import { Cosmos } from "./cosmos";
import { createLiquid, type Palette } from "./liquid";

/** How far the pointer must travel before a press is a drag and not a click. */
const DRAG_SLOP = 4;

/** How long a line of speech, or of reading, stays under a name. */
const NOTE_MS = 7_000;

/** `#rrggbb` as 0..1 channels; a grey when it is not one. */
function channels(hex: string): [number, number, number] {
  const found = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  return found ? [parseInt(found[1], 16) / 255, parseInt(found[2], 16) / 255, parseInt(found[3], 16) / 255] : [0.5, 0.5, 0.5];
}

/** The liquid's colours, from the theme: each agent's tint, softened toward its own background. */
function readPalette(): Palette {
  const style = getComputedStyle(document.documentElement);
  const token = (name: string) => channels(style.getPropertyValue(name));
  const dark = document.documentElement.classList.contains("dark");
  const mix = (a: [number, number, number], b: [number, number, number], k: number): [number, number, number] => [
    a[0] + (b[0] - a[0]) * k,
    a[1] + (b[1] - a[1]) * k,
    a[2] + (b[2] - a[2]) * k,
  ];
  const slots: [number, number, number][] = [token("--cg-amber")];
  for (let tint = 1; tint <= 6; tint += 1) {
    slots.push(mix(token(`--cg-agent-${tint}-bg`), token(`--cg-agent-${tint}-fg`), dark ? 0.55 : 0.5));
  }
  return { slots, dark };
}

type Note = { text: string; until: number };

/**
 * The run as a small world of liquid: an agent is a drop, a message is a droplet that crosses to
 * the agent it is for, circles it until that agent has read it and is drawn in when it does. Two
 * agents that talk are joined by a thread. Nothing else is drawn: the names are real buttons, and
 * pressing one opens that agent's chat. A drop can be dragged to another place and stays there
 * (the threads are not editable: who talks to whom is the run's doing), until "Reset layout".
 */
export function Universe({
  members,
  entries,
  calm,
  selectedId,
  visible,
  onSelect,
}: {
  members: readonly MemberView[];
  entries: readonly EntryView[];
  /** The run has ended: nothing is in flight. */
  calm: boolean;
  selectedId: string | null;
  visible: boolean;
  onSelect: (sessionId: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const labels = useRef(new Map<string, HTMLElement>());
  const cosmos = useRef<Cosmos | null>(null);
  const [notes, setNotes] = useState<Record<string, Note>>({});
  const [rearranged, setRearranged] = useState(false);
  const press = useRef<{ id: string; pointer: number; startX: number; startY: number; dx: number; dy: number; dragging: boolean } | null>(null);
  const dragged = useRef(false);
  const titles = useMemo(() => new Map(members.map((member) => [member.sessionId, member.title])), [members]);
  const titlesRef = useRef(titles);
  titlesRef.current = titles;

  if (!cosmos.current) {
    cosmos.current = new Cosmos();
    cosmos.current.reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  const say = (agent: string, text: string) => {
    const until = Date.now() + NOTE_MS;
    setNotes((current) => ({ ...current, [agent]: { text, until } }));
    window.setTimeout(() => {
      setNotes((current) => (current[agent]?.until === until ? Object.fromEntries(Object.entries(current).filter(([id]) => id !== agent)) : current));
    }, NOTE_MS + 50);
  };

  useEffect(() => {
    const world = cosmos.current;
    if (!world) {
      return;
    }
    world.onSpeak = ({ agent, text }) => say(agent, text);
    world.onLayout = setRearranged;
    world.onRead = ({ reader, author }) => say(reader, `reading ${titlesRef.current.get(author) ?? "a message"}`);
    world.sync(members, entries, calm);
  }, [members, entries, calm]);

  useEffect(() => {
    const world = cosmos.current;
    const element = host.current;
    const surface = canvas.current;
    if (!world || !element || !surface) {
      return;
    }
    const liquid = createLiquid(surface);
    let palette = readPalette();
    const fit = () => {
      const box = element.getBoundingClientRect();
      world.resize(box.width, box.height);
      liquid?.resize(box.width, box.height);
    };
    fit();
    const watcher = typeof ResizeObserver === "function" ? new ResizeObserver(fit) : null;
    watcher?.observe(element);
    if (!visible) {
      watcher?.disconnect();
      return () => liquid?.dispose();
    }

    let frameId = 0;
    let last = performance.now();
    let ticks = 0;
    const loop = (now: number) => {
      // A window that is not in use shows nothing worth the work: the world stands where it is and
      // goes on from there, with no jump, when the window comes back.
      if (document.hidden || !document.hasFocus()) {
        last = now;
        frameId = requestAnimationFrame(loop);
        return;
      }
      const dt = (now - last) / 1000;
      last = now;
      ticks += 1;
      if (ticks % 120 === 0) {
        palette = readPalette();
      }
      world.step(dt);
      for (const [id, node] of labels.current) {
        const at = world.position(id);
        if (at) {
          node.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px)`;
          node.style.setProperty("--r", `${at.r.toFixed(0)}px`);
          node.style.opacity = "1";
        }
      }
      liquid?.draw(world.frame(), palette);
      frameId = requestAnimationFrame(loop);
    };
    frameId = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(frameId);
      watcher?.disconnect();
      liquid?.dispose();
    };
  }, [visible]);

  const onPointerDown = (event: PointerEvent<HTMLButtonElement>, id: string) => {
    const at = cosmos.current?.position(id);
    const box = host.current?.getBoundingClientRect();
    if (event.button !== 0 || !at || !box) {
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    press.current = {
      id,
      pointer: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      dx: at.x - (event.clientX - box.left),
      dy: at.y - (event.clientY - box.top),
      dragging: false,
    };
  };

  const onPointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    const current = press.current;
    const box = host.current?.getBoundingClientRect();
    if (!current || current.pointer !== event.pointerId || !box) {
      return;
    }
    if (!current.dragging) {
      if (Math.hypot(event.clientX - current.startX, event.clientY - current.startY) < DRAG_SLOP) {
        return;
      }
      current.dragging = true;
      cosmos.current?.grab(current.id);
    }
    cosmos.current?.drag(current.id, event.clientX - box.left + current.dx, event.clientY - box.top + current.dy);
  };

  const onPointerEnd = (event: PointerEvent<HTMLButtonElement>) => {
    const current = press.current;
    if (!current || current.pointer !== event.pointerId) {
      return;
    }
    press.current = null;
    cosmos.current?.release(current.id);
    if (current.dragging) {
      // The click that follows a drag is not a choice of that agent.
      dragged.current = true;
      window.setTimeout(() => {
        dragged.current = false;
      }, 0);
    }
  };

  return (
    <div ref={host} aria-label="Agents on the run" className="relative min-h-0 flex-1 overflow-hidden" role="group">
      <canvas ref={canvas} aria-hidden="true" className="absolute inset-0 h-full w-full" />
      {rearranged ? (
        <Button className="absolute top-3 right-3 z-10" size="sm" variant="quiet" onClick={() => cosmos.current?.reset()}>
          Reset layout
        </Button>
      ) : null}
      {members.map((member) => {
        const status = statusOf(member);
        const note = notes[member.sessionId];
        const selected = member.sessionId === selectedId;
        return (
          <div
            key={member.sessionId}
            ref={(node) => {
              if (node) {
                labels.current.set(member.sessionId, node);
              } else {
                labels.current.delete(member.sessionId);
              }
            }}
            className="pointer-events-none absolute top-0 left-0 opacity-0 will-change-transform"
          >
            <button
              aria-label={`Open the chat of ${member.title}`}
              aria-pressed={selected}
              className={`pointer-events-auto absolute -top-[var(--r)] -left-[var(--r)] h-[calc(var(--r)*2)] w-[calc(var(--r)*2)] cursor-grab touch-none rounded-full outline-none active:cursor-grabbing transition-shadow focus-visible:ring-2 focus-visible:ring-cg-accent ${selected ? "ring-1 ring-cg-line-strong" : ""}`}
              type="button"
              onClick={() => {
                if (!dragged.current) {
                  onSelect(member.sessionId);
                }
              }}
              onPointerCancel={onPointerEnd}
              onPointerDown={(event) => onPointerDown(event, member.sessionId)}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerEnd}
            />
            <div className="absolute top-[calc(var(--r)+10px)] left-1/2 flex w-[190px] -translate-x-1/2 flex-col items-center text-center">
              <span className={`max-w-full truncate text-ui ${selected ? "font-semibold" : "font-medium"} text-cg-ink`} title={member.title}>
                {member.title}
              </span>
              <span className={`text-small ${status.tone === "needs" ? "text-cg-amber-text" : status.tone === "bad" ? "text-cg-red" : "text-cg-muted"}`}>{status.word}</span>
              {note ? (
                <span aria-live="polite" className="mt-0.5 line-clamp-2 max-w-full text-small leading-4 text-cg-muted-strong">
                  {note.text}
                </span>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}
