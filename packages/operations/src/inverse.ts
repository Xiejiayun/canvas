import {
  type BoardDocument,
  type BoardElement,
  type BoardOperation,
  type BoardTransaction,
  type ID,
  type ReparentElementsOperation,
  type RestoreElementsOperation,
  type RootKey,
  ROOT_PARENT,
} from "@societas/board-schema";

import { reject } from "./errors.js";
import { validateInvariants } from "./invariants.js";
import {
  applyOperationWithUndo,
  assertMonotonicSequence,
  createCopyOnWriteScope,
  validateTouchedInvariants,
  type ReduceContext,
  type TouchedParents,
} from "./reducer.js";

const SUPPORTED_OPERATION_TYPES = new Set([
  "createElement",
  "updateElementFields",
  "transformElements",
  "reparentElements",
  "reorderChildren",
  "replaceArtifactRevision",
  "deleteElements",
  "restoreElements",
]);

const KNOWN_OPERATION_TYPES = new Set([
  ...SUPPORTED_OPERATION_TYPES,
  "setBoardContext",
]);

type ParentKey = RootKey | ID;
type JsonRecord = Record<string, unknown>;

function parentKey(element: BoardElement): ParentKey {
  return element.parentId ?? ROOT_PARENT;
}

function inverseOperationId(operationId: ID, suffix: string): ID {
  return `inverse:${operationId}:${suffix}`;
}

function clonePlainElement(el: BoardElement): BoardElement {
  if (el.type === "unknown") {
    return structuredClone(el);
  }
  const src = el as unknown as Record<string, unknown>;
  const dst: Record<string, unknown> = {};
  for (const key in src) {
    if (!Object.hasOwn(src, key)) continue;
    const val = src[key];
    if (val === undefined) continue;
    dst[key] = key === "transform" ? { ...(val as Record<string, unknown>) } : val;
  }
  return dst as unknown as BoardElement;
}

function assertSupportedOperation(operation: BoardOperation): void {
  const input = operation as { type?: unknown; schemaVersion?: unknown };
  if (input.schemaVersion !== 1) {
    reject("unsupported_inverse", "inverse generation only supports operation schemaVersion 1", {
      operationId: operation.operationId,
      schemaVersion: input.schemaVersion,
    });
  }
  if (typeof input.type !== "string" || !KNOWN_OPERATION_TYPES.has(input.type)) {
    reject("unsupported_inverse", "inverse generation does not support an unknown operation type", {
      operationId: operation.operationId,
      type: input.type,
    });
  }
  if (!SUPPORTED_OPERATION_TYPES.has(input.type)) {
    reject("unsupported_inverse", "operation requires a dedicated restore capability", {
      operationId: operation.operationId,
      type: input.type,
    });
  }
}

function requireElement(board: BoardDocument, elementId: ID, operationId: ID): BoardElement {
  const element = board.elements[elementId];
  if (element === undefined) {
    reject("unsupported_inverse", "accepted operation target is missing from its before-state", {
      operationId,
      elementId,
    });
  }
  return element;
}

const currentOrderIndexCache = new WeakMap<BoardDocument, Map<ParentKey, Map<ID, number>>>();
const verifiedBoardDocs = new WeakSet<BoardDocument>();

export function markBoardVerified(board: BoardDocument): void {
  verifiedBoardDocs.add(board);
}

function ensureBoardVerifiedOnce(board: BoardDocument): void {
  if (verifiedBoardDocs.has(board)) return;
  validateInvariants(board);
  verifiedBoardDocs.add(board);
}

function getOrderIndexMap(board: BoardDocument, key: ParentKey): Map<ID, number> {
  let byParent = currentOrderIndexCache.get(board);
  if (byParent === undefined) {
    byParent = new Map<ParentKey, Map<ID, number>>();
    currentOrderIndexCache.set(board, byParent);
  }
  let indexMap = byParent.get(key);
  if (indexMap === undefined) {
    indexMap = new Map<ID, number>();
    const order = board.orderByParent[key];
    if (order !== undefined) {
      for (let i = 0; i < order.length; i += 1) {
        indexMap.set(order[i]!, i);
      }
    }
    byParent.set(key, indexMap);
  }
  return indexMap;
}

