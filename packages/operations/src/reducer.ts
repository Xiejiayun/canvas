// Deterministic operation reducer (DESIGN.md §7, invariants §20).
//
// Pure function of (board, operations): no wall-clock, no network, no randomness,
// no ambient state. Ordering is by operation array position only. The reducer
// applies operations onto a deep copy, then validates whole-document invariants
// once against the simulated final state; any failure rejects the entire command
// with no partial mutation (atomicity, §20.5). The input board is never mutated.

import {
  type BoardDocument,
  type BoardElement,
  type BoardOperation,
  type ID,
  ROOT_PARENT,
  isContainerType,
} from "@societas/board-schema";
import { reject } from "./errors.js";
import { allowedFieldsFor } from "./field-allowlist.js";
import { validateFieldValue } from "./field-values.js";
import { validateNewElement, validateTransform } from "./element-schema.js";
import { validateInvariants } from "./invariants.js";

// Server-derived acceptance context. Never sourced from client input: the
// operation service assigns actorId from the authenticated session and
// boardSequence/acceptedAt from the accepted transaction (batch-7 R71, §7.2).
// This closes the actor-forgery gap: clients cannot set createdBy/updatedBy.
export interface ReduceContext {
  actorId: ID;
  acceptedBoardSequence: number;
  acceptedAt: string;
  /** Only accepted undo history may restore server-owned element metadata. */
  allowElementRestore?: boolean;
}

// Deterministic structural clone (no structuredClone dependency for portability).
function cloneBoard(board: BoardDocument): BoardDocument {
  return JSON.parse(JSON.stringify(board)) as BoardDocument;
}

function parentKeyOf(el: BoardElement): ID | typeof ROOT_PARENT {
  return el.parentId ?? ROOT_PARENT;
}

function removeFromOrder(
  board: BoardDocument,
  key: ID | typeof ROOT_PARENT,
  id: ID,
): void {
  const order = board.orderByParent[key];
  if (order === undefined) return;
  const idx = order.indexOf(id);
  if (idx >= 0) order.splice(idx, 1);
}

function insertIntoOrder(
  board: BoardDocument,
  key: ID | typeof ROOT_PARENT,
  id: ID,
  index?: number,
): void {
  const order = (board.orderByParent[key] ??= []);
  if (index === undefined || index < 0 || index > order.length) {
    order.push(id);
  } else {
    order.splice(index, 0, id);
  }
}

function requireElement(board: BoardDocument, id: ID): BoardElement {
  const el = board.elements[id];
  if (el === undefined) {
    reject("invalid_dependency", "operation targets missing element", {
      elementId: id,
    });
  }
  return el;
}

function touch(el: BoardElement, ctx: ReduceContext): void {
  el.elementRevision += 1;
  el.updatedBy = ctx.actorId;
}

// Operation payloads arrive as untrusted JSON, so the
// reducer must not rely on the TS union: an unknown `type` or non-1
// `schemaVersion` would otherwise fall through the switch and silently produce a
// no-effect-but-accepted transaction that still advances boardRevision.
const KNOWN_OP_TYPES = new Set<string>([
  "createElement",
  "updateElementFields",
  "deleteElements",
  "restoreElements",
  "transformElements",
  "reparentElements",
  "reorderChildren",
  "replaceArtifactRevision",
  "setBoardContext",
]);

function validateOperationBase(op: unknown): asserts op is BoardOperation {
  if (typeof op !== "object" || op === null || Array.isArray(op)) {
    reject("unsupported_operation", "operation must be an object");
  }
  const rec = op as Record<string, unknown>;
  if (typeof rec["operationId"] !== "string" || rec["operationId"] === "") {
    reject("unsupported_operation", "operation requires a non-empty operationId");
  }
  if (rec["schemaVersion"] !== 1) {
    reject("unsupported_operation", "unsupported operation schemaVersion", {
      schemaVersion: rec["schemaVersion"],
    });
  }
  if (typeof rec["type"] !== "string" || !KNOWN_OP_TYPES.has(rec["type"])) {
    reject("unsupported_operation", "unknown operation type", {
      type: rec["type"],
    });
  }
}

