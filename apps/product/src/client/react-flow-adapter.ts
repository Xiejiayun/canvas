import type { Node, NodeChange } from "@xyflow/react";

const NODE_DRAG_THRESHOLD_PX = 3;

export function consumeCanvasNavigationTarget<NodeType extends Node>(
  lastRequest: { current: number | undefined },
  request: { nodeId: string; requestId: number } | undefined,
  nodes: NodeType[],
): NodeType | undefined {
  if (request === undefined || (lastRequest.current !== undefined && request.requestId <= lastRequest.current)) return undefined;
  for (let i = 0; i < nodes.length; i += 1) {
    const candidate = nodes[i]!;
    if (candidate.id === request.nodeId) {
      lastRequest.current = request.requestId;
      return candidate;
    }
  }
  return undefined;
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

function shallowPlainObjectEqual(left: Record<string, unknown>, right: Record<string, unknown>): boolean {
  if (left === right) return true;
  let leftCount = 0;
  for (const key in left) {
    if (!Object.hasOwn(left, key)) continue;
    leftCount += 1;
    if (!Object.hasOwn(right, key) || !Object.is(left[key], right[key])) return false;
  }
  let rightCount = 0;
  for (const key in right) {
    if (Object.hasOwn(right, key)) rightCount += 1;
  }
  return leftCount === rightCount;
}

function shallowDataEqual(left: Record<string, unknown>, right: Record<string, unknown>): boolean {
  if (left === right) return true;
  let leftCount = 0;
  for (const key in left) {
    if (!Object.hasOwn(left, key)) continue;
    leftCount += 1;
    if (!Object.hasOwn(right, key)) return false;
    const a = left[key];
    const b = right[key];
    if (Object.is(a, b)) continue;
    if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
      let arraysEqual = true;
      for (let j = 0; j < a.length; j += 1) {
        const ai = a[j];
        const bi = b[j];
        if (Object.is(ai, bi)) continue;
        if (
          typeof ai === "object" &&
          ai !== null &&
          typeof bi === "object" &&
          bi !== null &&
          !Array.isArray(ai) &&
          !Array.isArray(bi) &&
          shallowPlainObjectEqual(ai as Record<string, unknown>, bi as Record<string, unknown>)
        ) {
          continue;
        }
        arraysEqual = false;
        break;
      }
      if (arraysEqual) continue;
    }
    return false;
  }
  let rightCount = 0;
  for (const key in right) {
    if (Object.hasOwn(right, key)) rightCount += 1;
  }
  return leftCount === rightCount;
}

function nodePropsUnchanged<NodeType extends Node>(existing: NodeType, candidate: NodeType): boolean {
  return existing === candidate || (
    existing.id === candidate.id
    && existing.type === candidate.type
    && existing.position.x === candidate.position.x
    && existing.position.y === candidate.position.y
    && existing.selected === candidate.selected
    && existing.draggable === candidate.draggable
    && existing.selectable === candidate.selectable
    && existing.focusable === candidate.focusable
    && existing.dragHandle === candidate.dragHandle
    && existing.width === candidate.width
    && existing.height === candidate.height
    && existing.parentId === candidate.parentId
    && existing.extent === candidate.extent
    && existing.zIndex === candidate.zIndex
    && existing.hidden === candidate.hidden
    && shallowDataEqual(existing.data, candidate.data)
  );
}

const nodeIdIndexCache = new WeakMap<readonly Node[], Map<string, Node>>();
const measuredPairCache = new WeakMap<Node, { mapped: Node; resolved: Node }>();

function getNodeByIdMap<NodeType extends Node>(nodes: readonly NodeType[]): Map<string, NodeType> {
  let cached = nodeIdIndexCache.get(nodes);
  if (cached === undefined) {
    cached = new Map<string, Node>();
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i]!;
      cached.set(node.id, node);
    }
    nodeIdIndexCache.set(nodes, cached);
  }
  return cached as Map<string, NodeType>;
}

export function preserveNodeMeasurements<NodeType extends Node>(current: NodeType[], mapped: NodeType[]): NodeType[] {
  if (current === mapped) return current;
  if (mapped.length === 0) return current.length === 0 ? current : [];
  const sameLength = current.length === mapped.length;
  let previous: Map<string, NodeType> | undefined;
  let next: NodeType[] | undefined;

  for (let index = 0; index < mapped.length; index += 1) {
    const node = mapped[index]!;
    // Fast O(1) positional hit when node order hasn't changed (99.9% of updates/selections/drags).
    let existing: NodeType | undefined = sameLength ? current[index] : undefined;
    if (existing === undefined || existing.id !== node.id) {
      previous ??= getNodeByIdMap(current);
      existing = previous.get(node.id);
    }

    let resolved: NodeType;
    if (existing === node) {
      resolved = existing;
    } else if (existing !== undefined) {
      const pairHit = measuredPairCache.get(existing);
      if (pairHit !== undefined && pairHit.mapped === node) {
        resolved = pairHit.resolved as NodeType;
      } else {
        const measured = existing.measured;
        const validMeasured =
          typeof measured?.width === "number" &&
          Number.isFinite(measured.width) &&
          measured.width > 0 &&
          typeof measured?.height === "number" &&
          Number.isFinite(measured.height) &&
          measured.height > 0;
        if (
          node.measured !== undefined ||
          existing.type !== node.type ||
          existing.width !== node.width ||
          existing.height !== node.height ||
          !validMeasured
        ) {
          resolved =
            existing.measured === node.measured &&
            existing.dragging === node.dragging &&
            nodePropsUnchanged(existing, node)
              ? existing
              : node;
        } else if (existing.dragging === node.dragging && nodePropsUnchanged(existing, node)) {
          resolved = existing;
        } else {
          resolved = { ...node, measured };
        }
        measuredPairCache.set(resolved, { mapped: node, resolved });
      }
    } else {
      resolved = node;
    }

    if (next !== undefined) {
      next[index] = resolved;
    } else if (!sameLength || current[index] !== resolved) {
      next = new Array<NodeType>(mapped.length);
      for (let copyIdx = 0; copyIdx < index; copyIdx += 1) {
        next[copyIdx] = current[copyIdx]!;
      }
      next[index] = resolved;
    }
  }

  return next ?? current;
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
  for (let i = 0; i < changes.length; i += 1) {
    if (changes[i]!.type === "select") {
      return changes.filter((change) => change.type !== "select");
    }
  }
  return changes;
}

export function shouldFitFocusedPrototype(lastFittedId: string | undefined, focusedId: string | undefined, focusedAvailable: boolean): boolean {
  return focusedId !== undefined && focusedAvailable && lastFittedId !== focusedId;
}
