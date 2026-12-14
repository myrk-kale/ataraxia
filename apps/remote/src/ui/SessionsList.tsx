import type { Overview, RemoteChat } from "@ataraxia/remote-core";
import { Plus, Search, Settings } from "lucide-react";
import clsx from "clsx";
import { useMemo, useState } from "react";
import { useConnection } from "../lib/connection";
import { PROVIDER_LABELS, ago, statusLabel } from "../lib/format";
import { go } from "../lib/route";
import { ConnectionPill } from "./ConnectionBar";
import { ProviderMark } from "./ProviderMark";
import { AtaraxiaMark, Button, Notice, RowMark } from "./primitives";

function sortKey(chat: RemoteChat) {
  return chat.lastOpenedAt && chat.lastOpenedAt > chat.updatedAt ? chat.lastOpenedAt : chat.updatedAt;
}

function placeOf(data: Overview, chat: RemoteChat): string | null {
  const worktree = data.worktrees.find((item) => item.id === chat.worktreeId);
  const repo = data.repositories.find((item) => item.id === chat.repositoryId);
  if (repo && worktree?.branch) {
    return `${repo.name} · ${worktree.branch}`;
  }
  return worktree?.branch ?? repo?.name ?? null;
}

function groups(data: Overview, query: string) {
  const needle = query.trim().toLowerCase();
  const chats = data.chats.filter((chat) => !needle || chat.title.toLowerCase().includes(needle));
  const waiting = chats.filter((chat) => chat.status === "waiting-permission");
  const rest = chats.filter((chat) => chat.status !== "waiting-permission");
  const byWorkspace = new Map<string, RemoteChat[]>();
  for (const chat of rest) {
    const key = chat.workspaceId ?? "";
    byWorkspace.set(key, [...(byWorkspace.get(key) ?? []), chat]);
  }
  const named = [...byWorkspace.entries()]
    .map(([id, list]) => ({
      id,
      name: data.workspaces.find((workspace) => workspace.id === id)?.name ?? "Other chats",
      chats: list.sort((a, b) => sortKey(b).localeCompare(sortKey(a))),
    }))
    .sort((a, b) => sortKey(b.chats[0]!).localeCompare(sortKey(a.chats[0]!)));
  return { waiting: waiting.sort((a, b) => sortKey(b).localeCompare(sortKey(a))), named };
}

function SessionRow({
  chat,
  data,
  selected,
}: {
  chat: RemoteChat;
  data: Overview;
  selected: boolean;
}) {
  const live = chat.status === "working" || chat.status === "starting" || chat.status === "waiting-permission";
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

  return (
    <li>
      <a
        href={`#/chat/${chat.id}`}
        aria-current={selected ? "page" : undefined}
        className={clsx(
          "flex min-h-14 items-start gap-2.5 rounded-md px-3 py-2.5 transition-colors hover:bg-tint active:bg-tint",
          selected && "bg-tint",
        )}
      >
        <RowMark status={chat.status} selected={selected} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2.5">
            <strong className="block min-w-0 flex-1 truncate text-[13.5px] font-semibold text-ink">
              {chat.title || "Untitled chat"}
            </strong>
            {when ? (
              <time className="shrink-0 text-[12px] text-muted tabular-nums" dateTime={chat.updatedAt}>
                {when}
              </time>
            ) : (
              <span className="sr-only">{statusLabel(chat.status)}</span>
            )}
          </span>
          <span className="mt-1 flex items-center gap-1.5 text-[12px] text-muted">
            <ProviderMark provider={chat.provider} size={12} />
            <span className="min-w-0 truncate">{meta}</span>
          </span>
        </span>
      </a>
    </li>
  );
}

/**
 * Mirrors Ataraxia desktop's `SessionsPanel.tsx`: used as the main mobile screen and as the
 * persistent left sidebar on desktop/tablet viewports.
 */
