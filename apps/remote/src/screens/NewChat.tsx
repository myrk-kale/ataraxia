import type { Overview, RemoteProvider } from "@ataraxia/remote-core";
import clsx from "clsx";
import { ArrowLeft, Check, FolderGit2, GitBranch, Plus, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { useConnection } from "../lib/connection";
import { PROVIDER_LABELS } from "../lib/format";
import { back, go } from "../lib/route";
import { BranchSheet } from "../ui/BranchSheet";
import { ProviderMark } from "../ui/ProviderMark";
import { LargeTitleScreen } from "../ui/LargeTitle";
import { Button, Loader, Notice } from "../ui/primitives";
import { QuietSelect } from "../ui/Select";
import { useWide } from "../lib/useWide";

export function NewChat({
  data,
  error,
  workspaceId,
  initialWorktreeId = null,
  onReloadOverview,
}: {
  data: Overview | null;
  error: string | null;
  workspaceId: string | null;
  initialWorktreeId?: string | null;
  onReloadOverview?: () => Promise<void>;
}) {
  const { call } = useConnection();
  const [worktreeId, setWorktreeId] = useState(initialWorktreeId ?? "");
  const [provider, setProvider] = useState<RemoteProvider | "">("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [branchesOpen, setBranchesOpen] = useState(false);

  const available = data?.providers.filter((item) => item.available && item.kind !== "fake") ?? [];
  const workspace = data?.workspaces.find((item) => item.id === workspaceId);
  const worktrees = data?.worktrees.filter((item) => workspace?.repositoryIds.includes(item.repositoryId)) ?? [];
  useEffect(() => {
    if (!data) {
      return;
    }
    if (!worktreeId && worktrees[0]) {
      const recent = data.chats
        .filter((chat) => chat.workspaceId === workspaceId && worktrees.some((tree) => tree.id === chat.worktreeId))
        .sort((a, b) => (b.lastOpenedAt ?? b.updatedAt).localeCompare(a.lastOpenedAt ?? a.updatedAt))[0];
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
      leading={
        wide ? (
          <button type="button" aria-label="Back" onClick={back} className="cg-bar-button">
            <ArrowLeft aria-hidden="true" className="size-5" />
          </button>
        ) : undefined
      }
    >
      <div className="px-4 pb-10 pt-2">
        <div className="mx-auto w-full max-w-[540px]">
          {error && !data ? (
            <Notice tone="error" title="Could not read your projects">
              {error}
            </Notice>
          ) : !data ? (
            <div role="status" className="flex flex-col items-center gap-3 py-12 text-center">
              <Loader label="Loading projects" />
              <p className="text-[14px] text-muted">Loading projects…</p>
            </div>
          ) : worktrees.length === 0 ? (
            <div className="rounded-3xl border border-line bg-panel px-6 py-9 text-center shadow-lift">
              <div
                aria-hidden="true"
                className="mx-auto mb-4 grid size-14 place-items-center rounded-2xl border border-line bg-tint text-muted-strong"
              >
                <FolderGit2 className="size-6" />
              </div>
              <h2 className="text-[18px] font-semibold tracking-[-0.015em] text-ink">No repository open</h2>
              <p className="mx-auto mt-2 max-w-[290px] text-[13.5px] leading-relaxed text-muted-strong">
                Add a repository to this workspace in Ataraxia on your computer first.
              </p>
              <div className="mt-6 flex justify-center">
                <Button variant="secondary" size="md" onClick={() => go("/")}>
                  Back
                </Button>
              </div>
            </div>
          ) : (
            <form
              className="space-y-6"
              onSubmit={(event) => {
                event.preventDefault();
                void create();
              }}
            >
              <section>
                <div className="mb-2 flex items-center justify-between gap-2 px-2">
                  <h2 className="text-[12.5px] font-semibold tracking-[0.015em] text-muted">Repository & branch</h2>
                  <button
                    type="button"
                    onClick={() => setBranchesOpen(true)}
                    className="inline-flex min-h-8 items-center gap-1 rounded-full bg-accent-bg px-2.5 text-[12px] font-semibold text-accent transition-opacity hover:opacity-85 active:scale-95"
                  >
                    <Plus aria-hidden="true" className="size-3.5" />
                    Switch / new worktree
                  </button>
                </div>
                <div className="rounded-[20px] border border-line bg-panel p-2 shadow-lift">
                  <QuietSelect
                    aria-label="Repository & branch"
                    icon={<GitBranch className="size-4 text-accent" />}
                    value={worktreeId}
                    onChange={setWorktreeId}
                    options={worktrees.map((worktree) => {
                      const repository = data.repositories.find((item) => item.id === worktree.repositoryId);
                      return {
                        value: worktree.id,
                        label: `${repository?.name ?? "Project"}${worktree.branch ? ` · ${worktree.branch}` : ""}`,
                      };
                    })}
                    variant="chip"
                    className="min-h-12 w-full rounded-2xl border-0 px-3 text-[15px] font-medium text-cg-ink hover:bg-tint"
                  />
                </div>
              </section>

              <fieldset>
                <legend className="mb-2 px-2 text-[12.5px] font-semibold tracking-[0.015em] text-muted">Agent</legend>
                {available.length === 0 ? (
                  <div className="rounded-[20px] border border-line bg-panel p-4 text-[13.5px] text-muted shadow-lift">
                    No supported coding agent is installed on your computer.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {available.map((item) => {
                      const active = provider === item.kind;
                      return (
                        <button
                          key={item.kind}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setProvider(item.kind)}
                          className={clsx(
                            "flex min-h-[60px] items-center gap-3 rounded-[20px] border px-3.5 py-3 text-left transition-[background-color,border-color,box-shadow,transform] duration-150 active:scale-[0.98]",
                            active
                              ? "border-accent bg-accent-bg shadow-lift"
                              : "border-line bg-panel shadow-lift hover:border-line-strong hover:bg-tint/60",
                          )}
                        >
                          <span
                            className={clsx(
                              "grid size-10 shrink-0 place-items-center rounded-xl border",
                              active ? "border-accent/25 bg-panel" : "border-line bg-tint",
                            )}
                          >
                            <ProviderMark provider={item.kind} size={20} />
                          </span>
                          <span className="min-w-0 flex-1 truncate text-[15px] font-semibold text-ink">
                            {PROVIDER_LABELS[item.kind]}
                          </span>
                          <span
                            aria-hidden="true"
                            className={clsx(
                              "grid size-6 shrink-0 place-items-center rounded-full border transition-colors",
                              active
                                ? "border-accent bg-accent text-on-primary"
                                : "border-line-strong bg-transparent text-transparent",
                            )}
                          >
                            <Check className="size-3.5" strokeWidth={2.8} />
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </fieldset>

              <section>
                <label className="block">
                  <span className="mb-2 block px-2 text-[12.5px] font-semibold tracking-[0.015em] text-muted">
                    Title <span className="font-normal">(optional)</span>
                  </span>
                  <div className="rounded-[20px] border border-line bg-panel p-2 shadow-lift">
                    <input
                      value={title}
                      onChange={(event) => setTitle(event.target.value)}
                      maxLength={120}
                      placeholder="Leave blank to name from your first message"
                      className="block min-h-12 w-full rounded-xl border-0 bg-transparent px-3 text-[15px] text-ink outline-none placeholder:text-muted focus-visible:shadow-none"
                    />
                  </div>
                </label>
              </section>

              {failure ? (
                <Notice tone="error" title="Could not start session">
                  {failure}
                </Notice>
              ) : null}

              <div className="pt-2">
                <Button
                  type="submit"
                  variant="primary"
                  size="md"
                  className="min-h-[52px] w-full text-[15.5px]"
                  disabled={busy || !provider || !worktreeId || !workspaceId}
                >
                  <Sparkles aria-hidden="true" className="size-4" />
                  {busy ? "Starting…" : "Start session"}
                </Button>
              </div>
            </form>
          )}
        </div>
      </div>
      <BranchSheet
        open={branchesOpen}
        overview={data}
        workspaceId={workspaceId}
        initialRepositoryId={worktrees.find((item) => item.id === worktreeId)?.repositoryId ?? null}
        initialWorktreeId={worktreeId || null}
        onClose={() => setBranchesOpen(false)}
        onReloadOverview={onReloadOverview ?? (async () => undefined)}
        onSelected={(choice) => {
          setWorktreeId(choice.worktreeId);
        }}
      />
    </LargeTitleScreen>
  );
}
