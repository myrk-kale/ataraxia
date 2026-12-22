import { Plus, Trash2 } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { resourcesList, type ResourceContext, type ResourceItem } from "../lib/resources";
import { Button } from "../ui/Button";
import { Dialog, Segmented } from "../ui/Overlay";
import { QuietSelect } from "../ui/QuietSelect";
import {
  ACTION_TYPES,
  blankAction,
  blankCondition,
  CONDITION_KINDS,
  conditionKind,
  OPERATORS,
  ruleProblem,
  type Action,
  type Condition,
  type Join,
  type Rule,
  type Target,
} from "./model";

const FIELD = "rounded-cg-md border border-cg-control bg-cg-panel px-3 py-1.5 text-ui text-cg-ink focus:border-cg-ink";
const PICK = "rounded-cg-md border border-cg-control bg-cg-panel px-1";
const PICK_TEXT = "px-2 py-1.5 text-ui text-cg-ink";

const TARGETS: { value: Target; label: string; hint: string }[] = [
  { value: "open", label: "The chat that is open", hint: "Watches the chat on screen." },
  { value: "working", label: "Chats whose agent is working", hint: "Watches every chat that is running." },
  { value: "all", label: "Every chat", hint: "Watches all your chats." },
];

function minutesToTime(value: number): string {
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
}

function timeToMinutes(text: string): number {
  const [hours, minutes] = text.split(":").map(Number);
  return Number.isFinite(hours) && Number.isFinite(minutes) ? hours! * 60 + minutes! : Number.NaN;
}

function ConditionRow({
  condition,
  onChange,
  onRemove,
  removable,
}: {
  condition: Condition;
  onChange: (next: Condition) => void;
  onRemove: () => void;
  removable: boolean;
}) {
  const kind = conditionKind(condition.kind);
  const unit = kind?.unit ?? "%";
  return (
    <li className="flex flex-wrap items-center gap-2">
      <div className={PICK}>
        <QuietSelect
          aria-label="Condition"
          className={`min-w-[12rem] ${PICK_TEXT}`}
          options={CONDITION_KINDS.map((item) => ({ value: item.id, label: item.label }))}
          value={condition.kind}
          onChange={(value) => {
            const next = conditionKind(value);
            onChange({ ...condition, kind: value, value: next?.unit === "time" ? 22 * 60 : next?.unit === "%" ? Math.min(condition.value, 100) : condition.value });
          }}
        />
      </div>
      <div className={PICK}>
        <QuietSelect
          aria-label="Comparison"
          className={`min-w-[8.5rem] ${PICK_TEXT}`}
          options={OPERATORS.map((item) => ({ value: item.id, label: item.label }))}
          value={condition.op}
          onChange={(value) => onChange({ ...condition, op: value as Condition["op"] })}
        />
      </div>
      {unit === "time" ? (
        <input
          aria-label="Time of day"
          className={`${FIELD} w-28`}
          type="time"
          value={Number.isFinite(condition.value) ? minutesToTime(condition.value) : ""}
          onChange={(event) => onChange({ ...condition, value: timeToMinutes(event.target.value) })}
        />
      ) : (
        <label className="flex items-center gap-1.5 text-ui text-cg-muted-strong">
          <input
            aria-label="Value"
            className={`${FIELD} w-24 tabular-nums`}
            inputMode="numeric"
            max={unit === "%" ? 100 : undefined}
            min={0}
            type="number"
            value={Number.isFinite(condition.value) ? condition.value : ""}
            onChange={(event) => onChange({ ...condition, value: event.target.value === "" ? Number.NaN : Number(event.target.value) })}
          />
          {unit === "%" ? "%" : unit}
        </label>
      )}
      <Button aria-label="Remove this condition" disabled={!removable} variant="icon" onClick={onRemove}>
        <Trash2 aria-hidden="true" size={14} />
      </Button>
    </li>
  );
}

