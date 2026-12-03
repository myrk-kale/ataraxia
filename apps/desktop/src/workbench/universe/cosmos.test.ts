import { describe, expect, it } from "vitest";
import type { EntryView, MemberView } from "../../lib/workbench";
import { Cosmos, unreadFor, type Reading, type Speech } from "./cosmos";

function member(sessionId: string, over: Partial<MemberView> = {}): MemberView {
  return {
    sessionId,
    title: sessionId,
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

let seq = 0;
function entry(over: Partial<EntryView> & Pick<EntryView, "author">): EntryView {
  seq += 1;
  return {
    id: `e${seq}`,
    seq,
    crewId: "c",
    authorLabel: "",
    kind: "note",
    state: "active",
    topic: null,
    text: `message ${seq}`,
    why: null,
    paths: [],
    anchor: null,
    to: null,
    replyTo: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    shortId: "",
    toLabel: null,
    ...over,
  };
}

const lead = member("lead", { role: "manager" });
const alice = member("alice");
const bob = member("bob");

describe("unreadFor", () => {
  it("is what is past the cursor, written by somebody else, for the agent or for everyone", () => {
    const entries = [
      entry({ author: "alice", to: "bob" }),
      entry({ author: "alice", to: "lead" }),
      entry({ author: "alice", to: null }),
      entry({ author: "bob", to: null }),
      entry({ author: null, kind: "event" }),
    ];
    expect(unreadFor(bob, entries).map((item) => item.seq)).toEqual([entries[0].seq, entries[2].seq]);
    expect(unreadFor({ ...bob, readSeq: entries[0].seq }, entries).map((item) => item.seq)).toEqual([entries[2].seq]);
  });
});

describe("Cosmos", () => {
  function world() {
    const cosmos = new Cosmos();
    cosmos.resize(800, 560);
    const spoke: Speech[] = [];
    const read: Reading[] = [];
    cosmos.onSpeak = (item) => spoke.push(item);
    cosmos.onRead = (item) => read.push(item);
    return { cosmos, spoke, read };
  }
  const run = (cosmos: Cosmos, seconds: number) => {
    for (let i = 0; i < seconds * 20; i += 1) {
      cosmos.step(0.05);
    }
  };
  const balls = (cosmos: Cosmos) => cosmos.frame().balls.length;

  it("puts the manager in the middle and the workers around it, one drop each", () => {
    const { cosmos } = world();
    cosmos.sync([lead, alice, bob], []);
    run(cosmos, 5);
    const middle = cosmos.position("lead")!;
    expect(Math.abs(middle.x - 400)).toBeLessThan(15);
    expect(Math.abs(middle.y - 280)).toBeLessThan(15);
    expect(cosmos.position("alice")!.y).not.toBeCloseTo(middle.y, -1);
    expect(balls(cosmos)).toBe(3);
  });

  it("starts with what is already unread circling its reader, without telling it again", () => {
    const { cosmos, spoke } = world();
    cosmos.sync([lead, alice], [entry({ author: "lead", to: "alice" })]);
    expect(balls(cosmos)).toBe(3);
    expect(spoke).toEqual([]);
  });

  it("sends a new message across, keeps it until it is read and draws it in when it is", () => {
    const { cosmos, spoke, read } = world();
    const first = entry({ author: "lead", to: "alice" });
    cosmos.sync([lead, alice], [first]);
    const second = entry({ author: "alice", to: "lead", kind: "question" });
    cosmos.sync([lead, alice], [first, second]);
    expect(spoke).toEqual([{ agent: "alice", text: second.text, kind: "question" }]);
    expect(balls(cosmos)).toBe(4);
    // A droplet in flight pulls a neck behind it.
    cosmos.step(0.3);
    expect(cosmos.frame().threads.some((thread) => thread.neck)).toBe(true);
    run(cosmos, 3);
    expect(balls(cosmos)).toBe(4);

    // The manager has read it: the droplet goes into the manager and is gone.
    cosmos.sync([{ ...lead, readSeq: second.seq }, alice], [first, second]);
    expect(read).toEqual([{ reader: "lead", author: "alice", kind: "question" }]);
    run(cosmos, 2);
    expect(balls(cosmos)).toBe(3);
  });

  it("draws at most five unread messages around one agent", () => {
    const { cosmos } = world();
    const many = Array.from({ length: 9 }, () => entry({ author: "lead", to: "alice" }));
    cosmos.sync([lead, alice], many);
    expect(balls(cosmos)).toBe(2 + 5);
  });

  it("joins the agents that talk with a line, and an ended run has nothing in flight", () => {
    const { cosmos } = world();
    const entries = [entry({ author: "lead", to: "alice" })];
    cosmos.sync([lead, alice, bob], entries);
    expect(cosmos.frame().threads.filter((thread) => !thread.neck)).toHaveLength(1);
    cosmos.sync([lead, alice, bob], entries, true);
    run(cosmos, 2);
    expect(balls(cosmos)).toBe(3);
  });

  it("does not move or fly for a reader who asked for less motion", () => {
    const { cosmos } = world();
    cosmos.reduced = true;
    const first = entry({ author: "lead", to: "alice" });
    cosmos.sync([lead, alice], [first]);
    const second = entry({ author: "alice", to: "lead" });
    cosmos.sync([lead, alice], [first, second]);
    expect(cosmos.frame().threads.some((thread) => thread.neck)).toBe(false);
    cosmos.sync([{ ...lead, readSeq: second.seq }, alice], [first, second]);
    expect(balls(cosmos)).toBe(3);
  });
});

describe("moving an agent by hand", () => {
  function settled(world: Cosmos) {
    world.reduced = true;
    world.resize(800, 600);
    world.sync([lead, alice, bob], []);
    return world;
  }

  it("leaves it where it was dropped, and the others where they were", () => {
    const world = settled(new Cosmos());
    const before = world.position("bob");
    world.grab("alice");
    world.drag("alice", 100, 120);
    world.release("alice");
    world.step(1);
    expect(world.position("alice")).toMatchObject({ x: 100, y: 120 });
    expect(world.position("bob")).toEqual(before);
    expect(world.moved).toBe(true);
  });

  it("keeps it inside the board", () => {
    const world = settled(new Cosmos());
    world.drag("alice", -50, 9999);
    const at = world.position("alice");
    expect(at?.x).toBe(at?.r);
    expect(at?.y).toBe(600 - (at?.r ?? 0));
  });

  it("keeps its place, in proportion, when the board is resized", () => {
    const world = settled(new Cosmos());
    world.drag("alice", 400, 300);
    world.resize(1600, 1200);
    expect(world.position("alice")).toMatchObject({ x: 800, y: 600 });
  });

  it("tells when the first agent is moved and when the last one is put back", () => {
    const world = settled(new Cosmos());
    const seen: boolean[] = [];
    world.onLayout = (moved) => seen.push(moved);
    world.drag("alice", 100, 100);
    world.drag("alice", 120, 110);
    world.reset();
    expect(seen).toEqual([true, false]);
    expect(world.moved).toBe(false);
  });
});
