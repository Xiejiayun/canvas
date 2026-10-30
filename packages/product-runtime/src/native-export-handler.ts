import { ArtifactValidationError, NativeExportValidationError } from "@societas/editable-artifact-contracts";
import { A26BlobStoreError, ArtifactLibraryReadError, ArtifactResourceStoreError, NativeExportStoreError, PlacementMutationError, PrototypeArtifactStoreError, type NativeExportActor, type PostgresNativeExportStore } from "@societas/persistence-postgres";

export function isNativeExportRequest(raw: unknown): boolean {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const path = (raw as Record<string, unknown>)["path"];
  return typeof path === "string" && /^\/api\/projects\/[^/]+\/(?:artifact-exports(?:\/|\?|$)|artifacts\/[^/]+\/revisions\/[^/]+\/exports(?:\/|\?|$))/u.test(path);
}
const rejection = (statusCode: number, code: string, message: string) => ({ statusCode, body: { rejection: { code, message } }, headers: { "cache-control": "no-store" } });
export function createNativeExportHandler(store: Pick<PostgresNativeExportStore, "create" | "get" | "control" | "download">, actor: NativeExportActor) {
  return async (raw: unknown) => {
    if (!isNativeExportRequest(raw)) return rejection(404, "route_not_found", "Native export route was not found.");
    const request = raw as Record<string, unknown>;
    try {
      const url = new URL(request["path"] as string, "http://canvas.invalid");
      if (url.search) return rejection(400, "invalid_artifact_export", "Export routes do not accept query fields.");
      const create = /^\/api\/projects\/([^/]+)\/artifacts\/([^/]+)\/revisions\/([^/]+)\/exports$/u.exec(url.pathname);
      const item = /^\/api\/projects\/([^/]+)\/artifact-exports\/([^/]+)(?:\/(download|cancel|retry))?$/u.exec(url.pathname);
      const match = create ?? item;
      if (!match || decodeURIComponent(match[1]!) !== actor.projectId) return rejection(404, "artifact_export_not_found", "Native export was not found.");
      const id = (value: string) => { const decoded = decodeURIComponent(value); if (!decoded || decoded.length > 240 || [...decoded].some(char => char.charCodeAt(0) < 32)) throw new URIError(); return decoded; };
      if (create) {
        if (request["method"] !== "POST") return rejection(405, "method_not_allowed", "Creating an export requires POST.");
        const result = await store.create(id(create[2]!), id(create[3]!), request["body"], actor);
        return { statusCode: result.replayed ? 200 : 202, body: result.job, headers: { "cache-control": "no-store" } };
      }
      const exportId = id(item![2]!), action = item![3];
      if (action === "cancel" || action === "retry") {
        if (request["method"] !== "POST") return rejection(405, "method_not_allowed", "Changing an export requires POST.");
        const body = request["body"];
        if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).join() !== "schemaVersion" || (body as Record<string, unknown>)["schemaVersion"] !== 1) return rejection(400, "invalid_artifact_export", "Export control requires only schemaVersion 1.");
        return { statusCode: 200, body: await store.control(exportId, action, actor), headers: { "cache-control": "no-store" } };
      }
      if (request["method"] !== "GET") return rejection(405, "method_not_allowed", "Reading an export requires GET.");
      if (!action) return { statusCode: 200, body: await store.get(exportId, actor), headers: { "cache-control": "no-store" } };
      const { job, bytes } = await store.download(exportId, actor), result = job.result!;
      return { statusCode: 200, body: Buffer.from(bytes), headers: { "cache-control": "private, no-store", "content-type": result.mediaType,
        "content-length": String(bytes.length), "content-disposition": `attachment; filename="${result.filename}"`, "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox", "cross-origin-resource-policy": "same-origin", "referrer-policy": "no-referrer",
        "x-canvas-content-hash": result.contentHash, "x-canvas-source-content-hash": job.sourceContentHash, "x-canvas-resource-manifest-hash": job.resourceManifestHash,
        "x-canvas-options-hash": job.optionsHash, "x-canvas-renderer-version": result.rendererVersion, "x-canvas-size-bytes": String(bytes.length),
        ...(result.fontSetHash ? { "x-canvas-font-set-hash": result.fontSetHash } : {}),
      } };
    } catch (error) {
      if (error instanceof URIError) return rejection(400, "invalid_artifact_export", "Export URL is invalid.");
      if (error instanceof NativeExportValidationError) return rejection(400, "invalid_artifact_export", error.message);
      if (error instanceof ArtifactValidationError || error instanceof PrototypeArtifactStoreError) return rejection(409, "artifact_export_source_unsupported", "This stored revision cannot be exported safely by this version.");
      if (error instanceof NativeExportStoreError || error instanceof ArtifactResourceStoreError || error instanceof ArtifactLibraryReadError || error instanceof PlacementMutationError) return rejection(error.statusCode, error.code, error.message);
      if (error instanceof A26BlobStoreError) return rejection(409, "artifact_export_integrity", "Export storage metadata or bytes do not match the saved output.");
      throw error;
    }
  };
}
