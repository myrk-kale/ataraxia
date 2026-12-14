import type { Overview, RemoteProvider } from "@ataraxia/remote-core";
import clsx from "clsx";
import { ArrowLeft } from "lucide-react";
import { useEffect, useState } from "react";
import { useConnection } from "../lib/connection";
import { PROVIDER_LABELS } from "../lib/format";
import { back, go } from "../lib/route";
import { ProviderMark } from "../ui/ProviderMark";
import { LargeTitleScreen } from "../ui/LargeTitle";
import { Button, Notice } from "../ui/primitives";
import { QuietSelect } from "../ui/Select";
import { useWide } from "../lib/useWide";

export function NewChat({ data, error, workspaceId }: { data: Overview | null; error: string | null; workspaceId: string | null }) {
  const { call } = useConnection();
  const [worktreeId, setWorktreeId] = useState("");
  const [provider, setProvider] = useState<RemoteProvider | "">("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const available = data?.providers.filter((item) => item.available && item.kind !== "fake") ?? [];
  const workspace = data?.workspaces.find((item) => item.id === workspaceId);
  const worktrees = data?.worktrees.filter((item) => workspace?.repositoryIds.includes(item.repositoryId)) ?? [];
  useEffect(() => {
    if (!data) {
      return;
    }
    if (!worktreeId && worktrees[0]) {
      const recent = data.chats.filter((chat) => chat.workspaceId === workspaceId && worktrees.some((tree) => tree.id === chat.worktreeId)).sort((a, b) => (b.lastOpenedAt ?? b.updatedAt).localeCompare(a.lastOpenedAt ?? a.updatedAt))[0];
      setWorktreeId(recent?.worktreeId ?? worktrees[0].id);
    }
    if (!provider && available[0]) {
      setProvider(available[0].kind);
    }
  }, [data, worktreeId, provider, available, workspaceId, worktrees]);

  async function create() {
    const worktree = worktrees.find((item) => item.id === worktreeId);
    if (!worktree || !provider || !workspaceId) {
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
        workspaceId,
      });
      location.replace(`#/chat/${sessionId}`);
    } catch (reason) {
      setFailure(reason instanceof Error ? reason.message : "Could not start the session.");
      setBusy(false);
    }
  }

  const wide = useWide();
  return (
    <LargeTitleScreen
      title="New session"
      leading={wide ? <button type="button" aria-label="Back" onClick={back} className="cg-bar-button"><ArrowLeft aria-hidden="true" className="size-5" /></button> : undefined}
    >
      <div className="px-4 pb-8 pt-2">
        <div className="mx-auto w-full max-w-[540px]">
          {error && !data ? (
            <Notice tone="error" title="Could not read your projects">
              {error}
            </Notice>
          ) : !data ? (
            <p role="status" className="text-[13.5px] text-muted">
              Loading projects…
            </p>
          ) : worktrees.length === 0 ? (
            <Notice title="No repository open" action={<Button size="sm" onClick={() => go("/")}>Back</Button>}>
              Add a repository to this workspace in Ataraxia on your computer first.
            </Notice>
          ) : (
            <form
              className="space-y-6"
              onSubmit={(event) => {
                event.preventDefault();
                void create();
              }}
            >
              <div>
                <span className="text-[13px] font-semibold text-muted-strong">Repository & branch</span>
                <QuietSelect
                  aria-label="Repository & branch"
                  value={worktreeId}
                  onChange={setWorktreeId}
                  options={worktrees.map((worktree) => {
                    const repository = data.repositories.find((item) => item.id === worktree.repositoryId);
                    return { value: worktree.id, label: `${repository?.name ?? "Project"}${worktree.branch ? ` · ${worktree.branch}` : ""}` };
                  })}
                  variant="chip"
                  className="mt-1.5 min-h-11 w-full px-3 text-[14px] text-cg-ink"
                />
              </div>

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
                <Button type="submit" variant="primary" className="w-full" disabled={busy || !provider || !worktreeId || !workspaceId}>
                  {busy ? "Starting…" : "Start session"}
                </Button>
              </div>
            </form>
          )}
        </div>
      </div>
    </LargeTitleScreen>
  );
}
