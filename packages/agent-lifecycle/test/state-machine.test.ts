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
  isFinalTaskStatus,
  isRetryableTerminalTaskStatus,
  retry,
  toQueued,
} from "../src/index.js";
import type { AgentAttempt, AgentTask } from "@societas/agent-contracts";
import { validateAgentAttempt } from "@societas/agent-contracts";

const T0 = "2026-07-17T00:00:00.000Z" as const;
const THALF = "2026-07-17T00:00:30.000Z" as const;
const T1 = "2026-07-17T00:01:00.000Z" as const;
const T2 = "2026-07-17T00:02:00.000Z" as const;
const LEASE_UNTIL = "2026-07-17T00:05:00.000Z" as const;
// Same instant as LEASE_UNTIL but expressed with an offset — lexical comparison would
// mis-order it against the Z-form; instant comparison must treat them equal.
const LEASE_UNTIL_OFFSET = "2026-07-17T02:05:00.000+02:00" as const;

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
  extra: Partial<AgentAttempt> = {},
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
    ...extra,
  };
}

function durableTask(
  status: AgentTask["status"],
  overrides: Partial<DurableAgentTask> = {},
): DurableAgentTask {
  return {
    task: baseTask(status),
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
    attempt: baseAttempt(1, status, overrides.attempt),
    leaseVersion: 0,
    queuedAt: T0,
    ...overrides,
  };
}

function queuedPair(): DurableTaskAttempt {
  return { task: durableTask("queued"), attempt: durableAttempt("queued") };
}

function runningPair(leaseOverrides: Partial<DurableAgentAttempt["lease"]> = {}): DurableTaskAttempt {
  return {
    task: durableTask("running"),
    attempt: durableAttempt("running", {
      attempt: baseAttempt(1, "running", { startedAt: T0 }),
      leaseVersion: 1,
      lease: {
        leaseToken: "tok",
        leaseVersion: 1,
        leaseOwner: "worker-a",
        leaseExpiresAt: LEASE_UNTIL,
        heartbeatAt: T0,
        ...leaseOverrides,
      },
    }),
  };
}

function readyPair(): DurableTaskAttempt {
  return {
    task: durableTask("ready", { updatedAt: T2 }),
    attempt: durableAttempt("succeeded", {
      attempt: baseAttempt(1, "succeeded", {
        startedAt: T0,
        finishedAt: T2,
        outputManifestHash: "out",
      }),
      leaseVersion: 1,
      completingFence: { leaseToken: "tok", leaseVersion: 1 },
      finalRequestHash: "req",
    }),
  };
}

function expectReject(fn: () => unknown, code: string): void {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof AgentLifecycleRejected);
    assert.equal(err.rejection.code, code, `expected ${code}, got ${err.rejection.code}`);
    return true;
  });
}

test("create → queued: nested authority + leaseVersion 0 + queuedAt set", () => {
  const created = { task: durableTask("created"), attempt: durableAttempt("queued") };
  const next = toQueued(created, T1);
  assert.equal(next.task.task.status, "queued");
  assert.equal(next.task.version, 2);
  assert.equal(next.task.queuedAt, T1);
  assert.equal(next.attempt.attempt.status, "queued");
  assert.equal(next.attempt.leaseVersion, 0);
  assert.equal(next.attempt.queuedAt, T1);
  assert.equal(next.attempt.lease, undefined);
});

test("toQueued rejects a non-created task", () => {
  expectReject(() => toQueued(queuedPair(), T1), "invalid_transition");
});

test("queued → running: nested status running, lease v1, coherent", () => {
  const next = claim(queuedPair(), {
    owner: "worker-a",
    now: T1,
    leaseToken: "lease-1",
    leaseUntil: LEASE_UNTIL,
  });
  assert.equal(next.task.task.status, "running");
  assert.equal(next.attempt.attempt.status, "running");
  assert.ok(next.attempt.lease);
  assert.equal(next.attempt.lease.leaseVersion, 1);
  assert.equal(next.attempt.leaseVersion, 1);
  assert.equal(next.attempt.attempt.startedAt, T1);
});

test("claim rejects leaseUntil not after now", () => {
  expectReject(
    () => claim(queuedPair(), { owner: "w", now: T1, leaseToken: "l", leaseUntil: T1 }),
    "invalid_transition",
  );
});

