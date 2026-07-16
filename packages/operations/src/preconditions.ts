// Precondition evaluation (DESIGN.md §7.1, §7.3). Element preconditions use
// monotonic elementRevision (optimistic CAS). A whole-board precondition uses the
// derived boardRevision. Unrelated concurrent edits do NOT trigger stale rejection
// (invariant §20.6) — only explicitly declared preconditions are checked.
//
// This is the headless board-precondition evaluator: it owns only element and
// board optimistic checks. artifact/context/designSystem preconditions are pinned
// against immutable revision refs by the operation service before the reducer
// runs; the reducer must NOT silently pass them here, because a caller that hands
// them to this function would wrongly believe they were validated.

import type { BoardDocument, Precondition } from "@societas/board-schema";
import { reject } from "./errors.js";

// element/board optimistic checks are keyed strictly on the monotonic revision
// number. A precondition that carries expectedRevisionId/expectedContentHash, or
// omits expectedRevision, is NOT silently treated as "no-op passed": those forms
// are for artifact/context refs, not the board reducer's CAS, and a caller that
// declared one would wrongly believe it was validated.
function assertRevisionOnly(pre: Precondition): void {
  if (pre.expectedRevisionId !== undefined || pre.expectedContentHash !== undefined) {
    reject(
      "unsupported_precondition",
      "element/board preconditions use expectedRevision only; revisionId/contentHash are not evaluable here",
      { entityType: pre.entityType, entityId: pre.entityId },
    );
  }
  if (pre.expectedRevision === undefined) {
    reject(
      "unsupported_precondition",
      "element/board precondition requires expectedRevision",
      { entityType: pre.entityType, entityId: pre.entityId },
    );
  }
}

export function evaluateBoardPreconditions(
  board: BoardDocument,
  preconditions: Precondition[],
): void {
  for (const pre of preconditions) {
    switch (pre.entityType) {
      case "element": {
        assertRevisionOnly(pre);
        const el = board.elements[pre.entityId];
        if (el === undefined) {
          reject("precondition_failed", "element does not exist", {
            entityId: pre.entityId,
          });
        }
        if (el.elementRevision !== pre.expectedRevision) {
          reject("precondition_failed", "stale element revision", {
            entityId: pre.entityId,
            expectedRevision: pre.expectedRevision,
            actualRevision: el.elementRevision,
          });
        }
        break;
      }
      case "board": {
        assertRevisionOnly(pre);
        if (board.boardRevision !== pre.expectedRevision) {
          reject("precondition_failed", "stale board revision", {
            expectedRevision: pre.expectedRevision,
            actualRevision: board.boardRevision,
          });
        }
        break;
      }
      case "artifact":
      case "context":
      case "designSystem":
        reject(
          "unsupported_precondition",
          "entity type is not evaluable by the board reducer; the operation service must pin its revision ref before reducing",
          { entityType: pre.entityType, entityId: pre.entityId },
        );
    }
  }
}
