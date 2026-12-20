// Browser-only stand-in for the multitask commands, so the screen can be reviewed with `pnpm dev`.
// `?workbench=empty` starts with no run; by default a manager and three workers are mid-task, and
// `?workbench=ended` shows a run the developer ended.
import type {
  CrewDetail,
  CrewSummary,
  EntryView,
  FileRow,
  MemberView,
  MultitaskState,
  Role,
  WorkbenchView,
} from "../lib/workbench";
import type { ProviderKind, SessionStatus } from "../lib/workspace";

type Emit = (event: string, payload: unknown) => void;

const WORKSPACE = "ws1";
const CREW = "crew-1";
const MANAGER = "s1";
const preset = new URLSearchParams(window.location.search).get("workbench");

type Person = {
  title: string;
  role: Role;
  provider: ProviderKind;
  status: SessionStatus;
  branch: string | null;
  reported: boolean;
  files: [number, number, number];
};

const people: Record<string, Person> = {
  s1: { title: "Add caching and tests", role: "manager", provider: "claude", status: "ready", branch: null, reported: false, files: [0, 0, 0] },
  s2: { title: "Redis cache", role: "worker", provider: "claude", status: "working", branch: "multitask/redis-cache", reported: false, files: [4, 112, 18] },
  s3: { title: "Service tests", role: "worker", provider: "claude", status: "waiting-permission", branch: "multitask/service-tests", reported: false, files: [3, 57, 9] },
  s4: { title: "API docs", role: "worker", provider: "claude", status: "ready", branch: "multitask/api-docs", reported: true, files: [2, 64, 0] },
};

let seq = 0;
let entries: EntryView[] = [];
/** How far each agent has read: what is past it and meant for it is unread. */
let reads: Record<string, number> = {};
let ended = preset === "ended";

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

function add(over: Partial<EntryView> & Pick<EntryView, "kind" | "text">, ago: number): EntryView {
  seq += 1;
  const author = over.author === undefined ? "s2" : over.author;
  const entry: EntryView = {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
    seq,
    crewId: CREW,
    author,
    authorLabel: author === null ? "Ataraxia" : (people[author]?.title ?? "Agent"),
    state: "active",
    topic: null,
    why: null,
    paths: [],
    anchor: null,
    to: null,
    replyTo: null,
    createdAt: minutesAgo(ago),
    updatedAt: minutesAgo(ago),
    shortId: "",
    toLabel: null,
    ...over,
  };
  entry.shortId = entry.id.slice(0, 8);
  entries.push(entry);
  return entry;
}

function to(id: string) {
  return { to: id, toLabel: people[id].title };
}

function seed() {
  seq = 0;
  entries = [];
  if (preset === "empty") {
    return;
  }
  add({ kind: "event", author: null, text: "Multitask started: add a Redis cache to the dispatcher, write tests for the services and update the API docs" }, 41);
  add(
    {
      kind: "assign",
      author: "s1",
      ...to("s2"),
      text: "The developer wants a Redis cache in front of the dispatcher lookups. Yours is src/dispatcher.rs and src/cache/. Keep the public API of Dispatcher as it is; the tests worker will mock your cache through the CacheStore trait, so settle its shape early and post it. Check with `cargo test -p dispatcher`.",
    },
    40,
  );
  add({ kind: "assign", author: "s1", ...to("s3"), text: "Write unit tests for the services in src/services/. Do not change production code unless a test shows a bug: if it does, tell the Redis cache worker or me." }, 40);
  add({ kind: "assign", author: "s1", ...to("s4"), text: "Update docs/api.md for the new cache headers (X-Cache: hit|miss) and document the retry policy." }, 40);
  add(
    {
      kind: "decision",
      author: "s2",
      topic: "type:CacheStore",
      text: "CacheStore is a trait with get(key) -> Option<Bytes>, set(key, bytes, ttl) and delete(key).",
      why: "The tests can use an in-memory implementation.",
      anchor: { path: "src/cache/store.rs", rev: "multitask/redis-cache@a41f9c2", startLine: 3, endLine: 18 },
    },
    33,
  );
  add({ kind: "note", author: "s3", text: "Got it, I will mock CacheStore with an in-memory map and start with the dispatcher tests.", replyTo: entries[entries.length - 1].id, ...to("s2") }, 31);
  add({ kind: "note", author: "s4", text: "The header name is X-Cache. Which TTL should I document?", ...to("s2") }, 27);
  add({ kind: "note", author: "s2", text: "60 seconds by default, per-key override. It is in src/cache/config.rs.", ...to("s4"), paths: ["src/cache/config.rs"] }, 26);
  add(
    {
      kind: "decision",
      author: "s3",
      topic: "type:CacheStore",
      state: "contested",
      text: "get should return Result<Option<Bytes>> so a tests double can simulate Redis being down.",
    },
    19,
  );
  add({ kind: "question", author: "s3", text: "Can I add a small error type to the cache module for that?", ...to("s1") }, 18);
  add(
    { kind: "done", author: "s4", text: "docs/api.md updated on multitask/api-docs (commit 7be10d4): the cache header and the retry policy.", paths: ["docs/api.md"] },
    9,
  );
  add({ kind: "note", author: "s2", text: "I am touching src/dispatcher.rs lines 40-80 for the lookup path: do not edit that part.", paths: ["src/dispatcher.rs"] }, 4);
  if (ended) {
    add({ kind: "event", author: null, text: "Multitask ended" }, 1);
  }
}
seed();
// Everyone has read what was said up to the middle of the run; the last messages wait for their reader.
reads = { s1: seq, s2: seq - 2, s3: seq - 3, s4: seq - 4 };

