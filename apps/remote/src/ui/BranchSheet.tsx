import type { Overview, RemoteBranchList } from "@ataraxia/remote-core";
import clsx from "clsx";
import { Check, FolderGit2, GitBranch, Globe, Plus, RefreshCw, Search, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useConnection } from "../lib/connection";
import { Button, Loader, Notice } from "./primitives";
import { QuietSelect } from "./Select";
import { Sheet } from "./Sheet";

export type WorktreeChoice = {
  repositoryId: string;
  worktreeId: string;
  branch: string | null;
  created?: boolean;
};

function friendlyError(reason: unknown): string {
  const message = reason instanceof Error ? reason.message : String(reason);
  if (/Unknown request/i.test(message)) {
    return "Update Ataraxia on your computer to switch or create branches remotely.";
  }
  return message;
}

/**
 * Mobile bottom sheet (modal on wide screens) to inspect worktrees, switch local or remote
 * branches, fetch remotes, or create a new branch in a separate Parhel worktree.
 */
export function BranchSheet({
  open,
  overview,
  workspaceId,
  initialRepositoryId,
  initialWorktreeId,
  onClose,
  onReloadOverview,
  onSelected,
}: {
  open: boolean;
  overview: Overview | null;
  workspaceId: string | null;
  initialRepositoryId?: string | null;
  initialWorktreeId?: string | null;
  onClose: () => void;
  onReloadOverview: () => Promise<void>;
  onSelected: (choice: WorktreeChoice) => void | Promise<void>;
}) {
  const { call } = useConnection();
  const callRef = useRef(call);
  callRef.current = call;
  const [tab, setTab] = useState<"browse" | "create">("browse");
  const [repositoryId, setRepositoryId] = useState<string>("");
  const [branches, setBranches] = useState<RemoteBranchList | null>(null);
  const [loading, setLoading] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [acting, setActing] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);

  // Create worktree form state
  const [newName, setNewName] = useState("");
  const [base, setBase] = useState("");
  const [customBase, setCustomBase] = useState("");

  const workspace = useMemo(
    () => overview?.workspaces.find((item) => item.id === workspaceId) ?? null,
    [overview, workspaceId],
  );

  const repositories = useMemo(() => {
    if (!overview) return [];
    if (!workspace) return overview.repositories;
    return overview.repositories.filter((repo) => workspace.repositoryIds.includes(repo.id));
  }, [overview, workspace]);

  const activeRepoId = useMemo(() => {
    if (repositoryId && repositories.some((repo) => repo.id === repositoryId)) {
      return repositoryId;
    }
    if (initialRepositoryId && repositories.some((repo) => repo.id === initialRepositoryId)) {
      return initialRepositoryId;
    }
    return repositories[0]?.id ?? "";
  }, [repositoryId, initialRepositoryId, repositories]);

  const repoWorktrees = useMemo(
    () => overview?.worktrees.filter((tree) => tree.repositoryId === activeRepoId) ?? [],
    [overview, activeRepoId],
  );

  const anchorWorktree = useMemo(() => {
    if (initialWorktreeId) {
      const match = repoWorktrees.find((tree) => tree.id === initialWorktreeId);
      if (match) return match;
    }
    return repoWorktrees[0] ?? null;
  }, [repoWorktrees, initialWorktreeId]);

  const chatCountByWorktree = useMemo(() => {
    const counts = new Map<string, number>();
    for (const chat of overview?.chats ?? []) {
      counts.set(chat.worktreeId, (counts.get(chat.worktreeId) ?? 0) + 1);
    }
    return counts;
  }, [overview]);

  const loadBranches = useCallback(async (worktreeId: string, fetchRemote = false) => {
    if (fetchRemote) {
      setFetching(true);
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      const list = await callRef.current(fetchRemote ? "git.fetch" : "git.branches", { worktreeId });
      setBranches(list);
    } catch (reason) {
      setError(friendlyError(reason));
    } finally {
      setLoading(false);
      setFetching(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setTab("browse");
    setQuery("");
    setNewName("");
    setCustomBase("");
    setError(null);
    setActing(null);
    setRepositoryId(initialRepositoryId ?? repositories[0]?.id ?? "");
  }, [open, initialRepositoryId, repositories]);

  const anchorWorktreeId = anchorWorktree?.id ?? null;

  useEffect(() => {
    if (!open || !anchorWorktreeId) {
      setBranches(null);
      return;
    }
    void loadBranches(anchorWorktreeId, false);
  }, [open, anchorWorktreeId, loadBranches]);

  const currentBranch = useMemo(() => {
    return (
      branches?.branches.find((item) => item.current)?.name ??
      anchorWorktree?.branch ??
      branches?.branches[0]?.name ??
      ""
    );
  }, [branches, anchorWorktree]);

  useEffect(() => {
    if (currentBranch && !base) {
      setBase(currentBranch);
    }
  }, [currentBranch, base]);

  const baseOptions = useMemo(() => {
    const list: { value: string; label: string; hint?: string }[] = [];
    const seen = new Set<string>();
    const add = (value: string, hint: string) => {
      if (!value || seen.has(value)) return;
      seen.add(value);
      list.push({ value, label: value, hint });
    };
    if (currentBranch) add(currentBranch, "current");
    for (const branch of branches?.branches ?? []) add(branch.name, "branch");
    for (const tree of repoWorktrees) {
      if (tree.branch) add(tree.branch, "worktree");
    }
    for (const remote of branches?.remotes ?? []) add(remote, "remote");
    return list;
  }, [currentBranch, branches, repoWorktrees]);

  const needle = query.trim().toLowerCase();

  const filteredWorktrees = useMemo(
    () => repoWorktrees.filter((tree) => !needle || (tree.branch ?? "detached").toLowerCase().includes(needle)),
    [repoWorktrees, needle],
  );

  const filteredLocal = useMemo(() => {
    const list = branches?.branches ?? [];
    return list.filter((item) => !needle || item.name.toLowerCase().includes(needle));
  }, [branches, needle]);

  const filteredRemotes = useMemo(() => {
    const list = branches?.remotes ?? [];
    return list.filter((item) => !needle || item.toLowerCase().includes(needle));
  }, [branches, needle]);

  async function chooseExistingWorktree(worktreeId: string, branch: string | null) {
    if (!activeRepoId) return;
    setActing(`wt:${worktreeId}`);
    setError(null);
    try {
      await onSelected({ repositoryId: activeRepoId, worktreeId, branch });
      onClose();
    } catch (reason) {
      setError(friendlyError(reason));
    } finally {
      setActing(null);
    }
  }

  async function switchBranch(branch: string, remote = false) {
    if (!anchorWorktree || !activeRepoId) return;
    setActing(`${remote ? "remote" : "local"}:${branch}`);
    setError(null);
    try {
      const result = await call("git.switch", { worktreeId: anchorWorktree.id, branch, remote });
      await onReloadOverview();
      await onSelected({ repositoryId: activeRepoId, worktreeId: result.worktreeId, branch: result.branch ?? branch });
      onClose();
    } catch (reason) {
      setError(friendlyError(reason));
    } finally {
      setActing(null);
    }
  }

  async function createWorktree() {
    if (!anchorWorktree || !activeRepoId) return;
    const name = newName.trim();
    const start = customBase.trim() || base || currentBranch;
    if (!name || !start) return;
    setActing("create");
    setError(null);
    try {
      const result = await call("git.createWorktree", { worktreeId: anchorWorktree.id, name, base: start });
      await onReloadOverview();
      await onSelected({
        repositoryId: activeRepoId,
        worktreeId: result.worktreeId,
        branch: result.branch ?? name,
        created: true,
      });
      onClose();
    } catch (reason) {
      setError(friendlyError(reason));
    } finally {
      setActing(null);
    }
  }

  const effectiveBase = customBase.trim() || base || currentBranch;
  const canCreate = Boolean(anchorWorktree && newName.trim() && effectiveBase && !acting);

  return (
    <Sheet open={open} title="Branches & worktrees" onClose={onClose}>
      <div className="mt-3 space-y-3.5">
        {repositories.length > 1 ? (
          <div className="rounded-2xl border border-line bg-tint/50 p-1">
            <QuietSelect
              aria-label="Repository"
              icon={<FolderGit2 className="size-4 text-accent" />}
              value={activeRepoId}
              onChange={(value) => {
                setRepositoryId(value);
                setBase("");
              }}
              options={repositories.map((repo) => ({ value: repo.id, label: repo.name }))}
              variant="chip"
              className="min-h-10 w-full rounded-xl border-0 px-2.5 text-[14px] font-semibold text-cg-ink"
            />
          </div>
        ) : null}

        <div className="grid grid-cols-2 gap-1 rounded-2xl border border-line bg-tint p-1" role="tablist" aria-label="Branch actions">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "browse"}
            onClick={() => setTab("browse")}
            className={clsx(
              "inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl px-3 text-[13.5px] font-semibold transition-colors",
              tab === "browse" ? "bg-panel text-ink shadow-lift" : "text-muted-strong hover:text-ink",
            )}
          >
            <GitBranch aria-hidden="true" className="size-3.5" />
            Switch
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "create"}
            onClick={() => setTab("create")}
            className={clsx(
              "inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl px-3 text-[13.5px] font-semibold transition-colors",
              tab === "create" ? "bg-panel text-ink shadow-lift" : "text-muted-strong hover:text-ink",
            )}
          >
            <Plus aria-hidden="true" className="size-3.5" />
            New worktree
          </button>
        </div>

        {error ? (
          <Notice tone="error" title="Git action failed">
            {error}
          </Notice>
        ) : null}

        {tab === "browse" ? (
          <div className="space-y-3.5">
            <div className="flex items-center gap-2">
              <div className="flex min-h-10 flex-1 items-center gap-2 rounded-2xl border border-line bg-tint/80 px-3">
                <Search aria-hidden="true" className="size-4 shrink-0 text-muted" />
                <input
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Filter branches…"
                  aria-label="Filter branches"
                  className="min-w-0 flex-1 border-0 bg-transparent text-[14px] text-ink outline-none placeholder:text-muted"
                />
                {query ? (
                  <button
                    type="button"
                    aria-label="Clear filter"
                    onClick={() => setQuery("")}
                    className="grid size-6 place-items-center rounded-full text-muted hover:text-ink"
                  >
                    <X aria-hidden="true" className="size-3.5" />
                  </button>
                ) : null}
              </div>
              <button
                type="button"
                aria-label="Fetch from remote"
                disabled={!anchorWorktree || fetching || Boolean(acting)}
                onClick={() => anchorWorktree && void loadBranches(anchorWorktree.id, true)}
                className="inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-2xl border border-line bg-panel px-3 text-[13px] font-semibold text-ink shadow-lift transition-colors hover:bg-tint active:scale-95 disabled:opacity-45"
              >
                <RefreshCw aria-hidden="true" className={clsx("size-3.5", fetching && "animate-spin")} />
                Fetch
              </button>
            </div>

            <div className="max-h-[48dvh] space-y-4 overflow-y-auto overscroll-contain pr-0.5">
              {filteredWorktrees.length > 0 ? (
                <section>
                  <h3 className="mb-1.5 px-1 text-[12px] font-semibold text-muted">Active worktrees</h3>
                  <div className="overflow-hidden rounded-2xl border border-line bg-panel">
                    {filteredWorktrees.map((tree, index) => {
                      const isCurrent = tree.id === initialWorktreeId;
                      const count = chatCountByWorktree.get(tree.id) ?? 0;
                      const busyHere = acting === `wt:${tree.id}`;
                      return (
                        <button
                          key={tree.id}
                          type="button"
                          disabled={Boolean(acting)}
                          onClick={() => void chooseExistingWorktree(tree.id, tree.branch)}
                          className={clsx(
                            "flex min-h-[48px] w-full items-center gap-2.5 px-3.5 py-2.5 text-left transition-colors hover:bg-tint/70 active:bg-tint disabled:opacity-50",
                            index > 0 && "border-t border-line",
                          )}
                        >
                          <GitBranch
                            aria-hidden="true"
                            className={clsx("size-4 shrink-0", isCurrent ? "text-accent" : "text-muted")}
                          />
                          <span className="min-w-0 flex-1 truncate font-mono text-[13.5px] font-medium text-ink">
                            {tree.branch ?? "Detached HEAD"}
                          </span>
                          {count > 0 ? (
                            <span className="shrink-0 rounded-full bg-tint px-2 py-0.5 text-[11px] font-medium text-muted-strong">
                              {count} {count === 1 ? "chat" : "chats"}
                            </span>
                          ) : null}
                          {isCurrent ? (
                            <Check aria-hidden="true" className="size-4 shrink-0 text-accent" strokeWidth={2.5} />
                          ) : busyHere ? (
                            <Loader label="Opening worktree" />
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </section>
              ) : null}

              {loading && !branches ? (
                <div role="status" className="flex items-center justify-center gap-2.5 py-6 text-[13.5px] text-muted">
                  <Loader label="Loading branches" />
                  <span>Loading branches…</span>
                </div>
              ) : null}

              {filteredLocal.length > 0 ? (
                <section>
                  <h3 className="mb-1.5 px-1 text-[12px] font-semibold text-muted">Local branches</h3>
                  <div className="overflow-hidden rounded-2xl border border-line bg-panel">
                    {filteredLocal.map((branch, index) => {
                      const busyHere = acting === `local:${branch.name}`;
                      const isCurrent = branch.worktreeId ? branch.worktreeId === initialWorktreeId : branch.current;
                      return (
                        <button
                          key={branch.name}
                          type="button"
                          disabled={Boolean(acting)}
                          onClick={() =>
                            branch.worktreeId
                              ? void chooseExistingWorktree(branch.worktreeId, branch.name)
                              : void switchBranch(branch.name, false)
                          }
                          className={clsx(
                            "flex min-h-[46px] w-full items-center gap-2.5 px-3.5 py-2 text-left transition-colors hover:bg-tint/70 active:bg-tint disabled:opacity-50",
                            index > 0 && "border-t border-line",
                          )}
                        >
                          <GitBranch
                            aria-hidden="true"
                            className={clsx("size-4 shrink-0", isCurrent ? "text-accent" : "text-muted")}
                          />
                          <span className="min-w-0 flex-1 truncate font-mono text-[13.5px] text-ink">{branch.name}</span>
                          {branch.worktreeId ? (
                            <span className="shrink-0 rounded-full bg-accent-bg px-2 py-0.5 text-[11px] font-semibold text-accent">
                              worktree
                            </span>
                          ) : null}
                          {isCurrent ? (
                            <Check aria-hidden="true" className="size-4 shrink-0 text-accent" strokeWidth={2.5} />
                          ) : busyHere ? (
                            <Loader label={`Switching to ${branch.name}`} />
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </section>
              ) : null}

              {filteredRemotes.length > 0 ? (
                <section>
                  <h3 className="mb-1.5 px-1 text-[12px] font-semibold text-muted">Remote branches</h3>
                  <div className="overflow-hidden rounded-2xl border border-line bg-panel">
                    {filteredRemotes.map((remote, index) => {
                      const busyHere = acting === `remote:${remote}`;
                      return (
                        <button
                          key={remote}
                          type="button"
                          disabled={Boolean(acting)}
                          onClick={() => void switchBranch(remote, true)}
                          className={clsx(
                            "flex min-h-[46px] w-full items-center gap-2.5 px-3.5 py-2 text-left transition-colors hover:bg-tint/70 active:bg-tint disabled:opacity-50",
                            index > 0 && "border-t border-line",
                          )}
                        >
                          <Globe aria-hidden="true" className="size-4 shrink-0 text-muted" />
                          <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-ink">{remote}</span>
                          {busyHere ? <Loader label={`Checking out ${remote}`} /> : null}
                        </button>
                      );
                    })}
                  </div>
                </section>
              ) : null}

              {!loading && filteredWorktrees.length === 0 && filteredLocal.length === 0 && filteredRemotes.length === 0 ? (
                <p className="py-6 text-center text-[13.5px] text-muted">No matching branches.</p>
              ) : null}
            </div>
          </div>
        ) : (
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void createWorktree();
            }}
          >
            <label className="block">
              <span className="mb-1.5 block px-1 text-[12.5px] font-semibold text-muted">New branch name</span>
              <input
                type="text"
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                maxLength={200}
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                placeholder="feature/my-change"
                className="block min-h-11 w-full rounded-2xl border border-line bg-tint/70 px-3.5 font-mono text-[14px] text-ink outline-none placeholder:text-muted focus:border-accent"
              />
            </label>

            <div>
              <span className="mb-1.5 block px-1 text-[12.5px] font-semibold text-muted">Start from</span>
              <div className="rounded-2xl border border-line bg-tint/70 p-1">
                <QuietSelect
                  aria-label="Start from"
                  icon={<GitBranch className="size-4 text-accent" />}
                  searchable
                  disabled={customBase.trim() !== ""}
                  value={base || currentBranch}
                  onChange={setBase}
                  options={baseOptions}
                  placeholder="Choose a branch"
                  variant="chip"
                  className="min-h-10 w-full rounded-xl border-0 px-2.5 text-[14px] font-medium text-cg-ink"
                />
              </div>
            </div>

            <label className="block">
              <span className="mb-1.5 block px-1 text-[12.5px] font-semibold text-muted">
                Or commit, tag or revision <span className="font-normal">(optional)</span>
              </span>
              <input
                type="text"
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                maxLength={200}
                value={customBase}
                onChange={(event) => setCustomBase(event.target.value)}
                placeholder="a1b2c3d, v1.2.0, HEAD~3"
                className="block min-h-11 w-full rounded-2xl border border-line bg-tint/70 px-3.5 font-mono text-[13.5px] text-ink outline-none placeholder:text-muted focus:border-accent"
              />
            </label>

            <p className="px-1 text-[12.5px] leading-relaxed text-muted-strong">
              Parhel creates a separate worktree for this branch so your other chats stay untouched.
            </p>

            <div className="flex items-center justify-end gap-2 pt-1">
              <Button variant="secondary" size="md" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" size="md" disabled={!canCreate}>
                <Plus aria-hidden="true" className="size-4" />
                {acting === "create" ? "Creating…" : "Create worktree"}
              </Button>
            </div>
          </form>
        )}
      </div>
    </Sheet>
  );
}