interface CapturedReparentRecord {
  beforeParentIds: Map<ID, ID | undefined>;
  affectedParentKeys: Set<ParentKey>;
  inverseOperations: BoardOperation[];
}

function captureReparentBeforeOperation(
  operation: ReparentElementsOperation,
  board: BoardDocument,
): CapturedReparentRecord {
  const seen = new Set<ID>();
  const affectedParentKeys = new Set<ParentKey>();
  const beforeParentIds = new Map<ID, ID | undefined>();
  const inverseMoves = new Array<{ elementId: ID; newParentId?: ID }>(operation.moves.length);
  for (let i = operation.moves.length - 1, outIdx = 0; i >= 0; i -= 1, outIdx += 1) {
    const move = operation.moves[i]!;
    if (seen.has(move.elementId)) {
      reject("unsupported_inverse", "reparent inverse does not support duplicate element moves", {
        operationId: operation.operationId,
        elementId: move.elementId,
      });
    }
    seen.add(move.elementId);
    const element = requireElement(board, move.elementId, operation.operationId);
    beforeParentIds.set(move.elementId, element.parentId);
    affectedParentKeys.add(parentKey(element));
    affectedParentKeys.add(move.newParentId ?? ROOT_PARENT);
    inverseMoves[outIdx] =
      element.parentId === undefined
        ? { elementId: move.elementId }
        : { elementId: move.elementId, newParentId: element.parentId };
  }

  const inverseOperations: BoardOperation[] = [
    {
      operationId: inverseOperationId(operation.operationId, "reparent"),
      schemaVersion: 1,
      type: "reparentElements",
      moves: inverseMoves,
    },
  ];
  const orderedParentKeys = [...affectedParentKeys].sort();
  for (let index = 0; index < orderedParentKeys.length; index += 1) {
    const key = orderedParentKeys[index]!;
    const order = board.orderByParent[key];
    if (order === undefined) continue;
    inverseOperations.push({
      operationId: inverseOperationId(operation.operationId, `order-${index}`),
      schemaVersion: 1,
      type: "reorderChildren",
      parentKey: key,
      orderedChildIds: order.slice(),
    });
  }
  return { beforeParentIds, affectedParentKeys, inverseOperations };
}

function computeDeletedEntriesOnLiveBoard(
  board: BoardDocument,
  elementIds: readonly ID[],
  operationId: ID,
  baseBoardForIndexCache?: BoardDocument,
  unmutatedOrders?: ReadonlySet<string> | undefined,
): RestoreElementsOperation["elements"] {
  if (elementIds.length === 0) return [];
  const removed = new Set<ID>();
  const ancestorContainersWithRemovals = new Set<ParentKey>();

  const markAncestors = (startKey: ParentKey): void => {
    let cursor: ParentKey = startKey;
    while (!ancestorContainersWithRemovals.has(cursor)) {
      ancestorContainersWithRemovals.add(cursor);
      if (cursor === ROOT_PARENT) break;
      const container = board.elements[cursor];
      if (container === undefined) break;
      cursor = parentKey(container);
    }
  };

  const collect = (id: ID): void => {
    if (removed.has(id)) return;
    const el = requireElement(board, id, operationId);
    removed.add(id);
    markAncestors(parentKey(el));
    const children = board.orderByParent[id];
    if (children !== undefined) {
      for (let i = 0; i < children.length; i += 1) {
        collect(children[i]!);
      }
    }
  };

  for (let i = 0; i < elementIds.length; i += 1) {
    collect(elementIds[i]!);
  }

  // Fast path: single leaf element when parent's order has not been mutated yet -> O(1) WeakMap lookup!
  if (
    removed.size === 1 &&
    baseBoardForIndexCache !== undefined &&
    unmutatedOrders !== undefined
  ) {
    const onlyId = elementIds[0]!;
    const element = requireElement(board, onlyId, operationId);
    const pk = parentKey(element);
    if (!unmutatedOrders.has(pk)) {
      const idx = getOrderIndexMap(baseBoardForIndexCache, pk).get(onlyId);
      if (idx !== undefined) {
        return [
          {
            element: clonePlainElement(element),
            expectedDeletedRevision: element.elementRevision + 1,
            index: idx,
          },
        ];
      }
    }
  }

  const entries: RestoreElementsOperation["elements"] = [];
  const visit = (key: ParentKey): void => {
    const order = board.orderByParent[key];
    if (order === undefined) return;
    for (let index = 0; index < order.length; index += 1) {
      const id = order[index]!;
      const isRemoved = removed.has(id);
      const hasRemovedDescendants = ancestorContainersWithRemovals.has(id);
      if (!isRemoved && !hasRemovedDescendants) continue;
      const element = requireElement(board, id, operationId);
      if (isRemoved) {
        entries.push({
          element: clonePlainElement(element),
          expectedDeletedRevision: element.elementRevision + 1,
          index,
        });
      }
      if (hasRemovedDescendants && board.orderByParent[id] !== undefined) {
        visit(id);
      }
    }
  };
  visit(ROOT_PARENT);
  return entries;
}

