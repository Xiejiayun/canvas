// Pure closed transition table + constructors for the durable Agent lifecycle.
//
// This module owns NO clock, randomness, or DB access. Every storage-owned value
// (ids, lease tokens, `now`, next attempt number) is injected by the caller. Each
// constructor takes the current durable record plus a command input and returns the
// next durable record, or rejects with a closed lifecycle code. It never mutates its
// inputs.
//
// The nested domain `AgentTask.status` / `AgentAttempt.status` (plus the attempt's
// hashes and start/finish timing) are the SINGLE authority for lifecycle state; the
// durable wrapper only carries storage metadata. Every constructor updates the nested
// domain fields and the wrapper together, and first validates task/attempt coherence.
//
// Durable transitions:
//   create      → queued
//   queued      → running        (claim; fresh lease at version 1)
//   running     → running        (reclaim; ONLY when the current lease is expired,
//                                  same attempt, lease version bumped)
//   running     → ready | ready_with_partial_candidates   (complete)
//   running     → failed | timed_out | cancelled          (fail)
//   queued      → cancelled      (cancel)
//   running     → cancelled      (cancel)
//   failed | timed_out → queued  (retry; ONLY to exactly next attempt number)
// Every other edge is rejected as `invalid_transition`.

import type { ISODateTime } from "@societas/board-schema";
import type { AgentAttempt, AgentTask } from "@societas/agent-contracts";
import type {
  AgentTaskStatus,
  AttemptLease,
  AttemptTerminalOutcome,
  CancelInput,
  ClaimInput,
  CompleteInput,
  DurableAgentAttempt,
  DurableAgentTask,
  DurableTaskAttempt,
  FailInput,
  HeartbeatInput,
  RetryInput,
} from "./types.js";
import { reject } from "./errors.js";

// Task statuses from which no further transition of ANY kind is legal.
const FINAL_TASK_STATUSES: ReadonlySet<AgentTaskStatus> = new Set([
  "ready",
  "ready_with_partial_candidates",
  "cancelled",
]);

// Task statuses that are terminal for the current attempt but may be retried into a
// fresh queued attempt.
const RETRYABLE_TERMINAL_TASK_STATUSES: ReadonlySet<AgentTaskStatus> = new Set([
  "failed",
  "timed_out",
]);

export function isFinalTaskStatus(status: AgentTaskStatus): boolean {
  return FINAL_TASK_STATUSES.has(status);
}

export function isRetryableTerminalTaskStatus(status: AgentTaskStatus): boolean {
  return RETRYABLE_TERMINAL_TASK_STATUSES.has(status);
}

// Attempt terminal outcome kind → the task status it drives.
const TERMINAL_KIND_TO_TASK_STATUS = {
  failed: "failed",
  timed_out: "timed_out",
  cancelled: "cancelled",
} as const satisfies Record<AttemptTerminalOutcome["kind"], AgentTaskStatus>;

// ---------------------------------------------------------------------------
// Time semantics. ISO-8601 instants are compared by parsed epoch millis, never by
// lexical string order (which is wrong for valid offset timestamps).
// ---------------------------------------------------------------------------

function instant(value: ISODateTime, label: string): number {
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) {
    reject("corrupt_record", `invalid ISO timestamp for ${label}`, { value });
  }
  return ms;
}

function requireAfter(
  later: ISODateTime,
  earlier: ISODateTime,
  labelLater: string,
  labelEarlier: string,
): void {
  if (instant(later, labelLater) <= instant(earlier, labelEarlier)) {
    reject(
      "invalid_transition",
      `${labelLater} must be strictly after ${labelEarlier}`,
      { [labelLater]: later, [labelEarlier]: earlier },
    );
  }
}

function requireNotBefore(
  later: ISODateTime,
  earlier: ISODateTime,
  labelLater: string,
  labelEarlier: string,
): void {
  if (instant(later, labelLater) < instant(earlier, labelEarlier)) {
    reject(
      "invalid_transition",
      `${labelLater} must not predate ${labelEarlier}`,
      { [labelLater]: later, [labelEarlier]: earlier },
    );
  }
}

