import type { Node, NodeChange } from "@xyflow/react";

const NODE_DRAG_THRESHOLD_PX = 3;

export function consumeCanvasNavigationTarget<NodeType extends Node>(
  lastRequest: { current: number | undefined },
  request: { nodeId: string; requestId: number } | undefined,
  nodes: NodeType[],
): NodeType | undefined {
  if (request === undefined || (lastRequest.current !== undefined && request.requestId <= lastRequest.current)) return undefined;
  const target = nodes.find((node) => node.id === request.nodeId);
  if (target !== undefined) lastRequest.current = request.requestId;
  return target;
}

export function consumeCompletedPrototypeFit(
  lastPrototype: { current: string | undefined },
  prototype: { id: string; status: string },
  generationPending: boolean,
): boolean {
  if (prototype.status === "generating") {
    lastPrototype.current = undefined;
    return false;
  }
  if (generationPending || lastPrototype.current === prototype.id) return false;
  lastPrototype.current = prototype.id;
  return true;
}

export function preserveNodeMeasurements<NodeType extends Node>(current: NodeType[], mapped: NodeType[]): NodeType[] {
  const previous = new Map(current.map((node) => [node.id, node]));
  return mapped.map((node) => {
    const existing = previous.get(node.id);
    const measured = existing?.measured;
    if (node.measured !== undefined || existing === undefined || existing.type !== node.type
      || existing.width !== node.width || existing.height !== node.height
      || typeof measured?.width !== "number" || !Number.isFinite(measured.width) || measured.width <= 0
      || typeof measured.height !== "number" || !Number.isFinite(measured.height) || measured.height <= 0) return node;
    return { ...node, measured };
  });
}

export function canvasNodesInitialized(nodes: Iterable<{ hidden?: boolean; measured?: Node["measured"]; internals: { handleBounds?: unknown } }>): boolean {
  let visibleNode = false;
  for (const node of nodes) {
    if (node.hidden) continue;
    visibleNode = true;
    if (!node.internals.handleBounds || typeof node.measured?.width !== "number" || node.measured.width <= 0 || !Number.isFinite(node.measured.width)
      || typeof node.measured.height !== "number" || node.measured.height <= 0 || !Number.isFinite(node.measured.height)) return false;
  }
  return visibleNode;
}

export function shouldDispatchNodeSelection(selectedNodeIds: string[], nodeId: string, additive: boolean): boolean {
  return additive || selectedNodeIds.length !== 1 || selectedNodeIds[0] !== nodeId;
}

export interface NodePreviewProjection {
  prototypeId: string;
  positions: Record<string, { x: number; y: number }>;
}

interface TransformStyle {
  transform: string;
  willChange: string;
}

export interface TransformDragPreview {
  move(position: { x: number; y: number }): void;
  restore(): void;
}

export function createTransformDragPreview(
  style: TransformStyle,
  origin: { x: number; y: number },
): TransformDragPreview {
  const initialTransform = style.transform;
  const initialWillChange = style.willChange;
  style.willChange = "transform";
  return {
    move(position) {
      style.transform = `translate3d(${position.x - origin.x}px, ${position.y - origin.y}px, 0)`;
    },
    restore() {
      style.transform = initialTransform;
      style.willChange = initialWillChange;
    },
  };
}

interface LatestFrameScheduler<T> {
  schedule(value: T): void;
  cancel(): void;
}

export function createLatestFrameScheduler<T>(
  apply: (value: T) => void,
  requestFrame: (callback: () => void) => number,
  cancelFrame: (frameId: number) => void,
): LatestFrameScheduler<T> {
  let frameId: number | undefined;
  let pending: T | undefined;
  let hasPending = false;
  let scheduledRevision = 0;

  return {
    schedule(value) {
      pending = value;
      hasPending = true;
      if (frameId !== undefined) return;
      const revision = ++scheduledRevision;
      frameId = requestFrame(() => {
        if (revision !== scheduledRevision) return;
        frameId = undefined;
        const latest = pending;
        pending = undefined;
        const shouldApply = hasPending;
        hasPending = false;
        if (shouldApply) apply(latest as T);
      });
    },
    cancel() {
      scheduledRevision += 1;
      pending = undefined;
      hasPending = false;
      if (frameId === undefined) return;
      cancelFrame(frameId);
      frameId = undefined;
    },
  };
}

export function projectNodePreview<NodeType extends Node>(
  nodes: NodeType[],
  preview: NodePreviewProjection | undefined,
): NodeType[] {
  if (preview === undefined) return nodes;
  const index = nodes.findIndex((node) => node.id === preview.prototypeId);
  if (index === -1) return nodes;
  const node = nodes[index]!;
  const projected = nodes.slice();
  projected[index] = {
    ...node,
    data: { ...node.data, nodePreview: preview.positions },
  } as NodeType;
  return projected;
}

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
