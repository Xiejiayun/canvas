import {
  ContractRejected,
  validateAgentAttempt,
  validateAgentTask,
} from "@societas/agent-contracts";
import { AgentLifecycleRejected } from "@societas/agent-lifecycle";
import type {
  AgentAttempt,
  AgentTask,
} from "@societas/agent-contracts";
import type { DurableTaskAttempt } from "@societas/agent-lifecycle";
import type { OutboxEventDraft } from "@societas/persistence-ports";

import { decodeAgentLifecycleRequest } from "./decode.js";
import {
  AgentLifecycleTransportRejected,
  AgentLifecycleTrustedDepsError,
} from "./errors.js";
import {
  encodeConflict,
  encodeDomainRejection,
  encodeInternalError,
  encodeNotFound,
  encodeSuccess,
  encodeTransportError,
} from "./encode.js";
import type {
  AgentLifecycleRejectionBody,
  AgentLifecycleTransportPorts,
  AgentLifecycleTransportResponse,
  AgentLifecycleTrustedDeps,
  CreateAgentTaskBody,
  DecodedAgentLifecycleRequest,
} from "./types.js";

const CONFLICT_CODES = new Set([
  "expected_status_mismatch",
  "expected_version_mismatch",
  "lease_fenced",
  "lease_active",
  "invalid_transition",
  "idempotency_conflict",
  "completion_payload_conflict",
]);

function nonEmpty(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new AgentLifecycleTrustedDepsError(`${name} must be a non-empty string`);
  }
  return value;
}

function trustedDeps(
  request: DecodedAgentLifecycleRequest,
  ports: AgentLifecycleTransportPorts,
): AgentLifecycleTrustedDeps {
  const deps = ports.depsFor(request);
  nonEmpty(deps.callerActorId, "callerActorId");
  if (
    typeof deps.authorizeBoard !== "function"
    || typeof deps.authorizeTask !== "function"
  ) {
    throw new AgentLifecycleTrustedDepsError(
      "trusted deps must provide board and task authorization",
    );
  }
  return deps;
}

function requireCreateDeps(deps: AgentLifecycleTrustedDeps) {
  const create = deps.create;
  if (create === undefined) {
    throw new AgentLifecycleTrustedDepsError("create deps are missing");
  }
  for (const [name, value] of Object.entries({
    tenantId: create.tenantId,
    projectId: create.projectId,
    agentActorId: create.agentActorId,
    taskId: create.taskId,
    attemptId: create.attemptId,
    now: create.now,
    providerId: create.providerId,
    modelOrAgentId: create.modelOrAgentId,
    capabilityContractVersion: create.capabilityContractVersion,
    inputProjectionHash: create.inputProjectionHash,
    canonicalRequestHash: create.canonicalRequestHash,
  })) {
    nonEmpty(value, name);
  }
  if (create.requestedByActorId !== undefined && (nonEmpty(create.requestedByActorId, "requestedByActorId") !== deps.callerActorId)) {
    throw new AgentLifecycleTrustedDepsError("task requester must match the authenticated caller");
  }
  return create;
}

function assertEventIdentity(
  event: OutboxEventDraft,
  expected: {
    eventType: string;
    tenantId: string;
    projectId: string;
    boardId: string;
    actorId: string;
    taskId: string;
    attemptId: string;
    createdAt: string;
  },
): void {
  if (
    event.eventType !== expected.eventType
    || event.tenantId !== expected.tenantId
    || event.projectId !== expected.projectId
    || event.boardId !== expected.boardId
    || event.actorId !== expected.actorId
    || event.correlationId !== expected.taskId
    || event.causationId !== expected.attemptId
    || event.createdAt !== expected.createdAt
  ) {
    throw new AgentLifecycleTrustedDepsError(
      "trusted outbox event diverges from lifecycle identity",
    );
  }
}

