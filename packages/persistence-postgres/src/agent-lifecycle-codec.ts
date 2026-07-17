import {
  ContractRejected,
  validateAgentAttempt,
  validateAgentTask,
  validateCandidateRevision,
  validateCandidateSet,
} from "@societas/agent-contracts";
import type {
  AgentAttempt,
  AgentTask,
  CandidateRevision,
  CandidateSet,
} from "@societas/agent-contracts";
import { reject } from "@societas/agent-lifecycle";
import type {
  AttemptTerminalOutcome,
  DurableAgentAttempt,
  DurableAgentTask,
  DurableTaskAttempt,
} from "@societas/agent-lifecycle";

import { int8ToSafeNumber, PostgresCodecError, validateStoredJson } from "./codec.js";
import type { SqlRow } from "./sql-client.js";

export interface AgentTaskRow {
  task_id: string;
  tenant_id: string;
  project_id: string;
  board_id: string;
  actor_id: string;
  status: string;
  version: number;
  current_attempt_number: number;
  queued_at: string;
  updated_at: string;
  payload: AgentTask;
}

export interface AgentAttemptRow {
  attempt_id: string;
  task_id: string;
  attempt_number: number;
  status: string;
  lease_version: number;
  queued_at: string;
  lease_token?: string;
  lease_owner?: string;
  lease_expires_at?: string;
  heartbeat_at?: string;
  completing_fence_token?: string;
  completing_fence_version?: number;
  final_request_hash?: string;
  terminal_outcome?: AttemptTerminalOutcome;
  payload: AgentAttempt;
}

export interface GeneratedCandidatePayload {
  candidateSet: CandidateSet;
  revisions: CandidateRevision[];
}

function corrupt(message: string, detail?: Record<string, unknown>): never {
  reject("corrupt_record", message, detail);
}

function recordOf(value: unknown, field: string): Record<string, unknown> {
  let stored;
  try {
    stored = validateStoredJson(value, field);
  } catch (error) {
    if (error instanceof PostgresCodecError) corrupt(error.message, { field: error.field });
    throw error;
  }
  if (stored === null || Array.isArray(stored) || typeof stored !== "object") {
    corrupt(`${field} must be an object`);
  }
  return stored as Record<string, unknown>;
}

function iso(value: unknown, field: string): string {
  let date: Date;
  try {
    date = value instanceof Date ? value : new Date(String(value));
  } catch {
    corrupt(`${field} must be an ISO timestamp`);
  }
  if (!Number.isFinite(date.getTime())) corrupt(`${field} must be an ISO timestamp`);
  return date.toISOString();
}

function safeInteger(value: unknown, field: string): number {
  try {
    return int8ToSafeNumber(value, field);
  } catch (error) {
    if (error instanceof PostgresCodecError) corrupt(error.message, { field: error.field });
    throw error;
  }
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value !== "string" || value.length === 0) corrupt(`${field} must be a non-empty string`);
  return value;
}

function validateTaskPayload(value: unknown): AgentTask {
  const payload = structuredClone(recordOf(value, "agent_task.payload"));
  try {
    validateAgentTask(payload);
  } catch (error) {
    if (error instanceof ContractRejected) {
      corrupt("stored AgentTask payload violates the closed contract", {
        contractCode: error.rejection.code,
      });
    }
    throw error;
  }
  return payload;
}

function validateAttemptPayload(value: unknown): AgentAttempt {
  const payload = structuredClone(recordOf(value, "agent_attempt.payload"));
  try {
    validateAgentAttempt(payload);
  } catch (error) {
    if (error instanceof ContractRejected) {
      corrupt("stored AgentAttempt payload violates the closed contract", {
        contractCode: error.rejection.code,
      });
    }
    throw error;
  }
  return payload;
}

function terminalOutcome(value: unknown): AttemptTerminalOutcome | undefined {
  if (value === null || value === undefined) return undefined;
  const outcome = recordOf(value, "agent_attempt.terminal_outcome");
  const keys = Object.keys(outcome).sort();
  if (!keys.every((key) => key === "detail" || key === "kind" || key === "reason")) {
    corrupt("terminal outcome contains unknown fields");
  }
  if (!['failed', 'timed_out', 'cancelled'].includes(String(outcome["kind"]))) {
    corrupt("terminal outcome kind is invalid");
  }
  if (typeof outcome["reason"] !== "string" || outcome["reason"].length === 0) {
    corrupt("terminal outcome reason must be non-empty");
  }
  const result: AttemptTerminalOutcome = {
    kind: outcome["kind"] as AttemptTerminalOutcome["kind"],
    reason: outcome["reason"],
  };
  if (outcome["detail"] !== undefined) {
    result.detail = recordOf(outcome["detail"], "agent_attempt.terminal_outcome.detail");
  }
  return result;
}

function assertOnlyKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  field: string,
): void {
  const allowedSet = new Set(allowed);
  const unknown = Object.keys(value).find((key) => !allowedSet.has(key));
  if (unknown !== undefined) corrupt(`${field} contains unknown field '${unknown}'`);
}

function assertAttemptShape(durable: DurableAgentAttempt): void {
  const { attempt } = durable;
  const has = {
    started: attempt.startedAt !== undefined,
    finished: attempt.finishedAt !== undefined,
    output: attempt.outputManifestHash !== undefined,
    lease: durable.lease !== undefined,
    fence: durable.completingFence !== undefined,
    requestHash: durable.finalRequestHash !== undefined,
    outcome: durable.terminalOutcome !== undefined,
  };
  if (durable.leaseVersion < 0 || !Number.isInteger(durable.leaseVersion)) {
    corrupt("leaseVersion must be a non-negative integer");
  }
  if (durable.lease !== undefined) {
    if (durable.lease.leaseVersion !== durable.leaseVersion) corrupt("leaseVersion diverges");
    if (Date.parse(durable.lease.heartbeatAt) >= Date.parse(durable.lease.leaseExpiresAt)) {
      corrupt("lease heartbeatAt must precede leaseExpiresAt");
    }
    if (
      attempt.startedAt !== undefined
      && Date.parse(attempt.startedAt) > Date.parse(durable.lease.heartbeatAt)
    ) {
      corrupt("lease heartbeatAt predates startedAt");
    }
  }
  if (
    attempt.startedAt !== undefined
    && attempt.finishedAt !== undefined
    && Date.parse(attempt.startedAt) > Date.parse(attempt.finishedAt)
  ) {
    corrupt("attempt finishedAt predates startedAt");
  }
  if (
    durable.completingFence !== undefined
    && durable.completingFence.leaseVersion !== durable.leaseVersion
  ) {
    corrupt("completing fence version diverges");
  }
  switch (attempt.status) {
    case "queued":
      if (durable.leaseVersion !== 0 || Object.values(has).some(Boolean)) {
        corrupt("queued attempt contains lifecycle residue");
      }
      break;
    case "running":
      if (
        durable.leaseVersion < 1 || !has.started || !has.lease
        || has.finished || has.output || has.fence || has.requestHash || has.outcome
      ) corrupt("running attempt has an invalid durable shape");
      break;
    case "succeeded":
      if (
        !has.started || !has.finished || !has.output || !has.fence || !has.requestHash
        || has.lease || has.outcome
      ) corrupt("succeeded attempt has an invalid durable shape");
      break;
    case "failed":
    case "timed_out":
      if (
        !has.started || !has.finished || !has.fence || !has.outcome
        || has.lease || has.output || has.requestHash
        || durable.terminalOutcome?.kind !== attempt.status
      ) corrupt(`${attempt.status} attempt has an invalid durable shape`);
      break;
    case "cancelled":
      if (
        !has.finished || !has.outcome || has.lease || has.output || has.requestHash
        || durable.terminalOutcome?.kind !== "cancelled" || has.started !== has.fence
      ) corrupt("cancelled attempt has an invalid durable shape");
      break;
  }
}

export function agentTaskToRow(
  tenantId: string,
  durable: DurableAgentTask,
): AgentTaskRow {
  validateAgentTask(durable.task);
  return {
    task_id: durable.task.id,
    tenant_id: tenantId,
    project_id: durable.task.projectId,
    board_id: durable.task.boardId,
    actor_id: durable.task.actorId,
    status: durable.task.status,
    version: durable.version,
    current_attempt_number: durable.currentAttemptNumber,
    queued_at: iso(durable.queuedAt, "task.queuedAt"),
    updated_at: iso(durable.updatedAt, "task.updatedAt"),
    payload: structuredClone(durable.task),
  };
}