interface StepCapture {
  inverseOps: BoardOperation[];
  deleteEntries?: RestoreElementsOperation["elements"];
  reparentAffectedKeys?: Set<ParentKey>;
}

function captureInverseBeforeApplying(
  operation: BoardOperation,
  board: BoardDocument,
  baseBoard: BoardDocument,
  clonedOrders: ReadonlySet<string> | undefined,
): StepCapture {
  switch (operation.type) {
    case "createElement":
      return {
        inverseOps: [
          {
            operationId: inverseOperationId(operation.operationId, "delete"),
            schemaVersion: 1,
            type: "deleteElements",
            elementIds: [operation.element.id],
          },
        ],
      };
    case "updateElementFields": {
      const element = requireElement(board, operation.elementId, operation.operationId);
      const elementRecord = element as unknown as JsonRecord;
      const fields: Record<string, unknown> = {};
      for (const field in operation.fields) {
        if (!Object.hasOwn(operation.fields, field)) continue;
        if (!Object.hasOwn(elementRecord, field)) {
          if (field === "bookmarked" || (element.type === "frame" && field === "collapsed")) {
            fields[field] = false;
            continue;
          }
          reject(
            "unsupported_inverse",
            "update introduced an optional field that cannot yet be removed by typed operations",
            { operationId: operation.operationId, elementId: operation.elementId, field },
          );
        }
        fields[field] = elementRecord[field];
      }
      return {
        inverseOps: [
          {
            operationId: inverseOperationId(operation.operationId, "fields"),
            schemaVersion: 1,
            type: "updateElementFields",
            elementId: operation.elementId,
            fields,
          },
        ],
      };
    }
    case "transformElements":
      return {
        inverseOps: [
          {
            operationId: inverseOperationId(operation.operationId, "transform"),
            schemaVersion: 1,
            type: "transformElements",
            transforms: operation.transforms.map(({ elementId }) => ({
              elementId,
              transform: { ...requireElement(board, elementId, operation.operationId).transform },
            })),
          },
        ],
      };
    case "reparentElements": {
      const reparent = captureReparentBeforeOperation(operation, board);
      return {
        inverseOps: reparent.inverseOperations,
        reparentAffectedKeys: reparent.affectedParentKeys,
      };
    }
    case "reorderChildren": {
      const order = board.orderByParent[operation.parentKey];
      if (order === undefined) {
        reject("unsupported_inverse", "reorder target has no before-state order", {
          operationId: operation.operationId,
          parentKey: operation.parentKey,
        });
      }
      return {
        inverseOps: [
          {
            operationId: inverseOperationId(operation.operationId, "order"),
            schemaVersion: 1,
            type: "reorderChildren",
            parentKey: operation.parentKey,
            orderedChildIds: order.slice(),
          },
        ],
      };
    }
    case "replaceArtifactRevision": {
      const element = requireElement(board, operation.elementId, operation.operationId) as BoardElement & {
        artifactId?: ID;
        artifactRevisionId?: ID;
      };
      if (element.artifactId === undefined || element.artifactRevisionId === undefined) {
        reject("unsupported_inverse", "artifact replacement target lacks a prior revision reference", {
          operationId: operation.operationId,
          elementId: operation.elementId,
        });
      }
      return {
        inverseOps: [
          {
            operationId: inverseOperationId(operation.operationId, "artifact-revision"),
            schemaVersion: 1,
            type: "replaceArtifactRevision",
            elementId: operation.elementId,
            artifactId: element.artifactId,
            artifactRevisionId: element.artifactRevisionId,
          },
        ],
      };
    }
    case "deleteElements": {
      const entries = computeDeletedEntriesOnLiveBoard(
        board,
        operation.elementIds,
        operation.operationId,
        baseBoard,
        clonedOrders,
      );
      return {
        deleteEntries: entries,
        inverseOps: [
          {
            operationId: inverseOperationId(operation.operationId, "restore"),
            schemaVersion: 1,
            type: "restoreElements",
            elements: entries,
          },
        ],
      };
    }
    case "restoreElements":
      return {
        inverseOps: [
          {
            operationId: inverseOperationId(operation.operationId, "delete"),
            schemaVersion: 1,
            type: "deleteElements",
            elementIds: operation.elements.map(({ element }) => element.id),
          },
        ],
      };
    case "setBoardContext":
      return reject("unsupported_inverse", "operation requires a dedicated restore capability", {
        operationId: operation.operationId,
        type: operation.type,
      });
    default:
      reject("unsupported_inverse", "inverse generation does not support an unknown operation type", {
        operationId: (operation as { operationId?: unknown }).operationId,
        type: (operation as { type?: unknown }).type,
      });
  }
}