// A lease is expired when its expiry instant is at or before `now`.
function isLeaseExpired(lease: AttemptLease, now: ISODateTime): boolean {
  return instant(lease.leaseExpiresAt, "leaseExpiresAt") <= instant(now, "now");
}

// ---------------------------------------------------------------------------
// Coherence guard. Every transition first proves the durable record is internally
// consistent, so illegal residue or mismatched ids can never be transitioned.
// ---------------------------------------------------------------------------

function assertCoherent(taskAttempt: DurableTaskAttempt): void {
  const { task, attempt } = taskAttempt;
  const t = task.task;
  const a = attempt.attempt;

  if (a.taskId !== t.id) {
    reject("corrupt_record", "attempt.taskId does not match task.id", {
      taskId: t.id,
      attemptTaskId: a.taskId,
    });
  }
  if (a.attemptNumber !== task.currentAttemptNumber) {
    reject(
      "corrupt_record",
      "attempt.attemptNumber does not match task.currentAttemptNumber",
      { currentAttemptNumber: task.currentAttemptNumber, attemptNumber: a.attemptNumber },
    );
  }
  if (attempt.leaseVersion < 0) {
    reject("corrupt_record", "leaseVersion must be non-negative", {
      leaseVersion: attempt.leaseVersion,
    });
  }

  const expectedAttemptStatus = expectedAttemptStatusFor(t.status);
  if (expectedAttemptStatus !== undefined && a.status !== expectedAttemptStatus) {
    reject("corrupt_record", "attempt status disagrees with task status", {
      taskStatus: t.status,
      attemptStatus: a.status,
    });
  }

  // Lease presence is exactly the running window.
  if (t.status === "running" && attempt.lease === undefined) {
    reject("corrupt_record", "running attempt must hold a lease");
  }
  if (t.status !== "running" && attempt.lease !== undefined) {
    reject("corrupt_record", "non-running attempt must not hold a lease", {
      taskStatus: t.status,
    });
  }
  if (attempt.lease !== undefined && attempt.lease.leaseVersion !== attempt.leaseVersion) {
    reject("corrupt_record", "lease.leaseVersion diverges from attempt.leaseVersion", {
      leaseVersion: attempt.leaseVersion,
      leaseLeaseVersion: attempt.lease.leaseVersion,
    });
  }
}

// The attempt status a given task status implies. `running` is checked separately via
// the lease window; ready/partial map to succeeded.
function expectedAttemptStatusFor(
  taskStatus: AgentTaskStatus,
): AgentAttempt["status"] | undefined {
  switch (taskStatus) {
    case "created":
    case "planning":
      return undefined;
    case "queued":
      return "queued";
    case "running":
      return "running";
    case "ready":
    case "ready_with_partial_candidates":
      return "succeeded";
    case "failed":
      return "failed";
    case "timed_out":
      return "timed_out";
    case "cancelled":
      return "cancelled";
  }
}

function bumpTask(
  task: DurableAgentTask,
  status: AgentTaskStatus,
  now: ISODateTime,
  extra: Partial<Pick<DurableAgentTask, "currentAttemptNumber" | "queuedAt">> = {},
): DurableAgentTask {
  return {
    task: { ...task.task, status },
    version: task.version + 1,
    currentAttemptNumber: extra.currentAttemptNumber ?? task.currentAttemptNumber,
    queuedAt: extra.queuedAt ?? task.queuedAt,
    updatedAt: now,
  };
}

// ---------------------------------------------------------------------------
// Exact-shape attempt constructors. These build the nested domain attempt and the
// wrapper explicitly — no prior lifecycle residue is spread through.
// ---------------------------------------------------------------------------

