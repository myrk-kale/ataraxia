import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { MultitaskState } from "../lib/workbench";
import { MultitaskBar } from "./MultitaskBar";

const manager = (workers: number): MultitaskState => ({ crewId: "c", role: "manager", manager: "m", goal: "", workers });
const worker: MultitaskState = { crewId: "c", role: "worker", manager: "m", goal: "", workers: 2 };

function render(state: MultitaskState | null, withWorkbench = true) {
  return renderToStaticMarkup(<MultitaskBar state={state} onOpenWorkbench={withWorkbench ? () => {} : undefined} onStop={() => {}} />);
}

describe("the multitask bar of a chat", () => {
  it("is not there for a chat that is not on a run", () => {
    expect(render(null)).toBe("");
  });

  it("tells a manager with no workers yet what to do next", () => {
    const html = render(manager(0));
    expect(html).toContain("Multitask");
    expect(html).toContain("say what you want done");
    expect(html).toContain(">Follow<");
    expect(html).toContain(">End<");
  });

  it("tells a manager how many workers it has", () => {
    expect(render(manager(1))).toContain("managing 1 worker.");
    expect(render(manager(3))).toContain("managing 3 workers.");
  });

  it("tells a worker whose it is, and lets only the manager end the run", () => {
    const html = render(worker);
    expect(html).toContain("a worker of a run");
    expect(html).toContain("talk to the manager");
    expect(html).toContain(">Follow<");
    expect(html).not.toContain(">End<");
  });

  it("leaves out the way to the workbench where there is none", () => {
    expect(render(manager(2), false)).not.toContain(">Follow<");
  });
});
