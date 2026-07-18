import type { SolutionBranch, SolutionBranchHead } from "./contracts.js";

export type SolutionBranchValidationCode =
  | "invalid_type"
  | "missing_field"
  | "unexpected_field"
  | "invalid_value"
  | "invariant_violation";

export class SolutionBranchValidationError extends Error {
  readonly code: SolutionBranchValidationCode;
  readonly path: string;

  constructor(code: SolutionBranchValidationCode, path: string, message: string) {
    super(`${path}: ${message}`);
    this.name = "SolutionBranchValidationError";
    this.code = code;
    this.path = path;
  }
}

function fail(code: SolutionBranchValidationCode, path: string, message: string): never {
  throw new SolutionBranchValidationError(code, path, message);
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

export function validateSolutionBranch(input: unknown): asserts input is SolutionBranch {
  const path = "$";
  const value = object(input, path);
  closed(
    value,
    ["branchId", "projectId", "name", "status", "createdFromHeadId", "createdBy", "createdAt", "discardedAt"],
    path,
  );
  requiredString(value, "branchId", path);
  requiredString(value, "projectId", path);
  requiredString(value, "name", path);
  const status = requiredString(value, "status", path);
  if (status !== "active" && status !== "discarded") fail("invalid_value", "$.status", "is unsupported");
  optionalString(value, "createdFromHeadId", path);
  requiredString(value, "createdBy", path);
  isoDate(value, "createdAt", path);
  const discardedAt = value["discardedAt"] === undefined ? undefined : isoDate(value, "discardedAt", path);
  if (status === "active" && discardedAt !== undefined) {
    fail("invariant_violation", "$.discardedAt", "active branches cannot be discarded");
  }
  if (status === "discarded" && discardedAt === undefined) {
    fail("missing_field", "$.discardedAt", "discarded branches require a timestamp");
  }
}

export function validateSolutionBranchHead(input: unknown): asserts input is SolutionBranchHead {
  const path = "$";
  const value = object(input, path);
  closed(
    value,
    [
      "headId",
      "branchId",
      "projectId",
      "sequence",
      "parentHeadId",
      "specRevisionId",
      "codeRevisionId",
      "designSystemRevisionId",
      "requirementSetRevisionId",
      "advancedBy",
      "advancedAt",
    ],
    path,
  );
  const headId = requiredString(value, "headId", path);
  requiredString(value, "branchId", path);
  requiredString(value, "projectId", path);
  const sequence = value["sequence"];
  if (typeof sequence !== "number" || !Number.isSafeInteger(sequence) || sequence < 1) {
    fail("invalid_value", "$.sequence", "must be a positive safe integer");
  }
  const parentHeadId = optionalString(value, "parentHeadId", path);
  if (parentHeadId === headId) fail("invariant_violation", "$.parentHeadId", "cannot reference the head itself");
  if (sequence > 1 && parentHeadId === undefined) {
    fail("missing_field", "$.parentHeadId", "non-initial branch heads require one parent");
  }
  requiredString(value, "specRevisionId", path);
  requiredString(value, "codeRevisionId", path);
  requiredString(value, "designSystemRevisionId", path);
  requiredString(value, "requirementSetRevisionId", path);
  requiredString(value, "advancedBy", path);
  isoDate(value, "advancedAt", path);
}

export function assertSolutionBranchHeadSuccessor(
  previous: SolutionBranchHead,
  next: SolutionBranchHead,
): void {
  validateSolutionBranchHead(previous);
  validateSolutionBranchHead(next);
  if (next.projectId !== previous.projectId) {
    fail("invariant_violation", "$.projectId", "successor must stay in the same Project");
  }
  if (next.branchId !== previous.branchId) {
    fail("invariant_violation", "$.branchId", "successor must stay in the same branch");
  }
  if (next.sequence !== previous.sequence + 1) {
    fail("invariant_violation", "$.sequence", "successor sequence must advance by exactly one");
  }
  if (next.parentHeadId !== previous.headId) {
    fail("invariant_violation", "$.parentHeadId", "successor must reference the previous head");
  }
}
