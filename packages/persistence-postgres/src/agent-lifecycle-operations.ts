import { createHash } from "node:crypto";

import {
  cancel as cancelLifecycle,
  claim,
  complete as completeLifecycle,
  fail as failLifecycle,
  heartbeat as heartbeatLifecycle,
  reject,
  retry as retryLifecycle,
} from "@societas/agent-lifecycle";
import type {
  CancelInput,
  ClaimInput,
  ClaimOutcome,
  CompleteInput,
  DurableAgentAttempt,
  DurableAgentTask,
  DurableTaskAttempt,
  FailInput,
  HeartbeatInput,
  RetryInput,
} from "@societas/agent-lifecycle";
import type { AgentAttempt } from "@societas/agent-contracts";
import { buildJobPresenceEvent } from "@societas/agent-job-presence-emitter";
import type { IdempotencyRecord, IdempotencyScope, OutboxEventDraft } from "@societas/persistence-ports";
import type { CandidateRevisionDraft } from "@societas/candidate-store";

import {
  agentAttemptToRow,
  agentTaskToRow,
  assertLifecycleCoherent,
  decodeGeneratedCandidates,
  decodeDurableTaskAttempt,
  type GeneratedCandidatePayload,
  rowToAgentAttempt,
  rowToAgentTask,
} from "./agent-lifecycle-codec.js";
import { canonicalizeOutboxDraftInput } from "./codec.js";
import { getIdempotencyRecord, insertIdempotencyRecord } from "./idempotency-operations.js";
import { appendOutboxEvent, getOutboxEvent } from "./outbox-operations.js";
import * as candidateOps from "./candidate-operations.js";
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

export async function updateAgentTask(
  tx: SqlExecutor,
  tenantId: string,
  task: DurableAgentTask,
): Promise<void> {
  const row = agentTaskToRow(tenantId, task);
  const result = await tx.query(
    `UPDATE agent_task SET
       status = $2, version = $3, current_attempt_number = $4,
       queued_at = $5, updated_at = $6, payload = $7
     WHERE task_id = $1`,
    [
      row.task_id,
      row.status,
      row.version,
      row.current_attempt_number,
      row.queued_at,
      row.updated_at,
      row.payload,
    ],
  );
  if (result.rowCount !== 1) reject("not_found", "agent task disappeared during update");
}

