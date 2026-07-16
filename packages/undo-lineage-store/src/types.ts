import type { ID } from "@societas/board-schema";

export type UndoLineageState = "active" | "undone" | "redone";

export interface UndoLineageRecord {
  originalTransactionId: ID;
  state: UndoLineageState;
  undoTransactionId?: ID;
  redoTransactionId?: ID;
}

export interface RegisterOriginalInput {
  originalTransactionId: ID;
}

export interface RecordUndoInput {
  originalTransactionId: ID;
  undoTransactionId: ID;
}

export interface RecordRedoInput {
  originalTransactionId: ID;
  redoTransactionId: ID;
}

export interface UndoLineageStore {
  registerOriginal(input: unknown): Promise<UndoLineageRecord>;
  recordUndo(input: unknown): Promise<UndoLineageRecord>;
  recordRedo(input: unknown): Promise<UndoLineageRecord>;
  getLineage(originalTransactionId: ID): Promise<UndoLineageRecord | undefined>;
  isUndone(originalTransactionId: ID): Promise<boolean>;
}
