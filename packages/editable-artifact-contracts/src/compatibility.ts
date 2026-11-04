import type { ArtifactClientCapabilities, ArtifactDocumentRead } from "./contracts.js";
import { isArtifactKind } from "./metadata.js";
import { ArtifactValidationError, plainRecord, validateEditableArtifactDocument } from "./registry.js";

/** Validate before cloning so getters, non-JSON values and cycles cannot change a payload. */
function assertJson(value: unknown, path: string, ancestors = new Set<object>(), depth = 0): void {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number" && Number.isFinite(value)) return;
  if (typeof value !== "object" || value === null || depth > 64 || ancestors.has(value)) {
    throw new ArtifactValidationError(path, "must be finite, acyclic JSON with at most 64 nesting levels");
  }
  ancestors.add(value);
  if (Array.isArray(value)) {
    if (![Array.prototype, null].includes(Object.getPrototypeOf(value))) {
      throw new ArtifactValidationError(path, "must be a plain JSON array");
    }
    if (Reflect.ownKeys(value).length !== value.length + 1) throw new ArtifactValidationError(path, "must be a dense JSON array without extra fields");
    for (let i = 0; i < value.length; i++) {
      const property = Object.getOwnPropertyDescriptor(value, String(i));
      if (property === undefined || !property.enumerable || !("value" in property)) throw new ArtifactValidationError(path, "must contain data values");
      assertJson(property.value, `${path}[${i}]`, ancestors, depth + 1);
    }
  } else {
    for (const [key, child] of Object.entries(plainRecord(value, path))) assertJson(child, `${path}.${key}`, ancestors, depth + 1);
  }
  ancestors.delete(value);
}

export function readArtifactDocument(value: unknown): ArtifactDocumentRead {
  assertJson(value, "document");
  const record = plainRecord(value, "document");
  if (new TextEncoder().encode(JSON.stringify(record)).byteLength > 32 * 1024 * 1024) {
    throw new ArtifactValidationError("document", "exceeds the 32 MiB read envelope");
  }
  const kind = record["kind"], schemaVersion = record["schemaVersion"];
  if (typeof kind !== "string" || !/^[a-z][a-z0-9-]{0,63}$/.test(kind)
    || typeof schemaVersion !== "number" || !Number.isSafeInteger(schemaVersion) || schemaVersion < 1) {
    throw new ArtifactValidationError("document", "requires a kind and a positive schemaVersion");
  }
  if (isArtifactKind(kind) && schemaVersion === 1) {
    validateEditableArtifactDocument(record);
    return { status: "supported", document: structuredClone(record) };
  }
  const artifactId = record["prototypeId"], name = record["name"];
  if (typeof artifactId !== "string" || artifactId.length === 0 || artifactId.length > 1024
    || typeof name !== "string" || name.length === 0 || name.length > 1024) {
    throw new ArtifactValidationError("document", "requires an artifact identity and name");
  }
  return { status: "unsupported", kind, schemaVersion, artifactId, name, raw: structuredClone(record) };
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
