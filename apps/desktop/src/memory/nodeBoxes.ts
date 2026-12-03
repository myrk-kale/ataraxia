import type { NodeChange } from "@xyflow/react";

export type Point = { x: number; y: number };
export type Size = { width: number; height: number };

/** What the reader and the browser decided about a node, which the graph must keep across rebuilds. */
export type NodeBox = { position?: Point; measured?: Size };

/**
 * Folds React Flow's changes into the boxes we keep. The graph rebuilds every node object on each
 * drag tick, and React Flow hides a node it has no size for: so the sizes it measured have to come
 * back with the new objects, next to the positions the reader dragged them to.
 */
export function foldNodeChanges(current: ReadonlyMap<string, NodeBox>, changes: readonly NodeChange[]): ReadonlyMap<string, NodeBox> {
  let next: Map<string, NodeBox> | null = null;
  for (const change of changes) {
    let id: string;
    let patch: NodeBox;
    if (change.type === "position" && change.position) {
      id = change.id;
      patch = { position: change.position };
    } else if (change.type === "dimensions" && change.dimensions) {
      id = change.id;
      patch = { measured: { width: change.dimensions.width, height: change.dimensions.height } };
    } else {
      continue;
    }
    next ??= new Map(current);
    next.set(id, { ...next.get(id), ...patch });
  }
  return next ?? current;
}
