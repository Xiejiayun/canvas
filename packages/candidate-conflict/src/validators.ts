import {
  ContractRejected,
  validateCandidateRevision,
} from "@societas/agent-contracts";
import type { BoardOperation, Precondition } from "@societas/board-schema";

import { rejectConflictClassifier } from "./errors.js";
import type {
  ClassifierInput,
  CurrentPreconditionState,
  ProposedOperationInput,
} from "./types.js";

type RecordValue = Record<string, unknown>;

const INPUT_KEYS = new Set([
  "baseSnapshotId",
  "baseBoardSequence",
  "currentBoardSequence",
  "proposedOperations",
  "currentPreconditionStates",
]);

const PROPOSED_OPERATION_KEYS = new Set(["operation", "preconditions"]);
const CURRENT_STATE_KEYS = new Set([
  "entityType",
  "entityId",
  "revisionId",
  "contentHash",
]);
const CURRENT_STATE_TYPES = new Set(["artifact", "context", "designSystem"]);

const OPERATION_KEYS: Record<BoardOperation["type"], ReadonlySet<string> | undefined> = {
  // Only trusted history can restore a deleted identity. Candidate proposals
  // must never be able to reserve or resurrect Board element revisions.
  restoreElements: undefined,
  createElement: new Set([
    "operationId",
    "schemaVersion",
    "type",
    "element",
    "parentId",
    "index",
  ]),
  updateElementFields: new Set([
    "operationId",
    "schemaVersion",
    "type",
    "elementId",
    "fields",
  ]),
  deleteElements: new Set([
    "operationId",
    "schemaVersion",
    "type",
    "elementIds",
  ]),
  transformElements: new Set([
    "operationId",
    "schemaVersion",
    "type",
    "transforms",
  ]),
  reparentElements: new Set([
    "operationId",
    "schemaVersion",
    "type",
    "moves",
  ]),
  reorderChildren: new Set([
    "operationId",
    "schemaVersion",
    "type",
    "parentKey",
    "orderedChildIds",
  ]),
  replaceArtifactRevision: new Set([
    "operationId",
    "schemaVersion",
    "type",
    "elementId",
    "artifactId",
    "artifactRevisionId",
  ]),
  setBoardContext: new Set([
    "operationId",
    "schemaVersion",
    "type",
    "contextRevisionId",
    "designSystemRevisionId",
  ]),
};

function recordAt(value: unknown, path: string): RecordValue {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    rejectConflictClassifier("invalid_type", "must be an object", path);
  }
  return value as RecordValue;
}

function noExtraKeys(
  value: RecordValue,
  allowed: ReadonlySet<string>,
  path: string,
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      rejectConflictClassifier(
        "forbidden_field",
        "field is not part of the classifier contract",
        `${path}.${key}`,
      );
    }
  }
}

function stringAt(value: RecordValue, key: string, path: string): string {
  const fieldPath = `${path}.${key}`;
  if (!(key in value)) {
    rejectConflictClassifier("missing_required_field", "field is required", fieldPath);
  }
  const field = value[key];
  if (typeof field !== "string") {
    rejectConflictClassifier("invalid_type", "must be a string", fieldPath);
  }
  if (field === "") {
    rejectConflictClassifier("invalid_value", "must be non-empty", fieldPath);
  }
  return field;
}

function optionalStringAt(
  value: RecordValue,
  key: string,
  path: string,
): string | undefined {
  const field = value[key];
  if (field === undefined) return undefined;
  if (typeof field !== "string") {
    rejectConflictClassifier(
      "invalid_type",
      "must be a string when present",
      `${path}.${key}`,
    );
  }
  if (field === "") {
    rejectConflictClassifier(
      "invalid_value",
      "must be non-empty when present",
      `${path}.${key}`,
    );
  }
  return field;
}

function safeIntegerAt(value: RecordValue, key: string, path: string): number {
  const fieldPath = `${path}.${key}`;
  if (!(key in value)) {
    rejectConflictClassifier("missing_required_field", "field is required", fieldPath);
  }
  const field = value[key];
  if (typeof field !== "number") {
    rejectConflictClassifier("invalid_type", "must be a number", fieldPath);
  }
  if (!Number.isSafeInteger(field) || field < 0) {
    rejectConflictClassifier(
      "invalid_value",
      "must be a safe integer >= 0",
      fieldPath,
    );
  }
  return field;
}

function arrayAt(value: RecordValue, key: string, path: string): unknown[] {
  const fieldPath = `${path}.${key}`;
  if (!(key in value)) {
    rejectConflictClassifier("missing_required_field", "field is required", fieldPath);
  }
  const field = value[key];
  if (!Array.isArray(field)) {
    rejectConflictClassifier("invalid_type", "must be an array", fieldPath);
  }
  return field;
}

function contractRejectionPath(
  message: string,
  detail: Record<string, unknown> | undefined,
  operationPath: string,
  envelopePath: string,
): string {
  const preconditionIndex = /preconditions\[(\d+)\]/.exec(message)?.[1];
  if (preconditionIndex !== undefined) {
    const field = detail?.["field"];
    return field === undefined
      ? `${envelopePath}.preconditions[${preconditionIndex}]`
      : `${envelopePath}.preconditions[${preconditionIndex}].${String(field)}`;
  }
  return message.includes("proposedOperations") ? operationPath : envelopePath;
}

