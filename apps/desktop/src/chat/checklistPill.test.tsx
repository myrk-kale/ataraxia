import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ChecklistItem } from "../lib/agent";
import { ChecklistPill, progress } from "./ChecklistPill";

function item(id: string, status: ChecklistItem["status"], text = `item ${id}`): ChecklistItem {
  return { id, text, status, origin: "plan" };
}

describe("ChecklistPill", () => {
  it("shows nothing for a chat whose agent keeps no checklist", () => {
    expect(renderToStaticMarkup(<ChecklistPill items={[]} />)).toBe("");
  });

  it("counts what is done out of what still counts, leaving a dropped item out", () => {
    const items = [item("a", "done"), item("b", "in_progress"), item("c", "pending"), item("d", "dropped")];
    expect(progress(items)).toEqual({ done: 1, total: 3 });
    const html = renderToStaticMarkup(<ChecklistPill items={items} />);
    expect(html).toContain("1/3");
    expect(html).toContain('aria-label="Checklist: 1 of 3 done. Show items"');
  });

  it("says in words what is blocked, and names each item's state for a screen reader", () => {
    const html = renderToStaticMarkup(<ChecklistPill items={[item("a", "blocked", "pick a default"), item("b", "done")]} />);
    expect(html).toContain("1 blocked");
    expect(html).toContain("blocked, waiting for you: ");
    expect(html).toContain("pick a default");
    expect(html).toContain("done: ");
  });
});
