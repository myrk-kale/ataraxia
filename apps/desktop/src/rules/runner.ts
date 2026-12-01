import type { ContextUsage } from "../lib/agent";
import type { ProviderUsage } from "../lib/usage";
import type { SessionStatus } from "../lib/workspace";
import {
  advance,
  describeAction,
  evaluateRule,
  isBusy,
  ruleTitle,
  watches,
  type Action,
  type EdgeState,
  type Rule,
  type Snapshot,
} from "./model";

/** A chat as the runner needs to know it. */
export type RunnerChat = { id: string; title: string; provider: string; profile: string | null; status: SessionStatus };

/** What an action did: a line about it, and more to read when there is more (a handoff). */
export type Performed = { message: string; detail?: string };

export type Fired = { rule: Rule; chat: RunnerChat; ok: boolean; message: string; detail?: string };

export type RunnerDeps = {
  rules: () => Rule[];
  chats: () => RunnerChat[];
  openId: () => string | null;
  /** Unix seconds. */
  now: () => number;
  minuteOfDay: () => number;
  /** When the app started, in milliseconds: a rule saved after it may act on what already holds. */
  startedAt: number;
  /** What a chat holds right now, read once when a rule first looks at it. */
  load: (chatId: string) => Promise<{ context: ContextUsage | null; queueCount: number; status: SessionStatus | null }>;
  /** Does one action for a chat; rejects when it failed. */
  perform: (action: Action, index: number, rule: Rule, chat: RunnerChat) => Promise<Performed>;
  onFired: (fired: Fired) => void;
};

type Tracked = {
  status: SessionStatus | null;
  busyChangedAt: number | null;
  context: ContextUsage | null;
  queueCount: number | null;
  loaded: boolean;
};

/**
 * Looks at the chats the rules watch and runs a rule's actions when it starts to hold. What a chat
 * looks like comes from what the app reports (`observe*`), so nothing here asks an agent anything.
 */
export class RulesRunner {
  private tracked = new Map<string, Tracked>();
  private usage: ProviderUsage[] = [];
  private edges = new Map<string, EdgeState>();
  private revisions = new Map<string, number>();
  private busy = new Set<string>();
  private loading = new Set<string>();

  constructor(private deps: RunnerDeps) {}

  observeUsage(usage: ProviderUsage[]) {
    for (const report of usage) {
      this.usage = [...this.usage.filter((item) => item.provider !== report.provider || item.profile !== report.profile), report];
    }
  }

  observeStatus(chatId: string, status: SessionStatus) {
    const entry = this.entry(chatId);
    if (entry.status === null || isBusy(entry.status) !== isBusy(status)) {
      entry.busyChangedAt = this.deps.now();
    }
    entry.status = status;
  }

  observeContext(chatId: string, context: ContextUsage) {
    this.entry(chatId).context = context;
  }

  observeQueue(chatId: string, count: number) {
    this.entry(chatId).queueCount = count;
  }

  private entry(chatId: string): Tracked {
    let entry = this.tracked.get(chatId);
    if (!entry) {
      entry = { status: null, busyChangedAt: null, context: null, queueCount: null, loaded: false };
      this.tracked.set(chatId, entry);
    }
    return entry;
  }

  private snapshot(chat: RunnerChat, entry: Tracked): Snapshot {
    const now = this.deps.now();
    return {
      now,
      minuteOfDay: this.deps.minuteOfDay(),
      usage: this.usage.find((item) => item.provider === chat.provider && item.profile === chat.profile) ?? null,
      context: entry.context,
      queueCount: entry.queueCount,
      status: entry.status,
      busyChangedAt: entry.busyChangedAt,
    };
  }

  /** Looks at every watched chat once. Safe to call as often as something changes. */
  evaluate() {
    const chats = this.deps.chats();
    const rules = this.deps.rules().filter((rule) => rule.enabled);
    const live = new Set(rules.map((rule) => rule.id));
    const openId = this.deps.openId();

    for (const rule of this.deps.rules()) {
      if (this.revisions.get(rule.id) !== rule.updatedAt) {
        this.revisions.set(rule.id, rule.updatedAt);
        this.forget(rule.id);
      }
    }
    for (const key of [...this.edges.keys()]) {
      if (!live.has(key.split("|")[0]!)) {
        this.edges.delete(key);
      }
    }

    for (const chat of chats) {
      const entry = this.entry(chat.id);
      if (entry.status === null) {
        this.observeStatus(chat.id, chat.status);
      }
      const watching = rules.filter((rule) => watches(rule.target, { id: chat.id, status: entry.status }, openId));
      for (const rule of rules) {
        if (!watching.includes(rule)) {
          this.edges.delete(`${rule.id}|${chat.id}`);
        }
      }
      if (watching.length === 0) {
        continue;
      }
      if (!entry.loaded) {
        this.fill(chat.id, entry);
        continue;
      }
      for (const rule of watching) {
        this.look(rule, chat, entry);
      }
    }
  }

  private forget(ruleId: string) {
    for (const key of [...this.edges.keys()]) {
      if (key.startsWith(`${ruleId}|`)) {
        this.edges.delete(key);
      }
    }
  }

  private fill(chatId: string, entry: Tracked) {
    if (this.loading.has(chatId)) {
      return;
    }
    this.loading.add(chatId);
    this.deps
      .load(chatId)
      .then((held) => {
        // Whatever an event brought while this was loading is newer.
        entry.context ??= held.context;
        entry.queueCount ??= held.queueCount;
        entry.loaded = true;
      })
      .catch(() => {
        // What cannot be read stays unknown; a rule that needs it does not decide.
        entry.loaded = true;
      })
      .finally(() => {
        this.loading.delete(chatId);
        this.evaluate();
      });
  }

  private look(rule: Rule, chat: RunnerChat, entry: Tracked) {
    const key = `${rule.id}|${chat.id}`;
    const snapshot = this.snapshot(chat, entry);
    const fresh = rule.updatedAt > this.deps.startedAt;
    const { state, fire } = advance(this.edges.get(key), evaluateRule(rule, snapshot), snapshot.now, fresh);
    if (state) {
      this.edges.set(key, state);
    }
    if (fire && !this.busy.has(key)) {
      this.busy.add(key);
      void this.run(rule, chat).finally(() => this.busy.delete(key));
    }
  }

  /** Runs the actions one after another; the first that fails stops the rest. */
  private async run(rule: Rule, chat: RunnerChat) {
    const done: Performed[] = [];
    for (const [index, action] of rule.actions.entries()) {
      try {
        done.push(await this.deps.perform(action, index, rule, chat));
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        this.deps.onFired({
          rule,
          chat,
          ok: false,
          message: `${describeAction(action)} failed: ${reason}${rule.actions.length > index + 1 ? ". The remaining actions were skipped." : ""}`,
        });
        return;
      }
    }
    const details = done.flatMap((item) => (item.detail ? [item.detail] : []));
    this.deps.onFired({
      rule,
      chat,
      ok: true,
      message: done.map((item) => item.message).join(" · "),
      ...(details.length > 0 ? { detail: details.join("\n\n") } : {}),
    });
  }
}

export function firedLine(fired: Fired): string {
  return `${ruleTitle(fired.rule)} · ${fired.chat.title}: ${fired.message}`;
}
