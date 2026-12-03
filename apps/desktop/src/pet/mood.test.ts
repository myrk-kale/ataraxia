import { describe, expect, it } from "vitest";
import { Animator, FACES, SLEEP_AFTER } from "./mood";

const still = { x: 0, y: 0 };
function run(animator: Animator, seconds: number) {
  let pose = animator.step(0, still);
  for (let t = 0; t < seconds; t += 1 / 60) pose = animator.step(1 / 60, still);
  return pose;
}

describe("petting", () => {
  it("leans into the hand with closed eyes, then relaxes", () => {
    const animator = new Animator();
    for (let i = 0; i < 60; i++) animator.step(1 / 60, { x: 1, y: 0 });
    animator.poke();
    const pose = run(animator, .65);
    expect(animator.mood).toBe("love");
    expect(pose.nuzzle).toBeGreaterThan(.6);
    expect(pose.lift).toBe(0);
    expect(run(animator, 2).nuzzle).toBe(0);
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

  it("stays still with reduced motion, and keeps its face", () => {
    const animator = new Animator();
    animator.reduced = true;
    animator.poke();
    const pose = run(animator, 0.3);
    expect(pose.lift).toBeCloseTo(0, 5);
    expect(pose.tilt).toBeCloseTo(0, 5);
    expect(pose.nuzzle).toBe(0);
    expect(pose.face.love).toBeGreaterThan(.8);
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

describe("movement of the floating window", () => {
  it("trails a diagonal drag, then settles when movement stops", () => {
    const swimmer = new Animator();
    swimmer.drag(60, -40);
    const look = { x: 0, y: 0 };
    const first = swimmer.step(.03, look);
    expect(swimmer.mood).toBe("carried");
    expect(first.drift.x).toBeLessThan(-.2);
    expect(first.drift.y).toBeGreaterThan(.15);
    for (let i = 0; i < 120; i++) swimmer.step(1 / 60, look);
    const settled = swimmer.step(.01, look);
    expect(settled.drift.x).toBeCloseTo(0);
    expect(settled.drift.y).toBeCloseTo(0);
  });

  it("keeps the carried expression with reduced motion", () => {
    const swimmer = new Animator();
    swimmer.reduced = true;
    swimmer.drag(100, 100);
    const pose = swimmer.step(.03, { x: 0, y: 0 });
    expect(swimmer.mood).toBe("carried");
    expect(Math.hypot(pose.drift.x, pose.drift.y)).toBe(0);
  });
});
