import type {
  Artifact,
  ArtifactRevision,
  ImageRecipe,
  ImageRecipeStep,
  JsonValue,
  Provenance,
  SafetyResult,
} from "./contracts.js";

export type ArtifactValidationCode =
  | "invalid_type"
  | "invalid_value"
  | "missing_field"
  | "unexpected_field"
  | "invariant_violation"
  | "unsupported_recipe";

export class ArtifactValidationError extends Error {
  readonly code: ArtifactValidationCode;
  readonly path: string;

  constructor(code: ArtifactValidationCode, path: string, message: string) {
    super(`${code} at ${path}: ${message}`);
    this.name = "ArtifactValidationError";
    this.code = code;
    this.path = path;
  }
}

type UnknownRecord = Record<string, unknown>;

const ARTIFACT_KEYS = [
  "id",
  "projectId",
  "kind",
  "currentRevisionId",
  "createdBy",
  "createdAt",
  "deletedAt",
] as const;

const REVISION_KEYS = [
  "id",
  "artifactId",
  "revisionNumber",
  "parentRevisionId",
  "schemaVersion",
  "recipe",
  "sourceBlobIds",
  "outputBlobIds",
  "previewBlobIds",
  "metadata",
  "contentHash",
  "provenance",
  "createdBy",
  "createdAt",
] as const;

const PROVENANCE_KEYS = [
  "schemaVersion",
  "source",
  "providerId",
  "modelOrAgentId",
  "toolVersions",
  "inputRevisionIds",
  "safetyResults",
  "recipeSchemaVersion",
] as const;

const SAFETY_RESULT_KEYS = ["checkId", "status", "details"] as const;
const RECIPE_KEYS = ["kind", "schemaVersion", "sourceBlobId", "steps"] as const;

function fail(code: ArtifactValidationCode, path: string, message: string): never {
  throw new ArtifactValidationError(code, path, message);
}

function record(value: unknown, path: string): UnknownRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail("invalid_type", path, "expected a plain object");
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    fail("invalid_type", path, "expected a plain object");
  }
  return value as UnknownRecord;
}

function closed(value: UnknownRecord, allowed: readonly string[], path: string): void {
  const allowedKeys = new Set(allowed);
  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) {
      fail("unexpected_field", `${path}.${key}`, "field is not part of the contract");
    }
  }
}

function required(value: UnknownRecord, key: string, path: string): unknown {
  if (!(key in value) || value[key] === undefined) {
    fail("missing_field", `${path}.${key}`, "field is required");
  }
  return value[key];
}

function nonEmptyString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    fail("invalid_value", path, "expected a non-empty string");
  }
  return value;
}

function isoDate(value: unknown, path: string): string {
  const timestamp = nonEmptyString(value, path);
  const isoPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
  if (!isoPattern.test(timestamp) || !Number.isFinite(Date.parse(timestamp))) {
    fail("invalid_value", path, "expected an ISO timestamp with timezone");
  }
  return timestamp;
}

function positiveSafeInteger(value: unknown, path: string): number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0) {
    fail("invalid_value", path, "expected a positive safe integer");
  }
  return value as number;
}

function finiteNumber(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    fail("invalid_value", path, "expected a finite number");
  }
  return value;
}

function nonNegativeNumber(value: unknown, path: string): number {
  const number = finiteNumber(value, path);
  if (number < 0) {
    fail("invalid_value", path, "expected a non-negative number");
  }
  return number;
}

function positiveNumber(value: unknown, path: string): number {
  const number = finiteNumber(value, path);
  if (number <= 0) {
    fail("invalid_value", path, "expected a positive number");
  }
  return number;
}

function stringArray(value: unknown, path: string): string[] {
  if (!Array.isArray(value)) {
    fail("invalid_type", path, "expected an array");
  }
  const result = value.map((item, index) => nonEmptyString(item, `${path}[${index}]`));
  if (new Set(result).size !== result.length) {
    fail("invariant_violation", path, "values must be unique");
  }
  return result;
}

