import { rejectCandidateApplyTransport } from "./errors.js";
import type { DecodedCandidateApplyRequest } from "./types.js";

const REQUEST_KEYS = new Set(["method", "path", "body"]);
const REQUIRED_REQUEST_KEYS = ["method", "path", "body"] as const;
const APPLY_PATH =
  /^\/api\/boards\/([^/]+)\/candidate-sets\/([^/]+)\/apply$/;
const BODY_KEYS = new Set(["idempotencyKey", "expectedBaseBoardSequence"]);

type RecordValue = Record<string, unknown>;

function routeSegment(value: string, path: string): string {
  try {
    const decoded = decodeURIComponent(value);
    if (decoded.length === 0 || decoded.includes("/")) throw new Error("invalid route segment");
    return decoded;
  } catch {
    rejectCandidateApplyTransport("route segment must be valid percent-encoded text", path);
  }
}

function objectAt(value: unknown, path: string, name: string): RecordValue {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    rejectCandidateApplyTransport(`${name} must be an object`, path);
  }
  return value as RecordValue;
}

export function decodeCandidateApplyRequest(
  raw: unknown,
): DecodedCandidateApplyRequest {
  const request = objectAt(raw, "$", "request envelope");
  for (const key of REQUIRED_REQUEST_KEYS) {
    if (!(key in request)) {
      rejectCandidateApplyTransport("field is required", `$.${key}`);
    }
  }
  for (const key of Object.keys(request)) {
    if (!REQUEST_KEYS.has(key)) {
      rejectCandidateApplyTransport(
        "field is not part of the request envelope",
        `$.${key}`,
      );
    }
  }
  if (request["method"] !== "POST") {
    rejectCandidateApplyTransport("method must be POST", "$.method");
  }
  if (typeof request["path"] !== "string") {
    rejectCandidateApplyTransport("path must be a string", "$.path");
  }
  const match = APPLY_PATH.exec(request["path"]);
  if (match === null) {
    rejectCandidateApplyTransport(
      "path must match /api/boards/{boardId}/candidate-sets/{candidateSetId}/apply",
      "$.path",
    );
  }
  const encodedBoardId = match[1];
  const encodedCandidateSetId = match[2];
  if (encodedBoardId === undefined || encodedBoardId.length === 0) {
    rejectCandidateApplyTransport("path boardId must be non-empty", "$.path");
  }
  if (encodedCandidateSetId === undefined || encodedCandidateSetId.length === 0) {
    rejectCandidateApplyTransport(
      "path candidateSetId must be non-empty",
      "$.path",
    );
  }
  const body = objectAt(request["body"], "$.body", "body");
  for (const key of Object.keys(body)) {
    if (!BODY_KEYS.has(key)) {
      rejectCandidateApplyTransport(
        "field is not part of the client apply contract",
        `$.body.${key}`,
      );
    }
  }
  const boardId = routeSegment(encodedBoardId, "$.path.boardId");
  const candidateSetId = routeSegment(encodedCandidateSetId, "$.path.candidateSetId");
  const idempotencyKey = body["idempotencyKey"];
  if (typeof idempotencyKey !== "string" || idempotencyKey.length === 0) {
    rejectCandidateApplyTransport(
      "idempotencyKey must be a non-empty string",
      "$.body.idempotencyKey",
    );
  }
  const expectedBaseBoardSequence = body["expectedBaseBoardSequence"];
  if (!Number.isSafeInteger(expectedBaseBoardSequence) || Number(expectedBaseBoardSequence) < 0) {
    rejectCandidateApplyTransport(
      "expectedBaseBoardSequence must be a safe integer >= 0",
      "$.body.expectedBaseBoardSequence",
    );
  }
  return {
    boardId,
    candidateSetId,
    input: {
      idempotencyKey,
      expectedBaseBoardSequence: Number(expectedBaseBoardSequence),
    },
  };
}
