import type {
  BoardCommand,
  BoardOperation,
  Precondition,
} from "@societas/board-schema";
import {
  CommandRejected,
  validateNewElement,
  validateTransform,
} from "@societas/operations";
import { rejectIntake } from "./errors.js";

type RecordValue = Record<string, unknown>;

const COMMAND_KEYS = new Set([
  "commandId",
  "boardId",
  "requestedIntent",
  "idempotencyKey",
  "baseBoardRevision",
  "preconditions",
  "operations",
  "clientTimestamp",
]);

const PRECONDITION_KEYS = new Set([
  "entityType",
  "entityId",
  "expectedRevision",
  "expectedRevisionId",
  "expectedContentHash",
]);

const PRECONDITION_TYPES = new Set([
  "element",
  "artifact",
  "context",
  "designSystem",
  "board",
]);

const OPERATION_KEYS: Record<BoardOperation["type"], ReadonlySet<string>> = {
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

const OPERATION_TYPES = new Set(Object.keys(OPERATION_KEYS));

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function recordAt(value: unknown, path: string): RecordValue {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    rejectIntake("invalid_type", "must be an object", path);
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
      rejectIntake("forbidden_field", "field is not part of the contract", `${path}.${key}`);
    }
  }
}

function stringAt(value: RecordValue, key: string, path: string): string {
  const fieldPath = `${path}.${key}`;
  if (!(key in value)) {
    rejectIntake("missing_required_field", "field is required", fieldPath);
  }
  const field = value[key];
  if (typeof field !== "string") {
    rejectIntake("invalid_type", "must be a string", fieldPath);
  }
  if (field === "") {
    rejectIntake("invalid_value", "must be non-empty", fieldPath);
  }
  return field;
}

function optionalStringAt(
  value: RecordValue,
  key: string,
  path: string,
  nonEmpty = false,
): void {
  if (value[key] === undefined) return;
  if (typeof value[key] !== "string") {
    rejectIntake("invalid_type", "must be a string when present", `${path}.${key}`);
  }
  if (nonEmpty && value[key] === "") {
    rejectIntake("invalid_value", "must be non-empty when present", `${path}.${key}`);
  }
}

function safeIntegerAt(
  value: RecordValue,
  key: string,
  path: string,
  optional = false,
): number | undefined {
  const fieldPath = `${path}.${key}`;
  if (value[key] === undefined && optional) return undefined;
  if (!(key in value)) {
    rejectIntake("missing_required_field", "field is required", fieldPath);
  }
  const field = value[key];
  if (typeof field !== "number" || !Number.isSafeInteger(field) || field < 0) {
    rejectIntake("invalid_value", "must be a safe integer >= 0", fieldPath);
  }
  return field;
}

function arrayAt(value: RecordValue, key: string, path: string): unknown[] {
  const fieldPath = `${path}.${key}`;
  if (!(key in value)) {
    rejectIntake("missing_required_field", "field is required", fieldPath);
  }
  const field = value[key];
  if (!Array.isArray(field)) {
    rejectIntake("invalid_type", "must be an array", fieldPath);
  }
  return field;
}

function stringArray(
  value: unknown,
  path: string,
  options: { nonEmpty?: boolean; unique?: boolean } = {},
): string[] {
  if (!Array.isArray(value)) {
    rejectIntake("invalid_type", "must be an array", path);
  }
  if (options.nonEmpty === true && value.length === 0) {
    rejectIntake("invalid_value", "must contain at least one item", path);
  }
  const strings = value.map((entry, index) => {
    if (typeof entry !== "string") {
      rejectIntake("invalid_type", "must be a string", `${path}[${index}]`);
    }
    if (entry === "") {
      rejectIntake("invalid_value", "must be non-empty", `${path}[${index}]`);
    }
    return entry;
  });
  if (options.unique === true && new Set(strings).size !== strings.length) {
    rejectIntake("invalid_value", "must not contain duplicates", path);
  }
  return strings;
}

function payloadValidation(
  path: string,
  validate: () => void,
): void {
  try {
    validate();
  } catch (error: unknown) {
    if (!(error instanceof CommandRejected)) throw error;
    rejectIntake("invalid_value", error.rejection.message, path, {
      domainCode: error.rejection.code,
      ...(error.rejection.detail ?? {}),
    });
  }
}

function validatePrecondition(value: unknown, path: string): Precondition {
  const precondition = recordAt(value, path);
  noExtraKeys(precondition, PRECONDITION_KEYS, path);
  const entityType = stringAt(precondition, "entityType", path);
  if (!PRECONDITION_TYPES.has(entityType)) {
    rejectIntake("unsupported_value", "unsupported precondition entityType", `${path}.entityType`, {
      value: entityType,
    });
  }
  stringAt(precondition, "entityId", path);
  const hasRevision = precondition["expectedRevision"] !== undefined;
  const hasRevisionId = precondition["expectedRevisionId"] !== undefined;
  const hasContentHash = precondition["expectedContentHash"] !== undefined;
  if (entityType === "element" || entityType === "board") {
    safeIntegerAt(precondition, "expectedRevision", path);
    if (hasRevisionId) {
      rejectIntake("forbidden_field", "field is not valid for this entityType", `${path}.expectedRevisionId`);
    }
    if (hasContentHash) {
      rejectIntake("forbidden_field", "field is not valid for this entityType", `${path}.expectedContentHash`);
    }
  } else {
    if (hasRevision) {
      rejectIntake("forbidden_field", "field is not valid for this entityType", `${path}.expectedRevision`);
    }
    if (!hasRevisionId && !hasContentHash) {
      rejectIntake(
        "missing_required_field",
        "expectedRevisionId or expectedContentHash is required",
        path,
      );
    }
    optionalStringAt(precondition, "expectedRevisionId", path, true);
    optionalStringAt(precondition, "expectedContentHash", path, true);
  }
  return precondition as unknown as Precondition;
}

