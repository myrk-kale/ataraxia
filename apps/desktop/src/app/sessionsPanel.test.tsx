// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RosterEntry } from "../lib/workbench";
import type { ChatSession, SessionId, SessionStatus, Workspace, Worktree } from "../lib/workspace";
import { groupByWorkspace, placeLabel, rowState, SessionsPanel } from "./SessionsPanel";

function workspace(id: string, name: string): Workspace {
  return { id, name, repository_ids: [], created_at: "t", updated_at: "t" };
}

function chat(id: string, workspaceId: string, title: string, worktree = "w1"): ChatSession {
  return {
    id,
    workspace_id: workspaceId,
    repository_id: "r1",
    worktree_id: worktree,
    provider: "claude",
    title,
    status: "idle",
    model: null,
    effort: null,
    agent: null,
    created_at: "t",
    updated_at: "t",
    last_opened_at: null,
  };
}

const worktree: Worktree = {
  id: "w1",
  repository_id: "r1",
  path: "/work/shop-api",
  branch: "feature/cart",
  head: null,
  created_at: "t",
  updated_at: "t",
};

describe("chats by workspace", () => {
  const workspaces = [workspace("a", "Shop"), workspace("b", "Blog"), workspace("c", "Empty")];

  it("lists the workspace on screen first, then the others that have chats", () => {
    const groups = groupByWorkspace(workspaces, "b", [chat("1", "b", "Fix feed")], [chat("2", "a", "Cart bug")]);
    expect(groups.map((group) => [group.workspace.name, group.current, group.sessions.length])).toEqual([
      ["Blog", true, 1],
      ["Shop", false, 1],
    ]);
  });

  it("keeps the workspace on screen even when it has no chats", () => {
    const groups = groupByWorkspace(workspaces, "c", [], []);
    expect(groups).toHaveLength(1);
    expect(groups[0].workspace.name).toBe("Empty");
  });

  it("names where a chat runs", () => {
    expect(placeLabel(worktree, undefined)).toBe("feature/cart");
    expect(placeLabel(worktree, { r1: "shop-api" })).toBe("shop-api · feature/cart");
    expect(placeLabel(undefined, undefined)).toBeNull();
  });

  it("shows every workspace's chats under its own heading", () => {
    const html = renderToStaticMarkup(
      <SessionsPanel
        currentWorkspaceId="a"
        otherSessions={[chat("2", "b", "Fix feed")]}
        selectedId="1"
        sessions={[chat("1", "a", "Cart bug")]}
        workspaces={workspaces}
        worktrees={[worktree]}
        onClose={() => undefined}
        onDelete={() => undefined}
        onSelect={() => undefined}
      />,
    );
    expect(html.indexOf("Shop")).toBeLessThan(html.indexOf("Blog"));
    expect(html).toContain("this workspace");
    expect(html).toContain("Cart bug");
    expect(html).toContain("Fix feed");
    expect(html).not.toContain("Empty");
  });
});

