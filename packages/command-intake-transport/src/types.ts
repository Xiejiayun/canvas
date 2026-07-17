import type {
  BoardCommand,
  BoardTransaction,
  ID,
  ISODateTime,
} from "@societas/board-schema";
import type {
  ApplyCommandContext,
  BoardCommandConflict,
  BoardService,
} from "@societas/board-service";

export interface BoardCommandTransportRequest {
  method: string;
  path: string;
  body: unknown;
}

export interface BoardCommandTransportDeps {
  commandId: ID;
  clientTimestamp: ISODateTime;
  applyContext: ApplyCommandContext;
}

export interface BoardCommandTransportPorts {
  boardService: Pick<BoardService, "applyCommand">;
  depsFor(command: BoardCommand): BoardCommandTransportDeps;
}

export interface TransportRejectionBody {
  code: string;
  message: string;
  detail?: Record<string, unknown>;
}

export interface AcceptedBoardCommandResponse {
  statusCode: 200;
  body: { transaction: BoardTransaction };
}

export interface ConflictedBoardCommandResponse {
  statusCode: 409;
  body: { rejection: BoardCommandConflict };
}

export interface InvalidBoardCommandResponse {
  statusCode: 400 | 422;
  body: { rejection: TransportRejectionBody };
}

export type BoardCommandTransportResponse =
  | AcceptedBoardCommandResponse
  | ConflictedBoardCommandResponse
  | InvalidBoardCommandResponse;
