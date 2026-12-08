import { ArtifactValidationError, nativeUserReviewId } from "@societas/editable-artifact-contracts";
import { ArtifactLibraryReadError, NativeUserReviewStoreError, PlacementMutationError, PrototypeArtifactStoreError, type PostgresNativeUserReviewStore, type NativeUserReviewActor } from "@societas/persistence-postgres";

const rejection = (statusCode: number, code: string, message: string) => ({ statusCode, body: { rejection: { code, message } }, headers: { "cache-control": "no-store" } });
export function isNativeUserReviewRequest(raw: unknown): boolean {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return false;
  const path = (raw as Record<string, unknown>)["path"];
  return typeof path === "string" && /^\/api\/projects\/[^/]+\/native-user-reviews(?:\/|\?|$)/u.test(path);
}

/** Personal decisions never change generation checks, artifact contents or project release permissions. */
export function createNativeUserReviewHandler(store: Pick<PostgresNativeUserReviewStore, "get" | "submit">, actor: NativeUserReviewActor) {
  return async (raw: unknown) => {
    if (!isNativeUserReviewRequest(raw)) return rejection(404, "route_not_found", "Personal review route was not found.");
    const request = raw as Record<string, unknown>;
    try {
      const url = new URL(request["path"] as string, "http://canvas.invalid");
      const match = /^\/api\/projects\/([^/]+)\/native-user-reviews$/u.exec(url.pathname);
      if (match === null || decodeURIComponent(match[1]!) !== actor.projectId) return rejection(404, "resource_not_found", "Project was not found.");
      let body;
      if (request["method"] === "GET") {
        if ([...url.searchParams.keys()].length !== 2 || url.searchParams.getAll("artifactId").length !== 1 || url.searchParams.getAll("revisionId").length !== 1) return rejection(400, "invalid_native_review_query", "Select one saved artifact and revision.");
        body = await store.get(nativeUserReviewId(url.searchParams.get("artifactId"), "review.artifactId"), nativeUserReviewId(url.searchParams.get("revisionId"), "review.revisionId"), actor);
      } else if (request["method"] === "POST") {
        if (url.search) return rejection(400, "invalid_native_review_query", "Review submission does not accept query fields.");
        body = await store.submit(request["body"], actor);
      } else return rejection(405, "method_not_allowed", "Personal reviews require GET or POST.");
      return { statusCode: 200, body, headers: { "cache-control": "no-store" } };
    } catch (error) {
      if (error instanceof NativeUserReviewStoreError || error instanceof PlacementMutationError || error instanceof ArtifactLibraryReadError) return rejection(error.statusCode, error.code, error.message);
      if (error instanceof ArtifactValidationError || error instanceof URIError) return rejection(400, "invalid_native_review", "The personal review request is invalid.");
      if (error instanceof PrototypeArtifactStoreError) return rejection(409, "native_review_source_corrupt", "The saved revision cannot be read safely.");
      throw error;
    }
  };
}