export function agentAttemptToRow(durable: DurableAgentAttempt): AgentAttemptRow {
  validateAgentAttempt(durable.attempt);
  const row: AgentAttemptRow = {
    attempt_id: durable.attempt.id,
    task_id: durable.attempt.taskId,
    attempt_number: durable.attempt.attemptNumber,
    status: durable.attempt.status,
    lease_version: durable.leaseVersion,
    queued_at: iso(durable.queuedAt, "attempt.queuedAt"),
    payload: structuredClone(durable.attempt),
  };
  if (durable.lease !== undefined) {
    row.lease_token = durable.lease.leaseToken;
    row.lease_owner = durable.lease.leaseOwner;
    row.lease_expires_at = iso(durable.lease.leaseExpiresAt, "attempt.lease.leaseExpiresAt");
    row.heartbeat_at = iso(durable.lease.heartbeatAt, "attempt.lease.heartbeatAt");
  }
  if (durable.completingFence !== undefined) {
    row.completing_fence_token = durable.completingFence.leaseToken;
    row.completing_fence_version = durable.completingFence.leaseVersion;
  }
  if (durable.finalRequestHash !== undefined) row.final_request_hash = durable.finalRequestHash;
  if (durable.terminalOutcome !== undefined) row.terminal_outcome = structuredClone(durable.terminalOutcome);
  return row;
}

export function rowToAgentTask(row: SqlRow): { tenantId: string; durable: DurableAgentTask } {
  const task = validateTaskPayload(row["payload"]);
  const tenantId = optionalString(row["tenant_id"], "agent_task.tenant_id");
  if (tenantId === undefined) corrupt("agent_task.tenant_id is required");
  const version = safeInteger(row["version"], "agent_task.version");
  const currentAttemptNumber = safeInteger(
    row["current_attempt_number"],
    "agent_task.current_attempt_number",
  );
  const queuedAt = iso(row["queued_at"], "agent_task.queued_at");
  const updatedAt = iso(row["updated_at"], "agent_task.updated_at");
  const projections = {
    id: row["task_id"],
    projectId: row["project_id"],
    boardId: row["board_id"],
    actorId: row["actor_id"],
    status: row["status"],
  };
  for (const [field, value] of Object.entries(projections)) {
    if (value !== task[field as keyof AgentTask]) corrupt(`agent_task ${field} projection diverges`);
  }
  if (task.status === "planning") corrupt("planning is not a supported lifecycle input");
  if (version < 1 || currentAttemptNumber < 1) corrupt("agent_task durable counters are invalid");
  if (Date.parse(task.createdAt) > Date.parse(queuedAt) || Date.parse(queuedAt) > Date.parse(updatedAt)) {
    corrupt("agent_task timestamps are not monotonic");
  }
  return {
    tenantId,
    durable: { task, version, currentAttemptNumber, queuedAt, updatedAt },
  };
}

export function rowToAgentAttempt(row: SqlRow): DurableAgentAttempt {
  const attempt = validateAttemptPayload(row["payload"]);
  if (
    row["attempt_id"] !== attempt.id
    || row["task_id"] !== attempt.taskId
    || row["status"] !== attempt.status
    || safeInteger(row["attempt_number"], "agent_attempt.attempt_number") !== attempt.attemptNumber
  ) {
    corrupt("agent_attempt projection diverges from payload");
  }
  const leaseVersion = safeInteger(row["lease_version"], "agent_attempt.lease_version");
  const queuedAt = iso(row["queued_at"], "agent_attempt.queued_at");
  const leaseToken = optionalString(row["lease_token"], "agent_attempt.lease_token");
  const leaseOwner = optionalString(row["lease_owner"], "agent_attempt.lease_owner");
  const leaseExpiresAt = row["lease_expires_at"] == null ? undefined : iso(row["lease_expires_at"], "agent_attempt.lease_expires_at");
  const heartbeatAt = row["heartbeat_at"] == null ? undefined : iso(row["heartbeat_at"], "agent_attempt.heartbeat_at");
  const fenceToken = optionalString(row["completing_fence_token"], "agent_attempt.completing_fence_token");
  const fenceVersion = row["completing_fence_version"] == null
    ? undefined
    : safeInteger(row["completing_fence_version"], "agent_attempt.completing_fence_version");
  const durable: DurableAgentAttempt = { attempt, leaseVersion, queuedAt };
  if (leaseToken !== undefined || leaseOwner !== undefined || leaseExpiresAt !== undefined || heartbeatAt !== undefined) {
    if (leaseToken === undefined || leaseOwner === undefined || leaseExpiresAt === undefined || heartbeatAt === undefined) {
      corrupt("live lease fields must be all present or all absent");
    }
    durable.lease = { leaseToken, leaseOwner, leaseVersion, leaseExpiresAt, heartbeatAt };
  }
  if (fenceToken !== undefined || fenceVersion !== undefined) {
    if (fenceToken === undefined || fenceVersion === undefined) corrupt("completing fence is incomplete");
    durable.completingFence = { leaseToken: fenceToken, leaseVersion: fenceVersion };
  }
  const finalRequestHash = optionalString(row["final_request_hash"], "agent_attempt.final_request_hash");
  if (finalRequestHash !== undefined) durable.finalRequestHash = finalRequestHash;
  const outcome = terminalOutcome(row["terminal_outcome"]);
  if (outcome !== undefined) durable.terminalOutcome = outcome;
  assertAttemptShape(durable);
  return durable;
}

