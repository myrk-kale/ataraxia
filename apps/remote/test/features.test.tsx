// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Overview } from "@ataraxia/remote-core";
import { agentChoices } from "../src/chat/agents";
import { Composer } from "../src/chat/Composer";
import { Markdown } from "../src/chat/Markdown";
import { QueuedMessages } from "../src/chat/QueuedMessages";
import { BranchSheet } from "../src/ui/BranchSheet";

const callMock = vi.fn();

vi.mock("../src/lib/connection", () => ({
  useConnection: () => ({
    host: { hostName: "Studio Mac" },
    status: { kind: "connected" },
    call: callMock,
  }),
}));

vi.mock("../../desktop/src/chat/MermaidFallback", () => ({
  cachedMermaidSvg: () => null,
  renderMermaidSvg: async () => '<svg viewBox="0 0 100 40"><text>Mermaid OK</text></svg>',
  useThemeSignal: () => 0,
}));

const noMedia = (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", noMedia);
  callMock.mockReset();
  localStorage.clear();
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
  URL.createObjectURL = vi.fn(() => "blob:mock-url");
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("rich markdown blocks (Mermaid, SVG, HTML, object)", () => {
  it("renders SVG safely as an image and toggles to code", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      const md = '```svg\n<svg viewBox="0 0 100 50"><title>Arch</title><script>alert(1)</script><rect width="100" height="50"/></svg>\n```';
      await act(async () => root.render(<Markdown text={md} />));
      const img = host.querySelector("img");
      expect(img).not.toBeNull();
      expect(img?.getAttribute("src")).toMatch(/^data:image\/svg\+xml/);
      expect(decodeURIComponent(img?.getAttribute("src") ?? "")).not.toContain("<script");
      const codeBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Code"))!;
      await act(async () => codeBtn.click());
      expect(host.querySelector("img")).toBeNull();
      expect(host.querySelector("pre code")?.textContent).toContain("<rect");
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it("renders fenced HTML inside a zero-script sandboxed iframe and toggles to code", async () => {
    vi.useFakeTimers();
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      const md = "```html\n<div class=\"card\"><h1>Hello Remote</h1><p>Preview body content here</p></div>\n```";
      await act(async () => root.render(<Markdown text={md} />));
      await act(async () => {
        vi.advanceTimersByTime(400);
      });
      const iframe = host.querySelector("iframe");
      expect(iframe).not.toBeNull();
      expect(iframe?.getAttribute("sandbox")).toBe("");
      expect(iframe?.getAttribute("srcdoc")).toContain("Hello Remote");
      const codeBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Code"))!;
      await act(async () => codeBtn.click());
      expect(host.querySelector("iframe")).toBeNull();
      expect(host.querySelector("pre code")?.textContent).toContain("Hello Remote");
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it("renders fenced Mermaid blocks after settling", async () => {
    vi.useFakeTimers();
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      const md = "```mermaid\nflowchart LR\n  A --> B\n```";
      await act(async () => root.render(<Markdown text={md} />));
      await act(async () => {
        vi.advanceTimersByTime(400);
        await Promise.resolve();
      });
      expect(host.innerHTML).toContain("Mermaid OK");
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it("fetches and renders shared HTML object blocks over file.read", async () => {
    const shareId = "a".repeat(64);
    callMock.mockResolvedValueOnce({
      name: "report.html",
      mime: "text/html; charset=utf-8",
      data: btoa("<h1>Shared Report</h1>"),
    });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      const md = `\`\`\`object\n{"url":"http://127.0.0.1:51234/f/${shareId}/report.html","title":"Report","type":"text/html"}\n\`\`\``;
      await act(async () => root.render(<Markdown text={md} />));
      await act(async () => {
        await Promise.resolve();
      });
      expect(callMock).toHaveBeenCalledWith("file.read", { id: shareId });
      const iframe = host.querySelector("iframe");
      expect(iframe).not.toBeNull();
      expect(iframe?.getAttribute("sandbox")).toBe("");
      expect(iframe?.getAttribute("srcdoc")).toContain("Shared Report");
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });
});

describe("composer drafts, thinking level and / @ pickers", () => {
  it("persists drafts per session in localStorage and clears only after send succeeds", async () => {
    const onSend = vi.fn().mockResolvedValueOnce(undefined);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          <Composer
            sessionId="s1"
            provider="claude"
            status="ready"
            model="opus"
            models={[{ id: "opus", label: "Opus" }]}
            effort="high"
            efforts={["low", "medium", "high", "max"]}
            busy={false}
            disabled={false}
            onSend={onSend}
            onStop={() => {}}
            onPickModel={() => {}}
            onPickEffort={() => {}}
          />,
        ),
      );
      const area = host.querySelector("textarea")!;
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
        setter.call(area, "keep this draft");
        area.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(localStorage.getItem("ataraxia.draft.s1")).toBe("keep this draft");

      // Unmount and remount: draft comes back
      await act(async () => root.unmount());
      const root2 = createRoot(host);
      await act(async () =>
        root2.render(
          <Composer
            sessionId="s1"
            provider="claude"
            status="ready"
            model="opus"
            models={[{ id: "opus", label: "Opus" }]}
            effort="high"
            efforts={["low", "medium", "high", "max"]}
            busy={false}
            disabled={false}
            onSend={onSend}
            onStop={() => {}}
            onPickModel={() => {}}
            onPickEffort={() => {}}
          />,
        ),
      );
      expect(host.querySelector("textarea")!.value).toBe("keep this draft");

      // Submit clears draft
      const sendBtn = host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
      await act(async () => sendBtn.click());
      expect(onSend).toHaveBeenCalledWith("keep this draft", []);
      expect(localStorage.getItem("ataraxia.draft.s1")).toBeNull();
      await act(async () => root2.unmount());
    } finally {
      host.remove();
    }
  });

  it("lets the user change thinking effort via the compact trigger", async () => {
    const onPickEffort = vi.fn();
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          <Composer
            sessionId="s2"
            provider="claude"
            status="ready"
            model="opus"
            models={[{ id: "opus", label: "Opus" }]}
            effort="medium"
            efforts={["low", "medium", "high", "max"]}
            busy={false}
            disabled={false}
            onSend={async () => {}}
            onStop={() => {}}
            onPickModel={() => {}}
            onPickEffort={onPickEffort}
          />,
        ),
      );
      const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Thinking level"]')!;
      expect(trigger.textContent).toContain("Med");
      const menus = [...host.querySelectorAll<HTMLElement>("[popover]")];
      menus.forEach((m) => {
        m.showPopover = vi.fn();
        m.hidePopover = vi.fn();
      });
      await act(async () => trigger.click());
      const maxOption = [...host.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((el) => el.textContent === "Max")!;
      await act(async () => maxOption.click());
      expect(onPickEffort).toHaveBeenCalledWith("max");
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it("moves a chat to another agent or profile from the composer", async () => {
    const onPickAgent = vi.fn();
    const overview = {
      providers: [
        { kind: "claude", name: "Claude Code", available: true },
        { kind: "codex", name: "Codex", available: true },
        { kind: "fake", name: "Demo", available: true },
      ],
      profiles: [{ id: "p1", provider: "claude", name: "Work", color: "#3b82f6" }],
    } as unknown as Overview;
    const agents = agentChoices(overview, { provider: "claude", profile: null });
    expect(agents.map((item) => item.label)).toEqual(["Claude Code", "Claude Code · Work", "Codex"]);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          <Composer
            sessionId="s3"
            provider="claude"
            profile={null}
            agents={agents}
            status="ready"
            model={null}
            models={[]}
            busy={false}
            disabled={false}
            onSend={async () => {}}
            onStop={() => {}}
            onPickAgent={onPickAgent}
          />,
        ),
      );
      const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Agent and profile"]')!;
      expect(trigger.textContent).toContain("Claude Code");
      [...host.querySelectorAll<HTMLElement>("[popover]")].forEach((m) => {
        m.showPopover = vi.fn();
        m.hidePopover = vi.fn();
      });
      await act(async () => trigger.click());
      const options = [...host.querySelectorAll<HTMLButtonElement>('[role="option"]')];
      await act(async () => options.find((el) => el.textContent?.includes("Work"))!.click());
      expect(onPickAgent).toHaveBeenLastCalledWith("claude", "p1");
      await act(async () => trigger.click());
      await act(async () => [...host.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((el) => el.textContent === "Codex")!.click());
      expect(onPickAgent).toHaveBeenLastCalledWith("codex", null);
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it("opens / and @ pickers via chat.picker and inserts the selected choice", async () => {
    callMock.mockImplementation(async (method: string, params: { kind?: string }) => {
      if (method === "chat.picker" && params.kind === "command") {
        return {
          resources: [{ kind: "command", name: "compact", description: "Compact context", hint: null, source: null }],
        };
      }
      if (method === "chat.picker" && params.kind === "mention") {
        return {
          paths: [{ path: "src/index.ts", dir: false, repository: null }],
          chats: [],
          resources: [],
        };
      }
      return {};
    });

    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          <Composer
            sessionId="s3"
            provider="claude"
            status="ready"
            model={null}
            models={[]}
            busy={false}
            disabled={false}
            onSend={async () => {}}
            onStop={() => {}}
          />,
        ),
      );
      const area = host.querySelector("textarea")!;
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;

      await act(async () => {
        setter.call(area, "/com");
        area.setSelectionRange(4, 4);
        area.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => {
        await Promise.resolve();
      });
      const option = host.querySelector<HTMLLIElement>('[role="option"]')!;
      expect(option.textContent).toContain("/compact");
      await act(async () => option.click());
      expect(area.value).toBe("/compact ");
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });
});

describe("BranchSheet", () => {
  it("lists branches, switches branches and creates a new worktree", async () => {
    const overview: Overview = {
      host: { name: "Studio Mac", version: "1" },
      repositories: [{ id: "r1", name: "ataraxia" }],
      workspaces: [{ id: "w1", name: "Ataraxia", repositoryIds: ["r1"] }],
      worktrees: [{ id: "t1", repositoryId: "r1", branch: "main" }],
      chats: [],
      providers: [],
    };
    callMock.mockImplementation(async (method: string) => {
      if (method === "git.branches") {
        return {
          branches: [
            { name: "main", current: true, worktreeId: "t1" },
            { name: "feat/ui", current: false, worktreeId: null },
          ],
          remotes: ["origin/release"],
        };
      }
      if (method === "git.createWorktree") {
        return { worktreeId: "t2", branch: "feat/new-wt" };
      }
      return null;
    });

    const onSelected = vi.fn();
    const onClose = vi.fn();
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          <BranchSheet
            open
            overview={overview}
            workspaceId="w1"
            initialRepositoryId="r1"
            initialWorktreeId="t1"
            onClose={onClose}
            onReloadOverview={async () => {}}
            onSelected={onSelected}
          />,
        ),
      );
      await act(async () => {
        await Promise.resolve();
      });
      expect(host.textContent).toContain("feat/ui");
      expect(host.textContent).toContain("origin/release");

      // Switch to New worktree tab and create
      const newTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) =>
        b.textContent?.includes("New worktree"),
      )!;
      await act(async () => newTab.click());
      const nameInput = host.querySelector<HTMLInputElement>('input[placeholder="feature/my-change"]')!;
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
        setter.call(nameInput, "feat/new-wt");
        nameInput.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const submitBtn = host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
      await act(async () => submitBtn.click());
      expect(callMock).toHaveBeenCalledWith("git.createWorktree", {
        worktreeId: "t1",
        name: "feat/new-wt",
        base: "main",
      });
      expect(onSelected).toHaveBeenCalledWith({
        repositoryId: "r1",
        worktreeId: "t2",
        branch: "feat/new-wt",
        created: true,
      });
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });
});

