import type { Overview, RemoteProvider } from "@ataraxia/remote-core";
import clsx from "clsx";
import { ArrowLeft } from "lucide-react";
import { useEffect, useState } from "react";
import { useConnection } from "../lib/connection";
import { PROVIDER_LABELS } from "../lib/format";
import { back, go } from "../lib/route";
import { ProviderMark } from "../ui/ProviderMark";
import { Button, Notice, Screen } from "../ui/primitives";

export function NewChat({ data, error }: { data: Overview | null; error: string | null }) {
  const { call } = useConnection();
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
      setFailure(reason instanceof Error ? reason.message : "Could not start the session.");
      setBusy(false);
    }
  }

  return (
    <Screen className="bg-panel">
      <header className="safe-top flex min-h-14 flex-none items-center gap-2 border-b border-line px-3 sm:px-6">
        <button
          type="button"
          aria-label="Back"
          onClick={back}
          className="grid size-10 place-items-center rounded-md text-muted-strong transition-colors hover:bg-tint hover:text-ink active:bg-line"
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
        </button>
        <h1 className="text-[14.5px] font-semibold tracking-[-0.01em] text-ink">New session</h1>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-8">
        <div className="mx-auto w-full max-w-[540px]">
          {error && !data ? (
            <Notice tone="error" title="Could not read your projects">
              {error}
            </Notice>
          ) : !data ? (
            <p role="status" className="text-[13.5px] text-muted">
              Loading projects…
            </p>
          ) : data.worktrees.length === 0 ? (
            <Notice title="No repository open" action={<Button size="sm" onClick={() => go("/")}>Back</Button>}>
              Open a repository in Ataraxia on your computer first.
            </Notice>
          ) : (
            <form
              className="space-y-6"
              onSubmit={(event) => {
                event.preventDefault();
                void create();
              }}
            >
              <label className="block">
                <span className="text-[13px] font-semibold text-muted-strong">Repository & branch</span>
                <select
                  value={worktreeId}
                  onChange={(event) => setWorktreeId(event.target.value)}
                  className="mt-1.5 block min-h-11 w-full rounded-md border border-line-strong bg-panel px-3 text-[14px] text-ink"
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

              <fieldset>
                <legend className="text-[13px] font-semibold text-muted-strong">Agent</legend>
                {available.length === 0 ? (
                  <p className="mt-2 text-[13px] text-muted">No supported coding agent is installed on your computer.</p>
                ) : (
                  <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {available.map((item) => {
                      const active = provider === item.kind;
                      return (
                        <button
                          key={item.kind}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setProvider(item.kind)}
                          className={clsx(
                            "flex min-h-12 items-center gap-2.5 rounded-md border px-3.5 py-2.5 text-left text-[14px] font-medium transition-colors",
                            active
                              ? "border-accent bg-accent-bg text-ink"
                              : "border-line bg-panel text-muted-strong hover:border-line-strong hover:bg-tint hover:text-ink",
                          )}
                        >
                          <ProviderMark provider={item.kind} size={18} />
                          <span className="truncate">{PROVIDER_LABELS[item.kind]}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </fieldset>

              <label className="block">
                <span className="text-[13px] font-semibold text-muted-strong">
                  Title <span className="font-normal text-muted">(optional)</span>
                </span>
                <input
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  maxLength={120}
                  placeholder="Leave blank to name from your first message"
                  className="mt-1.5 block min-h-11 w-full rounded-md border border-line-strong bg-panel px-3 text-[14px] text-ink placeholder:text-muted"
                />
              </label>

              {failure ? (
                <Notice tone="error" title="Could not start session">
                  {failure}
                </Notice>
              ) : null}

              <div className="pt-1">
                <Button type="submit" variant="primary" className="w-full" disabled={busy || !provider}>
                  {busy ? "Starting…" : "Start session"}
                </Button>
              </div>
            </form>
          )}
        </div>
      </div>
    </Screen>
  );
}
