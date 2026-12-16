import { Check, EyeOff, Loader2, Pencil, TextSelect } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChatPanel } from "../chat/ChatPanel";
import type { ConversationJump } from "../lib/search";
import { Markdown } from "../chat/Markdown";
import {
  agentGetOptions,
  agentGetSnapshot,
  agentPrompt,
  listenAgentEvents,
  type ModelChoice,
  type ProviderDescriptor,
} from "../lib/agent";
import { btwAllowEdits, btwList, btwSession, btwStart, type BtwContextItem, type BtwTask } from "../lib/insights";
import { errorText, useInsightEvents } from "../lib/useInsightEvents";
import type { ChatSession } from "../lib/workspace";
import { Dialog, Tip } from "../ui/Overlay";
import { QuietSelect } from "../ui/QuietSelect";
import { doneInAtaraxia, lastAnswer, withoutActions } from "./answer";
import { contextChip } from "./contextChip";
import { decodePick, modelChoices, startingChoice } from "./models";

type Phase = "ask" | "running" | "done" | "failed";

const MODEL_KEY = "ataraxia.btwModel";

function remembered(): string | null {
  try {
    return window.localStorage.getItem(MODEL_KEY);
  } catch {
    return null;
  }
}

/**
 * The BTW bar, in the manner of Spotlight: summoned by shortcut only, one wide rounded field with
 * nothing in it but its placeholder and, joined to its body, the choice of which model runs the
 * question. It answers below the bar. It can also comment on a component, change a priority, or
 * generate decisions or a diagram, but only when asked. Each completed reply adds a short summary
 * of the latest question and answer to the main chat queue, unless the BTW is private (its own
 * shortcut): then nothing of it reaches the main chat, and its border says so.
 *
 * It may edit files and run commands by default; the pencil makes one question read-only.
 */
