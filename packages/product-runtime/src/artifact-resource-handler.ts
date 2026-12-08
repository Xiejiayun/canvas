import { ArtifactUpgradeRequiredError, ArtifactValidationError, plainRecord, type ArtifactResourceContext } from "@societas/editable-artifact-contracts";
import { BlobStoreValidationError } from "@societas/blob-store-contracts";
import { A26BlobStoreError, ArtifactLibraryReadError, ArtifactResourceStoreError, PlacementMutationError, type ArtifactResourceActorScope, type PostgresArtifactDraftStore, type PostgresArtifactResourceStore } from "@societas/persistence-postgres";

export function isArtifactResourceRequest(raw: unknown): boolean {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return false;
  const path = (raw as Record<string, unknown>)["path"];
  return typeof path === "string" && /^\/api\/projects\/[^/]+\/(?:artifact-resource-uploads|artifact-resources|artifact-drafts)(?:\/|\?|$)/u.test(path);
}
function rejection(statusCode: number, code: string, message: string) { return { statusCode, body: { rejection: { code, message } }, headers: { "cache-control": "no-store" } }; }

export function createArtifactResourceHandler(resources: Pick<PostgresArtifactResourceStore, "upload" | "read">, drafts: Pick<PostgresArtifactDraftStore, "checkpoint" | "get" | "discard">, actor: ArtifactResourceActorScope) {
  return async (raw: unknown) => {
    if (!isArtifactResourceRequest(raw)) return rejection(404, "route_not_found", "Artifact resource route was not found.");
    const request = raw as Record<string, unknown>;
    let url: URL, collection: string, itemId: string | undefined, action: string | undefined;
    try {
      url = new URL(request["path"] as string, "http://canvas.invalid");
      const match = /^\/api\/projects\/([^/]+)\/(artifact-resource-uploads|artifact-resources|artifact-drafts)(?:\/([^/]+)(?:\/(checkpoint|discard))?)?$/.exec(url.pathname);
      if (match === null || decodeURIComponent(match[1]!) !== actor.projectId) return rejection(404, "resource_not_found", "Resource not found.");
      collection = match[2]!; itemId = match[3] === undefined ? undefined : decodeURIComponent(match[3]); action = match[4];
      if (itemId !== undefined && (itemId.length === 0 || itemId.length > 240 || [...itemId].some(char => char.charCodeAt(0) < 32))) throw new Error("Invalid identity");
    } catch { return rejection(400, "invalid_artifact_resource", "Resource URL is invalid."); }
    try {
      const keys = [...url.searchParams.keys()];
      if (keys.some(key => url.searchParams.getAll(key).length !== 1)) return rejection(400, "invalid_artifact_resource", "Duplicate resource query fields are not allowed.");
      if (collection === "artifact-resources" && itemId !== undefined && action === undefined) {
        if (request["method"] !== "GET") return rejection(405, "method_not_allowed", "Resource bytes require GET.");
        let context: ArtifactResourceContext;
        if (keys.length === 1 && keys[0] === "uploadId") context = { kind: "upload", uploadId: url.searchParams.get("uploadId")! };
        else if (keys.length === 1 && keys[0] === "draftId") context = { kind: "draft", draftId: url.searchParams.get("draftId")! };
        else if (keys.length === 2 && keys.includes("artifactId") && keys.includes("revisionId")) context = { kind: "revision", artifactId: url.searchParams.get("artifactId")!, revisionId: url.searchParams.get("revisionId")! };
        else return rejection(400, "artifact_resource_context_required", "Resource bytes require exactly one upload, revision or private draft context.");
        const result = await resources.read(itemId, context, actor);
        const body = Buffer.isBuffer(result.bytes)
          ? result.bytes
          : Buffer.from(result.bytes.buffer, result.bytes.byteOffset, result.bytes.byteLength);
        return { statusCode: 200, body, headers: {
          "cache-control": "no-store", "content-type": result.resource.mediaType, "content-length": String(result.bytes.length),
          "content-disposition": "attachment", "x-content-type-options": "nosniff", "x-canvas-content-hash": result.resource.hash,
        } };
      }
      if (keys.length > 0) return rejection(400, "invalid_artifact_resource", "This resource route does not accept query fields.");
      if (collection === "artifact-resource-uploads" && itemId === undefined) {
        if (request["method"] !== "POST") return rejection(405, "method_not_allowed", "Resource uploads require POST.");
        const body = await resources.upload(request["body"], actor);
        return { statusCode: body.replayed ? 200 : 201, body, headers: { "cache-control": "no-store" } };
      }
      if (collection === "artifact-drafts" && itemId !== undefined) {
        if (action === undefined && request["method"] === "GET") return { statusCode: 200, body: await drafts.get(itemId, actor), headers: { "cache-control": "no-store" } };
        if (action === "checkpoint" && request["method"] === "POST") {
          const input = plainRecord(request["body"], "draft");
          if (input["draftId"] !== itemId) return rejection(400, "invalid_artifact_draft", "Draft path and checkpoint identity must match.");
          return { statusCode: 200, body: await drafts.checkpoint(input, actor, request["artifactCapabilities"]), headers: { "cache-control": "no-store" } };
        }
        if (action === "discard" && request["method"] === "POST") {
          const input = plainRecord(request["body"], "discard");
          if (Object.keys(input).sort().join(",") !== "expectedDraftVersion,schemaVersion" || input["schemaVersion"] !== 1 || typeof input["expectedDraftVersion"] !== "number") return rejection(400, "invalid_artifact_draft", "Draft discard requires a checkpoint version.");
          await drafts.discard(itemId, input["expectedDraftVersion"], actor, request["artifactCapabilities"]);
          return { statusCode: 200, body: { schemaVersion: 1, draftId: itemId, discarded: true }, headers: { "cache-control": "no-store" } };
        }
        return rejection(405, "method_not_allowed", "Unsupported private draft operation.");
      }
      return rejection(404, "route_not_found", "Artifact resource route was not found.");
    } catch (error) {
      if (error instanceof ArtifactUpgradeRequiredError) return rejection(409, error.code, error.message);
      if (error instanceof ArtifactValidationError) return rejection(400, "invalid_artifact_resource", error.message);
      if (error instanceof A26BlobStoreError || error instanceof BlobStoreValidationError) return rejection(409, "artifact_resource_integrity", "Resource storage metadata or bytes do not match the authorized resource.");
      if (error instanceof ArtifactResourceStoreError || error instanceof PlacementMutationError || error instanceof ArtifactLibraryReadError) return rejection(error.statusCode, error.code, error.message);
      throw error;
    }
  };
}
