import type {
  CodeProjectArtifact,
  CodeProjectEntrypoint,
  CodeProjectEnvironmentVariable,
  CodeProjectManifest,
  CodeProjectProvenance,
  CodeProjectRevision,
  CodeProjectTreeEntry,
  Digest,
} from "./contracts.js";

export type CodeProjectValidationCode =
  | "invalid_type"
  | "missing_field"
  | "unexpected_field"
  | "invalid_value"
  | "invariant_violation";

export class CodeProjectValidationError extends Error {
  readonly code: CodeProjectValidationCode;
  readonly path: string;

  constructor(code: CodeProjectValidationCode, path: string, message: string) {
    super(`${path}: ${message}`);
    this.name = "CodeProjectValidationError";
    this.code = code;
    this.path = path;
  }
}

function fail(code: CodeProjectValidationCode, path: string, message: string): never {
  throw new CodeProjectValidationError(code, path, message);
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

function boolean(value: Record<string, unknown>, key: string, path: string): boolean {
  const field = value[key];
  if (typeof field !== "boolean") fail("invalid_type", `${path}.${key}`, "must be boolean");
  return field;
}

function positiveInteger(value: Record<string, unknown>, key: string, path: string): number {
  const field = value[key];
  if (typeof field !== "number" || !Number.isSafeInteger(field) || field < 1) {
    fail("invalid_value", `${path}.${key}`, "must be a positive safe integer");
  }
  return field;
}

function nonNegativeInteger(value: Record<string, unknown>, key: string, path: string): number {
  const field = value[key];
  if (typeof field !== "number" || !Number.isSafeInteger(field) || field < 0) {
    fail("invalid_value", `${path}.${key}`, "must be a non-negative safe integer");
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

function digest(value: unknown, path: string): Digest {
  if (typeof value !== "string" || !/^sha256:[a-f0-9]{64}$/.test(value)) {
    fail("invalid_value", path, "must be a lowercase sha256 digest");
  }
  return value;
}

function normalizedPath(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) {
    fail("invalid_type", path, "must be a non-empty string");
  }
  if (
    value.startsWith("/") ||
    value.endsWith("/") ||
    value.includes("\\") ||
    value.includes("//") ||
    value.split("/").some((segment) => segment === "." || segment === ".." || segment.length === 0)
  ) {
    fail("invalid_value", path, "must be a normalized project-relative path");
  }
  return value;
}

function stringArray(input: unknown, path: string): string[] {
  if (!Array.isArray(input)) fail("invalid_type", path, "must be an array");
  const values = input.map((item, index) => {
    if (typeof item !== "string" || item.length === 0) {
      fail("invalid_type", `${path}[${index}]`, "must be a non-empty string");
    }
    return item;
  });
  if (new Set(values).size !== values.length) {
    fail("invariant_violation", path, "must not contain duplicates");
  }
  return values;
}

function validateTreeEntry(input: unknown, path: string): asserts input is CodeProjectTreeEntry {
  const value = object(input, path);
  closed(value, ["path", "mode", "blobHash", "mediaType", "sizeBytes"], path);
  normalizedPath(value["path"], `${path}.path`);
  const mode = requiredString(value, "mode", path);
  if (mode !== "text" && mode !== "binary") fail("invalid_value", `${path}.mode`, "is unsupported");
  digest(value["blobHash"], `${path}.blobHash`);
  requiredString(value, "mediaType", path);
  nonNegativeInteger(value, "sizeBytes", path);
}

function validateEnvironmentVariable(
  input: unknown,
  path: string,
): asserts input is CodeProjectEnvironmentVariable {
  const value = object(input, path);
  closed(value, ["name", "type", "required", "description"], path);
  const name = requiredString(value, "name", path);
  if (!/^[A-Z][A-Z0-9_]*$/.test(name)) {
    fail("invalid_value", `${path}.name`, "must be an uppercase environment name");
  }
  const type = requiredString(value, "type", path);
  if (!(["string", "number", "boolean", "url"] as const).includes(type as never)) {
    fail("invalid_value", `${path}.type`, "is unsupported");
  }
  boolean(value, "required", path);
  optionalString(value, "description", path);
}

function validateEntrypoint(input: unknown, path: string): asserts input is CodeProjectEntrypoint {
  const value = object(input, path);
  closed(value, ["name", "path", "kind"], path);
  requiredString(value, "name", path);
  normalizedPath(value["path"], `${path}.path`);
  const kind = requiredString(value, "kind", path);
  if (!(["application", "preview", "test"] as const).includes(kind as never)) {
    fail("invalid_value", `${path}.kind`, "is unsupported");
  }
}

export function validateCodeProjectManifest(input: unknown): asserts input is CodeProjectManifest {
  const path = "$";
  const value = object(input, path);
  closed(
    value,
    [
      "schemaVersion",
      "framework",
      "buildTool",
      "language",
      "packageManager",
      "packageManagerVersion",
      "runtime",
      "runtimeVersion",
      "executorImageDigest",
      "dependencyManifestPath",
      "lockfilePath",
      "entrypoints",
      "environment",
      "runtimeCapability",
    ],
    path,
  );
  if (value["schemaVersion"] !== 1) fail("invalid_value", "$.schemaVersion", "must equal 1");
  for (const [key, expected] of [
    ["framework", "react"],
    ["buildTool", "vite"],
    ["language", "typescript"],
    ["packageManager", "pnpm"],
    ["runtime", "node"],
  ] as const) {
    if (requiredString(value, key, path) !== expected) fail("invalid_value", `$.${key}`, `must equal ${expected}`);
  }
  requiredString(value, "packageManagerVersion", path);
  requiredString(value, "runtimeVersion", path);
  digest(value["executorImageDigest"], "$.executorImageDigest");
  normalizedPath(value["dependencyManifestPath"], "$.dependencyManifestPath");
  normalizedPath(value["lockfilePath"], "$.lockfilePath");
  if (!Array.isArray(value["entrypoints"]) || value["entrypoints"].length === 0) {
    fail("invalid_value", "$.entrypoints", "must contain at least one entrypoint");
  }
  value["entrypoints"].forEach((item, index) => validateEntrypoint(item, `$.entrypoints[${index}]`));
  const entrypointNames = value["entrypoints"].map((item) => (item as CodeProjectEntrypoint).name);
  if (new Set(entrypointNames).size !== entrypointNames.length) {
    fail("invariant_violation", "$.entrypoints", "names must be unique");
  }
  if (!Array.isArray(value["environment"])) fail("invalid_type", "$.environment", "must be an array");
  value["environment"].forEach((item, index) =>
    validateEnvironmentVariable(item, `$.environment[${index}]`),
  );
  const environmentNames = value["environment"].map(
    (item) => (item as CodeProjectEnvironmentVariable).name,
  );
  if (new Set(environmentNames).size !== environmentNames.length) {
    fail("invariant_violation", "$.environment", "names must be unique");
  }
  const capability = requiredString(value, "runtimeCapability", path);
  if (capability !== "client-react-vite-typescript" && capability !== "browse-export-only") {
    fail("invalid_value", "$.runtimeCapability", "is unsupported");
  }
}

function validateProvenance(input: unknown, path: string): asserts input is CodeProjectProvenance {
  const value = object(input, path);
  closed(value, ["source", "inputRevisionIds", "toolDigests", "recipeDigest"], path);
  const source = requiredString(value, "source", path);
  if (!(["human", "agent", "promotion", "system"] as const).includes(source as never)) {
    fail("invalid_value", `${path}.source`, "is unsupported");
  }
  stringArray(value["inputRevisionIds"], `${path}.inputRevisionIds`);
  const toolDigests = object(value["toolDigests"], `${path}.toolDigests`);
  for (const [tool, toolDigest] of Object.entries(toolDigests)) {
    if (tool.length === 0) fail("invalid_value", `${path}.toolDigests`, "tool names must be non-empty");
    digest(toolDigest, `${path}.toolDigests.${tool}`);
  }
  if (value["recipeDigest"] !== undefined) digest(value["recipeDigest"], `${path}.recipeDigest`);
}

export function validateCodeProjectArtifact(input: unknown): asserts input is CodeProjectArtifact {
  const path = "$";
  const value = object(input, path);
  closed(value, ["artifactId", "projectId", "kind", "createdBy", "createdAt", "deletedAt"], path);
  requiredString(value, "artifactId", path);
  requiredString(value, "projectId", path);
  if (requiredString(value, "kind", path) !== "code_project") {
    fail("invalid_value", "$.kind", "must equal code_project");
  }
  requiredString(value, "createdBy", path);
  isoDate(value, "createdAt", path);
  if (value["deletedAt"] !== undefined) isoDate(value, "deletedAt", path);
}

export function validateCodeProjectRevision(input: unknown): asserts input is CodeProjectRevision {
  const path = "$";
  const value = object(input, path);
  closed(
    value,
    [
      "revisionId",
      "artifactId",
      "projectId",
      "revisionNumber",
      "parentRevisionId",
      "tree",
      "treeHash",
      "manifestHash",
      "manifest",
      "assetBlobHashes",
      "provenance",
      "createdBy",
      "createdAt",
    ],
    path,
  );
  const revisionId = requiredString(value, "revisionId", path);
  requiredString(value, "artifactId", path);
  requiredString(value, "projectId", path);
  const revisionNumber = positiveInteger(value, "revisionNumber", path);
  const parentRevisionId = optionalString(value, "parentRevisionId", path);
  if (revisionNumber === 1 && parentRevisionId !== undefined) {
    fail("invariant_violation", "$.parentRevisionId", "root revisions cannot have a parent");
  }
  if (revisionNumber > 1 && parentRevisionId === undefined) {
    fail("missing_field", "$.parentRevisionId", "successor revisions require one parent");
  }
  if (parentRevisionId === revisionId) {
    fail("invariant_violation", "$.parentRevisionId", "cannot reference the revision itself");
  }
  if (!Array.isArray(value["tree"]) || value["tree"].length === 0) {
    fail("invalid_value", "$.tree", "must contain at least one file");
  }
  value["tree"].forEach((item, index) => validateTreeEntry(item, `$.tree[${index}]`));
  const tree = value["tree"] as CodeProjectTreeEntry[];
  const paths = tree.map((entry) => entry.path);
  if (new Set(paths).size !== paths.length) fail("invariant_violation", "$.tree", "paths must be unique");
  const sortedPaths = [...paths].sort((left, right) => left.localeCompare(right));
  if (paths.some((entryPath, index) => entryPath !== sortedPaths[index])) {
    fail("invariant_violation", "$.tree", "must be sorted by normalized path");
  }
  digest(value["treeHash"], "$.treeHash");
  digest(value["manifestHash"], "$.manifestHash");
  validateCodeProjectManifest(value["manifest"]);
  const manifest = value["manifest"] as CodeProjectManifest;
  const treePaths = new Set(paths);
  for (const requiredPath of [
    manifest.dependencyManifestPath,
    manifest.lockfilePath,
    ...manifest.entrypoints.map((entrypoint) => entrypoint.path),
  ]) {
    if (!treePaths.has(requiredPath)) {
      fail("invariant_violation", "$.manifest", `${requiredPath} must reference a tree file`);
    }
    const requiredEntry = tree.find((entry) => entry.path === requiredPath);
    if (requiredEntry?.mode !== "text") {
      fail("invariant_violation", "$.manifest", `${requiredPath} must reference a text file`);
    }
  }
  const assetBlobHashes = stringArray(value["assetBlobHashes"], "$.assetBlobHashes");
  assetBlobHashes.forEach((item, index) => digest(item, `$.assetBlobHashes[${index}]`));
  validateProvenance(value["provenance"], "$.provenance");
  requiredString(value, "createdBy", path);
  isoDate(value, "createdAt", path);
}