function validateOperationEnvelope(
  input: unknown,
  index: number,
): ProposedOperationInput {
  const path = `$.proposedOperations[${index}]`;
  const value = recordAt(input, path);
  noExtraKeys(value, PROPOSED_OPERATION_KEYS, path);
  if (!("operation" in value)) {
    rejectConflictClassifier(
      "missing_required_field",
      "field is required",
      `${path}.operation`,
    );
  }
  const operationPath = `${path}.operation`;
  const operation = recordAt(value["operation"], operationPath);
  const operationType = operation["type"];
  if (typeof operationType !== "string") {
    rejectConflictClassifier("invalid_type", "must be a string", `${operationPath}.type`);
  }
  const allowedKeys = OPERATION_KEYS[operationType as BoardOperation["type"]];
  if (allowedKeys === undefined) {
    rejectConflictClassifier(
      "unsupported_value",
      "must be an MVP-0 operation type",
      `${operationPath}.type`,
    );
  }
  noExtraKeys(operation, allowedKeys, operationPath);
  const preconditions = arrayAt(value, "preconditions", path);

  try {
    validateCandidateRevision({
      id: `candidate-conflict-validation-${index}`,
      candidateSetId: "candidate-conflict-validation",
      revisionNumber: 1,
      proposedOperations: [operation],
      proposedArtifactRevisions: [],
      preconditions,
      previewRefs: [],
      validation: { status: "valid", messages: [] },
      provenance: { source: "human" },
    });
  } catch (error) {
    if (error instanceof ContractRejected) {
      rejectConflictClassifier(
        error.rejection.code === "forbidden_field"
          ? "forbidden_field"
          : error.rejection.code === "unsupported_enum_value"
            ? "unsupported_value"
            : "invalid_value",
        error.rejection.message,
        contractRejectionPath(
          error.rejection.message,
          error.rejection.detail,
          operationPath,
          path,
        ),
        error.rejection.detail,
      );
    }
    throw error;
  }
  return {
    operation: operation as unknown as BoardOperation,
    preconditions: preconditions as Precondition[],
  };
}

function validateCurrentState(
  input: unknown,
  index: number,
): CurrentPreconditionState {
  const path = `$.currentPreconditionStates[${index}]`;
  const value = recordAt(input, path);
  noExtraKeys(value, CURRENT_STATE_KEYS, path);
  const entityType = stringAt(value, "entityType", path);
  if (!CURRENT_STATE_TYPES.has(entityType)) {
    rejectConflictClassifier(
      "unsupported_value",
      "must be artifact, context, or designSystem",
      `${path}.entityType`,
    );
  }
  const revisionId = optionalStringAt(value, "revisionId", path);
  const contentHash = optionalStringAt(value, "contentHash", path);
  if (revisionId === undefined && contentHash === undefined) {
    rejectConflictClassifier(
      "missing_required_field",
      "revisionId or contentHash is required",
      path,
    );
  }
  const state: CurrentPreconditionState = {
    entityType: entityType as CurrentPreconditionState["entityType"],
    entityId: stringAt(value, "entityId", path),
  };
  if (revisionId !== undefined) state.revisionId = revisionId;
  if (contentHash !== undefined) state.contentHash = contentHash;
  return state;
}

export function parseClassifierInput(input: unknown): ClassifierInput {
  const value = recordAt(input, "$");
  noExtraKeys(value, INPUT_KEYS, "$");
  const baseBoardSequence = safeIntegerAt(value, "baseBoardSequence", "$");
  const currentBoardSequence = safeIntegerAt(value, "currentBoardSequence", "$");
  if (baseBoardSequence > currentBoardSequence) {
    rejectConflictClassifier(
      "invalid_value",
      "must not be ahead of currentBoardSequence",
      "$.baseBoardSequence",
      { baseBoardSequence, currentBoardSequence },
    );
  }
  const proposedOperations = arrayAt(value, "proposedOperations", "$").map(
    validateOperationEnvelope,
  );
  const currentPreconditionStates = arrayAt(
    value,
    "currentPreconditionStates",
    "$",
  ).map(validateCurrentState);

  const seenOperations = new Set<string>();
  for (const [index, proposed] of proposedOperations.entries()) {
    const operationId = proposed.operation.operationId;
    if (seenOperations.has(operationId)) {
      rejectConflictClassifier(
        "invalid_value",
        "operationId must be unique",
        `$.proposedOperations[${index}].operation.operationId`,
      );
    }
    seenOperations.add(operationId);
  }

  const seenStates = new Set<string>();
  for (const [index, state] of currentPreconditionStates.entries()) {
    const key = `${state.entityType}:${state.entityId}`;
    if (seenStates.has(key)) {
      rejectConflictClassifier(
        "invalid_value",
        "entity state must be unique",
        `$.currentPreconditionStates[${index}]`,
      );
    }
    seenStates.add(key);
  }

  return {
    baseSnapshotId: stringAt(value, "baseSnapshotId", "$"),
    baseBoardSequence,
    currentBoardSequence,
    proposedOperations,
    currentPreconditionStates,
  };
}
