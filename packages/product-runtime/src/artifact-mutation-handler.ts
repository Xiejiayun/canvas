import { ArtifactCompatibilityError, ArtifactValidationError, parseArtifactPlacementMutation, type ArtifactPlacementMutation, type ArtifactPlacementMutationResult } from "@societas/editable-artifact-contracts";
import { BlobStoreValidationError } from "@societas/blob-store-contracts";
import { A26BlobStoreError, ArtifactResourceStoreError, PlacementMutationError, PrototypeArtifactStoreError, type PlacementMutationContext } from "@societas/persistence-postgres";
import { PrototypeArtifactValidationError } from "@societas/prototype-artifacts";
import { canvasBoardScope } from "./canvas-handler.js";

export interface ArtifactMutationPort {
  mutate(mutation: ArtifactPlacementMutation, context: PlacementMutationContext): Promise<ArtifactPlacementMutationResult>;
}
function rejection(statusCode: number, code: string, message: string) { return { statusCode, body: { rejection: { code, message } }, headers: { "cache-control": "no-store" } }; }
export function isArtifactMutationRequest(raw: unknown): boolean {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return false;
  const path = (raw as Record<string, unknown>)["path"];
  return typeof path === "string" && /^\/api\/projects\/[^/]+\/artifact-mutations(?:\?|$)/u.test(path);
}
/** Native writes use the explicit resource-adopting facade; old placement routes stay strict. */
export function createArtifactMutationHandler(port: ArtifactMutationPort, context: Omit<PlacementMutationContext, "artifactCapabilities">) {
  return async (raw: unknown) => {
    if (!isArtifactMutationRequest(raw)) return rejection(404, "route_not_found", "Artifact mutation route was not found.");
    const request = raw as Record<string, unknown>;
    let url: URL;
    try { url = new URL(request["path"] as string, "http://canvas.invalid"); }
    catch { return rejection(400, "invalid_request", "Invalid artifact mutation URL."); }
    const match = /^\/api\/projects\/([^/]+)\/artifact-mutations$/u.exec(url.pathname);
    let projectId: string | undefined;
    if (match !== null) {
      try { projectId = decodeURIComponent(match[1]!); }
      catch { return rejection(400, "invalid_request", "Invalid artifact mutation URL."); }
    }
    if (projectId !== context.projectId) return rejection(404, "resource_not_found", "Project was not found.");
    if (request["method"] !== "POST") return rejection(405, "method_not_allowed", "Artifact mutations require POST.");
    const boardScope = canvasBoardScope(raw, context.boardId);
    if (boardScope === undefined || !boardScope.explicit || boardScope.boardId !== context.boardId || [...url.searchParams.keys()].some(key => key !== "boardId")) {
      return rejection(400, "explicit_board_required", "Artifact mutations require one explicit boardId query parameter.");
    }
    try {
      const mutation = parseArtifactPlacementMutation(request["body"]);
      const result = await port.mutate(mutation, { ...context, ...(Object.hasOwn(request, "artifactCapabilities") ? { artifactCapabilities: request["artifactCapabilities"] } : {}) });
      return { statusCode: 200, body: result, headers: { "cache-control": "no-store" } };
    } catch (error) {
      if (error instanceof PlacementMutationError || error instanceof ArtifactCompatibilityError || error instanceof ArtifactResourceStoreError) return rejection(error.statusCode, error.code, error.message);
      if (error instanceof ArtifactValidationError) return rejection(400, "invalid_artifact_mutation", error.message);
      if (error instanceof PrototypeArtifactValidationError) return rejection(409, "artifact_document_unreadable", "The stored artifact requires a newer reader.");
      if (error instanceof PrototypeArtifactStoreError) return rejection(error.code === "missing_record" ? 404 : 409, error.code, error.message);
      if (error instanceof A26BlobStoreError || error instanceof BlobStoreValidationError) return rejection(409, "artifact_resource_integrity", "Resource storage metadata or bytes do not match the authorized resource.");
      throw error;
    }
  };
}
