import { rejectContext } from "./errors.js";
import type {
  AccessibilityPolicy,
  ComponentDefinition,
  ComponentPropertyDefinition,
  ContextEntry,
  DesignSystemRevision,
  DesignToken,
  DesignTokenType,
  ProjectContextRevision,
} from "./types.js";

type UnknownRecord = Record<string, unknown>;

function record(value: unknown, path: string): UnknownRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    rejectContext("invalid_contract", "expected an object", path);
  }
  return value as UnknownRecord;
}

function closed(value: UnknownRecord, allowed: readonly string[], path: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      rejectContext("forbidden_field", "field is not part of the contract", `${path}.${key}`);
    }
  }
}

function nonEmptyString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    rejectContext("invalid_contract", "expected a non-empty string", path);
  }
  return value;
}

function canonicalIsoDate(value: unknown, path: string): string {
  const timestamp = nonEmptyString(value, path);
  const parsed = new Date(timestamp);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== timestamp) {
    rejectContext("invalid_contract", "expected a canonical UTC ISO timestamp", path);
  }
  return timestamp;
}

function positiveRevision(value: unknown, path: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    rejectContext("invalid_revision", "revisionNumber must be a positive safe integer", path);
  }
  return value as number;
}

function finiteNumber(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    rejectContext("invalid_contract", "expected a finite number", path);
  }
  return value;
}

function booleanValue(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") {
    rejectContext("invalid_contract", "expected a boolean", path);
  }
  return value;
}

function uniqueStrings(value: unknown, path: string): string[] {
  if (!Array.isArray(value)) {
    rejectContext("invalid_contract", "expected an array", path);
  }
  const result = value.map((item, index) => nonEmptyString(item, `${path}[${index}]`));
  if (new Set(result).size !== result.length) {
    rejectContext("invalid_contract", "array values must be unique", path);
  }
  return result;
}

function validateEntry(value: unknown, path: string): ContextEntry {
  const input = record(value, path);
  closed(input, ["id", "topic", "rationale", "sourceRefs"], path);
  return {
    id: nonEmptyString(input["id"], `${path}.id`),
    topic: nonEmptyString(input["topic"], `${path}.topic`),
    rationale: nonEmptyString(input["rationale"], `${path}.rationale`),
    sourceRefs: uniqueStrings(input["sourceRefs"], `${path}.sourceRefs`),
  };
}

function validateAccessibility(value: unknown, path: string): AccessibilityPolicy {
  const input = record(value, path);
  closed(
    input,
    [
      "minimumContrastRatio",
      "requireKeyboardNavigation",
      "respectReducedMotion",
      "minimumTargetSizePx",
      "requireAltText",
    ],
    path,
  );
  const minimumContrastRatio = finiteNumber(
    input["minimumContrastRatio"],
    `${path}.minimumContrastRatio`,
  );
  if (minimumContrastRatio < 1 || minimumContrastRatio > 21) {
    rejectContext("invalid_contract", "contrast ratio must be between 1 and 21", `${path}.minimumContrastRatio`);
  }
  const minimumTargetSizePx = finiteNumber(
    input["minimumTargetSizePx"],
    `${path}.minimumTargetSizePx`,
  );
  if (minimumTargetSizePx <= 0) {
    rejectContext("invalid_contract", "minimum target size must be positive", `${path}.minimumTargetSizePx`);
  }
  return {
    minimumContrastRatio,
    requireKeyboardNavigation: booleanValue(
      input["requireKeyboardNavigation"],
      `${path}.requireKeyboardNavigation`,
    ),
    respectReducedMotion: booleanValue(
      input["respectReducedMotion"],
      `${path}.respectReducedMotion`,
    ),
    minimumTargetSizePx,
    requireAltText: booleanValue(input["requireAltText"], `${path}.requireAltText`),
  };
}

const TOKEN_TYPES = new Set<DesignTokenType>([
  "color",
  "dimension",
  "fontFamily",
  "fontWeight",
  "duration",
  "number",
  "string",
  "boolean",
]);

