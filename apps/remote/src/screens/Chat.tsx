import type { Overview, RemoteProvider } from "@ataraxia/remote-core";
import { ArrowDown, ChevronLeft, Copy, GitBranch, Link2, MoreHorizontal, Share2, Square } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AsciiMark } from "../../../desktop/src/chat/AsciiMark";
import { PlanComposerBar } from "../../../desktop/src/chat/PlanComposerBar";
import {
  formatApprovalPrompt,
  formatComposerReferencesPrompt,
  formatPlanCommentsPrompt,
  loadPlanComments,
  savePlanComments,
  type ComposerReference,
  type PlanComment,
} from "../../../desktop/src/lib/planExecute";
import { agentChoices } from "../chat/agents";
import { Composer } from "../chat/Composer";
import { activeRun, ModeRow } from "../chat/ModeRow";
import type { PlanActions } from "../chat/PlanBlocks";
import { PermissionCard } from "../chat/PermissionCard";
import { QueuedMessages } from "../chat/QueuedMessages";
import { toMarkdown } from "../chat/export";
import { Transcript } from "../chat/Transcript";
import { useConnection } from "../lib/connection";
import { PROVIDER_LABELS, isBusy } from "../lib/format";
import { back, go } from "../lib/route";
import { copyText, exportFile, fileName, sessionLink } from "../lib/share";
import { useChat } from "../lib/useChat";
import { useWork } from "../lib/useWork";
import { BranchSheet, type WorktreeChoice } from "../ui/BranchSheet";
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

