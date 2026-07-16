import type {
  ApplyCommandResult,
  BoardCommandConflict,
} from "@societas/board-service";
import type { IntakeRejection } from "./errors.js";

export interface ApiErrorEnvelope {
  httpStatus: number;
  code: string;
  message: string;
  detail?: Record<string, unknown>;
}

type ConflictResult = Extract<ApplyCommandResult, { status: "conflict" }>;

function isConflictResult(value: unknown): value is ConflictResult {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    (value as { status?: unknown }).status === "conflict"
  );
}

function isIntakeRejection(value: unknown): value is IntakeRejection {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { path?: unknown }).path === "string"
  );
}

function httpStatus(code: string): number {
  switch (code) {
    case "board_not_found":
      return 404;
    case "idempotency_key_reused":
    case "precondition_failed":
    case "invalid_dependency":
    case "invariant_violation":
    case "non_monotonic_sequence":
    case "conflicting_transaction":
    case "undo_conflict":
      return 409;
    case "invalid_bootstrap":
      return 500;
    default:
      return 400;
  }
}

export function toApiError(
  input: BoardCommandConflict | ConflictResult | IntakeRejection,
): ApiErrorEnvelope {
  const rejection = isConflictResult(input) ? input.rejection : input;
  const detail = isIntakeRejection(rejection)
    ? { path: rejection.path, ...(rejection.detail ?? {}) }
    : rejection.detail;
  return {
    httpStatus: httpStatus(rejection.code),
    code: rejection.code,
    message: rejection.message,
    ...(detail === undefined ? {} : { detail }),
  };
}
