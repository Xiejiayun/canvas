import type { BoardTransaction } from "@societas/board-schema";
import type {
  ApplyCommandContext,
  BoardCommandConflict,
  BoardService,
} from "@societas/board-service";
import type { PrepareRedoContext } from "@societas/redo-service";
import type {
  UndoLineageRecord,
  UndoLineageStore,
} from "@societas/undo-lineage-store";
import type { PrepareUndoContext } from "@societas/undo-service";

export interface UndoRedoVerticalPorts {
  boardService: Pick<BoardService, "applyCommand">;
  applyContext: ApplyCommandContext;
  lineageStore: UndoLineageStore;
}

export interface UndoVerticalPorts extends UndoRedoVerticalPorts {
  undoContext: PrepareUndoContext;
}

export interface RedoVerticalPorts extends UndoRedoVerticalPorts {
  redoContext: PrepareRedoContext;
}

export interface AppliedUndoRedo {
  status: "accepted";
  targetTransactionId: string;
  transaction: BoardTransaction;
  lineage: UndoLineageRecord;
}

export interface ConflictedUndoRedo {
  status: "conflict";
  targetTransactionId: string;
  rejection: BoardCommandConflict;
}

export type UndoRedoResult = AppliedUndoRedo | ConflictedUndoRedo;
