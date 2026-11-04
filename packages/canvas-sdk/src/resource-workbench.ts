import type { CanvasArtifactRecord, CanvasArtifactRevision, CanvasJsonObject } from "./index.js";

/** These methods transport supported envelopes; unknown documents remain read-only JSON. */
export const CANVAS_ARTIFACT_CAPABILITIES = {
  protocolVersion: 1,
  documentVersions: { ui: [1], html: [1], diagram: [1], blank: [1], poster: [1], scene: [1] },
  sceneContentVersions: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
} as const;
export interface CanvasPlacementTarget { placementId: string; artifactId: string; revisionId: string; elementRevision: number }
export interface CanvasPlacementSource { artifactId: string; revisionId: string }
export interface CanvasNewPlacement { placementId: string; x: number; y: number; width: number; height: number; parentId?: string }
export interface CanvasResourceRef { kind: "canvas-resource"; hash: string; mediaType: string; sizeBytes: number }
export type CanvasResourceContext = { kind: "upload"; uploadId: string } | { kind: "revision"; artifactId: string; revisionId: string } | { kind: "draft"; draftId: string };
export interface CanvasResourceBinding { hash: string; source: CanvasResourceContext }
export type CanvasArtifactMutation = { mutationId: string; clientTimestamp: string } & (
  | { operation: "create"; document: CanvasJsonObject; placement: CanvasNewPlacement; resources: CanvasResourceBinding[] }
  | { operation: "save"; target: CanvasPlacementTarget; expectedHeadRevisionId: string; document: CanvasJsonObject; resources: CanvasResourceBinding[]; keepPreviousPlacement?: CanvasNewPlacement }
  | { operation: "place"; source: CanvasPlacementSource; placement: CanvasNewPlacement }
  | { operation: "fork"; source: CanvasPlacementSource; placement: CanvasNewPlacement; name?: string }
  | { operation: "pin"; target: CanvasPlacementTarget; revisionId: string }
  | { operation: "remove"; target: CanvasPlacementTarget }
  | { operation: "update"; target: CanvasPlacementTarget; patch: { x?: number; y?: number; width?: number; height?: number; locked?: boolean; bookmarked?: boolean } }
  | { operation: "restore"; target: CanvasPlacementTarget; expectedHeadRevisionId: string; sourceRevisionId: string }
);
export interface CanvasArtifactMutationResult {
  schemaVersion: 1; mutationId: string; operation: CanvasArtifactMutation["operation"]; replayed: boolean; changed: boolean;
  transactionId: string | null; boardRevision: number; placement: CanvasJsonObject | null;
  artifact?: CanvasArtifactRecord; revision?: CanvasArtifactRevision; forkedFrom?: CanvasPlacementSource;
}
export interface CanvasResourceLibraryItem {
  artifactId: string; kind: string; name: string; headRevisionId: string; revisionNumber: number; createdAt: string; updatedAt: string;
  documentSupport: "editable" | "readonly" | "unsupported";
  capabilities: { read: true; place: boolean; fork: boolean; pin: boolean };
  placements: Array<{ boardId: string; placementId: string; revisionId: string }>;
}
export interface CanvasLibraryPageOptions { limit?: number; cursor?: string }
export interface CanvasBoardHistoryMutation { mutationId: string; originalTransactionId: string; expectedTransactionId: string }

export function resourceContextQuery(source: CanvasResourceContext): string {
  if (!source || typeof source !== "object") throw new TypeError("A resource context is required.");
  const keys = source.kind === "revision" ? ["artifactId", "revisionId"] : source.kind === "upload" ? ["uploadId"] : source.kind === "draft" ? ["draftId"] : [];
  if (!keys.length || Object.keys(source).length !== keys.length + 1) throw new TypeError("Unknown resource context.");
  const query = new URLSearchParams();
  for (const key of keys) {
    const value = (source as unknown as Record<string, unknown>)[key];
    if (typeof value !== "string" || !value.trim() || value.length > 240) throw new TypeError("Invalid resource context identity.");
    query.set(key, value);
  }
  return query.toString();
}
export function libraryQuery(page: CanvasLibraryPageOptions): string {
  const query = new URLSearchParams();
  if (page.limit !== undefined) {
    if (!Number.isSafeInteger(page.limit) || page.limit < 1 || page.limit > 100) throw new TypeError("Library limit must be between 1 and 100.");
    query.set("limit", String(page.limit));
  }
  if (page.cursor !== undefined) {
    if (typeof page.cursor !== "string" || !page.cursor || page.cursor.length > 4096) throw new TypeError("Invalid library cursor.");
    query.set("cursor", page.cursor);
  }
  return query.size ? `?${query}` : "";
}
