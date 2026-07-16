// This package is intentionally only an event-construction + append boundary.
// The repository does not yet have an Agent lifecycle unit of work that atomically
// commits a task/attempt transition with its outbox event. A future lifecycle
// vertical must own that atomic boundary and call this emitter with server-issued
// globally unique outbox metadata after validating the lifecycle snapshot.

import {
  validateAgentAttempt,
  validateAgentTask,
  type AgentAttempt,
  type AgentTask,
} from "@societas/agent-contracts";
import type { OutboxEvent } from "@societas/persistence-ports";

import { rejectJobPresenceEmitter } from "./errors.js";
import {
  AGENT_JOB_PRESENCE_CHANGED,
  type CoarseJobPresenceStatus,
  type EmitJobPresenceEventInput,
  type JobPresenceEventContext,
  type JobPresenceLifecycleSource,
  type JobPresenceOutboxPort,
} from "./types.js";

type RecordValue = Record<string, unknown>;

const INPUT_KEYS = new Set(["source", "context"]);
const TASK_SOURCE_KEYS = new Set(["kind", "task"]);
const ATTEMPT_SOURCE_KEYS = new Set(["kind", "task", "attempt"]);
const CONTEXT_KEYS = new Set([
  "tenantId",
  "eventId",
  "sequence",
  "correlationId",
  "causationId",
  "createdAt",
]);

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function recordAt(value: unknown, path: string): RecordValue {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    rejectJobPresenceEmitter("invalid_type", "must be an object", path);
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
      rejectJobPresenceEmitter(
        "forbidden_field",
        "field is not part of the job presence emitter contract",
        `${path}.${key}`,
      );
    }
  }
}

function fieldAt(value: RecordValue, key: string, path: string): unknown {
  const fieldPath = `${path}.${key}`;
  if (!(key in value)) {
    rejectJobPresenceEmitter("missing_required_field", "field is required", fieldPath);
  }
  return value[key];
}

function stringAt(value: RecordValue, key: string, path: string): string {
  const fieldPath = `${path}.${key}`;
  const field = fieldAt(value, key, path);
  if (typeof field !== "string") {
    rejectJobPresenceEmitter("invalid_type", "must be a string", fieldPath);
  }
  if (field === "") {
    rejectJobPresenceEmitter("invalid_value", "must be non-empty", fieldPath);
  }
  return field;
}

function sequenceAt(value: RecordValue, path: string): number {
  const fieldPath = `${path}.sequence`;
  const field = fieldAt(value, "sequence", path);
  if (typeof field !== "number") {
    rejectJobPresenceEmitter("invalid_type", "must be a number", fieldPath);
  }
  if (!Number.isSafeInteger(field) || field < 0) {
    rejectJobPresenceEmitter(
      "invalid_value",
      "must be a safe integer >= 0",
      fieldPath,
    );
  }
  return field;
}

function contextAt(value: unknown): JobPresenceEventContext {
  const path = "$.context";
  const context = recordAt(value, path);
  noExtraKeys(context, CONTEXT_KEYS, path);
  return {
    tenantId: stringAt(context, "tenantId", path),
    eventId: stringAt(context, "eventId", path),
    sequence: sequenceAt(context, path),
    correlationId: stringAt(context, "correlationId", path),
    causationId: stringAt(context, "causationId", path),
    createdAt: stringAt(context, "createdAt", path),
  };
}

function sourceAt(value: unknown): JobPresenceLifecycleSource {
  const path = "$.source";
  const source = recordAt(value, path);
  const kind = stringAt(source, "kind", path);
  if (kind === "task") {
    noExtraKeys(source, TASK_SOURCE_KEYS, path);
    const task = clone(fieldAt(source, "task", path)) as AgentTask;
    validateAgentTask(task);
    return { kind, task };
  }
  if (kind === "attempt") {
    noExtraKeys(source, ATTEMPT_SOURCE_KEYS, path);
    const task = clone(fieldAt(source, "task", path)) as AgentTask;
    const attempt = clone(fieldAt(source, "attempt", path)) as AgentAttempt;
    validateAgentTask(task);
    validateAgentAttempt(attempt);
    if (attempt.taskId !== task.id) {
      rejectJobPresenceEmitter(
        "invalid_value",
        "attempt.taskId must match task.id",
        "$.source.attempt.taskId",
        { taskId: task.id, attemptTaskId: attempt.taskId },
      );
    }
    return { kind, task, attempt };
  }
  rejectJobPresenceEmitter(
    "unsupported_value",
    "must be task or attempt",
    "$.source.kind",
  );
}

function inputAt(value: unknown): EmitJobPresenceEventInput {
  const input = recordAt(value, "$");
  noExtraKeys(input, INPUT_KEYS, "$");
  return {
    source: sourceAt(fieldAt(input, "source", "$")),
    context: contextAt(fieldAt(input, "context", "$")),
  };
}

function taskStatus(status: AgentTask["status"]): CoarseJobPresenceStatus {
  switch (status) {
    case "created":
    case "planning":
    case "queued":
      return "queued";
    case "running":
      return "running";
    case "ready":
    case "ready_with_partial_candidates":
      return "done";
    case "failed":
    case "timed_out":
    case "cancelled":
      return "failed";
  }
}

function attemptStatus(status: AgentAttempt["status"]): CoarseJobPresenceStatus {
  switch (status) {
    case "queued":
      return "queued";
    case "running":
      return "running";
    case "succeeded":
      return "done";
    case "failed":
    case "timed_out":
    case "cancelled":
      return "failed";
  }
}

function eventFor(input: EmitJobPresenceEventInput): OutboxEvent {
  const { source, context } = input;
  const task = source.task;
  const status = source.kind === "task"
    ? taskStatus(task.status)
    : attemptStatus(source.attempt.status);
  return {
    eventId: context.eventId,
    sequence: context.sequence,
    eventType: AGENT_JOB_PRESENCE_CHANGED,
    tenantId: context.tenantId,
    projectId: task.projectId,
    boardId: task.boardId,
    actorId: task.actorId,
    correlationId: context.correlationId,
    causationId: context.causationId,
    payload: {
      jobId: task.id,
      memberId: task.actorId,
      type: task.capability,
      status,
    },
    createdAt: context.createdAt,
  };
}

export async function emitJobPresenceEvent(
  input: unknown,
  port: JobPresenceOutboxPort,
): Promise<OutboxEvent> {
  const event = eventFor(inputAt(input));
  await port.appendOutboxEvent(clone(event));
  return clone(event);
}
