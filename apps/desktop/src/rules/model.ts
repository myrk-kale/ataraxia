import type { ContextUsage } from "../lib/agent";
import type { ProviderUsage, UsageWindowKind } from "../lib/usage";
import type { SessionStatus } from "../lib/workspace";
import { viewWindow } from "../chat/usageView";

export type Operator = ">=" | ">" | "<=" | "<" | "==";
export type Join = "and" | "or";
/** Which chats a rule watches: the one on screen, the ones whose agent is working, or all. */
export type Target = "open" | "working" | "all";

export type Condition = { id: string; kind: string; op: Operator; value: number };

/** `now`: the message stops the running turn and goes ahead of the queue instead of waiting in it. */
export type Action =
  | { type: "prompt"; text: string; now?: boolean }
  | { type: "skill"; name: string; args: string; now?: boolean }
  | { type: "mcp"; server: string; tool: string; args: string; now?: boolean }
  | { type: "shell"; command: string }
  | { type: "handoff" };

export type Rule = {
  id: string;
  name: string;
  enabled: boolean;
  target: Target;
  join: Join;
  conditions: Condition[];
  actions: Action[];
  /** Milliseconds since the epoch of the last save; a rule saved after the app opened may fire on the spot. */
  updatedAt: number;
};

/** What a chat looks like to a rule at one moment: everything a condition can read. */
export type Snapshot = {
  /** Unix seconds. */
  now: number;
  /** Minutes since local midnight. */
  minuteOfDay: number;
  /** The limits of the chat's provider and profile, as last reported. */
  usage: ProviderUsage | null;
  context: ContextUsage | null;
  queueCount: number | null;
  status: SessionStatus | null;
  /** Unix seconds when the agent last started or stopped working, as this app saw it. */
  busyChangedAt: number | null;
};

export type Unit = "%" | "tokens" | "messages" | "min" | "time";

export type ConditionKind = {
  id: string;
  label: string;
  unit: Unit;
  /** The number to compare, or `null` when the data is not known (yet). */
  read: (snapshot: Snapshot) => number | null;
};

function usagePercent(snapshot: Snapshot, kind: UsageWindowKind): number | null {
  const window = snapshot.usage?.windows.find((item) => item.kind === kind);
  return window ? viewWindow(window, snapshot.now).percent : null;
}

export function isBusy(status: SessionStatus | null): boolean {
  return status === "working" || status === "waiting-permission";
}

function minutesSince(snapshot: Snapshot, busy: boolean): number | null {
  if (snapshot.status === null || isBusy(snapshot.status) !== busy) {
    return 0;
  }
  return snapshot.busyChangedAt === null ? null : Math.max(0, Math.floor((snapshot.now - snapshot.busyChangedAt) / 60));
}

/** Every condition a rule can use. A new one is one more entry; the editor and the checks follow. */
export const CONDITION_KINDS: readonly ConditionKind[] = [
  { id: "usage.five_hour", label: "5-hour usage limit", unit: "%", read: (s) => usagePercent(s, "five_hour") },
  { id: "usage.weekly", label: "Weekly usage limit", unit: "%", read: (s) => usagePercent(s, "weekly") },
  {
    id: "context.percent",
    label: "Conversation context used",
    unit: "%",
    read: (s) => (s.context && s.context.size > 0 ? Math.min(100, Math.round((s.context.used / s.context.size) * 100)) : null),
  },
  { id: "context.tokens", label: "Conversation context tokens", unit: "tokens", read: (s) => s.context?.used ?? null },
  { id: "queue.count", label: "Queued messages", unit: "messages", read: (s) => s.queueCount },
  { id: "agent.working_for", label: "Agent working for", unit: "min", read: (s) => minutesSince(s, true) },
  { id: "agent.idle_for", label: "Agent idle for", unit: "min", read: (s) => minutesSince(s, false) },
  { id: "time.of_day", label: "Time of day", unit: "time", read: (s) => s.minuteOfDay },
];

const KINDS = new Map(CONDITION_KINDS.map((kind) => [kind.id, kind]));

export function conditionKind(id: string): ConditionKind | null {
  return KINDS.get(id) ?? null;
}

