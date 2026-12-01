import { describe, expect, it } from "vitest";
import {
  advance,
  actionProblem,
  blankRule,
  checkCondition,
  COOLDOWN_SECONDS,
  describeAction,
  describeCondition,
  evaluateRule,
  formatValue,
  mcpPrompt,
  parseRules,
  ruleProblem,
  watches,
  type Condition,
  type Snapshot,
} from "./model";

const NOW = 1_000_000;

function snapshot(patch: Partial<Snapshot> = {}): Snapshot {
  return {
    now: NOW,
    minuteOfDay: 9 * 60,
    usage: {
      provider: "claude",
      profile: null,
      plan: null,
      updatedAt: NOW - 10,
      windows: [
        { kind: "five_hour", usedPercent: 92, resetsAt: NOW + 3600 },
        { kind: "weekly", usedPercent: 40, resetsAt: NOW + 86_400 },
      ],
    },
    context: { used: 150_000, size: 200_000 },
    queueCount: 2,
    status: "working",
    busyChangedAt: NOW - 25 * 60,
    ...patch,
  };
}

const cond = (kind: string, op: Condition["op"], value: number): Condition => ({ id: kind, kind, op, value });

describe("conditions", () => {
  it("read the usage windows, the context, the queue and the clock", () => {
    const now = snapshot();
    expect(checkCondition(cond("usage.five_hour", ">=", 90), now)).toBe(true);
    expect(checkCondition(cond("usage.weekly", ">=", 90), now)).toBe(false);
    expect(checkCondition(cond("context.percent", ">=", 75), now)).toBe(true);
    expect(checkCondition(cond("context.tokens", ">", 150_000), now)).toBe(false);
    expect(checkCondition(cond("queue.count", "==", 2), now)).toBe(true);
    expect(checkCondition(cond("agent.working_for", ">=", 20), now)).toBe(true);
    expect(checkCondition(cond("agent.idle_for", ">=", 1), now)).toBe(false);
    expect(checkCondition(cond("time.of_day", "<", 12 * 60), now)).toBe(true);
  });

  it("count a window that already reset as unused", () => {
    const now = snapshot({
      usage: { provider: "claude", profile: null, plan: null, updatedAt: 0, windows: [{ kind: "five_hour", usedPercent: 99, resetsAt: NOW - 1 }] },
    });
    expect(checkCondition(cond("usage.five_hour", ">=", 90), now)).toBe(false);
  });

  it("are unknown when the data was never reported", () => {
    const none = snapshot({ usage: null, context: null, queueCount: null, busyChangedAt: null });
    expect(checkCondition(cond("usage.five_hour", ">=", 90), none)).toBeNull();
    expect(checkCondition(cond("context.percent", ">=", 75), none)).toBeNull();
    expect(checkCondition(cond("queue.count", ">=", 1), none)).toBeNull();
    expect(checkCondition(cond("agent.working_for", ">=", 1), none)).toBeNull();
    expect(checkCondition(cond("no.such.thing", ">=", 1), none)).toBeNull();
  });

  it("measure how long the agent has been idle, and say zero while it works", () => {
    const idle = snapshot({ status: "idle", busyChangedAt: NOW - 10 * 60 });
    expect(checkCondition(cond("agent.idle_for", ">=", 10), idle)).toBe(true);
    expect(checkCondition(cond("agent.working_for", ">", 0), idle)).toBe(false);
  });
});

describe("evaluateRule", () => {
  const hot = cond("usage.five_hour", ">=", 90);
  const cold = cond("usage.weekly", ">=", 90);
  const unknown = cond("no.such.thing", ">=", 1);

  it("needs every condition for AND and one for OR", () => {
    expect(evaluateRule({ join: "and", conditions: [hot, cold] }, snapshot())).toBe(false);
    expect(evaluateRule({ join: "or", conditions: [hot, cold] }, snapshot())).toBe(true);
    expect(evaluateRule({ join: "and", conditions: [hot, hot] }, snapshot())).toBe(true);
  });

  it("lets unknown data decide only when the rest does not", () => {
    expect(evaluateRule({ join: "and", conditions: [hot, unknown] }, snapshot())).toBeNull();
    expect(evaluateRule({ join: "and", conditions: [cold, unknown] }, snapshot())).toBe(false);
    expect(evaluateRule({ join: "or", conditions: [hot, unknown] }, snapshot())).toBe(true);
    expect(evaluateRule({ join: "or", conditions: [cold, unknown] }, snapshot())).toBeNull();
  });

  it("never holds without conditions", () => {
    expect(evaluateRule({ join: "and", conditions: [] }, snapshot())).toBeNull();
  });
});

