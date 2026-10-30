import { createHash } from "node:crypto";

import {
  WORKFLOW_BLOCK_PORTS,
  WORKFLOW_CONTEXT_KINDS,
  type WorkflowBlock,
  type WorkflowGraphDocument,
} from "./contracts.js";
import type {
  WorkflowBlockRunError,
  WorkflowContextValue,
  WorkflowJsonValue,
  WorkflowPortOutput,
  WorkflowRun,
  WorkflowRunEvent,
  WorkflowRunEventInput,
} from "./run-contracts.js";
import {
  validateWorkflowGraphDocument,
  WorkflowGraphValidationError,
} from "./validation.js";

type JsonRecord = Record<string, unknown>;

const UTC_MILLIS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
const SHA256 = /^sha256:[a-f0-9]{64}$/u;
const EVENT_TYPES = new Set([
  "run_started",
  "block_started",
  "block_succeeded",
  "block_failed",
  "run_cancel_requested",
  "run_cancelled",
  "run_succeeded",
  "run_failed",
]);

function eventSpecificFields(type: string): string[] {
  return type === "block_started"
    ? ["blockId", "attemptNumber"]
    : type === "block_succeeded"
      ? ["blockId", "attemptNumber", "outputs"]
      : type === "block_failed"
        ? ["blockId", "attemptNumber", "error"]
        : type === "run_cancel_requested"
          ? ["requestedBy"]
          : type === "run_failed"
            ? ["reason"]
            : [];
}

export type WorkflowRunValidationCode =
  | "invalid_type"
  | "missing_field"
  | "unexpected_field"
  | "invalid_value"
  | "missing_input";

export class WorkflowRunValidationError extends Error {
  constructor(
    readonly code: WorkflowRunValidationCode,
    readonly path: string,
    message: string,
  ) {
    super(`${path} ${message}`);
    this.name = "WorkflowRunValidationError";
  }
}

function fail(code: WorkflowRunValidationCode, path: string, message: string): never {
  throw new WorkflowRunValidationError(code, path, message);
}

function object(value: unknown, path: string): JsonRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail("invalid_type", path, "must be an object");
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    fail("invalid_type", path, "must be a plain object");
  }
  return value as JsonRecord;
}

function closed(value: JsonRecord, fields: readonly string[], path: string): void {
  const allowed = new Set(fields);
  const unexpected = Reflect.ownKeys(value).find(
    (field) => typeof field !== "string" || !allowed.has(field),
  );
  if (unexpected !== undefined) {
    fail(
      "unexpected_field",
      `${path}.${typeof unexpected === "symbol" ? unexpected.toString() : unexpected}`,
      "is not allowed",
    );
  }
}

function string(value: JsonRecord, field: string, path: string): string {
  const item = value[field];
  if (typeof item !== "string" || item.length === 0) {
    fail(item === undefined ? "missing_field" : "invalid_type", `${path}.${field}`, "must be a non-empty string");
  }
  return item;
}

function timestamp(value: JsonRecord, field: string, path: string): string {
  const item = string(value, field, path);
  if (!UTC_MILLIS.test(item) || Number.isNaN(Date.parse(item))) {
    fail("invalid_value", `${path}.${field}`, "must be an ISO-8601 UTC date-time with millisecond precision");
  }
  return item;
}

function safeInteger(
  value: JsonRecord,
  field: string,
  path: string,
  minimum: number,
  maximum = Number.MAX_SAFE_INTEGER,
): number {
  const item = value[field];
  if (!Number.isSafeInteger(item) || (item as number) < minimum || (item as number) > maximum) {
    fail("invalid_value", `${path}.${field}`, `must be a safe integer from ${minimum} through ${maximum}`);
  }
  return item as number;
}

function array(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) fail("invalid_type", path, "must be an array");
  for (let index = 0; index < value.length; index += 1) {
    if (!(index in value)) fail("invalid_value", `${path}[${index}]`, "must not be a sparse array hole");
  }
  return value;
}

interface JsonTraversal {
  seen: Set<object>;
  nodes: number;
}

function jsonValue(
  value: unknown,
  path: string,
  traversal: JsonTraversal = { seen: new Set(), nodes: 0 },
  depth = 0,
): WorkflowJsonValue {
  traversal.nodes += 1;
  if (traversal.nodes > 100_000) fail("invalid_value", path, "exceeds the JSON node limit");
  if (depth > 64) fail("invalid_value", path, "exceeds the JSON depth limit");
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) fail("invalid_value", path, "must be finite");
    return value;
  }
  if (typeof value !== "object" || value === null) fail("invalid_type", path, "must be JSON-compatible");
  if (traversal.seen.has(value)) fail("invalid_value", path, "must not contain cycles");
  traversal.seen.add(value);
  if (Array.isArray(value)) {
    const items = array(value, path).map(
      (item, index) => jsonValue(item, `${path}[${index}]`, traversal, depth + 1),
    );
    traversal.seen.delete(value);
    return items;
  }
  const record = object(value, path);
  const result: Record<string, WorkflowJsonValue> = {};
  for (const key of Reflect.ownKeys(record)) {
    if (typeof key !== "string") fail("unexpected_field", `${path}.${key.toString()}`, "is not allowed");
    result[key] = jsonValue(record[key], `${path}.${key}`, traversal, depth + 1);
  }
  traversal.seen.delete(value);
  return result;
}

