import type { RemoteProvider } from "@ataraxia/remote-core";
import { ArrowLeft } from "lucide-react";
import { useEffect, useState } from "react";
import { useConnection } from "../lib/connection";
import { PROVIDER_LABELS } from "../lib/format";
import { back, go } from "../lib/route";
import { useOverview } from "../lib/useOverview";
import { Button, Notice, Screen } from "../ui/primitives";

export function NewChat() {
  const { call } = useConnection();
  const { data, error } = useOverview();
  const [worktreeId, setWorktreeId] = useState("");
  const [provider, setProvider] = useState<RemoteProvider | "">("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const available = data?.providers.filter((item) => item.available && item.kind !== "fake") ?? [];
  useEffect(() => {
    if (!data) {
      return;
    }
    if (!worktreeId && data.worktrees[0]) {
      // The worktree of the chat used last, which is the one that is probably wanted.
      const recent = [...data.chats].sort((a, b) => (b.lastOpenedAt ?? b.updatedAt).localeCompare(a.lastOpenedAt ?? a.updatedAt))[0];
      setWorktreeId(recent?.worktreeId ?? data.worktrees[0].id);
    }
    if (!provider && available[0]) {
      setProvider(available[0].kind);
    }
  }, [data, worktreeId, provider, available]);

  async function create() {
    const worktree = data?.worktrees.find((item) => item.id === worktreeId);
    if (!worktree || !provider) {
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      const { sessionId } = await call("chat.create", {
        repositoryId: worktree.repositoryId,
        worktreeId: worktree.id,
        provider,
        title: title.trim() || undefined,
      });
      location.replace(`#/chat/${sessionId}`);
    } catch (reason) {
      setFailure(reason instanceof Error ? reason.message : "Could not start the chat.");
      setBusy(false);
    }
  }

  return (
    <Screen>
      <header className="safe-top flex min-h-14 items-center gap-1 border-b border-line px-2">
        <button type="button" aria-label="Back" onClick={back} className="grid size-11 place-items-center rounded-md active:bg-tint">
          <ArrowLeft aria-hidden className="size-5" />
        </button>
        <h1 className="text-[17px] font-semibold">New chat</h1>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {error && !data ? (
          <Notice tone="error" title="Could not read your projects">{error}</Notice>
        ) : !data ? (
          <p role="status" className="text-muted">Loading…</p>
        ) : data.worktrees.length === 0 ? (
          <Notice title="No project open" action={<Button onClick={() => go("/")}>Back</Button>}>
            Add a repository in Ataraxia on your computer first.
          </Notice>
        ) : (
          <form
            className="space-y-5"
            onSubmit={(event) => {
              event.preventDefault();
              void create();
            }}
          >
            <label className="block">
              <span className="text-[15px] font-medium">Project</span>
              <select
                value={worktreeId}
                onChange={(event) => setWorktreeId(event.target.value)}
                className="mt-1.5 block min-h-12 w-full rounded-md border border-line-strong bg-panel px-3"
              >
                {data.worktrees.map((worktree) => {
                  const repository = data.repositories.find((item) => item.id === worktree.repositoryId);
                  return (
                    <option key={worktree.id} value={worktree.id}>
                      {repository?.name ?? "Project"}
                      {worktree.branch ? ` · ${worktree.branch}` : ""}
                    </option>
                  );
                })}
              </select>
            </label>
            <label className="block">
              <span className="text-[15px] font-medium">Agent</span>
              <select
                value={provider}
                onChange={(event) => setProvider(event.target.value as RemoteProvider)}
                className="mt-1.5 block min-h-12 w-full rounded-md border border-line-strong bg-panel px-3"
              >
                {available.map((item) => (
                  <option key={item.kind} value={item.kind}>
                    {PROVIDER_LABELS[item.kind]}
                  </option>
                ))}
              </select>
              {available.length === 0 ? (
                <span className="mt-1 block text-[13px] text-muted">None of the agents is installed on your computer.</span>
              ) : null}
            </label>
            <label className="block">
              <span className="text-[15px] font-medium">Title <span className="font-normal text-muted">(optional)</span></span>
              <input
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                maxLength={120}
                className="mt-1.5 block min-h-12 w-full rounded-md border border-line-strong bg-panel px-3"
              />
            </label>
            {failure ? <Notice tone="error" title="Could not start the chat">{failure}</Notice> : null}
            <Button type="submit" variant="primary" className="w-full" disabled={busy || !provider}>
              {busy ? "Starting…" : "Start"}
            </Button>
          </form>
        )}
      </div>
    </Screen>
  );
}