function ActionRow({
  action,
  skills,
  servers,
  onChange,
  onRemove,
  removable,
}: {
  action: Action;
  skills: ResourceItem[];
  servers: ResourceItem[];
  onChange: (next: Action) => void;
  onRemove: () => void;
  removable: boolean;
}) {
  const hintId = useId();
  return (
    <li className="flex flex-col gap-2 rounded-cg-md border border-cg-line bg-cg-tint p-3">
      <div className="flex items-center justify-between gap-2">
        <div className={PICK}>
          <QuietSelect
            aria-label="Action"
            className={`min-w-[14rem] ${PICK_TEXT}`}
            options={ACTION_TYPES.map((item) => ({ value: item.type, label: item.label }))}
            value={action.type}
            onChange={(value) => onChange(blankAction(value as Action["type"]))}
          />
        </div>
        <Button aria-label="Remove this action" disabled={!removable} variant="icon" onClick={onRemove}>
          <Trash2 aria-hidden="true" size={14} />
        </Button>
      </div>
      {action.type === "prompt" ? (
        <textarea
          aria-label="Message"
          className={`${FIELD} min-h-16 resize-y`}
          placeholder="Wrap up what you are doing and write a handoff note."
          value={action.text}
          onChange={(event) => onChange({ ...action, text: event.target.value })}
        />
      ) : null}
      {action.type === "skill" ? (
        <>
          <div className={`${PICK} self-start`}>
            <QuietSelect
              aria-label="Skill"
              className={`min-w-[14rem] ${PICK_TEXT}`}
              options={skills.map((item) => ({ value: item.id, label: item.id, hint: item.description }))}
              placeholder="Choose a skill"
              searchable
              value={action.name}
              onChange={(value) => onChange({ ...action, name: value })}
            />
          </div>
          <input
            aria-label="What to tell the skill"
            className={FIELD}
            placeholder="What to tell it (optional)"
            value={action.args}
            onChange={(event) => onChange({ ...action, args: event.target.value })}
          />
        </>
      ) : null}
      {action.type === "mcp" ? (
        <>
          <p className="text-small leading-5 text-cg-muted-strong">
            Asks the chat’s agent to call the tool through its own connection to the server, so it needs the server turned on for that chat.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <div className={PICK}>
              <QuietSelect
                aria-label="MCP server"
                className={`min-w-[12rem] ${PICK_TEXT}`}
                options={servers.map((item) => ({ value: item.id, label: item.id, hint: item.description }))}
                placeholder="Choose a server"
                value={action.server}
                onChange={(value) => onChange({ ...action, server: value })}
              />
            </div>
            <input
              aria-label="Tool name"
              className={`${FIELD} min-w-[10rem] flex-1 font-mono text-small`}
              placeholder="tool_name"
              spellCheck={false}
              value={action.tool}
              onChange={(event) => onChange({ ...action, tool: event.target.value })}
            />
          </div>
          <textarea
            aria-label="Arguments"
            className={`${FIELD} min-h-14 resize-y font-mono text-small`}
            placeholder='Arguments, as JSON or in words (optional): {"title": "Usage limit"}'
            spellCheck={false}
            value={action.args}
            onChange={(event) => onChange({ ...action, args: event.target.value })}
          />
        </>
      ) : null}
      {action.type === "prompt" || action.type === "skill" || action.type === "mcp" ? (
        <label className="flex cursor-pointer items-start gap-2.5 text-ui text-cg-ink">
          <input
            aria-describedby={hintId}
            aria-label="Send now"
            checked={action.now === true}
            className="mt-[3px] h-3.5 w-3.5 flex-none accent-cg-accent"
            type="checkbox"
            onChange={(event) => onChange({ ...action, now: event.target.checked })}
          />
          <span>
            <span className="block leading-5">Send now, skipping the queue</span>
            <span className="block text-small leading-5 text-cg-muted-strong" id={hintId}>
              Stops the turn the agent is on. Queued messages stay where they are.
            </span>
          </span>
        </label>
      ) : null}
      {action.type === "handoff" ? (
        <p className="text-small leading-5 text-cg-muted-strong">
          Stops the turns and subagents of every chat that is working, holds their queues so nothing goes out on its own, and writes a note to
          continue each one from. The notes are in Recent activity.
        </p>
      ) : null}
      {action.type === "shell" ? (
        <>
          <textarea
            aria-label="Command"
            className={`${FIELD} min-h-16 resize-y font-mono text-small`}
            placeholder="say 'usage limit reached'"
            spellCheck={false}
            value={action.command}
            onChange={(event) => onChange({ ...action, command: event.target.value })}
          />
          <p className="text-small leading-5 text-cg-muted-strong">
            Runs on this computer, with your permissions, in the folder of the chat the rule fired for, every time it fires. Only commands written here
            ever run. It is stopped after a minute.
          </p>
        </>
      ) : null}
    </li>
  );
}

