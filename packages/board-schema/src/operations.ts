// Commands, operations, transactions (DESIGN.md §7).

import type { ID, ISODateTime } from "./primitives.js";
import type { BoardElement, RootKey } from "./elements.js";

export interface Precondition {
  entityType: "element" | "artifact" | "context" | "designSystem" | "board";
  entityId: ID;
  expectedRevision?: number;
  expectedRevisionId?: ID;
  expectedContentHash?: string;
}

export interface OperationBase {
  operationId: ID;
  schemaVersion: number;
  type: string;
}

// Distributive omit: preserves each element variant's payload instead of
// collapsing the union to common fields. Server-owned metadata
// (elementRevision, createdBy, updatedBy) is stripped from client input and
// assigned by the reducer from accepted actor context.
type DistributiveOmit<T, K extends keyof never> = T extends unknown
  ? Omit<T, K>
  : never;

export type NewElementInput = DistributiveOmit<
  BoardElement,
  "elementRevision" | "createdBy" | "updatedBy"
>;

export interface CreateElementOperation extends OperationBase {
  type: "createElement";
  element: NewElementInput;
  parentId?: ID;
  // Insertion index within the parent order; appended when omitted.
  index?: number;
}

// Type-specific field allowlist, not arbitrary JSON Patch (§7.1.1).
export interface UpdateElementFieldsOperation extends OperationBase {
  type: "updateElementFields";
  elementId: ID;
  fields: Record<string, unknown>;
}

export interface DeleteElementsOperation extends OperationBase {
  type: "deleteElements";
  elementIds: ID[];
}

/** Produced from accepted history by the trusted undo service, never a client payload. */
export interface RestoreElementsOperation extends OperationBase {
  type: "restoreElements";
  elements: Array<{
    element: BoardElement;
    expectedDeletedRevision: number;
    index: number;
  }>;
}

export interface TransformElementsOperation extends OperationBase {
  type: "transformElements";
  transforms: Array<{
    elementId: ID;
    transform: import("./primitives.js").Transform2D;
  }>;
}

export interface ReparentElementsOperation extends OperationBase {
  type: "reparentElements";
  moves: Array<{ elementId: ID; newParentId?: ID; index?: number }>;
}

export interface ReorderChildrenOperation extends OperationBase {
  type: "reorderChildren";
  parentKey: RootKey | ID;
  orderedChildIds: ID[];
}

export interface ReplaceArtifactRevisionOperation extends OperationBase {
  type: "replaceArtifactRevision";
  elementId: ID;
  artifactId: ID;
  artifactRevisionId: ID;
}

export interface SetBoardContextOperation extends OperationBase {
  type: "setBoardContext";
  contextRevisionId: ID;
  designSystemRevisionId?: ID;
}

export type BoardOperation =
  | CreateElementOperation
  | UpdateElementFieldsOperation
  | DeleteElementsOperation
  | RestoreElementsOperation
  | TransformElementsOperation
  | ReparentElementsOperation
  | ReorderChildrenOperation
  | ReplaceArtifactRevisionOperation
  | SetBoardContextOperation;

export interface BoardCommand {
  commandId: ID;
  boardId: ID;
  requestedIntent?: string;
  idempotencyKey: string;
  baseBoardRevision?: number;
  preconditions: Precondition[];
  operations: BoardOperation[];
  clientTimestamp: ISODateTime;
}

export interface ActorRef {
  actorId: ID;
  actorType: "human" | "agent";
}

export type TransactionSource =
  | "human"
  | "agent-apply"
  | "undo"
  | "redo"
  | "migration"
  | "system";

export interface BoardTransaction {
  transactionId: ID;
  boardId: ID;
  actor: ActorRef;
  source: TransactionSource;
  idempotencyKey: string;
  preconditions: Precondition[];
  operations: BoardOperation[];
  inverseOperations?: BoardOperation[];
  beforeBoardRevision: number;
  afterBoardRevision: number;
  createdArtifactRevisionIds: ID[];
  acceptedAt: ISODateTime;
  // Per-board strictly monotonic accepted-order key (batch-7 R71/R89).
  boardSequence: number;
}
