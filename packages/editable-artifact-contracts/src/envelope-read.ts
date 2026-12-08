import type { ArtifactDocumentRead, EditableArtifactDocument } from "./contracts.js";
import { isArtifactKind } from "./metadata.js";
import { ArtifactValidationError, plainRecord } from "./validation-primitives.js";

/** Validate before cloning so getters, non-JSON values and cycles cannot change a payload. */
export function assertJson(value: unknown, path: string, ancestors = new Set<object>(), depth = 0): void {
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

/** Validates the shared native artifact envelope without loading domain engines. */
export function assertNativeEnvelope(value: Record<string, unknown>): void {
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

/**
 * Browser-safe synchronous envelope reader for server-validated artifact reads.
 * Checks JSON safety, 32 MiB limit, kind/schemaVersion, and native envelope shape
 * without importing `@societas/poster-core`, `@societas/scene-core`, or HTML parsers.
 * Full domain validation runs server-side on write and in lazy editor chunks when opened.
 */
export function readBrowserArtifactDocument(value: unknown): ArtifactDocumentRead {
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
    if (kind === "poster" || kind === "scene") {
      assertNativeEnvelope(record);
      const content = plainRecord(record["content"], "document.content");
      if (kind === "poster") {
        if (content["format"] !== "canvas-poster/1" || content["scene"] === null || typeof content["scene"] !== "object" || content["resources"] === null || typeof content["resources"] !== "object") {
          throw new ArtifactValidationError("document.content", "must be a Poster content envelope");
        }
      } else {
        if (typeof content["version"] !== "number" || !Number.isSafeInteger(content["version"]) || content["version"] < 1 || content["scene"] === null || typeof content["scene"] !== "object") {
          throw new ArtifactValidationError("document.content", "must be a Scene content envelope");
        }
      }
    } else {
      const artifactId = record["prototypeId"], name = record["name"];
      if (typeof artifactId !== "string" || artifactId.length === 0 || artifactId.length > 1024
        || typeof name !== "string" || name.length === 0 || name.length > 1024) {
        throw new ArtifactValidationError("document", "requires an artifact identity and name");
      }
    }
    return { status: "supported", document: structuredClone(record) as unknown as EditableArtifactDocument };
  }
  const artifactId = record["prototypeId"], name = record["name"];
  if (typeof artifactId !== "string" || artifactId.length === 0 || artifactId.length > 1024
    || typeof name !== "string" || name.length === 0 || name.length > 1024) {
    throw new ArtifactValidationError("document", "requires an artifact identity and name");
  }
  return { status: "unsupported", kind, schemaVersion, artifactId, name, raw: structuredClone(record) };
}