function applyOperation(
  board: BoardDocument,
  op: BoardOperation,
  ctx: ReduceContext,
): void {
  validateOperationBase(op);
  switch (op.type) {
    case "createElement": {
      const input = op.element;
      if (board.elements[input.id] !== undefined) {
        reject("invalid_dependency", "element id already exists", {
          elementId: input.id,
        });
      }
      if (Object.hasOwn(board.deletedElementRevisions ?? {}, input.id)) {
        reject("invalid_dependency", "deleted element IDs may only be restored from accepted history", { elementId: input.id });
      }
      const parentId = op.parentId ?? input.parentId;
      // Closed discriminated runtime validation of untrusted create input BEFORE
      // it enters canonical state: required fields, base+transform, no extra keys,
      // unknown types only via the explicit envelope. parentId is validated as it
      // will actually be stored (op.parentId overrides input.parentId).
      const resolvedInput: Record<string, unknown> = {
        ...(input as unknown as Record<string, unknown>),
        ...(parentId !== undefined ? { parentId } : {}),
      };
      validateNewElement(resolvedInput);
      const element = {
        ...input,
        ...(parentId !== undefined ? { parentId } : {}),
        elementRevision: 1,
        createdBy: ctx.actorId,
        updatedBy: ctx.actorId,
      } as BoardElement;
      board.elements[element.id] = element;
      insertIntoOrder(board, parentKeyOf(element), element.id, op.index);
      break;
    }

    case "updateElementFields": {
      const el = requireElement(board, op.elementId);
      const allow = allowedFieldsFor(el.type);
      if (allow === undefined) {
        reject("unknown_element_write", "element type is read-only", {
          elementId: el.id,
          type: el.type,
        });
      }
      for (const [field, value] of Object.entries(op.fields)) {
        if (!allow.includes(field)) {
          reject("forbidden_field", "field not in type allowlist", {
            elementId: el.id,
            type: el.type,
            field,
          });
        }
        validateFieldValue(el.type, field, value, el.id);
        (el as unknown as Record<string, unknown>)[field] = value;
      }
      touch(el, ctx);
      break;
    }

    case "transformElements": {
      for (const t of op.transforms) {
        const el = requireElement(board, t.elementId);
        validateTransform(t.elementId, t.transform);
        el.transform = t.transform;
        touch(el, ctx);
      }
      break;
    }

    case "deleteElements": {
      // Delete subtree deterministically: collect descendants, then remove.
      const toDelete = new Set<ID>();
      const collect = (id: ID): void => {
        if (toDelete.has(id)) return;
        toDelete.add(id);
        const children = board.orderByParent[id];
        if (children !== undefined) for (const c of [...children]) collect(c);
      };
      for (const id of op.elementIds) {
        requireElement(board, id);
        collect(id);
      }
      for (const id of toDelete) {
        const el = board.elements[id];
        if (el === undefined) continue;
        removeFromOrder(board, parentKeyOf(el), id);
        const deletedRevision = el.elementRevision + 1;
        if (!Number.isSafeInteger(deletedRevision)) reject("invalid_field_value", "element revision exhausted", { elementId: id });
        (board.deletedElementRevisions ??= {})[id] = deletedRevision;
        delete board.orderByParent[id];
        delete board.elements[id];
      }
      break;
    }

    case "restoreElements": {
      if (ctx.allowElementRestore !== true) {
        reject("unsupported_operation", "element restoration requires trusted undo history");
      }
      if (!Array.isArray(op.elements) || op.elements.length === 0) {
        reject("invalid_field_value", "restoration must contain elements");
      }
      for (const entry of op.elements) {
        if (typeof entry !== "object" || entry === null || typeof entry.element !== "object" || entry.element === null) {
          reject("invalid_field_value", "invalid restoration entry");
        }
        const { element, expectedDeletedRevision, index } = entry;
        if (!Number.isSafeInteger(expectedDeletedRevision) || expectedDeletedRevision < 2
          || !Number.isSafeInteger(expectedDeletedRevision + 1)
          || element.elementRevision !== expectedDeletedRevision - 1
          || !Number.isSafeInteger(index) || index < 0
          || typeof element.createdBy !== "string" || element.createdBy.length === 0
          || typeof element.updatedBy !== "string" || element.updatedBy.length === 0) {
          reject("invalid_field_value", "restoration metadata is invalid", { elementId: element.id });
        }
        if (board.elements[element.id] !== undefined
          || board.deletedElementRevisions?.[element.id] !== expectedDeletedRevision) {
          reject("undo_conflict", "deleted element changed after the original transaction", { elementId: element.id });
        }
        const input = { ...element } as Record<string, unknown>;
        delete input["elementRevision"];
        delete input["createdBy"];
        delete input["updatedBy"];
        validateNewElement(input);
        const restored = JSON.parse(JSON.stringify(element)) as BoardElement;
        restored.elementRevision = expectedDeletedRevision + 1;
        restored.updatedBy = ctx.actorId;
        board.elements[restored.id] = restored;
        delete board.deletedElementRevisions![restored.id];
        insertIntoOrder(board, parentKeyOf(restored), restored.id, index);
      }
      if (Object.keys(board.deletedElementRevisions ?? {}).length === 0) delete board.deletedElementRevisions;
      break;
    }

    case "reparentElements": {
      for (const move of op.moves) {
        const el = requireElement(board, move.elementId);
        removeFromOrder(board, parentKeyOf(el), el.id);
        if (move.newParentId !== undefined) {
          const parent = requireElement(board, move.newParentId);
          if (!isContainerType(parent.type)) {
            reject("invalid_dependency", "reparent target is not a container", {
              elementId: el.id,
              newParentId: move.newParentId,
            });
          }
          el.parentId = move.newParentId;
        } else {
          delete el.parentId;
        }
        insertIntoOrder(board, parentKeyOf(el), el.id, move.index);
        touch(el, ctx);
      }
      break;
    }

    case "reorderChildren": {
      const existing = board.orderByParent[op.parentKey];
      if (existing === undefined) {
        reject("invalid_dependency", "reorder target parent has no order", {
          parentKey: op.parentKey,
        });
      }
      const before = [...existing].sort();
      const after = [...op.orderedChildIds].sort();
      if (
        before.length !== after.length ||
        before.some((id, i) => id !== after[i])
      ) {
        reject("invalid_dependency", "reorder must be a permutation of children", {
          parentKey: op.parentKey,
        });
      }
      board.orderByParent[op.parentKey] = [...op.orderedChildIds];
      break;
    }

    case "replaceArtifactRevision": {
      const el = requireElement(board, op.elementId) as BoardElement & {
        artifactId?: ID;
        artifactRevisionId?: ID;
      };
      if (el.artifactId === undefined) {
        reject("invalid_dependency", "element is not artifact-backed", {
          elementId: op.elementId,
          type: el.type,
        });
      }
      el.artifactId = op.artifactId;
      el.artifactRevisionId = op.artifactRevisionId;
      touch(el, ctx);
      break;
    }

    case "setBoardContext": {
      board.contextRevisionId = op.contextRevisionId;
      if (op.designSystemRevisionId !== undefined) {
        board.designSystemRevisionId = op.designSystemRevisionId;
      }
      break;
    }

    default:
      // Defense in depth: validateOperationBase already rejects unknown types,
      // but a runtime default guarantees no untrusted payload can ever fall
      // through the switch without an explicit rejection.
      reject("unsupported_operation", "unknown operation type", {
        type: (op as { type?: unknown }).type,
      });
  }
}