export function BtwPalette({
  isOpen,
  onClose,
  session,
  space,
  item,
  others,
  providers,
  resume,
  jumpTo,
  private: privateRequested = false,
  worktreeId = null,
  onError,
}: {
  isOpen: boolean;
  /** A private BTW: its replies never go to the main chat. */
  private?: boolean;
  /** The worktree on screen, so BTW runs on the current branch. */
  worktreeId?: string | null;
  onClose: () => void;
  session: ChatSession | null;
  space: string;
  item: BtwContextItem | null;
  /** What the other spaces have open (file, decision, diagram), so it is known from any of them. */
  others: BtwContextItem[];
  providers: ProviderDescriptor[];
  /** A past investigation to reopen, from the session's history. */
  resume: BtwTask | null;
  jumpTo?: ConversationJump;
  onError: (message: string) => void;
}) {
  // What the question is about is fixed when the bar opens: a click in the editor behind it, or a
  // selection that clears, must not change it.
  const [asked, setAsked] = useState<{ item: BtwContextItem | null; others: BtwContextItem[] }>({ item, others });
  const [question, setQuestion] = useState("");
  const [phase, setPhase] = useState<Phase>("ask");
  const [answer, setAnswer] = useState("");
  const [task, setTask] = useState<BtwTask | null>(null);
  const [expanded, setExpanded] = useState<ChatSession | null>(null);
  const [live, setLive] = useState<ModelChoice[]>([]);
  // Only a pick the user made is kept; until then the BTW follows the model the chat is on.
  const [picked, setPicked] = useState<string | null>(remembered);
  const [choice, setChoice] = useState("");
  // Whether the question may edit files and run commands. On by default; off, it only looks.
  const [mayEdit, setMayEdit] = useState(true);
  const [allowing, setAllowing] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const sessionId = session?.id ?? null;

  const options = useMemo(
    () => modelChoices(providers, session, live, import.meta.env.DEV),
    [providers, session, live],
  );

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    setAsked({ item, others });
    setQuestion("");
    setPhase("ask");
    setAnswer("");
    setTask(null);
    setExpanded(null);
    setMayEdit(true);
    if (resume) {
      setTask(resume);
      void btwSession(resume.id)
        .then(setExpanded)
        .catch((err: unknown) => onError(errorText(err)));
      return;
    }
    if (sessionId) {
      void agentGetOptions(sessionId)
        .then((found) => setLive(found.models))
        .catch(() => setLive([]));
    }
    requestAnimationFrame(() => input.current?.focus());
    // `item` and `others` are read once, as the bar opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, resume, sessionId, onError]);

  // What runs it: the user's own pick if it is still on offer, else the model the chat uses now.
  useEffect(() => {
    setChoice(startingChoice(options, session, picked));
  }, [options, session, picked]);

  function pickModel(value: string) {
    setPicked(value);
    try {
      window.localStorage.setItem(MODEL_KEY, value);
    } catch {
      // Not remembering the choice is harmless.
    }
  }

  // A reopened BTW keeps the privacy it was started with.
  const isPrivate = resume ? resume.return_policy === "manual" : privateRequested;

  // The answer streams in through the same events as any conversation.
  const taskSession = task?.session_id ?? null;
  useEffect(() => {
    if (!taskSession || expanded) {
      return;
    }
    let disposed = false;
    let unlisten: (() => void) | null = null;
    const refresh = async () => {
      try {
        const snapshot = await agentGetSnapshot(taskSession);
        if (!disposed) {
          setAnswer(lastAnswer(snapshot.items));
        }
      } catch {
        // The conversation may not be started yet; the next event retries.
      }
    };
    void listenAgentEvents((event) => {
      if (event.type === "usage" || event.sessionId !== taskSession) {
        return;
      }
      if (event.type === "delta" && event.role === "assistant") {
        setAnswer((text) => text + event.text);
      } else if (event.type === "turnDone") {
        setPhase(event.ok ? "done" : "failed");
        void refresh();
      } else if (event.type === "error") {
        setPhase("failed");
        setAnswer(event.message);
      }
    }).then((stop) => {
      if (disposed) {
        stop();
      } else {
        unlisten = stop;
      }
    });
    void refresh();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [taskSession, expanded]);

  // What BTW did in Ataraxia, and whether the main chat has heard, arrive after the answer does.
  const taskId = task?.id ?? null;
  const refreshTask = useCallback(async () => {
    if (!sessionId || !taskId) {
      return;
    }
    try {
      const latest = (await btwList(sessionId)).find((candidate) => candidate.id === taskId);
      if (latest) {
        setTask(latest);
      }
    } catch {
      // The next event tries again.
    }
  }, [sessionId, taskId]);
  useInsightEvents((event) => {
    if (event.type === "btw" && event.taskId === taskId) {
      void refreshTask();
    }
  });
  useEffect(() => {
    if (phase === "done") {
      void refreshTask();
    }
  }, [phase, refreshTask]);

  /** `edit` lets this question change files; without it BTW only reads and answers. */
  async function submit(edit = mayEdit) {
    const text = question.trim();
    if (!sessionId || !text || phase === "running") {
      return;
    }
    setPhase("running");
    setAnswer("");
    setTask(null);
    const pick = choice ? decodePick(choice) : null;
    try {
      const started = await btwStart(
        sessionId,
        edit ? "change" : "ask",
        text,
        { space, item: asked.item, active: asked.others },
        isPrivate ? "manual" : "on-completion",
        edit,
        pick?.provider ?? null,
        pick?.model ?? null,
        worktreeId,
      );
      setTask(started);
      setQuestion("");
      if (edit) {
        // A change asks for approvals and shows what it did, which the full conversation does.
        setExpanded(await btwSession(started.id));
      }
    } catch (err) {
      setPhase("ask");
      onError(errorText(err));
    }
  }

  /** A read-only BTW the developer now wants to make a change: it restarts with write access and goes on. */
  async function allowEdits() {
    if (!task || !expanded || allowing) {
      return;
    }
    setAllowing(true);
    try {
      const updated = await btwAllowEdits(task.id);
      setExpanded(updated);
      await agentPrompt(updated.id, "You may now edit files in this worktree. Go ahead and make the change we discussed, then finish with a short summary of what you changed.");
    } catch (err) {
      onError(errorText(err));
    } finally {
      setAllowing(false);
    }
  }

  if (expanded) {
    return (
      <Dialog
        className={`${EXPANDED_WIDTH} ${isPrivate ? PRIVATE_BORDER : ""}`}
        isOpen={isOpen}
        label={isPrivate ? "Private BTW conversation" : "BTW conversation"}
        size="lg"
        placement="center"
        onClose={onClose}
      >
        <div className="flex h-[84vh] min-h-0 w-full flex-col">
          <div className="flex items-center gap-3 border-b border-cg-line px-5 py-3 text-small text-cg-muted-strong">
            <span className="min-w-0 flex-1 truncate font-medium text-cg-ink">{expanded.title}</span>
            {expanded.kind === "btw" && task ? (
              <button
                className="flex flex-none items-center gap-1.5 rounded-cg-md border border-cg-line-strong px-2.5 py-1 text-small text-cg-ink hover:bg-cg-tint disabled:opacity-50"
                disabled={allowing}
                title="Let this conversation edit files in the worktree and make the change"
                type="button"
                onClick={() => void allowEdits()}
              >
                <Pencil aria-hidden="true" size={12} />
                {allowing ? "Allowing…" : "Allow edits"}
              </button>
            ) : null}
            <span className="flex-none">{expanded.kind === "delegate" ? "Can edit files" : "Read-only"}</span>
            {isPrivate ? <PrivateNote /> : task ? <MainChatNote task={task} /> : null}
          </div>
          <div className="min-h-0 flex-1">
            <ChatPanel
              bare
              jumpTo={jumpTo}
              contextLabel={null}
              provider={providers.find((candidate) => candidate.kind === expanded.provider) ?? null}
              session={expanded}
              onSessionChange={setExpanded}
            />
          </div>
        </div>
      </Dialog>
    );
  }

  const done = doneInAtaraxia(task?.summary ?? null);
  const shown = withoutActions(answer);
  const hasResult = phase !== "ask" || Boolean(shown);
  // The bar stays bare, except to say that the question is about text the person selected.
  const chip = !resume && asked.item?.kind === "selection" ? contextChip(asked.item) : null;

  return (
    <Dialog
        className={isPrivate ? PRIVATE_BORDER : ""}
        isOpen={isOpen}
        label={isPrivate ? "Private BTW" : "BTW"}
        placement="top"
        size="lg"
        wide
        onClose={onClose}
      >
      <div className="flex w-full flex-col">
        {isPrivate ? (
          <p className="px-5 pt-3">
            <PrivateNote />
          </p>
        ) : null}
        {chip ? (
          <p
            className="flex items-center gap-1.5 truncate px-5 pt-3 text-small text-cg-muted-strong"
            title="The question is asked with this attached"
          >
            <TextSelect aria-hidden="true" className="flex-none" size={13} />
            <span className="truncate">{chip}</span>
          </p>
        ) : null}
        <form
          className="flex items-center gap-1 pr-2"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <input
            ref={input}
            aria-label="Ask about what you are looking at"
            autoComplete="off"
            className="min-w-0 flex-1 border-0 bg-transparent py-3 pl-5 text-body text-cg-ink placeholder:text-cg-muted"
            disabled={!session}
            placeholder={
              session
                ? mayEdit
                  ? "Ask or describe a change. BTW may edit files and run commands…"
                  : "Ask about what you are looking at. Read-only…"
                : "Open a chat first"
            }
            readOnly={phase === "running"}
            spellCheck={false}
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter") {
                return;
              }
              // The model list holds a search field of its own inside this form, which switches
              // off the browser's own Enter-to-submit, so Enter is handled here.
              event.preventDefault();
              if (!event.nativeEvent.isComposing) {
                // Ctrl or Cmd with Enter is the explicit "and edit files".
                void submit(mayEdit || event.metaKey || event.ctrlKey);
              }
            }}
          />
          <Tip label={mayEdit ? "BTW may edit files and run commands. Click to make this question read-only" : "Read-only. Click to let BTW edit files and run commands"}>
            <button
              aria-label="Allow BTW to edit files"
              aria-pressed={mayEdit}
              className="mr-1 grid h-7 w-7 flex-none place-items-center rounded-cg-sm text-cg-muted-strong hover:bg-cg-tint hover:text-cg-ink disabled:opacity-40 aria-pressed:bg-cg-accent-bg aria-pressed:text-cg-accent"
              disabled={!session || phase === "running"}
              type="button"
              onClick={() => setMayEdit((current) => !current)}
            >
              <Pencil aria-hidden="true" size={14} />
            </button>
          </Tip>
          <div className="flex-none">
            <QuietSelect
              aria-label="Model that runs it"
              sound
              className="max-w-[240px] rounded-cg-md px-2 py-1 text-small text-cg-muted-strong"
              disabled={!session || options.length === 0 || phase === "running"}
              options={options}
              searchable={options.length > 8}
              title="The model that answers this question"
              value={choice}
              onChange={pickModel}
            />
          </div>
        </form>

        {hasResult ? (
          <div className="flex flex-col gap-3 border-t border-cg-line px-5 py-3.5">
            <div aria-live="polite" className="max-h-[46vh] overflow-y-auto text-ui leading-6 text-cg-ink">
              {shown ? (
                <Markdown text={shown} />
              ) : phase === "running" ? (
                <span className="inline-flex items-center gap-2 text-cg-muted-strong">
                  <Loader2 aria-hidden="true" className="animate-spin" size={13} />
                  Looking at the code…
                </span>
              ) : null}
              {phase === "failed" && !shown ? <span className="text-cg-red">The investigation did not finish.</span> : null}
            </div>
            {done.length > 0 ? (
              <section aria-label="Done in Ataraxia" className="flex flex-col gap-1 rounded-cg-md bg-cg-tint px-3.5 py-2.5">
                <h3 className="text-small font-semibold text-cg-muted-strong">Done in Ataraxia</h3>
                <ul className="flex flex-col gap-0.5 text-small leading-5 text-cg-ink">
                  {done.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </section>
            ) : null}
            {task && phase === "done" && !isPrivate ? <MainChatNote task={task} /> : null}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}

/** The accent border marks a private BTW, together with the words in `PrivateNote`. */
/** The conversation takes nearly the width of the window: it is read and written like a chat, not like a bar. */
const EXPANDED_WIDTH = "w-[min(1500px,95vw)] max-w-none";

const PRIVATE_BORDER = "border-2! border-cg-accent!";

/** Says, in words, what the coloured border means. */
function PrivateNote() {
  return (
    <span className="inline-flex flex-none items-center gap-1.5 text-small font-medium text-cg-accent">
      <EyeOff aria-hidden="true" size={12} />
      Private: not sent to the main chat
    </span>
  );
}

/** Whether the latest BTW summary has been added to the main chat queue. */
export function MainChatNote({ task }: { task: BtwTask }) {
  if (task.status !== "ready") {
    return null;
  }
  const queued = task.returned_at !== null && task.returned_at >= task.updated_at;
  return queued ? (
    <span className="inline-flex flex-none items-center gap-1 text-small text-cg-green">
      <Check aria-hidden="true" size={12} />
      Latest summary queued for the main chat
    </span>
  ) : (
    <span aria-live="polite" className="flex-none text-small text-cg-muted-strong">
      The latest BTW summary has not reached the main chat queue
    </span>
  );
}
