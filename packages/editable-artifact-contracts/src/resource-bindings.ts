import { validateArtifactResourceRef, type ArtifactResourceRef } from "@societas/blob-store-contracts";
import type { PosterArtifactDocument, SceneArtifactDocument } from "./contracts.js";
import { ArtifactValidationError, plainRecord } from "./validation-primitives.js";

export const ARTIFACT_RESOURCE_MAX_BYTES = 8 * 1024 * 1024;
export const ARTIFACT_RESOURCE_MEDIA_TYPES = ["image/png", "image/jpeg", "image/webp", "font/ttf", "font/otf", "font/woff2", "model/gltf-binary"] as const;
export type NativeArtifactDocument = PosterArtifactDocument | SceneArtifactDocument;

/** A resource hash alone is not permission. Upload and draft contexts belong to the authenticated actor. */
export type ArtifactResourceContext =
  | { kind: "upload"; uploadId: string }
  | { kind: "revision"; artifactId: string; revisionId: string }
  | { kind: "draft"; draftId: string };
export interface ArtifactResourceBinding { hash: string; source: ArtifactResourceContext }
export interface ArtifactResourceUpload {
  schemaVersion: 1;
  uploadId: string;
  resource: ArtifactResourceRef;
  dataBase64: string;
}
export interface ArtifactResourceUploadResult {
  schemaVersion: 1;
  uploadId: string;
  resource: ArtifactResourceRef;
  expiresAt: string;
  replayed: boolean;
}
export interface ArtifactDraftCheckpoint {
  schemaVersion: 1;
  draftId: string;
  mutationId: string;
  expectedDraftVersion: number;
  editorEditSequence?: number;
  baseRevisionId?: string;
  document: NativeArtifactDocument;
  resources: ArtifactResourceBinding[];
}
export interface ArtifactDraftCheckpointResult {
  schemaVersion: 1;
  draftId: string;
  draftVersion: number;
  updatedAt: string;
  expiresAt: string;
  replayed: boolean;
}
export interface ArtifactDraftRead {
  schemaVersion: 1;
  draftId: string;
  draftVersion: number;
  artifactId: string;
  editorEditSequence?: number;
  baseRevisionId?: string;
  document: NativeArtifactDocument;
  resources: ArtifactResourceRef[];
  updatedAt: string;
  expiresAt: string;
}

export function exactResourceFields(value: Record<string, unknown>, keys: readonly string[], path: string, optional: readonly string[] = []): void {
  if (Object.keys(value).some(key => !keys.includes(key) && !optional.includes(key)) || keys.some(key => !Object.hasOwn(value, key))) {
    throw new ArtifactValidationError(path, "has missing or unexpected fields");
  }
}
export function resourceIdentity(value: unknown, path: string): asserts value is string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 240 || [...value].some(char => char.charCodeAt(0) < 32)) throw new ArtifactValidationError(path, "must be a bounded identity");
}
export function resourceHash(value: unknown, path: string): asserts value is string {
  if (typeof value !== "string" || !/^sha256:[0-9a-f]{64}$/.test(value)) throw new ArtifactValidationError(path, "must be a canonical SHA-256 hash");
}
export function parseArtifactResourceContext(value: unknown): ArtifactResourceContext {
  const record = plainRecord(value, "resourceContext");
  if (record["kind"] === "upload") { exactResourceFields(record, ["kind", "uploadId"], "resourceContext"); resourceIdentity(record["uploadId"], "resourceContext.uploadId"); }
  else if (record["kind"] === "revision") { exactResourceFields(record, ["kind", "artifactId", "revisionId"], "resourceContext"); resourceIdentity(record["artifactId"], "resourceContext.artifactId"); resourceIdentity(record["revisionId"], "resourceContext.revisionId"); }
  else if (record["kind"] === "draft") { exactResourceFields(record, ["kind", "draftId"], "resourceContext"); resourceIdentity(record["draftId"], "resourceContext.draftId"); }
  else throw new ArtifactValidationError("resourceContext.kind", "is unsupported");
  return structuredClone(record) as ArtifactResourceContext;
}
export function parseArtifactResourceBindings(value: unknown): ArtifactResourceBinding[] {
  if (!Array.isArray(value) || value.length > 512) throw new ArtifactValidationError("resources", "must be a bounded resource binding array");
  const seen = new Set<string>();
  return value.map((entry, index) => {
    const record = plainRecord(entry, `resources[${index}]`); exactResourceFields(record, ["hash", "source"], `resources[${index}]`);
    resourceHash(record["hash"], `resources[${index}].hash`);
    if (seen.has(record["hash"])) throw new ArtifactValidationError("resources", "must contain unique hashes");
    seen.add(record["hash"]);
    return { hash: record["hash"], source: parseArtifactResourceContext(record["source"]) };
  });
}
export function collectNativeResourceRefs(document: NativeArtifactDocument): ArtifactResourceRef[] {
  const refs = document.kind === "poster"
    ? Object.values(document.content.resources)
    : Object.values(document.content.scene.assets).map(asset => asset.blob!);
  const unique = new Map<string, ArtifactResourceRef>();
  for (const ref of refs) {
    const previous = unique.get(ref.hash);
    if (previous !== undefined && (previous.mediaType !== ref.mediaType || previous.sizeBytes !== ref.sizeBytes)) {
      throw new ArtifactValidationError("document.resources", "one hash cannot describe different resource metadata");
    }
    unique.set(ref.hash, { ...ref });
  }
  return [...unique.values()].sort((a, b) => a.hash.localeCompare(b.hash));
}

export function parseArtifactResourceUpload(value: unknown): ArtifactResourceUpload {
  const record = plainRecord(value, "upload"); exactResourceFields(record, ["schemaVersion", "uploadId", "resource", "dataBase64"], "upload");
  if (record["schemaVersion"] !== 1) throw new ArtifactValidationError("upload.schemaVersion", "must be 1");
  resourceIdentity(record["uploadId"], "upload.uploadId");
  try { validateArtifactResourceRef(record["resource"]); } catch { throw new ArtifactValidationError("upload.resource", "is invalid"); }
  const resource = record["resource"];
  if (resource.sizeBytes < 1 || resource.sizeBytes > ARTIFACT_RESOURCE_MAX_BYTES || !(ARTIFACT_RESOURCE_MEDIA_TYPES as readonly string[]).includes(resource.mediaType)) {
    throw new ArtifactValidationError("upload.resource", "requires a supported native media type and at most 8 MiB");
  }
  if (typeof record["dataBase64"] !== "string" || record["dataBase64"].length !== Math.ceil(resource.sizeBytes / 3) * 4
    || !/^[A-Za-z0-9+/]+={0,2}$/.test(record["dataBase64"])) {
    throw new ArtifactValidationError("upload.dataBase64", "must be canonical base64 matching the declared byte length");
  }
  return structuredClone(record) as unknown as ArtifactResourceUpload;
}
