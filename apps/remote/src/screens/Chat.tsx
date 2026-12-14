import type { Overview } from "@ataraxia/remote-core";
import { ArrowDown, ArrowLeft } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Composer } from "../chat/Composer";
import { PermissionCard } from "../chat/PermissionCard";
import { Transcript } from "../chat/Transcript";
import { useConnection } from "../lib/connection";
import { PROVIDER_LABELS, isBusy } from "../lib/format";
import { back } from "../lib/route";
import { useChat } from "../lib/useChat";
import { ConnectionPill } from "../ui/ConnectionBar";
import { ProviderMark } from "../ui/ProviderMark";
import { Button, Notice, Screen } from "../ui/primitives";

function contextOf(overview: Overview | null, repositoryId?: string, worktreeId?: string): string | null {
  if (!overview || !repositoryId) return null;
  const repo = overview.repositories.find((item) => item.id === repositoryId);
  const worktree = overview.worktrees.find((item) => item.id === worktreeId);
  if (repo && worktree?.branch) return `${repo.name} · ${worktree.branch}`;
  return worktree?.branch ?? repo?.name ?? null;
}

export function Chat({ id, overview = null }: { id: string; overview?: Overview | null }) {
  const { status } = useConnection();
  const { state, send, cancel, answer, configure, reload, dismiss, connected } = useChat(id);
  const scroller = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  const [atBottom, setAtBottom] = useState(true);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && stuck.current) {
      element.scrollTop = element.scrollHeight;
    }
  }, [state.items, state.pending, state.status]);

  useEffect(() => {
    stuck.current = true;
    setAtBottom(true);
  }, [id]);

  function jumpToLatest() {
    const element = scroller.current;
    if (!element) return;
    stuck.current = true;
    setAtBottom(true);
    element.scrollTo({ top: element.scrollHeight, behavior: "smooth" });
  }

  const busy = isBusy(state.status);
  const chat = state.chat;
  const contextLabel = contextOf(overview, chat?.repositoryId, chat?.worktreeId);
  const emptyChat = state.loaded && state.items.length === 0;

  return (
    <Screen className="bg-panel">
      <header className="safe-top flex-none border-b border-line bg-panel">
        <div className="flex min-h-14 items-center gap-2 px-3 sm:px-6">
          <button
            type="button"
            aria-label="Back to sessions"
            onClick={back}
            className="grid size-10 shrink-0 place-items-center rounded-md text-muted-strong transition-colors hover:bg-tint hover:text-ink active:bg-line lg:hidden"
          >
            <ArrowLeft aria-hidden="true" className="size-4" />
          </button>
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            {chat ? <ProviderMark provider={chat.provider} size={18} /> : null}
            <div className="min-w-0 flex-1">
              <h1 className="truncate text-[14.5px] font-semibold tracking-[-0.01em] text-ink">
                {state.title || "Coding session"}
              </h1>
              {contextLabel || chat ? (
                <p className="truncate text-[12px] text-muted">
                  {[chat ? PROVIDER_LABELS[chat.provider] : null, contextLabel].filter(Boolean).join(" · ")}
                </p>
              ) : null}
            </div>
          </div>
          {status.kind !== "connected" ? <ConnectionPill /> : null}
        </div>
      </header>

      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={scroller}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
          onScroll={(event) => {
            const element = event.currentTarget;
            const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
            stuck.current = distance < 80;
            setAtBottom(distance < 80);
          }}
        >
          <div className="mx-auto flex min-h-full w-full max-w-[780px] flex-col px-4 py-6 sm:px-8">
            {!state.loaded ? (
              <div className="my-auto py-12">
                {state.error ? (
                  <Notice
                    tone="error"
                    title="Could not open this session"
                    action={<Button size="sm" onClick={() => void reload()}>Try again</Button>}
                  >
                    {state.error}
                  </Notice>
                ) : (
                  <p role="status" className="text-center text-[13px] text-muted">
                    {connected ? "Opening session…" : "Waiting for your computer…"}
                  </p>
                )}
              </div>
            ) : emptyChat ? (
              /* Matches desktop `Hero.tsx` ("What shall we build?"). */
              <div className="mx-auto my-auto max-w-[600px] px-4 py-12 text-center">
                <h2 className="text-[28px] font-semibold tracking-[-0.025em] text-ink">
                  What shall we build?
                </h2>
                {contextLabel ? <p className="mt-2 text-[13px] text-muted">{contextLabel}</p> : null}
              </div>
            ) : (
              <>
                <div className="mb-5 flex items-center gap-2 text-[12px] text-muted">
                  <span className="font-semibold">Coding session</span>
                  <span aria-hidden="true">·</span>
                  <strong className="truncate font-semibold text-ink">{state.title || "Untitled chat"}</strong>
                </div>
                <Transcript
                  sessionId={id}
                  items={state.items}
                  hiddenEarlier={state.hiddenEarlier}
                  working={state.status === "working" || state.status === "starting"}
                  waitingPermission={state.status === "waiting-permission"}
                />
              </>
            )}
          </div>
        </div>

        {!atBottom ? (
          <button
            type="button"
            aria-label="Jump to latest"
            onClick={jumpToLatest}
            className="absolute bottom-3 right-5 inline-flex min-h-9 items-center gap-1 rounded-md border border-line-strong bg-panel px-3 py-1.5 text-[12.5px] font-medium text-muted-strong shadow-lift transition-colors hover:text-ink"
          >
            <ArrowDown aria-hidden="true" className="size-3.5" />
            Latest
          </button>
        ) : null}
      </div>

      {state.error && state.loaded ? (
        <div className="mx-auto w-full max-w-[780px] px-4 pb-2 sm:px-8">
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-md bg-del px-3.5 py-2.5 text-[12.5px] text-del-fg"
          >
            <span className="min-w-0 break-words">{state.error}</span>
            <button type="button" className="shrink-0 font-medium underline" onClick={dismiss}>
              Dismiss
            </button>
          </div>
        </div>
      ) : null}

      {state.queue.length > 0 && !state.pending ? (
        <ul aria-label="Queued messages" className="mx-auto w-full max-w-[840px] space-y-1.5 px-4 pb-1 sm:px-8">
          {state.queue.map((message) => (
            <li
              key={message.id}
              className="truncate rounded-md border border-dashed border-line-strong bg-sidebar px-3.5 py-2 text-[13px] text-muted-strong"
            >
              Queued · {message.text}
            </li>
          ))}
        </ul>
      ) : null}

      {state.pending ? (
        <PermissionCard
          key={state.pending.requestId}
          request={state.pending}
          onAnswer={(allow, options) => answer(state.pending!.requestId, allow, options)}
        />
      ) : (
        <Composer
          provider={chat?.provider ?? null}
          status={state.status}
          model={chat?.model ?? null}
          models={state.options?.models ?? []}
          busy={busy}
          disabled={!connected || !state.loaded}
          onSend={send}
          onStop={() => void cancel().catch(() => undefined)}
          onPickModel={(model) => void configure(model, null).catch(() => undefined)}
        />
      )}
    </Screen>
  );
}
