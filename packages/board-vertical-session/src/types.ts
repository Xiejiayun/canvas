import type {
  BuildBoardReadModelOptions,
} from "@societas/board-read-model";
import type {
  BoardDocument,
  BoardTransaction,
} from "@societas/board-schema";
import type {
  ApplyCommandContext,
  BoardCommandConflict,
  BoardService,
} from "@societas/board-service";

export interface BoardSessionPorts {
  boardService: Pick<BoardService, "applyCommand">;
  applyContextAt(index: number): ApplyCommandContext;
  readModelOptions?: BuildBoardReadModelOptions;
}

export interface BoardSessionReadModel {
  boardRevision: number;
  document: BoardDocument;
}

export interface CompletedBoardSession {
  status: "completed";
  transactions: BoardTransaction[];
  readModel: BoardSessionReadModel;
}

export interface ConflictedBoardSession {
  status: "conflict";
  appliedCount: number;
  rejection: BoardCommandConflict;
}

export type BoardSessionResult =
  | CompletedBoardSession
  | ConflictedBoardSession;