function context(value: unknown, path: string): WorkflowContextValue {
  const item = object(value, path);
  closed(item, ["kind", "value"], path);
  const kind = string(item, "kind", path);
  if (!WORKFLOW_CONTEXT_KINDS.includes(kind as never)) {
    fail("invalid_value", `${path}.kind`, "is unsupported");
  }
  const data = jsonValue(item["value"], `${path}.value`);
  if (JSON.stringify(data).length > 1_000_000) {
    fail("invalid_value", `${path}.value`, "must be at most 1000000 JSON characters");
  }
  return item as unknown as WorkflowContextValue;
}

export function validateWorkflowPortOutputs(
  block: WorkflowBlock,
  value: unknown,
): asserts value is WorkflowPortOutput[] {
  const actual = outputs(value, "$.outputs");
  const definitions = WORKFLOW_BLOCK_PORTS[block.kind].outputs;
  if (actual.length !== definitions.length) {
    fail("invalid_value", "$.outputs", "must contain every declared output exactly once");
  }
  for (const definition of definitions) {
    const output = actual.find((candidate) => candidate.portId === definition.portId);
    if (output === undefined || output.context.kind !== definition.provides) {
      fail(
        "invalid_value",
        `$.outputs.${definition.portId}`,
        `must provide ${definition.provides}`,
      );
    }
  }
}

function outputs(value: unknown, path: string): WorkflowPortOutput[] {
  const portIds = new Set<string>();
  return array(value, path).map((raw, index) => {
    const itemPath = `${path}[${index}]`;
    const item = object(raw, itemPath);
    closed(item, ["portId", "context"], itemPath);
    const portId = string(item, "portId", itemPath);
    if (portIds.has(portId)) fail("invalid_value", `${itemPath}.portId`, "must be unique");
    portIds.add(portId);
    context(item["context"], `${itemPath}.context`);
    return item as unknown as WorkflowPortOutput;
  });
}

function runError(value: unknown, path: string): WorkflowBlockRunError {
  const item = object(value, path);
  closed(item, ["code", "message", "retryable"], path);
  string(item, "code", path);
  string(item, "message", path);
  if (typeof item["retryable"] !== "boolean") fail("invalid_type", `${path}.retryable`, "must be a boolean");
  return item as unknown as WorkflowBlockRunError;
}

