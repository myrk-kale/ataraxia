import { X, Zap } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  agentEnqueue,
  agentGetSnapshot,
  agentListComposerResources,
  agentQueue,
  listenAgentEvents,
} from "../lib/agent";
import { listenInsightEvents } from "../lib/insights";
import { rulesRunCommand } from "../lib/rules";
import { agentUsage } from "../lib/usage";
import type { ChatSession } from "../lib/workspace";
import { expandSkillMention } from "../chat/pickerChoices";
import { stopAllAndHandoff } from "../lib/handoff";
import { mcpPrompt, ruleTitle, sendsNow, type Action, type Rule } from "./model";
import { firedLine, RulesRunner, type Fired, type Performed, type RunnerChat } from "./runner";
import { loadRules, logRuleRun, rulesSnapshot, useRules } from "./store";

const TICK_MS = 15_000;

/** Several chats can fire a stop in one look; they share the one stop. */
const STOP_SHARED_MS = 10_000;
let lastStop: { at: number; done: Promise<Performed> } | null = null;

function stopEverything(chats: readonly ChatSession[], rule: Rule): Promise<Performed> {
  if (lastStop && Date.now() - lastStop.at < STOP_SHARED_MS) {
    return lastStop.done;
  }
  const done = stopAllAndHandoff(chats, `the rule “${ruleTitle(rule)}” fired.`).then((stopped): Performed => ({
    message:
      stopped.length === 0
        ? "Nothing was running"
        : `Stopped ${stopped.map((item) => item.title).join(", ")}; their queues are held`,
    detail: stopped.map((item) => item.handoff).join("\n\n---\n\n") || undefined,
  }));
  lastStop = { at: Date.now(), done };
  return done;
}

/** What one action does for one chat. It rejects when it could not. */
async function perform(action: Action, index: number, rule: Rule, chatId: string, chats: readonly ChatSession[]): Promise<Performed> {
  const ruleId = rule.id;
  // Only the first message of a firing interrupts: a second would stop the turn the first began.
  const now = sendsNow(action) && !rule.actions.slice(0, index).some(sendsNow);
  switch (action.type) {
    case "prompt":
      await agentEnqueue(chatId, action.text, [], now);
      return { message: "Message sent" };
    case "skill": {
      const resources = await agentListComposerResources(chatId).catch(() => []);
      await agentEnqueue(chatId, expandSkillMention(`/${action.name} ${action.args}`.trim(), resources), [], now);
      return { message: `Skill /${action.name} asked` };
    }
    case "mcp":
      await agentEnqueue(chatId, mcpPrompt(action), [], now);
      return { message: `${action.server}: ${action.tool} asked of the agent` };
    case "shell": {
      const outcome = await rulesRunCommand(ruleId, index, chatId);
      if (!outcome.ok) {
        throw new Error(`exit code ${outcome.exit_code ?? "?"}${outcome.output ? `: ${outcome.output}` : ""}`);
      }
      return { message: outcome.output ? `Command done: ${outcome.output}` : "Command done" };
    }
    case "handoff":
      return stopEverything(chats.filter((chat) => (chat.kind ?? "chat") === "chat"), rule);
  }
}

/**
 * Keeps the automation rules going for as long as the app is open: it follows what the agents
 * report, looks at the rules when something changes (and every few seconds, for the clock), and
 * tells the person when one fired.
 */
export function RulesRuntime({ chats, openId }: { chats: readonly ChatSession[]; openId: string | null }) {
  const { rules } = useRules();
  const [notice, setNotice] = useState<Fired | null>(null);
  const runner = useRef<RulesRunner | null>(null);
  const latest = useRef({ chats, openId });
  latest.current = { chats, openId };

  useEffect(() => {
    void loadRules().catch(() => {
      // Rules that cannot be read simply do not run; Settings shows the error when it is opened.
    });
    const started = Date.now();
    const next = new RulesRunner({
      rules: rulesSnapshot,
      chats: () =>
        latest.current.chats
          .filter((chat) => (chat.kind ?? "chat") === "chat")
          .map((chat): RunnerChat => ({ id: chat.id, title: chat.title, provider: chat.provider, profile: chat.profile ?? null, status: chat.status })),
      openId: () => latest.current.openId,
      now: () => Math.floor(Date.now() / 1000),
      minuteOfDay: () => {
        const at = new Date();
        return at.getHours() * 60 + at.getMinutes();
      },
      startedAt: started,
      load: async (chatId) => {
        const [snapshot, queue] = await Promise.all([agentGetSnapshot(chatId), agentQueue(chatId)]);
        return { context: snapshot.contextUsage ?? null, queueCount: queue.items.length, status: snapshot.status };
      },
      perform: (action, index, rule, chat) => perform(action, index, rule, chat.id, latest.current.chats),
      onFired: (fired) => {
        logRuleRun({
          at: Date.now(),
          ruleId: fired.rule.id,
          ruleName: ruleTitle(fired.rule),
          chatTitle: fired.chat.title,
          ok: fired.ok,
          message: fired.message,
          detail: fired.detail,
        });
        setNotice(fired);
      },
    });
    runner.current = next;

    let disposed = false;
    const unlisten: (() => void)[] = [];
    void (async () => {
      const offAgent = await listenAgentEvents((event) => {
        if (event.type === "usage") {
          next.observeUsage([event.usage]);
        } else if (event.type === "status") {
          next.observeStatus(event.sessionId, event.status);
        } else if (event.type === "contextUsage") {
          next.observeContext(event.sessionId, event.usage);
        } else {
          return;
        }
        next.evaluate();
      });
      const offInsight = await listenInsightEvents((event) => {
        if (event.type === "queue") {
          next.observeQueue(event.sessionId, event.queue.items.length);
          next.evaluate();
        }
      });
      if (disposed) {
        offAgent();
        offInsight();
        return;
      }
      unlisten.push(offAgent, offInsight);
      try {
        next.observeUsage(await agentUsage());
      } catch {
        // The limits are a convenience; a rule that reads them waits for the first report.
      }
      next.evaluate();
    })();
    const timer = window.setInterval(() => next.evaluate(), TICK_MS);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      unlisten.forEach((off) => off());
      runner.current = null;
    };
  }, []);

  useEffect(() => {
    runner.current?.evaluate();
  }, [rules, chats, openId]);

  if (!notice) {
    return null;
  }
  return (
    <div
      className="absolute right-5.5 bottom-20 z-50 flex max-w-[420px] items-start gap-3 rounded-cg-md border border-cg-line-strong bg-cg-float px-4 py-3 text-small leading-5 text-cg-ink shadow-cg-pop"
      role={notice.ok ? "status" : "alert"}
    >
      <Zap aria-hidden="true" className={`mt-0.5 flex-none ${notice.ok ? "text-cg-accent" : "text-cg-red"}`} size={15} />
      <span className="min-w-0 break-words whitespace-pre-line">
        <span className="font-medium">{notice.ok ? "Rule ran" : "Rule failed"}: </span>
        {firedLine(notice)}
      </span>
      <button
        aria-label="Dismiss message"
        className="-mt-0.5 -mr-1 grid h-6 w-6 flex-none place-items-center rounded-cg-sm text-cg-muted-strong hover:bg-cg-tint hover:text-cg-ink"
        type="button"
        onClick={() => setNotice(null)}
      >
        <X aria-hidden="true" size={14} />
      </button>
    </div>
  );
}