function buildTask(body: CreateAgentTaskBody, boardId: string, deps: AgentLifecycleTrustedDeps) {
  const create = requireCreateDeps(deps);
  const task: AgentTask = {
    id: create.taskId,
    projectId: create.projectId,
    boardId,
    actorId: create.agentActorId,
    ...(create.requestedByActorId === undefined ? {} : { requestedByActorId: create.requestedByActorId }),
    capability: body.capability,
    structuredIntent: structuredClone(body.structuredIntent),
    ...(body.rawPromptRef === undefined ? {} : { rawPromptRef: body.rawPromptRef }),
    selectionProjection: structuredClone(body.selectionProjection),
    contextRevisionId: body.contextRevisionId,
    ...(body.designSystemRevisionId === undefined
      ? {}
      : { designSystemRevisionId: body.designSystemRevisionId }),
    baseBoardRevision: body.baseBoardRevision,
    visibility: body.visibility,
    status: "created",
    createdAt: create.now,
  };
  const attempt: AgentAttempt = {
    id: create.attemptId,
    taskId: create.taskId,
    attemptNumber: 1,
    providerId: create.providerId,
    modelOrAgentId: create.modelOrAgentId,
    capabilityContractVersion: create.capabilityContractVersion,
    status: "queued",
    inputProjectionHash: create.inputProjectionHash,
  };
  validateAgentTask(task);
  validateAgentAttempt(attempt);
  if (
    create.idempotencyScope.tenantId !== create.tenantId
    || create.idempotencyScope.actorId !== (create.requestedByActorId ?? create.agentActorId)
    || create.idempotencyScope.boardId !== boardId
  ) {
    throw new AgentLifecycleTrustedDepsError(
      "create idempotency scope diverges from trusted identity",
    );
  }
  return { create, task, attempt };
}

async function authorizedTask(
  taskId: string,
  boardId: string,
  deps: AgentLifecycleTrustedDeps,
  ports: AgentLifecycleTransportPorts,
): Promise<DurableTaskAttempt | undefined> {
  const taskAttempt = await ports.facade.getCurrentTaskAttempt(taskId);
  if (
    taskAttempt === undefined
    || taskAttempt.task.task.boardId !== boardId
    || !deps.authorizeTask(taskAttempt.task)
  ) {
    return undefined;
  }
  return taskAttempt;
}

function rejectionFrom(error: unknown): AgentLifecycleRejectionBody | undefined {
  if (!(error instanceof Error) || !("rejection" in error)) return undefined;
  const value = (error as Error & { rejection: unknown }).rejection;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const rejection = value as Record<string, unknown>;
  if (typeof rejection["code"] !== "string" || typeof rejection["message"] !== "string") {
    return undefined;
  }
  if (
    rejection["detail"] !== undefined
    && (
      typeof rejection["detail"] !== "object"
      || rejection["detail"] === null
      || Array.isArray(rejection["detail"])
    )
  ) {
    return undefined;
  }
  return {
    code: rejection["code"],
    message: rejection["message"],
    ...(rejection["detail"] === undefined
      ? {}
      : { detail: structuredClone(rejection["detail"] as Record<string, unknown>) }),
  };
}

