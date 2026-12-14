import { useState } from "react";
import type { RemotePermission } from "@ataraxia/remote-core";
import { Button } from "../ui/primitives";

/** The agent is waiting: allow or deny a tool, or answer its questions. The same decision as on the computer. */
export function PermissionCard({
  request,
  onAnswer,
}: {
  request: RemotePermission;
  onAnswer: (allow: boolean, options?: { remember?: boolean; answers?: Record<string, string> }) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const questions = request.questions ?? [];

  async function run(allow: boolean, options?: { remember?: boolean; answers?: Record<string, string> }) {
    setBusy(true);
    setError(null);
    try {
      await onAnswer(allow, options);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The computer did not take the answer.");
      setBusy(false);
    }
  }

  if (questions.length > 0) {
    const complete = questions.every((question) => (picked[question.question] ?? []).length > 0);
    return (
      <section aria-label="The agent has a question" className="border-t border-line bg-panel px-4 py-3">
        <div className="space-y-4">
          {questions.map((question) => (
            <fieldset key={question.question} className="space-y-1.5">
              <legend className="text-[15px] font-medium">{question.question}</legend>
              {question.options.map((option) => {
                const chosen = (picked[question.question] ?? []).includes(option.label);
                return (
                  <label
                    key={option.label}
                    className="flex min-h-11 cursor-pointer items-start gap-3 rounded-md border border-line px-3 py-2 has-[:checked]:border-accent has-[:checked]:bg-accent-bg"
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
                      className="mt-1 size-4 accent-[var(--cg-accent)]"
                    />
                    <span>
                      <span className="block text-[15px]">{option.label}</span>
                      {option.description ? <span className="block text-[13px] text-muted">{option.description}</span> : null}
                    </span>
                  </label>
                );
              })}
            </fieldset>
          ))}
        </div>
        {error ? <p role="alert" className="mt-2 text-[14px] text-red">{error}</p> : null}
        <div className="mt-3 flex gap-2">
          <Button
            variant="primary"
            className="flex-1"
            disabled={!complete || busy}
            onClick={() =>
              void run(true, {
                answers: Object.fromEntries(Object.entries(picked).map(([question, labels]) => [question, labels.join(", ")])),
              })
            }
          >
            Send answer
          </Button>
          <Button variant="ghost" disabled={busy} onClick={() => void run(false)}>
            Skip
          </Button>
        </div>
      </section>
    );
  }

  return (
    <section aria-label="The agent needs your approval" className="border-t border-line bg-panel px-4 py-3">
      <p className="text-[15px] font-medium">
        Allow <span className="font-mono">{request.toolName}</span>?
      </p>
      <pre className="mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md bg-tint p-2.5 font-mono text-[12.5px]">
        {request.detail}
      </pre>
      {error ? <p role="alert" className="mt-2 text-[14px] text-red">{error}</p> : null}
      <div className="mt-3 flex gap-2">
        <Button variant="primary" className="flex-1" disabled={busy} onClick={() => void run(true)}>
          Allow
        </Button>
        <Button variant="danger" className="flex-1" disabled={busy} onClick={() => void run(false)}>
          Deny
        </Button>
      </div>
      {request.allowAlways ? (
        <Button variant="ghost" className="mt-1 w-full" disabled={busy} onClick={() => void run(true, { remember: true })}>
          Always allow: {request.allowAlways}
        </Button>
      ) : null}
    </section>
  );
}