test("expired running → running reclaims SAME attempt, bumps lease version", () => {
  const expired = runningPair({ leaseExpiresAt: THALF }); // startedAt/heartbeat T0, expired by T1
  const next = claim(expired, {
    owner: "worker-b",
    now: T1,
    leaseToken: "new-token",
    leaseUntil: LEASE_UNTIL,
  });
  assert.equal(next.attempt.attempt.attemptNumber, 1);
  assert.ok(next.attempt.lease);
  assert.equal(next.attempt.lease.leaseVersion, 2);
  assert.equal(next.attempt.leaseVersion, 2);
  assert.equal(next.attempt.attempt.startedAt, T0); // preserved
});

test("reclaim rejects an active lease (offset-form expiry treated as future)", () => {
  const active = runningPair({ leaseExpiresAt: LEASE_UNTIL_OFFSET });
  expectReject(
    () => claim(active, { owner: "w", now: T1, leaseToken: "n", leaseUntil: LEASE_UNTIL }),
    "lease_active",
  );
});

test("coherence: queued task paired with succeeded attempt cannot be claimed", () => {
  const incoherent: DurableTaskAttempt = {
    task: durableTask("queued"),
    attempt: durableAttempt("succeeded"),
  };
  expectReject(
    () => claim(incoherent, { owner: "w", now: T1, leaseToken: "l", leaseUntil: LEASE_UNTIL }),
    "corrupt_record",
  );
});

test("coherence: running task with non-running attempt cannot complete", () => {
  const incoherent: DurableTaskAttempt = {
    task: durableTask("running"),
    attempt: durableAttempt("queued"), // no lease, wrong status
  };
  expectReject(
    () =>
      complete(incoherent, {
        leaseToken: "tok",
        leaseVersion: 1,
        now: T2,
        outputManifestHash: "o",
        finalRequestHash: "r",
        completeness: "complete",
      }),
    "corrupt_record",
  );
});

test("coherence: attemptNumber must match currentAttemptNumber", () => {
  const incoherent: DurableTaskAttempt = {
    task: durableTask("queued", { currentAttemptNumber: 2 }),
    attempt: durableAttempt("queued"), // attemptNumber 1
  };
  expectReject(
    () => claim(incoherent, { owner: "w", now: T1, leaseToken: "l", leaseUntil: LEASE_UNTIL }),
    "corrupt_record",
  );
});

test("complete (complete) → ready; clears live lease, preserves fence + hash", () => {
  const next = complete(runningPair(), {
    leaseToken: "tok",
    leaseVersion: 1,
    now: T2,
    outputManifestHash: "out-hash",
    finalRequestHash: "req-hash",
    completeness: "complete",
  });
  assert.equal(next.task.task.status, "ready");
  assert.equal(next.attempt.attempt.status, "succeeded");
  assert.equal(next.attempt.lease, undefined); // live lease cleared
  assert.deepEqual(next.attempt.completingFence, { leaseToken: "tok", leaseVersion: 1 });
  assert.equal(next.attempt.finalRequestHash, "req-hash");
  assert.equal(next.attempt.leaseVersion, 1); // preserved
  assert.equal(next.attempt.attempt.outputManifestHash, "out-hash");
  assert.equal(next.attempt.attempt.finishedAt, T2);
});

test("complete (partial) → ready_with_partial_candidates", () => {
  const next = complete(runningPair(), {
    leaseToken: "tok",
    leaseVersion: 1,
    now: T2,
    outputManifestHash: "o",
    finalRequestHash: "r",
    completeness: "partial",
  });
  assert.equal(next.task.task.status, "ready_with_partial_candidates");
});

test("complete rejects a fenced (stale-version) lease", () => {
  expectReject(
    () =>
      complete(runningPair(), {
        leaseToken: "tok",
        leaseVersion: 0,
        now: T2,
        outputManifestHash: "o",
        finalRequestHash: "r",
        completeness: "complete",
      }),
    "lease_fenced",
  );
});

test("complete rejects finish time predating start", () => {
  const late = runningPair();
  // startedAt is T0; now T-1 minute would predate it.
  expectReject(
    () =>
      complete(late, {
        leaseToken: "tok",
        leaseVersion: 1,
        now: "2026-07-16T23:59:00.000Z",
        outputManifestHash: "o",
        finalRequestHash: "r",
        completeness: "complete",
      }),
    "invalid_transition",
  );
});

test("fail → failed preserves fence + terminal outcome; clears live lease", () => {
  const next = fail(runningPair(), {
    leaseToken: "tok",
    leaseVersion: 1,
    now: T2,
    outcome: { kind: "failed", reason: "boom" },
  });
  assert.equal(next.task.task.status, "failed");
  assert.equal(next.attempt.attempt.status, "failed");
  assert.equal(next.attempt.lease, undefined);
  assert.deepEqual(next.attempt.completingFence, { leaseToken: "tok", leaseVersion: 1 });
  assert.deepEqual(next.attempt.terminalOutcome, { kind: "failed", reason: "boom" });
});

