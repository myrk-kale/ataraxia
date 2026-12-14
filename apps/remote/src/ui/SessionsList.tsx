import type { Overview, RemoteChat } from "@ataraxia/remote-core";
import clsx from "clsx";
import { ArrowUpRight, Circle, CircleCheck, Eye, EyeOff, Link2, Pin, PinOff, Plus, Search, Settings, Square, SquareCheckBig } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useConnection } from "../lib/connection";
import { PROVIDER_LABELS, ago, statusLabel } from "../lib/format";
import { go } from "../lib/route";
import { setMembers, useHidden, usePinned } from "../lib/prefs";
import { useSelection } from "../lib/selection";
import { copyText, sessionLink } from "../lib/share";
import { ConnectionPill } from "./ConnectionBar";
import { LargeTitleScreen } from "./LargeTitle";
import { useMenuSource, type MenuItem } from "./menu";
import { ProviderMark } from "./ProviderMark";
import { Button, Notice, RowMark } from "./primitives";
import { QuietSelect } from "./Select";
import { useSnackbar } from "./snackbar";

function sortKey(chat: RemoteChat) {
  return chat.lastOpenedAt && chat.lastOpenedAt > chat.updatedAt ? chat.lastOpenedAt : chat.updatedAt;
}

const byRecent = (a: RemoteChat, b: RemoteChat) => sortKey(b).localeCompare(sortKey(a));
const isLive = (chat: RemoteChat) => chat.status === "working" || chat.status === "starting" || chat.status === "waiting-permission";

function placeOf(data: Overview, chat: RemoteChat): string | null {
  const worktree = data.worktrees.find((item) => item.id === chat.worktreeId);
  const repo = data.repositories.find((item) => item.id === chat.repositoryId);
  if (repo && worktree?.branch) {
    return `${repo.name} · ${worktree.branch}`;
  }
  return worktree?.branch ?? repo?.name ?? null;
}

/** What the list shows: sessions that need approval first (never hidden), then pinned, then the rest. */
export function arrange(
  data: Overview,
  query: string,
  workspaceId: string | null,
  pinned: ReadonlySet<string>,
  hidden: ReadonlySet<string>,
  showHidden: boolean,
) {
  const needle = query.trim().toLowerCase();
  const inWorkspace = data.chats.filter((chat) => chat.workspaceId === workspaceId && (!needle || chat.title.toLowerCase().includes(needle)));
  const waiting = inWorkspace.filter((chat) => chat.status === "waiting-permission").sort(byRecent);
  const others = inWorkspace.filter((chat) => chat.status !== "waiting-permission");
  const shown = others.filter((chat) => showHidden || !hidden.has(chat.id));
  return {
    waiting,
    pinned: shown.filter((chat) => pinned.has(chat.id)).sort(byRecent),
    rest: shown.filter((chat) => !pinned.has(chat.id)).sort(byRecent),
    hiddenCount: others.filter((chat) => hidden.has(chat.id)).length,
    total: inWorkspace.length,
  };
}

