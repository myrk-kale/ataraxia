import type { EntryKind, EntryView, MemberView } from "../../lib/workbench";
import { statusOf } from "../model";

/** At most this many unread messages orbit one agent; the rest are counted, not drawn. */
export const MAX_ORBIT = 5;

/** What an agent has been sent and its agent has not read yet: what is past its read cursor. */
export function unreadFor(member: Pick<MemberView, "sessionId" | "readSeq">, entries: readonly EntryView[]): EntryView[] {
  return entries.filter(
    (entry) =>
      entry.author !== null &&
      entry.author !== member.sessionId &&
      entry.kind !== "event" &&
      entry.seq > member.readSeq &&
      (entry.to === null || entry.to === member.sessionId),
  );
}

/** Colour slot of a blob: 0 asks for attention (amber), 1 and up are the agents' tints. */
export type Slot = number;

export type Ball = { x: number; y: number; r: number; slot: Slot };
/** A line between two agents that talk (`neck: false`), or the liquid a droplet pulls behind it as it leaves. */
export type Thread = { x1: number; y1: number; x2: number; y2: number; w: number; slot: Slot; neck: boolean };
export type Frame = { balls: Ball[]; threads: Thread[] };

type Agent = {
  id: string;
  role: MemberView["role"];
  slot: Slot;
  x: number;
  y: number;
  tx: number;
  ty: number;
  r: number;
  phase: number;
  /** 0 to 1: a bump when it has just read something. */
  pulse: number;
  working: boolean;
  unread: number;
  /** Where the user left it, as a share of the width and the height, so a resize keeps it in place. */
  pin: { fx: number; fy: number } | null;
  /** The pointer has it: it follows closely and does not drift. */
  held: boolean;
};

type Drop = {
  key: string;
  from: string;
  to: string;
  slot: Slot;
  phase: "fly" | "orbit" | "absorb";
  t: number;
  slotIndex: number;
  angle: number;
  x: number;
  y: number;
  r: number;
  /** Where it was when it began to be absorbed. */
  ax: number;
  ay: number;
};

export type Speech = { agent: string; text: string; kind: EntryKind };
export type Reading = { reader: string; author: string; kind: EntryKind };

const FLY_SECONDS = 1.6;
const ABSORB_SECONDS = 0.9;
const TAU = Math.PI * 2;

/** A stable 0..1 from a string, so each agent drifts out of step with the others. */
function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  }
  return ((h >>> 0) % 1000) / 1000;
}

const ease = (t: number) => t * t * (3 - 2 * t);

/**
 * The run as a small world: each agent is a drop of liquid, each message a droplet. A message for
 * an agent that has not read it yet circles that agent; when the agent reads it, the droplet is
 * drawn in. Pure maths, no DOM and no GL: the screen only draws what `frame` returns.
 */
export class Cosmos {
  width = 800;
  height = 560;
  reduced = false;
  onSpeak: (speech: Speech) => void = () => undefined;
  onRead: (reading: Reading) => void = () => undefined;
  /** Called when an agent is first moved by hand, or the last one is put back. */
  onLayout: (moved: boolean) => void = () => undefined;

  private agents = new Map<string, Agent>();
  private drops = new Map<string, Drop>();
  private pairs: { a: string; b: string; w: number }[] = [];
  private order: string[] = [];
  private primed = false;
  private lastSeq = 0;
  private time = 0;

  resize(width: number, height: number) {
    this.width = width > 0 ? width : 800;
    this.height = height > 0 ? height : 560;
    this.place();
  }

