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
import { assertPosterResourceOrigins } from "./resource-origins.js";

export class ArtifactValidationError extends Error {
  constructor(public readonly path: string, message: string) {
    super(`${path}: ${message}`);
    this.name = "ArtifactValidationError";
  }
}

export function plainRecord(value: unknown, path: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new ArtifactValidationError(path, "must be a plain object");
  }
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== "string" || descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
      throw new ArtifactValidationError(path, "must contain only enumerable JSON data fields");
    }
  }
  return value as Record<string, unknown>;
}

function nativeEnvelope(value: Record<string, unknown>): void {
  const keys = ["schemaVersion", "kind", "prototypeId", "name", "createdAt", "updatedAt", "content"];
  if (value["kind"] === "poster" && Object.hasOwn(value, "resourceOrigins")) keys.push("resourceOrigins");
  if (Object.keys(value).length !== keys.length || Object.keys(value).some(key => !keys.includes(key))) {
    throw new ArtifactValidationError("document", "has missing or unexpected fields");
  }
  if (value["schemaVersion"] !== 1) throw new ArtifactValidationError("document.schemaVersion", "must be 1");
  for (const key of ["prototypeId", "name"]) {
    if (typeof value[key] !== "string" || value[key].length === 0 || value[key].length > 1024) {
      throw new ArtifactValidationError(`document.${key}`, "must be a non-empty string of at most 1024 characters");
    }
  }
  for (const key of ["createdAt", "updatedAt"]) {
    const date = value[key];
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(date)
      || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString() !== date.replace(/Z$/, date.includes(".") ? "Z" : ".000Z")) {
      throw new ArtifactValidationError(`document.${key}`, "must be a valid ISO UTC timestamp");
    }
  }
  if (Date.parse(value["updatedAt"] as string) < Date.parse(value["createdAt"] as string)) {
    throw new ArtifactValidationError("document.updatedAt", "must not precede createdAt");
  }
}

export function validateEditableArtifactDocument(value: unknown): asserts value is EditableArtifactDocument {
  const record = plainRecord(value, "document");
  if (record["kind"] === "poster") {
    nativeEnvelope(record);
    assertPosterContent(record["content"]);
    if (Object.hasOwn(record, "resourceOrigins")) assertPosterResourceOrigins(record["resourceOrigins"], record["content"]);
  } else if (record["kind"] === "scene") {
    nativeEnvelope(record);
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
