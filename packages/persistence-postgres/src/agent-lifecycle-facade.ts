import {
  ContractRejected,
  validateAgentAttempt,
  validateAgentTask,
} from "@societas/agent-contracts";
import type { AgentAttempt, AgentTask, CandidateSet } from "@societas/agent-contracts";
import { reject, toQueued } from "@societas/agent-lifecycle";
import type {
  AgentLifecyclePort,
  CancelInput,
  ClaimInput,
  ClaimOutcome,
  CompleteInput,
  DurableAgentAttempt,
  DurableAgentTask,
  DurableTaskAttempt,
  FailInput,
  HeartbeatInput,
} from "@societas/agent-lifecycle";
import type { IdempotencyScope, OutboxEvent, OutboxEventDraft } from "@societas/persistence-ports";

import {
  assertLifecycleCoherent,
  decodeGeneratedCandidates,
} from "./agent-lifecycle-codec.js";
import * as lifecycleOps from "./agent-lifecycle-operations.js";
import * as candidateOps from "./candidate-operations.js";
import { canonicalizeOutboxDraftInput } from "./codec.js";
import { listTaskOutboxEventsAfter } from "./outbox-operations.js";
import type { SqlClient } from "./sql-client.js";

export interface CreateQueuedAgentTaskInput {
  tenantId: string;
  task: AgentTask;
  attempt: AgentAttempt;
  queuedAt: string;
  idempotencyScope: IdempotencyScope;
  idempotencyKey: string;
  requestHash: string;
  outboxEvent: OutboxEventDraft;
}

export interface RetryAgentTaskInput {
  expectedVersion: number;
  freshAttempt: AgentAttempt;
  now: string;
  outboxEvent: OutboxEventDraft;
}

export interface CancelAgentTaskInput extends CancelInput {
  expectedVersion: number;
  outboxEvent: OutboxEventDraft;
}

function validateFreshAttempt(attempt: AgentAttempt): AgentAttempt {
  try {
    validateAgentAttempt(attempt);
  } catch (error) {
    if (error instanceof ContractRejected) {
      reject("invalid_transition", "retry attempt violates the closed agent contract", {
        contractCode: error.rejection.code,
      });
    }
    throw error;
  }
  return structuredClone(attempt);
}

function nonEmpty(value: string, field: string): void {
  if (value.length === 0) reject("invalid_transition", `${field} must be non-empty`);
}

function validateCreateInput(input: CreateQueuedAgentTaskInput): CreateQueuedAgentTaskInput {
  try {
    validateAgentTask(input.task);
    validateAgentAttempt(input.attempt);
  } catch (error) {
    if (error instanceof ContractRejected) {
      reject("invalid_transition", "create input violates the closed agent contract", {
        contractCode: error.rejection.code,
      });
    }
    throw error;
  }
  nonEmpty(input.tenantId, "tenantId");
  nonEmpty(input.idempotencyKey, "idempotencyKey");
  nonEmpty(input.requestHash, "requestHash");
  if (input.task.status !== "created") reject("invalid_transition", "create task must have status created");
  if (input.attempt.status !== "queued") reject("invalid_transition", "initial attempt must have status queued");
  if (input.attempt.taskId !== input.task.id || input.attempt.attemptNumber !== 1) {
    reject("invalid_transition", "initial attempt must be attempt 1 for the task");
  }
  if (
    input.attempt.startedAt !== undefined
    || input.attempt.finishedAt !== undefined
    || input.attempt.outputManifestHash !== undefined
  ) {
    reject("invalid_transition", "initial attempt contains lifecycle residue");
  }
  if (
    input.idempotencyScope.tenantId !== input.tenantId
    || input.idempotencyScope.actorId !== (input.task.requestedByActorId ?? input.task.actorId)
    || input.idempotencyScope.boardId !== input.task.boardId
  ) {
    reject("invalid_transition", "idempotency scope does not match the task identity");
  }
  const queuedAt = new Date(input.queuedAt);
  if (!Number.isFinite(queuedAt.getTime()) || queuedAt.getTime() < Date.parse(input.task.createdAt)) {
    reject("invalid_transition", "queuedAt must be a valid time at or after createdAt");
  }
  const outboxEvent = canonicalizeOutboxDraftInput(input.outboxEvent);
  if (
    outboxEvent.tenantId !== input.tenantId
    || outboxEvent.projectId !== input.task.projectId
    || outboxEvent.boardId !== input.task.boardId
    || outboxEvent.actorId !== input.task.actorId
  ) {
    reject("invalid_transition", "outbox event identity does not match the task");
  }
  return {
    ...structuredClone(input),
    queuedAt: queuedAt.toISOString(),
    outboxEvent,
  };
}