  /** Reads the run: who is on it, what they said, and how far each has read. */
  sync(members: readonly MemberView[], entries: readonly EntryView[], calm = false) {
    const alive = new Set(members.map((member) => member.sessionId));
    const wasMoved = this.moved;
    for (const id of [...this.agents.keys()]) {
      if (!alive.has(id)) {
        this.agents.delete(id);
      }
    }
    if (wasMoved && !this.moved) {
      this.onLayout(false);
    }
    this.order = members.map((member) => member.sessionId);
    members.forEach((member, index) => {
      const tone = statusOf(member).tone;
      let agent = this.agents.get(member.sessionId);
      if (!agent) {
        agent = {
          id: member.sessionId,
          role: member.role,
          slot: 1,
          x: this.width / 2,
          y: this.height / 2,
          tx: this.width / 2,
          ty: this.height / 2,
          r: 0,
          phase: hash(member.sessionId) * TAU,
          pulse: 0,
          working: false,
          unread: 0,
          pin: null,
          held: false,
        };
        this.agents.set(member.sessionId, agent);
      }
      agent.role = member.role;
      agent.slot = tone === "needs" ? 0 : (index % 6) + 1;
      agent.working = tone === "working";
    });
    this.place();

    const slotOf = (id: string | null) => (id ? (this.agents.get(id)?.slot ?? 1) : 1);
    const wanted = new Map<string, { entry: EntryView; to: string; index: number }>();
    for (const member of members) {
      const unread = calm ? [] : unreadFor(member, entries);
      const agent = this.agents.get(member.sessionId);
      if (agent) {
        agent.unread = unread.length;
      }
      unread.slice(-MAX_ORBIT).forEach((entry, index) => wanted.set(`${entry.id}>${member.sessionId}`, { entry, to: member.sessionId, index }));
    }

    for (const [key, want] of wanted) {
      const author = want.entry.author;
      if (this.drops.has(key) || !author) {
        continue;
      }
      const source = this.agents.get(author) ?? this.agents.get(want.to);
      const flies = this.primed && !this.reduced;
      this.drops.set(key, {
        key,
        from: author,
        to: want.to,
        slot: slotOf(author),
        phase: flies ? "fly" : "orbit",
        t: flies ? 0 : 1,
        slotIndex: want.index,
        angle: 0,
        x: source?.x ?? 0,
        y: source?.y ?? 0,
        r: 7,
        ax: 0,
        ay: 0,
      });
    }
    for (const drop of this.drops.values()) {
      const want = wanted.get(drop.key);
      if (want) {
        drop.slotIndex = want.index;
      } else if (drop.phase !== "absorb") {
        const entry = entries.find((candidate) => `${candidate.id}>${drop.to}` === drop.key);
        if (this.reduced || !this.primed) {
          this.drops.delete(drop.key);
          continue;
        }
        drop.phase = "absorb";
        drop.t = 0;
        drop.ax = drop.x;
        drop.ay = drop.y;
        this.onRead({ reader: drop.to, author: drop.from, kind: entry?.kind ?? "note" });
      }
    }

    // Who has been talking to whom, as the threads between them.
    const counts = new Map<string, { a: string; b: string; n: number }>();
    for (const entry of entries.slice(-30)) {
      if (!entry.author || !entry.to || entry.kind === "event") {
        continue;
      }
      const [a, b] = entry.author < entry.to ? [entry.author, entry.to] : [entry.to, entry.author];
      const key = `${a}|${b}`;
      const seen = counts.get(key) ?? { a, b, n: 0 };
      seen.n += 1;
      counts.set(key, seen);
    }
    this.pairs = [...counts.values()].map(({ a, b, n }) => ({ a, b, w: Math.min(1, 0.25 + n / 6) }));

    // What was just said, once the first read is done: it is told, not replayed.
    const newest = entries.reduce((seq, entry) => Math.max(seq, entry.seq), 0);
    if (this.primed) {
      for (const entry of entries) {
        if (entry.seq > this.lastSeq && entry.author && entry.kind !== "event") {
          this.onSpeak({ agent: entry.author, text: entry.text, kind: entry.kind });
        }
      }
    }
    this.lastSeq = newest;
    this.primed = true;
  }

  /** The manager in the middle, the workers around it. */
  private place() {
    const { width, height } = this;
    const scale = Math.min(1.15, Math.max(0.7, Math.min(width, height) / 640));
    const workers = this.order.filter((id) => this.agents.get(id)?.role !== "manager");
    const rx = Math.max(90, width * 0.32);
    const ry = Math.max(80, height * 0.28);
    let slot = 0;
    for (const id of this.order) {
      const agent = this.agents.get(id);
      if (!agent) {
        continue;
      }
      agent.r = (agent.role === "manager" ? 46 : 36) * scale;
      if (agent.pin) {
        agent.tx = agent.pin.fx * width;
        agent.ty = agent.pin.fy * height;
        if (agent.role !== "manager") {
          slot += 1;
        }
        continue;
      }
      if (agent.role === "manager") {
        agent.tx = width / 2;
        agent.ty = height / 2;
        continue;
      }
      const angle = -Math.PI / 2 + (slot / Math.max(1, workers.length)) * TAU;
      slot += 1;
      agent.tx = width / 2 + Math.cos(angle) * rx;
      agent.ty = height / 2 + Math.sin(angle) * ry;
    }
    if (this.reduced) {
      for (const agent of this.agents.values()) {
        agent.x = agent.tx;
        agent.y = agent.ty;
      }
    }
  }

  /** Whether any agent was moved by hand. */
  get moved(): boolean {
    return [...this.agents.values()].some((agent) => agent.pin !== null);
  }

  /** The pointer takes hold of an agent. */
  grab(id: string) {
    const agent = this.agents.get(id);
    if (agent) {
      agent.held = true;
    }
  }

  /** Where the pointer wants the agent's centre; it stays inside the board and stays there when let go. */
  drag(id: string, x: number, y: number) {
    const agent = this.agents.get(id);
    if (!agent) {
      return;
    }
    const wasMoved = this.moved;
    const px = Math.min(Math.max(x, agent.r), Math.max(agent.r, this.width - agent.r));
    const py = Math.min(Math.max(y, agent.r), Math.max(agent.r, this.height - agent.r));
    agent.pin = { fx: px / this.width, fy: py / this.height };
    agent.tx = px;
    agent.ty = py;
    if (this.reduced) {
      agent.x = px;
      agent.y = py;
    }
    if (!wasMoved) {
      this.onLayout(true);
    }
  }

