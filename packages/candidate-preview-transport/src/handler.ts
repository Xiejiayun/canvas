import { decodeCandidatePreviewRequest } from "./decode.js";
import {
  encodeCandidatePreviewFacadeError,
  encodeCandidatePreviewResult,
  encodeCandidatePreviewTransportError,
} from "./encode.js";
import { CandidatePreviewTransportRejected } from "./errors.js";
import type {
  CandidatePreviewRejectionBody,
  CandidatePreviewTransportPorts,
  CandidatePreviewTransportResponse,
} from "./types.js";

function facadeRejection(error: unknown): CandidatePreviewRejectionBody | undefined {
  if (!(error instanceof Error) || !("rejection" in error)) return undefined;
  const raw = error.rejection;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  if (typeof value["code"] !== "string" || typeof value["message"] !== "string") return undefined;
  if (value["path"] !== undefined && typeof value["path"] !== "string") return undefined;
  if (
    value["detail"] !== undefined &&
    (typeof value["detail"] !== "object" || value["detail"] === null || Array.isArray(value["detail"]))
  ) return undefined;
  return {
    code: value["code"],
    message: value["message"],
    ...(value["path"] === undefined ? {} : { path: value["path"] }),
    ...(value["detail"] === undefined ? {} : { detail: value["detail"] as Record<string, unknown> }),
  };
}

export async function handleCandidatePreviewRequest(
  request: unknown,
  ports: CandidatePreviewTransportPorts,
): Promise<CandidatePreviewTransportResponse> {
  try {
    const decoded = decodeCandidatePreviewRequest(request);
    const deps = ports.depsFor(decoded);
    if (typeof deps.requesterActorId !== "string" || deps.requesterActorId.length === 0) {
      throw new Error("candidate preview requires a trusted requester actor");
    }
    return encodeCandidatePreviewResult(
      await ports.facade.previewCandidateSet(
        decoded.boardId,
        decoded.candidateSetId,
        deps.requesterActorId,
      ),
    );
  } catch (error) {
    if (error instanceof CandidatePreviewTransportRejected) {
      return encodeCandidatePreviewTransportError(error);
    }
    const rejection = facadeRejection(error);
    if (rejection !== undefined) return encodeCandidatePreviewFacadeError(rejection);
    throw error;
  }
}
