import type { UndoRedoLineageInput } from "@societas/undo-redo-lineage-service";

import { rejectUndoRedoTransport } from "./errors.js";
import type { DecodedUndoRedoRequest } from "./types.js";

const REQUEST_KEYS = new Set(["method", "path", "body"]);
const REQUIRED_REQUEST_KEYS = ["method", "path", "body"] as const;
const BODY_KEYS = new Set([
  "targetTransactionId",
  "idempotencyKey",
  "baseBoardSequence",
]);
const REQUIRED_BODY_KEYS = [
  "targetTransactionId",
  "idempotencyKey",
  "baseBoardSequence",
] as const;
const UNDO_REDO_PATH = /^\/api\/boards\/([^/]+)\/(undo|redo)$/;

type RecordValue = Record<string, unknown>;

function objectAt(value: unknown, path: string, name: string): RecordValue {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    rejectUndoRedoTransport(`${name} must be an object`, path);
  }
  return value as RecordValue;
}

function requireNonEmptyString(
  value: RecordValue,
  field: "targetTransactionId" | "idempotencyKey",
): string {
  const candidate = value[field];
  if (typeof candidate !== "string" || candidate.length === 0) {
    rejectUndoRedoTransport(
      `${field} must be a non-empty string`,
      `$.body.${field}`,
    );
  }
  return candidate;
}

function decodeBody(raw: unknown): UndoRedoLineageInput {
  const body = objectAt(raw, "$.body", "body");
  for (const key of REQUIRED_BODY_KEYS) {
    if (!(key in body)) {
      rejectUndoRedoTransport("field is required", `$.body.${key}`);
    }
  }
  for (const key of Object.keys(body)) {
    if (!BODY_KEYS.has(key)) {
      rejectUndoRedoTransport(
        "field is not part of the undo/redo body",
        `$.body.${key}`,
      );
    }
  }
  const baseBoardSequence = body["baseBoardSequence"];
  if (
    typeof baseBoardSequence !== "number" ||
    !Number.isSafeInteger(baseBoardSequence) ||
    baseBoardSequence < 0
  ) {
    rejectUndoRedoTransport(
      "baseBoardSequence must be a safe integer >= 0",
      "$.body.baseBoardSequence",
    );
  }
  return {
    targetTransactionId: requireNonEmptyString(body, "targetTransactionId"),
    idempotencyKey: requireNonEmptyString(body, "idempotencyKey"),
    baseBoardSequence,
  };
}

export function decodeUndoRedoRequest(raw: unknown): DecodedUndoRedoRequest {
  const request = objectAt(raw, "$", "request envelope");
  for (const key of REQUIRED_REQUEST_KEYS) {
    if (!(key in request)) {
      rejectUndoRedoTransport("field is required", `$.${key}`);
    }
  }
  for (const key of Object.keys(request)) {
    if (!REQUEST_KEYS.has(key)) {
      rejectUndoRedoTransport(
        "field is not part of the request envelope",
        `$.${key}`,
      );
    }
  }
  if (request["method"] !== "POST") {
    rejectUndoRedoTransport("method must be POST", "$.method");
  }
  if (typeof request["path"] !== "string") {
    rejectUndoRedoTransport("path must be a string", "$.path");
  }
  const match = UNDO_REDO_PATH.exec(request["path"]);
  if (match === null) {
    rejectUndoRedoTransport(
      "path must match /api/boards/{boardId}/undo or /api/boards/{boardId}/redo",
      "$.path",
    );
  }
  const boardId = match[1];
  const kind = match[2];
  if (boardId === undefined || boardId.length === 0) {
    rejectUndoRedoTransport("path boardId must be non-empty", "$.path");
  }
  if (kind !== "undo" && kind !== "redo") {
    throw new Error("unreachable undo/redo route kind");
  }
  return { kind, boardId, input: decodeBody(request["body"]) };
}
