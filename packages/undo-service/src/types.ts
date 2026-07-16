import type {
  BoardCommand,
  BoardDocument,
  BoardTransaction,
  ID,
  ISODateTime,
} from "@societas/board-schema";

export interface PrepareUndoInput {
  targetTransactionId: ID;
  idempotencyKey: string;
  baseBoardSequence: number;
}

export interface UndoTransactionLookup {
  getBoardTransaction(transactionId: ID): Promise<BoardTransaction | undefined>;
}

export interface UndoBoardView {
  getCurrentBoard(boardId: ID): Promise<BoardDocument | undefined>;
  getBoardAtSequence(
    boardId: ID,
    boardSequence: number,
  ): Promise<BoardDocument | undefined>;
}

export interface PrepareUndoContext {
  transactions: UndoTransactionLookup;
  boardView: UndoBoardView;
  actorId: ID;
  commandId: ID;
  clientTimestamp: ISODateTime;
}

export interface UndoPreparation {
  source: "undo";
  targetTransactionId: ID;
  command: BoardCommand;
}
