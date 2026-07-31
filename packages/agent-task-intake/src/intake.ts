import {
  ContractRejected,
  validateAgentTask,
  validateSelectionProjection,
  type AgentTask,
  type SelectionProjection,
} from "@societas/agent-contracts";
import type { ISODateTime } from "@societas/board-schema";

import { rejectAgentTaskIntake } from "./errors.js";

type RecordValue = Record<string, unknown>;

const TASK_KEYS = new Set([
  "id",
  "projectId",
  "boardId",
  "actorId",
  "capability",
  "structuredIntent",
  "rawPromptRef",
  "selectionProjection",
  "contextRevisionId",
  "designSystemRevisionId",
  "baseBoardRevision",
  "visibility",
]);

const SELECTION_KEYS = new Set([
  "selectedElementIds",
  "selectedArtifactRevisionId",
  "selectedPageId",
  "selectedSemanticObjectIds",
  "pinnedContextRevisionId",
  "pinnedDesignSystemRevisionId",
  "allowedOperationTypes",
]);

export interface AgentTaskIntakeServerFields {
  createdAt: ISODateTime;
}

function recordAt(value: unknown, path: string): RecordValue {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    rejectAgentTaskIntake("invalid_type", "must be an object", path);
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
      rejectAgentTaskIntake(
        "forbidden_field",
        "field is not part of the submission contract",
        `${path}.${key}`,
      );
    }
  }
}

function stringAt(value: RecordValue, key: string, path: string): string {
  const fieldPath = `${path}.${key}`;
  if (!(key in value)) {
    rejectAgentTaskIntake("missing_required_field", "field is required", fieldPath);
  }
  const field = value[key];
  if (typeof field !== "string") {
    rejectAgentTaskIntake("invalid_type", "must be a string", fieldPath);
  }
  if (field === "") {
    rejectAgentTaskIntake("invalid_value", "must be non-empty", fieldPath);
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
    rejectAgentTaskIntake(
      "invalid_type",
      "must be a string when present",
      `${path}.${key}`,
    );
  }
  if (field === "") {
    rejectAgentTaskIntake(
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
    rejectAgentTaskIntake("missing_required_field", "field is required", fieldPath);
  }
  const field = value[key];
  if (typeof field !== "number") {
    rejectAgentTaskIntake("invalid_type", "must be a number", fieldPath);
  }
  if (!Number.isSafeInteger(field) || field < 0) {
    rejectAgentTaskIntake(
      "invalid_value",
      "must be a safe integer >= 0",
      fieldPath,
    );
  }
  return field;
}

function stringArrayAt(
  value: RecordValue,
  key: string,
  path: string,
  nonEmpty: boolean,
): string[] {
  const fieldPath = `${path}.${key}`;
  if (!(key in value)) {
    rejectAgentTaskIntake("missing_required_field", "field is required", fieldPath);
  }
  const field = value[key];
  if (!Array.isArray(field)) {
    rejectAgentTaskIntake("invalid_type", "must be an array", fieldPath);
  }
  if (nonEmpty && field.length === 0) {
    rejectAgentTaskIntake("invalid_value", "must contain at least one item", fieldPath);
  }
  const result = field.map((entry, index) => {
    if (typeof entry !== "string") {
      rejectAgentTaskIntake(
        "invalid_type",
        "must be a string",
        `${fieldPath}[${index}]`,
      );
    }
    if (entry === "") {
      rejectAgentTaskIntake(
        "invalid_value",
        "must be non-empty",
        `${fieldPath}[${index}]`,
      );
    }
    return entry;
  });
  if (new Set(result).size !== result.length) {
    rejectAgentTaskIntake("invalid_value", "must not contain duplicates", fieldPath);
  }
  return result;
}

function cloneJsonValue(value: unknown, path: string): unknown {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      rejectAgentTaskIntake("invalid_value", "must be a finite number", path);
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((entry, index) => cloneJsonValue(entry, `${path}[${index}]`));
  }
  if (typeof value !== "object" || value === null) {
    rejectAgentTaskIntake("invalid_type", "must contain only JSON values", path);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    rejectAgentTaskIntake("invalid_type", "must contain only plain JSON objects", path);
  }
  const clone: RecordValue = {};
  for (const [key, entry] of Object.entries(value as RecordValue)) {
    clone[key] = cloneJsonValue(entry, `${path}.${key}`);
  }
  return clone;
}

