import { createHash } from "node:crypto";

import { applyCandidateSetVertical } from "@societas/candidate-apply-vertical";

import { decodeCandidateApplyRequest } from "./decode.js";
import {
  encodeCandidateApplyResult,
  encodeCandidateApplyTransportError,
  encodeFacadeRejection,
} from "./encode.js";
import {
  CandidateApplyTransportRejected,
  CandidateApplyTrustedActorError,
} from "./errors.js";
import type {
  CandidateApplyTransportPorts,
  CandidateApplyTransportResponse,
  CandidateApplyVerticalDeps,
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

function plainObject(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

function trustedActorId(deps: CandidateApplyVerticalDeps): string {
  const depsObject = plainObject(deps);
  const boardContext =
    depsObject === undefined
      ? undefined
      : plainObject(depsObject["boardContext"]);
  const actor =
    boardContext === undefined ? undefined : plainObject(boardContext["actor"]);
  if (actor === undefined) {
    throw new CandidateApplyTrustedActorError(
      "trusted server deps must carry a boardContext actor",
    );
  }
  if (actor["actorType"] !== "agent") {
    throw new CandidateApplyTrustedActorError(
      "trusted server deps must carry an agent actor",
    );
  }
  const actorId = actor["actorId"];
  if (typeof actorId !== "string" || actorId.length === 0) {
    throw new CandidateApplyTrustedActorError(
      "trusted server deps must carry a non-empty string actorId",
    );
  }
  return actorId;
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`).join(",")}}`;
}

export function canonicalCandidateApplyRequestHash(input: {
  boardId: string;
  candidateSetId: string;
  expectedBaseBoardSequence: number;
}): string {
  return createHash("sha256").update(canonical(input)).digest("hex");
}

export async function handleCandidateApplyRequest(
  raw: unknown,
  ports: CandidateApplyTransportPorts,
): Promise<CandidateApplyTransportResponse> {
  try {
    const request = decodeCandidateApplyRequest(raw);
    const deps = ports.depsFor(request);
    const actorId = trustedActorId(deps);
    const result = await applyCandidateSetVertical(
      {
        ...request.input,
        candidateSetId: request.candidateSetId,
        actorId,
        requestHash: canonicalCandidateApplyRequestHash({
          boardId: request.boardId,
          candidateSetId: request.candidateSetId,
          expectedBaseBoardSequence: request.input.expectedBaseBoardSequence,
        }),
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