function validateOperation(value: unknown, path: string): BoardOperation {
  const operation = recordAt(value, path);
  const operationId = stringAt(operation, "operationId", path);
  const type = stringAt(operation, "type", path);
  if (!OPERATION_TYPES.has(type)) {
    rejectIntake("unsupported_value", "unsupported MVP-0 operation type", `${path}.type`, {
      value: type,
    });
  }
  if (!("schemaVersion" in operation)) {
    rejectIntake("missing_required_field", "field is required", `${path}.schemaVersion`);
  }
  if (typeof operation["schemaVersion"] !== "number") {
    rejectIntake("invalid_type", "must be a number", `${path}.schemaVersion`);
  }
  if (operation["schemaVersion"] !== 1) {
    rejectIntake("unsupported_value", "schemaVersion must be 1", `${path}.schemaVersion`, {
      value: operation["schemaVersion"],
    });
  }
  const operationType = type as BoardOperation["type"];
  noExtraKeys(operation, OPERATION_KEYS[operationType], path);

  switch (operationType) {
    case "createElement": {
      const element = recordAt(operation["element"], `${path}.element`);
      optionalStringAt(operation, "parentId", path, true);
      safeIntegerAt(operation, "index", path, true);
      payloadValidation(`${path}.element`, () => validateNewElement(element));
      break;
    }
    case "updateElementFields": {
      stringAt(operation, "elementId", path);
      const fields = recordAt(operation["fields"], `${path}.fields`);
      if (Object.keys(fields).length === 0) {
        rejectIntake("invalid_value", "must contain at least one field", `${path}.fields`);
      }
      break;
    }
    case "deleteElements":
      stringArray(operation["elementIds"], `${path}.elementIds`, {
        nonEmpty: true,
        unique: true,
      });
      break;
    case "transformElements": {
      const transforms = arrayAt(operation, "transforms", path);
      if (transforms.length === 0) {
        rejectIntake("invalid_value", "must contain at least one transform", `${path}.transforms`);
      }
      const elementIds = transforms.map((entry, index) => {
        const itemPath = `${path}.transforms[${index}]`;
        const item = recordAt(entry, itemPath);
        noExtraKeys(item, new Set(["elementId", "transform"]), itemPath);
        const elementId = stringAt(item, "elementId", itemPath);
        payloadValidation(`${itemPath}.transform`, () =>
          validateTransform(elementId, item["transform"]),
        );
        return elementId;
      });
      if (new Set(elementIds).size !== elementIds.length) {
        rejectIntake("invalid_value", "elementId must not repeat", `${path}.transforms`);
      }
      break;
    }
    case "reparentElements": {
      const moves = arrayAt(operation, "moves", path);
      if (moves.length === 0) {
        rejectIntake("invalid_value", "must contain at least one move", `${path}.moves`);
      }
      const elementIds = moves.map((entry, index) => {
        const itemPath = `${path}.moves[${index}]`;
        const item = recordAt(entry, itemPath);
        noExtraKeys(item, new Set(["elementId", "newParentId", "index"]), itemPath);
        const elementId = stringAt(item, "elementId", itemPath);
        optionalStringAt(item, "newParentId", itemPath, true);
        safeIntegerAt(item, "index", itemPath, true);
        return elementId;
      });
      if (new Set(elementIds).size !== elementIds.length) {
        rejectIntake("invalid_value", "elementId must not repeat", `${path}.moves`);
      }
      break;
    }
    case "reorderChildren":
      stringAt(operation, "parentKey", path);
      stringArray(operation["orderedChildIds"], `${path}.orderedChildIds`, {
        unique: true,
      });
      break;
    case "replaceArtifactRevision":
      stringAt(operation, "elementId", path);
      stringAt(operation, "artifactId", path);
      stringAt(operation, "artifactRevisionId", path);
      break;
    case "setBoardContext":
      stringAt(operation, "contextRevisionId", path);
      optionalStringAt(operation, "designSystemRevisionId", path, true);
      break;
  }
  return operation as unknown as BoardOperation;
}

export function parseBoardCommandIntake(raw: unknown): BoardCommand {
  const path = "$";
  const command = recordAt(raw, path);
  noExtraKeys(command, COMMAND_KEYS, path);
  stringAt(command, "commandId", path);
  stringAt(command, "boardId", path);
  optionalStringAt(command, "requestedIntent", path);
  stringAt(command, "idempotencyKey", path);
  safeIntegerAt(command, "baseBoardRevision", path, true);
  stringAt(command, "clientTimestamp", path);

  const preconditions = arrayAt(command, "preconditions", path).map(
    (precondition, index) =>
      validatePrecondition(precondition, `$.preconditions[${index}]`),
  );
  const rawOperations = arrayAt(command, "operations", path);
  if (rawOperations.length === 0) {
    rejectIntake("invalid_value", "must contain at least one operation", "$.operations");
  }
  const operations = rawOperations.map((operation, index) =>
    validateOperation(operation, `$.operations[${index}]`),
  );
  const operationIds = operations.map((operation) => operation.operationId);
  if (new Set(operationIds).size !== operationIds.length) {
    rejectIntake("invalid_value", "operationId must not repeat", "$.operations");
  }

  return clone({
    ...command,
    preconditions,
    operations,
  }) as BoardCommand;
}
