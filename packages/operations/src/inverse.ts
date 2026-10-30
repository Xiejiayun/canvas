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
import { reduce, type ReduceContext } from "./reducer.js";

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

function prefixStates(
  beforeBoard: BoardDocument,
  operations: BoardOperation[],
  context: ReduceContext,
): BoardDocument[] {
  const states: BoardDocument[] = [beforeBoard];
  for (let count = 1; count <= operations.length; count += 1) {
    states.push(reduce(beforeBoard, operations.slice(0, count), context).board);
  }
  return states;
}

function inverseForReparent(
  operation: ReparentElementsOperation,
  beforeOperation: BoardDocument,
): BoardOperation[] {
  const seen = new Set<ID>();
  const affectedParentKeys = new Set<ParentKey>();
  const inverseMoves = [...operation.moves].reverse().map((move) => {
    if (seen.has(move.elementId)) {
      reject("unsupported_inverse", "reparent inverse does not support duplicate element moves", {
        operationId: operation.operationId,
        elementId: move.elementId,
      });
    }
    seen.add(move.elementId);
    const element = requireElement(beforeOperation, move.elementId, operation.operationId);
    affectedParentKeys.add(parentKey(element));
    affectedParentKeys.add(move.newParentId ?? ROOT_PARENT);
    return {
      elementId: move.elementId,
      ...(element.parentId === undefined ? {} : { newParentId: element.parentId }),
    };
  });

  const operations: BoardOperation[] = [
    {
      operationId: inverseOperationId(operation.operationId, "reparent"),
      schemaVersion: 1,
      type: "reparentElements",
      moves: inverseMoves,
    },
  ];
  const orderedParentKeys = [...affectedParentKeys].sort();
  orderedParentKeys.forEach((key, index) => {
    const order = beforeOperation.orderByParent[key];
    if (order === undefined) return;
    operations.push({
      operationId: inverseOperationId(operation.operationId, `order-${index}`),
      schemaVersion: 1,
      type: "reorderChildren",
      parentKey: key,
      orderedChildIds: [...order],
    });
  });
  return operations;
}

function deletedEntries(
  before: BoardDocument,
  elementIds: readonly ID[],
  operationId: ID,
): RestoreElementsOperation["elements"] {
  const removed = new Set<ID>();
  const collect = (id: ID): void => {
    if (removed.has(id)) return;
    requireElement(before, id, operationId);
    removed.add(id);
    for (const child of before.orderByParent[id] ?? []) collect(child);
  };
  elementIds.forEach(collect);
  const entries: RestoreElementsOperation["elements"] = [];
  // Restore parents before descendants and siblings in original order. Input
  // delete IDs can be in any order, including both a parent and its child.
  const visit = (key: ParentKey): void => {
    (before.orderByParent[key] ?? []).forEach((id, index) => {
      const element = requireElement(before, id, operationId);
      if (removed.has(id)) entries.push({
        element: structuredClone(element),
        expectedDeletedRevision: element.elementRevision + 1,
        index,
      });
      if (before.orderByParent[id] !== undefined) visit(id);
    });
  };
  visit(ROOT_PARENT);
  return entries;
}