test("fail with timed_out drives the task to timed_out", () => {
  const next = fail(runningPair(), {
    leaseToken: "tok",
    leaseVersion: 1,
    now: T2,
    outcome: { kind: "timed_out", reason: "slow" },
  });
  assert.equal(next.task.task.status, "timed_out");
  assert.equal(next.attempt.attempt.status, "timed_out");
});

test("heartbeat extends the lease and rejects backward now", () => {
  const next = heartbeat(runningPair(), {
    leaseToken: "tok",
    leaseVersion: 1,
    now: T2,
    leaseUntil: "2026-07-17T00:10:00.000Z",
  });
  assert.ok(next.attempt.lease);
  assert.equal(next.attempt.lease.leaseExpiresAt, "2026-07-17T00:10:00.000Z");
  assert.equal(next.attempt.lease.heartbeatAt, T2);

  const backward = runningPair({ heartbeatAt: T2 });
  expectReject(
    () =>
      heartbeat(backward, {
        leaseToken: "tok",
        leaseVersion: 1,
        now: T1, // predates last heartbeat T2
        leaseUntil: LEASE_UNTIL,
      }),
    "invalid_transition",
  );
});

test("cancel queued → cancelled", () => {
  const next = cancel(queuedPair(), { now: T1 });
  assert.equal(next.task.task.status, "cancelled");
  assert.equal(next.attempt.attempt.status, "cancelled");
  assert.equal(next.attempt.lease, undefined);
});

test("cancel running → cancelled clears the lease and records the fence", () => {
  const next = cancel(runningPair(), { now: T2 });
  assert.equal(next.task.task.status, "cancelled");
  assert.equal(next.attempt.lease, undefined);
  assert.deepEqual(next.attempt.completingFence, { leaseToken: "tok", leaseVersion: 1 });
});

test("cancel rejects a final task", () => {
  expectReject(() => cancel(readyPair(), { now: T2 }), "invalid_transition");
});

test("retry failed → queued: exact next attempt, fresh queuedAt, leaseVersion 0", () => {
  const failedTask = durableTask("failed", { currentAttemptNumber: 1 });
  const fresh = baseAttempt(2, "queued");
  const next = retry(failedTask, fresh, { now: T2, nextAttemptNumber: 2 });
  assert.equal(next.task.task.status, "queued");
  assert.equal(next.task.currentAttemptNumber, 2);
  assert.equal(next.task.queuedAt, T2);
  assert.equal(next.attempt.attempt.attemptNumber, 2);
  assert.equal(next.attempt.attempt.status, "queued");
  assert.equal(next.attempt.leaseVersion, 0);
  assert.equal(next.attempt.queuedAt, T2);
});

test("retry strips illegal residue from a contaminated fresh attempt", () => {
  const failedTask = durableTask("failed", { currentAttemptNumber: 1 });
  const contaminated = baseAttempt(2, "queued", {
    startedAt: T0,
    finishedAt: T1,
    outputManifestHash: "stale",
  });
  const next = retry(failedTask, contaminated, { now: T2, nextAttemptNumber: 2 });
  assert.equal(next.attempt.attempt.startedAt, undefined);
  assert.equal(next.attempt.attempt.finishedAt, undefined);
  assert.equal(next.attempt.attempt.outputManifestHash, undefined);
});

test("retry rejects a skipped attempt number", () => {
  const failedTask = durableTask("timed_out", { currentAttemptNumber: 1 });
  expectReject(
    () => retry(failedTask, baseAttempt(3, "queued"), { now: T2, nextAttemptNumber: 3 }),
    "invalid_transition",
  );
});

test("retry rejects a final (ready) task", () => {
  const readyTask = durableTask("ready", { currentAttemptNumber: 1 });
  expectReject(
    () => retry(readyTask, baseAttempt(2, "queued"), { now: T2, nextAttemptNumber: 2 }),
    "invalid_transition",
  );
});

test("retry rejects a fresh attempt number disagreeing with input", () => {
  const failedTask = durableTask("failed", { currentAttemptNumber: 1 });
  expectReject(
    () => retry(failedTask, baseAttempt(5, "queued"), { now: T2, nextAttemptNumber: 2 }),
    "corrupt_record",
  );
});

test("terminal helpers split final vs retryable semantics", () => {
  assert.equal(isFinalTaskStatus("ready"), true);
  assert.equal(isFinalTaskStatus("cancelled"), true);
  assert.equal(isFinalTaskStatus("failed"), false);
  assert.equal(isRetryableTerminalTaskStatus("failed"), true);
  assert.equal(isRetryableTerminalTaskStatus("timed_out"), true);
  assert.equal(isRetryableTerminalTaskStatus("ready"), false);
});

