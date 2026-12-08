import type { ArtifactResourceRef } from "@societas/blob-store-contracts";
import {
  validatePrototypeArtifactDocument, validateArtifactRecordEnvelope, validateArtifactRevisionEnvelope,
} from "@societas/prototype-artifacts";
import { assertPosterContent } from "@societas/poster-core";
import { validateDocument as validateSceneDocument } from "@societas/scene-core";
import type {
  ArtifactDefinition, ArtifactKind, DocumentByKind, EditableArtifactDocument,
  EditableArtifactRecord, EditableArtifactRevisionRecord,
} from "./contracts.js";
import { ARTIFACT_KINDS, ARTIFACT_METADATA, isArtifactKind } from "./metadata.js";
import { assertNativeEnvelope } from "./envelope-read.js";
import { assertPosterResourceOrigins } from "./resource-origins.js";
import { ArtifactValidationError, plainRecord } from "./validation-primitives.js";

export { ArtifactValidationError, plainRecord } from "./validation-primitives.js";

export function validateEditableArtifactDocument(value: unknown): asserts value is EditableArtifactDocument {
  const record = plainRecord(value, "document");
  if (record["kind"] === "poster") {
    assertNativeEnvelope(record);
    assertPosterContent(record["content"]);
    if (Object.hasOwn(record, "resourceOrigins")) assertPosterResourceOrigins(record["resourceOrigins"], record["content"]);
  } else if (record["kind"] === "scene") {
    assertNativeEnvelope(record);
    const document = validateSceneDocument(record["content"]);
    for (const [id, asset] of Object.entries(document.scene.assets)) {
      if (asset.blob === null) throw new ArtifactValidationError(`document.content.scene.assets.${id}.blob`, "must be uploaded before saving a revision");
      if (asset.blob.hash !== `sha256:${asset.sha256}`) {
        throw new ArtifactValidationError(`document.content.scene.assets.${id}.blob`, "must match the GLB checksum");
      }
    }
  } else {
    validatePrototypeArtifactDocument(value);
  }
}

export function validateEditableArtifactRecord(value: unknown): asserts value is EditableArtifactRecord {
  validateArtifactRecordEnvelope(value, ARTIFACT_KINDS);
}

export function validateEditableArtifactRevisionRecord(value: unknown): asserts value is EditableArtifactRevisionRecord {
  validateArtifactRevisionEnvelope(value, validateEditableArtifactDocument);
}

export function collectArtifactResourceRefs(document: EditableArtifactDocument): ArtifactResourceRef[] {
  validateEditableArtifactDocument(document);
  const refs = document.kind === "poster" ? Object.values(document.content.resources)
    : document.kind === "scene" ? Object.values(document.content.scene.assets).map(asset => asset.blob!) : [];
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

function define<K extends ArtifactKind>(kind: K): ArtifactDefinition<K> {
  return Object.freeze({
    kind,
    ...ARTIFACT_METADATA[kind],
    validate(value: unknown): DocumentByKind[K] {
      validateEditableArtifactDocument(value);
      if (value.kind !== kind) throw new ArtifactValidationError("document.kind", `must be ${kind}`);
      return value as DocumentByKind[K];
    },
    collectResourceRefs: collectArtifactResourceRefs,
  });
}

const definitions = Object.freeze({
  ui: define("ui"), html: define("html"), diagram: define("diagram"), blank: define("blank"),
  poster: define("poster"), scene: define("scene"),
});

/** Fixed build-time dispatch; untrusted strings can never load modules. */
export function getArtifactDefinition<K extends ArtifactKind>(kind: K): ArtifactDefinition<K> {
  if (!isArtifactKind(kind)) throw new ArtifactValidationError("kind", "is unsupported");
  return definitions[kind] as ArtifactDefinition<K>;
}

export function assertArtifactPlacementType(document: EditableArtifactDocument, elementType: string): void {
  validateEditableArtifactDocument(document);
  if (ARTIFACT_METADATA[document.kind].boardElementType !== elementType) {
    throw new ArtifactValidationError("placement.type", `does not match ${document.kind}`);
  }
}
