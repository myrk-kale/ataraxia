import { useEffect, useRef } from "react";
import { brightness, markFor, MAX_ALPHA, quiet, rampIndex, RAMP, STILL_AT, type Pointer } from "./asciiArt";

const FONT_SIZE = 13;
/** Line height over font size: ASCII cells are taller than they are wide. */
const LINE = 1.15;
/** Frames per second while the A is on screen or moving. The motion is slow, so this is plenty. */
const FPS = 24;
/** How long the A takes to rise away once the chat has begun, and to come back. */
const RISE_MS = 1800;
const RETURN_MS = 900;
/**
 * How long the web view may go without calling for a frame, with the window in view, before the
 * picture is kept moving on a timer instead. The web view is the one the computer has, and one
 * that stops calling for frames (after a sleep, or a version of it that drops them) would
 * otherwise leave the background frozen or blank.
 */
const STALL_MS = 1500;
/** How many strengths of ink a character is cut in. Between two of them the eye sees no step. */
const LEVELS = 12;
/** How far, in pixels, the settled field drifts up and back. */
const DRIFT = 240;
/** The moment of the drifting field that the settled picture is made of. */
const FIELD_AT = 12;
/** How long the live picture and the settled one take to give way to each other. */
const FADE_MS = 1000;

/** Every character of the ramp at every strength, drawn once, so a cell is a copy and not a text. */
interface Atlas {
  canvas: HTMLCanvasElement;
  tileW: number;
  tileH: number;
  ratio: number;
}

function buildAtlas(ratio: number, cellW: number, cellH: number, font: string, color: string): Atlas | null {
  const glyphs = RAMP.length - 1;
  const tileW = Math.max(1, Math.ceil(cellW * ratio));
  const tileH = Math.max(1, Math.ceil(cellH * ratio));
  const canvas = document.createElement("canvas");
  canvas.width = tileW * glyphs;
  canvas.height = tileH * LEVELS;
  const target = canvas.getContext("2d");
  if (!target) {
    return null;
  }
  target.setTransform(ratio, 0, 0, ratio, 0, 0);
  target.font = font;
  target.textBaseline = "top";
  target.fillStyle = color;
  for (let glyph = 0; glyph < glyphs; glyph += 1) {
    for (let step = 1; step <= LEVELS; step += 1) {
      target.globalAlpha = (step / LEVELS) * MAX_ALPHA;
      target.fillText(RAMP.charAt(glyph + 1), (glyph * tileW) / ratio, ((step - 1) * tileH) / ratio);
    }
  }
  target.globalAlpha = 1;
  return { canvas, tileW, tileH, ratio };
}

/** One character at one strength, on the pixel grid so it stays sharp. */
function stamp(target: CanvasRenderingContext2D, atlas: Atlas, glyph: number, step: number, x: number, y: number) {
  const { canvas, tileW, tileH, ratio } = atlas;
  target.drawImage(
    canvas,
    (glyph - 1) * tileW,
    (step - 1) * tileH,
    tileW,
    tileH,
    Math.round(x * ratio) / ratio,
    Math.round(y * ratio) / ratio,
    tileW / ratio,
    tileH / ratio,
  );
}

/**
 * The animated ASCII background of the chat (see asciiArt.ts for what it does and why): the A of
 * ATARAXIA while `mark` is set (the chat has not begun), then the A rises away and only the
 * drifting field stays, faint behind the messages. It fills its positioned parent, follows the
 * pointer without taking it, and is a still picture for people who prefer reduced motion (that
 * choice is followed while the app is open). It is decoration: hidden from assistive technology,
 * and faint where words are.
 *
 * While the A is there (and while it rises or returns) the picture is drawn live, a frame at a time,
 * and only while the window is in use and the chat is on screen. Once the A is gone the field is
 * drawn one time, a little taller than the chat, and left to the browser to slide up and back
 * slowly: after that this does no work at all, frame or timer. The slide costs the page nothing,
 * and the pointer no longer lights the field.
 *
 * The picture is drawn at once and the animation only carries it on, so a web view that never
 * calls for a frame still shows the picture; one that stops calling for frames while the window
 * is in view keeps it moving on a timer.
 */
