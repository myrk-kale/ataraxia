/**
 * How the companion feels, and how that moves its body. Pure maths, no DOM and no GL: the screen
 * only draws the `Pose` that `Animator.step` returns.
 */

export type Mood =
  | "rest" // nothing is asked of the person
  | "alert" // something waits for them
  | "working" // agents are busy: a calm, thoughtful look, never words
  | "happy"
  | "surprised"
  | "love"
  | "annoyed"
  | "dizzy"
  | "sleepy"
  | "carried"; // being dragged

export const MOODS: readonly Mood[] = ["rest", "alert", "working", "happy", "surprised", "love", "annoyed", "dizzy", "sleepy", "carried"];

/** What a face is made of, each from 0 to 1 unless it says otherwise. */
export type Face = {
  /** 0 shut, 1 normal, above 1 wide. */
  eyeOpen: number;
  /** The eyes become arcs, as in a smile. */
  happy: number;
  /** -1 a lid lowered flat and slanted (annoyed), 0 none, 1 slanted the other way (worried). */
  brow: number;
  /** -1 a frown, 1 a smile. */
  mouth: number;
  /** The mouth opens into an O. */
  mouthOpen: number;
  blush: number;
  /** The eyes are spirals. */
  dizzy: number;
  /** The eyes are hearts. */
  love: number;
  /** How far the body leans to the colour of attention (amber). */
  tint: number;
  /** How much the body wobbles by itself. */
  wobble: number;
};

const FACE: Face = { eyeOpen: 1, happy: 0, brow: 0, mouth: 0.35, mouthOpen: 0, blush: 0, dizzy: 0, love: 0, tint: 0, wobble: 0.35 };

export const FACES: Record<Mood, Face> = {
  rest: FACE,
  alert: { ...FACE, eyeOpen: 1.25, mouth: -0.05, mouthOpen: 0.35, tint: 0.55, wobble: 0.6 },
  working: { ...FACE, eyeOpen: 0.85, mouth: 0.1, wobble: 0.5 },
  happy: { ...FACE, happy: 1, mouth: 1, mouthOpen: 0.25, blush: 0.7, wobble: 0.7 },
  surprised: { ...FACE, eyeOpen: 1.4, mouth: 0, mouthOpen: 0.9, wobble: 0.8 },
  love: { ...FACE, love: 1, mouth: 1, blush: 1, wobble: 0.7 },
  annoyed: { ...FACE, eyeOpen: 0.6, brow: -1, mouth: -0.7, wobble: 0.15 },
  dizzy: { ...FACE, dizzy: 1, mouth: -0.2, mouthOpen: 0.2, wobble: 1 },
  sleepy: { ...FACE, eyeOpen: 0.18, mouth: 0.15, wobble: 0.15 },
  carried: { ...FACE, eyeOpen: 1.2, mouth: 0.2, mouthOpen: 0.55, wobble: 0.9 },
};

/** The body: how it is squashed, where it is, how it leans. */
export type Pose = {
  face: Face;
  /** The eyelids, on top of the face: 1 open, 0 shut. */
  blink: number;
  /** Where it looks, from -1 to 1 on each axis. */
  look: { x: number; y: number };
  /** Horizontal and vertical scale of the body. */
  sx: number;
  sy: number;
  /** How far it is lifted, in body radii. */
  lift: number;
  /** A lean, in radians. */
  tilt: number;
};

/** How a click (or a series of them) is answered. */
export type Reaction = { mood: Mood; hold: number; hop: number; squish: number };

/**
 * The answer to the nth click of a series (clicks less than `SERIES_GAP` seconds apart). It is a
 * small story: a poke surprises it, the next makes it laugh, then it is in love, then dizzy, and
 * past that it has had enough.
 */
export const SERIES_GAP = 1.4;
export function reactionTo(clicks: number): Reaction {
  switch (Math.max(1, Math.floor(clicks))) {
    case 1:
      return { mood: "surprised", hold: 1.1, hop: 0.9, squish: 0.35 };
    case 2:
      return { mood: "happy", hold: 1.6, hop: 1.4, squish: 0.2 };
    case 3:
      return { mood: "love", hold: 2.2, hop: 1.1, squish: 0.25 };
    case 4:
    case 5:
      return { mood: "dizzy", hold: 2.4, hop: 0.6, squish: 0.3 };
    default:
      return { mood: "annoyed", hold: 2.2, hop: 0.2, squish: 0.5 };
  }
}

/** Seconds of quiet after which it dozes off, when nothing is asked of the person. */
export const SLEEP_AFTER = 75;

const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** A spring that settles on 0 and can be pushed. */
class Spring {
  value = 0;
  speed = 0;
  constructor(
    private stiffness: number,
    private damping: number,
  ) {}
  push(speed: number) {
    this.speed += speed;
  }
  step(dt: number, target = 0) {
    // Small steps, so a long frame does not blow it up.
    const steps = Math.max(1, Math.ceil(dt / 0.008));
    const h = dt / steps;
    for (let i = 0; i < steps; i += 1) {
      this.speed += ((target - this.value) * this.stiffness - this.speed * this.damping) * h;
      this.value += this.speed * h;
    }
  }
}

