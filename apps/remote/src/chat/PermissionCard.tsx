import { useState, type KeyboardEvent } from "react";
import type { RemotePermission } from "@ataraxia/remote-core";
import { Button } from "../ui/primitives";

const ROW =
  "flex min-h-11 w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left text-[14px] text-ink transition-colors hover:bg-line active:bg-line focus-visible:bg-line disabled:opacity-40";

function Digit({ n }: { n: number }) {
  return <span className="w-4 flex-none text-right font-mono text-[13px] text-muted tabular-nums">{n}.</span>;
}

/**
 * Mirrors Ataraxia desktop's `PermissionPrompt.tsx`: sits in the composer's place as a calm
 * `.cg-field` tint card with numbered rows (Yes, No, No + give instructions, Always allow).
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
        className="mx-auto w-full max-w-[840px] px-4 pb-4 pt-2 sm:px-8 safe-bottom"
      >
        <div className="cg-field rounded-lg bg-tint px-4 py-3.5">
          <p className="text-[12.5px] font-semibold text-muted-strong">Question from agent</p>
          <div className="mt-2.5 space-y-4">
            {questions.map((question) => (
              <fieldset key={question.question} className="space-y-1.5">
                <legend className="text-[14px] font-medium text-ink">{question.question}</legend>
                {question.options.map((option) => {
                  const chosen = (picked[question.question] ?? []).includes(option.label);
                  return (
                    <label
                      key={option.label}
                      className="flex min-h-11 cursor-pointer items-start gap-3 rounded-md border border-line bg-panel px-3 py-2.5 transition-colors has-[:checked]:border-accent has-[:checked]:bg-accent-bg"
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
                        <span className="block text-[14px] font-medium text-ink">{option.label}</span>
                        {option.description ? (
                          <span className="mt-0.5 block text-[12.5px] text-muted">{option.description}</span>
                        ) : null}
                      </span>
                    </label>
                  );
                })}
              </fieldset>
            ))}
          </div>
          {error ? (
            <p role="alert" className="mt-2.5 text-[13px] text-del-fg">
              {error}
            </p>
          ) : null}
          <div className="mt-3.5 flex items-center gap-2">
            <Button
              variant="primary"
              size="sm"
              className="min-h-11 flex-1 sm:flex-none"
              disabled={!complete || busy}
              onClick={() =>
                void run(true, {
                  answers: Object.fromEntries(Object.entries(picked).map(([q, labels]) => [q, labels.join(", ")])),
                })
              }
            >
              Send answer
            </Button>
            <Button variant="quiet" size="sm" className="min-h-11" disabled={busy} onClick={() => void run(false)}>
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
      className="mx-auto w-full max-w-[840px] px-4 pb-4 pt-2 sm:px-8 safe-bottom"
    >
      <div className="cg-field rounded-lg bg-tint px-4 py-3.5">
        <p className="text-[12.5px] font-semibold text-muted-strong">Permission needed</p>
        {longDetail ? (
          <details className="mt-2 rounded-md bg-panel px-3 py-2">
            <summary className="cursor-pointer text-[12.5px] text-ink">
              Request details
              <span className="mt-1 block truncate font-mono text-[12px] text-muted-strong">{detail.slice(0, 140)}…</span>
            </summary>
            <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-[12px] text-muted-strong [overflow-wrap:anywhere]">
              {detail}
            </pre>
          </details>
        ) : (
          <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md bg-panel px-3 py-2 font-mono text-[12px] text-muted-strong [overflow-wrap:anywhere]">
            {detail}
          </pre>
        )}

        {error ? (
          <p role="alert" className="mt-2 text-[13px] text-del-fg">
            {error}
          </p>
        ) : null}

        {editing ? (
          <div className="mt-3 space-y-2.5">
            <label className="block">
              <span className="sr-only">Instructions for the agent</span>
              <textarea
                autoFocus
                rows={2}
                value={instruction}
                onChange={(event) => setInstruction(event.target.value)}
                placeholder="Tell the agent what to do instead…"
                className="block w-full resize-none rounded-md border border-line-strong bg-panel px-3 py-2 text-[14px] text-ink placeholder:text-muted"
              />
            </label>
            <div className="flex items-center gap-2">
              <Button
                variant="primary"
                size="sm"
                className="min-h-11"
                disabled={busy || !instruction.trim()}
                onClick={() => void run(false, { instruction: instruction.trim() })}
              >
                Send instructions
              </Button>
              <Button variant="quiet" size="sm" className="min-h-11" disabled={busy} onClick={() => setEditing(false)}>
                Back
              </Button>
            </div>
          </div>
        ) : (
          <div className="mt-2.5 space-y-0.5">
            <button type="button" disabled={busy} className={ROW} onClick={() => void run(true)}>
              <Digit n={1} />
              <span className="font-medium">Yes</span>
            </button>
            <button type="button" disabled={busy} className={ROW} onClick={() => void run(false)}>
              <Digit n={2} />
              <span className="font-medium">No</span>
            </button>
            <button type="button" disabled={busy} className={ROW} onClick={() => setEditing(true)}>
              <Digit n={3} />
              <span className="font-medium">No, give instructions</span>
            </button>
            {request.allowAlways ? (
              <button type="button" disabled={busy} className={ROW} onClick={() => void run(true, { remember: true })}>
                <Digit n={4} />
                <span className="line-clamp-2 min-w-0 font-medium [overflow-wrap:anywhere]">{request.allowAlways}</span>
              </button>
            ) : null}
          </div>
        )}
      </div>
    </section>
  );
}