function jsonValue(value: unknown, path: string): JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      fail("invalid_value", path, "JSON numbers must be finite");
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => jsonValue(item, `${path}[${index}]`));
  }
  const object = record(value, path);
  const result: Record<string, JsonValue> = {};
  for (const [key, item] of Object.entries(object)) {
    result[key] = jsonValue(item, `${path}.${key}`);
  }
  return result;
}

function jsonObject(value: unknown, path: string): Record<string, JsonValue> {
  const object = record(value, path);
  const result: Record<string, JsonValue> = {};
  for (const [key, item] of Object.entries(object)) {
    result[key] = jsonValue(item, `${path}.${key}`);
  }
  return result;
}

function safetyResult(value: unknown, path: string): SafetyResult {
  const input = record(value, path);
  closed(input, SAFETY_RESULT_KEYS, path);
  const status = required(input, "status", path);
  if (status !== "passed" && status !== "failed" && status !== "not_run") {
    fail("invalid_value", `${path}.status`, "unsupported safety result status");
  }
  const result: SafetyResult = {
    checkId: nonEmptyString(required(input, "checkId", path), `${path}.checkId`),
    status,
  };
  if (input["details"] !== undefined) {
    result.details = jsonObject(input["details"], `${path}.details`);
  }
  return result;
}

export function validateProvenance(value: unknown): asserts value is Provenance {
  const input = record(value, "provenance");
  closed(input, PROVENANCE_KEYS, "provenance");
  positiveSafeInteger(required(input, "schemaVersion", "provenance"), "provenance.schemaVersion");
  const source = required(input, "source", "provenance");
  if (
    source !== "upload" &&
    source !== "human-edit" &&
    source !== "agent" &&
    source !== "import" &&
    source !== "system"
  ) {
    fail("invalid_value", "provenance.source", "unsupported provenance source");
  }
  if (input["providerId"] !== undefined) {
    nonEmptyString(input["providerId"], "provenance.providerId");
  }
  if (input["modelOrAgentId"] !== undefined) {
    nonEmptyString(input["modelOrAgentId"], "provenance.modelOrAgentId");
  }
  if (source === "agent") {
    nonEmptyString(required(input, "providerId", "provenance"), "provenance.providerId");
    nonEmptyString(
      required(input, "modelOrAgentId", "provenance"),
      "provenance.modelOrAgentId",
    );
  }
  const tools = record(required(input, "toolVersions", "provenance"), "provenance.toolVersions");
  for (const [tool, version] of Object.entries(tools)) {
    nonEmptyString(tool, "provenance.toolVersions key");
    nonEmptyString(version, `provenance.toolVersions.${tool}`);
  }
  stringArray(required(input, "inputRevisionIds", "provenance"), "provenance.inputRevisionIds");
  const safetyResults = required(input, "safetyResults", "provenance");
  if (!Array.isArray(safetyResults)) {
    fail("invalid_type", "provenance.safetyResults", "expected an array");
  }
  const validatedSafetyResults = safetyResults.map((result, index) =>
    safetyResult(result, `provenance.safetyResults[${index}]`),
  );
  if (new Set(validatedSafetyResults.map((result) => result.checkId)).size !== validatedSafetyResults.length) {
    fail("invariant_violation", "provenance.safetyResults", "check IDs must be unique");
  }
  positiveSafeInteger(
    required(input, "recipeSchemaVersion", "provenance"),
    "provenance.recipeSchemaVersion",
  );
}

