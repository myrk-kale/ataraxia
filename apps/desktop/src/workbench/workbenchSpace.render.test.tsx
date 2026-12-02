// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CrewDetail, CrewSummary, EntryView, FileRow, MemberView, WorkbenchView } from "../lib/workbench";
import { useWorkbench } from "./useWorkbench";
import { WorkbenchSpace } from "./WorkbenchSpace";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// The select that picks a run measures and animates itself; jsdom can do neither.
(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
(Element.prototype as { getAnimations?: () => unknown[] }).getAnimations ??= () => [];

const LEAD = "m-1";
const ALICE = "a-2";
const BOB = "b-3";
const CAROL = "c-4";

let board: WorkbenchView;
let failing: string | null = null;
const calls: { cmd: string; args: Record<string, unknown> | undefined }[] = [];
let pushed: ((event: { payload: unknown }) => void) | null = null;

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: Record<string, unknown>) => {
    calls.push({ cmd, args });
    if (cmd === "workbench_view") {
      return failing ? Promise.reject(new Error(failing)) : Promise.resolve(JSON.parse(JSON.stringify(board)));
    }
    return Promise.resolve(null);
  },
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: (_name: string, handler: (event: { payload: unknown }) => void) => {
    pushed = handler;
    return Promise.resolve(() => undefined);
  },
}));

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

let seq = 0;
function entry(over: Partial<EntryView> & Pick<EntryView, "kind" | "text">): EntryView {
  seq += 1;
  return {
    id: `entry-${seq}`,
    seq,
    crewId: "crew-1",
    author: ALICE,
    authorLabel: "Alice",
    state: "active",
    topic: null,
    why: null,
    paths: [],
    anchor: null,
    to: null,
    replyTo: null,
    createdAt: minutesAgo(30 - seq),
    updatedAt: minutesAgo(30 - seq),
    shortId: `entry-${seq}`,
    toLabel: null,
    ...over,
  };
}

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

const collision: FileRow = {
  repositoryId: "r1",
  repository: "app",
  path: "src/dispatcher.rs",
  generated: false,
  severity: "collision",
  destructive: false,
  touchers: [
    { sessionId: ALICE, change: "modified", additions: 4, deletions: 1, ranges: [[10, 12]], clash: true },
    { sessionId: BOB, change: "modified", additions: 2, deletions: 0, ranges: [[11, 11]], clash: true },
  ],
};

function summary(over: Partial<CrewSummary> = {}): CrewSummary {
  return {
    id: "crew-1",
    manager: LEAD,
    managerTitle: "Lead",
    goal: "a Redis cache, tests and docs",
    createdAt: minutesAgo(40),
    closedAt: null,
    workers: 3,
    state: "running",
    ...over,
  };
}

function fullBoard(over: Partial<CrewDetail> = {}): WorkbenchView {
  seq = 0;
  const entries = [
    entry({ kind: "event", author: null, authorLabel: "Ataraxia", text: "Multitask started: a Redis cache, tests and docs" }),
    entry({ kind: "assign", author: LEAD, authorLabel: "Lead", to: ALICE, toLabel: "Alice", text: "Build the cache in src/cache and keep Dispatcher's API." }),
    entry({
      kind: "decision",
      topic: "type:CacheStore",
      text: "CacheStore has get, set and delete.",
      why: "The tests use a map.",
      anchor: { path: "src/cache/store.rs", rev: null, startLine: 3, endLine: 9 },
    }),
    entry({ kind: "decision", author: BOB, authorLabel: "Bob", topic: "type:CacheStore", state: "contested", text: "get returns a Result." }),
    entry({ kind: "decision", topic: "route:/users", state: "superseded", text: "GET" }),
    entry({ kind: "question", author: BOB, authorLabel: "Bob", to: ALICE, toLabel: "Alice", state: "answered", text: "Which key prefix?" }),
    entry({ kind: "note", text: "The tenant id.", to: BOB, toLabel: "Bob", replyTo: "entry-6" }),
    entry({ kind: "done", author: CAROL, authorLabel: "Carol", to: LEAD, toLabel: "Lead", text: "Docs written on multitask/docs at 7be10d4." }),
  ];
  const members = [
    member({ sessionId: LEAD, title: "Lead", role: "manager", status: "ready" }),
    member({ sessionId: ALICE, title: "Alice", branch: "multitask/cache", filesChanged: 4, additions: 112, deletions: 18 }),
    member({ sessionId: BOB, title: "Bob", branch: "multitask/tests", status: "waiting-permission", filesChanged: 1, additions: 9, deletions: 0 }),
    member({ sessionId: CAROL, title: "Carol", branch: "multitask/docs", status: "ready", reported: true }),
  ];
  const head = summary();
  return {
    workspaceId: "ws1",
    crews: [head],
    crew: { ...head, members, entries, shared: [collision], latestSeq: seq, ...over },
  };
}

