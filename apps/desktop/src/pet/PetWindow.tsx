import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { Menu } from "@tauri-apps/api/menu";
import { availableMonitors, cursorPosition, getCurrentWindow, LogicalPosition, LogicalSize, primaryMonitor } from "@tauri-apps/api/window";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { PET_EVENTS, type PetCommand, type PetOpen, type PetView } from "./bridge";
import { BASE_SIZE, loadPlace, savePlace, sizeOf, type PetPlace } from "./config";
import { BUBBLE_HEIGHT, BUBBLE_WIDTH, bubbleSide, layoutFor, lookAt, placeFrom, startPlace, visiblePlace, windowAt, type BubbleSide, type Rect } from "./layout";
import { LiquidPet, type LiquidPetHandle } from "./LiquidPet";
import type { Mood } from "./mood";

/** How far the pointer has to travel before a press is a drag and not a click. */
const DRAG_FROM = 4;
/** How long the bubble is gone between one request and the next, so they are told one after another. */
const BETWEEN = 650;
const LOOK_EVERY = 80;

/** The monitors, in logical pixels, the first one first. */
async function readMonitors(): Promise<Rect[]> {
  const [all, main] = await Promise.all([availableMonitors(), primaryMonitor()]);
  const rect = (monitor: (typeof all)[number]): Rect => {
    const area = monitor.workArea ?? { position: monitor.position, size: monitor.size };
    const scale = monitor.scaleFactor || 1;
    return { x: area.position.x / scale, y: area.position.y / scale, width: area.size.width / scale, height: area.size.height / scale };
  };
  const rects = all.map(rect);
  const first = main ? rect(main) : null;
  return first ? [first, ...rects.filter((one) => one.x !== first.x || one.y !== first.y)] : rects;
}

/**
 * The page of the companion's own window, which floats above the whole desktop. It shows what the
 * app's first window sends it: a body that is alive (it looks at the pointer wherever it is on the
 * screen, it blinks, it answers a click in different ways), and, only when something waits for the
 * person, a bubble that says what. Pressing the bubble takes them to that chat, and then the next
 * request is told. Nothing else is ever announced.
 */