function stepForwardAndCaptureInverses(
  beforeBoard: BoardDocument,
  operations: readonly BoardOperation[],
  context: ReduceContext,
): { expectedAfter: BoardDocument; inverseOperations: BoardOperation[]; captures: StepCapture[] } {
  for (let i = 0; i < operations.length; i += 1) {
    assertSupportedOperation(operations[i]!);
  }
  if (operations.length === 0) {
    return { expectedAfter: beforeBoard, inverseOperations: [], captures: [] };
  }
  assertMonotonicSequence(beforeBoard, context);
  ensureBoardVerifiedOnce(beforeBoard);

  // Single Copy-on-Write scope across all operations in the transaction!
  const scope = createCopyOnWriteScope(beforeBoard);
  const touched: TouchedParents = { checkedElements: new Set<ID>(), reparented: false };
  const captures = new Array<StepCapture>(operations.length);

  for (let i = 0; i < operations.length; i += 1) {
    const op = operations[i]!;
    // Capture exact before-operation metadata before mutating `scope.board`!
    captures[i] = captureInverseBeforeApplying(op, scope.board, beforeBoard, scope.clonedOrders);
    touched.checkedElements.clear();
    touched.reparented = false;
    applyOperationWithUndo(scope, op, context, touched);
    if (touched.checkedElements.size > 0) {
      validateTouchedInvariants(scope.board, touched);
    }
  }

  scope.board.boardRevision = context.acceptedBoardSequence;
  scope.board.updatedAt = context.acceptedAt;
  verifiedBoardDocs.add(scope.board);

  const inverseOperations: BoardOperation[] = [];
  for (let i = captures.length - 1; i >= 0; i -= 1) {
    const inv = captures[i]!.inverseOps;
    for (let j = 0; j < inv.length; j += 1) {
      inverseOperations.push(inv[j]!);
    }
  }
  return { expectedAfter: scope.board, inverseOperations, captures };
}

export function generateInverseOperations(
  beforeBoard: BoardDocument,
  acceptedOperations: BoardOperation[],
  acceptedContext: ReduceContext,
): BoardOperation[] {
  return stepForwardAndCaptureInverses(beforeBoard, acceptedOperations, acceptedContext).inverseOperations;
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || left === null || typeof right !== "object" || right === null) {
    return false;
  }
  const leftIsArray = Array.isArray(left);
  const rightIsArray = Array.isArray(right);
  if (leftIsArray || rightIsArray) {
    if (!leftIsArray || !rightIsArray || left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
      if (!deepEqual(left[i], right[i])) return false;
    }
    return true;
  }
  const leftRecord = left as JsonRecord;
  const rightRecord = right as JsonRecord;
  let leftCount = 0;
  for (const key in leftRecord) {
    if (!Object.hasOwn(leftRecord, key)) continue;
    leftCount += 1;
    if (!Object.hasOwn(rightRecord, key) || !deepEqual(leftRecord[key], rightRecord[key])) {
      return false;
    }
  }
  let rightCount = 0;
  for (const key in rightRecord) {
    if (Object.hasOwn(rightRecord, key)) rightCount += 1;
  }
  return leftCount === rightCount;
}