  /** The pointer lets go; the agent stays where it was left. */
  release(id: string) {
    const agent = this.agents.get(id);
    if (agent) {
      agent.held = false;
    }
  }

  /** Puts every agent back in its place around the manager. */
  reset() {
    for (const agent of this.agents.values()) {
      agent.pin = null;
      agent.held = false;
    }
    this.place();
    this.onLayout(false);
  }

  /** Where an agent is, for the labels. */
  position(id: string): { x: number; y: number; r: number } | null {
    const agent = this.agents.get(id);
    return agent ? { x: agent.x, y: agent.y, r: agent.r } : null;
  }

  step(dt: number) {
    const span = Math.min(dt, 0.05);
    this.time += span;
    for (const agent of this.agents.values()) {
      const follow = 1 - Math.exp(-span * (agent.held ? 28 : 2.6));
      const drift = this.reduced || agent.held ? 0 : 7;
      const gx = agent.tx + Math.sin(this.time * 0.31 + agent.phase) * drift;
      const gy = agent.ty + Math.cos(this.time * 0.27 + agent.phase * 1.3) * drift;
      agent.x += (gx - agent.x) * follow;
      agent.y += (gy - agent.y) * follow;
      agent.pulse = Math.max(0, agent.pulse - span * 1.5);
    }
    for (const drop of this.drops.values()) {
      const target = this.agents.get(drop.to);
      const source = this.agents.get(drop.from);
      if (!target) {
        this.drops.delete(drop.key);
        continue;
      }
      const orbit = target.r + 40;
      const turn = this.reduced ? 0 : this.time * 0.35;
      const around = (drop.slotIndex / MAX_ORBIT) * TAU + turn + hash(drop.to) * TAU;
      const rest = { x: target.x + Math.cos(around) * orbit, y: target.y + Math.sin(around) * orbit };
      if (drop.phase === "fly") {
        drop.t = Math.min(1, drop.t + span / FLY_SECONDS);
        const from = source ?? target;
        const k = ease(drop.t);
        // A bow, not a straight line: the droplet leans away from the chord.
        const bx = (from.x + rest.x) / 2 + (rest.y - from.y) * 0.22;
        const by = (from.y + rest.y) / 2 - (rest.x - from.x) * 0.22;
        drop.x = (1 - k) * (1 - k) * from.x + 2 * (1 - k) * k * bx + k * k * rest.x;
        drop.y = (1 - k) * (1 - k) * from.y + 2 * (1 - k) * k * by + k * k * rest.y;
        drop.r = 7;
        if (drop.t >= 1) {
          drop.phase = "orbit";
        }
      } else if (drop.phase === "orbit") {
        drop.x += (rest.x - drop.x) * (1 - Math.exp(-span * 5));
        drop.y += (rest.y - drop.y) * (1 - Math.exp(-span * 5));
        drop.r = 7 + Math.sin(this.time * 1.6 + drop.slotIndex) * (this.reduced ? 0 : 0.8);
      } else {
        drop.t = Math.min(1, drop.t + span / ABSORB_SECONDS);
        const k = ease(drop.t);
        drop.x = drop.ax + (target.x - drop.ax) * k;
        drop.y = drop.ay + (target.y - drop.ay) * k;
        drop.r = 7 * (1 - 0.35 * k);
        if (drop.t >= 1) {
          target.pulse = 1;
          this.drops.delete(drop.key);
        }
      }
    }
  }

  frame(): Frame {
    const balls: Ball[] = [];
    for (const agent of this.agents.values()) {
      const breath = this.reduced ? 1 : 1 + (agent.working ? 0.05 : 0.014) * Math.sin(this.time * (agent.working ? 2.4 : 0.9) + agent.phase);
      balls.push({ x: agent.x, y: agent.y, r: agent.r * breath * (1 + 0.1 * agent.pulse), slot: agent.slot });
    }
    const threads: Thread[] = [];
    for (const pair of this.pairs) {
      const a = this.agents.get(pair.a);
      const b = this.agents.get(pair.b);
      if (a && b) {
        threads.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y, w: pair.w, slot: a.slot, neck: false });
      }
    }
    for (const drop of this.drops.values()) {
      balls.push({ x: drop.x, y: drop.y, r: drop.r, slot: drop.slot });
      const source = this.agents.get(drop.from);
      if (drop.phase === "fly" && source) {
        // The droplet leaves a neck behind that thins and lets go.
        const dx = drop.x - source.x;
        const dy = drop.y - source.y;
        const length = Math.hypot(dx, dy) || 1;
        const start = source.r * 0.6;
        threads.push({
          x1: source.x + (dx / length) * start,
          y1: source.y + (dy / length) * start,
          x2: drop.x,
          y2: drop.y,
          w: 0.8 * (1 - drop.t),
          slot: drop.slot,
          neck: true,
        });
      }
    }
    return { balls, threads };
  }
}