export const OPERATORS: readonly { id: Operator; label: string; symbol: string }[] = [
  { id: ">=", label: "is at least", symbol: "≥" },
  { id: ">", label: "is more than", symbol: ">" },
  { id: "<=", label: "is at most", symbol: "≤" },
  { id: "<", label: "is less than", symbol: "<" },
  { id: "==", label: "is exactly", symbol: "=" },
];

function compare(left: number, op: Operator, right: number): boolean {
  switch (op) {
    case ">=":
      return left >= right;
    case ">":
      return left > right;
    case "<=":
      return left <= right;
    case "<":
      return left < right;
    case "==":
      return left === right;
  }
}

/** `true`/`false`, or `null` when the data the condition needs is not known. */
export function checkCondition(condition: Condition, snapshot: Snapshot): boolean | null {
  const value = conditionKind(condition.kind)?.read(snapshot) ?? null;
  return value === null ? null : compare(value, condition.op, condition.value);
}

/**
 * Whether a rule holds. Unknown data does not decide it either way unless the rest settles it
 * (a false condition makes an AND false; a true one makes an OR true), so a limit that has not
 * been reported yet never looks like a limit that is fine.
 */
export function evaluateRule(rule: Pick<Rule, "join" | "conditions">, snapshot: Snapshot): boolean | null {
  if (rule.conditions.length === 0) {
    return null;
  }
  const results = rule.conditions.map((condition) => checkCondition(condition, snapshot));
  const decisive = rule.join === "and" ? false : true;
  if (results.includes(decisive)) {
    return decisive;
  }
  return results.includes(null) ? null : !decisive;
}

/** What one (rule, chat) pair remembers between looks. */
export type EdgeState = { met: boolean; firedAt: number | null };

/** A rule that fired may not fire again for the same chat within this many seconds. */
export const COOLDOWN_SECONDS = 60;

/**
 * Fires once when a rule goes from not holding to holding, then waits for it to stop holding
 * before it can fire again. The first look only records where things stand, unless `fireOnFirst`
 * (a rule just saved, whose conditions already hold, is allowed to act once). An unknown result
 * changes nothing. The cooldown swallows a crossing that comes too soon after a firing instead of
 * delaying it, so a value that flickers around its threshold cannot make the rule loop.
 */
export function advance(
  previous: EdgeState | undefined,
  result: boolean | null,
  now: number,
  fireOnFirst = false,
): { state: EdgeState | undefined; fire: boolean } {
  if (result === null) {
    return { state: previous, fire: false };
  }
  if (!previous) {
    return { state: { met: result, firedAt: result && fireOnFirst ? now : null }, fire: result && fireOnFirst };
  }
  if (!result) {
    return { state: { ...previous, met: false }, fire: false };
  }
  if (previous.met) {
    return { state: previous, fire: false };
  }
  const cooled = previous.firedAt === null || now - previous.firedAt >= COOLDOWN_SECONDS;
  return { state: { met: true, firedAt: cooled ? now : previous.firedAt }, fire: cooled };
}

export function watches(target: Target, chat: { id: string; status: SessionStatus | null }, openId: string | null): boolean {
  if (target === "all") {
    return true;
  }
  return target === "open" ? chat.id === openId : isBusy(chat.status);
}

export function formatValue(unit: Unit, value: number): string {
  switch (unit) {
    case "%":
      return `${value}%`;
    case "tokens":
      return value.toLocaleString("en-US");
    case "messages":
      return String(value);
    case "min":
      return `${value} min`;
    case "time":
      return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
  }
}

export function describeCondition(condition: Condition): string {
  const kind = conditionKind(condition.kind);
  if (!kind) {
    return condition.kind;
  }
  const symbol = OPERATORS.find((item) => item.id === condition.op)?.symbol ?? condition.op;
  return `${kind.label} ${symbol} ${formatValue(kind.unit, condition.value)}`;
}

export const ACTION_TYPES: readonly { type: Action["type"]; label: string }[] = [
  { type: "prompt", label: "Send a message to the chat" },
  { type: "skill", label: "Run a skill" },
  { type: "mcp", label: "Call an MCP tool" },
  { type: "shell", label: "Run a shell command" },
  { type: "handoff", label: "Stop all work and write a handoff" },
];

