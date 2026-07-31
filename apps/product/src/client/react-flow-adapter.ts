import type { Node, NodeChange } from "@xyflow/react";

const NODE_DRAG_THRESHOLD_PX = 3;

export function exceedsNodeDragThreshold(
  start: { x: number; y: number },
  current: { x: number; y: number },
): boolean {
  return Math.hypot(current.x - start.x, current.y - start.y) >= NODE_DRAG_THRESHOLD_PX;
}

export function canonicalNodeChanges<NodeType extends Node>(changes: NodeChange<NodeType>[]): NodeChange<NodeType>[] {
  return changes.filter((change) => change.type !== "select");
}

export function shouldFitFocusedPrototype(lastFittedId: string | undefined, focusedId: string | undefined, focusedAvailable: boolean): boolean {
  return focusedId !== undefined && focusedAvailable && lastFittedId !== focusedId;
}
