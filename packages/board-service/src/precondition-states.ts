import type { ID, Precondition } from "@societas/board-schema";
import { reject } from "@societas/operations";

export interface TrustedPreconditionState {
  entityType: "artifact" | "context" | "designSystem";
  entityId: ID;
  revisionId?: ID;
  contentHash?: string;
}

function stateKey(
  entityType: TrustedPreconditionState["entityType"],
  entityId: ID,
): string {
  return `${entityType}:${entityId}`;
}

export function evaluateTrustedPreconditionStates(
  preconditions: readonly Precondition[],
  states: readonly TrustedPreconditionState[],
): void {
  const current = new Map<string, TrustedPreconditionState>();
  for (const state of states) {
    const key = stateKey(state.entityType, state.entityId);
    if (current.has(key)) {
      reject("invalid_dependency", "trusted precondition state must be unique", {
        entityType: state.entityType,
        entityId: state.entityId,
      });
    }
    current.set(key, state);
  }

  for (const precondition of preconditions) {
    if (
      precondition.entityType !== "artifact" &&
      precondition.entityType !== "context" &&
      precondition.entityType !== "designSystem"
    ) {
      continue;
    }
    const state = current.get(
      stateKey(precondition.entityType, precondition.entityId),
    );
    if (
      (precondition.expectedRevisionId !== undefined &&
        precondition.expectedRevisionId !== state?.revisionId) ||
      (precondition.expectedContentHash !== undefined &&
        precondition.expectedContentHash !== state?.contentHash)
    ) {
      reject("precondition_failed", "stale immutable reference precondition", {
        entityType: precondition.entityType,
        entityId: precondition.entityId,
        ...(precondition.expectedRevisionId === undefined
          ? {}
          : {
              expectedRevisionId: precondition.expectedRevisionId,
              actualRevisionId: state?.revisionId ?? null,
            }),
        ...(precondition.expectedContentHash === undefined
          ? {}
          : {
              expectedContentHash: precondition.expectedContentHash,
              actualContentHash: state?.contentHash ?? null,
            }),
      });
    }
  }
}