/** The form of one rule: what to watch, and what to do when it holds. */
export function RuleEditor({
  rule,
  isNew,
  context,
  onSave,
  onClose,
}: {
  rule: Rule | null;
  isNew: boolean;
  context: ResourceContext;
  onSave: (rule: Rule) => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<Rule | null>(rule);
  const [skills, setSkills] = useState<ResourceItem[]>([]);
  const [servers, setServers] = useState<ResourceItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    setDraft(rule);
    setProblem(null);
    setBusy(false);
  }, [rule]);

  useEffect(() => {
    if (!rule) {
      return;
    }
    let live = true;
    resourcesList(context)
      .then((list) => {
        if (live) {
          setSkills(list.skills.filter((item) => item.effective));
          setServers(list.mcps.filter((item) => item.effective));
        }
      })
      .catch(() => {
        // Without the lists the pickers are empty; the rest of the form still works.
      });
    return () => {
      live = false;
    };
  }, [rule, context]);

  const blocked = useMemo(() => (draft ? ruleProblem(draft) : null), [draft]);
  if (!draft) {
    return null;
  }

  function change(patch: Partial<Rule>) {
    setDraft((current) => (current ? { ...current, ...patch } : current));
  }

  async function save() {
    if (!draft || blocked) {
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      await onSave({ ...draft, name: draft.name.trim(), updatedAt: Date.now() });
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  return (
    <Dialog className="w-[min(640px,94vw)] max-w-none" isOpen label={isNew ? "New rule" : "Edit rule"} size="lg" onClose={onClose}>
      <form
        className="flex max-h-[84vh] flex-col gap-5 overflow-y-auto p-6"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <h2 className="text-heading font-semibold text-cg-ink">{isNew ? "New rule" : "Edit rule"}</h2>
        <label className="flex flex-col gap-1.5 text-ui text-cg-ink">
          <span>Name (optional)</span>
          <input
            autoComplete="off"
            className={FIELD}
            maxLength={80}
            placeholder="Wrap up before the 5-hour limit"
            value={draft.name}
            onChange={(event) => change({ name: event.target.value })}
          />
        </label>

        <section aria-label="If" className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-ui font-semibold text-cg-ink">If</h3>
            {draft.conditions.length > 1 ? (
              <Segmented
                label="Combine the conditions with"
                options={[
                  { id: "and", label: "All of them (AND)" },
                  { id: "or", label: "Any of them (OR)" },
                ]}
                value={draft.join}
                onChange={(join) => change({ join: join as Join })}
              />
            ) : null}
          </div>
          <ul className="flex flex-col gap-2">
            {draft.conditions.map((condition) => (
              <ConditionRow
                key={condition.id}
                condition={condition}
                removable={draft.conditions.length > 1}
                onChange={(next) => change({ conditions: draft.conditions.map((item) => (item.id === condition.id ? next : item)) })}
                onRemove={() => change({ conditions: draft.conditions.filter((item) => item.id !== condition.id) })}
              />
            ))}
          </ul>
          <Button className="self-start" size="sm" variant="quiet" onClick={() => change({ conditions: [...draft.conditions, blankCondition()] })}>
            <Plus aria-hidden="true" size={13} /> Add a condition
          </Button>
          <div className="flex flex-wrap items-center gap-2 text-ui text-cg-muted-strong">
            <span>Watching</span>
            <div className={PICK}>
              <QuietSelect
                aria-label="Chats to watch"
                className={`min-w-[14rem] ${PICK_TEXT}`}
                options={TARGETS.map(({ value, label, hint }) => ({ value, label, hint }))}
                value={draft.target}
                onChange={(value) => change({ target: value as Target })}
              />
            </div>
          </div>
          <p className="text-small leading-5 text-cg-muted-strong">
            It acts once when the conditions start to hold, and again only after they have stopped holding. Limits come from what the provider
            last reported; “working for” and “idle for” count from when Ataraxia saw the change.
          </p>
        </section>

        <section aria-label="Then" className="flex flex-col gap-2.5">
          <h3 className="text-ui font-semibold text-cg-ink">Then, in this order</h3>
          <ul className="flex flex-col gap-2">
            {draft.actions.map((action, index) => (
              <ActionRow
                key={index}
                action={action}
                removable={draft.actions.length > 1}
                servers={servers}
                skills={skills}
                onChange={(next) => change({ actions: draft.actions.map((item, at) => (at === index ? next : item)) })}
                onRemove={() => change({ actions: draft.actions.filter((_, at) => at !== index) })}
              />
            ))}
          </ul>
          <Button className="self-start" size="sm" variant="quiet" onClick={() => change({ actions: [...draft.actions, blankAction()] })}>
            <Plus aria-hidden="true" size={13} /> Add an action
          </Button>
        </section>

        {problem || blocked ? (
          <p className="text-small text-cg-red" role={problem ? "alert" : undefined}>
            {problem ?? blocked}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={busy || blocked !== null} type="submit" variant="primary">
            {busy ? "Saving…" : isNew ? "Add rule" : "Save rule"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
