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

export interface BoardInteractionPorts {
  boardService: Pick<BoardService, "applyCommand">;
  applyContext: ApplyCommandContext;
  readModelOptions?: BuildBoardReadModelOptions;
}

export interface AcceptedBoardInteraction {
  status: "accepted";
  transaction: BoardTransaction;
  readModel: {
    boardRevision: number;
    document: BoardDocument;
  };
}

export interface ConflictedBoardInteraction {
  status: "conflict";
  rejection: BoardCommandConflict;
}

export type BoardInteractionResult =
  | AcceptedBoardInteraction
  | ConflictedBoardInteraction;
