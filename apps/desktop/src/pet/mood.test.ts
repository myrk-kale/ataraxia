import { describe, expect, it } from "vitest";
import { Animator, FACES, reactionTo, SERIES_GAP, SLEEP_AFTER } from "./mood";

const still = { x: 0, y: 0 };
function run(animator: Animator, seconds: number) {
  let pose = animator.step(0, still);
  for (let t = 0; t < seconds; t += 1 / 60) pose = animator.step(1 / 60, still);
  return pose;
}

describe("how a click is answered", () => {
  it("is a small story: surprise, laughter, love, dizziness, then enough", () => {
    expect([1, 2, 3, 4, 7].map((n) => reactionTo(n).mood)).toEqual(["surprised", "happy", "love", "dizzy", "annoyed"]);
  });

  it("goes on with the series while the clicks are close, and starts over once they are not", () => {
    const animator = new Animator();
    animator.poke();
    run(animator, 0.3);
    animator.poke();
    expect(animator.mood).toBe("happy");
    run(animator, SERIES_GAP + 0.5);
    animator.poke();
    expect(animator.mood).toBe("surprised");
  });
});

describe("the body", () => {
  it("settles on the face of its mood, and goes back to what it felt after a touch", () => {
    const animator = new Animator();
    animator.base = "alert";
    const alert = run(animator, 2);
    expect(alert.face.tint).toBeCloseTo(FACES.alert.tint, 1);
    animator.react("love", 0.5);
    expect(run(animator, 0.2).face.love).toBeGreaterThan(0.2);
    run(animator, 2);
    expect(animator.mood).toBe("alert");
  });

  it("dozes off after a long quiet when nothing is asked, but never while something waits", () => {
    const resting = new Animator();
    run(resting, SLEEP_AFTER + 1);
    expect(resting.mood).toBe("sleepy");
    resting.wake();
    expect(resting.mood).toBe("rest");
    const waiting = new Animator();
    waiting.base = "alert";
    run(waiting, SLEEP_AFTER + 1);
    expect(waiting.mood).toBe("alert");
  });

  it("hops when poked, and comes back down", () => {
    const animator = new Animator();
    animator.poke();
    let top = 0;
    for (let i = 0; i < 90; i += 1) top = Math.max(top, animator.step(1 / 60, still).lift);
    expect(top).toBeGreaterThan(0.05);
    expect(run(animator, 3).lift).toBeLessThan(0.01);
  });

  it("stays still with reduced motion, and keeps its face", () => {
    const animator = new Animator();
    animator.reduced = true;
    animator.poke();
    const pose = run(animator, 0.3);
    expect(pose.lift).toBeCloseTo(0, 5);
    expect(pose.tilt).toBeCloseTo(0, 5);
    expect(pose.face.eyeOpen).toBeGreaterThan(1);
  });

  it("looks where it is told, and glances about while agents work", () => {
    const animator = new Animator();
    expect(run(animator, 1).look.x).toBeCloseTo(0, 5);
    let toward = 0;
    for (let i = 0; i < 60; i += 1) toward = animator.step(1 / 60, { x: 1, y: 0 }).look.x;
    expect(toward).toBeGreaterThan(0.9);
    animator.base = "working";
    const seen = new Set<number>();
    for (let i = 0; i < 300; i += 1) seen.add(Math.round(animator.step(1 / 30, { x: 1, y: 0 }).look.x * 4));
    expect(seen.size).toBeGreaterThan(2);
  });
});
