import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TranscriptRow } from "./TranscriptRow";
import type { MessageRow } from "./rows";

const reply: MessageRow = {
  key: "a1",
  after: 0,
  notice: false,
  copyText: "Done.",
  item: { kind: "message", id: "a1", role: "assistant", text: "Done.", turnId: "t" },
};

describe("forking from a reply", () => {
  it("offers Fork next to Copy on the reply that closes a turn, when forking is available", () => {
    const html = renderToStaticMarkup(<TranscriptRow row={reply} sessionId="s" onFork={() => undefined} />);
    expect(html).toContain('aria-label="Fork the chat from this reply"');
    expect(html).toContain("Copy");
  });

  it("offers nothing without a way to fork, and never on a reply that does not close a turn", () => {
    expect(renderToStaticMarkup(<TranscriptRow row={reply} sessionId="s" />)).not.toContain("Fork");
    const middle = { ...reply, copyText: undefined };
    expect(renderToStaticMarkup(<TranscriptRow row={middle} sessionId="s" onFork={() => undefined} />)).not.toContain("Fork");
  });
});
