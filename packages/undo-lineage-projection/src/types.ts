import type { ID } from "@societas/board-schema";
import type { OutboxEvent } from "@societas/persistence-ports";
import type { UndoLineageStore } from "@societas/undo-lineage-store";

export const BOARD_TRANSACTION_ACCEPTED = "board.transaction.accepted";

export interface ProjectUndoLineageOptions {
  store?: UndoLineageStore;
}

export interface UndoLineageProjectionResult {
  store: UndoLineageStore;
  projectedEventIds: ID[];
}

export type { OutboxEvent, UndoLineageStore };
