// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChangeSummary } from "../lib/insights";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => undefined) }));

import { ChangesCard, INLINE_MAX_ROWS } from "./ChangesCard";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SUMMARY: ChangeSummary = {
  id: "one", sessionId: "s", turnId: "t", createdAt: "",
  repositories: [{
    repositoryId: "r", worktreeId: "w", name: "demo", baseRev: "aaa", headRev: "bbb",
    files: [
      { path: "README.md", old_path: null, change: "added", additions: 5, deletions: 0, binary: false },
      { path: "src/app.ts", old_path: null, change: "modified", additions: 2, deletions: 1, binary: false },
      { path: "logo.png", old_path: null, change: "added", additions: 0, deletions: 0, binary: true },
    ],
  }],
};

const SMALL = "@@ -1,2 +1,2 @@\n keep\n-before\n+after\n";
const big = () => `@@ -1,${INLINE_MAX_ROWS + 5} +1,${INLINE_MAX_ROWS + 5} @@\n${Array.from({ length: INLINE_MAX_ROWS + 5 }, (_, at) => `+line ${at}`).join("\n")}\n`;

async function mount(node: React.ReactElement) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(node));
  return { host, unmount: () => { act(() => root.unmount()); host.remove(); } };
}

const click = async (element: Element | null) => {
  expect(element).not.toBeNull();
  await act(async () => { element!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
};

beforeEach(() => invoke.mockReset());

describe("ChangesCard", () => {
  it("draws a huge list in parts", async () => {
    const files = Array.from({ length: 450 }, (_, at) => ({ path: `f${at}.ts`, old_path: null, change: "added" as const, additions: 1, deletions: 0, binary: false }));
    const summary = { ...SUMMARY, repositories: [{ ...SUMMARY.repositories[0]!, files, omitted: 50 }] };
    const view = await mount(<ChangesCard latest sessionId="s" summary={summary} />);
    expect(view.host.textContent).toContain("500 files changed");
    expect(view.host.querySelectorAll("li")).toHaveLength(200);
    await click([...view.host.querySelectorAll("button")].find((button) => button.textContent?.startsWith("Show more"))!);
    expect(view.host.querySelectorAll("li")).toHaveLength(400);
    view.unmount();
  });

  it("lists the files with what changed and the totals", async () => {
    const view = await mount(<ChangesCard latest sessionId="s" summary={SUMMARY} />);
    expect(view.host.textContent).toContain("3 files changed");
    expect(view.host.textContent).toContain("+7");
    expect(view.host.textContent).toContain("README.md");
    expect(view.host.textContent).toContain("Added");
    expect(view.host.textContent).toContain("Modified");
    view.unmount();
  });

  it("is a line that opens the list when it is not the newest", async () => {
    const view = await mount(<ChangesCard latest={false} sessionId="s" summary={SUMMARY} />);
    expect(view.host.querySelector("ul")).toBeNull();
    await click(view.host.querySelector("button"));
    expect(view.host.querySelector("ul")).not.toBeNull();
    view.unmount();
  });

  it("opens a file in place to its hunks, side by side, and reads the diff once it is opened", async () => {
    invoke.mockResolvedValue(SMALL);
    const view = await mount(<ChangesCard latest sessionId="s" summary={SUMMARY} />);
    expect(invoke).not.toHaveBeenCalled();
    await click(view.host.querySelectorAll("li > div > button[aria-expanded]")[1]);
    expect(invoke).toHaveBeenCalledWith("chat_change_diff", { sessionId: "s", worktreeId: "w", baseRev: "aaa", headRev: "bbb", path: "src/app.ts" });
    expect(view.host.textContent).toContain("before");
    expect(view.host.textContent).toContain("after");
    expect(view.host.textContent).toContain("Before");
    view.unmount();
  });

  it("does not open a change that is too large in the list, and offers a window for it", async () => {
    invoke.mockResolvedValue(big());
    const view = await mount(<ChangesCard latest sessionId="s" summary={SUMMARY} />);
    await click(view.host.querySelectorAll("li > div > button[aria-expanded]")[0]);
    expect(view.host.textContent).toContain("A large change");
    expect(view.host.textContent).not.toContain("line 3");
    view.unmount();
  });

  it("says a binary file has no text to compare, without asking for its diff", async () => {
    const view = await mount(<ChangesCard latest sessionId="s" summary={SUMMARY} />);
    await click(view.host.querySelectorAll("li > div > button[aria-expanded]")[2]);
    expect(view.host.textContent).toContain("A binary file");
    expect(invoke).not.toHaveBeenCalled();
    view.unmount();
  });
  it("puts the files agents read first and says so in words", async () => {
    const summary: ChangeSummary = {
      ...SUMMARY,
      repositories: [{
        ...SUMMARY.repositories[0]!,
        files: [
          { path: "src/app.ts", old_path: null, change: "modified", additions: 2, deletions: 1, binary: false },
          { path: ".agents/linters/no-any.yml", old_path: null, change: "added", additions: 6, deletions: 0, binary: false },
          { path: "AGENTS.md", old_path: null, change: "modified", additions: 1, deletions: 0, binary: false },
        ],
      }],
    };
    const view = await mount(<ChangesCard latest sessionId="s" summary={summary} />);
    const rows = [...view.host.querySelectorAll("li")].map((row) => row.textContent ?? "");
    expect(rows[0]).toContain(".agents/linters/no-any.yml");
    expect(rows[0]).toContain("For agents");
    expect(rows[1]).toContain("AGENTS.md");
    expect(rows[1]).toContain("For agents");
    expect(rows[2]).toContain("src/app.ts");
    expect(rows[2]).not.toContain("For agents");
    view.unmount();
  });
});
