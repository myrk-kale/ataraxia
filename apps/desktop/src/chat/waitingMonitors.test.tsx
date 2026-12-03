import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { parseMonitorMessage, type Monitor } from "../lib/agent";
import { TranscriptRow } from "./TranscriptRow";
import { elapsedLabel, WaitingMonitors } from "./WaitingMonitors";

const NOW = 1_900_000_000;

function monitor(extra: Partial<Monitor> = {}): Monitor {
  return {
    id: "3f2a9c1e-0000-4000-8000-000000000000",
    description: "release run 123",
    command: "gh run watch 123",
    until: false,
    interval_secs: 15,
    timeout_secs: 1800,
    started_at: NOW - 5 * 60,
    ...extra,
  };
}

const render = (monitors: Monitor[]) =>
  renderToStaticMarkup(<WaitingMonitors monitors={monitors} now={NOW} onCancel={() => {}} />);

describe("WaitingMonitors", () => {
  it("renders nothing when the agent waits on nothing", () => {
    expect(render([])).toBe("");
  });

  it("lists what is waited on, for how long, with a cancel control named after it", () => {
    const html = render([monitor(), monitor({ id: "b", description: "the deploy", until: true })]);
    expect(html).toContain("Waiting on (2)");
    expect(html).toContain("release run 123");
    expect(html).toContain("5 min");
    expect(html).toContain("checking");
    expect(html).toContain('aria-label="Cancel waiting on: the deploy"');
  });
});

describe("elapsedLabel", () => {
  it("names the time in the biggest whole unit", () => {
    expect(elapsedLabel(NOW - 20, NOW)).toBe("just started");
    expect(elapsedLabel(NOW - 600, NOW)).toBe("10 min");
    expect(elapsedLabel(NOW - 3600, NOW)).toBe("1 h");
    expect(elapsedLabel(NOW - 4800, NOW)).toBe("1 h 20 min");
  });
});

describe("a message a monitor sent", () => {
  const text = "[Monitor 3f2a9c1e] failed, exit code 2. Waiting on: release run 123\nCommand: gh run watch 123\n2 tests failed";

  it("is told from one the user typed", () => {
    expect(parseMonitorMessage(text)).toEqual({ id: "3f2a9c1e", summary: "failed, exit code 2. Waiting on: release run 123" });
    expect(parseMonitorMessage("please [Monitor 1] x")).toBeNull();
  });

  it("is a labelled line, not the user's bubble", () => {
    const html = renderToStaticMarkup(
      <TranscriptRow
        row={{ key: "m1", item: { kind: "message", id: "m1", turnId: "t1", role: "user", text, images: [] }, after: 0, notice: false }}
        sessionId="s1"
      />,
    );
    expect(html).toContain("Monitor");
    expect(html).toContain("failed, exit code 2");
    expect(html).not.toContain("bg-cg-bubble");
    expect(html).not.toContain("2 tests failed");
  });
});
