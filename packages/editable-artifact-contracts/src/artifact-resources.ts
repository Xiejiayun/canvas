import { validateArtifactResourceRef, type ArtifactResourceRef } from "@societas/blob-store-contracts";
import { hydratePosterContent, type PosterContentAdmission } from "@societas/poster-core";
import { verifyDocumentAssets } from "@societas/scene-core";
import type { PosterArtifactDocument, SceneArtifactDocument } from "./contracts.js";
import { ArtifactValidationError, plainRecord, validateEditableArtifactDocument } from "./registry.js";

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

function exact(value: Record<string, unknown>, keys: readonly string[], path: string, optional: readonly string[] = []): void {
  if (Object.keys(value).some(key => !keys.includes(key) && !optional.includes(key)) || keys.some(key => !Object.hasOwn(value, key))) {
    throw new ArtifactValidationError(path, "has missing or unexpected fields");
  }
}
function id(value: unknown, path: string): asserts value is string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 240 || [...value].some(char => char.charCodeAt(0) < 32)) throw new ArtifactValidationError(path, "must be a bounded identity");
}
function hash(value: unknown, path: string): asserts value is string {
  if (typeof value !== "string" || !/^sha256:[0-9a-f]{64}$/.test(value)) throw new ArtifactValidationError(path, "must be a canonical SHA-256 hash");
}
export function parseArtifactResourceContext(value: unknown): ArtifactResourceContext {
  const record = plainRecord(value, "resourceContext");
  if (record["kind"] === "upload") { exact(record, ["kind", "uploadId"], "resourceContext"); id(record["uploadId"], "resourceContext.uploadId"); }
  else if (record["kind"] === "revision") { exact(record, ["kind", "artifactId", "revisionId"], "resourceContext"); id(record["artifactId"], "resourceContext.artifactId"); id(record["revisionId"], "resourceContext.revisionId"); }
  else if (record["kind"] === "draft") { exact(record, ["kind", "draftId"], "resourceContext"); id(record["draftId"], "resourceContext.draftId"); }
  else throw new ArtifactValidationError("resourceContext.kind", "is unsupported");
  return structuredClone(record) as ArtifactResourceContext;
}
export function parseArtifactResourceBindings(value: unknown): ArtifactResourceBinding[] {
  if (!Array.isArray(value) || value.length > 512) throw new ArtifactValidationError("resources", "must be a bounded resource binding array");
  const seen = new Set<string>();
  return value.map((entry, index) => {
    const record = plainRecord(entry, `resources[${index}]`); exact(record, ["hash", "source"], `resources[${index}]`);
    hash(record["hash"], `resources[${index}].hash`);
    if (seen.has(record["hash"])) throw new ArtifactValidationError("resources", "must contain unique hashes");
    seen.add(record["hash"]);
    return { hash: record["hash"], source: parseArtifactResourceContext(record["source"]) };
  });
}
export function parseArtifactResourceUpload(value: unknown): ArtifactResourceUpload {
  const record = plainRecord(value, "upload"); exact(record, ["schemaVersion", "uploadId", "resource", "dataBase64"], "upload");
  if (record["schemaVersion"] !== 1) throw new ArtifactValidationError("upload.schemaVersion", "must be 1");
  id(record["uploadId"], "upload.uploadId");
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
export function parseArtifactDraftCheckpoint(value: unknown): ArtifactDraftCheckpoint {
  const record = plainRecord(value, "draft");
  exact(record, ["schemaVersion", "draftId", "mutationId", "expectedDraftVersion", "document", "resources"], "draft", ["baseRevisionId", "editorEditSequence"]);
  if (record["schemaVersion"] !== 1) throw new ArtifactValidationError("draft.schemaVersion", "must be 1");
  id(record["draftId"], "draft.draftId"); id(record["mutationId"], "draft.mutationId");
  if (!Number.isSafeInteger(record["expectedDraftVersion"]) || Number(record["expectedDraftVersion"]) < 0) throw new ArtifactValidationError("draft.expectedDraftVersion", "must be a non-negative version");
  if (Object.hasOwn(record, "baseRevisionId")) id(record["baseRevisionId"], "draft.baseRevisionId");
  if (Object.hasOwn(record, "editorEditSequence") && (!Number.isSafeInteger(record["editorEditSequence"]) || Number(record["editorEditSequence"]) < 0)) throw new ArtifactValidationError("draft.editorEditSequence", "must be a non-negative sequence");
  try { validateEditableArtifactDocument(record["document"]); } catch { throw new ArtifactValidationError("draft.document", "must be a valid editable native document"); }
  if (record["document"].kind !== "poster" && record["document"].kind !== "scene") throw new ArtifactValidationError("draft.document.kind", "requires a native editable document");
  const resources = parseArtifactResourceBindings(record["resources"]);
  return { ...structuredClone(record), resources } as unknown as ArtifactDraftCheckpoint;
}

/** Host authorization must already have constrained read; missing Poster font admission fails closed. */
export async function admitNativeArtifactResources(document: NativeArtifactDocument, read: (resource: ArtifactResourceRef) => Promise<Uint8Array>, posterAdmission: PosterContentAdmission = {}): Promise<void> {
  validateEditableArtifactDocument(document);
  if (document.kind === "poster") await hydratePosterContent(document.content, read, posterAdmission);
  else await verifyDocumentAssets(document.content, read);
}