// ---------------------------------------------------------------------------
// Shape-corruption guards: illegal residue / missing required fields per status.
// ---------------------------------------------------------------------------

test("corrupt: queued attempt carrying startedAt residue cannot be claimed", () => {
  const corrupt: DurableTaskAttempt = {
    task: durableTask("queued"),
    attempt: durableAttempt("queued", { attempt: baseAttempt(1, "queued", { startedAt: T0 }) }),
  };
  expectReject(
    () => claim(corrupt, { owner: "w", now: T1, leaseToken: "l", leaseUntil: LEASE_UNTIL }),
    "corrupt_record",
  );
});

test("corrupt: queued attempt with nonzero leaseVersion cannot be claimed", () => {
  const corrupt: DurableTaskAttempt = {
    task: durableTask("queued"),
    attempt: durableAttempt("queued", { leaseVersion: 5 }),
  };
  expectReject(
    () => claim(corrupt, { owner: "w", now: T1, leaseToken: "l", leaseUntil: LEASE_UNTIL }),
    "corrupt_record",
  );
});

test("corrupt: running attempt carrying terminal residue cannot heartbeat", () => {
  const corrupt: DurableTaskAttempt = {
    task: durableTask("running"),
    attempt: durableAttempt("running", {
      attempt: baseAttempt(1, "running", { startedAt: T0, finishedAt: T2 }),
      leaseVersion: 1,
      terminalOutcome: { kind: "failed", reason: "stale" },
      lease: {
        leaseToken: "tok",
        leaseVersion: 1,
        leaseOwner: "worker-a",
        leaseExpiresAt: LEASE_UNTIL,
        heartbeatAt: T0,
      },
    }),
  };
  expectReject(
    () =>
      heartbeat(corrupt, {
        leaseToken: "tok",
        leaseVersion: 1,
        now: T2,
        leaseUntil: "2026-07-17T00:10:00.000Z",
      }),
    "corrupt_record",
  );
});

test("corrupt: ready attempt missing completingFence cannot cancel/transition", () => {
  const corrupt: DurableTaskAttempt = {
    task: durableTask("ready", { updatedAt: T2 }),
    attempt: durableAttempt("succeeded", {
      attempt: baseAttempt(1, "succeeded", {
        startedAt: T0,
        finishedAt: T2,
        outputManifestHash: "out",
      }),
      leaseVersion: 1,
      finalRequestHash: "req",
      // completingFence intentionally absent
    }),
  };
  expectReject(() => cancel(corrupt, { now: T2 }), "corrupt_record");
});

test("corrupt: fence version diverging from preserved leaseVersion is rejected", () => {
  const corrupt: DurableTaskAttempt = {
    task: durableTask("failed", { updatedAt: T2 }),
    attempt: durableAttempt("failed", {
      attempt: baseAttempt(1, "failed", { startedAt: T0, finishedAt: T2 }),
      leaseVersion: 1,
      completingFence: { leaseToken: "tok", leaseVersion: 9 }, // != leaseVersion 1
      terminalOutcome: { kind: "failed", reason: "boom" },
    }),
  };
  // cancel runs assertCoherent, which enforces fence.leaseVersion == attempt.leaseVersion.
  expectReject(() => cancel(corrupt, { now: T2 }), "corrupt_record");
});

test("corrupt: attempt queuedAt diverging from task queuedAt is rejected", () => {
  const corrupt: DurableTaskAttempt = {
    task: durableTask("queued"),
    attempt: durableAttempt("queued", { queuedAt: T1 }), // task.queuedAt is T0
  };
  expectReject(
    () => claim(corrupt, { owner: "w", now: T1, leaseToken: "l", leaseUntil: LEASE_UNTIL }),
    "corrupt_record",
  );
});

test("corrupt: lease heartbeatAt not before leaseExpiresAt is rejected", () => {
  const corrupt = runningPair({ heartbeatAt: LEASE_UNTIL }); // heartbeat == expiry
  expectReject(
    () =>
      heartbeat(corrupt, {
        leaseToken: "tok",
        leaseVersion: 1,
        now: T2,
        leaseUntil: "2026-07-17T00:10:00.000Z",
      }),
    "corrupt_record",
  );
});

// ---------------------------------------------------------------------------
// Temporal-regression guards: `now` may never predate durable state.
// ---------------------------------------------------------------------------