function SessionRow({
  chat,
  data,
  selected,
  selecting,
  checked,
  pinned,
  hidden,
  index,
  grouped,
  onToggle,
}: {
  chat: RemoteChat;
  data: Overview;
  selected: boolean;
  selecting: boolean;
  checked: boolean;
  pinned: boolean;
  hidden: boolean;
  index: number;
  grouped: boolean;
  onToggle: (id: string) => void;
}) {
  const live = isLive(chat);
  const when = live ? "" : ago(sortKey(chat));
  const stateWord =
    chat.status === "waiting-permission"
      ? "needs approval"
      : chat.status === "working" || chat.status === "starting"
        ? "working"
        : chat.status === "failed"
          ? "failed"
          : null;
  const meta = [PROVIDER_LABELS[chat.provider], stateWord, placeOf(data, chat)].filter(Boolean).join(" · ");
  const className = clsx(
    "cg-row flex min-h-[60px] w-full items-start gap-2.5 px-3.5 py-2.5 text-left",
    !grouped && "rounded-md",
    checked ? "bg-accent-bg" : selected && "bg-tint",
    hidden && "opacity-60",
  );
  const body = (
    <>
      {selecting ? (
        checked ? (
          <CircleCheck aria-hidden="true" className="mt-0.5 size-[18px] shrink-0 text-accent" />
        ) : (
          <Circle aria-hidden="true" className="mt-0.5 size-[18px] shrink-0 text-control" />
        )
      ) : (
        <RowMark status={chat.status} selected={selected} />
      )}
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <strong className="block min-w-0 flex-1 truncate text-[15px] font-semibold text-ink">{chat.title || "Untitled chat"}</strong>
          {pinned ? <Pin aria-label="Pinned" className="size-3 shrink-0 translate-y-0.5 text-muted" /> : null}
          {when ? (
            <time className="shrink-0 text-[12.5px] text-muted tabular-nums" dateTime={chat.updatedAt}>
              {when}
            </time>
          ) : (
            <span className="sr-only">{statusLabel(chat.status)}</span>
          )}
        </span>
        <span className="mt-1 flex items-center gap-1.5 text-[12.5px] text-muted">
          <ProviderMark provider={chat.provider} size={12} />
          <span className="min-w-0 truncate">{meta}</span>
        </span>
      </span>
    </>
  );
  return (
    <li data-menu={`session:${chat.id}`} className="cg-rise" style={{ ["--i" as string]: Math.min(index, 10) }}>
      {selecting ? (
        <button type="button" aria-pressed={checked} onClick={() => onToggle(chat.id)} className={className}>
          {body}
        </button>
      ) : (
        <a
          href={`#/chat/${chat.id}`}
          aria-current={selected ? "page" : undefined}
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
            event.preventDefault();
            go(`/chat/${chat.id}`);
          }}
          className={className}
        >
          {body}
        </a>
      )}
    </li>
  );
}

/**
 * The sessions of one workspace. On a phone it is the main screen (large title, grouped rows,
 * pull to refresh); on a wide screen it is the sidebar. Long press, right click or "Select" to act
 * on several at once: pin, stop, or hide them on this phone (with Undo).
 */