export class PostgresAgentLifecycleFacade implements AgentLifecyclePort {
  readonly #client: SqlClient;

  constructor(client: SqlClient) {
    this.#client = client;
  }

  async createQueuedTask(rawInput: CreateQueuedAgentTaskInput): Promise<DurableTaskAttempt> {
    const input = validateCreateInput(rawInput);
    const createdTask: DurableAgentTask = {
      task: structuredClone(input.task),
      version: 1,
      currentAttemptNumber: 1,
      queuedAt: input.task.createdAt,
      updatedAt: input.task.createdAt,
    };
    const createdAttempt: DurableAgentAttempt = {
      attempt: structuredClone(input.attempt),
      leaseVersion: 0,
      queuedAt: input.task.createdAt,
    };
    const queued = toQueued({ task: createdTask, attempt: createdAttempt }, input.queuedAt);
    assertLifecycleCoherent(queued);
    return this.#client.transaction((tx) => lifecycleOps.createQueuedTask(tx, {
      tenantId: input.tenantId,
      taskAttempt: queued,
      idempotencyScope: input.idempotencyScope,
      idempotencyKey: input.idempotencyKey,
      requestHash: input.requestHash,
      outboxEvent: input.outboxEvent,
    }));
  }

  async claimOrReclaim(input: ClaimInput): Promise<ClaimOutcome> {
    return this.#client.transaction((tx) => lifecycleOps.claimOrReclaim(tx, structuredClone(input)));
  }

  async completeAttempt(
    attemptId: string,
    input: CompleteInput,
    generated: unknown,
  ): Promise<DurableTaskAttempt> {
    const decoded = decodeGeneratedCandidates(generated, undefined, attemptId);
    return this.#client.transaction((tx) =>
      lifecycleOps.completeAttempt(tx, attemptId, structuredClone(input), decoded),
    );
  }

  async failAttempt(attemptId: string, input: FailInput): Promise<DurableTaskAttempt> {
    return this.#client.transaction((tx) =>
      lifecycleOps.failAttempt(tx, attemptId, structuredClone(input)),
    );
  }

  async heartbeatAttempt(attemptId: string, input: HeartbeatInput): Promise<DurableTaskAttempt> {
    return this.#client.transaction((tx) =>
      lifecycleOps.heartbeatAttempt(tx, attemptId, structuredClone(input)),
    );
  }

  async retryTask(taskId: string, input: RetryAgentTaskInput): Promise<DurableTaskAttempt> {
    const outboxEvent = canonicalizeOutboxDraftInput(input.outboxEvent);
    const freshAttempt = validateFreshAttempt(input.freshAttempt);
    return this.#client.transaction((tx) => lifecycleOps.retryTask(tx, taskId, {
      expectedVersion: input.expectedVersion,
      freshAttempt,
      now: input.now,
      nextAttemptNumber: freshAttempt.attemptNumber,
      outboxEvent,
    }));
  }

  async cancelTask(taskId: string, input: CancelAgentTaskInput): Promise<DurableTaskAttempt> {
    const outboxEvent = canonicalizeOutboxDraftInput(input.outboxEvent);
    return this.#client.transaction((tx) => lifecycleOps.cancelTask(tx, taskId, {
      expectedVersion: input.expectedVersion,
      now: input.now,
      outboxEvent,
    }));
  }

  async getTask(taskId: string): Promise<DurableAgentTask | undefined> {
    const record = await lifecycleOps.getAgentTask(this.#client, taskId);
    return record === undefined ? undefined : structuredClone(record.durable);
  }

  async getAttempt(attemptId: string): Promise<DurableAgentAttempt | undefined> {
    const attempt = await lifecycleOps.getAgentAttempt(this.#client, attemptId);
    return attempt === undefined ? undefined : structuredClone(attempt);
  }

  async getCurrentTaskAttempt(taskId: string): Promise<DurableTaskAttempt | undefined> {
    const value = await this.#client.transaction((tx) =>
      lifecycleOps.getCurrentAgentTaskAttempt(tx, taskId));
    return value === undefined ? undefined : structuredClone(value);
  }

  async listTaskEventsAfter(taskId: string, afterSequence = -1): Promise<OutboxEvent[]> {
    return structuredClone(await listTaskOutboxEventsAfter(this.#client, taskId, afterSequence));
  }

  async listCandidateSetsForTask(
    taskId: string,
    requesterActorId: string,
  ): Promise<CandidateSet[]> {
    return structuredClone(await candidateOps.listCandidateSetsForTask(
      this.#client,
      taskId,
      requesterActorId,
    ));
  }
}
