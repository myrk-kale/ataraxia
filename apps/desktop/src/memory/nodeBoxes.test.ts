import { describe, expect, it } from "vitest";
import { foldNodeChanges, type NodeBox } from "./nodeBoxes";

describe("foldNodeChanges", () => {
  it("keeps the measured size when the same node is then dragged", () => {
    const measured = foldNodeChanges(new Map(), [{ id: "a", type: "dimensions", dimensions: { width: 208, height: 90 } }]);
    const dragged = foldNodeChanges(measured, [{ id: "a", type: "position", position: { x: 10, y: 20 }, dragging: true }]);
    expect(dragged.get("a")).toEqual({ measured: { width: 208, height: 90 }, position: { x: 10, y: 20 } });
  });

  it("leaves the other nodes untouched while one is dragged", () => {
    const start = new Map<string, NodeBox>([
      ["a", { measured: { width: 208, height: 90 } }],
      ["b", { measured: { width: 208, height: 70 }, position: { x: 5, y: 5 } }],
    ]);
    const next = foldNodeChanges(start, [{ id: "a", type: "position", position: { x: 1, y: 2 } }]);
    expect(next.get("b")).toBe(start.get("b"));
  });

  it("returns the same map when nothing it tracks changed", () => {
    const start = new Map<string, NodeBox>();
    expect(foldNodeChanges(start, [{ id: "a", type: "select", selected: true }])).toBe(start);
    expect(foldNodeChanges(start, [{ id: "a", type: "position" }])).toBe(start);
  });
});
