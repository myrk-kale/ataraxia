import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { MemberView } from "../lib/workbench";
import { SubagentBar } from "../chat/SubagentBar";
import { CrewOrbs } from "./CrewOrbs";

function member(over: Partial<MemberView> & Pick<MemberView, "sessionId" | "title">): MemberView {
  return {
    role: "worker",
    provider: "claude",
    status: "working",
    branch: null,
    worktree: null,
    filesChanged: 0,
    additions: 0,
    deletions: 0,
    lastPostAt: null,
    readSeq: 0,
    reported: false,
    problem: null,
    ...over,
  };
}

const manager = member({ sessionId: "m", title: "Manager", role: "manager", status: "ready" });
const redis = member({ sessionId: "w1", title: "Redis cache", filesChanged: 4, additions: 112, deletions: 18 });
const tests = member({ sessionId: "w2", title: "Service tests", status: "waiting-permission" });
const docs = member({ sessionId: "w3", title: "API docs", status: "ready", reported: true });
const workers = [redis, tests, docs];

function render(over: Partial<Parameters<typeof CrewOrbs>[0]> = {}) {
  return renderToStaticMarkup(
    <CrewOrbs
      collisions={0}
      logOpen={false}
      members={[manager, ...workers]}
      newMessages={0}
      selected={null}
      shared={0}
      workers={workers}
      onSelect={() => {}}
      onToggleLog={() => {}}
      {...over}
    />,
  );
}

describe("the crew of a run, in the row of the subagents", () => {
  it("lists every worker with its state in words, and how many are done", () => {
    const html = render();
    expect(html).toContain("Crew 1/3");
    expect(html).toContain("Redis cache");
    expect(html).toContain("Service tests");
    expect(html).toContain("API docs");
    // A ring is never the only word for it.
    expect(html).toContain(">Working<");
    expect(html).toContain(">Needs your approval<");
    expect(html).toContain(">Done<");
    expect(html).toContain("needs you");
  });

  it("moves the ring of a worker that is working and not of the others", () => {
    expect(render({ workers: [redis] }).match(/crew-orbit/g)).toHaveLength(1);
    expect(render({ workers: [tests] })).toContain("crew-breathe");
    expect(render({ workers: [docs] })).not.toContain("crew-orbit");
  });

  it("opens the picked worker into a pill with what it changed", () => {
    const html = render({ selected: "w1" });
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(html).toContain("4 files");
    expect(html).toContain("+112");
    expect(render()).not.toContain("+112");
  });

  it("says in the log button how many messages are new and whether files are shared", () => {
    expect(render({ newMessages: 3 })).toContain('aria-label="Crew log, 3 new"');
    expect(render()).toContain('aria-label="Crew log"');
    expect(render({ shared: 2, collisions: 1 })).toContain("2 files changed by more than one");
    expect(render({ logOpen: true })).toContain('aria-expanded="true"');
  });
});

describe("the row of subagents with a crew", () => {
  const bar = (crew: React.ReactNode, mainActive?: boolean) =>
    renderToStaticMarkup(
      <SubagentBar
        busy={false}
        crew={crew}
        mainActive={mainActive}
        mainLabel="main"
        selected={null}
        subagents={[]}
        onClose={() => {}}
        onSelect={() => {}}
        onStop={() => {}}
      />,
    );

  it("is there for a crew alone, and not without either", () => {
    expect(bar(render())).toContain("Crew 1/3");
    expect(bar(null)).toBe("");
  });

  it("hands the current mark to the worker on screen", () => {
    expect(bar(render(), true)).toContain('aria-current="true"');
    expect(bar(render(), false)).not.toContain('aria-current="true"');
  });
});
