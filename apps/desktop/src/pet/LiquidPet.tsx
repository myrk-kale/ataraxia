import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import type { Finish, Markings } from "./config";
import { Manta, mantlePath } from "./Manta";
import "./manta.css";
import { glassWave, knockDepth } from "./knock";
import { Animator, type Mood } from "./mood";

/** The longest a dozing companion goes between two frames: 20 a second is plenty for a breath. */
const DOZE_FRAME_MS = 50;

/** What the screen around the body can ask of it. */
export type LiquidPetHandle = {
  /** A click: it answers, and answers differently the more it is clicked. */
  poke: () => void;
  dive: () => void;
  drag: (dx: number, dy: number) => void;
  /** The pointer is down on it, or let go. */
  press: (down: boolean) => void;
  /** A moment of some mood, then back to what it felt. */
  react: (mood: Mood, seconds: number) => void;
  knock: () => void;
  wake: () => void;
};

export function LiquidPet({
  markings = "plain",
  finish = "glass",
  color,
  size,
  mood,
  look,
  ref,
  label,
}: {
  markings?: Markings;
  finish?: Finish;
  color: string;
  size: number;
  mood: Mood;
  look?: { current: { x: number; y: number } };
  ref?: Ref<LiquidPetHandle>;
  label?: string;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const animator = useRef(new Animator());
  const [diving, setDiving] = useState(false);
  const lastPoke = useRef(-Infinity);
  const knockStart = useRef(-Infinity);
  const lookRef = useRef(look);
  lookRef.current = look;

  useImperativeHandle(
    ref,
    () => ({
      dive: () => { knockStart.current = -Infinity; setDiving(true); },
      poke: () => {
        const now = performance.now();
        if (now - lastPoke.current < 550) {
          knockStart.current = -Infinity;
          setDiving(true);
          lastPoke.current = -Infinity;
        } else {
          lastPoke.current = now;
        }
        animator.current.poke();
      },
      drag: (dx, dy) => {
        knockStart.current = -Infinity;
        setDiving(false);
        lastPoke.current = -Infinity;
        animator.current.drag(dx, dy);
      },
      press: (down) => animator.current.press(down),
      react: (next, seconds) => animator.current.react(next, seconds),
      knock: () => { setDiving(false); knockStart.current = performance.now(); },
      wake: () => animator.current.wake(),
    }),
    [],
  );

  useEffect(() => {
    animator.current.base = mood;
    knockStart.current = mood === "alert" ? performance.now() : -Infinity;
    if (mood === "alert") setDiving(false);
  }, [mood]);

  useEffect(() => {
    const element = surface.current;
    if (!element) return;
    const motion = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
    const syncMotion = () => { animator.current.reduced = motion?.matches ?? false; };
    syncMotion();
    motion?.addEventListener("change", syncMotion);
    const mantle = element.querySelector(".manta-mantle");
    let elapsed = 2;
    let nextStroke = 3;
    const waveRing = element.querySelector(".manta-glass-wave");
    let wasKnocking = false;
    let previousPath = "";
    let frame = 0;
    let last = performance.now();

    const loop = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;

      const pose = animator.current.step(dt, lookRef.current?.current ?? { x: 0, y: 0 });
      const state = animator.current.mood;
      element.dataset.mood = state;
      elapsed += Math.min(dt, .05);
      if (elapsed >= nextStroke) {
        elapsed = 0;
        nextStroke = state === "working" ? 2.2 : state === "sleepy" ? 8 : 5;
      }
      const wave = (delay: number) => {
        const phase = (elapsed - delay) / .9;
        if (animator.current.reduced || phase <= 0 || phase >= 1) return 0;
        return Math.sin(phase * Math.PI * 2) * Math.sin(phase * Math.PI) ** 2;
      };
      const { x, y } = pose.drift;
      const cheek = pose.nuzzle;
      const age = (now - knockStart.current) / 1000;
      const depth = animator.current.reduced ? 0 : knockDepth(age);
      const contact = Math.max(0, (depth - .55) / .45);
      const advancing = Math.max(0, depth);
      if (age <= 2.05 || wasKnocking) {
        const pulse = glassWave(age);
        waveRing?.setAttribute("r", String(pulse.radius));
        element.style.setProperty("--knock-wave", String(animator.current.reduced ? 0 : pulse.opacity));
        element.style.setProperty("--knock-contact", String(contact));
        element.style.setProperty("--knock-scale", String(1 + depth * .27));
        element.style.setProperty("--knock-tuck", String(1 - advancing * .40));
        element.style.setProperty("--knock-face", String(1 + advancing * .24));
        element.style.setProperty("--knock-depth-y", `${depth * 6}px`);
      }
      wasKnocking = age <= 2.05;
      const path = mantlePath(wave(0) * 11 + y * 8 - advancing * 14, wave(.14) * 30 + y * 25 - advancing * 25, x * 24 + cheek * 15, advancing * 14);
      if (path !== previousPath) {
        mantle?.setAttribute("d", path);
        previousPath = path;
      }
      element.style.setProperty("--sweep", `${wave(.28) * 22 + x * 40 - y * 12 - cheek * 30}deg`);
      element.style.setProperty("--bank", `${animator.current.reduced ? 0 : pose.look.x * .08 - x * .25 + pose.tilt * .45 - cheek * .28}rad`);
      element.style.setProperty("--glide", `${wave(.18) * -4 + y * 4 - Math.abs(cheek) * 7}px`);
      element.style.setProperty("--nestle", `${cheek * 10}px`);
      element.style.setProperty("--reflection", `${x * 5 + wave(.1) * 2}px`);
      element.style.setProperty("--eye-x", `${pose.look.x * 2.8}px`);
      element.style.setProperty("--eye-y", `${-pose.look.y * 2}px`);
      element.style.setProperty("--lid", String(Math.max(.15, pose.blink * pose.face.eyeOpen * (1 - contact * .7))));
    };
    let lastDisplayFrame = last;
    const paint = (now: number) => {
      lastDisplayFrame = now;
      // Dozing, it only breathes: a third of the frames show the same. Any touch wakes it, and it
      // is back at the full rate on the next frame.
      if (animator.current.mood === "sleepy" && now - last < DOZE_FRAME_MS && (now - knockStart.current) / 1000 > 2.05) {
        frame = requestAnimationFrame(paint);
        return;
      }
      loop(Math.max(now, last));
      frame = requestAnimationFrame(paint);
    };
    frame = requestAnimationFrame(paint);

    // WebKit can suspend its display link while a floating view is still visible.
    let timer = 0;
    const checkDisplay = () => {
      const now = performance.now();
      const stalled = !document.hidden && now - lastDisplayFrame > 150;
      if (stalled) loop(now);
      timer = window.setTimeout(checkDisplay, stalled ? 33 : 200);
    };
    timer = window.setTimeout(checkDisplay, 200);
    return () => {
      window.clearTimeout(timer);
      cancelAnimationFrame(frame);
      motion?.removeEventListener("change", syncMotion);

    };
  }, []);

  return (
    <div className="manta" data-attention={mood === "alert" || undefined} data-diving={diving || undefined} ref={surface}
      onAnimationEnd={(event) => {
        if (event.animationName === "manta-pool") setDiving(false);
      }} role={label ? "img" : undefined} aria-label={label} style={{ width: size, height: size }}>
      <Manta color={color} finish={finish} markings={markings} />
    </div>
  );
}
