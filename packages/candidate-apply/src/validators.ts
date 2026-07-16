import { reject } from "./errors.js";
import type { ApplyCandidateSetInput } from "./types.js";

type RecordValue = Record<string, unknown>;

const INPUT_KEYS = [
  "candidateSetId",
  "actorId",
  "idempotencyKey",
  "requestHash",
  "expectedBaseBoardSequence",
] as const;

function asObject(value: unknown): RecordValue {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    reject("invalid_input", "apply input must be an object", { path: "$" });
  }
  return value as RecordValue;
}

function requireString(value: RecordValue, field: string): string {
  const candidate = value[field];
  if (typeof candidate !== "string" || candidate.length === 0) {
    reject("invalid_input", `${field} must be a non-empty string`, {
      path: `$.${field}`,
    });
  }
  return candidate;
}

export function parseApplyCandidateSetInput(input: unknown): ApplyCandidateSetInput {
  const value = asObject(input);
  for (const field of Object.keys(value)) {
    if (!INPUT_KEYS.includes(field as (typeof INPUT_KEYS)[number])) {
      reject("forbidden_field", "apply input contains a forbidden field", {
        path: `$.${field}`,
      });
    }
  }
  for (const field of INPUT_KEYS) {
    if (!(field in value)) {
      reject("invalid_input", `${field} is required`, { path: `$.${field}` });
    }
  }
  const expectedBaseBoardSequence = value["expectedBaseBoardSequence"];
  if (
    typeof expectedBaseBoardSequence !== "number" ||
    !Number.isSafeInteger(expectedBaseBoardSequence) ||
    expectedBaseBoardSequence < 0
  ) {
    reject("invalid_input", "expectedBaseBoardSequence must be a safe integer >= 0", {
      path: "$.expectedBaseBoardSequence",
    });
  }
  return {
    candidateSetId: requireString(value, "candidateSetId"),
    actorId: requireString(value, "actorId"),
    idempotencyKey: requireString(value, "idempotencyKey"),
    requestHash: requireString(value, "requestHash"),
    expectedBaseBoardSequence,
  };
}
