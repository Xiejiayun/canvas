import type { ArtifactClientCapabilities, ArtifactDocumentRead } from "./contracts.js";
import { assertJson } from "./envelope-read.js";
import { isArtifactKind } from "./metadata.js";
import { ArtifactValidationError, plainRecord, validateEditableArtifactDocument } from "./registry.js";

export interface ReadArtifactDocumentOptions {
  /**
   * Set to true only when reading freshly parsed JSONB objects from trusted
   * persistence (e.g. Postgres `pg` query results) where the object is already
   * an unaliased plain JSON tree within the database storage limit. Skips the
   * redundant `assertJson` getter/cycle walk, `JSON.stringify` + `TextEncoder`
   * byte-size check, and defensive `structuredClone` while still performing the
   * exact same domain schema validation and returning the exact same shape.
   */
  trustedSource?: boolean;
}

export function readArtifactDocument(value: unknown, options?: ReadArtifactDocumentOptions): ArtifactDocumentRead {
  const trusted = options?.trustedSource === true;
  let record: Record<string, unknown>;
  if (trusted) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new ArtifactValidationError("document", "must be a plain object");
    }
    record = value as Record<string, unknown>;
  } else {
    assertJson(value, "document");
    record = plainRecord(value, "document");
    if (new TextEncoder().encode(JSON.stringify(record)).byteLength > 32 * 1024 * 1024) {
      throw new ArtifactValidationError("document", "exceeds the 32 MiB read envelope");
    }
  }
  const kind = record["kind"], schemaVersion = record["schemaVersion"];
  if (typeof kind !== "string" || !/^[a-z][a-z0-9-]{0,63}$/.test(kind)
    || typeof schemaVersion !== "number" || !Number.isSafeInteger(schemaVersion) || schemaVersion < 1) {
    throw new ArtifactValidationError("document", "requires a kind and a positive schemaVersion");
  }
  if (isArtifactKind(kind) && schemaVersion === 1) {
    validateEditableArtifactDocument(record);
    return { status: "supported", document: trusted ? record : structuredClone(record) };
  }
  const artifactId = record["prototypeId"], name = record["name"];
  if (typeof artifactId !== "string" || artifactId.length === 0 || artifactId.length > 1024
    || typeof name !== "string" || name.length === 0 || name.length > 1024) {
    throw new ArtifactValidationError("document", "requires an artifact identity and name");
  }
  return { status: "unsupported", kind, schemaVersion, artifactId, name, raw: trusted ? record : structuredClone(record) };
}

/** Convenience wrapper for trusted Postgres JSONB reads (skips redundant JSON re-serialization & deep clone). */
export function inspectTrustedArtifactDocument(value: unknown): ArtifactDocumentRead {
  return readArtifactDocument(value, { trustedSource: true });
}

export function validateArtifactClientCapabilities(value: unknown): asserts value is ArtifactClientCapabilities {
  assertJson(value, "capabilities");
  const record = plainRecord(value, "capabilities");
  if (Object.keys(record).some(key => !["documentVersions", "protocolVersion", "sceneContentVersions"].includes(key)) || record["protocolVersion"] !== 1) {
    throw new ArtifactValidationError("capabilities", "requires protocolVersion 1 and documentVersions");
  }
  const versions = plainRecord(record["documentVersions"], "capabilities.documentVersions");
  const sceneVersions = record["sceneContentVersions"];
  if (sceneVersions !== undefined && (!Array.isArray(sceneVersions) || sceneVersions.length > 32
    || sceneVersions.some(version => !Number.isSafeInteger(version) || version < 1) || new Set(sceneVersions).size !== sceneVersions.length)) {
    throw new ArtifactValidationError("capabilities.sceneContentVersions", "must declare unique positive Scene content versions");
  }
  for (const [kind, schemas] of Object.entries(versions)) {
    if (!isArtifactKind(kind) || !Array.isArray(schemas) || schemas.length > 32
      || schemas.some(schema => !Number.isSafeInteger(schema) || schema < 1) || new Set(schemas).size !== schemas.length) {
      throw new ArtifactValidationError(`capabilities.documentVersions.${kind}`, "must declare unique positive schema versions for a supported kind");
    }
  }
}

export class ArtifactUpgradeRequiredError extends Error {
  readonly code = "artifact_client_upgrade_required";
  constructor(public readonly kind: string, public readonly schemaVersion: number) {
    super(`This workspace contains ${kind} schema ${schemaVersion}; upgrade the client before writing.`);
    this.name = "ArtifactUpgradeRequiredError";
  }
}

/** Call at the trusted write boundary with every pinned workspace document.
 * Absence identifies old clients. Unknown documents always keep this host read-only.
 */
export function assertArtifactClientCanWrite(capabilities: unknown, documents: readonly unknown[]): void {
  if (capabilities !== undefined) validateArtifactClientCapabilities(capabilities);
  for (const value of documents) {
    const result = readArtifactDocument(value);
    if (result.status === "unsupported") throw new ArtifactUpgradeRequiredError(result.kind, result.schemaVersion);
    const { kind, schemaVersion } = result.document;
    const supported = capabilities === undefined ? kind !== "poster" && kind !== "scene"
      : capabilities.documentVersions[kind]?.includes(schemaVersion) === true;
    if (!supported) throw new ArtifactUpgradeRequiredError(kind, schemaVersion);
    if (result.document.kind === "scene" && !(capabilities?.sceneContentVersions ?? [1]).includes(result.document.content.version)) {
      throw new ArtifactUpgradeRequiredError("scene-content", result.document.content.version);
    }
  }
}