async function handleDecoded(
  request: DecodedAgentLifecycleRequest,
  ports: AgentLifecycleTransportPorts,
) {
  const deps = trustedDeps(request, ports);
  if (!deps.authorizeBoard(request.boardId)) return encodeNotFound();

  if (request.kind === "create") {
    const { create, task, attempt } = buildTask(request.body, request.boardId, deps);
    assertEventIdentity(create.outboxEvent, {
      eventType: "agent.task.queued.v1",
      tenantId: create.tenantId,
      projectId: create.projectId,
      boardId: request.boardId,
      actorId: create.agentActorId,
      taskId: create.taskId,
      attemptId: create.attemptId,
      createdAt: create.now,
    });
    const taskAttempt = await ports.facade.createQueuedTask({
      tenantId: create.tenantId,
      task,
      attempt,
      queuedAt: create.now,
      idempotencyScope: structuredClone(create.idempotencyScope),
      idempotencyKey: request.body.idempotencyKey,
      requestHash: create.canonicalRequestHash,
      outboxEvent: structuredClone(create.outboxEvent),
    });
    return encodeSuccess({ taskAttempt });
  }

  const taskAttempt = await authorizedTask(
    request.taskId,
    request.boardId,
    deps,
    ports,
  );
  if (taskAttempt === undefined) return encodeNotFound();

  if (request.kind === "read") return encodeSuccess({ taskAttempt });

  if (request.kind === "events") {
    const events = (await ports.facade.listTaskEventsAfter(
      request.taskId,
      request.afterSequence,
    ))
      .filter(
        (event) =>
          event.correlationId === request.taskId
          && event.boardId === request.boardId,
      )
      .sort((left, right) => left.sequence - right.sequence || left.eventId.localeCompare(right.eventId));
    const nextAfterSequence = events.at(-1)?.sequence ?? null;
    return encodeSuccess({ events, nextAfterSequence });
  }

  if (request.kind === "candidateSets") {
    const candidateSets = (
      await ports.facade.listCandidateSetsForTask(
        request.taskId,
        taskAttempt.task.task.actorId,
      )
    ).filter((candidateSet) => candidateSet.taskId === request.taskId);
    return encodeSuccess({ candidateSets });
  }

  if (request.kind === "retry") {
    const retry = deps.retry;
    if (retry === undefined) {
      throw new AgentLifecycleTrustedDepsError("retry deps are missing");
    }
    validateAgentAttempt(retry.freshAttempt);
    assertEventIdentity(retry.outboxEvent, {
      eventType: "agent.task.queued.v1",
      tenantId: retry.outboxEvent.tenantId,
      projectId: taskAttempt.task.task.projectId,
      boardId: request.boardId,
      actorId: taskAttempt.task.task.actorId,
      taskId: request.taskId,
      attemptId: retry.freshAttempt.id,
      createdAt: retry.now,
    });
    const retried = await ports.facade.retryTask(request.taskId, {
      expectedVersion: request.expectedVersion,
      now: nonEmpty(retry.now, "retry.now"),
      freshAttempt: structuredClone(retry.freshAttempt),
      outboxEvent: structuredClone(retry.outboxEvent),
    });
    return encodeSuccess({ taskAttempt: retried });
  }

  const cancel = deps.cancel;
  if (cancel === undefined) {
    throw new AgentLifecycleTrustedDepsError("cancel deps are missing");
  }
  assertEventIdentity(cancel.outboxEvent, {
    eventType: "agent.attempt.terminal.v1",
    tenantId: cancel.outboxEvent.tenantId,
    projectId: taskAttempt.task.task.projectId,
    boardId: request.boardId,
    actorId: taskAttempt.task.task.actorId,
    taskId: request.taskId,
    attemptId: taskAttempt.attempt.attempt.id,
    createdAt: cancel.now,
  });
  const cancelled = await ports.facade.cancelTask(request.taskId, {
    expectedVersion: request.expectedVersion,
    now: nonEmpty(cancel.now, "cancel.now"),
    outboxEvent: structuredClone(cancel.outboxEvent),
  });
  return encodeSuccess({ taskAttempt: cancelled });
}

export async function handleAgentLifecycleRequest(
  raw: unknown,
  ports: AgentLifecycleTransportPorts,
): Promise<AgentLifecycleTransportResponse> {
  try {
    return await handleDecoded(decodeAgentLifecycleRequest(raw), ports);
  } catch (error: unknown) {
    if (error instanceof AgentLifecycleTransportRejected) {
      return encodeTransportError(error);
    }
    if (error instanceof ContractRejected) {
      return encodeDomainRejection(error.rejection);
    }
    if (error instanceof AgentLifecycleTrustedDepsError) {
      return encodeInternalError();
    }
    const rejection = rejectionFrom(error);
    if (rejection === undefined) return encodeInternalError();
    if (rejection.code === "not_found") return encodeNotFound();
    if (rejection.code === "corrupt_record") return encodeInternalError();
    if (error instanceof AgentLifecycleRejected || CONFLICT_CODES.has(rejection.code)) {
      return encodeConflict(rejection);
    }
    return encodeInternalError();
  }
}
