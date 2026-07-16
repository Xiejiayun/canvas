import type {
  BoardDocument,
  BoardTransaction,
  ID,
  ISODateTime,
} from "@societas/board-schema";
import type {
  ApplyCommandContext,
  BoardService,
} from "@societas/board-service";
import type { OutboxEvent } from "@societas/persistence-ports";
import type { UndoLineageStore } from "@societas/undo-lineage-store";
import type { UndoRedoResult } from "@societas/undo-redo-vertical";

/**
 * Board snapshots keyed by accepted sequence. The persistence port only
 * exposes the latest snapshot, so historical board reconstruction for undo's
 * reverse-patch stays a caller-owned capability rather than being re-derived
 * inside this facade.
 */
export interface HistoricalBoardView {
  getBoardAtSequence(
    boardId: ID,
    boardSequence: number,
  ): Promise<BoardDocument | undefined>;
}

export interface UndoRedoLineageSourcePort {
  getLatestBoardSnapshot(boardId: ID): Promise<
    { boardId: ID; document: BoardDocument } | undefined
  >;
  getBoardTransaction(transactionId: ID): Promise<BoardTransaction | undefined>;
  listPendingOutboxEvents(afterSequence?: number): Promise<OutboxEvent[]>;
}

export interface UndoRedoLineageServicePorts {
  boardService: Pick<BoardService, "applyCommand">;
  port: UndoRedoLineageSourcePort;
  history: HistoricalBoardView;
  actorId: ID;
  clientTimestamp: ISODateTime;
}

export interface UndoRedoLineageInput {
  targetTransactionId: ID;
  idempotencyKey: string;
  baseBoardSequence: number;
}

export interface RunUndoRedoDeps {
  applyContext: ApplyCommandContext;
  commandId: ID;
}

export interface ReplayedLineage {
  store: UndoLineageStore;
  projectedEventIds: ID[];
}

export type { UndoRedoResult, UndoLineageStore, OutboxEvent };
