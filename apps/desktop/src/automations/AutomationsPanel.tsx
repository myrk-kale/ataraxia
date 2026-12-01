import { useEffect, useState, type FormEvent } from "react";
import { PROVIDER_LABELS } from "../lib/agent";
import type { ChatSession, SessionId } from "../lib/workspace";
import { Button } from "../ui/Button";
import { QuietSelect } from "../ui/QuietSelect";
import { Toggle } from "../ui/Overlay";
import {
  deleteJob,
  listJobs,
  runJob,
  saveJob,
  stopJob,
  type Job,
  type JobDraft,
} from "./api";

const INPUT =
  "w-full rounded-cg-md border border-cg-line-strong bg-cg-panel px-3 py-2 text-ui text-cg-ink";
const FREQUENCIES = [
  { value: "once", label: "Once" },
  { value: "900", label: "Every 15 minutes" },
  { value: "3600", label: "Every hour" },
  { value: "86400", label: "Every 24 hours" },
  { value: "604800", label: "Every 7 days" },
  { value: "custom", label: "Custom interval" },
];

export function localDateTime(seconds: number): string {
  const at = new Date(seconds * 1000);
  return new Date(at.getTime() - at.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
}

function JobEditor({
  job,
  sessions,
  onSave,
  onCancel,
}: {
  job: JobDraft & { id?: string };
  sessions: readonly ChatSession[];
  onSave: (id: string | null, draft: JobDraft) => Promise<void>;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(job);
  const templates = sessions.some((session) => session.id === draft.template)
    ? sessions.map((item) => ({
        value: item.id,
        label: item.title,
        hint: PROVIDER_LABELS[item.provider],
      }))
    : [
        { value: draft.template, label: "Saved project and agent" },
        ...sessions.map((item) => ({
          value: item.id,
          label: item.title,
          hint: PROVIDER_LABELS[item.provider],
        })),
      ];
  const [date, setDate] = useState(localDateTime(job.nextRun));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const knownFrequency = FREQUENCIES.some(
    (item) => item.value === String(draft.everySecs),
  );
  const [custom, setCustom] = useState(
    draft.everySecs !== null && !knownFrequency,
  );
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextRun = Math.floor(new Date(date).getTime() / 1000);
    if (!Number.isFinite(nextRun)) {
      setError("Choose the first run date and time.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave(job.id ?? null, { ...draft, nextRun });
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  }
  return (
    <form
      aria-label={draft.kind === "bot" ? "Edit bot" : "Edit automation"}
      className="flex flex-col gap-4"
      onSubmit={(event) => void submit(event)}
    >
      <label className="flex flex-col gap-1.5 text-ui">
        Name
        <input
          required
          maxLength={120}
          className={INPUT}
          value={draft.name}
          onChange={(event) => setDraft({ ...draft, name: event.target.value })}
        />
      </label>
      <label className="flex flex-col gap-1.5 text-ui">
        {draft.kind === "bot" ? "Ongoing objective" : "Instructions"}
        <textarea
          required
          maxLength={32000}
          rows={5}
          className={INPUT}
          value={draft.prompt}
          onChange={(event) =>
            setDraft({ ...draft, prompt: event.target.value })
          }
        />
      </label>
      <div className="flex flex-col gap-1.5 text-ui">
        <span>Project and agent</span>
        <QuietSelect
          aria-label="Project and agent"
          variant="chip"
          searchable
          value={draft.template}
          options={templates}
          onChange={(template) => setDraft({ ...draft, template })}
        />
        <p className="text-small text-cg-muted">
          Copies this chat's worktree, provider, model and account. Runs appear
          as separate chats. Bots keep their own conversation.
        </p>
      </div>
      <div className="flex flex-col gap-1.5 text-ui">
        <span>{draft.kind === "bot" ? "Check interval" : "Repeat"}</span>
        <QuietSelect
          aria-label="Repeat"
          variant="chip"
          value={
            custom
              ? "custom"
              : draft.everySecs === null
                ? "once"
                : String(draft.everySecs)
          }
          options={FREQUENCIES.filter(
            (item) => draft.kind !== "bot" || item.value !== "once",
          )}
          onChange={(value) => {
            setCustom(value === "custom");
            setDraft({
              ...draft,
              everySecs:
                value === "once"
                  ? null
                  : value === "custom"
                    ? 3600
                    : Number(value),
            });
          }}
        />
      </div>
      {custom ? (
        <label className="flex flex-col gap-1.5 text-ui">
          Interval in minutes
          <input
            required
            min={1}
            max={525600}
            type="number"
            className={INPUT}
            value={(draft.everySecs ?? 3600) / 60}
            onChange={(event) =>
              setDraft({ ...draft, everySecs: Number(event.target.value) * 60 })
            }
          />
        </label>
      ) : null}
      <label className="flex flex-col gap-1.5 text-ui">
        First run, local time
        <input
          required
          type="datetime-local"
          className={INPUT}
          value={date}
          onChange={(event) => setDate(event.target.value)}
        />
      </label>
      <Toggle
        label="Enable scheduled runs"
        isSelected={draft.enabled}
        onChange={(enabled) => setDraft({ ...draft, enabled })}
      />
      {error ? (
        <p role="alert" className="text-ui text-cg-red">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
        <Button
          disabled={saving || !draft.template}
          type="submit"
          variant="primary"
        >
          {saving ? "Saving…" : "Save"}
        </Button>
      </div>
    </form>
  );
}

export function AutomationsPanel({
  sessions,
  onOpenSession,
}: {
  sessions: readonly ChatSession[];
  onOpenSession: (id: SessionId) => void;
}) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [kind, setKind] = useState<JobDraft["kind"]>("automation");
  const [editing, setEditing] = useState<(JobDraft & { id?: string }) | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [remove, setRemove] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const templates = sessions.filter(
    (item) => !item.kind || item.kind === "chat",
  );
  useEffect(() => {
    let disposed = false;
    async function read() {
      try {
        const next = await listJobs();
        if (!disposed) {
          setJobs(next);
          setLoaded(true);
        }
      } catch (err) {
        if (!disposed) setError(String(err));
      }
    }
    void read();
    const timer = window.setInterval(() => void read(), 5000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, []);
  async function act(action: () => Promise<unknown>) {
    setPending(true);
    setError(null);
    try {
      await action();
      setJobs(await listJobs());
    } catch (err) {
      setError(String(err));
    } finally {
      setPending(false);
    }
  }
  async function save(id: string | null, draft: JobDraft) {
    await saveJob(id, draft);
    setJobs(await listJobs());
    setEditing(null);
  }
  function create() {
    setEditing({
      name: "",
      prompt: "",
      template: templates[0]?.id ?? "",
      kind,
      enabled: false,
      nextRun: Math.floor(Date.now() / 1000) + 3600,
      everySecs: 3600,
    });
  }
  if (editing)
    return (
      <JobEditor
        job={editing}
        sessions={templates}
        onCancel={() => setEditing(null)}
        onSave={save}
      />
    );
  const shown = jobs.filter(
    (item) =>
      item.kind === kind &&
      `${item.name} ${item.prompt}`.toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <section aria-label="Scheduled work" className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <QuietSelect
          aria-label="Scheduled work type"
          variant="chip"
          value={kind}
          options={[
            { value: "automation", label: "Scheduled automations" },
            { value: "bot", label: "Persistent bots" },
          ]}
          onChange={(value) => setKind(value === "bot" ? "bot" : "automation")}
        />
        <Button disabled={templates.length === 0 || !loaded} onClick={create}>
          {kind === "bot" ? "New bot" : "New automation"}
        </Button>
      </div>
      <p className="text-small leading-5 text-cg-muted-strong">
        {kind === "bot"
          ? "Bots keep an objective and their own conversation across checks and restarts."
          : "Each automation starts a fresh chat in the selected worktree when due."}{" "}
        Runs happen while Ataraxia is open. Missed intervals run once when it
        opens again. A failed or interrupted run pauses the schedule for you to
        inspect.
      </p>
      <p className="text-small text-cg-muted">
        New work starts paused. Repeats use elapsed time: every 24 hours is a
        fixed interval, including across daylight-saving changes.
      </p>
      <label className="sr-only" htmlFor="automation-search">
        Search scheduled work
      </label>
      <input
        id="automation-search"
        className={INPUT}
        placeholder="Search by name or instructions"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {error ? (
        <p role="alert" className="text-ui text-cg-red">
          {error}
        </p>
      ) : null}
      {!loaded ? (
        <p className="text-ui text-cg-muted">Loading scheduled work…</p>
      ) : shown.length === 0 ? (
        <p className="text-ui text-cg-muted">
          {templates.length === 0
            ? "Create a project chat first to choose its worktree and agent."
            : query
              ? "No matches. Change the search to see more."
              : `No ${kind === "bot" ? "bots" : "automations"} yet. Create one to choose its instructions and schedule.`}
        </p>
      ) : null}
      <ul className="flex flex-col divide-y divide-cg-line">
        {shown.map((job) => {
          const running = job.runs.some((run) => run.status === "running");
          const last = job.runs.at(-1);
          return (
            <li key={job.id} className="flex flex-col gap-2 py-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="text-ui font-semibold">{job.name}</h3>
                  <p className="text-small text-cg-muted">
                    {running
                      ? "Running"
                      : job.enabled
                        ? `Next: ${new Date(job.nextRun * 1000).toLocaleString()}`
                        : "Paused"}
                    {last ? ` · Last run: ${last.status}` : " · Never ran"}
                  </p>
                </div>
                <Toggle
                  label={`Enable ${job.name}`}
                  isSelected={job.enabled}
                  isDisabled={pending || running}
                  onChange={(enabled) =>
                    void act(() =>
                      saveJob(job.id, {
                        ...job,
                        enabled,
                        nextRun: Math.max(
                          job.nextRun,
                          Math.floor(Date.now() / 1000) + 60,
                        ),
                      }),
                    )
                  }
                />
              </div>
              {job.lastError ? (
                <p role="alert" className="text-small text-cg-red">
                  {job.lastError}
                </p>
              ) : null}
              {job.botSession ? (
                <Button
                  size="sm"
                  onClick={() =>
                    job.botSession && onOpenSession(job.botSession)
                  }
                >
                  Open bot chat
                </Button>
              ) : null}
              <p className="line-clamp-3 whitespace-pre-wrap text-small text-cg-muted-strong">
                {job.prompt}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  disabled={pending || running}
                  onClick={() =>
                    void act(async () => {
                      const session = await runJob(job.id);
                      onOpenSession(session);
                    })
                  }
                >
                  Run now
                </Button>
                <Button
                  size="sm"
                  disabled={pending || running}
                  onClick={() => setEditing(job)}
                >
                  Edit
                </Button>
                <Button
                  size="sm"
                  disabled={pending}
                  onClick={() => void act(() => stopJob(job.id))}
                >
                  {running ? "Stop and pause" : "Pause"}
                </Button>
                <Button
                  size="sm"
                  disabled={pending || running}
                  onClick={() => setRemove(job.id)}
                >
                  Delete
                </Button>
              </div>
              {remove === job.id ? (
                <div className="flex items-center gap-2 text-small">
                  <span>
                    Delete the schedule and its history? Chats and code stay.
                  </span>
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={pending}
                    onClick={() =>
                      void act(async () => {
                        await deleteJob(job.id);
                        setRemove(null);
                      })
                    }
                  >
                    Delete schedule
                  </Button>
                  <Button size="sm" onClick={() => setRemove(null)}>
                    Cancel
                  </Button>
                </div>
              ) : null}
              {job.runs.length > 0 ? (
                <details>
                  <summary className="cursor-pointer text-small text-cg-ink">
                    Run history ({job.runs.length})
                  </summary>
                  <ol className="mt-2 flex max-h-60 flex-col gap-2 overflow-auto">
                    {[...job.runs].reverse().map((run) => (
                      <li
                        key={run.id}
                        className="flex flex-wrap items-center gap-2 text-small"
                      >
                        <span>
                          {new Date(run.startedAt * 1000).toLocaleString()} ·{" "}
                          {run.status}
                        </span>
                        <Button
                          size="sm"
                          onClick={() => onOpenSession(run.session)}
                        >
                          Open chat
                        </Button>
                        {run.error ? (
                          <p className="w-full text-cg-red">{run.error}</p>
                        ) : null}
                      </li>
                    ))}
                  </ol>
                </details>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
