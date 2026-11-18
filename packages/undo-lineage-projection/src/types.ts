import type { ID } from "@canvas/board-schema";
import type { OutboxEvent } from "@canvas/persistence-ports";
import type { UndoLineageStore } from "@canvas/undo-lineage-store";

export const BOARD_TRANSACTION_ACCEPTED = "board.transaction.accepted";

export interface ProjectUndoLineageOptions {
  store?: UndoLineageStore;
}

export interface UndoLineageProjectionResult {
  store: UndoLineageStore;
  projectedEventIds: ID[];
}

export type { OutboxEvent, UndoLineageStore };
