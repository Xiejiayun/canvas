import type { ID, Precondition } from "@societas/board-schema";

import { rejectConflictClassifier } from "./errors.js";
import type {
  BoardStateView,
  ClassifierInput,
  Conflict,
  ConflictReport,
  CurrentPreconditionState,
} from "./types.js";
import { parseClassifierInput } from "./validators.js";

interface SortableConflict {
  conflict: Conflict;
  entityKey: string;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function currentElementRevision(board: BoardStateView, elementId: ID): number | undefined {
  const revision = board.elementRevision(elementId);
  if (
    revision !== undefined &&
    (!Number.isSafeInteger(revision) || revision < 0)
  ) {
    rejectConflictClassifier(
      "invalid_value",
      "elementRevision must return a safe integer >= 0 or undefined",
      `board.elementRevision(${elementId})`,
    );
  }
  return revision;
}

function currentStateKey(state: CurrentPreconditionState): string {
  return `${state.entityType}:${state.entityId}`;
}

function nonElementMismatch(
  precondition: Precondition,
  current: CurrentPreconditionState | undefined,
): boolean {
  return (
    (precondition.expectedRevisionId !== undefined &&
      precondition.expectedRevisionId !== current?.revisionId) ||
    (precondition.expectedContentHash !== undefined &&
      precondition.expectedContentHash !== current?.contentHash)
  );
}

function nonElementDetail(
  precondition: Precondition,
  current: CurrentPreconditionState | undefined,
): Record<string, unknown> {
  const detail: Record<string, unknown> = {
    entityType: precondition.entityType,
    entityId: precondition.entityId,
  };
  if (precondition.expectedRevisionId !== undefined) {
    detail["expectedRevisionId"] = precondition.expectedRevisionId;
    detail["actualRevisionId"] = current?.revisionId ?? null;
  }
  if (precondition.expectedContentHash !== undefined) {
    detail["expectedContentHash"] = precondition.expectedContentHash;
    detail["actualContentHash"] = current?.contentHash ?? null;
  }
  return detail;
}

export function classifyConflicts(
  input: unknown,
  board: BoardStateView,
): ConflictReport {
  const parsed: ClassifierInput = parseClassifierInput(input);
  if (
    typeof board !== "object" ||
    board === null ||
    typeof board.elementRevision !== "function"
  ) {
    rejectConflictClassifier(
      "invalid_type",
      "must provide elementRevision(id)",
      "board",
    );
  }

  const currentStates = new Map(
    parsed.currentPreconditionStates.map((state) => [currentStateKey(state), state]),
  );
  const conflicts: SortableConflict[] = [];

  for (const proposed of parsed.proposedOperations) {
    const operationId = proposed.operation.operationId;
    if (parsed.baseBoardSequence < parsed.currentBoardSequence) {
      conflicts.push({
        conflict: {
          kind: "base_sequence_drift",
          operationId,
          detail: {
            baseSnapshotId: parsed.baseSnapshotId,
            expectedBoardSequence: parsed.baseBoardSequence,
            actualBoardSequence: parsed.currentBoardSequence,
          },
        },
        entityKey: "",
      });
    }

    for (const precondition of proposed.preconditions) {
      if (precondition.entityType === "element") {
        const elementId = precondition.entityId;
        const actualRevision = currentElementRevision(board, elementId);
        if (actualRevision === undefined) {
          conflicts.push({
            conflict: {
              kind: "target_deleted",
              operationId,
              elementId,
              detail: {
                expectedRevision: precondition.expectedRevision,
                actualRevision: null,
              },
            },
            entityKey: elementId,
          });
        } else if (actualRevision !== precondition.expectedRevision) {
          conflicts.push({
            conflict: {
              kind: "element_revision_drift",
              operationId,
              elementId,
              detail: {
                expectedRevision: precondition.expectedRevision,
                actualRevision,
              },
            },
            entityKey: elementId,
          });
        }
        continue;
      }
      if (precondition.entityType === "board") continue;

      const key = `${precondition.entityType}:${precondition.entityId}`;
      const current = currentStates.get(key);
      if (nonElementMismatch(precondition, current)) {
        conflicts.push({
          conflict: {
            kind: "precondition_mismatch",
            operationId,
            detail: nonElementDetail(precondition, current),
          },
          entityKey: key,
        });
      }
    }
  }

  conflicts.sort((left, right) => {
    const operationOrder = compareText(
      left.conflict.operationId,
      right.conflict.operationId,
    );
    if (operationOrder !== 0) return operationOrder;
    const kindOrder = compareText(left.conflict.kind, right.conflict.kind);
    if (kindOrder !== 0) return kindOrder;
    return compareText(left.entityKey, right.entityKey);
  });

  return { conflicts: conflicts.map(({ conflict }) => conflict) };
}
