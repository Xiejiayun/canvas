import type { ApplyResult } from "@societas/candidate-apply";

import { CandidateApplyTransportRejected } from "./errors.js";
import type {
  CandidateApplyTransportResponse,
  FacadeRejectionBody,
  InvalidCandidateApplyResponse,
  RejectedCandidateApplyResponse,
} from "./types.js";

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function encodeCandidateApplyResult(
  result: ApplyResult,
): CandidateApplyTransportResponse {
  if (result.status === "applied") {
    return { statusCode: 200, body: { result: clone(result) } };
  }
  return { statusCode: 409, body: { report: clone(result.report) } };
}

export function encodeCandidateApplyTransportError(
  error: CandidateApplyTransportRejected,
): InvalidCandidateApplyResponse {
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
): RejectedCandidateApplyResponse {
  return { statusCode: 422, body: { rejection: clone(rejection) } };
}
