import type { BoardOperation, ID, Precondition } from "@societas/board-schema";

export type ConflictKind =
  | "base_sequence_drift"
  | "element_revision_drift"
  | "target_deleted"
  | "precondition_mismatch";

export interface ProposedOperationInput {
  operation: BoardOperation;
  preconditions: readonly Precondition[];
}

export interface CurrentPreconditionState {
  entityType: "artifact" | "context" | "designSystem";
  entityId: ID;
  revisionId?: ID;
  contentHash?: string;
}

export interface ClassifierInput {
  baseSnapshotId: ID;
  baseBoardSequence: number;
  currentBoardSequence: number;
  proposedOperations: readonly ProposedOperationInput[];
  currentPreconditionStates: readonly CurrentPreconditionState[];
}

export interface BoardStateView {
  elementRevision(id: ID): number | undefined;
}

export interface Conflict {
  kind: ConflictKind;
  operationId: ID;
  elementId?: ID;
  detail: Record<string, unknown>;
}

export interface ConflictReport {
  conflicts: Conflict[];
}
