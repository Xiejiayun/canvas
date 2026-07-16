import type {
  BoardCommand,
  BoardDocument,
  BoardTransaction,
  Precondition,
} from "@societas/board-schema";
import { reject } from "./errors.js";
import type {
  PrepareRedoContext,
  PrepareRedoInput,
  RedoPreparation,
} from "./types.js";
import { parsePrepareRedoInput } from "./validators.js";

function clone<T>(value: T): T {
  return structuredClone(value);
}

function requireSupportedTarget(transaction: BoardTransaction): void {
  if (transaction.source !== "human" && transaction.source !== "agent-apply") {
    reject("redo_target_not_supported", "redo target must be an original human or agent transaction", {
      targetTransactionId: transaction.transactionId,
      source: transaction.source,
    });
  }
}

function requireTargetActor(
  transaction: BoardTransaction,
  actorId: string,
): void {
  if (transaction.actor.actorId !== actorId) {
    reject("redo_forbidden", "only the original transaction actor may prepare its redo", {
      targetTransactionId: transaction.transactionId,
      targetActorId: transaction.actor.actorId,
      actorId,
    });
  }
}

function requireCurrentBoard(
  input: PrepareRedoInput,
  transaction: BoardTransaction,
  currentBoard: BoardDocument | undefined,
): BoardDocument {
  if (currentBoard === undefined) {
    reject("redo_conflict", "current board view is unavailable", {
      boardId: transaction.boardId,
    });
  }
  if (
    currentBoard.id !== transaction.boardId ||
    currentBoard.boardRevision !== input.baseBoardSequence
  ) {
    reject("redo_conflict", "redo base board sequence or board identity is stale", {
      path: "$.baseBoardSequence",
      targetBoardId: transaction.boardId,
      currentBoardId: currentBoard.id,
      expected: currentBoard.boardRevision,
      received: input.baseBoardSequence,
    });
  }
  return currentBoard;
}

function commandFor(
  input: PrepareRedoInput,
  context: PrepareRedoContext,
  transaction: BoardTransaction,
): BoardCommand {
  const boardPrecondition: Precondition = {
    entityType: "board",
    entityId: transaction.boardId,
    expectedRevision: input.baseBoardSequence,
  };
  return {
    commandId: context.commandId,
    boardId: transaction.boardId,
    requestedIntent: `redo:${transaction.transactionId}`,
    idempotencyKey: input.idempotencyKey,
    baseBoardRevision: input.baseBoardSequence,
    preconditions: [boardPrecondition],
    operations: clone(transaction.operations),
    clientTimestamp: context.clientTimestamp,
  };
}

export async function prepareRedo(
  rawInput: unknown,
  context: PrepareRedoContext,
): Promise<RedoPreparation> {
  const input = parsePrepareRedoInput(rawInput);
  const transaction = await context.transactions.getBoardTransaction(
    input.targetTransactionId,
  );
  if (transaction === undefined) {
    reject("redo_target_not_found", "target transaction does not exist", {
      path: "$.targetTransactionId",
      targetTransactionId: input.targetTransactionId,
    });
  }
  requireSupportedTarget(transaction);
  requireTargetActor(transaction, context.actorId);
  if (!(await context.undoLineage.isUndone(transaction.transactionId))) {
    reject("redo_not_undone", "target transaction is not currently undone", {
      targetTransactionId: transaction.transactionId,
    });
  }
  const currentBoard = await context.boardView.getCurrentBoard(transaction.boardId);
  requireCurrentBoard(input, transaction, currentBoard);
  return {
    source: transaction.actor.actorType === "agent" ? "agent-apply" : "human",
    targetTransactionId: transaction.transactionId,
    command: commandFor(input, context, transaction),
  };
}