describe("QueuedMessages and responsive Markdown tables", () => {
  it("supports reordering, sending immediately, removing and pausing/resuming queued messages", async () => {
    const onSendNow = vi.fn().mockResolvedValue(undefined);
    const onRemove = vi.fn().mockResolvedValue(undefined);
    const onMove = vi.fn().mockResolvedValue(undefined);
    const onSetPaused = vi.fn().mockResolvedValue(undefined);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          <QueuedMessages
            queue={{
              items: [
                { id: "q1", text: "First follow-up" },
                { id: "q2", text: "Second follow-up", images: ["a.png"] },
              ],
              paused: true,
              reason: "Waiting on decision",
            }}
            onSendNow={onSendNow}
            onRemove={onRemove}
            onMove={onMove}
            onSetPaused={onSetPaused}
          />,
        ),
      );
      expect(host.textContent).toContain("Paused: Waiting on decision");
      expect(host.textContent).toContain("1 image");

      const resumeBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Resume"))!;
      await act(async () => resumeBtn.click());
      expect(onSetPaused).toHaveBeenCalledWith(false);

      const moveUpBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Move up: Second follow-up"]')!;
      await act(async () => moveUpBtn.click());
      expect(onMove).toHaveBeenCalledWith("q2", 0);

      const sendBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Send now: First follow-up"]')!;
      await act(async () => sendBtn.click());
      expect(onSendNow).toHaveBeenCalledWith("q1");

      const removeBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Remove from queue: Second follow-up"]')!;
      await act(async () => removeBtn.click());
      expect(onRemove).toHaveBeenCalledWith("q2");
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it("annotates 3+ column Markdown tables for stacked mobile layout and keeps 2-column tables compact", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      const md = [
        "| File | Change | Status |",
        "| --- | --- | --- |",
        "| `Markdown.tsx` | Responsive table | Done |",
        "",
        "| Key | Value |",
        "| --- | --- |",
        "| Mode | Mobile |",
      ].join("\n");
      await act(async () => root.render(<Markdown text={md} />));
      const tables = host.querySelectorAll("table");
      expect(tables).toHaveLength(2);
      expect(tables[0]?.dataset.responsive).toBe("stack");
      expect(tables[0]?.dataset.cols).toBe("3");
      const cells = [...(tables[0]?.querySelectorAll("tbody td") ?? [])];
      expect(cells.map((td) => td.dataset.label)).toEqual(["File", "Change", "Status"]);
      expect(tables[1]?.dataset.responsive).toBeUndefined();
      expect(tables[1]?.dataset.cols).toBe("2");
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });
});