function stringArraysEqual(left: readonly string[], right: readonly string[]): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function transformsEqual(
  left: BoardElement["transform"],
  right: BoardElement["transform"],
): boolean {
  return (
    left === right ||
    (left.x === right.x &&
      left.y === right.y &&
      left.scaleX === right.scaleX &&
      left.scaleY === right.scaleY &&
      left.rotation === right.rotation)
  );
}

const EMPTY_ORDER: readonly ID[] = [];

function subtreesEqual(
  expectedBoard: BoardDocument,
  currentBoard: BoardDocument,
  elementId: ID,
): boolean {
  const expectedEl = expectedBoard.elements[elementId];
  const currentEl = currentBoard.elements[elementId];
  if (expectedEl === undefined || currentEl === undefined) {
    return expectedEl === currentEl;
  }
  if (!deepEqual(expectedEl, currentEl)) return false;
  const expectedOrder = expectedBoard.orderByParent[elementId] ?? EMPTY_ORDER;
  const currentOrder = currentBoard.orderByParent[elementId] ?? EMPTY_ORDER;
  if (!stringArraysEqual(expectedOrder, currentOrder)) return false;
  for (let i = 0; i < expectedOrder.length; i += 1) {
    if (!subtreesEqual(expectedBoard, currentBoard, expectedOrder[i]!)) return false;
  }
  return true;
}

function conflict(message: string, detail: Record<string, unknown>): never {
  reject("undo_conflict", message, detail);
}

function expectedElement(
  expectedAfter: BoardDocument,
  currentBoard: BoardDocument,
  elementId: ID,
  operationId: ID,
): { expected: BoardElement; current: BoardElement } {
  const expected = expectedAfter.elements[elementId];
  const current = currentBoard.elements[elementId];
  if (expected === undefined || current === undefined) {
    conflict("undo target is missing or was deleted by later work", { operationId, elementId });
  }
  return { expected, current };
}

function assertRelativePositionUnchanged(
  expectedAfter: BoardDocument,
  currentBoard: BoardDocument,
  element: BoardElement,
  operationId: ID,
  verifiedIdenticalOrders: Set<ParentKey>,
): void {
  const key = parentKey(element);
  if (verifiedIdenticalOrders.has(key)) return;
  const expectedOrder = expectedAfter.orderByParent[key] ?? EMPTY_ORDER;
  const currentOrder = currentBoard.orderByParent[key] ?? EMPTY_ORDER;
  if (stringArraysEqual(expectedOrder, currentOrder)) {
    const expectedIndexMap = getOrderIndexMap(expectedAfter, key);
    if (!expectedIndexMap.has(element.id)) {
      conflict("created element parent order changed after acceptance", {
        operationId,
        elementId: element.id,
        parentKey: key,
      });
    }
    verifiedIdenticalOrders.add(key);
    return;
  }

  const expectedIndexMap = getOrderIndexMap(expectedAfter, key);
  const currentIndexMap = getOrderIndexMap(currentBoard, key);
  const expectedIndex = expectedIndexMap.get(element.id);
  const currentIndex = currentIndexMap.get(element.id);
  if (expectedIndex === undefined || currentIndex === undefined) {
    conflict("created element parent order changed after acceptance", {
      operationId,
      elementId: element.id,
      parentKey: key,
    });
  }
  for (let idx = 0; idx < expectedOrder.length; idx += 1) {
    const siblingId = expectedOrder[idx]!;
    if (siblingId === element.id) continue;
    const siblingCurrentIndex = currentIndexMap.get(siblingId);
    if (siblingCurrentIndex === undefined) continue;
    const expectedBeforeSibling = expectedIndex < idx;
    const currentBeforeSibling = currentIndex < siblingCurrentIndex;
    if (expectedBeforeSibling !== currentBeforeSibling) {
      conflict("created element z-order changed after acceptance", {
        operationId,
        elementId: element.id,
        siblingId,
      });
    }
  }
}

