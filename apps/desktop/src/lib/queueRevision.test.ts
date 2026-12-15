import { describe, expect, it } from "vitest";
import { newerQueue, type MessageQueue } from "./agent";

const waiting: MessageQueue = { items: [{ id: "q1", text: "next", images: [] }], paused: false, revision: 10 };
const sent: MessageQueue = { items: [], paused: false, revision: 11 };

describe("newerQueue", () => {
  it("keeps the empty queue when the answer that still listed the message arrives after it", () => {
    expect(newerQueue(sent, waiting)).toBe(sent);
  });

  it("takes a later copy", () => {
    expect(newerQueue(waiting, sent)).toBe(sent);
  });

  it("takes any copy over the blank queue a chat opens with", () => {
    expect(newerQueue({ items: [], paused: false }, waiting)).toBe(waiting);
  });
});
