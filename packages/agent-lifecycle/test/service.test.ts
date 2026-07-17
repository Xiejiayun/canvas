import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  AgentLifecyclePort,
  AgentLifecycleServiceDeps,
  AgentProviderPort,
  AgentProviderResult,
  ClaimInput,
  ClaimOutcome,
  ClaimedAttempt,
  CompleteInput,
  DurableTaskAttempt,
  FailInput,
  ProviderSupervisor,
} from "../src/index.js";
import { AgentLifecycleService } from "../src/index.js";
import type { AgentAttempt, AgentTask } from "@societas/agent-contracts";
import type { ID } from "@societas/board-schema";

const CLAIM_NOW = "2026-07-17T00:00:00.000Z" as const;
const FINALIZE_NOW = "2026-07-17T00:03:00.000Z" as const;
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
    createdAt: CLAIM_NOW,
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
    startedAt: CLAIM_NOW,
  };
  return {
    task: { task, version: 2, currentAttemptNumber: 1, queuedAt: CLAIM_NOW, updatedAt: CLAIM_NOW },
    attempt: {
      attempt,
      leaseVersion: 1,
      queuedAt: CLAIM_NOW,
      lease: {
        leaseToken: "tok",
        leaseVersion: 1,
        leaseOwner: "worker-a",
        leaseExpiresAt: LEASE_UNTIL,
        heartbeatAt: CLAIM_NOW,
      },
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
    return {
      task: { ...base.task, task: { ...base.task.task, status: "ready" } },
      attempt: {
        attempt: { ...base.attempt.attempt, status: "succeeded" },
        leaseVersion: base.attempt.leaseVersion,
        queuedAt: base.attempt.queuedAt,
      },
    };
  }
  async failAttempt(attemptId: ID, input: FailInput): Promise<DurableTaskAttempt> {
    this.order.push("fail");
    this.failCalls.push({ attemptId, input });
    const base = claimedTaskAttempt();
    return {
      task: { ...base.task, task: { ...base.task.task, status: "failed" } },
      attempt: {
        attempt: { ...base.attempt.attempt, status: "failed" },
        leaseVersion: base.attempt.leaseVersion,
        queuedAt: base.attempt.queuedAt,
      },
    };
  }
}

const CLAIM: ClaimInput = {
  owner: "worker-a",
  now: CLAIM_NOW,
  leaseToken: "tok",
  leaseUntil: LEASE_UNTIL,
};

function deps(): AgentLifecycleServiceDeps {
  return {
    now: () => FINALIZE_NOW,
    computeFinalRequestHash: () => "server-hash",
  };
}

const passthrough: ProviderSupervisor = (_claimed, runProvider) => runProvider();

test("claim returns { claimed: false } and never runs the provider", async () => {
  const lifecycle = new RecordingLifecycle({ claimed: false });
  const provider: AgentProviderPort = {
    async generate() {
      throw new Error("provider must not run");
    },
  };
  const svc = new AgentLifecycleService(lifecycle, provider, deps());
  const outcome = await svc.claim(CLAIM);
  assert.equal(outcome.claimed, false);
  assert.deepEqual(lifecycle.order, ["claim"]);
});

test("runOnce returns { ran: false } when nothing is claimable", async () => {
  const lifecycle = new RecordingLifecycle({ claimed: false });
  const provider: AgentProviderPort = {
    async generate() {
      throw new Error("provider must not run");
    },
  };
  const svc = new AgentLifecycleService(lifecycle, provider, deps());
  const result = await svc.runOnce(CLAIM);
  assert.equal(result.ran, false);
  assert.deepEqual(lifecycle.order, ["claim"]);
});