export class Animator {
  /** What it feels without anyone touching it: `rest`, `alert` or `working`. */
  base: Mood = "rest";
  /** What it feels for a moment because of a touch, or null. */
  private reacting: { mood: Mood; left: number } | null = null;
  private face: Face = { ...FACES.rest };
  private time = 0;
  private nextBlink = 2.5;
  private blinkAt = -1;
  private quiet = 0;
  private lookNow = { x: 0, y: 0 };
  private clicks = 0;
  private sinceClick = Infinity;
  private bounce = new Spring(170, 9);
  private squash = new Spring(210, 11);
  private lean = new Spring(120, 8);
  private pressed = false;
  reduced = false;

  /** The mood that is showing. */
  get mood(): Mood {
    if (this.reacting) return this.reacting.mood;
    if (this.base === "rest" && this.quiet > SLEEP_AFTER) return "sleepy";
    return this.base;
  }

  /** What it feels for `hold` seconds, then goes back to what it felt. */
  react(mood: Mood, hold: number) {
    this.reacting = { mood, left: hold };
    this.quiet = 0;
  }

  /** A hop and a squash, without any change of mood. */
  jump(hop = 1, squish = 0.3) {
    this.bounce.push(5.2 * hop);
    this.squash.push(-3.2 * squish);
  }

  /** A click on the body. */
  poke() {
    this.clicks = this.sinceClick < SERIES_GAP ? this.clicks + 1 : 1;
    this.sinceClick = 0;
    const answer = reactionTo(this.clicks);
    this.react(answer.mood, answer.hold);
    this.jump(answer.hop, answer.squish);
    this.lean.push((this.clicks % 2 === 0 ? 1 : -1) * 2.2);
  }

  /** The pointer is down on it (a press that is not yet a click): it is pressed flat while held. */
  press(down: boolean) {
    if (down && !this.pressed) this.squash.push(-1.5);
    if (!down && this.pressed) this.squash.push(2.6);
    this.pressed = down;
    this.quiet = 0;
  }

  /** The person did something near it: it is awake. */
  wake() {
    this.quiet = 0;
  }

  step(dt: number, look: { x: number; y: number }): Pose {
    const span = Math.min(dt, 0.05);
    this.time += span;
    this.quiet += span;
    this.sinceClick += span;
    if (this.reacting) {
      this.reacting.left -= span;
      if (this.reacting.left <= 0) this.reacting = null;
    }

    const mood = this.mood;
    const target = FACES[mood];
    const ease = 1 - Math.exp(-span * (mood === "carried" ? 18 : 9));
    for (const key of Object.keys(target) as (keyof Face)[]) {
      this.face[key] = lerp(this.face[key], target[key], ease);
    }

    // Attention hops now and then, so it is seen without being shouted.
    if (mood === "alert" && !this.reduced && Math.floor(this.time / 2.4) !== Math.floor((this.time - span) / 2.4)) {
      this.jump(0.7, 0.2);
    }

    // It looks where the pointer is, a little less than it could, and when it works it glances about.
    const wander = mood === "working" ? { x: Math.sin(this.time * 0.9) * 0.7, y: -0.15 } : mood === "sleepy" ? { x: 0, y: -0.5 } : { x: 0, y: 0 };
    const aim = mood === "working" || mood === "sleepy" ? wander : look;
    this.lookNow.x = lerp(this.lookNow.x, clamp(aim.x, -1, 1), 1 - Math.exp(-span * 7));
    this.lookNow.y = lerp(this.lookNow.y, clamp(aim.y, -1, 1), 1 - Math.exp(-span * 7));

    // The eyelids: a blink every few seconds, and a slow one when it dozes.
    this.nextBlink -= span;
    if (this.nextBlink <= 0 && this.blinkAt < 0) {
      this.blinkAt = 0;
      this.nextBlink = 2.2 + ((Math.sin(this.time * 12.9898) + 1) / 2) * 3.8;
    }
    let blink = 1;
    if (this.blinkAt >= 0) {
      this.blinkAt += span;
      const phase = this.blinkAt / 0.16;
      blink = phase >= 1 ? 1 : Math.abs(phase * 2 - 1);
      if (phase >= 1) this.blinkAt = -1;
    }

    this.bounce.step(span);
    this.squash.step(span, this.pressed ? -0.18 : 0);
    this.lean.step(span);

    const calm = this.reduced ? 0 : 1;
    const breath = Math.sin(this.time * (mood === "working" ? 2.1 : mood === "sleepy" ? 0.8 : 1.3)) * 0.018 * calm;
    const stretch = (mood === "carried" ? 0.1 : 0) + clamp(this.bounce.speed * 0.012, -0.12, 0.12) * calm;
    const squash = this.squash.value * calm + breath;
    return {
      face: this.face,
      blink,
      look: this.lookNow,
      sx: 1 - squash * 0.6 - stretch * 0.5,
      sy: 1 + squash + stretch,
      lift: Math.max(0, this.bounce.value) * 0.28 * calm,
      tilt: this.lean.value * 0.12 * calm,
    };
  }
}
