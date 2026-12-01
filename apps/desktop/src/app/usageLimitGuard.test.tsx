// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { AgentEvent } from "../lib/agent";
import type { ChatSession } from "../lib/workspace";
import { useUsageLimitStop } from "./UsageLimitGuard";

const mocks = vi.hoisted(() => ({ listen: vi.fn(), stop: vi.fn(), bootstrap: vi.fn() }));
vi.mock("../lib/agent", () => ({ PROVIDER_LABELS: { claude: "Claude Code" }, listenAgentEvents: mocks.listen }));
vi.mock("../lib/usage", () => ({ agentUsage: async () => [] }));
vi.mock("../lib/handoff", () => ({ stopAllAndHandoff: mocks.stop }));
vi.mock("../lib/workspace", () => ({ workspaceBootstrap: mocks.bootstrap }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("includes a bot created in another workspace before the window refreshed its chat list", async () => {
  let emit: ((event: AgentEvent) => void) | undefined;
  mocks.listen.mockImplementation(async (callback: (event: AgentEvent) => void) => { emit = callback; return () => {}; });
  mocks.stop.mockResolvedValue([]);
  const bot = { id: "new-bot", title: "Bot: Triage" } as ChatSession;
  mocks.bootstrap.mockResolvedValue({ sessions: [], other_sessions: [bot] });
  const error = vi.fn();
  function Harness() { useUsageLimitStop([], error); return null; }
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Harness />));
    await act(async () => emit?.({ type: "usage", usage: { provider: "claude", profile: null, plan: null, updatedAt: 1, windows: [{ kind: "five_hour", usedPercent: 95, resetsAt: null }] } }));
    expect(mocks.stop).toHaveBeenCalledWith([bot], expect.stringContaining("95%"), { resetsAt: null });
    expect(error).not.toHaveBeenCalled();
  } finally { act(() => root.unmount()); }
});
