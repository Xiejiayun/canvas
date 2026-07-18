import type { Node, NodeChange } from "@xyflow/react";

export function canonicalNodeChanges<NodeType extends Node>(changes: NodeChange<NodeType>[]): NodeChange<NodeType>[] {
  return changes.filter((change) => change.type !== "select");
}

export function shouldFitFocusedPrototype(lastFittedId: string | undefined, focusedId: string | undefined, focusedAvailable: boolean): boolean {
  return focusedId !== undefined && focusedAvailable && lastFittedId !== focusedId;
}
