import { ArtifactCompatibilityError, ArtifactValidationError, parsePlacementMutation, type PlacementMutation, type PlacementMutationResult } from "@societas/editable-artifact-contracts";
import { PlacementMutationError, PrototypeArtifactStoreError, type PlacementMutationContext } from "@societas/persistence-postgres";
import { PrototypeArtifactValidationError } from "@societas/prototype-artifacts";
import { canvasBoardScope } from "./canvas-handler.js";

export interface PlacementMutationPort {
  mutate(mutation: PlacementMutation, context: PlacementMutationContext): Promise<PlacementMutationResult>;
}
function rejection(statusCode: number, code: string, message: string) { return { statusCode, body: { rejection: { code, message } } }; }
export function isPlacementMutationRequest(raw: unknown): boolean {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return false;
  const path = (raw as Record<string, unknown>)["path"];
  return typeof path === "string" && /^\/api\/projects\/[^/]+\/placement-mutations(?:\?|$)/u.test(path);
}
/** Identity and board scope come from the authenticated runtime, never the body. */
export function createPlacementMutationHandler(port: PlacementMutationPort, context: Omit<PlacementMutationContext, "artifactCapabilities">) {
  return async (raw: unknown) => {
    if (!isPlacementMutationRequest(raw)) return rejection(404, "route_not_found", "Placement mutation route was not found.");
    const request = raw as Record<string, unknown>;
    let url: URL;
    try { url = new URL(request["path"] as string, "http://canvas.invalid"); }
    catch { return rejection(400, "invalid_request", "Invalid placement mutation URL."); }
    const match = /^\/api\/projects\/([^/]+)\/placement-mutations$/u.exec(url.pathname);
    let projectId: string | undefined;
    if (match !== null) {
      try { projectId = decodeURIComponent(match[1]!); }
      catch { return rejection(400, "invalid_request", "Invalid placement mutation URL."); }
    }
    if (projectId !== context.projectId) return rejection(404, "resource_not_found", "Project was not found.");
    if (request["method"] !== "POST") return rejection(405, "method_not_allowed", "Placement mutations require POST.");
    const boardScope = canvasBoardScope(raw, context.boardId);
    if (boardScope === undefined || !boardScope.explicit || boardScope.boardId !== context.boardId || [...url.searchParams.keys()].some(key => key !== "boardId")) {
      return rejection(400, "explicit_board_required", "Placement mutations require one explicit boardId query parameter.");
    }
    try {
      const mutation = parsePlacementMutation(request["body"]);
      const result = await port.mutate(mutation, { ...context, ...(Object.hasOwn(request, "artifactCapabilities") ? { artifactCapabilities: request["artifactCapabilities"] } : {}) });
      return { statusCode: 200, body: result, headers: { "cache-control": "no-store" } };
    } catch (error) {
      if (error instanceof PlacementMutationError || error instanceof ArtifactCompatibilityError) return rejection(error.statusCode, error.code, error.message);
      if (error instanceof ArtifactValidationError) return rejection(400, "invalid_placement_mutation", error.message);
      if (error instanceof PrototypeArtifactValidationError) return rejection(409, "artifact_document_unreadable", "The stored artifact requires a newer reader.");
      if (error instanceof PrototypeArtifactStoreError) return rejection(error.code === "missing_record" ? 404 : 409, error.code, error.message);
      throw error;
    }
  };
}
