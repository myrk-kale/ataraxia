import { expect, it } from "vitest";
import { initialState, reducer } from "../src/chat/model";

const image = { id: "img-1", name: "shot.png", mime: "image/png" };

it("keeps the picture a phone sent in the history once the computer reports the message", () => {
  const sent = reducer(initialState, {
    type: "optimistic",
    id: "local-1",
    text: "look at this",
    images: [{ id: "local-1:0", name: "shot.png", mime: "image/png", src: "data:image/png;base64,AAAA" }],
  });
  const shown = sent.items[0]!;
  expect(shown.kind === "message" && shown.images?.[0]?.src).toBe("data:image/png;base64,AAAA");

  const reported = reducer(sent, { type: "event", event: { type: "delta", sessionId: "s", role: "user", turnId: "t1", text: "look at this", images: [image] } });
  expect(reported.items).toHaveLength(1);
  const real = reported.items[0]!;
  expect(real.kind === "message" && real.pending).toBe(false);
  // The computer's id, so a reload finds it, and the phone's copy so nothing blinks meanwhile.
  expect(real.kind === "message" && real.images).toEqual([{ ...image, src: "data:image/png;base64,AAAA" }]);
});

it("shows a picture sent from the computer, and one sent with no words", () => {
  const fromDesktop = reducer(initialState, { type: "event", event: { type: "delta", sessionId: "s", role: "user", turnId: "t2", text: "from the desk", images: [image] } });
  const message = fromDesktop.items[0]!;
  expect(message.kind === "message" && message.images).toEqual([image]);

  const silent = reducer(initialState, { type: "optimistic", id: "local-2", text: "", images: [{ id: "local-2:0", name: "a.png", mime: "image/png", src: "data:image/png;base64,BB" }] });
  const done = reducer(silent, { type: "event", event: { type: "delta", sessionId: "s", role: "user", turnId: "t3", text: "", images: [image] } });
  expect(done.items).toHaveLength(1);
});
