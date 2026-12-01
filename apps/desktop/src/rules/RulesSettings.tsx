import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { SettingRow } from "../app/appearance/AppearanceSettings";
import type { ResourceContext } from "../lib/resources";
import { errorText } from "../lib/useInsightEvents";
import type { RepositoryId, WorkspaceId } from "../lib/workspace";
import { Button } from "../ui/Button";
import { Chip } from "../ui/Chip";
import { Toggle } from "../ui/Overlay";
import { blankRule, describeAction, describeCondition, ruleTitle, type Rule, type Target } from "./model";
import { RuleEditor } from "./RuleEditor";
import { loadRules, saveRules, useRuleLog, useRules } from "./store";

const TARGET_LABEL: Record<Target, string> = {
  open: "The open chat",
  working: "Chats that are working",
  all: "Every chat",
};

function clock(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function RuleSummary({ rule }: { rule: Rule }) {
  const join = rule.join === "and" ? "AND" : "OR";
  return (
    <div className="flex flex-col gap-1 text-small leading-5 text-cg-muted-strong">
      <p>
        <span className="font-semibold text-cg-ink">IF </span>
        {rule.conditions.map((condition, index) => (
          <span key={condition.id}>
            {index > 0 ? <span className="font-semibold text-cg-ink"> {join} </span> : null}
            {describeCondition(condition)}
          </span>
        ))}
      </p>
      <ul>
        {rule.actions.map((action, index) => (
          <li key={index} className="break-words">
            <span className="font-semibold text-cg-ink">{index === 0 ? "THEN " : "AND THEN "}</span>
            {action.type === "shell" ? (
              <>
                Run <code className="rounded-cg-sm bg-cg-tint px-1 py-0.5 font-mono text-cg-ink">{action.command}</code>
              </>
            ) : (
              describeAction(action)
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Automation rules: IF something about a chat, its limits or the clock holds, THEN do something
 * (send a message, run a skill, ask for an MCP tool, run a shell command). They are checked while
 * the app is open and act once each time the conditions start to hold.
 */
export function RulesSettings({
  workspace,
  repository,
}: {
  workspace: { id: WorkspaceId; name: string } | null;
  repository: { id: RepositoryId; name: string } | null;
}) {
  const { rules, loaded } = useRules();
  const log = useRuleLog();
  const [problem, setProblem] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ rule: Rule; isNew: boolean } | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);

  useEffect(() => {
    loadRules().catch((err: unknown) => setProblem(errorText(err)));
  }, []);

  const context: ResourceContext = useMemo(
    () => ({
      scope: repository ? "project" : workspace ? "workspace" : "global",
      workspaceId: workspace?.id ?? null,
      repositoryId: repository?.id ?? null,
    }),
    [workspace, repository],
  );

  async function commit(next: Rule[]) {
    setProblem(null);
    try {
      await saveRules(next);
    } catch (err) {
      setProblem(errorText(err));
    }
  }

  function move(index: number, by: -1 | 1) {
    const next = [...rules];
    const [item] = next.splice(index, 1);
    next.splice(index + by, 0, item!);
    void commit(next);
  }

  async function save(rule: Rule) {
    const exists = rules.some((item) => item.id === rule.id);
    await saveRules(exists ? rules.map((item) => (item.id === rule.id ? rule : item)) : [...rules, rule]);
    setEditing(null);
  }

  return (
    <>
      <SettingRow
        below={
          <>
            {problem ? (
              <p className="text-small text-cg-red" role="alert">
                {problem}
              </p>
            ) : null}
            {!loaded && !problem ? <p className="text-small text-cg-muted-strong">Reading your rules…</p> : null}
            {loaded && rules.length === 0 ? (
              <p className="text-small leading-5 text-cg-muted-strong">
                No rules yet. A rule says “if this holds, do that”: for example, if the 5-hour limit reaches 90%, ask the agent to wrap up.
              </p>
            ) : null}
            <ul aria-label="Rules" className="flex flex-col gap-2">
              {rules.map((rule, index) => (
                <li key={rule.id} className="flex flex-col gap-2 rounded-cg-md border border-cg-line bg-cg-panel p-3">
                  <div className="flex items-center gap-2">
                    <Toggle
                      hideLabel
                      isSelected={rule.enabled}
                      label={`${rule.enabled ? "Turn off" : "Turn on"} ${ruleTitle(rule)}`}
                      onChange={(enabled) => void commit(rules.map((item) => (item.id === rule.id ? { ...item, enabled, updatedAt: Date.now() } : item)))}
                    />
                    <h4 className="min-w-0 flex-1 truncate text-ui font-medium text-cg-ink" title={ruleTitle(rule)}>
                      {ruleTitle(rule)}
                    </h4>
                    <Chip>{TARGET_LABEL[rule.target]}</Chip>
                    <Button aria-label={`Move ${ruleTitle(rule)} up`} disabled={index === 0} variant="icon" onClick={() => move(index, -1)}>
                      <ArrowUp aria-hidden="true" size={14} />
                    </Button>
                    <Button aria-label={`Move ${ruleTitle(rule)} down`} disabled={index === rules.length - 1} variant="icon" onClick={() => move(index, 1)}>
                      <ArrowDown aria-hidden="true" size={14} />
                    </Button>
                    <Button aria-label={`Edit ${ruleTitle(rule)}`} variant="icon" onClick={() => setEditing({ rule, isNew: false })}>
                      <Pencil aria-hidden="true" size={14} />
                    </Button>
                    {deleting === rule.id ? (
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={() => {
                          setDeleting(null);
                          void commit(rules.filter((item) => item.id !== rule.id));
                        }}
                        onBlur={() => setDeleting(null)}
                      >
                        Delete
                      </Button>
                    ) : (
                      <Button aria-label={`Delete ${ruleTitle(rule)}`} variant="icon" onClick={() => setDeleting(rule.id)}>
                        <Trash2 aria-hidden="true" size={14} />
                      </Button>
                    )}
                  </div>
                  <RuleSummary rule={rule} />
                </li>
              ))}
            </ul>
            {log.length > 0 ? (
              <section aria-label="Recent activity" className="flex flex-col gap-1.5">
                <h4 className="text-ui font-medium text-cg-ink">Recent activity</h4>
                <ul className="flex flex-col gap-1">
                  {log.slice(0, 10).map((entry) => (
                    <li key={entry.id} className="flex items-baseline gap-2 text-small leading-5">
                      <span className="flex-none text-cg-muted tabular-nums">{clock(entry.at)}</span>
                      <span className={`flex-none font-medium ${entry.ok ? "text-cg-ink" : "text-cg-red"}`}>{entry.ok ? "Ran" : "Failed"}</span>
                      <span className="min-w-0 break-words text-cg-muted-strong">
                        {entry.ruleName} · {entry.chatTitle}: {entry.message}
                        {entry.detail ? (
                          <details className="mt-1">
                            <summary className="cursor-pointer text-cg-ink">Show details</summary>
                            <pre className="mt-1 max-h-48 overflow-y-auto whitespace-pre-wrap text-small">{entry.detail}</pre>
                          </details>
                        ) : null}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </>
        }
        hint="IF the limits, the conversation or the clock meet your conditions, THEN the actions run, once each time they start to hold. They are checked while Ataraxia is open."
        title="Automation rules"
      >
        <Button disabled={!loaded} onClick={() => setEditing({ rule: blankRule(), isNew: true })}>
          <Plus aria-hidden="true" size={14} /> New rule
        </Button>
      </SettingRow>
      <RuleEditor
        context={context}
        isNew={editing?.isNew ?? false}
        rule={editing?.rule ?? null}
        onClose={() => setEditing(null)}
        onSave={save}
      />
    </>
  );
}
