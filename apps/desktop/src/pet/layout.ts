import type { PetPlace } from "./config";

/** A rectangle of the desktop, in logical pixels. */
export type Rect = { x: number; y: number; width: number; height: number };

/** Where the bubble stands, or `null` when there is none. */
export type BubbleSide = "above" | "below" | null;

export const BUBBLE_WIDTH = 268;
export const BUBBLE_HEIGHT = 104;
const GAP = 6;
/** Room around the body for its shadow. */
const PAD = 12;
const EDGE = 24;

/**
 * The companion's window is only as big as what is on screen (the body, and the bubble when
 * there is one), so everywhere else the desktop stays clickable. This is that window's size and
 * where the body stands in it.
 */
export type Layout = { width: number; height: number; body: { left: number; top: number } };

export function layoutFor(size: number, bubble: BubbleSide): Layout {
  const width = bubble ? Math.max(BUBBLE_WIDTH, size + 2 * PAD) : size + 2 * PAD;
  const extra = bubble ? BUBBLE_HEIGHT + GAP : 0;
  return {
    width,
    height: size + 2 * PAD + extra,
    body: { left: (width - size) / 2, top: bubble === "above" ? extra + PAD : PAD },
  };
}

/** Where the window goes so the body stands at `place`. */
export const windowAt = (place: PetPlace, layout: Layout): PetPlace => ({ x: place.x - layout.body.left, y: place.y - layout.body.top });

/** Where the body stands, for a window that stands at `at`. */
export const placeFrom = (at: PetPlace, layout: Layout): PetPlace => ({ x: at.x + layout.body.left, y: at.y + layout.body.top });

/** The monitor a point is on, or the first. */
export function monitorAt(point: PetPlace, monitors: readonly Rect[]): Rect | null {
  return monitors.find((one) => point.x >= one.x && point.x < one.x + one.width && point.y >= one.y && point.y < one.y + one.height) ?? monitors[0] ?? null;
}

/** The bubble goes above the body, unless there is no room above it on its monitor. */
export function bubbleSide(place: PetPlace, monitors: readonly Rect[]): "above" | "below" {
  const screen = monitorAt({ x: place.x, y: place.y }, monitors);
  return !screen || place.y - screen.y >= BUBBLE_HEIGHT + GAP + PAD ? "above" : "below";
}

/** Where it stands the first time: low on the right of the first monitor. */
export function startPlace(size: number, monitors: readonly Rect[]): PetPlace {
  const screen = monitors[0];
  return screen ? { x: screen.x + screen.width - size - EDGE - PAD, y: screen.y + screen.height - size - EDGE - PAD } : { x: 80, y: 80 };
}

/**
 * Keeps it where it was left, unless that is no longer on any monitor (one was unplugged, the
 * resolution changed): then it is back at its start. Half of the body on a monitor is enough.
 */
export function visiblePlace(place: PetPlace | null, size: number, monitors: readonly Rect[]): PetPlace {
  if (!place) return startPlace(size, monitors);
  const centre = { x: place.x + size / 2, y: place.y + size / 2 };
  const on = monitors.some((one) => centre.x >= one.x && centre.x <= one.x + one.width && centre.y >= one.y && centre.y <= one.y + one.height);
  return on || monitors.length === 0 ? place : startPlace(size, monitors);
}

const clamp = (value: number, limit: number) => Math.max(-1, Math.min(1, value / limit));

/** How far it looks, from -1 to 1 on each axis, at a pointer `from` its centre. Up is positive. */
export function lookAt(from: { x: number; y: number }, reach = 420): { x: number; y: number } {
  return { x: clamp(from.x, reach), y: -clamp(from.y, reach) };
}