function assertOrderEquals(
  expectedAfter: BoardDocument,
  currentBoard: BoardDocument,
  key: ParentKey,
  operationId: ID,
  verifiedIdenticalOrders: Set<ParentKey>,
): void {
  if (verifiedIdenticalOrders.has(key)) return;
  const expectedOrder = expectedAfter.orderByParent[key] ?? [];
  const currentOrder = currentBoard.orderByParent[key] ?? [];
  if (!stringArraysEqual(expectedOrder, currentOrder)) {
    conflict("parent order changed after the original transaction", {
      operationId,
      parentKey: key,
      expectedOrder,
      currentOrder,
    });
  }
  verifiedIdenticalOrders.add(key);
}

function assertOperationEligible(
  operation: BoardOperation,
  expectedAfter: BoardDocument,
  currentBoard: BoardDocument,
  verifiedIdenticalOrders: Set<ParentKey>,
  capture: StepCapture,
): void {
  switch (operation.type) {
    case "createElement": {
      const { expected } = expectedElement(
        expectedAfter,
        currentBoard,
        operation.element.id,
        operation.operationId,
      );
      if (!subtreesEqual(expectedAfter, currentBoard, operation.element.id)) {
        conflict("created element or its descendants changed after acceptance", {
          operationId: operation.operationId,
          elementId: operation.element.id,
        });
      }
      assertRelativePositionUnchanged(
        expectedAfter,
        currentBoard,
        expected,
        operation.operationId,
        verifiedIdenticalOrders,
      );
      break;
    }
    case "updateElementFields": {
      const { expected, current } = expectedElement(
        expectedAfter,
        currentBoard,
        operation.elementId,
        operation.operationId,
      );
      const expectedRecord = expected as unknown as JsonRecord;
      const currentRecord = current as unknown as JsonRecord;
      for (const field in operation.fields) {
        if (!Object.hasOwn(operation.fields, field)) continue;
        if (!deepEqual(expectedRecord[field], currentRecord[field])) {
          conflict("updated field changed after the original transaction", {
            operationId: operation.operationId,
            elementId: operation.elementId,
            field,
          });
        }
      }
      break;
    }
    case "transformElements":
      for (let i = 0; i < operation.transforms.length; i += 1) {
        const transform = operation.transforms[i]!;
        const { expected, current } = expectedElement(
          expectedAfter,
          currentBoard,
          transform.elementId,
          operation.operationId,
        );
        if (!transformsEqual(expected.transform, current.transform)) {
          conflict("element transform changed after the original transaction", {
            operationId: operation.operationId,
            elementId: transform.elementId,
          });
        }
      }
      break;
    case "reparentElements": {
      for (let i = 0; i < operation.moves.length; i += 1) {
        const move = operation.moves[i]!;
        const { expected, current } = expectedElement(
          expectedAfter,
          currentBoard,
          move.elementId,
          operation.operationId,
        );
        if (expected.parentId !== current.parentId) {
          conflict("element parent changed after the original transaction", {
            operationId: operation.operationId,
            elementId: move.elementId,
          });
        }
      }
      for (const key of capture.reparentAffectedKeys!) {
        assertOrderEquals(expectedAfter, currentBoard, key, operation.operationId, verifiedIdenticalOrders);
      }
      break;
    }
    case "reorderChildren":
      assertOrderEquals(
        expectedAfter,
        currentBoard,
        operation.parentKey,
        operation.operationId,
        verifiedIdenticalOrders,
      );
      break;
    case "replaceArtifactRevision": {
      const { expected, current } = expectedElement(
        expectedAfter,
        currentBoard,
        operation.elementId,
        operation.operationId,
      );
      const expectedArtifact = expected as BoardElement & {
        artifactId?: ID;
        artifactRevisionId?: ID;
      };
      const currentArtifact = current as BoardElement & {
        artifactId?: ID;
        artifactRevisionId?: ID;
      };
      if (
        expectedArtifact.artifactId !== currentArtifact.artifactId ||
        expectedArtifact.artifactRevisionId !== currentArtifact.artifactRevisionId
      ) {
        conflict("artifact revision reference changed after the original transaction", {
          operationId: operation.operationId,
          elementId: operation.elementId,
        });
      }
      break;
    }
    case "deleteElements": {
      const entries = capture.deleteEntries!;
      const removedIds = entries.length > 1 ? new Set<ID>() : undefined;
      if (removedIds !== undefined) {
        for (let i = 0; i < entries.length; i += 1) {
          removedIds.add(entries[i]!.element.id);
        }
      }
      const onlyRemovedId = entries.length === 1 ? entries[0]!.element.id : undefined;
      const parentKeys = new Set<ParentKey>();
      for (let i = 0; i < entries.length; i += 1) {
        const { element, expectedDeletedRevision } = entries[i]!;
        if (
          currentBoard.elements[element.id] !== undefined ||
          currentBoard.deletedElementRevisions?.[element.id] !== expectedDeletedRevision
        ) {
          conflict("deleted element was restored or changed after acceptance", {
            operationId: operation.operationId,
            elementId: element.id,
          });
        }
        const key = parentKey(element);
        const parentWasDeleted =
          onlyRemovedId !== undefined ? key === onlyRemovedId : (removedIds?.has(key) ?? false);
        if (!parentWasDeleted) {
          if (key !== ROOT_PARENT && currentBoard.elements[key] === undefined) {
            conflict("deleted element parent is no longer available", {
              operationId: operation.operationId,
              parentKey: key,
            });
          }
          parentKeys.add(key);
        }
      }
      for (const key of parentKeys) {
        assertOrderEquals(expectedAfter, currentBoard, key, operation.operationId, verifiedIdenticalOrders);
      }
      break;
    }
    case "restoreElements": {
      for (let i = 0; i < operation.elements.length; i += 1) {
        const { element } = operation.elements[i]!;
        const { expected } = expectedElement(
          expectedAfter,
          currentBoard,
          element.id,
          operation.operationId,
        );
        if (!subtreesEqual(expectedAfter, currentBoard, element.id)) {
          conflict("restored element or its descendants changed after acceptance", {
            operationId: operation.operationId,
            elementId: element.id,
          });
        }
        assertRelativePositionUnchanged(
          expectedAfter,
          currentBoard,
          expected,
          operation.operationId,
          verifiedIdenticalOrders,
        );
      }
      break;
    }
    case "setBoardContext":
      return reject("unsupported_inverse", "operation requires a dedicated restore capability", {
        operationId: operation.operationId,
        type: operation.type,
      });
    default:
      reject("unsupported_inverse", "inverse eligibility does not support an unknown operation type", {
        operationId: (operation as { operationId?: unknown }).operationId,
        type: (operation as { type?: unknown }).type,
      });
  }
}