function inverseForOperation(
  operation: BoardOperation,
  beforeOperation: BoardDocument,
): BoardOperation[] {
  switch (operation.type) {
    case "createElement":
      return [
        {
          operationId: inverseOperationId(operation.operationId, "delete"),
          schemaVersion: 1,
          type: "deleteElements",
          elementIds: [operation.element.id],
        },
      ];
    case "updateElementFields": {
      const element = requireElement(beforeOperation, operation.elementId, operation.operationId);
      const elementRecord = element as unknown as JsonRecord;
      const fields: Record<string, unknown> = {};
      for (const field of Object.keys(operation.fields)) {
        if (!Object.prototype.hasOwnProperty.call(elementRecord, field)) {
          // Legacy placements omitted false flags. Restore their visible
          // semantics without an untyped delete or an undefined JSON value.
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
      return [
        {
          operationId: inverseOperationId(operation.operationId, "fields"),
          schemaVersion: 1,
          type: "updateElementFields",
          elementId: operation.elementId,
          fields,
        },
      ];
    }
    case "transformElements":
      return [
        {
          operationId: inverseOperationId(operation.operationId, "transform"),
          schemaVersion: 1,
          type: "transformElements",
          transforms: operation.transforms.map(({ elementId }) => ({
            elementId,
            transform: { ...requireElement(beforeOperation, elementId, operation.operationId).transform },
          })),
        },
      ];
    case "reparentElements":
      return inverseForReparent(operation, beforeOperation);
    case "reorderChildren": {
      const order = beforeOperation.orderByParent[operation.parentKey];
      if (order === undefined) {
        reject("unsupported_inverse", "reorder target has no before-state order", {
          operationId: operation.operationId,
          parentKey: operation.parentKey,
        });
      }
      return [
        {
          operationId: inverseOperationId(operation.operationId, "order"),
          schemaVersion: 1,
          type: "reorderChildren",
          parentKey: operation.parentKey,
          orderedChildIds: [...order],
        },
      ];
    }
    case "replaceArtifactRevision": {
      const element = requireElement(beforeOperation, operation.elementId, operation.operationId) as BoardElement & {
        artifactId?: ID;
        artifactRevisionId?: ID;
      };
      if (element.artifactId === undefined || element.artifactRevisionId === undefined) {
        reject("unsupported_inverse", "artifact replacement target lacks a prior revision reference", {
          operationId: operation.operationId,
          elementId: operation.elementId,
        });
      }
      return [
        {
          operationId: inverseOperationId(operation.operationId, "artifact-revision"),
          schemaVersion: 1,
          type: "replaceArtifactRevision",
          elementId: operation.elementId,
          artifactId: element.artifactId,
          artifactRevisionId: element.artifactRevisionId,
        },
      ];
    }
    case "deleteElements":
      return [{
        operationId: inverseOperationId(operation.operationId, "restore"),
        schemaVersion: 1,
        type: "restoreElements",
        elements: deletedEntries(beforeOperation, operation.elementIds, operation.operationId),
      }];
    case "restoreElements":
      return [{
        operationId: inverseOperationId(operation.operationId, "delete"),
        schemaVersion: 1,
        type: "deleteElements",
        elementIds: operation.elements.map(({ element }) => element.id),
      }];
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

export function generateInverseOperations(
  beforeBoard: BoardDocument,
  acceptedOperations: BoardOperation[],
  acceptedContext: ReduceContext,
): BoardOperation[] {
  acceptedOperations.forEach(assertSupportedOperation);
  const states = prefixStates(beforeBoard, acceptedOperations, acceptedContext);
  const inverseOperations: BoardOperation[] = [];
  for (let index = acceptedOperations.length - 1; index >= 0; index -= 1) {
    const operation = acceptedOperations[index];
    const beforeOperation = states[index];
    if (operation === undefined || beforeOperation === undefined) {
      reject("unsupported_inverse", "inverse generation state is incomplete", { index });
    }
    inverseOperations.push(...inverseForOperation(operation, beforeOperation));
  }
  return inverseOperations;
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((value, index) => deepEqual(value, right[index]));
  }
  if (
    typeof left !== "object" ||
    left === null ||
    typeof right !== "object" ||
    right === null
  ) {
    return false;
  }
  const leftRecord = left as JsonRecord;
  const rightRecord = right as JsonRecord;
  const leftKeys = Object.keys(leftRecord).sort();
  const rightKeys = Object.keys(rightRecord).sort();
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key, index) => key === rightKeys[index] && deepEqual(leftRecord[key], rightRecord[key]),
    )
  );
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

function subtreeSnapshot(board: BoardDocument, elementId: ID): unknown {
  const element = board.elements[elementId];
  if (element === undefined) return undefined;
  const order = board.orderByParent[elementId] ?? [];
  return {
    element,
    order,
    children: order.map((childId) => subtreeSnapshot(board, childId)),
  };
}

function assertRelativePositionUnchanged(
  expectedAfter: BoardDocument,
  currentBoard: BoardDocument,
  element: BoardElement,
  operationId: ID,
): void {
  const key = parentKey(element);
  const expectedOrder = expectedAfter.orderByParent[key] ?? [];
  const currentOrder = currentBoard.orderByParent[key] ?? [];
  const expectedIndex = expectedOrder.indexOf(element.id);
  const currentIndex = currentOrder.indexOf(element.id);
  if (expectedIndex < 0 || currentIndex < 0) {
    conflict("created element parent order changed after acceptance", {
      operationId,
      elementId: element.id,
      parentKey: key,
    });
  }
  for (const siblingId of expectedOrder) {
    if (siblingId === element.id || !currentOrder.includes(siblingId)) continue;
    const expectedBeforeSibling = expectedIndex < expectedOrder.indexOf(siblingId);
    const currentBeforeSibling = currentIndex < currentOrder.indexOf(siblingId);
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
): void {
  const expectedOrder = expectedAfter.orderByParent[key] ?? [];
  const currentOrder = currentBoard.orderByParent[key] ?? [];
  if (!deepEqual(expectedOrder, currentOrder)) {
    conflict("parent order changed after the original transaction", {
      operationId,
      parentKey: key,
      expectedOrder,
      currentOrder,
    });
  }
}

function assertOperationEligible(
  operation: BoardOperation,
  beforeOperation: BoardDocument,
  expectedAfter: BoardDocument,
  currentBoard: BoardDocument,
): void {
  switch (operation.type) {
    case "createElement": {
      const { expected } = expectedElement(
        expectedAfter,
        currentBoard,
        operation.element.id,
        operation.operationId,
      );
      if (
        !deepEqual(
          subtreeSnapshot(expectedAfter, operation.element.id),
          subtreeSnapshot(currentBoard, operation.element.id),
        )
      ) {
        conflict("created element or its descendants changed after acceptance", {
          operationId: operation.operationId,
          elementId: operation.element.id,
        });
      }
      assertRelativePositionUnchanged(expectedAfter, currentBoard, expected, operation.operationId);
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
      for (const field of Object.keys(operation.fields)) {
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
      for (const transform of operation.transforms) {
        const { expected, current } = expectedElement(
          expectedAfter,
          currentBoard,
          transform.elementId,
          operation.operationId,
        );
        if (!deepEqual(expected.transform, current.transform)) {
          conflict("element transform changed after the original transaction", {
            operationId: operation.operationId,
            elementId: transform.elementId,
          });
        }
      }
      break;
    case "reparentElements": {
      const affectedParentKeys = new Set<ParentKey>();
      for (const move of operation.moves) {
        const beforeElement = requireElement(beforeOperation, move.elementId, operation.operationId);
        affectedParentKeys.add(parentKey(beforeElement));
        affectedParentKeys.add(move.newParentId ?? ROOT_PARENT);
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
      for (const key of affectedParentKeys) {
        assertOrderEquals(expectedAfter, currentBoard, key, operation.operationId);
      }
      break;
    }
    case "reorderChildren":
      assertOrderEquals(expectedAfter, currentBoard, operation.parentKey, operation.operationId);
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
      const entries = deletedEntries(beforeOperation, operation.elementIds, operation.operationId);
      const removedIds = new Set(entries.map(({ element }) => element.id));
      const parentKeys = new Set<ParentKey>();
      for (const { element, expectedDeletedRevision } of entries) {
        if (currentBoard.elements[element.id] !== undefined
          || currentBoard.deletedElementRevisions?.[element.id] !== expectedDeletedRevision) {
          conflict("deleted element was restored or changed after acceptance", { operationId: operation.operationId, elementId: element.id });
        }
        const key = parentKey(element);
        if (!removedIds.has(key)) {
          if (key !== ROOT_PARENT && currentBoard.elements[key] === undefined) {
            conflict("deleted element parent is no longer available", { operationId: operation.operationId, parentKey: key });
          }
          parentKeys.add(key);
        }
      }
      for (const key of parentKeys) assertOrderEquals(expectedAfter, currentBoard, key, operation.operationId);
      break;
    }
    case "restoreElements": {
      for (const { element } of operation.elements) {
        const { expected } = expectedElement(expectedAfter, currentBoard, element.id, operation.operationId);
        if (!deepEqual(subtreeSnapshot(expectedAfter, element.id), subtreeSnapshot(currentBoard, element.id))) {
          conflict("restored element or its descendants changed after acceptance", { operationId: operation.operationId, elementId: element.id });
        }
        assertRelativePositionUnchanged(expectedAfter, currentBoard, expected, operation.operationId);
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
  const context: ReduceContext = {
    actorId: originalTransaction.actor.actorId,
    acceptedBoardSequence: originalTransaction.boardSequence,
    acceptedAt: originalTransaction.acceptedAt,
    allowElementRestore: originalTransaction.source === "undo" || originalTransaction.source === "redo",
  };
  const inverseOperations = generateInverseOperations(
    beforeBoard,
    originalTransaction.operations,
    context,
  );
  const states = prefixStates(beforeBoard, originalTransaction.operations, context);
  const expectedAfter = states.at(-1);
  if (expectedAfter === undefined) {
    reject("unsupported_inverse", "expected post-transaction state is unavailable");
  }
  originalTransaction.operations.forEach((operation, index) => {
    const beforeOperation = states[index];
    if (beforeOperation === undefined) {
      reject("unsupported_inverse", "inverse eligibility state is incomplete", { index });
    }
    assertOperationEligible(operation, beforeOperation, expectedAfter, currentBoard);
  });
  return inverseOperations;
}