test("executeAndFinalize runs provider BEFORE complete; server-owned hash + fresh time", async () => {
  const lifecycle = new RecordingLifecycle({ claimed: true, taskAttempt: claimedTaskAttempt() });
  const providerResult: AgentProviderResult = {
    outputManifestHash: "out",
    completeness: "complete",
    generated: { candidates: 3 },
  };
  const provider: AgentProviderPort = {
    async generate() {
      lifecycle.order.push("provider");
      return providerResult;
    },
  };
  const svc = new AgentLifecycleService(lifecycle, provider, deps());
  const claimed = claimedTaskAttempt();
  const completed = await svc.executeAndFinalize(claimed, passthrough);

  assert.equal(completed.task.task.status, "ready");
  assert.deepEqual(lifecycle.order, ["provider", "complete"]);

  const call = lifecycle.completeCalls[0];
  assert.equal(call?.attemptId, "attempt-1");
  assert.equal(call?.input.leaseToken, "tok");
  assert.equal(call?.input.leaseVersion, 1);
  assert.equal(call?.input.outputManifestHash, "out");
  // Replay identity is server-owned, not from the provider result.
  assert.equal(call?.input.finalRequestHash, "server-hash");
  // Finalization time is fresh, not the claim time.
  assert.equal(call?.input.now, FINALIZE_NOW);
  assert.notEqual(call?.input.now, CLAIM_NOW);
  assert.deepEqual(call?.generated, { candidates: 3 });
});

test("supervisor sees the fenced lease and can heartbeat WHILE the provider runs", async () => {
  const lifecycle = new RecordingLifecycle({ claimed: true, taskAttempt: claimedTaskAttempt() });
  const provider: AgentProviderPort = {
    async generate() {
      // Simulate slow provider so the concurrent heartbeat has a window.
      await new Promise((resolve) => setTimeout(resolve, 5));
      lifecycle.order.push("provider");
      return { outputManifestHash: "out", completeness: "complete", generated: {} };
    },
  };
  const seen: ClaimedAttempt[] = [];
  const heartbeats: number[] = [];
  const supervise: ProviderSupervisor = async (claimed, runProvider) => {
    seen.push(claimed);
    // Drive a heartbeat concurrently with the running provider.
    const beat = (async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      heartbeats.push(claimed.lease.leaseVersion);
      lifecycle.order.push("heartbeat");
    })();
    const [result] = await Promise.all([runProvider(), beat]);
    return result;
  };
  const svc = new AgentLifecycleService(lifecycle, provider, deps());
  await svc.executeAndFinalize(claimedTaskAttempt(), supervise);

  assert.equal(seen[0]?.lease.leaseToken, "tok");
  assert.equal(seen[0]?.lease.leaseVersion, 1);
  assert.deepEqual(heartbeats, [1]);
  // Heartbeat fired before the provider resolved, and both preceded completion.
  assert.deepEqual(lifecycle.order, ["heartbeat", "provider", "complete"]);
});

test("executeAndFinalize fails the attempt with fresh time when the provider throws", async () => {
  const lifecycle = new RecordingLifecycle({ claimed: true, taskAttempt: claimedTaskAttempt() });
  const provider: AgentProviderPort = {
    async generate() {
      throw new Error("provider exploded");
    },
  };
  const svc = new AgentLifecycleService(lifecycle, provider, deps());
  const failed = await svc.executeAndFinalize(claimedTaskAttempt(), passthrough);

  assert.equal(failed.task.task.status, "failed");
  assert.deepEqual(lifecycle.order, ["fail"]);
  assert.equal(lifecycle.completeCalls.length, 0);
  assert.equal(lifecycle.failCalls[0]?.input.outcome.kind, "failed");
  assert.equal(lifecycle.failCalls[0]?.input.outcome.reason, "provider exploded");
  assert.equal(lifecycle.failCalls[0]?.input.now, FINALIZE_NOW);
});

test("executeAndFinalize maps a ProviderTimeoutError to a timed_out outcome", async () => {
  const lifecycle = new RecordingLifecycle({ claimed: true, taskAttempt: claimedTaskAttempt() });
  const provider: AgentProviderPort = {
    async generate() {
      const err = new Error("deadline exceeded");
      err.name = "ProviderTimeoutError";
      throw err;
    },
  };
  const svc = new AgentLifecycleService(lifecycle, provider, deps());
  await svc.executeAndFinalize(claimedTaskAttempt(), passthrough);
  assert.equal(lifecycle.failCalls[0]?.input.outcome.kind, "timed_out");
});