/**
 * A run that moves, for `pnpm dev`: every few seconds an agent says something, and one that was
 * behind reads what waits for it. Turn it off with `?workbench=still`.
 */
const script: (() => void)[] = [
  () => add({ kind: "note", author: "s3", text: "Starting on the dispatcher tests now.", ...to("s2") }, 0),
  () => (reads.s2 = seq),
  () => add({ kind: "decision", author: "s2", topic: "route:/cache", text: "Cache keys are prefixed with the tenant id.", why: "Tenants share one Redis." }, 0),
  () => (reads.s3 = seq),
  () => (reads.s4 = seq),
  () => add({ kind: "question", author: "s4", text: "Is 60 seconds the TTL to document?", ...to("s1") }, 0),
  () => (reads.s1 = seq),
  () => add({ kind: "note", author: "s1", text: "Yes, 60 seconds. Keep it short.", ...to("s4") }, 0),
  () => (reads.s4 = seq),
];
let live = false;
function goLive(emit: Emit) {
  if (live || preset === "empty" || preset === "ended" || preset === "still") {
    return;
  }
  live = true;
  let step = 0;
  window.setInterval(() => {
    script[step % script.length]();
    step += 1;
    emit("insight://event", { type: "workbench", workspaceId: WORKSPACE });
  }, 4500);
}

function memberViews(): MemberView[] {
  return Object.entries(people).map(([id, person]) => {
    const last = [...entries].reverse().find((entry) => entry.author === id);
    return {
      sessionId: id,
      title: person.title,
      role: person.role,
      provider: person.provider,
      status: ended ? "ready" : person.status,
      branch: person.branch,
      worktree: person.branch ? `/work/app-${person.branch.split("/")[1]}` : null,
      filesChanged: person.files[0],
      additions: person.files[1],
      deletions: person.files[2],
      lastPostAt: last?.createdAt ?? null,
      readSeq: reads[id] ?? 0,
      reported: person.reported,
      problem: null,
    };
  });
}

function shared(): FileRow[] {
  return [
    {
      repositoryId: "r1",
      repository: "app",
      path: "src/dispatcher.rs",
      generated: false,
      severity: "collision",
      destructive: false,
      touchers: [
        { sessionId: "s2", change: "modified", additions: 40, deletions: 6, ranges: [[40, 80]], clash: true },
        { sessionId: "s3", change: "modified", additions: 3, deletions: 1, ranges: [[72, 74]], clash: true },
      ],
    },
    {
      repositoryId: "r1",
      repository: "app",
      path: "Cargo.lock",
      generated: true,
      severity: "shared",
      destructive: false,
      touchers: [
        { sessionId: "s2", change: "modified", additions: 12, deletions: 2, ranges: [], clash: false },
        { sessionId: "s3", change: "modified", additions: 4, deletions: 0, ranges: [], clash: false },
      ],
    },
  ];
}

function summary(): CrewSummary {
  const workers = Object.values(people).filter((person) => person.role === "worker");
  return {
    id: CREW,
    manager: MANAGER,
    managerTitle: people[MANAGER].title,
    goal: "add a Redis cache to the dispatcher, write tests for the services and update the API docs",
    createdAt: minutesAgo(41),
    closedAt: ended ? minutesAgo(1) : null,
    workers: workers.length,
    state: ended ? "ended" : workers.every((person) => person.reported) ? "finished" : "running",
  };
}

function view(): WorkbenchView {
  if (preset === "empty") {
    return { workspaceId: WORKSPACE, crews: [], crew: null };
  }
  const head = summary();
  const crew: CrewDetail = {
    ...head,
    members: memberViews(),
    entries: JSON.parse(JSON.stringify(entries)) as EntryView[],
    shared: ended ? [] : shared(),
    latestSeq: seq,
  };
  return { workspaceId: WORKSPACE, crews: [head], crew };
}

let state: MultitaskState | null = preset === "empty" || ended ? null : { crewId: CREW, role: "manager", manager: MANAGER, goal: summary().goal, workers: 3 };

export function handleWorkbench(cmd: string, args: Record<string, unknown> | undefined, emit: Emit): { handled: boolean; value?: unknown } {
  const done = (value: unknown = null) => {
    emit("insight://event", { type: "workbench", workspaceId: WORKSPACE });
    return { handled: true, value };
  };
  switch (cmd) {
    case "workbench_view":
      goLive(emit);
      return { handled: true, value: view() };
    case "workbench_clear": {
      const removed = entries.length;
      entries = [];
      return done(removed);
    }
    case "multitask_state":
      return { handled: true, value: args?.sessionId === MANAGER || preset !== "empty" ? state : null };
    case "multitask_start": {
      state = { crewId: CREW, role: "manager", manager: String(args?.sessionId ?? MANAGER), goal: String(args?.goal ?? ""), workers: 0 };
      return done(state);
    }
    case "multitask_cleanup_plan":
      return {
        handled: true,
        value: [
          { sessionId: "s2", name: "Redis cache", branch: "multitask/redis-cache", fate: "working", note: "still working" },
          { sessionId: "s3", name: "Service tests", branch: "multitask/service-tests", fate: "uncommitted", note: "uncommitted changes" },
          { sessionId: "s4", name: "API docs", branch: "multitask/api-docs", fate: "merged", note: null },
        ],
      };
    case "multitask_end": {
      state = null;
      ended = true;
      return done({
        removed: args?.cleanup ? ["API docs"] : [],
        kept: [
          { sessionId: "s2", name: "Redis cache", branch: "multitask/redis-cache", fate: "working", note: "still working" },
        ],
      });
    }
    case "multitask_stop":
      state = null;
      ended = true;
      return done();
    default:
      return { handled: false };
  }
}