function expectedAttemptStatus(status: AgentTask["status"]): AgentAttempt["status"] | undefined {
  switch (status) {
    case "created":
    case "queued": return "queued";
    case "running": return "running";
    case "ready":
    case "ready_with_partial_candidates": return "succeeded";
    case "failed": return "failed";
    case "timed_out": return "timed_out";
    case "cancelled": return "cancelled";
    case "planning": return undefined;
  }
}

export function assertLifecycleCoherent(value: DurableTaskAttempt): void {
  const { task, attempt } = value;
  if (attempt.attempt.taskId !== task.task.id) corrupt("attempt.taskId does not match task.id");
  if (attempt.attempt.attemptNumber !== task.currentAttemptNumber) corrupt("current attempt number diverges");
  if (attempt.queuedAt !== task.queuedAt) corrupt("attempt.queuedAt diverges from task.queuedAt");
  if (task.task.status === "planning") corrupt("planning is not supported");
  if (expectedAttemptStatus(task.task.status) !== attempt.attempt.status) corrupt("task and attempt statuses diverge");
  assertAttemptShape(attempt);
  const running = task.task.status === "running";
  if (running !== (attempt.lease !== undefined)) corrupt("live lease presence diverges from running status");
  if (attempt.lease !== undefined && attempt.lease.leaseVersion !== attempt.leaseVersion) corrupt("leaseVersion diverges");
  if (attempt.completingFence !== undefined && attempt.completingFence.leaseVersion !== attempt.leaseVersion) {
    corrupt("completing fence version diverges");
  }
  if (task.task.status === "created" && (task.currentAttemptNumber !== 1 || attempt.leaseVersion !== 0)) {
    corrupt("created task is not on the clean initial attempt");
  }
  if (task.task.status === "queued" && attempt.leaseVersion !== 0) corrupt("queued attempt leaseVersion must be zero");
  if (task.task.status === "cancelled") {
    if (attempt.attempt.finishedAt === undefined) corrupt("cancelled attempt must have finishedAt");
    if ((attempt.attempt.startedAt !== undefined) !== (attempt.completingFence !== undefined)) {
      corrupt("cancelled start and fence must appear together");
    }
  }
}