export function PetWindow() {
  const [view, setView] = useState<PetView | null>(null);
  const [side, setSide] = useState<BubbleSide>(null);
  const [pause, setPause] = useState(false);
  const body = useRef<LiquidPetHandle>(null);
  const look = useRef({ x: 0, y: 0 });
  const place = useRef<PetPlace | null>(null);
  const monitors = useRef<Rect[]>([]);
  const shown = useRef(false);
  const ownMove = useRef(0);
  const press = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const win = useMemo(() => getCurrentWindow(), []);

  const size = view ? sizeOf(view.config) : BASE_SIZE;
  const head = !pause && view ? (view.queue[0] ?? null) : null;
  const waiting = view?.queue.length ?? 0;
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const sideRef = useRef(side);
  sideRef.current = side;
  const headRef = useRef(head);
  headRef.current = head;

  /** Puts the window where the body should stand, with room for the bubble when there is one. */
  async function arrange(next: BubbleSide) {
    const stands = place.current;
    if (!stands) return;
    const layout = layoutFor(sizeRef.current, next);
    const at = windowAt(stands, layout);
    ownMove.current = performance.now();
    await win.setSize(new LogicalSize(layout.width, layout.height));
    await win.setPosition(new LogicalPosition(Math.round(at.x), Math.round(at.y)));
    setSide(next);
  }

  /** Back to where it starts. */
  async function startOver() {
    monitors.current = await readMonitors();
    place.current = startPlace(sizeRef.current, monitors.current);
    savePlace(null);
    await arrange(sideRef.current && headRef.current ? bubbleSide(place.current, monitors.current) : null);
  }
  const startOverRef = useRef(startOver);
  startOverRef.current = startOver;

  useEffect(() => {
    const stops: Promise<UnlistenFn>[] = [
      listen<PetView>(PET_EVENTS.view, (event) => setView(event.payload)),
      listen<PetCommand>(PET_EVENTS.command, (event) => {
        if (event.payload === "reset-place") void startOverRef.current();
      }),
    ];
    void Promise.all(stops).then(() => emit(PET_EVENTS.ready));
    return () => {
      stops.forEach((stop) => void stop.then((off) => off()));
    };
  }, []);

  // Placing it, and showing the window only once it stands where it was left.
  const wantsBubble = head !== null;
  useEffect(() => {
    if (!view) return;
    let stale = false;
    void (async () => {
      if (monitors.current.length === 0) monitors.current = await readMonitors();
      if (stale) return;
      place.current = visiblePlace(place.current ?? loadPlace(), size, monitors.current);
      await arrange(wantsBubble ? bubbleSide(place.current, monitors.current) : null);
      if (!stale && !shown.current) {
        shown.current = true;
        await win.show();
      }
    })();
    return () => {
      stale = true;
    };
    // `arrange` only reads refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view !== null, size, wantsBubble]);

  // Being moved, by the person dragging it: it remembers where it was left.
  useEffect(() => {
    let save = 0;
    const stop = win.onMoved(async ({ payload }) => {
      if (performance.now() - ownMove.current < 400) return;
      const scale = await win.scaleFactor();
      const at = payload.toLogical(scale);
      place.current = placeFrom({ x: at.x, y: at.y }, layoutFor(sizeRef.current, sideRef.current));
      body.current?.react("carried", 0.5);
      window.clearTimeout(save);
      save = window.setTimeout(() => savePlace(place.current), 250);
    });
    return () => {
      window.clearTimeout(save);
      void stop.then((off) => off());
    };
  }, [win]);

  // Its eyes follow the pointer wherever it is on the screen, and it wakes when the pointer comes near.
  useEffect(() => {
    let scale = 1;
    void win.scaleFactor().then((value) => (scale = value));
    const timer = window.setInterval(() => {
      const stands = place.current;
      if (!stands) return;
      void cursorPosition()
        .then((cursor) => {
          const from = { x: cursor.x / scale - (stands.x + sizeRef.current / 2), y: cursor.y / scale - (stands.y + sizeRef.current / 2) };
          look.current = lookAt(from);
          if (Math.hypot(from.x, from.y) < sizeRef.current * 1.3) body.current?.wake();
        })
        .catch(() => undefined);
    }, LOOK_EVERY);
    return () => window.clearInterval(timer);
  }, [win]);

  // A new request is noticed: a hop, so the eye is drawn to it without a sound.
  const headKey = head?.key ?? null;
  useEffect(() => {
    if (headKey) body.current?.jump();
  }, [headKey]);

  function openHead() {
    const item = headRef.current;
    if (!item) return;
    void emit(PET_EVENTS.open, { key: item.key, sessionId: item.sessionId } satisfies PetOpen);
    body.current?.react("happy", 1.5);
    setPause(true);
    window.setTimeout(() => setPause(false), BETWEEN);
  }

  function down(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    press.current = { x: event.clientX, y: event.clientY, moved: false };
    body.current?.press(true);
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const start = press.current;
    if (!start || start.moved) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < DRAG_FROM) return;
    start.moved = true;
    body.current?.press(false);
    body.current?.react("carried", 0.6);
    void win.startDragging();
  }

  function up() {
    const start = press.current;
    press.current = null;
    body.current?.press(false);
    if (start && !start.moved) {
      if (headRef.current) openHead();
      else body.current?.poke();
    }
  }

  function key(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (headRef.current) openHead();
      else body.current?.poke();
    }
  }

  async function menu() {
    const command = (what: PetCommand) => () => void emit(PET_EVENTS.command, what);
    const items = await Menu.new({
      items: [
        { text: "Open Ataraxia", action: command("show-app") },
        { text: "Companion settings…", action: command("settings") },
        { item: "Separator" },
        { text: "Hide the companion", action: command("hide") },
      ],
    });
    await items.popup();
  }

  const layout = layoutFor(size, side);
  const mood: Mood = head ? "alert" : view?.working ? "working" : "rest";
  const name = view?.config.name ?? "Ata";
  const bubbleTop = side === "above" ? 0 : layout.body.top + size + 6;

  return (
    <div className="relative h-screen w-screen select-none" onContextMenu={(event) => { event.preventDefault(); void menu(); }}>
      {head && side ? (
        <button
          key={head.key}
          className="pet-bubble absolute flex flex-col gap-1 rounded-cg-lg border border-cg-line-strong bg-cg-float px-3.5 py-2.5 text-left text-cg-ink shadow-cg-pop hover:bg-cg-tint focus-visible:outline-2 focus-visible:outline-cg-accent"
          style={{ left: (layout.width - BUBBLE_WIDTH) / 2, top: bubbleTop, width: BUBBLE_WIDTH, height: BUBBLE_HEIGHT - 6 }}
          type="button"
          onClick={openHead}
        >
          <span className="flex items-center justify-between gap-2 text-small text-cg-muted-strong">
            <span className="min-w-0 truncate font-medium">{name}: {head.title}</span>
            {waiting > 1 ? <span className="flex-none rounded-full bg-cg-tint px-1.5 text-cg-muted-strong">{waiting} waiting</span> : null}
          </span>
          <span className="line-clamp-3 text-ui leading-snug">{head.text}</span>
        </button>
      ) : null}
      <div
        aria-label={head ? `${name} has something for you: ${head.text}. Press to open the chat.` : `${name}. Press to poke it, drag to move it.`}
        className="absolute cursor-grab touch-none rounded-full outline-offset-2 focus-visible:outline-2 focus-visible:outline-cg-accent active:cursor-grabbing"
        role="button"
        style={{ left: layout.body.left, top: layout.body.top, width: size, height: size }}
        tabIndex={0}
        onKeyDown={key}
        onPointerCancel={up}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
      >
        <LiquidPet color={view?.config.color ?? "#5b8def"} look={look} mood={mood} ref={body} size={size} />
      </div>
    </div>
  );
}