function validateToken(value: unknown, path: string): DesignToken {
  const input = record(value, path);
  closed(input, ["type", "value", "description"], path);
  if (typeof input["type"] !== "string" || !TOKEN_TYPES.has(input["type"] as DesignTokenType)) {
    rejectContext("invalid_contract", "unsupported design token type", `${path}.type`);
  }
  const type = input["type"] as DesignTokenType;
  const tokenValue = input["value"];
  const expected = type === "boolean" ? "boolean" : type === "number" || type === "fontWeight" ? "number" : "string";
  if (typeof tokenValue !== expected || (typeof tokenValue === "number" && !Number.isFinite(tokenValue))) {
    rejectContext("invalid_contract", `token value must be ${expected}`, `${path}.value`);
  }
  const description = input["description"] === undefined
    ? undefined
    : nonEmptyString(input["description"], `${path}.description`);
  return description === undefined ? { type, value: tokenValue as string | number | boolean } : {
    type,
    value: tokenValue as string | number | boolean,
    description,
  };
}

function validateProperty(value: unknown, path: string): ComponentPropertyDefinition {
  const input = record(value, path);
  closed(input, ["name", "kind", "required", "enumValues"], path);
  const kind = input["kind"];
  if (kind !== "string" && kind !== "number" && kind !== "boolean" && kind !== "enum") {
    rejectContext("invalid_contract", "unsupported component property kind", `${path}.kind`);
  }
  const validatedKind: ComponentPropertyDefinition["kind"] = kind;
  const enumValues = input["enumValues"] === undefined
    ? undefined
    : uniqueStrings(input["enumValues"], `${path}.enumValues`);
  if (validatedKind === "enum" && (enumValues === undefined || enumValues.length === 0)) {
    rejectContext("invalid_contract", "enum property requires enumValues", `${path}.enumValues`);
  }
  if (validatedKind !== "enum" && enumValues !== undefined) {
    rejectContext("forbidden_field", "enumValues is only valid for enum properties", `${path}.enumValues`);
  }
  const base = {
    name: nonEmptyString(input["name"], `${path}.name`),
    kind: validatedKind,
    required: booleanValue(input["required"], `${path}.required`),
  };
  return enumValues === undefined ? base : { ...base, enumValues };
}

function validateComponent(value: unknown, path: string): ComponentDefinition {
  const input = record(value, path);
  closed(input, ["id", "name", "description", "properties", "slotNames"], path);
  if (!Array.isArray(input["properties"])) {
    rejectContext("invalid_contract", "properties must be an array", `${path}.properties`);
  }
  const properties = input["properties"].map((item, index) =>
    validateProperty(item, `${path}.properties[${index}]`),
  );
  const propertyNames = properties.map((property) => property.name);
  if (new Set(propertyNames).size !== propertyNames.length) {
    rejectContext("invalid_contract", "component property names must be unique", `${path}.properties`);
  }
  const description = input["description"] === undefined
    ? undefined
    : nonEmptyString(input["description"], `${path}.description`);
  const base = {
    id: nonEmptyString(input["id"], `${path}.id`),
    name: nonEmptyString(input["name"], `${path}.name`),
    properties,
    slotNames: uniqueStrings(input["slotNames"], `${path}.slotNames`),
  };
  return description === undefined ? base : { ...base, description };
}

