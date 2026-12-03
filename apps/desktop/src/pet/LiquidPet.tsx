import { useEffect, useImperativeHandle, useRef, type Ref } from "react";
import { createAvatar } from "./avatar";
import { Animator, type Mood } from "./mood";

/** What the screen around the body can ask of it. */
export type LiquidPetHandle = {
  /** A click: it answers, and answers differently the more it is clicked. */
  poke: () => void;
  /** The pointer is down on it, or let go. */
  press: (down: boolean) => void;
  /** A moment of some mood, then back to what it felt. */
  react: (mood: Mood, seconds: number) => void;
  /** A hop, with nothing changed in how it feels. */
  jump: () => void;
  wake: () => void;
};

/**
 * The companion's body: a liquid, with a face, drawn on a canvas of `size` pixels. `mood` is how
 * it feels on its own; the handle is how touch changes that for a moment. `look` is where its
 * eyes go, from -1 to 1 on each axis. Where WebGL 2 is missing it is a plain coloured drop.
 */
export function LiquidPet({
  color,
  size,
  mood,
  look,
  ref,
  label,
}: {
  color: string;
  size: number;
  mood: Mood;
  look?: { current: { x: number; y: number } };
  ref?: Ref<LiquidPetHandle>;
  label?: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const animator = useRef(new Animator());
  const colorRef = useRef(color);
  colorRef.current = color;
  const lookRef = useRef(look);
  lookRef.current = look;
  const fallback = useRef(false);

  useImperativeHandle(
    ref,
    () => ({
      poke: () => animator.current.poke(),
      press: (down) => animator.current.press(down),
      react: (next, seconds) => animator.current.react(next, seconds),
      jump: () => animator.current.jump(),
      wake: () => animator.current.wake(),
    }),
    [],
  );

  useEffect(() => {
    animator.current.base = mood;
  }, [mood]);

  useEffect(() => {
    const surface = canvas.current;
    if (!surface) return;
    const avatar = createAvatar(surface);
    fallback.current = avatar === null;
    if (!avatar) return;
    avatar.resize(size);
    const motion = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
    animator.current.reduced = motion?.matches ?? false;
    let frame = 0;
    let last = performance.now();
    let clock = 0;
    const loop = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      clock += Math.min(dt, 0.05);
      const pose = animator.current.step(dt, lookRef.current?.current ?? { x: 0, y: 0 });
      avatar.draw(pose, animator.current.reduced ? 0 : clock, colorRef.current);
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(frame);
      avatar.dispose();
    };
  }, [size]);

  return (
    <canvas
      ref={canvas}
      aria-label={label}
      className="block"
      role={label ? "img" : undefined}
      style={{ width: size, height: size }}
    />
  );
}
