import { Check, HelpCircle, MessageSquare, ShieldAlert, ShieldCheck, X } from "lucide-react";
import { useState, type KeyboardEvent } from "react";
import type { RemotePermission } from "@ataraxia/remote-core";
import { Button } from "../ui/primitives";

function Keycap({ n, primary = false }: { n: number; primary?: boolean }) {
  return (
    <span
      className={
        primary
          ? "grid size-6 shrink-0 place-items-center rounded-lg bg-on-primary/15 font-mono text-[12px] font-semibold text-on-primary tabular-nums"
          : "grid size-6 shrink-0 place-items-center rounded-lg bg-tint font-mono text-[12px] font-semibold text-muted-strong tabular-nums"
      }
    >
      {n}
    </span>
  );
}

/**
 * High-trust thumb-zone approval & agent-question dock.
 * Preserves full keyboard shortcuts (1, 2, 3, 4, Escape) while giving clear mobile visual hierarchy.
 */
export function PermissionCard({
  request,
  onAnswer,
}: {
  request: RemotePermission;
  onAnswer: (
    allow: boolean,
    options?: { remember?: boolean; answers?: Record<string, string>; instruction?: string },
  ) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [editing, setEditing] = useState(false);
  const [instruction, setInstruction] = useState("");
  const questions = request.questions ?? [];

  async function run(
    allow: boolean,
    options?: { remember?: boolean; answers?: Record<string, string>; instruction?: string },
  ) {
    setBusy(true);
    setError(null);
    try {
      await onAnswer(allow, options);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The computer did not take the answer.");
      setBusy(false);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (busy || editing || questions.length > 0) {
      return;
    }
    const typing = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement;
    if (typing) return;
    if (event.key === "1") {
      event.preventDefault();
      void run(true);
    } else if (event.key === "2" || event.key === "Escape") {
      event.preventDefault();
      void run(false);
    } else if (event.key === "3") {
      event.preventDefault();
      setEditing(true);
    } else if (event.key === "4" && request.allowAlways) {
      event.preventDefault();
      void run(true, { remember: true });
    }
  }

  if (questions.length > 0) {
    const complete = questions.every((question) => (picked[question.question] ?? []).length > 0);
    return (
      <section
        aria-label="The agent has a question"
        className="mx-auto w-full max-w-[800px] px-3 pb-4 pt-2 sm:px-8 safe-bottom"
      >
        <div className="cg-rise rounded-[24px] border border-accent/25 bg-panel p-5 shadow-pop">
          <div className="flex items-center gap-2.5">
            <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-xl bg-accent-bg text-accent">
              <HelpCircle className="size-4" />
            </span>
            <p className="text-[14px] font-semibold text-ink">Question from agent</p>
          </div>
          <div className="mt-4 max-h-[42dvh] space-y-4 overflow-y-auto pr-0.5">
            {questions.map((question) => (
              <fieldset key={question.question} className="space-y-2">
                <legend className="text-[14.5px] font-semibold leading-snug text-ink">{question.question}</legend>
                {question.options.map((option) => {
                  const chosen = (picked[question.question] ?? []).includes(option.label);
                  return (
                    <label
                      key={option.label}
                      className="flex min-h-12 cursor-pointer items-start gap-3 rounded-2xl border border-line bg-canvas px-3.5 py-3 transition-colors has-[:checked]:border-accent has-[:checked]:bg-accent-bg"
                    >
                      <input
                        type={question.multiSelect ? "checkbox" : "radio"}
                        name={question.question}
                        checked={chosen}
                        onChange={() =>
                          setPicked((current) => {
                            const now = current[question.question] ?? [];
                            const next = question.multiSelect
                              ? chosen
                                ? now.filter((label) => label !== option.label)
                                : [...now, option.label]
                              : [option.label];
                            return { ...current, [question.question]: next };
                          })
                        }
                        className="mt-0.5 size-4 accent-[var(--cg-accent)]"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block text-[14px] font-semibold text-ink">{option.label}</span>
                        {option.description ? (
                          <span className="mt-0.5 block text-[12.5px] leading-snug text-muted">{option.description}</span>
                        ) : null}
                      </span>
                    </label>
                  );
                })}
              </fieldset>
            ))}
          </div>
          {error ? (
            <p role="alert" className="mt-3 text-[13px] font-medium text-del-fg">
              {error}
            </p>
          ) : null}
          <div className="mt-4 flex items-center gap-2.5">
            <Button
              variant="primary"
              size="md"
              className="flex-1 sm:flex-none"
              disabled={!complete || busy}
              onClick={() =>
                void run(true, {
                  answers: Object.fromEntries(Object.entries(picked).map(([q, labels]) => [q, labels.join(", ")])),
                })
              }
            >
              Send answer
            </Button>
            <Button variant="quiet" size="md" disabled={busy} onClick={() => void run(false)}>
              Skip
            </Button>
          </div>
        </div>
      </section>
    );
  }

  const detail = request.detail.includes(request.toolName) ? request.detail : `${request.toolName}\n${request.detail}`;
  const longDetail = detail.length > 220 || detail.split("\n", 4).length > 3;

  return (
    <section
      aria-label="Permission needed"
      onKeyDown={onKeyDown}
      className="mx-auto w-full max-w-[800px] px-3 pb-4 pt-2 sm:px-8 safe-bottom"
    >
      <div className="cg-rise rounded-[24px] border border-amber-line bg-panel p-5 shadow-pop">
        <div className="flex items-center gap-2.5">
          <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-xl bg-amber-bg text-amber-text">
            <ShieldAlert className="size-4" />
          </span>
          <p className="text-[14.5px] font-semibold text-ink">Permission needed</p>
        </div>

        {longDetail ? (
          <details className="mt-3 rounded-2xl border border-line bg-canvas px-3.5 py-2.5">
            <summary className="cursor-pointer text-[13px] font-medium text-ink">
              Request details
              <span className="mt-1 block truncate font-mono text-[12px] text-muted-strong">{detail.slice(0, 140)}…</span>
            </summary>
            <pre className="mt-2.5 max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-[12px] leading-relaxed text-muted-strong [overflow-wrap:anywhere]">
              {detail}
            </pre>
          </details>
        ) : (
          <pre className="mt-3 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-2xl border border-line bg-canvas px-3.5 py-3 font-mono text-[12px] leading-relaxed text-muted-strong [overflow-wrap:anywhere]">
            {detail}
          </pre>
        )}

        {error ? (
          <p role="alert" className="mt-2.5 text-[13px] font-medium text-del-fg">
            {error}
          </p>
        ) : null}

        {editing ? (
          <div className="mt-4 space-y-3">
            <label className="block">
              <span className="sr-only">Instructions for the agent</span>
              <textarea
                autoFocus
                rows={2}
                value={instruction}
                onChange={(event) => setInstruction(event.target.value)}
                placeholder="Tell the agent what to do instead…"
                className="block w-full resize-none rounded-2xl border border-line-strong bg-canvas px-3.5 py-3 text-[15px] text-ink placeholder:text-muted"
              />
            </label>
            <div className="flex items-center gap-2.5">
              <Button
                variant="primary"
                size="md"
                className="flex-1 sm:flex-none"
                disabled={busy || !instruction.trim()}
                onClick={() => void run(false, { instruction: instruction.trim() })}
              >
                Send instructions
              </Button>
              <Button variant="quiet" size="md" disabled={busy} onClick={() => setEditing(false)}>
                Back
              </Button>
            </div>
          </div>
        ) : (
          <div className="mt-4 space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void run(true)}
                className="cg-btn-primary flex min-h-12 items-center justify-between gap-2 rounded-2xl border border-primary bg-primary px-3.5 py-2.5 text-left text-[15px] font-semibold text-on-primary transition-[opacity,transform] hover:bg-primary-hover active:scale-[0.98] disabled:opacity-40"
              >
                <span className="flex items-center gap-2">
                  <Check aria-hidden="true" className="size-4" strokeWidth={2.5} />
                  <span>Yes</span>
                </span>
                <Keycap n={1} primary />
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void run(false)}
                className="flex min-h-12 items-center justify-between gap-2 rounded-2xl border border-line-strong bg-canvas px-3.5 py-2.5 text-left text-[15px] font-medium text-ink transition-[background-color,transform] hover:bg-tint active:scale-[0.98] disabled:opacity-40"
              >
                <span className="flex items-center gap-2">
                  <X aria-hidden="true" className="size-4 text-muted-strong" />
                  <span>No</span>
                </span>
                <Keycap n={2} />
              </button>
            </div>

            <button
              type="button"
              disabled={busy}
              onClick={() => setEditing(true)}
              className="flex min-h-12 w-full items-center gap-3 rounded-2xl border border-line bg-canvas px-3.5 py-2.5 text-left text-[14.5px] font-medium text-ink transition-[background-color,transform] hover:bg-tint active:scale-[0.99] disabled:opacity-40"
            >
              <MessageSquare aria-hidden="true" className="size-4 shrink-0 text-muted-strong" />
              <span className="min-w-0 flex-1">No, give instructions</span>
              <Keycap n={3} />
            </button>

            {request.allowAlways ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void run(true, { remember: true })}
                className="cg-btn-accent-soft flex min-h-12 w-full items-center gap-3 rounded-2xl border px-3.5 py-2.5 text-left text-[14.5px] font-medium text-ink transition-[background-color,transform] hover:bg-accent-bg active:scale-[0.99] disabled:opacity-40"
              >
                <ShieldCheck aria-hidden="true" className="size-4 shrink-0 text-accent" />
                <span className="line-clamp-2 min-w-0 flex-1 [overflow-wrap:anywhere]">{request.allowAlways}</span>
                <Keycap n={4} />
              </button>
            ) : null}
          </div>
        )}
      </div>
    </section>
  );
}
