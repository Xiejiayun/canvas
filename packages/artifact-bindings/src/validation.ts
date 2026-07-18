import type { ArtifactBinding, CodeSymbolReference } from "./contracts.js";

export type ArtifactBindingValidationCode =
  | "invalid_type"
  | "missing_field"
  | "unexpected_field"
  | "invalid_value"
  | "invariant_violation";

export class ArtifactBindingValidationError extends Error {
  readonly code: ArtifactBindingValidationCode;
  readonly path: string;

  constructor(code: ArtifactBindingValidationCode, path: string, message: string) {
    super(`${path}: ${message}`);
    this.name = "ArtifactBindingValidationError";
    this.code = code;
    this.path = path;
  }
}

function fail(code: ArtifactBindingValidationCode, path: string, message: string): never {
  throw new ArtifactBindingValidationError(code, path, message);
}

function object(input: unknown, path: string): Record<string, unknown> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    fail("invalid_type", path, "must be an object");
  }
  return input as Record<string, unknown>;
}

function closed(value: Record<string, unknown>, keys: readonly string[], path: string): void {
  const allowed = new Set(keys);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail("unexpected_field", `${path}.${key}`, "is not allowed");
  }
}

function requiredString(value: Record<string, unknown>, key: string, path: string): string {
  const field = value[key];
  if (field === undefined) fail("missing_field", `${path}.${key}`, "is required");
  if (typeof field !== "string" || field.length === 0) {
    fail("invalid_type", `${path}.${key}`, "must be a non-empty string");
  }
  return field;
}

function optionalString(value: Record<string, unknown>, key: string, path: string): string | undefined {
  const field = value[key];
  if (field === undefined) return undefined;
  if (typeof field !== "string" || field.length === 0) {
    fail("invalid_type", `${path}.${key}`, "must be a non-empty string");
  }
  return field;
}

function isoDate(value: Record<string, unknown>, key: string, path: string): string {
  const field = requiredString(value, key, path);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(field) || Number.isNaN(Date.parse(field))) {
    fail("invalid_value", `${path}.${key}`, "must be an ISO UTC timestamp");
  }
  return field;
}

function fingerprint(input: unknown, path: string): string {
  if (typeof input !== "string" || !/^sha256:[a-f0-9]{64}$/.test(input)) {
    fail("invalid_value", path, "must be a lowercase sha256 digest");
  }
  return input;
}

function normalizedPath(input: unknown, path: string): string {
  if (typeof input !== "string" || input.length === 0) fail("invalid_type", path, "must be a non-empty string");
  if (
    input.startsWith("/") ||
    input.endsWith("/") ||
    input.includes("\\") ||
    input.includes("//") ||
    input.split("/").some((segment) => segment === "." || segment === ".." || segment.length === 0)
  ) {
    fail("invalid_value", path, "must be a normalized project-relative path");
  }
  return input;
}

function validateCodeSymbol(input: unknown, path: string): asserts input is CodeSymbolReference {
  const value = object(input, path);
  closed(value, ["path", "symbolName", "exportName", "fingerprint"], path);
  normalizedPath(value["path"], `${path}.path`);
  requiredString(value, "symbolName", path);
  optionalString(value, "exportName", path);
  fingerprint(value["fingerprint"], `${path}.fingerprint`);
}

export function validateArtifactBinding(input: unknown): asserts input is ArtifactBinding {
  const path = "$";
  const value = object(input, path);
  closed(
    value,
    [
      "bindingId",
      "projectId",
      "branchId",
      "specRevisionId",
      "codeRevisionId",
      "specEntityId",
      "semanticOwner",
      "symbolFingerprint",
      "state",
      "codeSymbol",
      "candidateCodeSymbols",
      "createdBy",
      "createdAt",
    ],
    path,
  );
  requiredString(value, "bindingId", path);
  requiredString(value, "projectId", path);
  requiredString(value, "branchId", path);
  requiredString(value, "specRevisionId", path);
  requiredString(value, "codeRevisionId", path);
  requiredString(value, "specEntityId", path);
  const owner = requiredString(value, "semanticOwner", path);
  if (owner !== "spec" && owner !== "code" && owner !== "shared") {
    fail("invalid_value", "$.semanticOwner", "is unsupported");
  }
  const expectedFingerprint = fingerprint(value["symbolFingerprint"], "$.symbolFingerprint");
  const state = requiredString(value, "state", path);
  if (state !== "clean" && state !== "drifted" && state !== "unmapped" && state !== "conflicted") {
    fail("invalid_value", "$.state", "is unsupported");
  }
  if (value["codeSymbol"] !== undefined) validateCodeSymbol(value["codeSymbol"], "$.codeSymbol");
  const codeSymbol = value["codeSymbol"] as CodeSymbolReference | undefined;
  if (value["candidateCodeSymbols"] !== undefined) {
    if (!Array.isArray(value["candidateCodeSymbols"])) {
      fail("invalid_type", "$.candidateCodeSymbols", "must be an array");
    }
    value["candidateCodeSymbols"].forEach((item, index) =>
      validateCodeSymbol(item, `$.candidateCodeSymbols[${index}]`),
    );
  }
  const candidates = value["candidateCodeSymbols"] as CodeSymbolReference[] | undefined;
  if (state === "clean") {
    if (codeSymbol === undefined) fail("missing_field", "$.codeSymbol", "clean bindings require a symbol");
    if (codeSymbol.fingerprint !== expectedFingerprint) {
      fail("invariant_violation", "$.codeSymbol.fingerprint", "must match the pinned fingerprint");
    }
    if (candidates !== undefined) fail("invariant_violation", "$.candidateCodeSymbols", "clean bindings cannot be ambiguous");
  }
  if (state === "drifted") {
    if (codeSymbol === undefined) fail("missing_field", "$.codeSymbol", "drifted bindings require an observed symbol");
    if (codeSymbol.fingerprint === expectedFingerprint) {
      fail("invariant_violation", "$.codeSymbol.fingerprint", "must differ from the pinned fingerprint");
    }
    if (candidates !== undefined) fail("invariant_violation", "$.candidateCodeSymbols", "drifted bindings cannot be ambiguous");
  }
  if (state === "unmapped") {
    if (codeSymbol !== undefined || candidates !== undefined) {
      fail("invariant_violation", "$", "unmapped bindings cannot claim a current or candidate symbol");
    }
  }
  if (state === "conflicted") {
    if (codeSymbol !== undefined) fail("invariant_violation", "$.codeSymbol", "conflicted bindings have no chosen symbol");
    if (candidates === undefined || candidates.length < 2) {
      fail("invalid_value", "$.candidateCodeSymbols", "conflicted bindings require at least two candidates");
    }
    const candidateFingerprints = candidates.map((candidate) => candidate.fingerprint);
    if (new Set(candidateFingerprints).size !== candidateFingerprints.length) {
      fail("invariant_violation", "$.candidateCodeSymbols", "candidate fingerprints must be unique");
    }
  }
  requiredString(value, "createdBy", path);
  isoDate(value, "createdAt", path);
}
