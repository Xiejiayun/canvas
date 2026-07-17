import { rejectCandidateApplyTransport } from "./errors.js";
import type { DecodedCandidateApplyRequest } from "./types.js";

const REQUEST_KEYS = new Set(["method", "path", "body"]);
const REQUIRED_REQUEST_KEYS = ["method", "path", "body"] as const;
const APPLY_PATH =
  /^\/api\/boards\/([^/]+)\/candidate-sets\/([^/]+)\/apply$/;

type RecordValue = Record<string, unknown>;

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
  const boardId = match[1];
  const candidateSetId = match[2];
  if (boardId === undefined || boardId.length === 0) {
    rejectCandidateApplyTransport("path boardId must be non-empty", "$.path");
  }
  if (candidateSetId === undefined || candidateSetId.length === 0) {
    rejectCandidateApplyTransport(
      "path candidateSetId must be non-empty",
      "$.path",
    );
  }
  const body = objectAt(request["body"], "$.body", "body");
  if ("actorId" in body) {
    rejectCandidateApplyTransport(
      "actorId is server-authoritative and must not be supplied by the client",
      "$.body.actorId",
    );
  }
  const bodyCandidateSetId = body["candidateSetId"];
  if (
    bodyCandidateSetId !== undefined &&
    bodyCandidateSetId !== candidateSetId
  ) {
    rejectCandidateApplyTransport(
      "body candidateSetId must match the route",
      "$.body.candidateSetId",
      { route: candidateSetId },
    );
  }
  return { boardId, candidateSetId, input: body };
}
