// Whole-document structural invariant check (DESIGN.md §7.1.1). Run against the
// simulated FINAL state before commit; any violation rejects the whole command.

import {
  type BoardDocument,
  type ID,
  ROOT_PARENT,
  isContainerType,
} from "@societas/board-schema";
import { reject } from "./errors.js";

export function validateInvariants(board: BoardDocument): void {
  const { elements, orderByParent } = board;
  const deletedRevisions = board.deletedElementRevisions;
  if (deletedRevisions !== undefined) {
    for (const elementId in deletedRevisions) {
      if (!Object.hasOwn(deletedRevisions, elementId)) continue;
      const revision = deletedRevisions[elementId];
      if (Object.hasOwn(elements, elementId) || !Number.isSafeInteger(revision) || revision! < 2) {
        reject("invariant_violation", "deleted element revisions must be valid and absent from live elements", { elementId });
      }
    }
  }

  // 1. Every ordered child ID exists and appears exactly once across all orders.
  //    Map each ordered child ID -> its owning parentKey for O(1) lookup in step 2.
  const orderedParentById = new Map<ID, string>();
  for (const parentKey in orderByParent) {
    if (!Object.hasOwn(orderByParent, parentKey)) continue;
    const order = orderByParent[parentKey]!;
    for (let i = 0; i < order.length; i++) {
      const childId = order[i]!;
      if (elements[childId] === undefined) {
        reject("invariant_violation", "order references missing element", {
          parentKey,
          childId,
        });
      }
      if (orderedParentById.has(childId)) {
        reject("invariant_violation", "element appears in more than one order", {
          childId,
        });
      }
      orderedParentById.set(childId, parentKey);
    }
  }

  // 2. Every element appears exactly once in some parent order, and parentId
  //    matches the order it lives in. Only container types own children.
  // 3. No non-root order key may reference an element that is itself a container
  //    child forming a cycle.
  let hasNestedElements = false;
  for (const elementId in elements) {
    if (!Object.hasOwn(elements, elementId)) continue;
    const el = elements[elementId]!;
    const orderedParent = orderedParentById.get(el.id);
    if (orderedParent === undefined) {
      reject("invariant_violation", "element missing from any parent order", {
        elementId: el.id,
      });
    }
    const parentKey: string = el.parentId ?? ROOT_PARENT;
    if (orderedParent !== parentKey) {
      reject("invariant_violation", "parentId does not match orderByParent", {
        elementId: el.id,
        parentKey,
      });
    }
    if (el.parentId !== undefined) {
      hasNestedElements = true;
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
    }
  }

  if (!hasNestedElements) return;

  const verified = new Set<ID>();
  for (const elementId in elements) {
    if (!Object.hasOwn(elements, elementId)) continue;
    const el = elements[elementId]!;
    if (el.parentId === undefined) {
      verified.add(el.id);
      continue;
    }
    if (verified.has(el.id)) continue;
    const path = new Set<ID>([el.id]);
    let cursor: ID | undefined = el.parentId;
    while (cursor !== undefined) {
      if (verified.has(cursor)) break;
      if (path.has(cursor)) {
        reject("invariant_violation", "parent cycle detected", {
          elementId: el.id,
          cycleAt: cursor,
        });
      }
      path.add(cursor);
      cursor = elements[cursor]?.parentId;
    }
    for (const id of path) verified.add(id);
  }
}
