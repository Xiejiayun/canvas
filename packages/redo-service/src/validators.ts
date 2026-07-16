import { reject } from "./errors.js";
import type { PrepareRedoInput } from "./types.js";

type RecordValue = Record<string, unknown>;

const INPUT_KEYS = [
  "targetTransactionId",
  "idempotencyKey",
  "baseBoardSequence",
] as const;

function asObject(input: unknown): RecordValue {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    reject("invalid_input", "redo input must be an object", { path: "$" });
  }
  return input as RecordValue;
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

export function parsePrepareRedoInput(input: unknown): PrepareRedoInput {
  const value = asObject(input);
  for (const field of Object.keys(value)) {
    if (!INPUT_KEYS.includes(field as (typeof INPUT_KEYS)[number])) {
      reject("forbidden_field", "redo input contains a forbidden field", {
        path: `$.${field}`,
      });
    }
  }
  for (const field of INPUT_KEYS) {
    if (!(field in value)) {
      reject("invalid_input", `${field} is required`, { path: `$.${field}` });
    }
  }
  const baseBoardSequence = value["baseBoardSequence"];
  if (
    typeof baseBoardSequence !== "number" ||
    !Number.isSafeInteger(baseBoardSequence) ||
    baseBoardSequence < 0
  ) {
    reject("invalid_input", "baseBoardSequence must be a safe integer >= 0", {
      path: "$.baseBoardSequence",
    });
  }
  return {
    targetTransactionId: requireString(value, "targetTransactionId"),
    idempotencyKey: requireString(value, "idempotencyKey"),
    baseBoardSequence,
  };
}
