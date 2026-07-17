import { applyCandidateSetVertical } from "@societas/candidate-apply-vertical";

import { decodeCandidateApplyRequest } from "./decode.js";
import {
  encodeCandidateApplyResult,
  encodeCandidateApplyTransportError,
  encodeFacadeRejection,
} from "./encode.js";
import { CandidateApplyTransportRejected } from "./errors.js";
import type {
  CandidateApplyTransportPorts,
  CandidateApplyTransportResponse,
  FacadeRejectionBody,
} from "./types.js";

function facadeRejection(error: unknown): FacadeRejectionBody | undefined {
  if (!(error instanceof Error) || !("rejection" in error)) {
    return undefined;
  }
  const rejection = error.rejection;
  if (
    typeof rejection !== "object" ||
    rejection === null ||
    Array.isArray(rejection)
  ) {
    return undefined;
  }
  const value = rejection as Record<string, unknown>;
  if (
    typeof value["code"] !== "string" ||
    typeof value["message"] !== "string"
  ) {
    return undefined;
  }
  if (value["path"] !== undefined && typeof value["path"] !== "string") {
    return undefined;
  }
  if (
    value["detail"] !== undefined &&
    (typeof value["detail"] !== "object" ||
      value["detail"] === null ||
      Array.isArray(value["detail"]))
  ) {
    return undefined;
  }
  return {
    code: value["code"],
    message: value["message"],
    ...(value["path"] === undefined ? {} : { path: value["path"] }),
    ...(value["detail"] === undefined
      ? {}
      : { detail: value["detail"] as Record<string, unknown> }),
  };
}

export async function handleCandidateApplyRequest(
  raw: unknown,
  ports: CandidateApplyTransportPorts,
): Promise<CandidateApplyTransportResponse> {
  try {
    const request = decodeCandidateApplyRequest(raw);
    const deps = ports.depsFor(request);
    const result = await applyCandidateSetVertical(
      {
        ...(request.input as Record<string, unknown>),
        candidateSetId: request.candidateSetId,
      },
      ports.facadePorts,
      { ...deps, boardId: request.boardId },
    );
    return encodeCandidateApplyResult(result);
  } catch (error: unknown) {
    if (error instanceof CandidateApplyTransportRejected) {
      return encodeCandidateApplyTransportError(error);
    }
    const rejection = facadeRejection(error);
    if (rejection !== undefined) {
      return encodeFacadeRejection(rejection);
    }
    throw error;
  }
}