function queuedAttempt(
  domain: AgentAttempt,
  queuedAt: ISODateTime,
  leaseVersion: number,
): DurableAgentAttempt {
  const attempt: AgentAttempt = {
    id: domain.id,
    taskId: domain.taskId,
    attemptNumber: domain.attemptNumber,
    providerId: domain.providerId,
    modelOrAgentId: domain.modelOrAgentId,
    capabilityContractVersion: domain.capabilityContractVersion,
    status: "queued",
    inputProjectionHash: domain.inputProjectionHash,
    // startedAt/finishedAt/outputManifestHash intentionally omitted: a queued attempt
    // carries no run residue.
  };
  return { attempt, leaseVersion, queuedAt };
}

function runningAttempt(
  prev: DurableAgentAttempt,
  input: ClaimInput,
  leaseVersion: number,
  startedAt: ISODateTime,
): DurableAgentAttempt {
  const attempt: AgentAttempt = {
    id: prev.attempt.id,
    taskId: prev.attempt.taskId,
    attemptNumber: prev.attempt.attemptNumber,
    providerId: prev.attempt.providerId,
    modelOrAgentId: prev.attempt.modelOrAgentId,
    capabilityContractVersion: prev.attempt.capabilityContractVersion,
    status: "running",
    inputProjectionHash: prev.attempt.inputProjectionHash,
    startedAt,
  };
  const lease: AttemptLease = {
    leaseToken: input.leaseToken,
    leaseVersion,
    leaseOwner: input.owner,
    leaseExpiresAt: input.leaseUntil,
    heartbeatAt: input.now,
  };
  return { attempt, leaseVersion, queuedAt: prev.queuedAt, lease };
}

// ---------------------------------------------------------------------------
// Transitions.
// ---------------------------------------------------------------------------

// create → queued.
export function toQueued(
  taskAttempt: DurableTaskAttempt,
  now: ISODateTime,
): DurableTaskAttempt {
  assertCoherent(taskAttempt);
  const { task, attempt } = taskAttempt;
  if (task.task.status !== "created") {
    reject("invalid_transition", `cannot queue task in status '${task.task.status}'`, {
      from: task.task.status,
      to: "queued",
    });
  }
  return {
    task: bumpTask(task, "queued", now, { queuedAt: now }),
    attempt: queuedAttempt(attempt.attempt, now, 0),
  };
}

// queued → running (fresh claim, lease v1) OR expired running → running (reclaim same
// attempt, lease version bumped). Both mint a lease.
export function claim(
  taskAttempt: DurableTaskAttempt,
  input: ClaimInput,
): DurableTaskAttempt {
  assertCoherent(taskAttempt);
  const { task, attempt } = taskAttempt;
  const status = task.task.status;

  if (status === "queued") {
    const leaseVersion = attempt.leaseVersion + 1;
    requireAfter(input.leaseUntil, input.now, "leaseUntil", "now");
    return {
      task: bumpTask(task, "running", input.now),
      attempt: runningAttempt(attempt, input, leaseVersion, input.now),
    };
  }

  if (status === "running") {
    const lease = attempt.lease;
    if (lease === undefined) {
      reject("corrupt_record", "running attempt is missing its lease");
    }
    if (!isLeaseExpired(lease, input.now)) {
      reject("lease_active", "cannot reclaim an unexpired lease", {
        leaseExpiresAt: lease.leaseExpiresAt,
        now: input.now,
      });
    }
    requireAfter(input.leaseUntil, input.now, "leaseUntil", "now");
    // Reclaim the SAME attempt; never invent a retry attempt here. Preserve the
    // original startedAt.
    const startedAt = attempt.attempt.startedAt ?? input.now;
    return {
      task: bumpTask(task, "running", input.now),
      attempt: runningAttempt(attempt, input, lease.leaseVersion + 1, startedAt),
    };
  }

  reject("invalid_transition", `cannot claim task in status '${status}'`, {
    from: status,
    to: "running",
  });
}

