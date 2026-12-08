// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import type { MessageRow } from "./rows";
import { parseSubagentUpdate } from "./subagentUpdate";
import { TranscriptRow } from "./TranscriptRow";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const message = (answer: string, outcome = "finished") =>
  `[Subagent update] opinion (Codex) ${outcome}.\nTask: look at the parser\nAnswer:\n${answer}\n\n` +
  "This is a report from a subagent you started, not a message from the developer. Use it for what you were doing; do not answer it as if the developer had written it.";

describe("the report of a subagent that ended in the background", () => {
  it("is told apart from what the developer typed, and says who, how it ended and what it was asked", () => {
    expect(parseSubagentUpdate(message("the parser is fine"))).toEqual({
      name: "opinion",
      harness: "Codex",
      outcome: "finished",
      task: "look at the parser",
      answer: "the parser is fine",
    });
    expect(parseSubagentUpdate(message("x", "failed"))?.outcome).toBe("failed");
    expect(parseSubagentUpdate(message("x", "was stopped"))?.outcome).toBe("was stopped");
  });

  it("keeps an answer of several lines, with the instruction for the agent taken off", () => {
    const parsed = parseSubagentUpdate(message("one\n\n- two\n- three"));
    expect(parsed?.answer).toBe("one\n\n- two\n- three");
    expect(parsed?.answer).not.toContain("not a message from the developer");
  });

  it("is null for anything else, including a message that only mentions it", () => {
    expect(parseSubagentUpdate("hello")).toBeNull();
    expect(parseSubagentUpdate("see [Subagent update] opinion (Codex) finished.\n")).toBeNull();
    expect(parseSubagentUpdate("[Subagent update] no outcome here\n")).toBeNull();
    expect(parseSubagentUpdate("")).toBeNull();
  });

  it("is drawn as a line with the answer to open, not as the developer's bubble", async () => {
    const row = { item: { kind: "message", id: "1", role: "user", text: message("the parser is fine"), turnId: "t" }, notice: false, copyText: null } as unknown as MessageRow;
    const host = document.createElement("div");
    const root = createRoot(host);
    await act(async () => root.render(<TranscriptRow row={row} sessionId="s" />));
    const line = host.querySelector("details");
    expect(line).not.toBeNull();
    expect(host.querySelector("summary")?.textContent).toBe("Subagent · Codex · opinion finished");
    expect(host.textContent).toContain("the parser is fine");
    expect(host.textContent).not.toContain("not a message from the developer");
    expect(line?.open).toBe(false);
    act(() => root.unmount());
  });
});