export function AsciiMark({ mark }: { mark: boolean }) {
  const wanted = useRef(mark);
  wanted.current = mark;
  // Called when `mark` changes, so the picture can follow it.
  const redraw = useRef<(() => void) | null>(null);
  useEffect(() => redraw.current?.(), [mark]);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fieldRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const field = fieldRef.current;
    const ctx = canvas?.getContext("2d");
    const fieldCtx = field?.getContext("2d");
    const host = canvas?.parentElement;
    if (!canvas || !field || !ctx || !fieldCtx || !host) {
      return;
    }
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let still = motion.matches;
    let width = 0;
    let height = 0;
    let ratio = 1;
    let cellW = 0;
    let cellH = 0;
    let color = "#000";
    let font = "";
    let atlas: Atlas | null = null;
    let colorAge = 0;
    let pointer: Pointer = null;
    // The next frame asked for, the timer that stands in for frames, and the one that watches them.
    let frameId = 0;
    let timerId = 0;
    let watchId = 0;
    let fadeId = 0;
    let fieldId = 0;
    let last = 0;
    const started = performance.now();
    // When the web view last called for a frame, and when the window last came into view.
    let frameAt = started;
    let visibleAt = started;
    // 0 with the A in place, 1 once it has risen away. A chat that is already under way starts at 1.
    let lift = wanted.current ? 0 : 1;
    // Whether the chat is on screen: a chat in a closed space or scrolled out of reach draws nothing.
    let inView = true;
    // Whether the picture shown is the settled field and not the live one.
    let settled = false;

    // The ink and the font follow the theme and the font the person picked. True when they changed.
    function readStyle(): boolean {
      const style = getComputedStyle(canvas!);
      const nextFont = `${FONT_SIZE}px ${style.fontFamily}`;
      const changed = style.color !== color || nextFont !== font;
      color = style.color;
      font = nextFont;
      ctx!.font = font;
      ctx!.textBaseline = "top";
      return changed;
    }

    function makeAtlas() {
      atlas = buildAtlas(ratio, cellW, cellH, font, color);
    }

    function measure() {
      const rect = host!.getBoundingClientRect();
      width = Math.max(0, Math.floor(rect.width));
      height = Math.max(0, Math.floor(rect.height));
      ratio = window.devicePixelRatio || 1;
      canvas!.width = Math.max(1, Math.floor(width * ratio));
      canvas!.height = Math.max(1, Math.floor(height * ratio));
      canvas!.style.width = `${width}px`;
      canvas!.style.height = `${height}px`;
      ctx!.setTransform(ratio, 0, 0, ratio, 0, 0);
      readStyle();
      cellW = ctx!.measureText("M").width;
      cellH = FONT_SIZE * LINE;
      makeAtlas();
    }

    function draw(seconds: number) {
      if (still) {
        lift = wanted.current ? 0 : 1;
      }
      if (!width || !height || !cellW || !atlas) {
        return;
      }
      ctx!.clearRect(0, 0, width, height);
      const shape = markFor(width, height, lift);
      const cols = Math.ceil(width / cellW);
      const rows = Math.ceil(height / cellH);
      for (let row = 0; row < rows; row += 1) {
        const y = row * cellH;
        for (let col = 0; col < cols; col += 1) {
          const x = col * cellW;
          const point = { x: x + cellW / 2, y: y + cellH / 2 };
          const level = brightness(shape, point, seconds, pointer);
          const glyph = rampIndex(level);
          if (glyph === 0) {
            continue;
          }
          const step = Math.round(Math.min(1, level) * quiet(width, height, point, lift) * LEVELS);
          if (step >= 1) {
            stamp(ctx!, atlas, glyph, step, x, y);
          }
        }
      }
    }

    // The field without the A, at one moment, on a canvas taller than the chat by what it drifts.
    function renderField() {
      if (!width || !height || !cellW || !atlas) {
        return;
      }
      const total = height + DRIFT;
      field!.width = Math.max(1, Math.floor(width * ratio));
      field!.height = Math.max(1, Math.floor(total * ratio));
      field!.style.width = `${width}px`;
      field!.style.height = `${total}px`;
      field!.style.setProperty("--ascii-drift", `${DRIFT}px`);
      fieldCtx!.setTransform(ratio, 0, 0, ratio, 0, 0);
      const shape = markFor(width, height, 1);
      const cols = Math.ceil(width / cellW);
      const rows = Math.ceil(total / cellH);
      for (let row = 0; row < rows; row += 1) {
        const y = row * cellH;
        for (let col = 0; col < cols; col += 1) {
          const x = col * cellW;
          const point = { x: x + cellW / 2, y: y + cellH / 2 };
          const level = brightness(shape, point, FIELD_AT, null);
          const glyph = rampIndex(level);
          if (glyph === 0) {
            continue;
          }
          const step = Math.round(Math.min(1, level) * quiet(width, height, point, 1) * LEVELS);
          if (step >= 1) {
            stamp(fieldCtx!, atlas, glyph, step, x, y);
          }
        }
      }
    }

    // The settled field is made again a moment after the chat stops changing size.
    function renderFieldSoon() {
      window.clearTimeout(fieldId);
      fieldId = window.setTimeout(renderField, 150);
    }

    function enterSettled() {
      if (settled) {
        return;
      }
      settled = true;
      halt();
      renderField();
      field!.style.opacity = "1";
      canvas!.style.opacity = "0";
      window.clearTimeout(fadeId);
      fadeId = window.setTimeout(() => {
        if (settled) {
          ctx!.clearRect(0, 0, width, height);
        }
      }, FADE_MS);
    }

    function leaveSettled() {
      if (!settled) {
        return;
      }
      settled = false;
      window.clearTimeout(fadeId);
      window.clearTimeout(fieldId);
      field!.style.opacity = "0";
      canvas!.style.opacity = "1";
      last = performance.now();
      if (!still) {
        run();
      }
    }

    // What is on screen now, drawn at once: the still picture, or the animation where it stands.
    function paint() {
      if (still) {
        lift = wanted.current ? 0 : 1;
      }
      if (!wanted.current && lift >= 1) {
        enterSettled();
        return;
      }
      leaveSettled();
      draw(still ? STILL_AT : (performance.now() - started) / 1000 + STILL_AT);
    }

    // One step of the animation, whether a frame or the timer asked for it.
    function step() {
      const now = performance.now();
      // A window that is not the one in use, or a chat that is not on screen, is not worth the
      // work: the picture stays as it was and moves again when the window or chat comes back.
      if (document.hidden || !inView || !document.hasFocus() || now - last < 1000 / FPS) {
        return;
      }
      // A long pause (the window was away) is not an animation step.
      const elapsed = Math.min(now - last, 100);
      last = now;
      // The A rises away when the chat begins, and comes back, more briefly, if it is emptied.
      const target = wanted.current ? 0 : 1;
      if (lift !== target) {
        const change = elapsed / (target === 1 ? RISE_MS : RETURN_MS);
        lift = target === 1 ? Math.min(1, lift + change) : Math.max(0, lift - change);
      }
      // The theme can change while this is on screen: read the ink again now and then.
      colorAge += 1;
      if (colorAge > FPS * 2) {
        colorAge = 0;
        if (readStyle()) {
          makeAtlas();
        }
      }
      draw((now - started) / 1000 + STILL_AT);
      // With the A gone nothing moves in a way the browser cannot do by itself: hand the picture over.
      if (!wanted.current && lift >= 1) {
        enterSettled();
      }
    }

    function frame() {
      frameId = requestAnimationFrame(frame);
      frameAt = performance.now();
      step();
    }

    // With the window in view the web view calls for frames all the time. When it has not for a
    // while, the timer carries the picture on (it stays until the next wake, which tries frames again).
    function watch() {
      if (document.hidden || !inView || !document.hasFocus() || timerId) {
        return;
      }
      if (performance.now() - Math.max(frameAt, visibleAt) > STALL_MS) {
        timerId = window.setInterval(step, 1000 / FPS);
      }
    }

    // After a sleep or a change of window the request for the next frame can be lost: ask again.
    function wake() {
      if (document.hidden || settled) {
        return;
      }
      visibleAt = performance.now();
      window.clearInterval(timerId);
      timerId = 0;
      cancelAnimationFrame(frameId);
      frameId = requestAnimationFrame(frame);
    }

    function onMove(event: PointerEvent) {
      const rect = host!.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      pointer = x >= 0 && y >= 0 && x <= rect.width && y <= rect.height ? { x, y } : null;
    }

    function run() {
      halt();
      frameId = requestAnimationFrame(frame);
      watchId = window.setInterval(watch, 1000);
      window.addEventListener("pointermove", onMove);
      document.addEventListener("visibilitychange", wake);
      window.addEventListener("focus", wake);
    }

    function halt() {
      cancelAnimationFrame(frameId);
      window.clearInterval(timerId);
      window.clearInterval(watchId);
      frameId = 0;
      timerId = 0;
      watchId = 0;
      pointer = null;
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
    }

    // The choice to reduce motion can change while the app is open.
    function onMotion() {
      halt();
      still = motion.matches;
      frameAt = visibleAt = performance.now();
      if (still) {
        paint();
      } else if (!settled) {
        run();
      }
    }

    // A still picture is redrawn on demand; an animated one is already redrawn every frame, but a
    // settled one has to be woken when the A is asked for again.
    redraw.current = () => {
      if (still) {
        paint();
      } else if (settled && wanted.current) {
        leaveSettled();
      }
    };
    measure();
    paint();
    const observer = new ResizeObserver(() => {
      measure();
      if (settled) {
        renderFieldSoon();
      } else {
        paint();
      }
    });
    observer.observe(host);
    const sight =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver((entries) => {
            inView = entries.some((entry) => entry.isIntersecting);
            if (inView) {
              wake();
            }
          });
    sight?.observe(host);
    // The settled field does not read the theme every few seconds as the live one does: it looks
    // when the page's own attributes change.
    const theme =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver(() => {
            if (settled && readStyle()) {
              makeAtlas();
              renderFieldSoon();
            }
          });
    theme?.observe(document.documentElement, { attributes: true });
    motion.addEventListener("change", onMotion);
    if (!still && !settled) {
      run();
    }
    // Fonts that load late change the width of a cell.
    void document.fonts?.ready.then(() => {
      measure();
      if (settled) {
        renderFieldSoon();
      } else {
        paint();
      }
    });
    return () => {
      redraw.current = null;
      halt();
      window.clearTimeout(fadeId);
      window.clearTimeout(fieldId);
      motion.removeEventListener("change", onMotion);
      observer.disconnect();
      sight?.disconnect();
      theme?.disconnect();
    };
  }, []);

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden font-mono text-cg-ink motion-safe:animate-[ascii-in_900ms_ease-out_both]"
    >
      <canvas ref={canvasRef} className="absolute inset-0 transition-opacity duration-1000" />
      <canvas ref={fieldRef} className="ascii-drift absolute top-0 left-0 opacity-0 transition-opacity duration-1000" />
    </div>
  );
}