// Renew the lease deadline for the running attempt. Fenced by lease token + version.
export function heartbeat(
  taskAttempt: DurableTaskAttempt,
  input: HeartbeatInput,
): DurableTaskAttempt {
  assertCoherent(taskAttempt);
  const { task, attempt } = taskAttempt;
  if (task.task.status !== "running") {
    reject("invalid_transition", `cannot heartbeat task in status '${task.task.status}'`, {
      from: task.task.status,
    });
  }
  const lease = requireFencedLease(attempt, input.leaseToken, input.leaseVersion);
  requireAfter(input.leaseUntil, input.now, "leaseUntil", "now");
  requireNotBefore(input.now, lease.heartbeatAt, "now", "heartbeatAt");
  return {
    task: bumpTask(task, "running", input.now),
    attempt: {
      ...attempt,
      lease: { ...lease, leaseExpiresAt: input.leaseUntil, heartbeatAt: input.now },
    },
  };
}

// running → ready | ready_with_partial_candidates. Clears the live lease but preserves
// the finalizing fence and records the server-owned request hash.
export function complete(
  taskAttempt: DurableTaskAttempt,
  input: CompleteInput,
): DurableTaskAttempt {
  assertCoherent(taskAttempt);
  const { task, attempt } = taskAttempt;
  if (task.task.status !== "running") {
    reject("invalid_transition", `cannot complete task in status '${task.task.status}'`, {
      from: task.task.status,
    });
  }
  requireFencedLease(attempt, input.leaseToken, input.leaseVersion);
  const startedAt = attempt.attempt.startedAt;
  if (startedAt !== undefined) {
    requireNotBefore(input.now, startedAt, "now", "startedAt");
  }

  const taskStatus: AgentTaskStatus =
    input.completeness === "complete" ? "ready" : "ready_with_partial_candidates";

  const domain: AgentAttempt = {
    id: attempt.attempt.id,
    taskId: attempt.attempt.taskId,
    attemptNumber: attempt.attempt.attemptNumber,
    providerId: attempt.attempt.providerId,
    modelOrAgentId: attempt.attempt.modelOrAgentId,
    capabilityContractVersion: attempt.attempt.capabilityContractVersion,
    status: "succeeded",
    inputProjectionHash: attempt.attempt.inputProjectionHash,
    outputManifestHash: input.outputManifestHash,
    ...(startedAt !== undefined ? { startedAt } : {}),
    finishedAt: input.now,
  };
  return {
    task: bumpTask(task, taskStatus, input.now),
    attempt: {
      attempt: domain,
      leaseVersion: attempt.leaseVersion,
      queuedAt: attempt.queuedAt,
      completingFence: { leaseToken: input.leaseToken, leaseVersion: input.leaseVersion },
      finalRequestHash: input.finalRequestHash,
    },
  };
}

// running → failed | timed_out | cancelled. Clears the live lease, preserves the
// finalizing fence, and records the terminal outcome.
export function fail(
  taskAttempt: DurableTaskAttempt,
  input: FailInput,
): DurableTaskAttempt {
  assertCoherent(taskAttempt);
  const { task, attempt } = taskAttempt;
  if (task.task.status !== "running") {
    reject("invalid_transition", `cannot fail task in status '${task.task.status}'`, {
      from: task.task.status,
    });
  }
  requireFencedLease(attempt, input.leaseToken, input.leaseVersion);
  const startedAt = attempt.attempt.startedAt;
  if (startedAt !== undefined) {
    requireNotBefore(input.now, startedAt, "now", "startedAt");
  }

  const taskStatus = TERMINAL_KIND_TO_TASK_STATUS[input.outcome.kind];
  const domain: AgentAttempt = {
    id: attempt.attempt.id,
    taskId: attempt.attempt.taskId,
    attemptNumber: attempt.attempt.attemptNumber,
    providerId: attempt.attempt.providerId,
    modelOrAgentId: attempt.attempt.modelOrAgentId,
    capabilityContractVersion: attempt.attempt.capabilityContractVersion,
    status: input.outcome.kind,
    inputProjectionHash: attempt.attempt.inputProjectionHash,
    ...(startedAt !== undefined ? { startedAt } : {}),
    finishedAt: input.now,
  };
  return {
    task: bumpTask(task, taskStatus, input.now),
    attempt: {
      attempt: domain,
      leaseVersion: attempt.leaseVersion,
      queuedAt: attempt.queuedAt,
      completingFence: { leaseToken: input.leaseToken, leaseVersion: input.leaseVersion },
      terminalOutcome: input.outcome,
    },
  };
}

