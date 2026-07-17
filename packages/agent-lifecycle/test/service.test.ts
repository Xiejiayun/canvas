import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  AgentLifecyclePort,
  AgentProviderPort,
  AgentProviderResult,
  ClaimInput,
  ClaimOutcome,
  CompleteInput,
  DurableTaskAttempt,
  FailInput,
} from "../src/index.js";
import { AgentLifecycleService } from "../src/index.js";
import type { AgentAttempt, AgentTask } from "@societas/agent-contracts";
import type { ID } from "@societas/board-schema";

const NOW = "2026-07-17T00:00:00.000Z" as const;
const LEASE_UNTIL = "2026-07-17T00:05:00.000Z" as const;

function claimedTaskAttempt(): DurableTaskAttempt {
  const task: AgentTask = {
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
    status: "running",
    createdAt: NOW,
  };
  const attempt: AgentAttempt = {
    id: "attempt-1",
    taskId: "task-1",
    attemptNumber: 1,
    providerId: "provider-1",
    modelOrAgentId: "model-1",
    capabilityContractVersion: "v1",
    status: "running",
    inputProjectionHash: "hash-in",
  };
  return {
    task: {
      task,
      status: "running",
      version: 2,
      currentAttemptNumber: 1,
      queuedAt: NOW,
      updatedAt: NOW,
    },
    attempt: {
      attempt,
      status: "running",
      lease: {
        leaseToken: "tok",
        leaseVersion: 1,
        leaseOwner: "worker-a",
        leaseExpiresAt: LEASE_UNTIL,
        heartbeatAt: NOW,
      },
      startedAt: NOW,
    },
  };
}

class RecordingLifecycle implements AgentLifecyclePort {
  readonly completeCalls: Array<{ attemptId: ID; input: CompleteInput; generated: unknown }> = [];
  readonly failCalls: Array<{ attemptId: ID; input: FailInput }> = [];
  order: string[] = [];

  constructor(private readonly outcome: ClaimOutcome) {}

  async claimOrReclaim(_input: ClaimInput): Promise<ClaimOutcome> {
    this.order.push("claim");
    return this.outcome;
  }
  async completeAttempt(
    attemptId: ID,
    input: CompleteInput,
    generated: unknown,
  ): Promise<DurableTaskAttempt> {
    this.order.push("complete");
    this.completeCalls.push({ attemptId, input, generated });
    const base = claimedTaskAttempt();
    const { lease: _c, ...attemptNoLease } = base.attempt;
    return {
      task: { ...base.task, status: "ready" },
      attempt: { ...attemptNoLease, status: "succeeded" },
    };
  }
  async failAttempt(attemptId: ID, input: FailInput): Promise<DurableTaskAttempt> {
    this.order.push("fail");
    this.failCalls.push({ attemptId, input });
    const base = claimedTaskAttempt();
    const { lease: _f, ...attemptNoLease } = base.attempt;
    return {
      task: { ...base.task, status: "failed" },
      attempt: { ...attemptNoLease, status: "failed" },
    };
  }
}

const CLAIM: ClaimInput = {
  owner: "worker-a",
  now: NOW,
  leaseToken: "tok",
  leaseUntil: LEASE_UNTIL,
};

test("runOnce returns { ran: false } when nothing is claimable", async () => {
  const lifecycle = new RecordingLifecycle({ claimed: false });
  const provider: AgentProviderPort = {
    async generate() {
      throw new Error("provider must not run");
    },
  };
  const svc = new AgentLifecycleService(lifecycle, provider);
  const result = await svc.runOnce(CLAIM);
  assert.equal(result.ran, false);
  assert.deepEqual(lifecycle.order, ["claim"]);
});

test("runOnce runs provider AFTER claim and BEFORE complete", async () => {
  const lifecycle = new RecordingLifecycle({
    claimed: true,
    taskAttempt: claimedTaskAttempt(),
  });
  const providerResult: AgentProviderResult = {
    outputManifestHash: "out",
    finalRequestHash: "req",
    completeness: "complete",
    generated: { candidates: 3 },
  };
  const provider: AgentProviderPort = {
    async generate() {
      lifecycle.order.push("provider");
      return providerResult;
    },
  };
  const svc = new AgentLifecycleService(lifecycle, provider);
  const result = await svc.runOnce(CLAIM);

  assert.equal(result.ran, true);
  assert.equal(result.taskAttempt?.task.status, "ready");
  // Provider strictly between claim and complete (outside both transactions).
  assert.deepEqual(lifecycle.order, ["claim", "provider", "complete"]);

  assert.equal(lifecycle.completeCalls.length, 1);
  const call = lifecycle.completeCalls[0];
  assert.equal(call?.attemptId, "attempt-1");
  assert.equal(call?.input.leaseToken, "tok");
  assert.equal(call?.input.leaseVersion, 1);
  assert.equal(call?.input.outputManifestHash, "out");
  assert.deepEqual(call?.generated, { candidates: 3 });
});

test("runOnce fails the attempt when the provider throws", async () => {
  const lifecycle = new RecordingLifecycle({
    claimed: true,
    taskAttempt: claimedTaskAttempt(),
  });
  const provider: AgentProviderPort = {
    async generate() {
      throw new Error("provider exploded");
    },
  };
  const svc = new AgentLifecycleService(lifecycle, provider);
  const result = await svc.runOnce(CLAIM);

  assert.equal(result.ran, true);
  assert.equal(result.taskAttempt?.task.status, "failed");
  assert.deepEqual(lifecycle.order, ["claim", "fail"]);
  assert.equal(lifecycle.completeCalls.length, 0);
  assert.equal(lifecycle.failCalls.length, 1);
  assert.equal(lifecycle.failCalls[0]?.input.outcome.kind, "failed");
  assert.equal(lifecycle.failCalls[0]?.input.outcome.reason, "provider exploded");
});

test("runOnce maps a ProviderTimeoutError to a timed_out outcome", async () => {
  const lifecycle = new RecordingLifecycle({
    claimed: true,
    taskAttempt: claimedTaskAttempt(),
  });
  const provider: AgentProviderPort = {
    async generate() {
      const err = new Error("deadline exceeded");
      err.name = "ProviderTimeoutError";
      throw err;
    },
  };
  const svc = new AgentLifecycleService(lifecycle, provider);
  const result = await svc.runOnce(CLAIM);

  assert.equal(result.taskAttempt?.task.status, "failed");
  assert.equal(lifecycle.failCalls[0]?.input.outcome.kind, "timed_out");
});