export function sendsNow(action: Action): boolean {
  return "now" in action && action.now === true;
}

export function describeAction(action: Action): string {
  const now = sendsNow(action) ? " now" : "";
  switch (action.type) {
    case "prompt":
      return `Send “${action.text}”${now}`;
    case "skill":
      return `Run skill /${action.name}${action.args ? ` ${action.args}` : ""}${now}`;
    case "mcp":
      return `Ask the agent${now} to call ${action.server}: ${action.tool}`;
    case "shell":
      return `Run \`${action.command}\``;
    case "handoff":
      return "Stop every running chat and write a handoff";
  }
}

/** The message that makes the agent call an MCP tool through its own connection to the server. */
export function mcpPrompt(action: Extract<Action, { type: "mcp" }>): string {
  const args = action.args.trim();
  return `Call the "${action.tool}" tool of the "${action.server}" MCP server${
    args ? ` with these arguments: ${args}` : " with no arguments"
  }. Report the result in a line or two.`;
}

/** What is missing from an action to run, or `null` when it can. */
export function actionProblem(action: Action): string | null {
  switch (action.type) {
    case "prompt":
      return action.text.trim() ? null : "Write the message to send.";
    case "skill":
      return action.name.trim() ? null : "Choose the skill to run.";
    case "mcp":
      return action.server.trim() && action.tool.trim() ? null : "Name the MCP server and its tool.";
    case "shell":
      return action.command.trim() ? null : "Write the command to run.";
    case "handoff":
      return null;
  }
}

/** What is wrong with a rule that stops it from being saved, or `null`. */
export function ruleProblem(rule: Rule): string | null {
  if (rule.conditions.length === 0) {
    return "Add at least one condition.";
  }
  for (const condition of rule.conditions) {
    const kind = conditionKind(condition.kind);
    if (!kind || !Number.isFinite(condition.value)) {
      return "Every condition needs a number.";
    }
    if (kind.unit === "%" && (condition.value < 0 || condition.value > 100)) {
      return `${kind.label} is a percentage, from 0 to 100.`;
    }
    if (condition.value < 0) {
      return `${kind.label} cannot be negative.`;
    }
  }
  if (rule.actions.length === 0) {
    return "Add at least one action.";
  }
  return rule.actions.map(actionProblem).find((problem) => problem !== null) ?? null;
}

let counter = 0;
export function newId(): string {
  counter += 1;
  return `${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function blankCondition(): Condition {
  return { id: newId(), kind: "usage.five_hour", op: ">=", value: 90 };
}

export function blankAction(type: Action["type"] = "prompt"): Action {
  switch (type) {
    case "prompt":
      return { type, text: "" };
    case "skill":
      return { type, name: "", args: "" };
    case "mcp":
      return { type, server: "", tool: "", args: "" };
    case "shell":
      return { type, command: "" };
    case "handoff":
      return { type };
  }
}

export function blankRule(): Rule {
  return {
    id: newId(),
    name: "",
    enabled: true,
    target: "open",
    join: "and",
    conditions: [blankCondition()],
    actions: [blankAction()],
    updatedAt: Date.now(),
  };
}

/** The rule's name, or a line made from what it does when it has none. */
export function ruleTitle(rule: Rule): string {
  return rule.name.trim() || rule.conditions.map(describeCondition).join(rule.join === "and" ? " and " : " or ") || "Untitled rule";
}

/** What the backend holds, read defensively: an entry that is not a rule is left out. */
export function parseRules(raw: unknown): Rule[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.flatMap((item): Rule[] => {
    if (typeof item !== "object" || item === null) {
      return [];
    }
    const rule = item as Partial<Rule>;
    if (typeof rule.id !== "string" || !Array.isArray(rule.conditions) || !Array.isArray(rule.actions)) {
      return [];
    }
    return [
      {
        id: rule.id,
        name: typeof rule.name === "string" ? rule.name : "",
        enabled: rule.enabled === true,
        target: rule.target === "working" || rule.target === "all" ? rule.target : "open",
        join: rule.join === "or" ? "or" : "and",
        conditions: rule.conditions,
        actions: rule.actions,
        updatedAt: typeof rule.updatedAt === "number" ? rule.updatedAt : 0,
      },
    ];
  });
}