export function validateProjectContextRevision(value: unknown): ProjectContextRevision {
  const input = record(value, "context");
  closed(
    input,
    [
      "id",
      "projectId",
      "revisionNumber",
      "parentRevisionId",
      "projectGoals",
      "targetAudiences",
      "brandVoice",
      "semanticRationale",
      "accessibilityPolicy",
      "forbiddenPatterns",
      "designSystemRevisionId",
      "createdBy",
      "createdAt",
    ],
    "context",
  );
  const id = nonEmptyString(input["id"], "context.id");
  const parentRevisionId = input["parentRevisionId"] === undefined
    ? undefined
    : nonEmptyString(input["parentRevisionId"], "context.parentRevisionId");
  if (parentRevisionId === id) {
    rejectContext("invalid_reference", "revision cannot parent itself", "context.parentRevisionId");
  }
  const revisionNumber = positiveRevision(input["revisionNumber"], "context.revisionNumber");
  if (revisionNumber === 1 && parentRevisionId !== undefined) {
    rejectContext("invalid_reference", "initial revision cannot have a parent", "context.parentRevisionId");
  }
  if (revisionNumber > 1 && parentRevisionId === undefined) {
    rejectContext("invalid_reference", "successor revision requires a parent", "context.parentRevisionId");
  }
  if (!Array.isArray(input["semanticRationale"])) {
    rejectContext("invalid_contract", "semanticRationale must be an array", "context.semanticRationale");
  }
  const semanticRationale = input["semanticRationale"].map((item, index) =>
    validateEntry(item, `context.semanticRationale[${index}]`),
  );
  const entryIds = semanticRationale.map((entry) => entry.id);
  if (new Set(entryIds).size !== entryIds.length) {
    rejectContext("invalid_contract", "context entry IDs must be unique", "context.semanticRationale");
  }
  const designSystemRevisionId = input["designSystemRevisionId"] === undefined
    ? undefined
    : nonEmptyString(input["designSystemRevisionId"], "context.designSystemRevisionId");
  const result = {
    id,
    projectId: nonEmptyString(input["projectId"], "context.projectId"),
    revisionNumber,
    projectGoals: uniqueStrings(input["projectGoals"], "context.projectGoals"),
    targetAudiences: uniqueStrings(input["targetAudiences"], "context.targetAudiences"),
    brandVoice: uniqueStrings(input["brandVoice"], "context.brandVoice"),
    semanticRationale,
    accessibilityPolicy: validateAccessibility(input["accessibilityPolicy"], "context.accessibilityPolicy"),
    forbiddenPatterns: uniqueStrings(input["forbiddenPatterns"], "context.forbiddenPatterns"),
    createdBy: nonEmptyString(input["createdBy"], "context.createdBy"),
    createdAt: canonicalIsoDate(input["createdAt"], "context.createdAt"),
  };
  return {
    ...result,
    ...(parentRevisionId === undefined ? {} : { parentRevisionId }),
    ...(designSystemRevisionId === undefined ? {} : { designSystemRevisionId }),
  };
}

export function validateDesignSystemRevision(value: unknown): DesignSystemRevision {
  const input = record(value, "designSystem");
  closed(
    input,
    [
      "id",
      "projectId",
      "revisionNumber",
      "parentRevisionId",
      "tokens",
      "componentDefinitions",
      "assetLibraryRefs",
      "createdBy",
      "createdAt",
    ],
    "designSystem",
  );
  const id = nonEmptyString(input["id"], "designSystem.id");
  const parentRevisionId = input["parentRevisionId"] === undefined
    ? undefined
    : nonEmptyString(input["parentRevisionId"], "designSystem.parentRevisionId");
  if (parentRevisionId === id) {
    rejectContext("invalid_reference", "revision cannot parent itself", "designSystem.parentRevisionId");
  }
  const revisionNumber = positiveRevision(
    input["revisionNumber"],
    "designSystem.revisionNumber",
  );
  if (revisionNumber === 1 && parentRevisionId !== undefined) {
    rejectContext("invalid_reference", "initial revision cannot have a parent", "designSystem.parentRevisionId");
  }
  if (revisionNumber > 1 && parentRevisionId === undefined) {
    rejectContext("invalid_reference", "successor revision requires a parent", "designSystem.parentRevisionId");
  }
  const tokenInput = record(input["tokens"], "designSystem.tokens");
  const tokens = Object.fromEntries(
    Object.entries(tokenInput).map(([name, token]) => [
      nonEmptyString(name, "designSystem.tokens key"),
      validateToken(token, `designSystem.tokens.${name}`),
    ]),
  );
  if (!Array.isArray(input["componentDefinitions"])) {
    rejectContext("invalid_contract", "componentDefinitions must be an array", "designSystem.componentDefinitions");
  }
  const componentDefinitions = input["componentDefinitions"].map((item, index) =>
    validateComponent(item, `designSystem.componentDefinitions[${index}]`),
  );
  const componentIds = componentDefinitions.map((component) => component.id);
  if (new Set(componentIds).size !== componentIds.length) {
    rejectContext("invalid_contract", "component IDs must be unique", "designSystem.componentDefinitions");
  }
  const result = {
    id,
    projectId: nonEmptyString(input["projectId"], "designSystem.projectId"),
    revisionNumber,
    tokens,
    componentDefinitions,
    assetLibraryRefs: uniqueStrings(input["assetLibraryRefs"], "designSystem.assetLibraryRefs"),
    createdBy: nonEmptyString(input["createdBy"], "designSystem.createdBy"),
    createdAt: canonicalIsoDate(input["createdAt"], "designSystem.createdAt"),
  };
  return parentRevisionId === undefined ? result : { ...result, parentRevisionId };
}