function imageStep(value: unknown, index: number): ImageRecipeStep {
  const path = `recipe.steps[${index}]`;
  const input = record(value, path);
  const type = required(input, "type", path);
  switch (type) {
    case "crop":
      closed(input, ["type", "x", "y", "width", "height"], path);
      return {
        type,
        x: finiteNumber(required(input, "x", path), `${path}.x`),
        y: finiteNumber(required(input, "y", path), `${path}.y`),
        width: positiveNumber(required(input, "width", path), `${path}.width`),
        height: positiveNumber(required(input, "height", path), `${path}.height`),
      };
    case "mask":
      closed(input, ["type", "maskBlobId"], path);
      return {
        type,
        maskBlobId: nonEmptyString(required(input, "maskBlobId", path), `${path}.maskBlobId`),
      };
    case "filter": {
      closed(input, ["type", "name", "amount"], path);
      const name = required(input, "name", path);
      if (
        name !== "brightness" &&
        name !== "contrast" &&
        name !== "saturation" &&
        name !== "blur"
      ) {
        fail("invalid_value", `${path}.name`, "unsupported image filter");
      }
      return {
        type,
        name,
        amount: finiteNumber(required(input, "amount", path), `${path}.amount`),
      };
    }
    case "inpaint":
      closed(input, ["type", "maskBlobId", "prompt"], path);
      return {
        type,
        maskBlobId: nonEmptyString(required(input, "maskBlobId", path), `${path}.maskBlobId`),
        prompt: nonEmptyString(required(input, "prompt", path), `${path}.prompt`),
      };
    case "expand": {
      closed(input, ["type", "top", "right", "bottom", "left", "fillMode", "prompt"], path);
      const fillMode = required(input, "fillMode", path);
      if (fillMode !== "transparent" && fillMode !== "edge" && fillMode !== "generate") {
        fail("invalid_value", `${path}.fillMode`, "unsupported expand fill mode");
      }
      const prompt = input["prompt"];
      if (prompt !== undefined) {
        nonEmptyString(prompt, `${path}.prompt`);
      }
      if (fillMode === "generate" && prompt === undefined) {
        fail("missing_field", `${path}.prompt`, "generate fill requires a prompt");
      }
      return {
        type,
        top: nonNegativeNumber(required(input, "top", path), `${path}.top`),
        right: nonNegativeNumber(required(input, "right", path), `${path}.right`),
        bottom: nonNegativeNumber(required(input, "bottom", path), `${path}.bottom`),
        left: nonNegativeNumber(required(input, "left", path), `${path}.left`),
        fillMode,
        ...(prompt === undefined ? {} : { prompt: prompt as string }),
      };
    }
    case "replace":
      closed(input, ["type", "replacementBlobId"], path);
      return {
        type,
        replacementBlobId: nonEmptyString(
          required(input, "replacementBlobId", path),
          `${path}.replacementBlobId`,
        ),
      };
    default:
      fail("invalid_value", `${path}.type`, "unsupported image recipe step");
  }
}

export function validateImageRecipe(value: unknown): asserts value is ImageRecipe {
  const input = record(value, "recipe");
  closed(input, RECIPE_KEYS, "recipe");
  if (required(input, "kind", "recipe") !== "image") {
    fail("unsupported_recipe", "recipe.kind", "only image recipes are supported in MVP-0");
  }
  positiveSafeInteger(required(input, "schemaVersion", "recipe"), "recipe.schemaVersion");
  nonEmptyString(required(input, "sourceBlobId", "recipe"), "recipe.sourceBlobId");
  const steps = required(input, "steps", "recipe");
  if (!Array.isArray(steps)) {
    fail("invalid_type", "recipe.steps", "expected an array");
  }
  steps.forEach((step, index) => imageStep(step, index));
}

