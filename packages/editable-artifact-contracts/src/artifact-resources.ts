import type { ArtifactResourceRef } from "@societas/blob-store-contracts";
import { hydratePosterContent, type PosterContentAdmission } from "@societas/poster-core";
import { verifyDocumentAssets } from "@societas/scene-core";
import { ArtifactValidationError, plainRecord, validateEditableArtifactDocument } from "./registry.js";
import {
  exactResourceFields,
  parseArtifactResourceBindings,
  resourceIdentity,
  type ArtifactDraftCheckpoint,
  type NativeArtifactDocument,
} from "./resource-bindings.js";

export {
  ARTIFACT_RESOURCE_MAX_BYTES,
  ARTIFACT_RESOURCE_MEDIA_TYPES,
  parseArtifactResourceContext,
  parseArtifactResourceBindings,
  parseArtifactResourceUpload,
  type NativeArtifactDocument,
  type ArtifactResourceContext,
  type ArtifactResourceBinding,
  type ArtifactResourceUpload,
  type ArtifactResourceUploadResult,
  type ArtifactDraftCheckpoint,
  type ArtifactDraftCheckpointResult,
  type ArtifactDraftRead,
} from "./resource-bindings.js";

export function parseArtifactDraftCheckpoint(value: unknown): ArtifactDraftCheckpoint {
  const record = plainRecord(value, "draft");
  exactResourceFields(record, ["schemaVersion", "draftId", "mutationId", "expectedDraftVersion", "document", "resources"], "draft", ["baseRevisionId", "editorEditSequence"]);
  if (record["schemaVersion"] !== 1) throw new ArtifactValidationError("draft.schemaVersion", "must be 1");
  resourceIdentity(record["draftId"], "draft.draftId"); resourceIdentity(record["mutationId"], "draft.mutationId");
  if (!Number.isSafeInteger(record["expectedDraftVersion"]) || Number(record["expectedDraftVersion"]) < 0) throw new ArtifactValidationError("draft.expectedDraftVersion", "must be a non-negative version");
  if (Object.hasOwn(record, "baseRevisionId")) resourceIdentity(record["baseRevisionId"], "draft.baseRevisionId");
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