export async function updateAgentAttempt(
  tx: SqlExecutor,
  attempt: DurableAgentAttempt,
): Promise<void> {
  const row = agentAttemptToRow(attempt);
  const result = await tx.query(
    `UPDATE agent_attempt SET
       status = $2, lease_version = $3, queued_at = $4,
       lease_token = $5, lease_owner = $6, lease_expires_at = $7, heartbeat_at = $8,
       completing_fence_token = $9, completing_fence_version = $10,
       final_request_hash = $11, terminal_outcome = $12, payload = $13
     WHERE attempt_id = $1`,
    [
      row.attempt_id,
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
  if (result.rowCount !== 1) reject("not_found", "agent attempt disappeared during update");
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
  const taskResult = await tx.query(
    `SELECT ${TASK_COLUMNS} FROM agent_task WHERE task_id = $1 FOR SHARE`,
    [taskId],
  );
  const taskRow = taskResult.rows[0];
  const taskRecord = taskRow === undefined ? undefined : rowToAgentTask(taskRow);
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
  await appendOutboxEvent(tx, jobPresenceEvent(input.tenantId, input.taskAttempt));
  return structuredClone(input.taskAttempt);
}

async function lockTaskAttemptByAttemptId(
  tx: SqlExecutor,
  attemptId: string,
): Promise<{ tenantId: string; taskAttempt: DurableTaskAttempt }> {
  const locked = await tx.query(
    "SELECT task_id FROM agent_attempt WHERE attempt_id = $1",
    [attemptId],
  );
  const taskId = locked.rows[0]?.["task_id"];
  if (typeof taskId !== "string") reject("not_found", "agent attempt was not found", { attemptId });
  // Resolve the immutable parent identity without locking the child first. Every
  // blocking lifecycle mutation locks task -> current attempt in the same order.
  const current = await lockTaskAttemptByTaskId(tx, taskId);
  if (current.taskAttempt.attempt.attempt.id !== attemptId) {
    reject("not_found", "agent attempt was not found", { attemptId });
  }
  return current;
}

async function lockTaskAttemptByTaskId(
  tx: SqlExecutor,
  taskId: string,
): Promise<{ tenantId: string; taskAttempt: DurableTaskAttempt }> {
  const locked = await tx.query(
    `SELECT ${TASK_COLUMNS} FROM agent_task WHERE task_id = $1 FOR UPDATE`,
    [taskId],
  );
  const taskRow = locked.rows[0];
  if (taskRow === undefined) reject("not_found", "agent task was not found", { taskId });
  const taskRecord = rowToAgentTask(taskRow);
  // A joined lock can retain the old attempt tuple after waiting for a concurrent
  // retry, then lose its match against the refreshed task.current_attempt_number.
  // Read the current child only after owning the parent, with a fresh statement.
  const attempts = await tx.query(
    `SELECT ${ATTEMPT_COLUMNS} FROM agent_attempt
     WHERE task_id = $1 AND attempt_number = $2 FOR UPDATE`,
    [taskId, taskRecord.durable.currentAttemptNumber],
  );
  const attemptRow = attempts.rows[0];
  if (attemptRow === undefined) reject("corrupt_record", "locked task lost its current attempt", { taskId });
  const taskAttempt = { task: taskRecord.durable, attempt: rowToAgentAttempt(attemptRow) };
  assertLifecycleCoherent(taskAttempt);
  return { tenantId: taskRecord.tenantId, taskAttempt };
}

function requireExpectedVersion(task: DurableAgentTask, expectedVersion: number): void {
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    reject("invalid_transition", "expectedVersion must be a positive safe integer");
  }
  if (task.version !== expectedVersion) {
    reject("expected_version_mismatch", "agent task version does not match", {
      expectedVersion,
      actualVersion: task.version,
    });
  }
}

export async function claimOrReclaim(
  tx: SqlExecutor,
  input: ClaimInput,
): Promise<ClaimOutcome> {
  // A task can be committed after the worker samples now but before this query.
  // Leave newer queue entries for the next poll so the claim keeps forward time.
  const selected = await tx.query(
    `SELECT task.task_id
     FROM agent_task task
     JOIN agent_attempt attempt
       ON attempt.task_id = task.task_id
      AND attempt.attempt_number = task.current_attempt_number
     WHERE (task.status = 'queued' AND task.queued_at <= $1)
        OR (task.status = 'running' AND attempt.lease_expires_at <= $1)
     ORDER BY task.queued_at ASC, task.task_id ASC, attempt.attempt_number ASC
     FOR UPDATE OF task, attempt SKIP LOCKED
     LIMIT 1`,
    [input.now],
  );
  const taskId = selected.rows[0]?.["task_id"];
  if (typeof taskId !== "string") return { claimed: false };
  const taskRecord = await getAgentTask(tx, taskId);
  if (taskRecord === undefined) reject("corrupt_record", "selected task disappeared");
  const current = await getCurrentAgentTaskAttempt(tx, taskId);
  if (current === undefined) reject("corrupt_record", "selected task lost its current attempt");
  const claimed = claim(current, input);
  await updateAgentTask(tx, taskRecord.tenantId, claimed.task);
  await updateAgentAttempt(tx, claimed.attempt);
  await appendOutboxEvent(
    tx,
    lifecycleEvent(taskRecord.tenantId, claimed, "agent.attempt.running.v1"),
  );
  await appendOutboxEvent(tx, jobPresenceEvent(taskRecord.tenantId, claimed));
  return { claimed: true, taskAttempt: structuredClone(claimed) };
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => `${JSON.stringify(key)}:${stable(child)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function completionScope(tenantId: string, taskAttempt: DurableTaskAttempt): IdempotencyScope {
  return {
    tenantId,
    actorId: taskAttempt.task.task.actorId,
    operation: "agent-task-complete",
    boardId: taskAttempt.task.task.boardId,
  };
}

function completionIdempotencyKey(attemptId: string, leaseVersion: number): string {
  return `${attemptId}:${leaseVersion}`;
}

function completionRequestHash(
  finalRequestHash: string,
  generated: GeneratedCandidatePayload,
): string {
  return createHash("sha256")
    .update(stable({ finalRequestHash, generated }))
    .digest("hex");
}

function decodeCompletionResult(
  input: unknown,
  taskId: string,
  attemptId: string,
): { taskAttempt: DurableTaskAttempt; generated: GeneratedCandidatePayload } {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    reject("corrupt_record", "completion idempotency result must be an object");
  }
  const value = input as Record<string, unknown>;
  const keys = Object.keys(value).sort();
  if (keys.length !== 2 || keys[0] !== "generated" || keys[1] !== "taskAttempt") {
    reject("corrupt_record", "completion idempotency result has unexpected fields");
  }
  const taskAttempt = decodeDurableTaskAttempt(value["taskAttempt"]);
  const generated = decodeGeneratedCandidates(value["generated"], taskId, attemptId);
  return { taskAttempt, generated };
}

function lifecycleEvent(
  tenantId: string,
  taskAttempt: DurableTaskAttempt,
  eventType:
    | "agent.task.queued.v1"
    | "agent.attempt.running.v1"
    | "agent.attempt.completed.v1"
    | "agent.attempt.terminal.v1",
): OutboxEventDraft {
  const { task, attempt } = taskAttempt;
  return {
    eventId: `${eventType}:${attempt.attempt.id}:${attempt.leaseVersion}`,
    eventType,
    tenantId,
    projectId: task.task.projectId,
    boardId: task.task.boardId,
    actorId: task.task.actorId,
    correlationId: task.task.id,
    causationId: attempt.attempt.id,
    payload: {
      taskId: task.task.id,
      attemptId: attempt.attempt.id,
      status: attempt.attempt.status,
      leaseVersion: attempt.leaseVersion,
    },
    createdAt: task.updatedAt,
  };
}

function jobPresenceEvent(tenantId: string, taskAttempt: DurableTaskAttempt): OutboxEventDraft {
  const { task, attempt } = taskAttempt;
  return buildJobPresenceEvent({
    source: { kind: "attempt", task: task.task, attempt: attempt.attempt },
    context: {
      tenantId,
      eventId: `agent.job.presence.changed:${task.task.id}:${task.version}`,
      correlationId: task.task.id,
      causationId: attempt.attempt.id,
      createdAt: task.updatedAt,
    },
  });
}

function requireLifecycleEvent(
  provided: OutboxEventDraft,
  expected: OutboxEventDraft,
): void {
  if (stable(provided) !== stable(canonicalizeOutboxDraftInput(expected))) {
    reject("invalid_transition", "outbox event does not match the lifecycle transition");
  }
}

export async function heartbeatAttempt(
  tx: SqlExecutor,
  attemptId: string,
  input: HeartbeatInput,
): Promise<DurableTaskAttempt> {
  const locked = await lockTaskAttemptByAttemptId(tx, attemptId);
  const heartbeated = heartbeatLifecycle(locked.taskAttempt, input);
  await updateAgentTask(tx, locked.tenantId, heartbeated.task);
  await updateAgentAttempt(tx, heartbeated.attempt);
  return structuredClone(heartbeated);
}

export interface RetryTaskOperationInput extends RetryInput {
  expectedVersion: number;
  freshAttempt: AgentAttempt;
  outboxEvent: OutboxEventDraft;
}

export async function retryTask(
  tx: SqlExecutor,
  taskId: string,
  input: RetryTaskOperationInput,
): Promise<DurableTaskAttempt> {
  const locked = await lockTaskAttemptByTaskId(tx, taskId);
  requireExpectedVersion(locked.taskAttempt.task, input.expectedVersion);
  const retried = retryLifecycle(locked.taskAttempt.task, input.freshAttempt, input);
  const expectedEvent = lifecycleEvent(locked.tenantId, retried, "agent.task.queued.v1");
  requireLifecycleEvent(input.outboxEvent, expectedEvent);
  await insertAgentAttempt(tx, retried.attempt);
  await updateAgentTask(tx, locked.tenantId, retried.task);
  await appendOutboxEvent(tx, input.outboxEvent);
  await appendOutboxEvent(tx, jobPresenceEvent(locked.tenantId, retried));
  return structuredClone(retried);
}

export interface CancelTaskOperationInput extends CancelInput {
  expectedVersion: number;
  outboxEvent: OutboxEventDraft;
}

export async function cancelTask(
  tx: SqlExecutor,
  taskId: string,
  input: CancelTaskOperationInput,
): Promise<DurableTaskAttempt> {
  const locked = await lockTaskAttemptByTaskId(tx, taskId);
  requireExpectedVersion(locked.taskAttempt.task, input.expectedVersion);
  const cancelled = cancelLifecycle(locked.taskAttempt, input);
  const expectedEvent = lifecycleEvent(locked.tenantId, cancelled, "agent.attempt.terminal.v1");
  requireLifecycleEvent(input.outboxEvent, expectedEvent);
  await updateAgentTask(tx, locked.tenantId, cancelled.task);
  await updateAgentAttempt(tx, cancelled.attempt);
  await appendOutboxEvent(tx, input.outboxEvent);
  await appendOutboxEvent(tx, jobPresenceEvent(locked.tenantId, cancelled));
  return structuredClone(cancelled);
}

function assertGeneratedCompletionCoherent(
  taskAttempt: DurableTaskAttempt,
  generated: GeneratedCandidatePayload,
): void {
  if (generated.candidateSet.taskId !== taskAttempt.task.task.id) {
    reject("corrupt_record", "generated candidate task diverges from lifecycle task");
  }
  if (generated.candidateSet.state !== "ready") {
    reject("corrupt_record", "completed generated candidate set must be ready");
  }
  if (generated.candidateSet.completeness !== (
    taskAttempt.task.task.status === "ready" ? "complete" : "partial"
  )) {
    reject("corrupt_record", "generated candidate completeness diverges from task status");
  }
  const expectedRevisionIds = generated.revisions.map((revision) => revision.id);
  if (stable(expectedRevisionIds) !== stable(generated.candidateSet.revisionIds)) {
    reject("corrupt_record", "generated candidate revisionIds are not ordered revisions");
  }
}

async function persistGeneratedCandidates(
  tx: SqlExecutor,
  taskAttempt: DurableTaskAttempt,
  generated: GeneratedCandidatePayload,
  finalRequestHash: string,
): Promise<void> {
  assertGeneratedCompletionCoherent(taskAttempt, generated);
  const created = await candidateOps.createCandidateSet(tx, {
    id: generated.candidateSet.id,
    taskId: generated.candidateSet.taskId,
    creatorActorId: taskAttempt.task.task.actorId,
    baseSnapshotId: generated.candidateSet.baseSnapshotId,
    baseBoardSequence: generated.candidateSet.baseBoardSequence,
    completeness: generated.candidateSet.completeness,
    previewModeHint: generated.candidateSet.previewModeHint,
    idempotencyKey: `lifecycle-complete:${taskAttempt.attempt.attempt.id}:create`,
    requestHash: finalRequestHash,
  });
  if (created.id !== generated.candidateSet.id) reject("corrupt_record", "candidate create replay diverged");
  for (const revision of generated.revisions) {
    const {
      candidateSetId: _candidateSetId,
      revisionNumber: _revisionNumber,
      parentRevisionId: _parentRevisionId,
      ...revisionDraft
    } = revision;
    // The store assigns lineage when it appends the draft.
    void _candidateSetId;
    void _revisionNumber;
    void _parentRevisionId;
    const stored = await candidateOps.appendCandidateRevision(tx, {
      candidateSetId: generated.candidateSet.id,
      actorId: taskAttempt.task.task.actorId,
      idempotencyKey: `lifecycle-complete:${taskAttempt.attempt.attempt.id}:revision:${revision.id}`,
      requestHash: finalRequestHash,
      revision: revisionDraft as CandidateRevisionDraft,
    });
    if (stable(stored) !== stable(revision)) reject("corrupt_record", "generated revision lineage diverged");
  }
  await candidateOps.transitionCandidateSet(tx, {
    candidateSetId: generated.candidateSet.id,
    actorId: taskAttempt.task.task.actorId,
    targetState: "ready",
  });
  if (generated.candidateSet.visibility === "shared") {
    await candidateOps.shareCandidateSet(tx, {
      candidateSetId: generated.candidateSet.id,
      actorId: taskAttempt.task.task.actorId,
    });
  }
}

export async function completeAttempt(
  tx: SqlExecutor,
  attemptId: string,
  input: CompleteInput,
  generated: GeneratedCandidatePayload,
): Promise<DurableTaskAttempt> {
  const locked = await lockTaskAttemptByAttemptId(tx, attemptId);
  const currentAttempt = locked.taskAttempt.attempt;
  const scope = completionScope(locked.tenantId, locked.taskAttempt);
  if (locked.taskAttempt.task.task.status !== "running") {
    if (currentAttempt.attempt.status !== "succeeded") {
      reject("invalid_transition", "attempt already finalized without success");
    }
    const fence = currentAttempt.completingFence;
    if (fence === undefined) {
      reject("corrupt_record", "completed attempt is missing its completing fence");
    }
    const key = completionIdempotencyKey(attemptId, fence.leaseVersion);
    const replay = await getIdempotencyRecord(tx, scope, key);
    if (replay === undefined) {
      reject("corrupt_record", "completed attempt is missing immutable replay authority");
    }
    const stored = decodeCompletionResult(
      replay.result,
      locked.taskAttempt.task.task.id,
      currentAttempt.attempt.id,
    );
    if (stable(stored.taskAttempt) !== stable(locked.taskAttempt)) {
      reject("corrupt_record", "completion idempotency result diverges from lifecycle rows");
    }
    assertGeneratedCompletionCoherent(stored.taskAttempt, stored.generated);
    const storedFinalRequestHash = stored.taskAttempt.attempt.finalRequestHash;
    if (storedFinalRequestHash === undefined) {
      reject("corrupt_record", "completion idempotency result is missing finalRequestHash");
    }
    if (replay.requestHash !== completionRequestHash(storedFinalRequestHash, stored.generated)) {
      reject("corrupt_record", "completion idempotency digest does not match its result");
    }
    if (fence.leaseToken !== input.leaseToken || fence.leaseVersion !== input.leaseVersion) {
      reject("lease_fenced", "completion fence is stale");
    }
    const requestHash = completionRequestHash(input.finalRequestHash, generated);
    if (
      currentAttempt.finalRequestHash !== input.finalRequestHash
      || replay.requestHash !== requestHash
      || stable(stored.generated) !== stable(generated)
    ) {
      reject("completion_payload_conflict", "completion replay payload differs");
    }
    return structuredClone(stored.taskAttempt);
  }

  const key = completionIdempotencyKey(attemptId, input.leaseVersion);
  if (await getIdempotencyRecord(tx, scope, key) !== undefined) {
    reject("corrupt_record", "completion idempotency row predates terminal lifecycle state");
  }
  const completed = completeLifecycle(locked.taskAttempt, input);
  await persistGeneratedCandidates(tx, completed, generated, input.finalRequestHash);
  await updateAgentTask(tx, locked.tenantId, completed.task);
  await updateAgentAttempt(tx, completed.attempt);
  const record: IdempotencyRecord = {
    scope,
    idempotencyKey: key,
    requestHash: completionRequestHash(input.finalRequestHash, generated),
    result: {
      taskAttempt: structuredClone(completed),
      generated: structuredClone(generated),
    },
    createdAt: completed.task.updatedAt,
  };
  if (!(await insertIdempotencyRecord(tx, record))) {
    reject("corrupt_record", "completion idempotency row appeared after lifecycle lock");
  }
  await appendOutboxEvent(tx, lifecycleEvent(locked.tenantId, completed, "agent.attempt.completed.v1"));
  await appendOutboxEvent(tx, jobPresenceEvent(locked.tenantId, completed));
  return structuredClone(completed);
}

export async function failAttempt(
  tx: SqlExecutor,
  attemptId: string,
  input: FailInput,
): Promise<DurableTaskAttempt> {
  const locked = await lockTaskAttemptByAttemptId(tx, attemptId);
  if (locked.taskAttempt.task.task.status !== "running") {
    const fence = locked.taskAttempt.attempt.completingFence;
    if (fence?.leaseToken !== input.leaseToken || fence.leaseVersion !== input.leaseVersion) {
      reject("lease_fenced", "failure fence is stale");
    }
    if (stable(locked.taskAttempt.attempt.terminalOutcome) !== stable(input.outcome)) {
      reject("completion_payload_conflict", "failure replay outcome differs");
    }
    return structuredClone(locked.taskAttempt);
  }
  const failed = failLifecycle(locked.taskAttempt, input);
  await updateAgentTask(tx, locked.tenantId, failed.task);
  await updateAgentAttempt(tx, failed.attempt);
  await appendOutboxEvent(tx, lifecycleEvent(locked.tenantId, failed, "agent.attempt.terminal.v1"));
  await appendOutboxEvent(tx, jobPresenceEvent(locked.tenantId, failed));
  return structuredClone(failed);
}
