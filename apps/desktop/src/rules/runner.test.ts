import { describe, expect, it, vi } from "vitest";
import type { ProviderUsage } from "../lib/usage";
import { blankRule, type Rule } from "./model";
import { RulesRunner, type Fired, type RunnerChat, type RunnerDeps } from "./runner";

const chat: RunnerChat = { id: "c1", title: "Fix the build", provider: "claude", profile: null, status: "working" };

function usage(percent: number): ProviderUsage {
  return { provider: "claude", profile: null, plan: null, updatedAt: 0, windows: [{ kind: "five_hour", usedPercent: percent, resetsAt: 10_000_000 }] };
}

function rule(patch: Partial<Rule> = {}): Rule {
  return {
    ...blankRule(),
    id: "r1",
    updatedAt: 0,
    conditions: [{ id: "a", kind: "usage.five_hour", op: ">=", value: 90 }],
    actions: [{ type: "prompt", text: "wrap up" }],
    ...patch,
  };
}

function setup(rules: Rule[], extra: Partial<RunnerDeps> = {}) {
  const clock = { now: 1_000 };
  const fired: Fired[] = [];
  const perform = vi.fn(async () => ({ message: "Message sent" }));
  const deps: RunnerDeps = {
    rules: () => rules,
    chats: () => [chat],
    openId: () => "c1",
    now: () => clock.now,
    minuteOfDay: () => 600,
    startedAt: 500,
    load: async () => ({ context: null, queueCount: 0, status: "working" }),
    perform,
    onFired: (item) => fired.push(item),
    ...extra,
  };
  const runner = new RulesRunner(deps);
  return { runner, clock, fired, perform };
}

/** Lets the one read a chat needs when first watched, and an action, finish. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function start(runner: RulesRunner) {
  runner.evaluate();
  await settle();
}

describe("RulesRunner", () => {
  it("fires once when the limit is crossed and again only after it dropped", async () => {
    const { runner, clock, fired, perform } = setup([rule()]);
    runner.observeUsage([usage(50)]);
    await start(runner);
    expect(perform).not.toHaveBeenCalled();

    runner.observeUsage([usage(95)]);
    runner.evaluate();
    await settle();
    expect(perform).toHaveBeenCalledTimes(1);
    expect(fired[0]).toMatchObject({ ok: true, message: "Message sent" });

    runner.evaluate();
    runner.observeUsage([usage(97)]);
    runner.evaluate();
    await settle();
    expect(perform).toHaveBeenCalledTimes(1);

    runner.observeUsage([usage(10)]);
    runner.evaluate();
    clock.now += 120;
    runner.observeUsage([usage(99)]);
    runner.evaluate();
    await settle();
    expect(perform).toHaveBeenCalledTimes(2);
  });

  it("does not act on what already held when the app opened", async () => {
    const { runner, perform } = setup([rule()]);
    runner.observeUsage([usage(95)]);
    await start(runner);
    runner.evaluate();
    await settle();
    expect(perform).not.toHaveBeenCalled();
  });

  it("lets a rule saved while the app is open act on what already holds", async () => {
    const { runner, perform } = setup([rule({ updatedAt: 900 })]);
    runner.observeUsage([usage(95)]);
    await start(runner);
    expect(perform).toHaveBeenCalledTimes(1);
  });

  it("ignores rules that are off and chats the target does not watch", async () => {
    const off = setup([rule({ enabled: false, updatedAt: 900 })]);
    off.runner.observeUsage([usage(95)]);
    await start(off.runner);
    expect(off.perform).not.toHaveBeenCalled();

    const elsewhere = setup([rule({ updatedAt: 900 })], { openId: () => "other" });
    elsewhere.runner.observeUsage([usage(95)]);
    await start(elsewhere.runner);
    expect(elsewhere.perform).not.toHaveBeenCalled();
  });

  it("follows the context and the queue the app reports, and keeps AND and OR apart", async () => {
    const both = rule({
      updatedAt: 900,
      join: "and",
      conditions: [
        { id: "a", kind: "context.percent", op: ">=", value: 80 },
        { id: "b", kind: "queue.count", op: ">=", value: 1 },
      ],
    });
    const { runner, perform } = setup([both]);
    runner.observeContext("c1", { used: 90, size: 100 });
    await start(runner);
    expect(perform).not.toHaveBeenCalled();
    runner.observeQueue("c1", 2);
    runner.evaluate();
    await settle();
    expect(perform).toHaveBeenCalledTimes(1);
  });

  it("measures how long the agent has worked from what the app saw", async () => {
    const slow = rule({ updatedAt: 900, conditions: [{ id: "a", kind: "agent.working_for", op: ">=", value: 10 }] });
    const { runner, clock, perform } = setup([slow]);
    runner.observeStatus("c1", "working");
    await start(runner);
    expect(perform).not.toHaveBeenCalled();
    clock.now += 11 * 60;
    runner.evaluate();
    await settle();
    expect(perform).toHaveBeenCalledTimes(1);
  });

  it("stops at the first action that fails and says which", async () => {
    const two = rule({
      updatedAt: 900,
      actions: [
        { type: "shell", command: "false" },
        { type: "prompt", text: "never sent" },
      ],
    });
    const perform = vi.fn(async () => {
      throw new Error("exit code 1");
    });
    const { runner, fired } = setup([two], { perform });
    runner.observeUsage([usage(95)]);
    await start(runner);
    expect(perform).toHaveBeenCalledTimes(1);
    expect(fired[0]?.ok).toBe(false);
    expect(fired[0]?.message).toBe("Run `false` failed: exit code 1. The remaining actions were skipped.");
  });

  it("runs several actions in order", async () => {
    const two = rule({
      updatedAt: 900,
      actions: [
        { type: "prompt", text: "one" },
        { type: "shell", command: "say hi" },
      ],
    });
    const order: number[] = [];
    const perform = vi.fn(async (_action, index: number) => {
      order.push(index);
      return { message: `done ${index}`, detail: index === 1 ? "the handoff" : undefined };
    });
    const { runner, fired } = setup([two], { perform });
    runner.observeUsage([usage(95)]);
    await start(runner);
    expect(order).toEqual([0, 1]);
    expect(fired[0]).toMatchObject({ message: "done 0 · done 1", detail: "the handoff" });
  });

  it("waits for a chat's own state before it looks, and survives a read that fails", async () => {
    const { runner, perform } = setup([rule({ updatedAt: 900 })], {
      load: async () => {
        throw new Error("no snapshot");
      },
    });
    runner.observeUsage([usage(95)]);
    runner.evaluate();
    expect(perform).not.toHaveBeenCalled();
    await settle();
    expect(perform).toHaveBeenCalledTimes(1);
  });
});
