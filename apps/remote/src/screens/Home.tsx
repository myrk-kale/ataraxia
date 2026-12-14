import type { Overview, RemoteChat } from "@ataraxia/remote-core";
import { Plus, Settings } from "lucide-react";
import { useMemo, useState } from "react";
import { useConnection } from "../lib/connection";
import { PROVIDER_LABELS, ago } from "../lib/format";
import { go } from "../lib/route";
import { useOverview } from "../lib/useOverview";
import { ConnectionPill } from "../ui/ConnectionBar";
import { Button, Notice, Screen, StatusDot } from "../ui/primitives";

function sortKey(chat: RemoteChat) {
  return chat.lastOpenedAt && chat.lastOpenedAt > chat.updatedAt ? chat.lastOpenedAt : chat.updatedAt;
}

function Row({ chat }: { chat: RemoteChat }) {
  return (
    <li>
      <a href={`#/chat/${chat.id}`} className="flex min-h-16 items-center gap-3 px-4 py-2.5 active:bg-tint">
        <div className="min-w-0 flex-1">
          <p className="truncate text-[16px] font-medium">{chat.title || "Untitled chat"}</p>
          <p className="mt-0.5 flex items-center gap-2 text-[13px] text-muted">
            <StatusDot status={chat.status} label />
            <span aria-hidden>·</span>
            <span className="truncate">{PROVIDER_LABELS[chat.provider]}</span>
          </p>
        </div>
        <time className="shrink-0 text-[13px] text-muted" dateTime={chat.updatedAt}>
          {ago(sortKey(chat))}
        </time>
      </a>
    </li>
  );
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

export function Home() {
  const { host, status } = useConnection();
  const { data, error, loading, reload, connected } = useOverview();
  const [query, setQuery] = useState("");
  const view = useMemo(() => (data ? groups(data, query) : null), [data, query]);

  return (
    <Screen>
      <header className="safe-top border-b border-line">
        <div className="flex min-h-14 items-center gap-3 px-4">
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-[17px] font-semibold">{host?.hostName ?? "Ataraxia"}</h1>
          </div>
          <ConnectionPill />
          <a href="#/settings" aria-label="Settings" className="grid size-11 place-items-center rounded-md text-muted-strong active:bg-tint">
            <Settings aria-hidden className="size-5" />
          </a>
        </div>
        {data && data.chats.length > 6 ? (
          <div className="px-4 pb-3">
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search chats"
              aria-label="Search chats"
              className="min-h-11 w-full rounded-md border border-line-strong bg-panel px-3"
            />
          </div>
        ) : null}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {!connected && !data ? (
          <div className="p-4">
            <Notice title={status.kind === "offline" ? "Your computer is not reachable" : "Connecting to your computer…"}>
              {status.kind === "offline"
                ? `${status.reason} Ataraxia has to be running on it, with Remote turned on in Settings.`
                : "This takes a few seconds."}
            </Notice>
          </div>
        ) : error && !data ? (
          <div className="p-4">
            <Notice
              tone="error"
              title="Could not read your chats"
              action={<Button onClick={() => void reload()}>Try again</Button>}
            >
              {error}
            </Notice>
          </div>
        ) : !data || !view ? (
          <p role="status" className="p-4 text-muted">Loading your chats…</p>
        ) : data.chats.length === 0 ? (
          <div className="p-4">
            <Notice title="No chats yet" action={<Button variant="primary" onClick={() => go("/new")}>Start a chat</Button>}>
              Chats you start on your computer show up here, and you can start one from this phone.
            </Notice>
          </div>
        ) : (
          <>
            {view.waiting.length > 0 ? (
              <section aria-label="Waiting for you">
                <h2 className="px-4 pb-1 pt-4 text-[13px] font-semibold text-amber-text">Waiting for you</h2>
                <ul className="divide-y divide-line">{view.waiting.map((chat) => <Row key={chat.id} chat={chat} />)}</ul>
              </section>
            ) : null}
            {view.named.map((group) => (
              <section key={group.id} aria-label={group.name}>
                <h2 className="px-4 pb-1 pt-4 text-[13px] font-semibold text-muted-strong">{group.name}</h2>
                <ul className="divide-y divide-line">{group.chats.map((chat) => <Row key={chat.id} chat={chat} />)}</ul>
              </section>
            ))}
            {view.waiting.length === 0 && view.named.length === 0 ? (
              <p className="p-4 text-muted">No chat matches “{query}”.</p>
            ) : null}
            {loading ? <p role="status" className="px-4 py-3 text-[13px] text-muted">Updating…</p> : null}
          </>
        )}
      </div>

      <div className="safe-bottom border-t border-line bg-panel p-3">
        <Button variant="primary" className="w-full" disabled={!data} onClick={() => go("/new")}>
          <Plus aria-hidden className="size-5" /> New chat
        </Button>
      </div>
    </Screen>
  );
}