export interface ReduceResult {
  board: BoardDocument;
}

// Apply a logical command's operations atomically onto a fresh copy. Assumes
// board preconditions already passed. Returns the new board with boardRevision
// advanced to the accepted boardSequence (derived projection, batch-7 R71).
//
// boardRevision is a monotonic projection of accepted order, so an accepted
// sequence must be strictly greater than the current boardRevision. Rejecting a
// non-monotonic sequence prevents a smaller sequence from rolling the projection
// backward (fix for the sequence-rollback gap).
export function reduce(
  board: BoardDocument,
  operations: BoardOperation[],
  ctx: ReduceContext,
): ReduceResult {
  // acceptedBoardSequence is server-derived, but a bad internal value must not
  // pollute canonical state: NaN/Infinity/fractional all pass a bare `<=` and
  // would be written straight into boardRevision. Require a safe, strictly
  // increasing integer.
  if (
    !Number.isSafeInteger(ctx.acceptedBoardSequence) ||
    ctx.acceptedBoardSequence <= board.boardRevision
  ) {
    reject(
      "non_monotonic_sequence",
      "accepted boardSequence must be a safe integer strictly greater than current boardRevision",
      {
        acceptedBoardSequence: ctx.acceptedBoardSequence,
        currentBoardRevision: board.boardRevision,
      },
    );
  }
  const next = cloneBoard(board);
  for (const op of operations) {
    applyOperation(next, op, ctx);
  }
  validateInvariants(next);
  next.boardRevision = ctx.acceptedBoardSequence;
  next.updatedAt = ctx.acceptedAt;
  return { board: next };
}
