// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { Overview, RemoteChat } from "@ataraxia/remote-core";
import { SessionsList } from "../src/ui/SessionsList";
import { NewChat } from "../src/screens/NewChat";
import { Chrome } from "../src/ui/Chrome";

const noMedia = (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} });

vi.mock("../src/lib/connection", () => ({
  useConnection: () => ({ host: { hostName: "Computer" }, status: { kind: "connected" }, call: vi.fn() }),
}));
vi.mock("../src/ui/ConnectionBar", () => ({ ConnectionPill: () => null }));

it("shows only the selected workspace, including chats awaiting approval", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", noMedia);
  const chat = (id: string, workspaceId: string, status: RemoteChat["status"]): RemoteChat => ({
    id, workspaceId, status, title: id, provider: "claude", model: null,
    repositoryId: "repo", worktreeId: "tree", updatedAt: "2026-01-01T00:00:00Z", lastOpenedAt: null,
  });
  const data: Overview = {
    host: { name: "Computer", version: "1" }, repositories: [], worktrees: [], providers: [],
    workspaces: [{ id: "a", name: "Alpha", repositoryIds: [] }, { id: "b", name: "Beta", repositoryIds: [] }],
    chats: [chat("Alpha chat", "a", "ready"), chat("Beta approval", "b", "waiting-permission")],
  };
  function Example() {
    const [workspaceId, setWorkspaceId] = useState("a");
    return <SessionsList data={data} error={null} loading={false} connected reload={async () => {}} workspaceId={workspaceId} onSelectWorkspace={setWorkspaceId} />;
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Chrome><Example /></Chrome>));
    expect(host.textContent).toContain("Alpha chat");
    expect(host.textContent).not.toContain("Beta approval");
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Workspace"]')!;
    const menu = host.querySelector<HTMLElement>('[popover]')!;
    menu.showPopover = vi.fn();
    menu.hidePopover = vi.fn();
    await act(async () => trigger.click());
    const beta = [...host.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((item) => item.textContent === "Beta")!;
    await act(async () => beta.click());
    expect(host.textContent).toContain("Beta approval");
    expect(host.textContent).not.toContain("Alpha chat");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("offers only the selected workspace repositories when creating a chat", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", noMedia);
  const data: Overview = {
    host: { name: "Computer", version: "1" }, providers: [], chats: [],
    workspaces: [{ id: "a", name: "Alpha", repositoryIds: ["ra"] }, { id: "b", name: "Beta", repositoryIds: ["rb"] }],
    repositories: [{ id: "ra", name: "Alpha repo" }, { id: "rb", name: "Beta repo" }],
    worktrees: [{ id: "ta", repositoryId: "ra", branch: "main" }, { id: "tb", repositoryId: "rb", branch: "main" }],
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<NewChat data={data} error={null} workspaceId="a" />));
    expect(host.querySelector('[role="listbox"]')?.textContent).toContain("Alpha repo");
    expect(host.querySelector('[role="listbox"]')?.textContent).not.toContain("Beta repo");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
