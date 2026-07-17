// Pure closed transition table + constructors for the durable Agent lifecycle.
//
// This module owns NO clock, randomness, or DB access. Every storage-owned value
// (ids, lease tokens, `now`, next attempt number) is injected by the caller. Each
// constructor takes the current durable record plus a command input and returns the
// next durable record, or rejects with a closed lifecycle code. It never mutates its
// inputs.
//
// Durable transitions (task-level + attempt-level move together):
//   create      → queued
//   queued      → running        (claim; fresh lease)
//   running     → running        (reclaim; ONLY when the current lease is expired,
//                                  same attempt, lease version bumped)
//   running     → ready | ready_with_partial_candidates   (complete)
//   running     → failed | timed_out | cancelled          (fail)
//   queued      → cancelled      (cancel)
//   running     → cancelled      (cancel)
//   failed | timed_out → queued  (retry; ONLY to exactly next attempt number)
// Every other edge is rejected as `invalid_transition`.

import type { ISODateTime } from "@societas/board-schema";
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

// Task statuses that are terminal for the *task* (no further transitions).
const TERMINAL_TASK_STATUSES: ReadonlySet<AgentTaskStatus> = new Set([
  "ready",
  "ready_with_partial_candidates",
  "failed",
  "timed_out",
  "cancelled",
]);

// Attempt terminal outcome kind → the task status it drives.
const TERMINAL_KIND_TO_TASK_STATUS = {
  failed: "failed",
  timed_out: "timed_out",
  cancelled: "cancelled",
} as const satisfies Record<AttemptTerminalOutcome["kind"], AgentTaskStatus>;

function isTerminalTaskStatus(status: AgentTaskStatus): boolean {
  return TERMINAL_TASK_STATUSES.has(status);
}

// A lease is expired when its expiry is at or before `now`. Reclaim is only legal
// against an expired lease; an unexpired lease is fenced and its holder still owns
// the attempt.
function isLeaseExpired(lease: AttemptLease, now: ISODateTime): boolean {
  return lease.leaseExpiresAt <= now;
}

function bumpVersion(task: DurableAgentTask, now: ISODateTime): Pick<
  DurableAgentTask,
  "version" | "updatedAt"
> {
  return { version: task.version + 1, updatedAt: now };
}

// Under exactOptionalPropertyTypes, `lease: undefined` is not assignable to an
// optional lease field — the key must be *absent*. This drops the lease key while
// preserving the rest of the durable attempt.
function withoutLease(attempt: DurableAgentAttempt): Omit<DurableAgentAttempt, "lease"> {
  const { lease: _lease, ...rest } = attempt;
  return rest;
}

// create → queued. The initial durable record for a freshly created task/attempt.
export function toQueued(
  taskAttempt: DurableTaskAttempt,
  now: ISODateTime,
): DurableTaskAttempt {
  const { task, attempt } = taskAttempt;
  if (task.status !== "created") {
    reject(
      "invalid_transition",
      `cannot queue task in status '${task.status}'`,
      { from: task.status, to: "queued" },
    );
  }
  return {
    task: { ...task, status: "queued", ...bumpVersion(task, now) },
    attempt: {
      ...attempt,
      status: "queued",
    },
  };
}

// queued → running (fresh claim) OR expired running → running (reclaim, same
// attempt). Both mint a lease; reclaim bumps the lease version so any stale token
// from the previous lease is fenced out.
export function claim(
  taskAttempt: DurableTaskAttempt,
  input: ClaimInput,
): DurableTaskAttempt {
  const { task, attempt } = taskAttempt;

  if (task.status === "queued") {
    if (attempt.lease !== undefined) {
      reject("invalid_transition", "queued attempt must not hold a lease", {
        from: "queued",
      });
    }
    return runningWithLease(taskAttempt, input, 1);
  }

  if (task.status === "running") {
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
    // Reclaim the SAME attempt; never invent a retry attempt here.
    return runningWithLease(taskAttempt, input, lease.leaseVersion + 1);
  }

  reject("invalid_transition", `cannot claim task in status '${task.status}'`, {
    from: task.status,
    to: "running",
  });
}

function runningWithLease(
  taskAttempt: DurableTaskAttempt,
  input: ClaimInput,
  leaseVersion: number,
): DurableTaskAttempt {
  const { task, attempt } = taskAttempt;
  const lease: AttemptLease = {
    leaseToken: input.leaseToken,
    leaseVersion,
    leaseOwner: input.owner,
    leaseExpiresAt: input.leaseUntil,
    heartbeatAt: input.now,
  };
  return {
    task: { ...task, status: "running", ...bumpVersion(task, input.now) },
    attempt: {
      ...attempt,
      status: "running",
      lease,
      startedAt: attempt.startedAt ?? input.now,
    },
  };
}

