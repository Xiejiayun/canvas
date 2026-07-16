import type {
  BoardCommand,
  BoardDocument,
  BoardTransaction,
  ID,
  ISODateTime,
} from "@societas/board-schema";

export interface PrepareRedoInput {
  targetTransactionId: ID;
  idempotencyKey: string;
  baseBoardSequence: number;
}

export interface RedoTransactionLookup {
  getBoardTransaction(transactionId: ID): Promise<BoardTransaction | undefined>;
}

export interface RedoBoardView {
  getCurrentBoard(boardId: ID): Promise<BoardDocument | undefined>;
}

export interface UndoLineageView {
  isUndone(originalTransactionId: ID): Promise<boolean>;
}

export interface PrepareRedoContext {
  transactions: RedoTransactionLookup;
  boardView: RedoBoardView;
  undoLineage: UndoLineageView;
  actorId: ID;
  commandId: ID;
  clientTimestamp: ISODateTime;
}

export interface RedoPreparation {
  source: "human" | "agent-apply";
  targetTransactionId: ID;
  command: BoardCommand;
}