function structuredIntentAt(value: RecordValue): Record<string, unknown> {
  const fieldPath = "$.structuredIntent";
  if (!("structuredIntent" in value)) {
    rejectAgentTaskIntake("missing_required_field", "field is required", fieldPath);
  }
  const intent = recordAt(value["structuredIntent"], fieldPath);
  return cloneJsonValue(intent, fieldPath) as Record<string, unknown>;
}

function selectionAt(value: RecordValue): SelectionProjection {
  const path = "$.selectionProjection";
  if (!("selectionProjection" in value)) {
    rejectAgentTaskIntake("missing_required_field", "field is required", path);
  }
  const selection = recordAt(value["selectionProjection"], path);
  noExtraKeys(selection, SELECTION_KEYS, path);

  const projected: SelectionProjection = {
    selectedElementIds: stringArrayAt(
      selection,
      "selectedElementIds",
      path,
      true,
    ),
    pinnedContextRevisionId: stringAt(
      selection,
      "pinnedContextRevisionId",
      path,
    ),
    allowedOperationTypes: stringArrayAt(
      selection,
      "allowedOperationTypes",
      path,
      false,
    ),
  };
  const pinnedDesignSystemRevisionId = optionalStringAt(
    selection,
    "pinnedDesignSystemRevisionId",
    path,
  );
  if (pinnedDesignSystemRevisionId !== undefined) {
    projected.pinnedDesignSystemRevisionId = pinnedDesignSystemRevisionId;
  }
  const selectedArtifactRevisionId = optionalStringAt(
    selection,
    "selectedArtifactRevisionId",
    path,
  );
  if (selectedArtifactRevisionId !== undefined) {
    projected.selectedArtifactRevisionId = selectedArtifactRevisionId;
  }
  const selectedPageId = optionalStringAt(selection, "selectedPageId", path);
  if (selectedPageId !== undefined) projected.selectedPageId = selectedPageId;
  if (selection["selectedSemanticObjectIds"] !== undefined) {
    projected.selectedSemanticObjectIds = stringArrayAt(
      selection,
      "selectedSemanticObjectIds",
      path,
      false,
    );
  }

  try {
    validateSelectionProjection(projected);
  } catch (error) {
    if (error instanceof ContractRejected) {
      const unsupported = error.rejection.detail?.["value"];
      const index = projected.allowedOperationTypes.findIndex(
        (operationType) => operationType === unsupported,
      );
      rejectAgentTaskIntake(
        error.rejection.code === "unsupported_enum_value"
          ? "unsupported_value"
          : "invalid_value",
        error.rejection.message,
        index >= 0
          ? `${path}.allowedOperationTypes[${index}]`
          : `${path}.allowedOperationTypes`,
        error.rejection.detail,
      );
    }
    throw error;
  }
  return projected;
}

export function parseAgentTaskIntake(
  raw: unknown,
  serverFields: AgentTaskIntakeServerFields,
): AgentTask {
  const value = recordAt(raw, "$");
  noExtraKeys(value, TASK_KEYS, "$");

  const visibility = stringAt(value, "visibility", "$");
  if (visibility !== "private" && visibility !== "shared") {
    rejectAgentTaskIntake(
      "unsupported_value",
      "must be private or shared",
      "$.visibility",
    );
  }

  const task: AgentTask = {
    id: stringAt(value, "id", "$"),
    projectId: stringAt(value, "projectId", "$"),
    boardId: stringAt(value, "boardId", "$"),
    actorId: stringAt(value, "actorId", "$"),
    capability: stringAt(value, "capability", "$"),
    structuredIntent: structuredIntentAt(value),
    selectionProjection: selectionAt(value),
    contextRevisionId: stringAt(value, "contextRevisionId", "$"),
    baseBoardRevision: safeIntegerAt(value, "baseBoardRevision", "$"),
    visibility,
    status: "created",
    createdAt: serverFields.createdAt,
  };
  const rawPromptRef = optionalStringAt(value, "rawPromptRef", "$");
  if (rawPromptRef !== undefined) task.rawPromptRef = rawPromptRef;
  const designSystemRevisionId = optionalStringAt(
    value,
    "designSystemRevisionId",
    "$",
  );
  if (designSystemRevisionId !== undefined) {
    task.designSystemRevisionId = designSystemRevisionId;
  }

  try {
    validateAgentTask(task);
  } catch (error) {
    if (error instanceof ContractRejected) {
      rejectAgentTaskIntake(
        "invalid_value",
        error.rejection.message,
        "$.createdAt",
        error.rejection.detail,
      );
    }
    throw error;
  }
  return task;
}