export function Chat({
  id,
  overview = null,
  onReloadOverview,
}: {
  id: string;
  overview?: Overview | null;
  onReloadOverview?: () => Promise<void>;
}) {
  const { call } = useConnection();
  const {
    state,
    send,
    cancel,
    answer,
    configure,
    removeQueued,
    moveQueued,
    setQueuePaused,
    sendQueuedNow,
    reload,
    dismiss,
    connected,
  } = useChat(id);
  const { work, reload: reloadWork } = useWork(id, state.chat);
  const [comments, setComments] = useState<PlanComment[]>(() => loadPlanComments(id));
  const [references, setReferences] = useState<ComposerReference[]>([]);
  useEffect(() => savePlanComments(id, comments), [id, comments]);
  const scroller = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  const [branchesOpen, setBranchesOpen] = useState(false);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && stuck.current) {
      element.scrollTop = element.scrollHeight;
    }
  }, [state.items, state.pending, state.status, work?.runs]);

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

  const modelEfforts = useMemo(() => {
    const options = state.options;
    if (!options) return [];
    const wanted = chat?.model ?? options.defaultModel ?? null;
    const chosen = wanted ? options.models.find((item) => item.id === wanted) : undefined;
    if (chosen?.efforts && chosen.efforts.length > 0) {
      return chosen.efforts;
    }
    return options.efforts ?? [];
  }, [state.options, chat?.model]);

  const handlePickModel = useCallback(
    (nextModel: string | null) => {
      const currentEffort = chat?.effort ?? null;
      let nextEffort = currentEffort;
      if (currentEffort && state.options) {
        const wanted = nextModel ?? state.options.defaultModel ?? null;
        const chosen = wanted ? state.options.models.find((item) => item.id === wanted) : undefined;
        if (chosen?.efforts && chosen.efforts.length > 0 && !chosen.efforts.includes(currentEffort)) {
          nextEffort = null;
        }
      }
      void configure(nextModel, nextEffort).catch(() => undefined);
    },
    [chat?.effort, configure, state.options],
  );

  const handlePickEffort = useCallback(
    (nextEffort: string | null) => {
      void configure(chat?.model ?? null, nextEffort).catch(() => undefined);
    },
    [chat?.model, configure],
  );

  const agents = useMemo(() => agentChoices(overview, chat), [overview, chat]);

  const handlePickAgent = useCallback(
    async (provider: RemoteProvider, profile: string | null) => {
      if (!chat) return;
      try {
        // A new harness starts with no profile, so the profile is chosen after it.
        if (provider !== chat.provider) {
          await call("chat.switchProvider", { sessionId: id, provider });
        }
        if (profile !== (provider === chat.provider ? (chat.profile ?? null) : null)) {
          await call("chat.setProfile", { sessionId: id, profile });
        }
        await reload();
        if (onReloadOverview) void onReloadOverview();
        snackbar.show(provider === chat.provider ? "Profile changed" : `Moved to ${PROVIDER_LABELS[provider]}`);
      } catch (reason) {
        const raw = reason instanceof Error ? reason.message : "Could not change the agent.";
        snackbar.show(/Unknown request/i.test(raw) ? "Update Ataraxia on your computer to change the agent from here." : raw);
      }
    },
    [call, chat, id, onReloadOverview, reload, snackbar],
  );

  const handleSelectWorktree = useCallback(
    async (choice: WorktreeChoice) => {
      if (choice.worktreeId === chat?.worktreeId) {
        return;
      }
      const existing = overview?.chats
        .filter((item) => item.worktreeId === choice.worktreeId && (!chat?.workspaceId || item.workspaceId === chat.workspaceId))
        .sort((a, b) => (b.lastOpenedAt ?? b.updatedAt).localeCompare(a.lastOpenedAt ?? a.updatedAt))[0];
      if (existing && !choice.created) {
        snackbar.show(`Switched to ${choice.branch ?? "worktree"}`);
        go(`/chat/${existing.id}`);
        return;
      }
      const provider = chat?.provider ?? overview?.providers.find((item) => item.available && item.kind !== "fake")?.kind;
      if (!provider) {
        go("/new");
        return;
      }
      const { sessionId } = await call("chat.create", {
        repositoryId: choice.repositoryId,
        worktreeId: choice.worktreeId,
        provider,
        workspaceId: chat?.workspaceId ?? undefined,
      });
      if (onReloadOverview) {
        void onReloadOverview();
      }
      snackbar.show(choice.created ? `Created worktree ${choice.branch ?? ""}`.trim() : `Started session on ${choice.branch ?? "worktree"}`);
      go(`/chat/${sessionId}`);
    },
    [call, chat?.provider, chat?.workspaceId, chat?.worktreeId, onReloadOverview, overview, snackbar],
  );

  const run = activeRun(work);
  const runComments = run ? comments.filter((item) => item.runId === run.id) : [];

  const report = useCallback(
    (reason: unknown) => snackbar.show(reason instanceof Error ? reason.message : "Could not do that."),
    [snackbar],
  );

  async function resolveComments(draft: string, clearDraft: () => void) {
    if (!run || runComments.length === 0) return;
    const version = run.plan?.version ?? runComments[0]!.version;
    try {
      await send(formatPlanCommentsPrompt(run.plan?.title ?? "Plan", version, runComments, draft));
      setComments((current) => current.filter((item) => item.runId !== run.id));
      clearDraft();
    } catch (reason) {
      report(reason);
    }
  }

  const plan: PlanActions = {
    comments,
    busy,
    onAddComment: (comment) =>
      setComments((current) => [...current, { ...comment, id: crypto.randomUUID(), createdAt: new Date().toISOString() }]),
    onRemoveComment: (commentId) => setComments((current) => current.filter((item) => item.id !== commentId)),
    onExecute: (target) => {
      const title = target.plan?.title;
      if (!title) return;
      void (async () => {
        await call("chat.approvePlan", { sessionId: id, runId: target.id });
        setComments((current) => current.filter((item) => item.runId !== target.id));
        await reloadWork();
        await send(formatApprovalPrompt(title, target.steps.length));
      })().catch(report);
    },
    onAddReference: (ref) => {
      setReferences((current) => {
        const same = JSON.stringify(ref);
        return current.some(({ id: _, ...other }) => JSON.stringify(other) === same)
          ? current
          : [...current, { ...ref, id: crypto.randomUUID() }];
      });
      snackbar.show("Added to your next message");
    },
    loadDiff: (sessionId, runId, stepId, repo, path) =>
      call("chat.planDiff", {
        sessionId,
        runId,
        stepId,
        worktreeId: repo.worktreeId,
        baseRev: repo.baseRev,
        headRev: repo.headRev,
        path,
      }),
  };

  async function sendWithReferences(text: string, images: Parameters<typeof send>[1]) {
    await send(formatComposerReferencesPrompt(references, text), images);
    setReferences([]);
  }

  const share = useCallback(async () => {
    const result = await exportFile(fileName(state.title || "conversation", "md"), toMarkdown(state.title, state.items));
    if (result === "downloaded") snackbar.show("Saved as a Markdown file");
  }, [state.title, state.items, snackbar]);

  const chatItems = useCallback(
    (extra: MenuItem[] = []): MenuItem[] => {
      const list: MenuItem[] = [
        ...extra,
        ...(overview && chat
          ? [{ id: "branches", label: "Switch branch / worktree", icon: <GitBranch className="size-4" />, run: () => setBranchesOpen(true) }]
          : []),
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
    [share, busy, cancel, id, snackbar, overview, chat],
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
                overview && chat ? (
                  <button
                    type="button"
                    aria-label="Switch branch or worktree"
                    onClick={() => setBranchesOpen(true)}
                    className="mt-0.5 inline-flex max-w-full items-center gap-1 truncate rounded-md text-left text-[12px] leading-tight text-muted transition-colors hover:text-ink"
                  >
                    <span className="truncate">
                      {[chat ? PROVIDER_LABELS[chat.provider] : null, contextLabel].filter(Boolean).join(" · ")}
                    </span>
                  </button>
                ) : (
                  <p className="mt-0.5 truncate text-[12px] leading-tight text-muted">
                    {[chat ? PROVIDER_LABELS[chat.provider] : null, contextLabel].filter(Boolean).join(" · ")}
                  </p>
                )
              ) : null}
            </div>
          </div>
          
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
                  <button
                    type="button"
                    onClick={() => overview && setBranchesOpen(true)}
                    className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-line bg-panel/90 px-3 py-1 font-mono text-[12px] text-muted-strong shadow-lift backdrop-blur-sm transition-colors hover:border-line-strong hover:text-ink active:scale-95"
                  >
                    <GitBranch aria-hidden="true" className="size-3 text-accent" />
                    <span>{contextLabel}</span>
                  </button>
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
                  runs={work?.runs}
                  plan={plan}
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

      {state.queue.items.length > 0 && !state.pending ? (
        <QueuedMessages
          queue={state.queue}
          disabled={!connected || !state.loaded}
          onSendNow={sendQueuedNow}
          onRemove={removeQueued}
          onMove={moveQueued}
          onSetPaused={setQueuePaused}
        />
      ) : null}

      {work && !state.pending ? (
        <ModeRow sessionId={id} work={work} disabled={!connected || !state.loaded} onChanged={reloadWork} />
      ) : null}

      {state.pending ? (
        <PermissionCard
          key={state.pending.requestId}
          request={state.pending}
          onAnswer={(allow, options) => answer(state.pending!.requestId, allow, options)}
        />
      ) : (
        <Composer
          sessionId={id}
          provider={chat?.provider ?? null}
          profile={chat?.profile ?? null}
          agents={agents}
          agentLocked={chat?.multitask === true}
          onPickAgent={(provider, profile) => void handlePickAgent(provider, profile)}
          model={chat?.model ?? null}
          models={state.options?.models ?? []}
          effort={chat?.effort ?? null}
          efforts={modelEfforts}
          busy={busy}
          disabled={!connected || !state.loaded}
          onSend={sendWithReferences}
          hasContext={references.length > 0}
          bar={(draft, clearDraft) => (
            <div className="cg-work">
              <PlanComposerBar
                comments={runComments}
                references={references}
                disabled={!connected || !state.loaded}
                onClearComments={() => setComments((current) => current.filter((item) => item.runId !== run?.id))}
                onRemoveReference={(refId) => setReferences((current) => current.filter((item) => item.id !== refId))}
                onResolveComments={() => void resolveComments(draft, clearDraft)}
              />
            </div>
          )}
          onStop={() => void cancel().catch(() => undefined)}
          onPickModel={handlePickModel}
          onPickEffort={handlePickEffort}
        />
      )}

      <BranchSheet
        open={branchesOpen}
        overview={overview}
        workspaceId={chat?.workspaceId ?? overview?.workspaces[0]?.id ?? null}
        initialRepositoryId={chat?.repositoryId ?? null}
        initialWorktreeId={chat?.worktreeId ?? null}
        onClose={() => setBranchesOpen(false)}
        onReloadOverview={onReloadOverview ?? (async () => undefined)}
        onSelected={handleSelectWorktree}
      />
    </Screen>
  );
}
