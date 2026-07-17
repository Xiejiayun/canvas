import { rejectCandidatePreviewTransport } from "./errors.js";
import type { DecodedCandidatePreviewRequest } from "./types.js";

const ENVELOPE_KEYS = new Set(["method", "path", "body"]);
const PREVIEW_PATH = /^\/api\/boards\/([^/]+)\/candidate-sets\/([^/]+)\/preview$/;

export function decodeCandidatePreviewRequest(raw: unknown): DecodedCandidatePreviewRequest {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    rejectCandidatePreviewTransport("request envelope must be an object", "$");
  }
  const request = raw as Record<string, unknown>;
  for (const key of Object.keys(request)) {
    if (!ENVELOPE_KEYS.has(key)) {
      rejectCandidatePreviewTransport("field is not part of the request envelope", `$.${key}`);
    }
  }
  if (request["method"] !== "GET") {
    rejectCandidatePreviewTransport("method must be GET", "$.method");
  }
  if (typeof request["path"] !== "string") {
    rejectCandidatePreviewTransport("path must be a string", "$.path");
  }
  if (request["path"].includes("?")) {
    rejectCandidatePreviewTransport("preview route does not accept a query", "$.path");
  }
  const match = PREVIEW_PATH.exec(request["path"]);
  if (match === null || match[1] === undefined || match[2] === undefined) {
    rejectCandidatePreviewTransport(
      "path must match /api/boards/{boardId}/candidate-sets/{candidateSetId}/preview",
      "$.path",
    );
  }
  if ("body" in request && request["body"] !== undefined) {
    rejectCandidatePreviewTransport("GET preview does not accept a body", "$.body");
  }
  return { boardId: match[1], candidateSetId: match[2] };
}