export function validateArtifact(value: unknown): asserts value is Artifact {
  const input = record(value, "artifact");
  closed(input, ARTIFACT_KEYS, "artifact");
  nonEmptyString(required(input, "id", "artifact"), "artifact.id");
  nonEmptyString(required(input, "projectId", "artifact"), "artifact.projectId");
  const kind = required(input, "kind", "artifact");
  if (kind !== "image" && kind !== "diagram" && kind !== "ui" && kind !== "video" && kind !== "model3d") {
    fail("invalid_value", "artifact.kind", "unsupported artifact kind");
  }
  nonEmptyString(required(input, "currentRevisionId", "artifact"), "artifact.currentRevisionId");
  nonEmptyString(required(input, "createdBy", "artifact"), "artifact.createdBy");
  const createdAt = isoDate(required(input, "createdAt", "artifact"), "artifact.createdAt");
  if (input["deletedAt"] !== undefined) {
    const deletedAt = isoDate(input["deletedAt"], "artifact.deletedAt");
    if (Date.parse(deletedAt) < Date.parse(createdAt)) {
      fail("invariant_violation", "artifact.deletedAt", "deletion cannot predate creation");
    }
  }
}

function referencedRecipeBlobIds(recipe: ImageRecipe): string[] {
  const ids = [recipe.sourceBlobId];
  for (const step of recipe.steps) {
    if (step.type === "mask" || step.type === "inpaint") {
      ids.push(step.maskBlobId);
    } else if (step.type === "replace") {
      ids.push(step.replacementBlobId);
    }
  }
  return ids;
}

export function validateArtifactRevision(value: unknown): asserts value is ArtifactRevision {
  const input = record(value, "revision");
  closed(input, REVISION_KEYS, "revision");
  nonEmptyString(required(input, "id", "revision"), "revision.id");
  nonEmptyString(required(input, "artifactId", "revision"), "revision.artifactId");
  const revisionNumber = positiveSafeInteger(
    required(input, "revisionNumber", "revision"),
    "revision.revisionNumber",
  );
  const revisionId = input["id"] as string;
  if (input["parentRevisionId"] !== undefined) {
    const parentRevisionId = nonEmptyString(
      input["parentRevisionId"],
      "revision.parentRevisionId",
    );
    if (parentRevisionId === revisionId) {
      fail("invariant_violation", "revision.parentRevisionId", "revision cannot parent itself");
    }
  }
  if (revisionNumber === 1 && input["parentRevisionId"] !== undefined) {
    fail("invariant_violation", "revision.parentRevisionId", "initial revision cannot have a parent");
  }
  if (revisionNumber > 1 && input["parentRevisionId"] === undefined) {
    fail("missing_field", "revision.parentRevisionId", "successor revision requires a parent");
  }
  positiveSafeInteger(required(input, "schemaVersion", "revision"), "revision.schemaVersion");
  const recipe = required(input, "recipe", "revision");
  validateImageRecipe(recipe);
  const sourceBlobIds = stringArray(
    required(input, "sourceBlobIds", "revision"),
    "revision.sourceBlobIds",
  );
  stringArray(required(input, "outputBlobIds", "revision"), "revision.outputBlobIds");
  stringArray(required(input, "previewBlobIds", "revision"), "revision.previewBlobIds");
  jsonObject(required(input, "metadata", "revision"), "revision.metadata");
  nonEmptyString(required(input, "contentHash", "revision"), "revision.contentHash");
  validateProvenance(required(input, "provenance", "revision"));
  const validatedProvenance = input["provenance"] as Provenance;
  if (validatedProvenance.recipeSchemaVersion !== recipe.schemaVersion) {
    fail(
      "invariant_violation",
      "revision.provenance.recipeSchemaVersion",
      "provenance recipe version must match the materialized recipe",
    );
  }
  nonEmptyString(required(input, "createdBy", "revision"), "revision.createdBy");
  isoDate(required(input, "createdAt", "revision"), "revision.createdAt");
  const sourceSet = new Set(sourceBlobIds);
  for (const blobId of referencedRecipeBlobIds(recipe)) {
    if (!sourceSet.has(blobId)) {
      fail(
        "invariant_violation",
        "revision.sourceBlobIds",
        `recipe references undeclared source blob ${blobId}`,
      );
    }
  }
}
