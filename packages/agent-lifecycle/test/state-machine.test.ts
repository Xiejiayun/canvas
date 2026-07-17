import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  DurableAgentAttempt,
  DurableAgentTask,
  DurableTaskAttempt,
} from "../src/index.js";
import {
  AgentLifecycleRejected,
  cancel,
  claim,
  complete,
  fail,
  heartbeat,
  retry,
  toQueued,
} from "../src/index.js";
import type { AgentAttempt, AgentTask } from "@societas/agent-contracts";

const T0 = "2026-07-17T00:00:00.000Z" as const;
const T1 = "2026-07-17T00:01:00.000Z" as const;
const T2 = "2026-07-17T00:02:00.000Z" as const;
const LEASE_UNTIL = "2026-07-17T00:05:00.000Z" as const;

function baseTask(status: AgentTask["status"]): AgentTask {
  return {
    id: "task-1",
    projectId: "proj-1",
    boardId: "board-1",
    actorId: "actor-1",
    capability: "cap.generate",
    structuredIntent: {},
    selectionProjection: {
      selectedElementIds: [],
      pinnedContextRevisionId: "ctx-1",
      allowedOperationTypes: [],
    },
    contextRevisionId: "ctx-1",
    baseBoardRevision: 1,
    visibility: "private",
    status,
    createdAt: T0,
  };
}

function baseAttempt(
  attemptNumber: number,
  status: AgentAttempt["status"],
): AgentAttempt {
  return {
    id: `attempt-${attemptNumber}`,
    taskId: "task-1",
    attemptNumber,
    providerId: "provider-1",
    modelOrAgentId: "model-1",
    capabilityContractVersion: "v1",
    status,
    inputProjectionHash: "hash-in",
  };
}

function durableTask(
  status: AgentTask["status"],
  overrides: Partial<DurableAgentTask> = {},
): DurableAgentTask {
  return {
    task: baseTask(status),
    status,
    version: 1,
    currentAttemptNumber: 1,
    queuedAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

function durableAttempt(
  status: AgentAttempt["status"],
  overrides: Partial<DurableAgentAttempt> = {},
): DurableAgentAttempt {
  return {
    attempt: baseAttempt(1, status),
    status,
    ...overrides,
  };
}

function pair(
  taskStatus: AgentTask["status"],
  attemptStatus: AgentAttempt["status"],
  overrides: {
    task?: Partial<DurableAgentTask>;
    attempt?: Partial<DurableAgentAttempt>;
  } = {},
): DurableTaskAttempt {
  return {
    task: durableTask(taskStatus, overrides.task),
    attempt: durableAttempt(attemptStatus, overrides.attempt),
  };
}

function expectReject(fn: () => unknown, code: string): void {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof AgentLifecycleRejected);
    assert.equal(err.rejection.code, code);
    return true;
  });
}

test("create → queued bumps version and queues the attempt", () => {
  const next = toQueued(pair("created", "queued"), T1);
  assert.equal(next.task.status, "queued");
  assert.equal(next.task.version, 2);
  assert.equal(next.task.updatedAt, T1);
  assert.equal(next.attempt.status, "queued");
});

test("toQueued rejects a non-created task", () => {
  expectReject(() => toQueued(pair("queued", "queued"), T1), "invalid_transition");
});

test("queued → running mints a fresh lease at version 1", () => {
  const next = claim(pair("queued", "queued"), {
    owner: "worker-a",
    now: T1,
    leaseToken: "lease-1",
    leaseUntil: LEASE_UNTIL,
  });
  assert.equal(next.task.status, "running");
  assert.equal(next.attempt.status, "running");
  assert.ok(next.attempt.lease);
  assert.equal(next.attempt.lease.leaseVersion, 1);
  assert.equal(next.attempt.lease.leaseOwner, "worker-a");
  assert.equal(next.attempt.startedAt, T1);
});

test("claim rejects a queued attempt that already holds a lease as corrupt", () => {
  expectReject(
    () =>
      claim(
        pair("queued", "queued", {
          attempt: {
            lease: {
              leaseToken: "stale",
              leaseVersion: 3,
              leaseOwner: "old",
              leaseExpiresAt: T0,
              heartbeatAt: T0,
            },
          },
        }),
        { owner: "w", now: T1, leaseToken: "l", leaseUntil: LEASE_UNTIL },
      ),
    "invalid_transition",
  );
});

test("expired running → running reclaims SAME attempt with bumped lease version", () => {
  const expired = pair("running", "running", {
    attempt: {
      lease: {
        leaseToken: "old-token",
        leaseVersion: 2,
        leaseOwner: "worker-a",
        leaseExpiresAt: T0, // already expired at T1
        heartbeatAt: T0,
      },
      startedAt: T0,
    },
  });
  const next = claim(expired, {
    owner: "worker-b",
    now: T1,
    leaseToken: "new-token",
    leaseUntil: LEASE_UNTIL,
  });
  assert.equal(next.task.status, "running");
  assert.equal(next.attempt.attempt.attemptNumber, 1); // same attempt
  assert.ok(next.attempt.lease);
  assert.equal(next.attempt.lease.leaseVersion, 3);
  assert.equal(next.attempt.lease.leaseToken, "new-token");
  assert.equal(next.attempt.startedAt, T0); // preserved
});

test("reclaim rejects when the lease is still active", () => {
  const active = pair("running", "running", {
    attempt: {
      lease: {
        leaseToken: "tok",
        leaseVersion: 1,
        leaseOwner: "worker-a",
        leaseExpiresAt: LEASE_UNTIL, // not expired at T1
        heartbeatAt: T0,
      },
    },
  });
  expectReject(
    () =>
      claim(active, {
        owner: "worker-b",
        now: T1,
        leaseToken: "new",
        leaseUntil: LEASE_UNTIL,
      }),
    "lease_active",
  );
});

