import type { Overview } from "@ataraxia/remote-core";
import { ArrowDown, ChevronLeft, Clock, Copy, GitBranch, Link2, MoreHorizontal, Share2, Square } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AsciiMark } from "../../../desktop/src/chat/AsciiMark";
import { Composer } from "../chat/Composer";
import { PermissionCard } from "../chat/PermissionCard";
import { toMarkdown } from "../chat/export";
import { Transcript } from "../chat/Transcript";
import { useConnection } from "../lib/connection";
import { PROVIDER_LABELS, isBusy } from "../lib/format";
import { back } from "../lib/route";
import { copyText, exportFile, fileName, sessionLink } from "../lib/share";
import { useChat } from "../lib/useChat";
import { ConnectionPill } from "../ui/ConnectionBar";
import { Meters } from "../ui/Meters";
import { useMenuSource, useMenus, type MenuItem } from "../ui/menu";
import { useSnackbar } from "../ui/snackbar";
import { ProviderMark } from "../ui/ProviderMark";
import { AtaraxiaMark, Button, Loader, Notice, Screen } from "../ui/primitives";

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
  const snackbar = useSnackbar();
  const menus = useMenus();

  const share = useCallback(async () => {
    const result = await exportFile(fileName(state.title || "conversation", "md"), toMarkdown(state.title, state.items));
    if (result === "downloaded") snackbar.show("Saved as a Markdown file");
  }, [state.title, state.items, snackbar]);

  const chatItems = useCallback(
    (extra: MenuItem[] = []): MenuItem[] => {
      const list: MenuItem[] = [
        ...extra,
        { id: "share", label: "Share conversation", icon: <Share2 className="size-4" />, run: () => void share() },
        {
          id: "link",
          label: "Copy link",
          icon: <Link2 className="size-4" />,
          run: () => void copyText(sessionLink(id)).then((done) => snackbar.show(done ? "Link copied" : "Could not copy the link")),
        },
        { id: "latest", label: "Jump to latest", icon: <ArrowDown className="size-4" />, run: () => jumpToLatest() },
      ];
      if (busy) {
        list.push({ kind: "separator", id: "danger" });
        list.push({
          id: "stop",
          label: "Stop agent",
          icon: <Square className="size-4" />,
          danger: true,
          run: () => void cancel().then(() => snackbar.show("Stopped the agent"), () => snackbar.show("Could not stop the agent")),
        });
      }
      return list;
    },
    [share, busy, cancel, id, snackbar],
  );

  useMenuSource("message", {
    items: (messageId) => {
      const found = state.items.find((item) => item.kind === "message" && item.id === messageId);
      const text = found && found.kind === "message" ? found.text : "";
      return chatItems(
        text
          ? [{ id: "copy", label: "Copy message", icon: <Copy className="size-4" />, run: () => void copyText(text).then((done) => snackbar.show(done ? "Copied" : "Could not copy")) }]
          : [],
      );
    },
  });
  useMenuSource("chat", { items: () => chatItems() });

  return (
    <Screen className="bg-panel">
      <header
        className="safe-top z-10 flex-none border-b border-line bg-[var(--cg-glass)] backdrop-blur-xl"
        data-menu="chat:"
      >
        <div className="flex min-h-14 items-center gap-1 px-1.5 sm:px-5">
          <button
            type="button"
            aria-label="Back to sessions"
            onClick={back}
            className="cg-bar-button -mr-1 gap-0.5 pl-1 pr-2 lg:hidden"
          >
            <ChevronLeft aria-hidden="true" className="size-5" strokeWidth={2.3} />
            <span className="text-[15px] font-medium">Sessions</span>
          </button>
          <div className="flex min-w-0 flex-1 items-center gap-2.5 pl-1">
            {chat ? (
              <span className="grid size-8 shrink-0 place-items-center rounded-xl border border-line bg-tint">
                <ProviderMark provider={chat.provider} size={16} />
              </span>
            ) : null}
            <div className="min-w-0 flex-1">
              <h1 className="truncate text-[15px] font-semibold leading-tight tracking-[-0.015em] text-ink">
                {state.title || "Coding session"}
              </h1>
              {contextLabel || chat ? (
                <p className="mt-0.5 truncate text-[12px] leading-tight text-muted">
                  {[chat ? PROVIDER_LABELS[chat.provider] : null, contextLabel].filter(Boolean).join(" · ")}
                </p>
              ) : null}
            </div>
          </div>
          {status.kind !== "connected" ? <ConnectionPill /> : null}
          {state.loaded ? <Meters provider={chat?.provider ?? null} contextUsage={state.contextUsage} /> : null}
          <button
            type="button"
            aria-label="More actions"
            aria-haspopup="menu"
            onClick={(event) => menus.openFrom(event.currentTarget, chatItems(), state.title || "Conversation")}
            className="cg-bar-button w-11 justify-center px-0 text-muted-strong"
          >
            <MoreHorizontal aria-hidden="true" className="size-5" />
          </button>
        </div>
      </header>

      <div className="relative flex min-h-0 flex-1 flex-col" data-selectable>
        <div aria-hidden="true" className="pointer-events-none absolute inset-0">
          <AsciiMark mark={emptyChat} />
        </div>
        <div
          ref={scroller}
          className="cg-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain"
          onScroll={(event) => {
            const element = event.currentTarget;
            const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
            stuck.current = distance < 80;
            setAtBottom(distance < 80);
          }}
        >
          <div className="mx-auto flex min-h-full w-full max-w-[760px] flex-col px-4 py-6 sm:px-8">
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
                  <div role="status" className="flex flex-col items-center gap-3 text-center">
                    <Loader label={connected ? "Opening session" : "Waiting for your computer"} />
                    <p className="text-[13.5px] text-muted">
                      {connected ? "Opening session…" : "Waiting for your computer…"}
                    </p>
                  </div>
                )}
              </div>
            ) : emptyChat ? (
              <div className="mx-auto my-auto max-w-[460px] px-4 py-12 text-center">
                <div className="mx-auto mb-5 grid size-14 place-items-center rounded-[18px] border border-line bg-panel shadow-pop">
                  {chat ? <ProviderMark provider={chat.provider} size={26} /> : <AtaraxiaMark size={28} />}
                </div>
                <h2 className="text-[26px] font-semibold leading-tight tracking-[-0.025em] text-ink sm:text-[28px]">
                  What shall we build?
                </h2>
                {contextLabel ? (
                  <p className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-line bg-panel/90 px-3 py-1 font-mono text-[12px] text-muted-strong shadow-lift backdrop-blur-sm">
                    <GitBranch aria-hidden="true" className="size-3 text-accent" />
                    <span>{contextLabel}</span>
                  </p>
                ) : null}
              </div>
            ) : (
              <>
                <div className="mb-6 flex items-center gap-2 text-[12px] text-muted">
                  <span className="rounded-full bg-tint px-2.5 py-0.5 font-semibold text-muted-strong">Coding session</span>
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
            className="cg-rise absolute bottom-4 right-4 inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line-strong bg-[var(--cg-glass-panel)] px-4 text-[13px] font-semibold text-ink shadow-pop backdrop-blur-md transition-transform active:scale-95 sm:right-6"
          >
            <ArrowDown aria-hidden="true" className="size-4 text-accent" />
            Latest
          </button>
        ) : null}
      </div>

      {state.error && state.loaded ? (
        <div className="mx-auto w-full max-w-[760px] px-4 pb-2 sm:px-8">
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-2xl border border-red/25 bg-del px-4 py-3 text-[13px] text-del-fg shadow-lift"
          >
            <span className="min-w-0 break-words">{state.error}</span>
            <button type="button" className="min-h-8 shrink-0 rounded-lg px-2 font-semibold underline" onClick={dismiss}>
              Dismiss
            </button>
          </div>
        </div>
      ) : null}

      {state.queue.length > 0 && !state.pending ? (
        <ul aria-label="Queued messages" className="mx-auto w-full max-w-[800px] space-y-1.5 px-4 pb-1 sm:px-8">
          {state.queue.map((message) => (
            <li
              key={message.id}
              className="flex items-center gap-2 rounded-2xl border border-dashed border-line-strong bg-tint/80 px-4 py-2.5 text-[13px] text-muted-strong"
            >
              <Clock aria-hidden="true" className="size-3.5 shrink-0 text-accent" />
              <span className="min-w-0 truncate">Queued · {message.text}</span>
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
