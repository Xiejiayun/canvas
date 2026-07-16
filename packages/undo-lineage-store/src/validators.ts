import { reject } from "./errors.js";
import type {
  RecordRedoInput,
  RecordUndoInput,
  RegisterOriginalInput,
} from "./types.js";

type RecordValue = Record<string, unknown>;

function asObject(input: unknown, what: string): RecordValue {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    reject("invalid_input", `${what} must be an object`, { path: "$" });
  }
  return input as RecordValue;
}

function assertExactKeys(
  value: RecordValue,
  allowed: readonly string[],
  what: string,
): void {
  for (const field of Object.keys(value)) {
    if (!allowed.includes(field)) {
      reject("forbidden_field", `${what} contains a forbidden field`, {
        path: `$.${field}`,
      });
    }
  }
  for (const field of allowed) {
    if (!(field in value)) {
      reject("invalid_input", `${field} is required`, { path: `$.${field}` });
    }
  }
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

export function parseRegisterOriginalInput(input: unknown): RegisterOriginalInput {
  const value = asObject(input, "registerOriginal input");
  assertExactKeys(value, ["originalTransactionId"], "registerOriginal input");
  return {
    originalTransactionId: requireString(value, "originalTransactionId"),
  };
}

export function parseRecordUndoInput(input: unknown): RecordUndoInput {
  const value = asObject(input, "recordUndo input");
  assertExactKeys(
    value,
    ["originalTransactionId", "undoTransactionId"],
    "recordUndo input",
  );
  return {
    originalTransactionId: requireString(value, "originalTransactionId"),
    undoTransactionId: requireString(value, "undoTransactionId"),
  };
}

export function parseRecordRedoInput(input: unknown): RecordRedoInput {
  const value = asObject(input, "recordRedo input");
  assertExactKeys(
    value,
    ["originalTransactionId", "redoTransactionId"],
    "recordRedo input",
  );
  return {
    originalTransactionId: requireString(value, "originalTransactionId"),
    redoTransactionId: requireString(value, "redoTransactionId"),
  };
}

export function parseTransactionId(input: unknown): string {
  if (typeof input !== "string" || input.length === 0) {
    reject("invalid_input", "originalTransactionId must be a non-empty string", {
      path: "$",
    });
  }
  return input;
}
