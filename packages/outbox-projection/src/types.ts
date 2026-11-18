import type { BoardTransaction } from "@canvas/board-schema";
import type { BuildBoardReadModelOptions, BoardReadModel } from "@canvas/board-read-model";
import type { OutboxEvent } from "@canvas/persistence-ports";

export const BOARD_TRANSACTION_ACCEPTED = "board.transaction.accepted";

export interface ProjectBoardReadModelOptions {
  readModelOptions?: BuildBoardReadModelOptions;
}

export interface OutboxProjectionResult {
  readModel: BoardReadModel;
  projectedEventIds: string[];
  transactions: BoardTransaction[];
}

export type { OutboxEvent, BoardReadModel };