// queued | running → cancelled.
export function cancel(
  taskAttempt: DurableTaskAttempt,
  input: CancelInput,
): DurableTaskAttempt {
  assertCoherent(taskAttempt);
  const { task, attempt } = taskAttempt;
  const status = task.task.status;
  if (status !== "queued" && status !== "running") {
    reject("invalid_transition", `cannot cancel task in status '${status}'`, {
      from: status,
      to: "cancelled",
    });
  }
  const startedAt = attempt.attempt.startedAt;
  const domain: AgentAttempt = {
    id: attempt.attempt.id,
    taskId: attempt.attempt.taskId,
    attemptNumber: attempt.attempt.attemptNumber,
    providerId: attempt.attempt.providerId,
    modelOrAgentId: attempt.attempt.modelOrAgentId,
    capabilityContractVersion: attempt.attempt.capabilityContractVersion,
    status: "cancelled",
    inputProjectionHash: attempt.attempt.inputProjectionHash,
    ...(startedAt !== undefined ? { startedAt } : {}),
    finishedAt: input.now,
  };
  const fence =
    attempt.lease !== undefined
      ? { leaseToken: attempt.lease.leaseToken, leaseVersion: attempt.lease.leaseVersion }
      : undefined;
  return {
    task: bumpTask(task, "cancelled", input.now),
    attempt: {
      attempt: domain,
      leaseVersion: attempt.leaseVersion,
      queuedAt: attempt.queuedAt,
      ...(fence !== undefined ? { completingFence: fence } : {}),
      terminalOutcome: { kind: "cancelled", reason: "task cancelled" },
    },
  };
}

// failed | timed_out → queued via an explicit retry. Produces a fresh queued attempt
// bound to EXACTLY the next attempt number and refreshes queue timing; final statuses
// (ready/partial/cancelled) cannot retry.
export function retry(
  task: DurableAgentTask,
  freshAttempt: AgentAttempt,
  input: RetryInput,
): DurableTaskAttempt {
  const status = task.task.status;
  if (status !== "failed" && status !== "timed_out") {
    reject("invalid_transition", `cannot retry task in status '${status}'`, {
      from: status,
      to: "queued",
    });
  }
  if (input.nextAttemptNumber !== task.currentAttemptNumber + 1) {
    reject("invalid_transition", "retry must target exactly the next attempt number", {
      expected: task.currentAttemptNumber + 1,
      received: input.nextAttemptNumber,
    });
  }
  if (freshAttempt.attemptNumber !== input.nextAttemptNumber) {
    reject("corrupt_record", "fresh attempt number does not match the retry input", {
      expected: input.nextAttemptNumber,
      received: freshAttempt.attemptNumber,
    });
  }
  if (freshAttempt.taskId !== task.task.id) {
    reject("corrupt_record", "fresh attempt taskId does not match the task", {
      taskId: task.task.id,
      attemptTaskId: freshAttempt.taskId,
    });
  }
  return {
    task: bumpTask(task, "queued", input.now, {
      currentAttemptNumber: input.nextAttemptNumber,
      queuedAt: input.now,
    }),
    // Build an exact queued shape; ignore any run residue on the supplied domain object.
    attempt: queuedAttempt(freshAttempt, input.now, 0),
  };
}

// Guard: the attempt must hold a lease matching the supplied token AND version.
function requireFencedLease(
  attempt: DurableAgentAttempt,
  leaseToken: string,
  leaseVersion: number,
): AttemptLease {
  const lease = attempt.lease;
  if (lease === undefined) {
    reject("lease_fenced", "attempt holds no lease");
  }
  if (lease.leaseToken !== leaseToken || lease.leaseVersion !== leaseVersion) {
    reject("lease_fenced", "lease token/version does not match the active lease", {
      expectedVersion: lease.leaseVersion,
      receivedVersion: leaseVersion,
    });
  }
  return lease;
}
