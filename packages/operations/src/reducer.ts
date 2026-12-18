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

// Lightweight deterministic plain-JSON deep clone for individual values/elements
// (avoids serializing/parsing the entire board document via JSON.stringify/parse).
function clonePlain<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    const out = new Array<unknown>(value.length);
    for (let i = 0; i < value.length; i++) out[i] = clonePlain(value[i]);
    return out as unknown as T;
  }
  const src = value as Record<string, unknown>;
  const dst: Record<string, unknown> = {};
  for (const key in src) {
    if (!Object.hasOwn(src, key)) continue;
    const child = src[key];
    if (child !== undefined) dst[key] = clonePlain(child);
  }
  return dst as T;
}

function cloneElement(el: BoardElement): BoardElement {
  if (el.type === "unknown") {
    return clonePlain(el);
  }
  // All known element variants are flat records of primitives + a flat Transform2D object.
  // Omit explicit undefined properties to match JSON.parse(JSON.stringify(...)) canonical keys.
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

function cloneBoardDeep(board: BoardDocument): BoardDocument {
  const elements: Record<ID, BoardElement> = {};
  for (const id in board.elements) {
    if (Object.hasOwn(board.elements, id)) {
      elements[id] = cloneElement(board.elements[id]!);
    }
  }
  const orderByParent: Record<string, ID[]> = {};
  for (const key in board.orderByParent) {
    if (Object.hasOwn(board.orderByParent, key)) {
      orderByParent[key] = board.orderByParent[key]!.slice();
    }
  }
  const next: BoardDocument = {
    ...board,
    elements,
    orderByParent,
  };
  if (board.deletedElementRevisions !== undefined) {
    next.deletedElementRevisions = { ...board.deletedElementRevisions };
  }
  return next;
}

// Copy-on-write view over a base BoardDocument so single-transaction `reduce()`
// only clones touched elements and touched parent order arrays (O(touched + shallow keys)
// instead of deep-cloning all N elements via JSON.parse(JSON.stringify(board))).
export interface MutableBoardScope {
  board: BoardDocument;
  clonedElements: Set<ID> | undefined;
  clonedOrders: Set<string> | undefined;
  clonedDeletedRevisions: boolean;
}

export function createCopyOnWriteScope(source: BoardDocument): MutableBoardScope {
  return {
    board: {
      ...source,
      elements: { ...source.elements },
      orderByParent: { ...source.orderByParent },
    },
    clonedElements: new Set<ID>(),
    clonedOrders: new Set<string>(),
    clonedDeletedRevisions: false,
  };
}

function createOwnedMutableScope(ownedBoard: BoardDocument): MutableBoardScope {
  return {
    board: ownedBoard,
    clonedElements: undefined,
    clonedOrders: undefined,
    clonedDeletedRevisions: true,
  };
}

function ensureMutableElement(scope: MutableBoardScope, id: ID): BoardElement {
  const existing = scope.board.elements[id];
  if (existing === undefined) {
    reject("invalid_dependency", "operation targets missing element", {
      elementId: id,
    });
  }
  if (scope.clonedElements !== undefined && !scope.clonedElements.has(id)) {
    const cloned = cloneElement(existing);
    scope.board.elements[id] = cloned;
    scope.clonedElements.add(id);
    return cloned;
  }
  return existing;
}

function ensureMutableOrder(scope: MutableBoardScope, key: ID | typeof ROOT_PARENT): ID[] | undefined {
  const existing = scope.board.orderByParent[key];
  if (existing === undefined) return undefined;
  if (scope.clonedOrders !== undefined && !scope.clonedOrders.has(key)) {
    const copy = existing.slice();
    scope.board.orderByParent[key] = copy;
    scope.clonedOrders.add(key);
    return copy;
  }
  return existing;
}

function ensureMutableDeletedRevisions(scope: MutableBoardScope): Record<ID, number> {
  if (!scope.clonedDeletedRevisions) {
    scope.board.deletedElementRevisions = scope.board.deletedElementRevisions === undefined
      ? {}
      : { ...scope.board.deletedElementRevisions };
    scope.clonedDeletedRevisions = true;
  } else if (scope.board.deletedElementRevisions === undefined) {
    scope.board.deletedElementRevisions = {};
  }
  return scope.board.deletedElementRevisions;
}

function parentKeyOf(el: BoardElement): ID | typeof ROOT_PARENT {
  return el.parentId ?? ROOT_PARENT;
}

function removeFromOrder(
  scope: MutableBoardScope,
  key: ID | typeof ROOT_PARENT,
  id: ID,
): void {
  const order = ensureMutableOrder(scope, key);
  if (order === undefined) return;
  const idx = order.indexOf(id);
  if (idx >= 0) order.splice(idx, 1);
}

function insertIntoOrder(
  scope: MutableBoardScope,
  key: ID | typeof ROOT_PARENT,
  id: ID,
  index?: number,
): void {
  let order = ensureMutableOrder(scope, key);
  if (order === undefined) {
    order = [];
    scope.board.orderByParent[key] = order;
    scope.clonedOrders?.add(key);
  }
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

export interface TouchedParents {
  checkedElements: Set<ID>;
  reparented: boolean;
}

export function applyOperationWithUndo(
  scope: MutableBoardScope,
  op: BoardOperation,
  ctx: ReduceContext,
  touched?: TouchedParents,
): void {
  applyOperation(scope, op, ctx, touched);
}

function applyOperation(
  scope: MutableBoardScope,
  op: BoardOperation,
  ctx: ReduceContext,
  touched?: TouchedParents,
): void {
  validateOperationBase(op);
  const { board } = scope;
  switch (op.type) {
    case "createElement": {
      const input = op.element;
      if (board.elements[input.id] !== undefined) {
        reject("invalid_dependency", "element id already exists", {
          elementId: input.id,
        });
      }
      if (board.deletedElementRevisions !== undefined && Object.hasOwn(board.deletedElementRevisions, input.id)) {
        reject("invalid_dependency", "deleted element IDs may only be restored from accepted history", { elementId: input.id });
      }
      const parentId = op.parentId ?? input.parentId;
      // Closed discriminated runtime validation of untrusted create input BEFORE
      // it enters canonical state: required fields, base+transform, no extra keys,
      // unknown types only via the explicit envelope. parentId is validated as it
      // will actually be stored (op.parentId overrides input.parentId).
      const hasParentId = parentId !== undefined;
      if (!hasParentId) {
        validateNewElement(input as unknown as Record<string, unknown>);
      } else if (parentId === input.parentId) {
        validateNewElement(input as unknown as Record<string, unknown>);
      } else {
        const resolvedInput: Record<string, unknown> = {
          ...(input as unknown as Record<string, unknown>),
          parentId,
        };
        validateNewElement(resolvedInput);
      }
      const element = cloneElement(input as unknown as BoardElement);
      if (hasParentId) element.parentId = parentId;
      element.elementRevision = 1;
      element.createdBy = ctx.actorId;
      element.updatedBy = ctx.actorId;
      board.elements[element.id] = element;
      scope.clonedElements?.add(element.id);
      insertIntoOrder(scope, parentKeyOf(element), element.id, op.index);
      // Check if an element was created with a parentId that gets created later in the same op list,
      // or with a non-container/missing parent; also record self-parenting.
      if (touched !== undefined && hasParentId) {
        touched.checkedElements.add(element.id);
      }
      break;
    }

    case "updateElementFields": {
      const el = ensureMutableElement(scope, op.elementId);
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
        const el = ensureMutableElement(scope, t.elementId);
        validateTransform(t.elementId, t.transform);
        el.transform = { ...t.transform };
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
        if (children !== undefined) {
          for (let i = 0; i < children.length; i++) collect(children[i]!);
        }
      };
      for (const id of op.elementIds) {
        requireElement(board, id);
        collect(id);
      }
      if (toDelete.size > 0) {
        const deletedRevs = ensureMutableDeletedRevisions(scope);
        const survivingParentsToFilter = new Set<ID | typeof ROOT_PARENT>();
        for (const id of toDelete) {
          const el = board.elements[id];
          if (el === undefined) continue;
          const pk = parentKeyOf(el);
          if (pk === ROOT_PARENT || !toDelete.has(pk)) {
            survivingParentsToFilter.add(pk);
          }
          const deletedRevision = el.elementRevision + 1;
          if (!Number.isSafeInteger(deletedRevision)) reject("invalid_field_value", "element revision exhausted", { elementId: id });
          deletedRevs[id] = deletedRevision;
          delete board.orderByParent[id];
          scope.clonedOrders?.delete(id);
          delete board.elements[id];
          scope.clonedElements?.delete(id);
        }
        for (const pk of survivingParentsToFilter) {
          const existing = board.orderByParent[pk];
          if (existing === undefined) continue;
          if (toDelete.size === 1) {
            removeFromOrder(scope, pk, toDelete.values().next().value!);
          } else {
            board.orderByParent[pk] = existing.filter((childId) => !toDelete.has(childId));
            scope.clonedOrders?.add(pk);
          }
        }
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
        const restored = clonePlain(element) as BoardElement;
        restored.elementRevision = expectedDeletedRevision + 1;
        restored.updatedBy = ctx.actorId;
        board.elements[restored.id] = restored;
        scope.clonedElements?.add(restored.id);
        const deletedRevs = ensureMutableDeletedRevisions(scope);
        delete deletedRevs[restored.id];
        insertIntoOrder(scope, parentKeyOf(restored), restored.id, index);
        if (touched !== undefined && restored.parentId !== undefined) {
          touched.checkedElements.add(restored.id);
        }
      }
      if (board.deletedElementRevisions !== undefined) {
        let hasAny = false;
        for (const k in board.deletedElementRevisions) {
          if (Object.hasOwn(board.deletedElementRevisions, k)) {
            hasAny = true;
            break;
          }
        }
        if (!hasAny) delete board.deletedElementRevisions;
      }
      break;
    }

    case "reparentElements": {
      for (const move of op.moves) {
        const el = ensureMutableElement(scope, move.elementId);
        removeFromOrder(scope, parentKeyOf(el), el.id);
        if (move.newParentId !== undefined) {
          const parent = requireElement(board, move.newParentId);
          if (!isContainerType(parent.type)) {
            reject("invalid_dependency", "reparent target is not a container", {
              elementId: el.id,
              newParentId: move.newParentId,
            });
          }
          el.parentId = move.newParentId;
          if (touched !== undefined) {
            touched.checkedElements.add(el.id);
            touched.reparented = true;
          }
        } else {
          delete el.parentId;
        }
        insertIntoOrder(scope, parentKeyOf(el), el.id, move.index);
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
      if (existing.length !== op.orderedChildIds.length) {
        reject("invalid_dependency", "reorder must be a permutation of children", {
          parentKey: op.parentKey,
        });
      }
      const existingSet = new Set(existing);
      const seenAfter = new Set<ID>();
      for (let i = 0; i < op.orderedChildIds.length; i++) {
        const id = op.orderedChildIds[i]!;
        if (!existingSet.has(id) || seenAfter.has(id)) {
          reject("invalid_dependency", "reorder must be a permutation of children", {
            parentKey: op.parentKey,
          });
        }
        seenAfter.add(id);
      }
      board.orderByParent[op.parentKey] = op.orderedChildIds.slice();
      scope.clonedOrders?.add(op.parentKey);
      break;
    }

    case "replaceArtifactRevision": {
      const el = ensureMutableElement(scope, op.elementId) as BoardElement & {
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

export function validateTouchedInvariants(board: BoardDocument, touched: TouchedParents): void {
  const { elements } = board;
  for (const elementId of touched.checkedElements) {
    const el = elements[elementId];
    if (el === undefined || el.parentId === undefined) continue;
    const parent = elements[el.parentId];
    if (parent === undefined) {
      reject("invariant_violation", "parent element does not exist", {
        elementId: el.id,
        parentId: el.parentId,
      });
    }
    if (!isContainerType(parent.type)) {
      reject("invariant_violation", "parent is not a container type", {
        elementId: el.id,
        parentId: el.parentId,
        parentType: parent.type,
      });
    }
    // Walk parent chain to detect any cycle introduced by reparenting/creation.
    const path = new Set<ID>([el.id]);
    let cursor: ID | undefined = el.parentId;
    while (cursor !== undefined) {
      if (path.has(cursor)) {
        reject("invariant_violation", "parent cycle detected", {
          elementId: el.id,
          cycleAt: cursor,
        });
      }
      path.add(cursor);
      cursor = elements[cursor]?.parentId;
    }
  }
}

export function assertMonotonicSequence(board: BoardDocument, ctx: ReduceContext): void {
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
}

export interface ReduceResult {
  board: BoardDocument;
}

export interface ReduceBatchEntry {
  operations: BoardOperation[];
  ctx: ReduceContext;
}

// Fast-path batch reducer for replay & read-model builders.
// Clones the base board once, validates base invariants once, applies each
// transaction in-place with O(touched) invariant checks per transaction, and
// runs a full whole-document invariant check at completion. Input base is never
// mutated; any failing transaction rejects immediately at the exact transaction.
export function reduceMany(
  base: BoardDocument,
  entries: readonly ReduceBatchEntry[],
  options?: { baseValidated?: boolean; cloneBase?: boolean },
): BoardDocument {
  const working = options?.cloneBase === false ? base : cloneBoardDeep(base);
  if (options?.baseValidated !== true) {
    validateInvariants(working);
  }
  const scope = createOwnedMutableScope(working);
  const touched: TouchedParents = { checkedElements: new Set<ID>(), reparented: false };
  for (let i = 0; i < entries.length; i++) {
    const { operations, ctx } = entries[i]!;
    assertMonotonicSequence(working, ctx);
    touched.checkedElements.clear();
    touched.reparented = false;
    for (let j = 0; j < operations.length; j++) {
      applyOperation(scope, operations[j]!, ctx, touched);
    }
    if (touched.checkedElements.size > 0) {
      validateTouchedInvariants(working, touched);
    }
    working.boardRevision = ctx.acceptedBoardSequence;
    working.updatedAt = ctx.acceptedAt;
  }
  if (entries.length > 0) {
    validateInvariants(working);
  }
  return working;
}

// Apply a single transaction directly onto an already-cloned, already-valid
// mutable board document (used by `replay()` when preconditions must be
// evaluated against intermediate states between transactions).
export function reduceInPlaceValidated(
  working: BoardDocument,
  operations: BoardOperation[],
  ctx: ReduceContext,
): void {
  assertMonotonicSequence(working, ctx);
  const scope = createOwnedMutableScope(working);
  const touched: TouchedParents = { checkedElements: new Set<ID>(), reparented: false };
  for (let i = 0; i < operations.length; i++) {
    applyOperation(scope, operations[i]!, ctx, touched);
  }
  if (touched.checkedElements.size > 0) {
    validateTouchedInvariants(working, touched);
  }
  working.boardRevision = ctx.acceptedBoardSequence;
  working.updatedAt = ctx.acceptedAt;
}

export function cloneBoardDocument(board: BoardDocument): BoardDocument {
  return cloneBoardDeep(board);
}

// Incremental prefix state builder for inverse generation and undo eligibility:
// validates `beforeBoard` invariants once, then steps forward operation-by-operation
// using copy-on-write scopes and O(touched) structural checks, avoiding O(K^2 + K*N)
// full-board reductions and full-board invariant walks at every prefix step.
export function reducePrefixStates(
  beforeBoard: BoardDocument,
  operations: readonly BoardOperation[],
  ctx: ReduceContext,
): BoardDocument[] {
  if (operations.length === 0) return [beforeBoard];
  assertMonotonicSequence(beforeBoard, ctx);
  validateInvariants(beforeBoard);
  const states: BoardDocument[] = new Array<BoardDocument>(operations.length + 1);
  states[0] = beforeBoard;
  const touched: TouchedParents = { checkedElements: new Set<ID>(), reparented: false };
  let current = beforeBoard;
  for (let i = 0; i < operations.length; i++) {
    const scope = createCopyOnWriteScope(current);
    touched.checkedElements.clear();
    touched.reparented = false;
    applyOperation(scope, operations[i]!, ctx, touched);
    if (touched.checkedElements.size > 0) {
      validateTouchedInvariants(scope.board, touched);
    }
    scope.board.boardRevision = ctx.acceptedBoardSequence;
    scope.board.updatedAt = ctx.acceptedAt;
    current = scope.board;
    states[i + 1] = current;
  }
  return states;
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
  assertMonotonicSequence(board, ctx);
  const scope = createCopyOnWriteScope(board);
  for (let i = 0; i < operations.length; i++) {
    applyOperation(scope, operations[i]!, ctx);
  }
  validateInvariants(scope.board);
  scope.board.boardRevision = ctx.acceptedBoardSequence;
  scope.board.updatedAt = ctx.acceptedAt;
  return { board: scope.board };
}
