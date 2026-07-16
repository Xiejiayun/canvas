import type { ApplyCommandResult } from "@societas/board-service";
import { IntakeRejected } from "@societas/command-intake";

import { CommandTransportRejected } from "./errors.js";
import type {
  BoardCommandTransportResponse,
  InvalidBoardCommandResponse,
} from "./types.js";

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function encodeApplyCommandResult(
  result: ApplyCommandResult,
): BoardCommandTransportResponse {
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

export function encodeCommandTransportError(
  error: CommandTransportRejected | IntakeRejected,
): InvalidBoardCommandResponse {
  if (error instanceof CommandTransportRejected) {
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
  const rejection = error.rejection;
  return {
    statusCode: 422,
    body: {
      rejection: {
        code: rejection.code,
        message: rejection.message,
        detail: { path: rejection.path, ...(rejection.detail ?? {}) },
      },
    },
  };
}
