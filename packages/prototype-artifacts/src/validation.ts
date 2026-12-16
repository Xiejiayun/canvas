import type {
  HtmlPrototypeDocument,
  PrototypeArtifactDocument,
  PrototypeArtifactRecord,
  PrototypeArtifactRevisionRecord,
} from "./contracts.js";
import { prepareHtmlSources } from "./html-sources.js";
import {
  MAX_HTML_APP_BYTES,
  MAX_HTML_APP_FILES,
  PrototypeArtifactValidationError,
  parseHtmlAppPurpose,
  validateGeneratedSourceFiles,
  validatePrototypeArtifactDocumentLight,
} from "./light-validation.js";

export {
  MAX_HTML_APP_BYTES,
  MAX_HTML_APP_FILES,
  PrototypeArtifactValidationError,
  parseHtmlAppPurpose,
  validateGeneratedSourceFiles,
};

function fail(path: string, message: string): never {
  throw new PrototypeArtifactValidationError(path, message);
}

function object(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail(path, "must be an object");
  }
  return value as Record<string, unknown>;
}

function closed(value: Record<string, unknown>, keys: readonly string[], path: string): void {
  const allowed = new Set(keys);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail(`${path}.${key}`, "is not allowed");
  }
}

function string(value: Record<string, unknown>, key: string, path: string): string {
  const field = value[key];
  if (typeof field !== "string" || field.length === 0) fail(`${path}.${key}`, "must be a non-empty string");
  return field;
}

function optionalString(value: Record<string, unknown>, key: string, path: string): string | undefined {
  const field = value[key];
  if (field === undefined) return undefined;
  if (typeof field !== "string" || field.length === 0) fail(`${path}.${key}`, "must be a non-empty string");
  return field;
}

function integer(value: Record<string, unknown>, key: string, path: string): number {
  const field = value[key];
  if (typeof field !== "number" || !Number.isFinite(field)) fail(`${path}.${key}`, "must be a finite number");
  if (!Number.isSafeInteger(field) || field < 1) fail(`${path}.${key}`, "must be a positive safe integer");
  return field;
}

export function validatePrototypeArtifactDocument(input: unknown): asserts input is PrototypeArtifactDocument {
  validatePrototypeArtifactDocumentLight(input);
  if (input.kind === "html") {
    prepareHtmlSources(input as HtmlPrototypeDocument);
  }
}

export function validatePrototypeArtifactRecord(input: unknown): asserts input is PrototypeArtifactRecord {
  validateArtifactRecordEnvelope(input, ["ui", "html", "diagram", "blank"]);
}

/** Shared immutable-record envelope; domain validators own the supported kind set. */
export function validateArtifactRecordEnvelope(input: unknown, supportedKinds: readonly string[]): void {
  const value = object(input, "artifact");
  closed(value, ["artifactId", "projectId", "kind", "currentRevisionId", "createdBy", "createdAt", "deletedAt"], "artifact");
  string(value, "artifactId", "artifact");
  string(value, "projectId", "artifact");
  const kind = string(value, "kind", "artifact");
  if (!supportedKinds.includes(kind)) fail("artifact.kind", "is unsupported");
  string(value, "currentRevisionId", "artifact");
  string(value, "createdBy", "artifact");
  string(value, "createdAt", "artifact");
  optionalString(value, "deletedAt", "artifact");
}

export function validatePrototypeArtifactRevisionRecord(input: unknown): asserts input is PrototypeArtifactRevisionRecord {
  validateArtifactRevisionEnvelope(input, validatePrototypeArtifactDocument);
}

/** Shares lineage checks without widening the legacy document write validator. */
export function validateArtifactRevisionEnvelope<T extends { prototypeId: string }>(
  input: unknown,
  validateDocument: (document: unknown) => asserts document is T,
): void {
  const value = object(input, "revision");
  closed(value, ["revisionId", "artifactId", "projectId", "revisionNumber", "parentRevisionId", "restoredFromRevisionId", "variant", "status", "document", "contentHash", "createdBy", "createdAt"], "revision");
  const revisionId = string(value, "revisionId", "revision");
  string(value, "artifactId", "revision");
  string(value, "projectId", "revision");
  integer(value, "revisionNumber", "revision");
  const parentRevisionId = optionalString(value, "parentRevisionId", "revision");
  const restoredFromRevisionId = optionalString(value, "restoredFromRevisionId", "revision");
  if (value["variant"] !== undefined) {
    const variant = object(value["variant"], "revision.variant");
    closed(variant, ["branchId", "baseArtifactRevisionId", "baseContentHash", "modelRoute"], "revision.variant");
    string(variant, "branchId", "revision.variant");
    string(variant, "baseArtifactRevisionId", "revision.variant");
    string(variant, "baseContentHash", "revision.variant");
    const route = object(variant["modelRoute"], "revision.variant.modelRoute");
    closed(route, ["providerId", "modelId", "displayName"], "revision.variant.modelRoute");
    string(route, "providerId", "revision.variant.modelRoute");
    string(route, "modelId", "revision.variant.modelRoute");
    string(route, "displayName", "revision.variant.modelRoute");
  }
  const status = string(value, "status", "revision");
  if (status !== "draft" && status !== "kept") fail("revision.status", "is unsupported");
  if (restoredFromRevisionId !== undefined) {
    if (parentRevisionId === undefined) fail("revision.parentRevisionId", "is required for a restored revision");
    if (restoredFromRevisionId === revisionId || restoredFromRevisionId === parentRevisionId) {
      fail("revision.restoredFromRevisionId", "must reference an older non-parent revision");
    }
    if (status !== "kept") fail("revision.status", "restored revisions must be kept");
  }
  validateDocument(value["document"]);
  string(value, "contentHash", "revision");
  string(value, "createdBy", "revision");
  string(value, "createdAt", "revision");
  const document = value["document"] as T;
  if (document.prototypeId !== value["artifactId"]) fail("revision.document.prototypeId", "must match artifactId");
}