describe("advance", () => {
  it("fires when the rule starts to hold and not again while it keeps holding", () => {
    let step = advance(undefined, false, 0);
    step = advance(step.state, true, 10);
    expect(step.fire).toBe(true);
    step = advance(step.state, true, 20);
    expect(step.fire).toBe(false);
    step = advance(step.state, true, 9999);
    expect(step.fire).toBe(false);
  });

  it("is armed again once the rule stops holding", () => {
    let step = advance(undefined, false, 0);
    step = advance(step.state, true, 10);
    step = advance(step.state, false, 20);
    step = advance(step.state, true, 10 + COOLDOWN_SECONDS);
    expect(step.fire).toBe(true);
  });

  it("swallows a crossing that comes inside the cooldown and does not fire it later", () => {
    let step = advance(undefined, false, 0);
    step = advance(step.state, true, 10);
    step = advance(step.state, false, 11);
    step = advance(step.state, true, 12);
    expect(step.fire).toBe(false);
    step = advance(step.state, true, 10_000);
    expect(step.fire).toBe(false);
  });

  it("only records where things stand on the first look, unless the rule is new", () => {
    expect(advance(undefined, true, 5)).toEqual({ state: { met: true, firedAt: null }, fire: false });
    expect(advance(undefined, true, 5, true)).toEqual({ state: { met: true, firedAt: 5 }, fire: true });
    expect(advance(undefined, false, 5, true).fire).toBe(false);
  });

  it("changes nothing on unknown data", () => {
    const held = { met: true, firedAt: 3 };
    expect(advance(held, null, 100)).toEqual({ state: held, fire: false });
    expect(advance(undefined, null, 100)).toEqual({ state: undefined, fire: false });
  });
});

describe("watches", () => {
  const chat = { id: "a", status: "working" as const };
  it("follows the target", () => {
    expect(watches("open", chat, "a")).toBe(true);
    expect(watches("open", chat, "b")).toBe(false);
    expect(watches("working", chat, "b")).toBe(true);
    expect(watches("working", { id: "a", status: "idle" }, "a")).toBe(false);
    expect(watches("all", { id: "a", status: null }, null)).toBe(true);
  });
});

describe("text", () => {
  it("spells conditions and actions so the command is plain to read", () => {
    expect(describeCondition(cond("usage.five_hour", ">=", 90))).toBe("5-hour usage limit ≥ 90%");
    expect(describeCondition(cond("time.of_day", ">=", 22 * 60 + 5))).toBe("Time of day ≥ 22:05");
    expect(describeCondition(cond("context.tokens", ">", 120000))).toBe("Conversation context tokens > 120,000");
    expect(describeAction({ type: "shell", command: "say done" })).toBe("Run `say done`");
    expect(describeAction({ type: "skill", name: "review", args: "" })).toBe("Run skill /review");
    expect(describeAction({ type: "handoff" })).toBe("Stop every running chat and write a handoff");
    expect(actionProblem({ type: "handoff" })).toBeNull();
    expect(formatValue("min", 5)).toBe("5 min");
  });

  it("asks the agent for an MCP tool call in words", () => {
    expect(mcpPrompt({ type: "mcp", server: "linear", tool: "create_issue", args: '{"title":"x"}' })).toBe(
      'Call the "create_issue" tool of the "linear" MCP server with these arguments: {"title":"x"}. Report the result in a line or two.',
    );
    expect(mcpPrompt({ type: "mcp", server: "s", tool: "t", args: " " })).toContain("with no arguments");
  });
});

describe("validation", () => {
  it("names what is missing", () => {
    const rule = blankRule();
    expect(ruleProblem(rule)).toBe("Write the message to send.");
    expect(ruleProblem({ ...rule, actions: [{ type: "prompt", text: "compact" }] })).toBeNull();
    expect(ruleProblem({ ...rule, conditions: [] })).toBe("Add at least one condition.");
    expect(ruleProblem({ ...rule, conditions: [cond("usage.weekly", ">=", 140)], actions: [{ type: "prompt", text: "x" }] })).toMatch(/percentage/);
    expect(ruleProblem({ ...rule, conditions: [cond("queue.count", ">=", Number.NaN)], actions: [{ type: "prompt", text: "x" }] })).toBe(
      "Every condition needs a number.",
    );
    expect(ruleProblem({ ...rule, actions: [] })).toBe("Add at least one action.");
    expect(actionProblem({ type: "mcp", server: "a", tool: "", args: "" })).not.toBeNull();
    expect(actionProblem({ type: "shell", command: "  " })).not.toBeNull();
  });

  it("reads saved rules defensively", () => {
    const [rule] = parseRules([{ id: "r", conditions: [], actions: [] }, null, { id: 3 }, "x"]);
    expect(rule).toMatchObject({ id: "r", name: "", enabled: false, target: "open", join: "and" });
    expect(parseRules([{ id: "r", conditions: [], actions: [], enabled: true, target: "all", join: "or" }])[0]).toMatchObject({
      enabled: true,
      target: "all",
      join: "or",
    });
    expect(parseRules("nope")).toEqual([]);
  });
});