let host: HTMLDivElement;
let root: Root;
const opened: string[] = [];
const filesOpened: [string, number | null][] = [];
const picked: (string | null)[] = [];

function Harness({ visible = true, crewId = null, view = "feed", chat = false }: { visible?: boolean; crewId?: string | null; view?: "universe" | "feed"; chat?: boolean }) {
  const state = useWorkbench("ws1", "s1", visible, crewId);
  return (
    <WorkbenchSpace
      board={state}
      crewId={crewId}
      visible={visible}
      onOpenChat={(id) => opened.push(id)}
      onOpenFile={(path, line) => filesOpened.push([path, line])}
      onPickCrew={(id) => picked.push(id)}
      initialView={view}
      renderChat={chat ? (id) => <p>chat of {id}</p> : undefined}
    />
  );
}

async function flush() {
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await Promise.resolve();
  });
}

async function mount(props: Parameters<typeof Harness>[0] = {}) {
  await act(async () => root.render(<Harness {...props} />));
  await flush();
}

const buttons = (within: ParentNode = host) => [...within.querySelectorAll("button")];
const buttonNamed = (name: string, within: ParentNode = host) =>
  buttons(within).find((button) => button.textContent?.trim() === name || button.getAttribute("aria-label") === name);
const views = () => calls.filter((call) => call.cmd === "workbench_view");

async function click(element: Element | null | undefined) {
  expect(element, "an element to press").toBeTruthy();
  await act(async () => (element as HTMLElement).click());
  await flush();
}

/** What the app says when something changes on a workbench. */
async function appSays(payload: unknown) {
  await act(async () => pushed?.({ payload }));
  await flush();
}

