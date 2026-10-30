import type { ArtifactLibraryReadPort } from "@societas/editable-artifact-contracts";
import { ArtifactLibraryReadError } from "@societas/persistence-postgres";

export function artifactLibraryRejection(statusCode: number, code: string, message: string) {
  return { statusCode, body: { rejection: { code, message } }, headers: { "cache-control": "no-store" } };
}
export function isArtifactLibraryRequest(raw: unknown): boolean {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return false;
  const path = (raw as Record<string, unknown>)["path"];
  return typeof path === "string" && /^\/api\/projects\/[^/]+\/artifact-library(?:\/|\?|$)/u.test(path);
}

/** Authentication is supplied by the runtime. No Board or write-capability header is needed. */
export function createArtifactLibraryHandler(port: ArtifactLibraryReadPort, projectId: string) {
  return async (raw: unknown) => {
    if (!isArtifactLibraryRequest(raw)) return artifactLibraryRejection(404, "route_not_found", "Resource library route was not found.");
    const request = raw as Record<string, unknown>;
    if (request["method"] !== "GET") return artifactLibraryRejection(405, "method_not_allowed", "The resource library requires GET.");
    let url: URL;
    let route: { artifactId?: string; revisionId?: string };
    try {
      url = new URL(request["path"] as string, "http://canvas.invalid");
      const match = /^\/api\/projects\/([^/]+)\/artifact-library(?:\/([^/]+)\/revisions(?:\/([^/]+))?)?$/.exec(url.pathname);
      if (match === null || decodeURIComponent(match[1]!) !== projectId) return artifactLibraryRejection(404, "resource_not_found", "Resource not found.");
      route = { ...(match[2] === undefined ? {} : { artifactId: decodeURIComponent(match[2]) }), ...(match[3] === undefined ? {} : { revisionId: decodeURIComponent(match[3]) }) };
      if (Object.values(route).some(id => id.length === 0 || id.length > 1024 || [...id].some(char => char.charCodeAt(0) < 32))) throw new Error("Invalid resource identity.");
    } catch { return artifactLibraryRejection(400, "invalid_library_query", "The resource library URL is invalid."); }
    // Board query values from older adapters do not scope project resources.
    const allowed = route.revisionId === undefined ? ["limit", "cursor", "boardId"] : ["boardId"];
    if ([...url.searchParams.keys()].some(key => !allowed.includes(key) || url.searchParams.getAll(key).length !== 1)
      || (url.searchParams.has("boardId") && !url.searchParams.get("boardId"))) {
      return artifactLibraryRejection(400, "invalid_library_query", "The resource library query contains unsupported or duplicate fields.");
    }
    const limitText = url.searchParams.get("limit") ?? "30", limit = Number(limitText);
    if (!/^[1-9]\d{0,2}$/.test(limitText) || limit > 100) return artifactLibraryRejection(400, "invalid_library_query", "limit must be an integer between 1 and 100.");
    const cursor = url.searchParams.get("cursor");
    const page = { limit, ...(cursor === null ? {} : { cursor }) };
    try {
      const body = route.artifactId === undefined ? await port.list(page)
        : route.revisionId === undefined ? await port.listRevisions(route.artifactId, page)
        : await port.getRevision(route.artifactId, route.revisionId);
      return { statusCode: 200, body, headers: { "cache-control": "no-store" } };
    } catch (error) {
      if (error instanceof ArtifactLibraryReadError) return artifactLibraryRejection(error.statusCode, error.code, error.message);
      throw error;
    }
  };
}
