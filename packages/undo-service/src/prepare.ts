import type {
  BoardCommand,
  BoardDocument,
  BoardTransaction,
  Precondition,
} from "@societas/board-schema";
import {
  assertInverseEligible,
  CommandRejected,
} from "@societas/operations";
import { reject } from "./errors.js";
import type {
  PrepareUndoContext,
  PrepareUndoInput,
  UndoPreparation,
} from "./types.js";
import { parsePrepareUndoInput } from "./validators.js";

function clone<T>(value: T): T {
  return structuredClone(value);
}

function requireTargetActor(
  transaction: BoardTransaction,
  actorId: string,
): void {
  if (transaction.actor.actorId !== actorId) {
    reject("undo_forbidden", "only the original transaction actor may prepare its undo", {
      targetTransactionId: transaction.transactionId,
      targetActorId: transaction.actor.actorId,
      actorId,
    });
  }
}

function requireUndoableSource(transaction: BoardTransaction): void {
  if (transaction.source !== "human" && transaction.source !== "agent-apply") {
    reject("undo_unsupported", "transaction source is not eligible for undo", {
      targetTransactionId: transaction.transactionId,
      source: transaction.source,
    });
  }
}

function requireCurrentSequence(
  input: PrepareUndoInput,
  currentBoard: BoardDocument,
): void {
  if (currentBoard.boardRevision !== input.baseBoardSequence) {
    reject("undo_conflict", "undo base board sequence is stale", {
      path: "$.baseBoardSequence",
      expected: currentBoard.boardRevision,
      received: input.baseBoardSequence,
    });
  }
}

function inverseOperations(
  beforeBoard: BoardDocument,
  transaction: BoardTransaction,
  currentBoard: BoardDocument,
) {
  try {
    return assertInverseEligible(beforeBoard, transaction, currentBoard);
  } catch (error: unknown) {
    if (!(error instanceof CommandRejected)) throw error;
    if (error.rejection.code === "unsupported_inverse") {
      reject("undo_unsupported", error.rejection.message, error.rejection.detail);
    }
    if (error.rejection.code === "undo_conflict") {
      reject("undo_conflict", error.rejection.message, error.rejection.detail);
    }
    throw error;
  }
}

function commandFor(
  input: PrepareUndoInput,
  context: PrepareUndoContext,
  transaction: BoardTransaction,
  beforeBoard: BoardDocument,
  currentBoard: BoardDocument,
): BoardCommand {
  const boardPrecondition: Precondition = {
    entityType: "board",
    entityId: transaction.boardId,
    expectedRevision: input.baseBoardSequence,
  };
  return {
    commandId: context.commandId,
    boardId: transaction.boardId,
    requestedIntent: `undo:${transaction.transactionId}`,
    idempotencyKey: input.idempotencyKey,
    baseBoardRevision: input.baseBoardSequence,
    preconditions: [boardPrecondition],
    operations: clone(
      inverseOperations(beforeBoard, transaction, currentBoard),
    ),
    clientTimestamp: context.clientTimestamp,
  };
}

export async function prepareUndo(
  rawInput: unknown,
  context: PrepareUndoContext,
): Promise<UndoPreparation> {
  const input = parsePrepareUndoInput(rawInput);
  const transaction = await context.transactions.getBoardTransaction(
    input.targetTransactionId,
  );
  if (transaction === undefined) {
    reject("undo_target_not_found", "target transaction does not exist", {
      path: "$.targetTransactionId",
      targetTransactionId: input.targetTransactionId,
    });
  }
  requireTargetActor(transaction, context.actorId);
  requireUndoableSource(transaction);
  const [beforeBoard, currentBoard] = await Promise.all([
    context.boardView.getBoardAtSequence(
      transaction.boardId,
      transaction.beforeBoardRevision,
    ),
    context.boardView.getCurrentBoard(transaction.boardId),
  ]);
  if (beforeBoard === undefined || currentBoard === undefined) {
    reject("undo_board_view_unavailable", "undo requires historical and current board views", {
      targetTransactionId: transaction.transactionId,
      boardId: transaction.boardId,
      beforeBoardAvailable: beforeBoard !== undefined,
      currentBoardAvailable: currentBoard !== undefined,
    });
  }
  requireCurrentSequence(input, currentBoard);
  return {
    source: "undo",
    targetTransactionId: transaction.transactionId,
    command: commandFor(input, context, transaction, beforeBoard, currentBoard),
  };
}
