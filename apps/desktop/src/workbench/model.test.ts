import { describe, expect, it } from "vitest";
import type { CrewDetail, EntryView, MemberView } from "../lib/workbench";
import { parseMultitask } from "./multitaskCommand";
import {
  anchorText,
  dayLabel,
  feedOf,
  initialOf,
  newerThan,
  plural,
  rangesText,
  splitPath,
  statusOf,
  summaryText,
  tintOf,
  waitingForApproval,
} from "./model";

const NOW = Date.parse("2026-11-28T12:00:00");
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();

let counter = 0;
function entry(over: Partial<EntryView>): EntryView {
  counter += 1;
  return {
    id: `e${counter}`,
    seq: counter,
    crewId: "crew",
    author: "a",
    authorLabel: "Alice",
    kind: "note",
    state: "active",
    topic: null,
    text: "text",
    why: null,
    paths: [],
    anchor: null,
    to: null,
    replyTo: null,
    createdAt: at(10),
    updatedAt: at(10),
    shortId: `e${counter}`,
    toLabel: null,
    ...over,
  };
}

function member(over: Partial<MemberView>): MemberView {
  return {
    sessionId: "a",
    title: "Alice",
    role: "worker",
    provider: "claude",
    status: "ready",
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

describe("the multitask command", () => {
  it("is the command alone, the command with a request, or the command off", () => {
    expect(parseMultitask("/multitask")).toEqual({ kind: "start", request: "" });
    expect(parseMultitask("  /multitask  ")).toEqual({ kind: "start", request: "" });
    expect(parseMultitask("/multitask add a cache\nand tests")).toEqual({ kind: "start", request: "add a cache\nand tests" });
    expect(parseMultitask("/multitask off")).toEqual({ kind: "off" });
    expect(parseMultitask("/multitask  OFF ")).toEqual({ kind: "off" });
  });

  it("is nothing else: another command, a longer word, or a request that only starts with off", () => {
    expect(parseMultitask("/multitasking")).toBeNull();
    expect(parseMultitask("/multi")).toBeNull();
    expect(parseMultitask("multitask now")).toBeNull();
    expect(parseMultitask("please /multitask")).toBeNull();
    expect(parseMultitask("/multitask offline mode for the app")).toEqual({ kind: "start", request: "offline mode for the app" });
  });
});

describe("names and tints", () => {
  it("gives each agent a tint by its place, the manager first, and none to the app or a chat that left", () => {
    const members = [{ sessionId: "m" }, { sessionId: "a" }, { sessionId: "b" }];
    expect(tintOf("m", members)).toBe(1);
    expect(tintOf("b", members)).toBe(3);
    expect(tintOf(null, members)).toBeNull();
    expect(tintOf("gone", members)).toBeNull();
    const many = Array.from({ length: 8 }, (_, n) => ({ sessionId: `s${n}` }));
    expect(tintOf("s6", many)).toBe(1);
  });

  it("takes the first letter or digit of a name for the avatar", () => {
    expect(initialOf("redis cache")).toBe("R");
    expect(initialOf("  #42 fix")).toBe("4");
    expect(initialOf("ação")).toBe("A");
    expect(initialOf("---")).toBe("?");
  });

  it("splits a path so the file name can be set apart", () => {
    expect(splitPath("src/cache/store.rs")).toEqual({ folder: "src/cache/", name: "store.rs" });
    expect(splitPath("Cargo.lock")).toEqual({ folder: "", name: "Cargo.lock" });
    expect(plural(1, "file")).toBe("1 file");
    expect(plural(3, "worker")).toBe("3 workers");
  });
});

describe("what an agent is doing", () => {
  it("says it in a word, a worker that reported as done whatever its chat says", () => {
    const status = (over: Partial<MemberView>) => statusOf(member(over));
    expect(status({ status: "working" })).toEqual({ word: "Working", tone: "working" });
    expect(status({ status: "starting" }).tone).toBe("working");
    expect(status({ status: "waiting-permission" })).toEqual({ word: "Needs your approval", tone: "needs" });
    expect(status({ status: "failed" }).tone).toBe("bad");
    expect(status({ status: "stopped" }).word).toBe("Stopped");
    expect(status({ status: "ready" })).toEqual({ word: "Idle", tone: "idle" });
    expect(status({ status: "ready", role: "manager" })).toEqual({ word: "Waiting", tone: "idle" });
    expect(status({ status: "working", reported: true })).toEqual({ word: "Done", tone: "done" });
    // The manager has no `done`.
    expect(status({ status: "ready", role: "manager", reported: true }).word).toBe("Waiting");
  });

  it("counts the workers waiting for the developer's approval", () => {
    const crew = {
      members: [member({ status: "waiting-permission" }), member({ sessionId: "b", status: "working" }), member({ sessionId: "c", status: "waiting-permission" })],
    };
    expect(waitingForApproval(crew)).toBe(2);
    expect(waitingForApproval(null)).toBe(0);
    expect(waitingForApproval(undefined)).toBe(0);
  });

  it("says where the run stands", () => {
    const crew = (over: Partial<CrewDetail>) =>
      ({
        state: "running",
        workers: 3,
        members: [member({ reported: true }), member({ sessionId: "b" }), member({ sessionId: "c" })],
        ...over,
      }) as CrewDetail;
    expect(summaryText(crew({}))).toBe("1 of 3 workers done");
    expect(summaryText(crew({ workers: 0, members: [] }))).toBe("No workers yet");
    expect(summaryText(crew({ state: "finished" }))).toBe("All 3 workers done, ready to join");
    expect(summaryText(crew({ state: "ended" }))).toBe("Ended");
    expect(summaryText(crew({ state: "finished", workers: 1 }))).toBe("All 1 worker done, ready to join");
  });
});

describe("where in the code", () => {
  it("names the file, the lines and nothing else", () => {
    expect(anchorText({ path: "src/a.rs", rev: "feat@abc", startLine: null, endLine: null })).toBe("src/a.rs");
    expect(anchorText({ path: "src/a.rs", rev: null, startLine: 4, endLine: null })).toBe("src/a.rs:4");
    expect(anchorText({ path: "src/a.rs", rev: null, startLine: 4, endLine: 4 })).toBe("src/a.rs:4");
    expect(anchorText({ path: "src/a.rs", rev: null, startLine: 4, endLine: 9 })).toBe("src/a.rs:4-9");
    expect(rangesText([[10, 12], [40, 40], [50, 52], [60, 61]])).toBe("10-12, 40, 50-52");
  });
});

describe("the run as a chat reads", () => {
  it("puts a day marker where the day changes and the app's lines on their own", () => {
    const items = feedOf(
      [
        entry({ kind: "event", author: null, text: "Multitask started", createdAt: new Date(NOW - 26 * 3_600_000).toISOString() }),
        entry({ createdAt: at(30) }),
      ],
      NOW,
    );
    expect(items.map((item) => item.type)).toEqual(["day", "event", "day", "group"]);
    expect(items[0]).toMatchObject({ label: "Yesterday" });
    expect(items[2]).toMatchObject({ label: "Today" });
  });

  it("puts what one agent said to the same one, close in time, under one name", () => {
    const items = feedOf(
      [
        entry({ createdAt: at(12), text: "one" }),
        entry({ createdAt: at(11), text: "two" }),
        entry({ createdAt: at(10), text: "three", to: "b", toLabel: "Bob" }),
        entry({ createdAt: at(9), text: "four", author: "b", authorLabel: "Bob" }),
      ],
      NOW,
    );
    const groups = items.filter((item) => item.type === "group");
    expect(groups.map((group) => group.entries.map((e) => e.text))).toEqual([["one", "two"], ["three"], ["four"]]);
    expect(groups[1]).toMatchObject({ toLabel: "Bob" });
  });

  it("starts a new group after a pause, and gives each task a group of its own", () => {
    const items = feedOf(
      [
        entry({ createdAt: at(40), text: "early" }),
        entry({ createdAt: at(10), text: "late" }),
        entry({ kind: "assign", author: "m", authorLabel: "Lead", to: "a", toLabel: "Alice", createdAt: at(9), text: "task 1" }),
        entry({ kind: "assign", author: "m", authorLabel: "Lead", to: "a", toLabel: "Alice", createdAt: at(9), text: "task 2" }),
        entry({ author: "m", authorLabel: "Lead", to: "a", toLabel: "Alice", createdAt: at(8), text: "a note after a task" }),
      ],
      NOW,
    );
    const groups = items.filter((item) => item.type === "group");
    expect(groups.map((group) => group.entries.map((e) => e.text))).toEqual([["early"], ["late"], ["task 1"], ["task 2"], ["a note after a task"]]);
  });

  it("names the day as today, yesterday, or the date", () => {
    expect(dayLabel(at(5), NOW)).toBe("Today");
    expect(dayLabel(new Date(NOW - 24 * 3_600_000).toISOString(), NOW)).toBe("Yesterday");
    expect(dayLabel(new Date(NOW - 10 * 24 * 3_600_000).toISOString(), NOW)).toMatch(/2026/);
    expect(dayLabel("not a date", NOW)).toBe("");
  });

  it("counts what is new, not the app's own lines", () => {
    const entries = [entry({ seq: 1 }), entry({ seq: 2, kind: "event", author: null }), entry({ seq: 3 }), entry({ seq: 4 })];
    expect(newerThan(entries, 1)).toBe(2);
    expect(newerThan(entries, 4)).toBe(0);
  });
});
