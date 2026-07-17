import { createHash } from "node:crypto";

import { reject } from "@societas/agent-lifecycle";
import type {
  DurableAgentAttempt,
  DurableAgentTask,
  DurableTaskAttempt,
} from "@societas/agent-lifecycle";
import type { IdempotencyRecord, IdempotencyScope, OutboxEventDraft } from "@societas/persistence-ports";

import {
  agentAttemptToRow,
  agentTaskToRow,
  assertLifecycleCoherent,
  decodeDurableTaskAttempt,
  rowToAgentAttempt,
  rowToAgentTask,
} from "./agent-lifecycle-codec.js";
import { getIdempotencyRecord, insertIdempotencyRecord } from "./idempotency-operations.js";
import { appendOutboxEvent, getOutboxEvent } from "./outbox-operations.js";
import type { SqlExecutor } from "./sql-client.js";

const TASK_COLUMNS =
  "task_id, tenant_id, project_id, board_id, actor_id, status, version, " +
  "current_attempt_number, queued_at, updated_at, payload";
const ATTEMPT_COLUMNS =
  "attempt_id, task_id, attempt_number, status, lease_version, queued_at, " +
  "lease_token, lease_owner, lease_expires_at, heartbeat_at, " +
  "completing_fence_token, completing_fence_version, final_request_hash, " +
  "terminal_outcome, payload";

function advisoryKeys(scope: string): [number, number] {
  const digest = createHash("sha256").update(scope).digest();
  return [digest.readInt32BE(0), digest.readInt32BE(4)];
}

async function lockCreateScope(
  tx: SqlExecutor,
  scope: IdempotencyScope,
  idempotencyKey: string,
): Promise<void> {
  const board = scope.boardId ?? "";
  const [namespace, key] = advisoryKeys(
    `agent-task-create:${scope.tenantId}:${scope.actorId}:${scope.operation}:${board}:${idempotencyKey}`,
  );
  await tx.query("SELECT pg_advisory_xact_lock($1, $2)", [namespace, key]);
}

export async function insertAgentTask(
  tx: SqlExecutor,
  tenantId: string,
  task: DurableAgentTask,
): Promise<void> {
  const row = agentTaskToRow(tenantId, task);
  await tx.query(
    `INSERT INTO agent_task (${TASK_COLUMNS})
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      row.task_id,
      row.tenant_id,
      row.project_id,
      row.board_id,
      row.actor_id,
      row.status,
      row.version,
      row.current_attempt_number,
      row.queued_at,
      row.updated_at,
      row.payload,
    ],
  );
}

export async function insertAgentAttempt(
  tx: SqlExecutor,
  attempt: DurableAgentAttempt,
): Promise<void> {
  const row = agentAttemptToRow(attempt);
  await tx.query(
    `INSERT INTO agent_attempt (${ATTEMPT_COLUMNS})
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
    [
      row.attempt_id,
      row.task_id,
      row.attempt_number,
      row.status,
      row.lease_version,
      row.queued_at,
      row.lease_token ?? null,
      row.lease_owner ?? null,
      row.lease_expires_at ?? null,
      row.heartbeat_at ?? null,
      row.completing_fence_token ?? null,
      row.completing_fence_version ?? null,
      row.final_request_hash ?? null,
      row.terminal_outcome ?? null,
      row.payload,
    ],
  );
}

export async function getAgentTask(
  tx: SqlExecutor,
  taskId: string,
): Promise<{ tenantId: string; durable: DurableAgentTask } | undefined> {
  const result = await tx.query(`SELECT ${TASK_COLUMNS} FROM agent_task WHERE task_id = $1`, [taskId]);
  const row = result.rows[0];
  return row === undefined ? undefined : rowToAgentTask(row);
}

export async function getAgentAttempt(
  tx: SqlExecutor,
  attemptId: string,
): Promise<DurableAgentAttempt | undefined> {
  const result = await tx.query(
    `SELECT ${ATTEMPT_COLUMNS} FROM agent_attempt WHERE attempt_id = $1`,
    [attemptId],
  );
  const row = result.rows[0];
  return row === undefined ? undefined : rowToAgentAttempt(row);
}

export async function getCurrentAgentTaskAttempt(
  tx: SqlExecutor,
  taskId: string,
): Promise<DurableTaskAttempt | undefined> {
  const taskRecord = await getAgentTask(tx, taskId);
  if (taskRecord === undefined) return undefined;
  const result = await tx.query(
    `SELECT ${ATTEMPT_COLUMNS} FROM agent_attempt
     WHERE task_id = $1 AND attempt_number = $2`,
    [taskId, taskRecord.durable.currentAttemptNumber],
  );
  const row = result.rows[0];
  if (row === undefined) reject("corrupt_record", "current attempt row is missing", { taskId });
  const value = { task: taskRecord.durable, attempt: rowToAgentAttempt(row) };
  assertLifecycleCoherent(value);
  return value;
}

export interface CreateQueuedTaskOperationInput {
  tenantId: string;
  taskAttempt: DurableTaskAttempt;
  idempotencyScope: IdempotencyScope;
  idempotencyKey: string;
  requestHash: string;
  outboxEvent: OutboxEventDraft;
}

export async function createQueuedTask(
  tx: SqlExecutor,
  input: CreateQueuedTaskOperationInput,
): Promise<DurableTaskAttempt> {
  await lockCreateScope(tx, input.idempotencyScope, input.idempotencyKey);
  const existing = await getIdempotencyRecord(tx, input.idempotencyScope, input.idempotencyKey);
  if (existing !== undefined) {
    if (existing.requestHash !== input.requestHash) {
      reject("idempotency_conflict", "idempotency key was reused with a different request", {
        idempotencyKey: input.idempotencyKey,
      });
    }
    return structuredClone(decodeDurableTaskAttempt(existing.result));
  }

  await insertAgentTask(tx, input.tenantId, input.taskAttempt.task);
  await insertAgentAttempt(tx, input.taskAttempt.attempt);

  const record: IdempotencyRecord = {
    scope: input.idempotencyScope,
    idempotencyKey: input.idempotencyKey,
    requestHash: input.requestHash,
    result: structuredClone(input.taskAttempt),
    createdAt: input.taskAttempt.task.updatedAt,
  };
  const inserted = await insertIdempotencyRecord(tx, record);
  if (!inserted) reject("corrupt_record", "create idempotency row appeared after scope lock");
  if (await getOutboxEvent(tx, input.outboxEvent.eventId) !== undefined) {
    reject("idempotency_conflict", "outbox event id is already in use", {
      eventId: input.outboxEvent.eventId,
    });
  }
  await appendOutboxEvent(tx, input.outboxEvent);
  return structuredClone(input.taskAttempt);
}