export function canonicalWorkflowValue(value: unknown): string {
  jsonValue(value, "$canonical");
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalWorkflowValue).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map(
    (key) => `${JSON.stringify(key)}:${canonicalWorkflowValue(record[key])}`,
  ).join(",")}}`;
}

export function hashWorkflowValue(value: unknown): string {
  return `sha256:${createHash("sha256").update(canonicalWorkflowValue(value)).digest("hex")}`;
}

export function validateWorkflowRun(value: unknown): asserts value is WorkflowRun {
  const run = object(value, "$");
  closed(run, ["runId", "projectId", "graphId", "graphVersion", "policy", "branch", "createdBy", "createdAt"], "$");
  string(run, "runId", "$");
  string(run, "projectId", "$");
  string(run, "graphId", "$");
  safeInteger(run, "graphVersion", "$", 1);
  const policy = object(run["policy"], "$.policy");
  closed(policy, ["maxParallelism", "maxAttemptsPerBlock"], "$.policy");
  safeInteger(policy, "maxParallelism", "$.policy", 1, 32);
  safeInteger(policy, "maxAttemptsPerBlock", "$.policy", 1, 5);
  if (run["branch"] !== undefined) {
    const branch = object(run["branch"], "$.branch");
    closed(branch, ["branchId", "baseRunId", "rootBlockId", "rerunMode", "reusedBlocks", "modelRoute"], "$.branch");
    string(branch, "branchId", "$.branch");
    const baseRunId = string(branch, "baseRunId", "$.branch");
    if (baseRunId === run["runId"]) fail("invalid_value", "$.branch.baseRunId", "must differ from runId");
    const rootBlockId = string(branch, "rootBlockId", "$.branch");
    const rerunMode = string(branch, "rerunMode", "$.branch");
    if (rerunMode !== "local" && rerunMode !== "downstream") {
      fail("invalid_value", "$.branch.rerunMode", "is unsupported");
    }
    const reusedBlockIds = new Set<string>();
    array(branch["reusedBlocks"], "$.branch.reusedBlocks").forEach((raw, index) => {
      const path = `$.branch.reusedBlocks[${index}]`;
      const reused = object(raw, path);
      closed(reused, ["blockId", "sourceRunId", "sourceAttemptNumber", "outputs"], path);
      const blockId = string(reused, "blockId", path);
      if (blockId === rootBlockId) fail("invalid_value", `${path}.blockId`, "must not reuse the rerun root");
      if (reusedBlockIds.has(blockId)) fail("invalid_value", `${path}.blockId`, "must be unique");
      reusedBlockIds.add(blockId);
      if (string(reused, "sourceRunId", path) !== baseRunId) {
        fail("invalid_value", `${path}.sourceRunId`, "must reference the immediate branch base Run");
      }
      if (reused["sourceAttemptNumber"] !== undefined) {
        safeInteger(reused, "sourceAttemptNumber", path, 1);
      }
      outputs(reused["outputs"], `${path}.outputs`);
    });
    if (branch["modelRoute"] !== undefined) {
      const route = object(branch["modelRoute"], "$.branch.modelRoute");
      closed(route, ["providerId", "modelId", "displayName"], "$.branch.modelRoute");
      string(route, "providerId", "$.branch.modelRoute");
      string(route, "modelId", "$.branch.modelRoute");
      string(route, "displayName", "$.branch.modelRoute");
    }
  }
  string(run, "createdBy", "$");
  timestamp(run, "createdAt", "$");
}

export function validateWorkflowRunEvent(value: unknown): asserts value is WorkflowRunEvent {
  const event = object(value, "$");
  const type = string(event, "type", "$");
  if (!EVENT_TYPES.has(type)) fail("invalid_value", "$.type", "is unsupported");
  const specific = eventSpecificFields(type);
  closed(event, ["eventId", "runId", "sequence", "type", "observedAt", "eventHash", ...specific], "$");
  string(event, "eventId", "$");
  string(event, "runId", "$");
  safeInteger(event, "sequence", "$", 1);
  timestamp(event, "observedAt", "$");
  const eventHash = string(event, "eventHash", "$");
  if (!SHA256.test(eventHash)) fail("invalid_value", "$.eventHash", "must be a canonical sha256 digest");
  if (type.startsWith("block_")) {
    string(event, "blockId", "$");
    safeInteger(event, "attemptNumber", "$", 1);
  }
  if (type === "block_succeeded") outputs(event["outputs"], "$.outputs");
  if (type === "block_failed") runError(event["error"], "$.error");
  if (type === "run_cancel_requested") string(event, "requestedBy", "$");
  if (type === "run_failed") string(event, "reason", "$");
  const hashable = { ...event };
  delete hashable["eventHash"];
  if (hashWorkflowValue(hashable) !== eventHash) fail("invalid_value", "$.eventHash", "does not match the event");
}

export function validateWorkflowRunEventInput(
  value: unknown,
): asserts value is WorkflowRunEventInput {
  const event = object(value, "$");
  const type = string(event, "type", "$");
  if (!EVENT_TYPES.has(type)) fail("invalid_value", "$.type", "is unsupported");
  closed(event, ["eventId", "type", "observedAt", ...eventSpecificFields(type)], "$");
  string(event, "eventId", "$");
  timestamp(event, "observedAt", "$");
  if (type.startsWith("block_")) {
    string(event, "blockId", "$");
    safeInteger(event, "attemptNumber", "$", 1);
  }
  if (type === "block_succeeded") outputs(event["outputs"], "$.outputs");
  if (type === "block_failed") runError(event["error"], "$.error");
  if (type === "run_cancel_requested") string(event, "requestedBy", "$");
  if (type === "run_failed") string(event, "reason", "$");
}

export function createWorkflowRunEvent(
  runId: string,
  sequence: number,
  input: WorkflowRunEventInput,
): WorkflowRunEvent {
  if (!Number.isSafeInteger(sequence) || sequence < 1) {
    fail("invalid_value", "$.sequence", "must be a positive safe integer");
  }
  validateWorkflowRunEventInput(input);
  const hashable = structuredClone({ ...input, runId, sequence });
  const event = { ...hashable, eventHash: hashWorkflowValue(hashable) } as WorkflowRunEvent;
  validateWorkflowRunEvent(event);
  return event;
}

export function assertWorkflowGraphRunnable(graph: unknown): asserts graph is WorkflowGraphDocument {
  try {
    validateWorkflowGraphDocument(graph);
  } catch (error) {
    if (error instanceof WorkflowGraphValidationError) throw error;
    throw error;
  }
  const incoming = new Set(graph.edges.map((edge) => `${edge.targetBlockId}\u0000${edge.targetPortId}`));
  for (const block of graph.blocks) {
    if (block.kind === "native-edit" && (block.config.placementId.length === 0 || block.config.intent.trim().length === 0)) {
      fail("missing_input", `$.blocks.${block.blockId}.config`, "requires a saved native target and edit instructions before execution");
    }
    for (const port of WORKFLOW_BLOCK_PORTS[block.kind].inputs) {
      if (port.required && !incoming.has(`${block.blockId}\u0000${port.portId}`)) {
        fail(
          "missing_input",
          `$.blocks.${block.blockId}.inputs.${port.portId}`,
          "must be connected before execution",
        );
      }
    }
  }
}
