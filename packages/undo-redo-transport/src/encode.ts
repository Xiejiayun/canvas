import type { UndoRedoResult } from "@societas/undo-redo-lineage-service";

import { UndoRedoTransportRejected } from "./errors.js";
import type {
  FacadeRejectionBody,
  InvalidUndoRedoRequestResponse,
  RejectedUndoRedoResponse,
  UndoRedoTransportResponse,
} from "./types.js";

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function encodeUndoRedoResult(
  result: UndoRedoResult,
): UndoRedoTransportResponse {
  if (result.status === "accepted") {
    return {
      statusCode: 200,
      body: { transaction: clone(result.transaction) },
    };
  }
  return {
    statusCode: 409,
    body: { rejection: clone(result.rejection) },
  };
}

export function encodeUndoRedoTransportError(
  error: UndoRedoTransportRejected,
): InvalidUndoRedoRequestResponse {
  const rejection = error.rejection;
  return {
    statusCode: 400,
    body: {
      rejection: {
        code: rejection.code,
        message: rejection.message,
        detail: { path: rejection.path, ...(rejection.detail ?? {}) },
      },
    },
  };
}

export function encodeFacadeRejection(
  rejection: FacadeRejectionBody,
): RejectedUndoRedoResponse {
  return {
    statusCode: 422,
    body: { rejection: clone(rejection) },
  };
}