// Renew the lease deadline for the running attempt. Fenced by lease token + version.
export function heartbeat(
  taskAttempt: DurableTaskAttempt,
  input: HeartbeatInput,
): DurableTaskAttempt {
  const { task, attempt } = taskAttempt;
  if (task.status !== "running") {
    reject(
      "invalid_transition",
      `cannot heartbeat task in status '${task.status}'`,
      { from: task.status },
    );
  }
  const lease = requireFencedLease(attempt, input.leaseToken, input.leaseVersion);
  return {
    task: { ...task, ...bumpVersion(task, input.now) },
    attempt: {
      ...attempt,
      lease: {
        ...lease,
        leaseExpiresAt: input.leaseUntil,
        heartbeatAt: input.now,
      },
    },
  };
}

// running → ready | ready_with_partial_candidates. Completion clears the lease and
// records the finalization hashes; `completeness` picks ready vs partial.
export function complete(
  taskAttempt: DurableTaskAttempt,
  input: CompleteInput,
): DurableTaskAttempt {
  const { task, attempt } = taskAttempt;
  if (task.status !== "running") {
    reject(
      "invalid_transition",
      `cannot complete task in status '${task.status}'`,
      { from: task.status },
    );
  }
  requireFencedLease(attempt, input.leaseToken, input.leaseVersion);

  const taskStatus: AgentTaskStatus =
    input.completeness === "complete" ? "ready" : "ready_with_partial_candidates";

  return {
    task: { ...task, status: taskStatus, ...bumpVersion(task, input.now) },
    attempt: {
      ...withoutLease(attempt),
      status: "succeeded",
      outputManifestHash: input.outputManifestHash,
      finalRequestHash: input.finalRequestHash,
      finishedAt: input.now,
    },
  };
}

// running → failed | timed_out | cancelled. The terminal outcome kind drives both
// the attempt terminal status and the task status.
export function fail(
  taskAttempt: DurableTaskAttempt,
  input: FailInput,
): DurableTaskAttempt {
  const { task, attempt } = taskAttempt;
  if (task.status !== "running") {
    reject("invalid_transition", `cannot fail task in status '${task.status}'`, {
      from: task.status,
    });
  }
  requireFencedLease(attempt, input.leaseToken, input.leaseVersion);

  const taskStatus = TERMINAL_KIND_TO_TASK_STATUS[input.outcome.kind];
  return {
    task: { ...task, status: taskStatus, ...bumpVersion(task, input.now) },
    attempt: {
      ...withoutLease(attempt),
      status: input.outcome.kind,
      terminalOutcome: input.outcome,
      finishedAt: input.now,
    },
  };
}

// queued | running → cancelled. Cancellation is only legal from non-terminal task
// states and always clears any lease.
export function cancel(
  taskAttempt: DurableTaskAttempt,
  input: CancelInput,
): DurableTaskAttempt {
  const { task, attempt } = taskAttempt;
  if (task.status !== "queued" && task.status !== "running") {
    reject(
      "invalid_transition",
      `cannot cancel task in status '${task.status}'`,
      { from: task.status, to: "cancelled" },
    );
  }
  return {
    task: { ...task, status: "cancelled", ...bumpVersion(task, input.now) },
    attempt: {
      ...withoutLease(attempt),
      status: "cancelled",
      terminalOutcome: { kind: "cancelled", reason: "task cancelled" },
      finishedAt: input.now,
    },
  };
}

// failed | timed_out → queued via an explicit retry. Produces a fresh queued attempt
// bound to EXACTLY the next attempt number; ready/partial/cancelled are terminal and
// cannot retry.
export function retry(
  task: DurableAgentTask,
  freshAttempt: DurableAgentAttempt,
  input: RetryInput,
): DurableTaskAttempt {
  if (task.status !== "failed" && task.status !== "timed_out") {
    reject(
      "invalid_transition",
      `cannot retry task in status '${task.status}'`,
      { from: task.status, to: "queued" },
    );
  }
  if (input.nextAttemptNumber !== task.currentAttemptNumber + 1) {
    reject(
      "invalid_transition",
      "retry must target exactly the next attempt number",
      {
        expected: task.currentAttemptNumber + 1,
        received: input.nextAttemptNumber,
      },
    );
  }
  if (freshAttempt.attempt.attemptNumber !== input.nextAttemptNumber) {
    reject(
      "corrupt_record",
      "fresh attempt number does not match the retry input",
      {
        expected: input.nextAttemptNumber,
        received: freshAttempt.attempt.attemptNumber,
      },
    );
  }
  return {
    task: {
      ...task,
      status: "queued",
      currentAttemptNumber: input.nextAttemptNumber,
      ...bumpVersion(task, input.now),
    },
    attempt: {
      ...withoutLease(freshAttempt),
      status: "queued",
    },
  };
}

// Guard: the attempt must hold a lease matching the supplied token AND version.
// A mismatched token/version means a newer lease has fenced this caller out.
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

export { isTerminalTaskStatus };