beforeEach(() => {
  board = fullBoard();
  failing = null;
  calls.length = 0;
  opened.length = 0;
  filesOpened.length = 0;
  picked.length = 0;
  pushed = null;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("the workbench, read as a chat", () => {
  it("shows the messages oldest first, each under who said it and to whom, and offers nothing to write", async () => {
    await mount();
    const text = host.textContent ?? "";
    const order = ["Multitask started", "Build the cache", "CacheStore has get", "get returns a Result", "Which key prefix?", "The tenant id.", "Docs written"];
    const positions = order.map((part) => text.indexOf(part));
    expect(positions.every((position) => position >= 0), String(positions)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(text).toContain("to Alice");
    expect(text).toContain("Manager");
    // A task is a message of the manager to the worker it is for.
    expect(host.querySelector('ol[aria-label^="Messages"]')).toBeTruthy();
    // Read-only: no field, no form, no send button anywhere.
    expect(host.querySelector("textarea, input, form, select")).toBeNull();
    expect(buttons().some((button) => /send|reply|post/i.test(button.textContent ?? ""))).toBe(false);
    // The strip that said so is gone: the screen is read-only without a banner.
    expect(text).not.toContain("Read-only. You speak to the manager");
    expect(buttonNamed("Open the manager's chat")).toBeUndefined();
  });

  it("names the run, where it stands and what it is for", async () => {
    await mount();
    const text = host.textContent ?? "";
    expect(text).toContain("Multitask");
    expect(text).toContain("Running");
    expect(text).toContain("1 of 3 workers done");
    expect(text).toContain("a Redis cache, tests and docs");
  });

  it("marks a proposal that binds nobody, a decision that was replaced and a question that was answered", async () => {
    await mount();
    const text = host.textContent ?? "";
    expect(text).toContain("Proposal, not adopted");
    expect(text).toContain("Replaced");
    expect(text).toContain("Answered");
    expect(text).toContain("type:CacheStore");
    expect(text).toContain("Why: The tests use a map.");
    // The answer quotes the question it answers.
    expect(text).toContain("Bob: Which key prefix?");
  });

  it("lists who is on the run, what each is doing and what it changed", async () => {
    await mount();
    const roster = host.querySelector('ul[aria-label="Agents on the run"]')!;
    const text = roster.textContent ?? "";
    for (const title of ["Lead", "Alice", "Bob", "Carol"]) {
      expect(text).toContain(title);
    }
    expect(text).toContain("Working");
    expect(text).toContain("Needs your approval");
    expect(text).toContain("Done");
    expect(text).toContain("Waiting");
    expect(text).toContain("multitask/cache");
    expect(text).toContain("4 files");
    expect(text).toContain("+112");
    expect(text).toContain("−18");
    // A worker that has changed nothing says so; the manager is not measured.
    expect(text).toContain("no changes yet");
    expect(text.match(/no changes yet/g)).toHaveLength(1);
  });

  it("opens the chat of an agent, from the roster and from its name", async () => {
    await mount();
    await click(buttonNamed("Open the chat of Alice"));
    expect(opened).toEqual([ALICE]);
    await click(buttons(host.querySelector("ol")!).find((button) => button.textContent === "Bob"));
    expect(opened).toEqual([ALICE, BOB]);
  });

  it("asks which chat's run to read, and reads again when the chat changes", async () => {
    await mount();
    expect(views().at(-1)?.args).toMatchObject({ workspaceId: "ws1", sessionId: "s1" });
  });

  it("clears what the agents said, after asking, and reads the run again", async () => {
    await mount();
    await click(buttonNamed("Clear"));
    expect(calls.some((call) => call.cmd === "workbench_clear")).toBe(false);
    await click(buttonNamed("Cancel"));
    expect(calls.some((call) => call.cmd === "workbench_clear")).toBe(false);
    await click(buttonNamed("Clear"));
    const before = views().length;
    await click(buttons().filter((button) => button.textContent?.trim() === "Clear").at(-1));
    expect(calls.find((call) => call.cmd === "workbench_clear")?.args).toEqual({ crewId: "crew-1" });
    expect(views().length).toBeGreaterThan(before);
  });

  it("opens the file a message points at, at its line", async () => {
    await mount();
    await click(host.querySelector('button[title="Open in Code"]'));
    expect(filesOpened).toEqual([["src/cache/store.rs", 3]]);
  });

  it("says how many files more than one agent changed, and lists them when asked", async () => {
    await mount();
    const details = host.querySelector("details")!;
    expect(details.querySelector("summary")?.textContent).toContain("1 file changed by more than one agent, 1 on the same lines");
    expect(details.textContent).toContain("src/dispatcher.rs");
    expect(details.textContent).toContain("The same lines");
    expect(details.textContent).toContain("Alice (lines 10-12)");
    expect(details.textContent).toContain("Bob (lines 11)");
    expect(details.hasAttribute("open")).toBe(false);
  });

  it("says nothing of overlaps when there are none", async () => {
    board = fullBoard({ shared: [] });
    await mount();
    expect(host.querySelector("details")).toBeNull();
  });

  it("shows a run that ended as ended, and still shows what was said", async () => {
    const ended = summary({ state: "ended", closedAt: minutesAgo(1) });
    board = fullBoard({ ...ended });
    board.crews = [ended];
    await mount();
    const text = host.textContent ?? "";
    expect(text).toContain("Ended");
    expect(text).toContain("Build the cache");
  });

  it("offers a way between runs only when there is more than one", async () => {
    await mount();
    expect(host.querySelector('[aria-label="Run"]')).toBeNull();
    const older = summary({ id: "crew-0", goal: "an earlier run", state: "ended", closedAt: minutesAgo(300), createdAt: minutesAgo(400) });
    board.crews = [summary(), older];
    await appSays({ type: "workbench", workspaceId: "ws1" });
    expect(host.querySelector('[aria-label="Run"]')).toBeTruthy();
  });
});

describe("the universe", () => {
  it("shows each agent as a button, and Feed is one press away", async () => {
    await mount({ view: "universe" });
    const group = host.querySelector('[aria-label="Agents on the run"]')!;
    expect([...group.querySelectorAll("button")].map((button) => button.getAttribute("aria-label"))).toEqual([
      "Open the chat of Lead",
      "Open the chat of Alice",
      "Open the chat of Bob",
      "Open the chat of Carol",
    ]);
    expect(host.querySelector("ol")).toBeNull();
    await click(buttons().find((button) => button.textContent === "Feed"));
    expect(host.querySelector('ol[aria-label^="Messages"]')).toBeTruthy();
  });

  it("opens the whole chat of an agent on the side, and closes it again", async () => {
    await mount({ view: "universe", chat: true });
    expect(host.querySelector("aside")).toBeNull();
    await click(buttonNamed("Open the chat of Alice"));
    const drawer = host.querySelector("aside")!;
    expect(drawer.getAttribute("aria-label")).toBe("Chat of Alice");
    expect(drawer.textContent).toContain(`chat of ${ALICE}`);
    await click(buttonNamed("Open the chat of Bob"));
    expect(host.querySelector("aside")!.textContent).toContain(`chat of ${BOB}`);
    await click(buttonNamed("Close the chat"));
    expect(host.querySelector("aside")).toBeNull();
  });

  it("goes to the chat itself where there is no drawer", async () => {
    await mount({ view: "universe" });
    await click(buttonNamed("Open the chat of Alice"));
    expect(opened).toEqual([ALICE]);
  });
});

describe("while there is no run", () => {
  it("says how to start one and that the screen only follows it", async () => {
    board = { workspaceId: "ws1", crews: [], crew: null };
    await mount();
    const text = host.textContent ?? "";
    expect(text).toContain("Work in parallel with Multitask mode");
    expect(text).toContain("git parhel");
    expect(text).toContain("read-only");
    expect(host.querySelector('ul[aria-label="Agents on the run"]')).toBeNull();
    expect(host.querySelector("textarea, input, form")).toBeNull();
  });
});

describe("keeping up with the run", () => {
  it("reads again when the app says something changed on this workspace, and only this one", async () => {
    await mount();
    const first = views().length;
    expect(first).toBeGreaterThan(0);
    board = fullBoard();
    board.crew!.entries.push(entry({ kind: "note", author: BOB, authorLabel: "Bob", text: "A brand new message" }));
    await appSays({ type: "workbench", workspaceId: "other-workspace" });
    expect(views().length).toBe(first);
    expect(host.textContent).not.toContain("A brand new message");
    await appSays({ type: "workbench", workspaceId: "ws1" });
    expect(views().length).toBeGreaterThan(first);
    expect(host.textContent).toContain("A brand new message");
  });

  it("asks for the run that was picked", async () => {
    await mount({ crewId: "crew-0" });
    expect(views().some((call) => call.args?.crewId === "crew-0")).toBe(true);
  });

  it("keeps what is on screen when a read fails, and says so", async () => {
    await mount();
    failing = "the database is busy";
    await appSays({ type: "workbench", workspaceId: "ws1" });
    expect(host.textContent).toContain("Build the cache");
    expect(host.textContent).toContain("Could not refresh");
    failing = null;
    await appSays({ type: "workbench", workspaceId: "ws1" });
    expect(host.textContent).not.toContain("Could not refresh");
  });

  it("says why the first read failed and reads again when asked", async () => {
    failing = "the database is locked";
    await mount();
    expect(host.textContent).toContain("the database is locked");
    failing = null;
    await click(buttonNamed("Try again"));
    expect(host.textContent).toContain("Build the cache");
  });

  it("tells how many messages came while the reader was reading further up, and goes to the end when asked", async () => {
    await mount();
    const feed = host.querySelector<HTMLElement>('[data-testid="feed"]')!;
    Object.defineProperty(feed, "scrollHeight", { configurable: true, value: 3000 });
    Object.defineProperty(feed, "clientHeight", { configurable: true, value: 500 });
    await act(async () => feed.dispatchEvent(new Event("scroll")));
    expect(buttonNamed("1 new message")).toBeUndefined();
    board = fullBoard();
    board.crew!.entries.push(entry({ kind: "note", author: BOB, authorLabel: "Bob", text: "One more" }));
    board.crew!.latestSeq = seq;
    await appSays({ type: "workbench", workspaceId: "ws1" });
    const pill = buttons().find((button) => /new message/.test(button.textContent ?? ""));
    expect(pill?.textContent).toContain("1 new message");
    await click(pill);
    expect(buttons().some((button) => /new message/.test(button.textContent ?? ""))).toBe(false);
  });
});
