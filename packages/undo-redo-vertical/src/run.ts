import { prepareRedo } from "@societas/redo-service";
import { prepareUndo } from "@societas/undo-service";

import type {
  RedoVerticalPorts,
  UndoRedoResult,
  UndoVerticalPorts,
} from "./types.js";

export async function runUndo(
  input: unknown,
  ports: UndoVerticalPorts,
): Promise<UndoRedoResult> {
  const preparation = await prepareUndo(input, ports.undoContext);
  const result = await ports.boardService.applyCommand(
    preparation.command,
    ports.applyContext,
  );
  if (result.status === "conflict") {
    return {
      status: "conflict",
      targetTransactionId: preparation.targetTransactionId,
      rejection: result.rejection,
    };
  }
  const lineage = await ports.lineageStore.recordUndo({
    originalTransactionId: preparation.targetTransactionId,
    undoTransactionId: result.transaction.transactionId,
  });
  return {
    status: "accepted",
    targetTransactionId: preparation.targetTransactionId,
    transaction: result.transaction,
    lineage,
  };
}

export async function runRedo(
  input: unknown,
  ports: RedoVerticalPorts,
): Promise<UndoRedoResult> {
  const preparation = await prepareRedo(input, ports.redoContext);
  const result = await ports.boardService.applyCommand(
    preparation.command,
    ports.applyContext,
  );
  if (result.status === "conflict") {
    return {
      status: "conflict",
      targetTransactionId: preparation.targetTransactionId,
      rejection: result.rejection,
    };
  }
  const lineage = await ports.lineageStore.recordRedo({
    originalTransactionId: preparation.targetTransactionId,
    redoTransactionId: result.transaction.transactionId,
  });
  return {
    status: "accepted",
    targetTransactionId: preparation.targetTransactionId,
    transaction: result.transaction,
    lineage,
  };
}