describe("what each chat in the list is doing", () => {
  afterEach(() => vi.restoreAllMocks());

  it("marks a chat that works, is blocked on you, failed, or is a worker that reported, and no other", () => {
    expect(rowState("working", false)).toBe("working");
    expect(rowState("waiting-permission", false)).toBe("approval");
    expect(rowState("failed", false)).toBe("failed");
    expect(rowState("ready", true)).toBe("done");
    expect(rowState("idle", false)).toBeNull();
    expect(rowState("ready", false)).toBeNull();
  });

  it("says it in words, and when the chat last changed unless it is happening now", () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-02T12:00:00Z"));
    const at = (id: string, title: string, minutesAgo: number, provider: ChatSession["provider"] = "claude"): ChatSession => ({
      ...chat(id, "a", title),
      status: "ready",
      provider,
      updated_at: new Date(Date.parse("2026-12-02T12:00:00Z") - minutesAgo * 60_000).toISOString(),
    });
    const sessions = [at("1", "Manager chat", 5), at("4", "Broke", 120, "codex"), at("5", "Working alone", 1)];
    const statuses = new Map<SessionId, SessionStatus>([
      ["4", "failed"],
      ["5", "working"],
    ]);
    const html = renderToStaticMarkup(
      <SessionsPanel
        currentWorkspaceId="a"
        roster={[{ sessionId: "1", crewId: "c", manager: "1", role: "manager", reported: false }]}
        selectedId="1"
        sessions={sessions}
        statuses={statuses}
        workspaces={[workspace("a", "Shop")]}
        worktrees={[worktree]}
        onClose={() => undefined}
        onDelete={() => undefined}
        onSelect={() => undefined}
      />,
    );
    expect(html).toContain("Claude Code · manager");
    expect(html).toContain("Codex · failed");
    expect(html).toContain("Claude Code · working");
    // The time of the manager and of the chat that broke; none for the one happening now.
    expect(html).toContain("5 min ago");
    expect(html).toContain("2 h ago");
    expect(html).not.toContain("1 min ago");
  });

  it("lists a run as its manager alone, and leaves the workers and hidden helper chats out", () => {
    const sessions = [
      chat("1", "a", "Manager chat"),
      chat("2", "a", "Worker one"),
      chat("3", "a", "Worker two"),
      { ...chat("4", "a", "Side question"), kind: "btw" as const },
      chat("5", "a", "Plain chat"),
    ];
    const roster: RosterEntry[] = [
      { sessionId: "1", crewId: "c", manager: "1", role: "manager", reported: false },
      { sessionId: "2", crewId: "c", manager: "1", role: "worker", reported: false },
      { sessionId: "3", crewId: "c", manager: "1", role: "worker", reported: true },
    ];
    const html = renderToStaticMarkup(
      <SessionsPanel
        currentWorkspaceId="a"
        roster={roster}
        selectedId="1"
        sessions={sessions}
        workspaces={[workspace("a", "Shop")]}
        worktrees={[worktree]}
        onClose={() => undefined}
        onDelete={() => undefined}
        onSelect={() => undefined}
      />,
    );
    expect(html).toContain("Manager chat");
    expect(html).toContain("Plain chat");
    expect(html).not.toContain("Worker one");
    expect(html).not.toContain("Worker two");
    expect(html).not.toContain("Side question");
    expect(html).not.toContain("needs approval");
  });

  it("shows on the manager that a worker waits for approval", () => {
    const sessions = [chat("1", "a", "Manager chat"), chat("2", "a", "Worker one")];
    const roster: RosterEntry[] = [
      { sessionId: "1", crewId: "c", manager: "1", role: "manager", reported: false },
      { sessionId: "2", crewId: "c", manager: "1", role: "worker", reported: false },
    ];
    const statuses = new Map<SessionId, SessionStatus>([["2", "waiting-permission"]]);
    const html = renderToStaticMarkup(
      <SessionsPanel
        currentWorkspaceId="a"
        roster={roster}
        selectedId={null}
        sessions={sessions}
        statuses={statuses}
        workspaces={[workspace("a", "Shop")]}
        worktrees={[worktree]}
        onClose={() => undefined}
        onDelete={() => undefined}
        onSelect={() => undefined}
      />,
    );
    expect(html).toContain("manager · a worker needs approval");
    expect(html).not.toContain("Worker one");
  });

  it("offers to open every chat but the open one in a window of its own", () => {
    const html = renderToStaticMarkup(
      <SessionsPanel
        currentWorkspaceId="a"
        selectedId="1"
        sessions={[chat("1", "a", "Open one"), chat("2", "a", "Other one")]}
        workspaces={[workspace("a", "Shop")]}
        worktrees={[worktree]}
        onClose={() => undefined}
        onDelete={() => undefined}
        onOpenInWindow={() => undefined}
        onSelect={() => undefined}
      />,
    );
    expect(html).toContain("Open in a new window: Other one");
    expect(html).not.toContain("Open in a new window: Open one");
    expect(html).not.toContain("beside");
  });

  it("leaves the time out when the chat has no usable one", () => {
    const html = renderToStaticMarkup(
      <SessionsPanel
        currentWorkspaceId="a"
        selectedId="1"
        sessions={[chat("1", "a", "Cart bug")]}
        workspaces={[workspace("a", "Shop")]}
        worktrees={[worktree]}
        onClose={() => undefined}
        onDelete={() => undefined}
        onSelect={() => undefined}
      />,
    );
    expect(html).toContain("Cart bug");
    expect(html).not.toContain(" ago");
    expect(html).not.toContain("just now");
  });
});
