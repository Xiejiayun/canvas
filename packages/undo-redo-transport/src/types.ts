import type { BoardTransaction } from "@societas/board-schema";
import type { BoardCommandConflict } from "@societas/board-service";
import type {
  RunUndoRedoDeps,
  UndoRedoLineageInput,
  UndoRedoLineageServicePorts,
} from "@societas/undo-redo-lineage-service";

export interface UndoRedoTransportRequest {
  method: string;
  path: string;
  body: unknown;
}

export interface DecodedUndoRedoRequest {
  kind: "undo" | "redo";
  boardId: string;
  input: UndoRedoLineageInput;
}

export interface UndoRedoTransportPorts {
  facadePorts: UndoRedoLineageServicePorts;
  undoDeps: RunUndoRedoDeps;
  redoDeps: RunUndoRedoDeps;
}

export interface FacadeRejectionBody {
  code: string;
  message: string;
  path?: string;
  detail?: Record<string, unknown>;
}

export interface AcceptedUndoRedoResponse {
  statusCode: 200;
  body: { transaction: BoardTransaction };
}

export interface ConflictedUndoRedoResponse {
  statusCode: 409;
  body: { rejection: BoardCommandConflict };
}

export interface InvalidUndoRedoRequestResponse {
  statusCode: 400;
  body: { rejection: FacadeRejectionBody };
}

export interface RejectedUndoRedoResponse {
  statusCode: 422;
  body: { rejection: FacadeRejectionBody };
}

export type UndoRedoTransportResponse =
  | AcceptedUndoRedoResponse
  | ConflictedUndoRedoResponse
  | InvalidUndoRedoRequestResponse
  | RejectedUndoRedoResponse;
