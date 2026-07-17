import { CandidatePreviewTransportRejected } from "./errors.js";
import type {
  CandidatePreviewRejectionBody,
  CandidatePreviewResult,
  CandidatePreviewTransportResponse,
} from "./types.js";

function clone<T>(value: T): T {
  return structuredClone(value);
}

export function encodeCandidatePreviewResult(
  result: CandidatePreviewResult,
): CandidatePreviewTransportResponse {
  return { statusCode: 200, body: clone(result) };
}

export function encodeCandidatePreviewTransportError(
  error: CandidatePreviewTransportRejected,
): CandidatePreviewTransportResponse {
  return {
    statusCode: 400,
    body: {
      rejection: {
        code: error.rejection.code,
        message: error.rejection.message,
        detail: { path: error.rejection.path, ...(error.rejection.detail ?? {}) },
      },
    },
  };
}

export function encodeCandidatePreviewFacadeError(
  rejection: CandidatePreviewRejectionBody,
): CandidatePreviewTransportResponse {
  return { statusCode: 422, body: { rejection: clone(rejection) } };
}
