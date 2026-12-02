// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Cleanup, MultitaskState, WorkerFate } from "../lib/workbench";
import { MultitaskBar } from "./MultitaskBar";
import { endNotice, fateLine } from "./model";
import { useEndRun } from "./useEndRun";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const manager = (workers: number): MultitaskState => ({ crewId: "c", role: "manager", manager: "m", goal: "", workers });
const worker: MultitaskState = { crewId: "c", role: "worker", manager: "m", goal: "", workers: 2 };

const fate = (name: string, kind: WorkerFate["fate"], note: string | null = null): WorkerFate => ({ sessionId: name, name, branch: `multitask/${name}`, fate: kind, note });

/** The bar wired to the end of a run as the chat does it. */
function Bar({
  state,
  plan = async () => [],
  onEnd = () => {},
  withWorkbench = true,
}: {
  state: MultitaskState | null;
  plan?: () => Promise<WorkerFate[]>;
  onEnd?: (cleanup: boolean) => void;
  withWorkbench?: boolean;
}) {
  const ending = useEndRun({ onPlan: plan, onEnd });
  return <MultitaskBar ending={ending} state={state} onOpenWorkbench={withWorkbench ? () => {} : undefined} />;
}

function render(state: MultitaskState | null, withWorkbench = true) {
  return renderToStaticMarkup(<Bar state={state} withWorkbench={withWorkbench} />);
}

describe("the multitask bar of a chat", () => {
  it("is not there for a chat that is not on a run", () => {
    expect(render(null)).toBe("");
  });

  it("tells a manager with no workers yet what to do next", () => {
    const html = render(manager(0));
    expect(html).toContain("Multitask");
    expect(html).toContain("say what you want done");
    expect(html).toContain(">Follow<");
    expect(html).toContain(">End<");
  });

  it("tells a manager how many workers it has", () => {
    expect(render(manager(1))).toContain("managing 1 worker.");
    expect(render(manager(3))).toContain("managing 3 workers.");
  });

  it("tells a worker whose it is, and lets only the manager end the run", () => {
    const html = render(worker);
    expect(html).toContain("a worker of a run");
    expect(html).toContain("talk to the manager");
    expect(html).toContain(">Follow<");
    expect(html).not.toContain(">End<");
  });

  it("leaves out the way to the workbench where there is none", () => {
    expect(render(manager(2), false)).not.toContain(">Follow<");
  });
});

describe("ending a run from the bar", () => {
  let root: Root | null = null;
  let host: HTMLElement | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
  });

  async function mount(plan: WorkerFate[], onEnd: (cleanup: boolean) => void) {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(<Bar state={manager(plan.length)} onEnd={onEnd} plan={async () => plan} />);
    });
    return host;
  }

  const button = (host: HTMLElement, text: string) =>
    [...host.querySelectorAll("button")].find((item) => item.textContent?.trim() === text) as HTMLButtonElement | undefined;

  it("shows what ending would clear away and what stays, and only then lets the manager choose", async () => {
    const ends = vi.fn();
    const host = await mount([fate("cache", "merged"), fate("docs", "unmerged", "commits not in main")], ends);
    await act(async () => button(host, "End")!.click());
    const panel = host.querySelector('[aria-label="End the multitask run"]')!;
    expect(panel.textContent).toContain("cache");
    expect(panel.textContent).toContain("merged: its chat, worktree and branch are cleared away");
    expect(panel.textContent).toContain("docs");
    expect(panel.textContent).toContain("commits not in main: it stays");
    expect(ends).not.toHaveBeenCalled();

    await act(async () => button(host, "End and clear away 1 worker")!.click());
    expect(ends).toHaveBeenCalledWith(true);
  });

  it("can end the run and keep everything, and can be taken back", async () => {
    const ends = vi.fn();
    const host = await mount([fate("cache", "merged")], ends);
    await act(async () => button(host, "End")!.click());
    await act(async () => button(host, "Cancel")!.click());
    expect(host.querySelector('[aria-label="End the multitask run"]')).toBeNull();
    expect(ends).not.toHaveBeenCalled();

    await act(async () => button(host, "End")!.click());
    await act(async () => button(host, "End, keep everything")!.click());
    expect(ends).toHaveBeenCalledWith(false);
  });

  it("offers no clearing away when no worker is merged", async () => {
    const ends = vi.fn();
    const host = await mount([fate("docs", "uncommitted", "changes nobody committed")], ends);
    await act(async () => button(host, "End")!.click());
    expect(button(host, "End the run")).toBeDefined();
    expect(host.textContent).not.toContain("clear away");
    await act(async () => button(host, "End the run")!.click());
    expect(ends).toHaveBeenCalledWith(false);
  });

  it("ends at once when there are no workers to decide about", async () => {
    const ends = vi.fn();
    const host = await mount([], ends);
    await act(async () => button(host, "End")!.click());
    expect(ends).toHaveBeenCalledWith(false);
    expect(host.querySelector('[aria-label="End the multitask run"]')).toBeNull();
  });
});

describe("how a worker's fate and the end of a run are told", () => {
  it("says why a worker stays", () => {
    expect(fateLine(fate("a", "merged"))).toContain("cleared away");
    expect(fateLine(fate("a", "working"))).toContain("still working");
    expect(fateLine(fate("a", "unmerged", "commits not in main"))).toBe("commits not in main: it stays");
    expect(fateLine(fate("a", "uncommitted"))).toBe("changes nobody committed: it stays");
    expect(fateLine(fate("a", "kept", "another chat works in its folder"))).toBe("another chat works in its folder: it stays");
  });

  it("tells what went and what stayed", () => {
    const report: Cleanup = { removed: ["cache", "api"], kept: [fate("docs", "unmerged", "commits not in main")] };
    const text = endNotice(report);
    expect(text).toContain("Multitask ended.");
    expect(text).toContain("Cleared away 2 workers that were merged: cache, api.");
    expect(text).toContain("Left as they are: docs (commits not in main).");
    expect(endNotice({ removed: [], kept: [] })).toBe("Multitask ended. What the agents said stays on the workbench.");
    expect(endNotice({ removed: ["cache"], kept: [] })).toContain("1 worker that was merged: cache.");
  });
});
