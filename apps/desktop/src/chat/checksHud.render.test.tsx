// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import type { ChecksStatus } from "../lib/insights";
import { ChecksHud } from "./ChecksHud";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STATUS: ChecksStatus = {
  repositories: [{
    name: "demo",
    linters: [{ id: "no-any", file: ".agents/linters/ts.yml", language: "TypeScript", severity: "error", message: "No any" }],
    judges: [{ name: "naming", file: ".agents/judges/naming.md", description: "Generic names", paths: [] }],
    instructions: ["AGENTS.md"],
    skills: [],
    problems: [],
  }],
  linted: {
    id: "1", sessionId: "s", turnId: "t", kind: "linter", createdAt: "", checks: 1, files: 1, sent: true,
    findings: [{ kind: "linter", check: "no-any", repository: "demo", path: "src/a.ts", line: 2, severity: "error", message: "No any" }],
  },
  judged: null,
  judging: ["naming"],
};

async function mount(status: ChecksStatus) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<ChecksHud status={status} />));
  return { host, unmount: () => { act(() => root.unmount()); host.remove(); } };
}

describe("ChecksHud", () => {
  it("shows the stats and opens to the findings and the lists", async () => {
    const view = await mount(STATUS);
    expect(view.host.textContent).toContain("needs a look");
    expect(view.host.textContent).toContain("1 found");
    expect(view.host.textContent).toContain("naming…");
    expect(view.host.textContent).not.toContain("src/a.ts:2");
    const toggle = view.host.querySelector("button[aria-expanded]")!;
    await act(async () => { toggle.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(view.host.textContent).toContain("src/a.ts:2");
    expect(view.host.textContent).toContain("Generic names");
    view.unmount();
  });

  it("is not there when the repositories give their agents nothing", async () => {
    const bare = { name: "demo", linters: [], judges: [], instructions: [], skills: [], problems: [] };
    const view = await mount({ repositories: [bare], linted: null, judged: null, judging: [] });
    expect(view.host.innerHTML).toBe("");
    view.unmount();
  });
});
