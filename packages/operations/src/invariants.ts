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
  for (const [elementId, revision] of Object.entries(board.deletedElementRevisions ?? {})) {
    if (Object.hasOwn(elements, elementId) || !Number.isSafeInteger(revision) || revision < 2) {
      reject("invariant_violation", "deleted element revisions must be valid and absent from live elements", { elementId });
    }
  }

  // 1. Every ordered child ID exists and appears exactly once across all orders.
  const seen = new Set<ID>();
  for (const [parentKey, order] of Object.entries(orderByParent)) {
    for (const childId of order) {
      if (elements[childId] === undefined) {
        reject("invariant_violation", "order references missing element", {
          parentKey,
          childId,
        });
      }
      if (seen.has(childId)) {
        reject("invariant_violation", "element appears in more than one order", {
          childId,
        });
      }
      seen.add(childId);
    }
  }

  // 2. Every element appears exactly once in some parent order, and parentId
  //    matches the order it lives in. Only container types own children.
  for (const el of Object.values(elements)) {
    if (!seen.has(el.id)) {
      reject("invariant_violation", "element missing from any parent order", {
        elementId: el.id,
      });
    }
    const parentKey: string = el.parentId ?? ROOT_PARENT;
    const order = orderByParent[parentKey];
    if (order === undefined || !order.includes(el.id)) {
      reject("invariant_violation", "parentId does not match orderByParent", {
        elementId: el.id,
        parentKey,
      });
    }
    if (el.parentId !== undefined) {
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

  // 3. No non-root order key may reference an element that is itself a container
  //    child forming a cycle. Walk parent chain to root; a revisit is a cycle.
  for (const el of Object.values(elements)) {
    let cursor: ID | undefined = el.parentId;
    const path = new Set<ID>([el.id]);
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
