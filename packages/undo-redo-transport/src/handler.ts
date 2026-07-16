import {
  redoWithLineage,
  undoWithLineage,
} from "@societas/undo-redo-lineage-service";

import { decodeUndoRedoRequest } from "./decode.js";
import {
  encodeFacadeRejection,
  encodeUndoRedoResult,
  encodeUndoRedoTransportError,
} from "./encode.js";
import { UndoRedoTransportRejected } from "./errors.js";
import type {
  FacadeRejectionBody,
  UndoRedoTransportPorts,
  UndoRedoTransportResponse,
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

export async function handleUndoRedoRequest(
  raw: unknown,
  ports: UndoRedoTransportPorts,
): Promise<UndoRedoTransportResponse> {
  try {
    const request = decodeUndoRedoRequest(raw);
    const result =
      request.kind === "undo"
        ? await undoWithLineage(request.input, ports.facadePorts, ports.undoDeps)
        : await redoWithLineage(request.input, ports.facadePorts, ports.redoDeps);
    return encodeUndoRedoResult(result);
  } catch (error: unknown) {
    if (error instanceof UndoRedoTransportRejected) {
      return encodeUndoRedoTransportError(error);
    }
    const rejection = facadeRejection(error);
    if (rejection !== undefined) {
      return encodeFacadeRejection(rejection);
    }
    throw error;
  }
}