export function SessionsList({
  data,
  error,
  loading,
  connected,
  reload,
  selectedId = null,
  workspaceId,
  onSelectWorkspace,
  variant = "sidebar",
  onSelectingChange,
}: {
  data: Overview | null;
  error: string | null;
  loading: boolean;
  connected: boolean;
  reload: () => Promise<void>;
  selectedId?: string | null;
  workspaceId: string | null;
  onSelectWorkspace: (id: string) => void;
  variant?: "screen" | "sidebar";
  onSelectingChange?: (selecting: boolean) => void;
}) {
  const { status, call } = useConnection();
  const snackbar = useSnackbar();
  const pinned = usePinned();
  const hidden = useHidden();
  const [query, setQuery] = useState("");
  const [showHidden, setShowHidden] = useState(false);
  const view = useMemo(() => (data ? arrange(data, query, workspaceId, pinned, hidden, showHidden) : null), [data, query, workspaceId, pinned, hidden, showHidden]);
  const ordered = useMemo(() => (view ? [...view.waiting, ...view.pinned, ...view.rest] : []), [view]);
  const ids = useMemo(() => ordered.map((chat) => chat.id), [ordered]);
  const selection = useSelection(ids);
  const screen = variant === "screen";

  useEffect(() => onSelectingChange?.(selection.active), [selection.active, onSelectingChange]);
  useEffect(() => () => onSelectingChange?.(false), [onSelectingChange]);

  const chatsOf = useCallback((list: readonly string[]) => (data?.chats ?? []).filter((chat) => list.includes(chat.id)), [data]);

  const pin = useCallback(
    (list: readonly string[], on: boolean) => {
      setMembers("pinned", list, on);
      snackbar.show(on ? `Pinned ${count(list.length)}` : `Unpinned ${count(list.length)}`, () => setMembers("pinned", list, !on));
    },
    [snackbar],
  );

  const hide = useCallback(
    (list: readonly string[]) => {
      setMembers("hidden", list, true);
      snackbar.show(`Hid ${count(list.length)} on this phone`, () => setMembers("hidden", list, false));
    },
    [snackbar],
  );

  const stop = useCallback(
    async (list: readonly string[]) => {
      const running = chatsOf(list).filter(isLive);
      if (running.length === 0) return;
      const results = await Promise.allSettled(running.map((chat) => call("chat.cancel", { sessionId: chat.id })));
      const failed = results.filter((result) => result.status === "rejected").length;
      snackbar.show(failed === 0 ? `Stopped ${running.length === 1 ? "1 agent" : `${running.length} agents`}` : `Could not stop ${failed} of ${running.length}`);
    },
    [call, chatsOf, snackbar],
  );

  const itemsFor = useCallback(
    (id: string): MenuItem[] => {
      const targets = selection.active && selection.selected.has(id) ? [...selection.selected] : [id];
      const chats = chatsOf(targets);
      const single = targets.length === 1;
      const allPinned = chats.length > 0 && chats.every((chat) => pinned.has(chat.id));
      const allHidden = chats.length > 0 && chats.every((chat) => hidden.has(chat.id));
      const running = chats.filter(isLive).length;
      const list: MenuItem[] = [];
      if (single) list.push({ id: "open", label: "Open", icon: <ArrowUpRight className="size-4" />, run: () => go(`/chat/${id}`) });
      list.push({
        id: "pin",
        label: allPinned ? "Unpin" : "Pin to top",
        icon: allPinned ? <PinOff className="size-4" /> : <Pin className="size-4" />,
        run: () => pin(targets, !allPinned),
      });
      if (single) {
        list.push({
          id: "link",
          label: "Copy link",
          icon: <Link2 className="size-4" />,
          run: () => void copyText(sessionLink(id)).then((done) => snackbar.show(done ? "Link copied" : "Could not copy the link")),
        });
      }
      if (!selection.active) {
        list.push({ id: "select", label: "Select", icon: <SquareCheckBig className="size-4" />, run: () => selection.begin(id) });
      }
      list.push({
        id: "hide",
        label: allHidden ? "Show again" : "Hide on this phone",
        icon: allHidden ? <Eye className="size-4" /> : <EyeOff className="size-4" />,
        run: () => (allHidden ? setMembers("hidden", targets, false) : hide(targets)),
      });
      if (running > 0) {
        list.push({ kind: "separator", id: "danger" });
        list.push({
          id: "stop",
          label: running === 1 ? "Stop agent" : `Stop ${running} agents`,
          icon: <Square className="size-4" />,
          danger: true,
          run: () => void stop(targets),
        });
      }
      return list;
    },
    [selection, chatsOf, pinned, hidden, pin, hide, stop, snackbar],
  );

  useMenuSource("session", {
    items: itemsFor,
    longPress: (id) => {
      if (selection.active) selection.toggle(id);
      else selection.begin(id);
      return true;
    },
  });

  const selectedChats = chatsOf([...selection.selected]);
  const allPinned = selectedChats.length > 0 && selectedChats.every((chat) => pinned.has(chat.id));
  const runningSelected = selectedChats.filter(isLive).length;
  const allSelected = ids.length > 0 && selection.selected.size === ids.length;

  const selectionBar = (
    <div className="flex min-h-11 items-center px-2">
      <button type="button" className="cg-bar-button" onClick={selection.exit}>
        Cancel
      </button>
      <p className="min-w-0 flex-1 truncate text-center text-[15px] font-semibold text-ink" aria-live="polite">
        {selection.selected.size} selected
      </p>
      <button type="button" className="cg-bar-button" onClick={allSelected ? selection.selectNone : selection.selectAll}>
        {allSelected ? "None" : "All"}
      </button>
    </div>
  );

  const actionBar = selection.active ? (
    <div className="cg-actionbar" role="toolbar" aria-label="Actions for the selected sessions">
      <button type="button" className="cg-action" onClick={() => pin([...selection.selected], !allPinned)}>
        {allPinned ? <PinOff aria-hidden="true" className="size-5" /> : <Pin aria-hidden="true" className="size-5" />}
        {allPinned ? "Unpin" : "Pin"}
      </button>
      <button
        type="button"
        className="cg-action"
        onClick={() => {
          const list = [...selection.selected];
          selection.exit();
          hide(list);
        }}
      >
        <EyeOff aria-hidden="true" className="size-5" />
        Hide
      </button>
      <button
        type="button"
        className="cg-action cg-action-danger"
        disabled={runningSelected === 0}
        onClick={() => {
          const list = [...selection.selected];
          selection.exit();
          void stop(list);
        }}
      >
        <Square aria-hidden="true" className="size-5" />
        Stop
      </button>
    </div>
  ) : null;

  const rows = (list: RemoteChat[], offset: number) =>
    data
      ? list.map((chat, at) => (
          <SessionRow
            key={chat.id}
            chat={chat}
            data={data}
            selected={chat.id === selectedId}
            selecting={selection.active}
            checked={selection.selected.has(chat.id)}
            pinned={pinned.has(chat.id)}
            hidden={hidden.has(chat.id)}
            index={offset + at}
            grouped={screen}
            onToggle={selection.toggle}
          />
        ))
      : null;

  const workspaceChats = data?.chats.filter((chat) => chat.workspaceId === workspaceId) ?? [];
  const search =
    workspaceChats.length > 6 ? (
      <div className={clsx("pb-3", screen ? "px-4" : "px-3")}>
        <div className="cg-field relative flex items-center rounded-lg bg-tint px-2.5">
          <Search aria-hidden="true" className="size-4 shrink-0 text-muted" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search sessions"
            aria-label="Search sessions"
            className="min-h-11 w-full border-0 bg-transparent px-2 text-[16px] text-ink outline-none placeholder:text-muted"
          />
        </div>
      </div>
    ) : null;

  const workspacePicker =
    data && data.workspaces.length > 0 ? (
      <QuietSelect
        aria-label="Workspace"
        value={workspaceId ?? ""}
        onChange={onSelectWorkspace}
        options={data.workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name }))}
        className={clsx("min-h-11 min-w-0 text-[14px] font-semibold text-cg-ink", !screen && "flex-1")}
      />
    ) : (
      <span className="min-w-0 flex-1 text-[14px] font-semibold text-ink">Ataraxia</span>
    );

  const content = !connected && !data ? (
    <div className="px-4">
      <Notice title={status.kind === "offline" ? "Computer not reachable" : "Connecting to your computer…"}>
        {status.kind === "offline"
          ? `${status.reason} Keep Ataraxia open on your computer with Remote turned on in Settings.`
          : "Establishing an end-to-end encrypted channel."}
      </Notice>
    </div>
  ) : error && !data ? (
    <div className="px-4">
      <Notice tone="error" title="Could not load sessions" action={<Button size="sm" onClick={() => void reload()}>Try again</Button>}>
        {error}
      </Notice>
    </div>
  ) : !data || !view ? (
    <p role="status" className="px-4 py-4 text-[14px] text-muted">
      Loading sessions…
    </p>
  ) : workspaceChats.length === 0 ? (
    <div className="px-4">
      <Notice title="No sessions in this workspace" action={<Button variant="primary" size="sm" onClick={() => go("/new")}>Start a session</Button>}>
        Chats in this workspace appear here.
      </Notice>
    </div>
  ) : (
    <div className="space-y-5 pb-6">
      {view.waiting.length > 0 ? (
        <section aria-label="Needs approval">
          <h2 className="cg-section-title text-amber-text">Needs approval</h2>
          <ul className={clsx(screen ? "cg-group" : "space-y-0.5 px-2")}>{rows(view.waiting, 0)}</ul>
        </section>
      ) : null}
      {view.pinned.length > 0 ? (
        <section aria-label="Pinned">
          <h2 className="cg-section-title">Pinned</h2>
          <ul className={clsx(screen ? "cg-group" : "space-y-0.5 px-2")}>{rows(view.pinned, view.waiting.length)}</ul>
        </section>
      ) : null}
      {view.rest.length > 0 ? (
        <section aria-label="Sessions">
          {view.pinned.length > 0 || view.waiting.length > 0 ? <h2 className="cg-section-title">Sessions</h2> : <h2 className="sr-only">Sessions</h2>}
          <ul className={clsx(screen ? "cg-group" : "space-y-0.5 px-2")}>{rows(view.rest, view.waiting.length + view.pinned.length)}</ul>
        </section>
      ) : null}
      {view.total > 0 && ids.length === 0 && view.hiddenCount === 0 ? (
        <p className="px-4 py-2 text-[14px] text-muted">No session matches “{query}”.</p>
      ) : null}
      {view.hiddenCount > 0 ? (
        <button type="button" className="cg-hidden-toggle" onClick={() => setShowHidden((value) => !value)} aria-pressed={showHidden}>
          {showHidden ? <EyeOff aria-hidden="true" className="size-4" /> : <Eye aria-hidden="true" className="size-4" />}
          {showHidden ? "Hide the hidden again" : `${view.hiddenCount} hidden on this phone · Show`}
        </button>
      ) : null}
      {loading ? (
        <p role="status" className="px-4 py-1 text-[12px] text-muted">
          Updating…
        </p>
      ) : null}
    </div>
  );

  if (screen) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="min-h-0 flex-1">
          <LargeTitleScreen
            title="Sessions"
            leading={<ConnectionPill />}
            trailing={
              ids.length > 0 ? (
                <button type="button" className="cg-bar-button" onClick={() => selection.begin()}>
                  Select
                </button>
              ) : null
            }
            bar={selection.active ? selectionBar : undefined}
            onRefresh={reload}
            refreshDisabled={selection.active}
            below={
              <>
                <div className="px-4 pb-2">{workspacePicker}</div>
                {search}
              </>
            }
          >
            {content}
          </LargeTitleScreen>
        </div>
        {actionBar}
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col bg-sidebar">
      <header className="safe-top flex-none border-b border-line bg-panel">
        {selection.active ? (
          selectionBar
        ) : (
          <div className="flex min-h-14 items-center gap-2 px-4">
            {workspacePicker}
            <ConnectionPill />
            <a href="#/settings" aria-label="Settings" className="grid size-11 shrink-0 place-items-center rounded-md text-muted-strong transition-colors hover:bg-tint hover:text-ink active:bg-line">
              <Settings aria-hidden="true" className="size-4" />
            </a>
          </div>
        )}
        {search}
      </header>
      <div className="flex h-[55px] flex-none items-center justify-between border-b border-line px-5 text-[12px] font-semibold text-muted-strong">
        <h1>Sessions</h1>
        {!selection.active && ids.length > 0 ? (
          <button type="button" className="min-h-11 px-1 text-[12px] font-semibold text-accent" onClick={() => selection.begin()}>
            Select
          </button>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-3">{content}</div>
      {actionBar ?? (
        <div className="safe-bottom flex-none border-t border-line p-3">
          <Button variant="primary" className="w-full" disabled={!data} onClick={() => go("/new")}>
            <Plus aria-hidden="true" className="size-4" /> New chat
          </Button>
        </div>
      )}
    </div>
  );
}

function count(n: number) {
  return n === 1 ? "1 session" : `${n} sessions`;
}