export function decodeDurableTaskAttempt(input: unknown): DurableTaskAttempt {
  const value = recordOf(input, "durableTaskAttempt");
  const taskWrapper = recordOf(value["task"], "durableTaskAttempt.task");
  const attemptWrapper = recordOf(value["attempt"], "durableTaskAttempt.attempt");
  assertOnlyKeys(value, ["task", "attempt"], "durableTaskAttempt");
  assertOnlyKeys(
    taskWrapper,
    ["task", "version", "currentAttemptNumber", "queuedAt", "updatedAt"],
    "durableTaskAttempt.task",
  );
  assertOnlyKeys(
    attemptWrapper,
    [
      "attempt",
      "leaseVersion",
      "queuedAt",
      "lease",
      "completingFence",
      "finalRequestHash",
      "terminalOutcome",
    ],
    "durableTaskAttempt.attempt",
  );
  const task = validateTaskPayload(taskWrapper["task"]);
  const attempt = validateAttemptPayload(attemptWrapper["attempt"]);
  const durableTask: DurableAgentTask = {
    task,
    version: safeInteger(taskWrapper["version"], "durableTaskAttempt.task.version"),
    currentAttemptNumber: safeInteger(
      taskWrapper["currentAttemptNumber"],
      "durableTaskAttempt.task.currentAttemptNumber",
    ),
    queuedAt: iso(taskWrapper["queuedAt"], "durableTaskAttempt.task.queuedAt"),
    updatedAt: iso(taskWrapper["updatedAt"], "durableTaskAttempt.task.updatedAt"),
  };
  const durableAttempt: DurableAgentAttempt = {
    attempt,
    leaseVersion: safeInteger(
      attemptWrapper["leaseVersion"],
      "durableTaskAttempt.attempt.leaseVersion",
    ),
    queuedAt: iso(attemptWrapper["queuedAt"], "durableTaskAttempt.attempt.queuedAt"),
  };
  if (attemptWrapper["lease"] !== undefined) {
    const lease = recordOf(attemptWrapper["lease"], "durableTaskAttempt.attempt.lease");
    assertOnlyKeys(
      lease,
      ["leaseToken", "leaseVersion", "leaseOwner", "leaseExpiresAt", "heartbeatAt"],
      "durableTaskAttempt.attempt.lease",
    );
    const leaseToken = optionalString(lease["leaseToken"], "lease.leaseToken");
    const leaseOwner = optionalString(lease["leaseOwner"], "lease.leaseOwner");
    if (leaseToken === undefined || leaseOwner === undefined) corrupt("lease identity is incomplete");
    durableAttempt.lease = {
      leaseToken,
      leaseVersion: safeInteger(lease["leaseVersion"], "lease.leaseVersion"),
      leaseOwner,
      leaseExpiresAt: iso(lease["leaseExpiresAt"], "lease.leaseExpiresAt"),
      heartbeatAt: iso(lease["heartbeatAt"], "lease.heartbeatAt"),
    };
  }
  if (attemptWrapper["completingFence"] !== undefined) {
    const fence = recordOf(
      attemptWrapper["completingFence"],
      "durableTaskAttempt.attempt.completingFence",
    );
    assertOnlyKeys(
      fence,
      ["leaseToken", "leaseVersion"],
      "durableTaskAttempt.attempt.completingFence",
    );
    const leaseToken = optionalString(fence["leaseToken"], "fence.leaseToken");
    if (leaseToken === undefined) corrupt("completing fence token is missing");
    durableAttempt.completingFence = {
      leaseToken,
      leaseVersion: safeInteger(fence["leaseVersion"], "fence.leaseVersion"),
    };
  }
  if (attemptWrapper["finalRequestHash"] !== undefined) {
    const finalRequestHash = optionalString(
      attemptWrapper["finalRequestHash"],
      "durableTaskAttempt.attempt.finalRequestHash",
    );
    if (finalRequestHash === undefined) corrupt("finalRequestHash is invalid");
    durableAttempt.finalRequestHash = finalRequestHash;
  }
  const outcome = terminalOutcome(attemptWrapper["terminalOutcome"]);
  if (outcome !== undefined) durableAttempt.terminalOutcome = outcome;
  const result = { task: durableTask, attempt: durableAttempt };
  assertLifecycleCoherent(result);
  return result;
}

export function decodeGeneratedCandidates(
  input: unknown,
  taskId?: string,
  attemptId?: string,
): GeneratedCandidatePayload {
  const value = recordOf(input, "generated");
  const keys = Object.keys(value).sort();
  if (keys.length !== 2 || keys[0] !== "candidateSet" || keys[1] !== "revisions") {
    corrupt("generated must contain exactly candidateSet and revisions");
  }
  const candidateSet = structuredClone(value["candidateSet"]);
  const revisions = structuredClone(value["revisions"]);
  try {
    validateCandidateSet(candidateSet);
    if (!Array.isArray(revisions)) corrupt("generated.revisions must be an array");
    for (const revision of revisions) validateCandidateRevision(revision);
  } catch (error) {
    if (error instanceof ContractRejected) {
      corrupt("generated candidate payload violates the closed contract", {
        contractCode: error.rejection.code,
      });
    }
    throw error;
  }
  if (taskId !== undefined && candidateSet.taskId !== taskId) {
    corrupt("generated candidateSet.taskId diverges from lifecycle task");
  }
  const typedRevisions = revisions as CandidateRevision[];
  for (const revision of typedRevisions) {
    if (revision.candidateSetId !== candidateSet.id) corrupt("generated revision links to another candidate set");
    if (revision.provenance.taskId !== candidateSet.taskId) {
      corrupt("generated revision provenance diverges from candidate task");
    }
    if (attemptId !== undefined && revision.provenance.attemptId !== attemptId) {
      corrupt("generated revision provenance diverges from lifecycle attempt");
    }
  }
  return { candidateSet, revisions: typedRevisions };
}