export function SessionsList({
  data,
  error,
  loading,
  connected,
  reload,
  selectedId = null,
}: {
  data: Overview | null;
  error: string | null;
  loading: boolean;
  connected: boolean;
  reload: () => Promise<void>;
  selectedId?: string | null;
}) {
  const { host, status } = useConnection();
  const [query, setQuery] = useState("");
  const view = useMemo(() => (data ? groups(data, query) : null), [data, query]);

  return (
    <div className="flex h-full flex-col bg-sidebar">
      <header className="safe-top flex-none border-b border-line">
        <div className="flex min-h-14 items-center gap-2.5 px-4">
          <AtaraxiaMark size={22} />
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-[14.5px] font-semibold tracking-[-0.01em] text-ink">
              {host?.hostName ?? "Ataraxia"}
            </h1>
          </div>
          <ConnectionPill />
          <a
            href="#/settings"
            aria-label="Settings"
            className="grid size-10 shrink-0 place-items-center rounded-md text-muted-strong transition-colors hover:bg-tint hover:text-ink active:bg-line"
          >
            <Settings aria-hidden="true" className="size-4" />
          </a>
        </div>

        {data && data.chats.length > 6 ? (
          <div className="px-3 pb-3">
            <div className="cg-field relative flex items-center rounded-md bg-tint px-2.5">
              <Search aria-hidden="true" className="size-3.5 shrink-0 text-muted" />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search sessions…"
                aria-label="Search sessions"
                className="min-h-10 w-full border-0 bg-transparent px-2 text-[13.5px] text-ink outline-none placeholder:text-muted"
              />
            </div>
          </div>
        ) : null}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-3">
        {!connected && !data ? (
          <div className="px-2">
            <Notice title={status.kind === "offline" ? "Computer not reachable" : "Connecting to your computer…"}>
              {status.kind === "offline"
                ? `${status.reason} Keep Ataraxia open on your computer with Remote turned on in Settings.`
                : "Establishing an end-to-end encrypted channel."}
            </Notice>
          </div>
        ) : error && !data ? (
          <div className="px-2">
            <Notice
              tone="error"
              title="Could not load sessions"
              action={<Button size="sm" onClick={() => void reload()}>Try again</Button>}
            >
              {error}
            </Notice>
          </div>
        ) : !data || !view ? (
          <p role="status" className="px-3 py-4 text-[13px] text-muted">
            Loading sessions…
          </p>
        ) : data.chats.length === 0 ? (
          <div className="px-2">
            <Notice
              title="No sessions yet"
              action={
                <Button variant="primary" size="sm" onClick={() => go("/new")}>
                  Start a session
                </Button>
              }
            >
              Chats on your computer appear here, and you can start a new one from this device.
            </Notice>
          </div>
        ) : (
          <div className="space-y-4">
            {view.waiting.length > 0 ? (
              <section aria-label="Needs approval">
                <h2 className="px-3 pb-1.5 text-[12px] font-semibold text-amber-text">Needs approval</h2>
                <ul className="space-y-0.5">
                  {view.waiting.map((chat) => (
                    <SessionRow key={chat.id} chat={chat} data={data} selected={chat.id === selectedId} />
                  ))}
                </ul>
              </section>
            ) : null}

            {view.named.map((group) => (
              <section key={group.id} aria-label={group.name}>
                <h2 className="px-3 pb-1.5 text-[12px] font-semibold text-muted-strong">{group.name}</h2>
                <ul className="space-y-0.5">
                  {group.chats.map((chat) => (
                    <SessionRow key={chat.id} chat={chat} data={data} selected={chat.id === selectedId} />
                  ))}
                </ul>
              </section>
            ))}

            {view.waiting.length === 0 && view.named.length === 0 ? (
              <p className="px-3 py-4 text-[13px] text-muted">No session matches “{query}”.</p>
            ) : null}

            {loading ? (
              <p role="status" className="px-3 py-1 text-[12px] text-muted">
                Updating…
              </p>
            ) : null}
          </div>
        )}
      </div>

      <div className="safe-bottom flex-none border-t border-line p-3">
        <Button variant="primary" className="w-full" disabled={!data} onClick={() => go("/new")}>
          <Plus aria-hidden="true" className="size-4" /> New chat
        </Button>
      </div>
    </div>
  );
}