test("time-regression: claim rejects now predating task.updatedAt", () => {
  const late = { task: durableTask("queued", { updatedAt: T2 }), attempt: durableAttempt("queued") };
  expectReject(
    () => claim(late, { owner: "w", now: T1, leaseToken: "l", leaseUntil: LEASE_UNTIL }),
    "invalid_transition",
  );
});

test("time-regression: complete rejects finish predating latest heartbeat, not just startedAt", () => {
  // startedAt T0, heartbeat T2 → completing at T1 (after start, before heartbeat) must reject.
  const beat = runningPair({ heartbeatAt: T2 });
  expectReject(
    () =>
      complete(beat, {
        leaseToken: "tok",
        leaseVersion: 1,
        now: T1,
        outputManifestHash: "o",
        finalRequestHash: "r",
        completeness: "complete",
      }),
    "invalid_transition",
  );
});

test("time-regression: cancel rejects now predating latest heartbeat", () => {
  const beat = runningPair({ heartbeatAt: T2 });
  expectReject(() => cancel(beat, { now: T1 }), "invalid_transition");
});

test("time-regression: retry rejects now predating the current queuedAt", () => {
  const failedTask = durableTask("failed", { currentAttemptNumber: 1, queuedAt: T2, updatedAt: T2 });
  expectReject(
    () => retry(failedTask, baseAttempt(2, "queued"), { now: T1, nextAttemptNumber: 2 }),
    "invalid_transition",
  );
});

test("queued-cancel records finishedAt + outcome, no startedAt/fence, re-validates coherent", () => {
  const next = cancel(queuedPair(), { now: T1 });
  assert.equal(next.task.task.status, "cancelled");
  assert.equal(next.attempt.attempt.startedAt, undefined);
  assert.equal(next.attempt.attempt.finishedAt, T1); // terminal validator requires finishedAt
  assert.equal(next.attempt.completingFence, undefined);
  assert.deepEqual(next.attempt.terminalOutcome, { kind: "cancelled", reason: "task cancelled" });
  // Validator-backed: the produced domain attempt satisfies the closed AgentAttempt
  // validator (which requires finishedAt for terminal statuses).
  validateAgentAttempt(next.attempt.attempt);
  // The cancelled record must itself be coherent (re-read safe): cancel() of a final task
  // rejects with invalid_transition (coherence passed), never corrupt_record.
  expectReject(() => cancel(next, { now: T2 }), "invalid_transition");
});

test("running-cancel carries start/finish + fence together and re-validates coherent", () => {
  const next = cancel(runningPair(), { now: T2 });
  assert.equal(next.attempt.attempt.startedAt, T0);
  assert.equal(next.attempt.attempt.finishedAt, T2);
  assert.deepEqual(next.attempt.completingFence, { leaseToken: "tok", leaseVersion: 1 });
  validateAgentAttempt(next.attempt.attempt);
  expectReject(() => cancel(next, { now: T2 }), "invalid_transition");
});

test("corrupt: created attempt carrying terminal residue is rejected", () => {
  const corrupt: DurableTaskAttempt = {
    task: durableTask("created"),
    attempt: durableAttempt("queued", {
      terminalOutcome: { kind: "failed", reason: "stale" },
    }),
  };
  expectReject(() => toQueued(corrupt, T1), "corrupt_record");
});

test("corrupt: created attempt with nonzero leaseVersion is rejected", () => {
  const corrupt: DurableTaskAttempt = {
    task: durableTask("created"),
    attempt: durableAttempt("queued", { leaseVersion: 3 }),
  };
  expectReject(() => toQueued(corrupt, T1), "corrupt_record");
});

test("corrupt: created task paired with a running attempt is rejected", () => {
  const corrupt: DurableTaskAttempt = {
    task: durableTask("created"),
    attempt: durableAttempt("queued", {
      attempt: baseAttempt(1, "running", { startedAt: T0 }),
    }),
  };
  expectReject(() => toQueued(corrupt, T1), "corrupt_record");
});

test("corrupt: planning is fail-closed rejected as unsupported input", () => {
  const corrupt: DurableTaskAttempt = {
    task: durableTask("planning"),
    attempt: durableAttempt("queued"),
  };
  expectReject(() => toQueued(corrupt, T1), "corrupt_record");
});

test("corrupt: created task not on its initial attempt is rejected", () => {
  const corrupt: DurableTaskAttempt = {
    task: durableTask("created", { currentAttemptNumber: 5 }),
    attempt: durableAttempt("queued", { attempt: baseAttempt(5, "queued") }),
  };
  expectReject(() => toQueued(corrupt, T1), "corrupt_record");
});