export function assertInverseEligible(
  beforeBoard: BoardDocument,
  originalTransaction: BoardTransaction,
  currentBoard: BoardDocument,
): BoardOperation[] {
  if (
    beforeBoard.id !== originalTransaction.boardId ||
    currentBoard.id !== originalTransaction.boardId ||
    beforeBoard.boardRevision !== originalTransaction.beforeBoardRevision ||
    originalTransaction.afterBoardRevision !== originalTransaction.boardSequence ||
    currentBoard.boardRevision < originalTransaction.afterBoardRevision
  ) {
    conflict("undo inputs do not describe one accepted transaction lineage", {
      boardId: originalTransaction.boardId,
      beforeBoardRevision: beforeBoard.boardRevision,
      transactionBeforeRevision: originalTransaction.beforeBoardRevision,
      transactionAfterRevision: originalTransaction.afterBoardRevision,
      boardSequence: originalTransaction.boardSequence,
      currentBoardRevision: currentBoard.boardRevision,
    });
  }
  const operations = originalTransaction.operations;
  const context: ReduceContext = {
    actorId: originalTransaction.actor.actorId,
    acceptedBoardSequence: originalTransaction.boardSequence,
    acceptedAt: originalTransaction.acceptedAt,
    allowElementRestore:
      originalTransaction.source === "undo" || originalTransaction.source === "redo",
  };
  const { expectedAfter, inverseOperations, captures } = stepForwardAndCaptureInverses(
    beforeBoard,
    operations,
    context,
  );

  const verifiedIdenticalOrders = new Set<ParentKey>();
  for (let index = 0; index < operations.length; index += 1) {
    assertOperationEligible(
      operations[index]!,
      expectedAfter,
      currentBoard,
      verifiedIdenticalOrders,
      captures[index]!,
    );
  }
  return inverseOperations;
}
