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
    const sessions = [
      at("1", "Manager chat", 5),
      at("2", "Works now", 1),
      at("3", "Asks you", 7),
      at("4", "Broke", 120, "codex"),
      at("5", "Reported", 3 * 24 * 60),
    ];
    const worker = (sessionId: string, reported = false): RosterEntry => ({ sessionId, crewId: "c", manager: "1", role: "worker", reported });
    const statuses = new Map<SessionId, SessionStatus>([
      ["2", "working"],
      ["3", "waiting-permission"],
      ["4", "failed"],
    ]);
    const html = renderToStaticMarkup(
      <SessionsPanel
        currentWorkspaceId="a"
        roster={[{ sessionId: "1", crewId: "c", manager: "1", role: "manager", reported: false }, worker("2"), worker("3"), worker("4"), worker("5", true)]}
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
    expect(html).toContain("worker · working");
    expect(html).toContain("worker · needs approval");
    expect(html).toContain("worker · failed");
    expect(html).toContain("worker · done");
    expect(html).toContain("Claude Code · manager");
    expect(html).toContain("Codex · worker · failed");
    // The time of the manager, of the chat that broke and of the one that reported; none for the two happening now.
    expect(html).toContain("5 min ago");
    expect(html).toContain("2 h ago");
    expect(html).toContain("3 d ago");
    expect(html).not.toContain("1 min ago");
    expect(html).not.toContain("7 min ago");
    // Workers stay under their manager.
    expect(html.indexOf("Manager chat")).toBeLessThan(html.indexOf("Works now"));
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