test("reclaim rejects a running attempt missing its lease as corrupt", () => {
  expectReject(
    () =>
      claim(pair("running", "running"), {
        owner: "w",
        now: T1,
        leaseToken: "l",
        leaseUntil: LEASE_UNTIL,
      }),
    "corrupt_record",
  );
});

function runningWithLease(): DurableTaskAttempt {
  return pair("running", "running", {
    attempt: {
      lease: {
        leaseToken: "tok",
        leaseVersion: 1,
        leaseOwner: "worker-a",
        leaseExpiresAt: LEASE_UNTIL,
        heartbeatAt: T0,
      },
      startedAt: T0,
    },
  });
}

test("complete (complete) → ready and clears the lease", () => {
  const next = complete(runningWithLease(), {
    leaseToken: "tok",
    leaseVersion: 1,
    now: T2,
    outputManifestHash: "out-hash",
    finalRequestHash: "req-hash",
    completeness: "complete",
  });
  assert.equal(next.task.status, "ready");
  assert.equal(next.attempt.status, "succeeded");
  assert.equal(next.attempt.lease, undefined);
  assert.equal(next.attempt.outputManifestHash, "out-hash");
  assert.equal(next.attempt.finishedAt, T2);
});

test("complete (partial) → ready_with_partial_candidates", () => {
  const next = complete(runningWithLease(), {
    leaseToken: "tok",
    leaseVersion: 1,
    now: T2,
    outputManifestHash: "out",
    finalRequestHash: "req",
    completeness: "partial",
  });
  assert.equal(next.task.status, "ready_with_partial_candidates");
});

test("complete rejects a fenced (stale-version) lease", () => {
  expectReject(
    () =>
      complete(runningWithLease(), {
        leaseToken: "tok",
        leaseVersion: 0, // stale
        now: T2,
        outputManifestHash: "out",
        finalRequestHash: "req",
        completeness: "complete",
      }),
    "lease_fenced",
  );
});

test("fail → failed carries the terminal outcome and clears the lease", () => {
  const next = fail(runningWithLease(), {
    leaseToken: "tok",
    leaseVersion: 1,
    now: T2,
    outcome: { kind: "failed", reason: "boom" },
  });
  assert.equal(next.task.status, "failed");
  assert.equal(next.attempt.status, "failed");
  assert.equal(next.attempt.lease, undefined);
  assert.deepEqual(next.attempt.terminalOutcome, {
    kind: "failed",
    reason: "boom",
  });
});

test("fail with timed_out drives the task to timed_out", () => {
  const next = fail(runningWithLease(), {
    leaseToken: "tok",
    leaseVersion: 1,
    now: T2,
    outcome: { kind: "timed_out", reason: "slow" },
  });
  assert.equal(next.task.status, "timed_out");
  assert.equal(next.attempt.status, "timed_out");
});

test("heartbeat extends the lease deadline and updates heartbeatAt", () => {
  const next = heartbeat(runningWithLease(), {
    leaseToken: "tok",
    leaseVersion: 1,
    now: T2,
    leaseUntil: "2026-07-17T00:10:00.000Z",
  });
  assert.ok(next.attempt.lease);
  assert.equal(next.attempt.lease.leaseExpiresAt, "2026-07-17T00:10:00.000Z");
  assert.equal(next.attempt.lease.heartbeatAt, T2);
});

test("cancel queued → cancelled", () => {
  const next = cancel(pair("queued", "queued"), { now: T1 });
  assert.equal(next.task.status, "cancelled");
  assert.equal(next.attempt.status, "cancelled");
});

test("cancel running → cancelled clears the lease", () => {
  const next = cancel(runningWithLease(), { now: T2 });
  assert.equal(next.task.status, "cancelled");
  assert.equal(next.attempt.lease, undefined);
});

test("cancel rejects a terminal task", () => {
  expectReject(() => cancel(pair("ready", "succeeded"), { now: T1 }), "invalid_transition");
});

test("retry failed → queued binds exactly the next attempt number", () => {
  const failedTask = durableTask("failed", { currentAttemptNumber: 1 });
  const fresh = durableAttempt("queued", { attempt: baseAttempt(2, "queued") });
  const next = retry(failedTask, fresh, { now: T2, nextAttemptNumber: 2 });
  assert.equal(next.task.status, "queued");
  assert.equal(next.task.currentAttemptNumber, 2);
  assert.equal(next.attempt.attempt.attemptNumber, 2);
  assert.equal(next.attempt.status, "queued");
});

test("retry rejects a next attempt number that skips ahead", () => {
  const failedTask = durableTask("timed_out", { currentAttemptNumber: 1 });
  const fresh = durableAttempt("queued", { attempt: baseAttempt(3, "queued") });
  expectReject(
    () => retry(failedTask, fresh, { now: T2, nextAttemptNumber: 3 }),
    "invalid_transition",
  );
});

test("retry rejects a non-retryable (ready) task", () => {
  const readyTask = durableTask("ready", { currentAttemptNumber: 1 });
  const fresh = durableAttempt("queued", { attempt: baseAttempt(2, "queued") });
  expectReject(
    () => retry(readyTask, fresh, { now: T2, nextAttemptNumber: 2 }),
    "invalid_transition",
  );
});

test("retry rejects when fresh attempt number disagrees with the input", () => {
  const failedTask = durableTask("failed", { currentAttemptNumber: 1 });
  const mismatched = durableAttempt("queued", { attempt: baseAttempt(5, "queued") });
  expectReject(
    () => retry(failedTask, mismatched, { now: T2, nextAttemptNumber: 2 }),
    "corrupt_record",
  );
});
