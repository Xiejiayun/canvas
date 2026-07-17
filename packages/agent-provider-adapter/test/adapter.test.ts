import assert from "node:assert/strict";
import { test } from "node:test";

import type { AgentTask } from "@societas/agent-contracts";
import type {
  DurableAgentAttempt,
  DurableAgentTask,
} from "@societas/agent-lifecycle";
import type { ProposedRevision } from "@societas/agent-pipeline";
import {
  ProviderBridge,
  type ProposeOptions,
  type ProviderTransport,
  type ProviderTransportResult,
  type TaskPolicy,
} from "@societas/provider-bridge";

import {
  AgentProviderAdapter,
  ProviderAdapterError,
  type ProviderAdapterDeps,
} from "../src/index.js";

const NOW = "2026-07-17T00:00:00.000Z" as const;

function agentTask(capability = "generate"): AgentTask {
  return {
    id: "task-1",
    projectId: "proj-1",
    boardId: "board-1",
    actorId: "actor-1",
    capability,
    structuredIntent: { goal: "x" },
    selectionProjection: {
      selectedElementIds: ["el-1"],
      pinnedContextRevisionId: "ctx-1",
      allowedOperationTypes: ["createElement"],
    },
    contextRevisionId: "ctx-1",
    baseBoardRevision: 3,
    visibility: "shared",
    status: "running",
    createdAt: NOW,
  };
}

function proposedRevision(): ProposedRevision {
  return {
    id: "rev-1",
    revisionNumber: 1,
    proposedOperations: [
      { operationId: "op-1", schemaVersion: 1, type: "createElement" } as never,
    ],
    proposedArtifactRevisions: [],
    preconditions: [],
    previewRefs: [],
    validation: { status: "valid", messages: [] },
    provenance: {
      source: "agent-apply",
      taskId: "task-1",
      attemptId: "attempt-1",
      providerId: "prov-1",
      modelOrAgentId: "model-1",
    },
  };
}

function durableTask(task: AgentTask): DurableAgentTask {
  return { task, version: 1, currentAttemptNumber: 1, queuedAt: NOW, updatedAt: NOW };
}

function durableAttempt(): DurableAgentAttempt {
  return {
    attempt: {
      id: "attempt-1",
      taskId: "task-1",
      attemptNumber: 1,
      providerId: "prov-1",
      modelOrAgentId: "model-1",
      capabilityContractVersion: "v1",
      status: "running",
      inputProjectionHash: "hash-in",
      startedAt: NOW,
    },
    leaseVersion: 1,
    queuedAt: NOW,
    lease: {
      leaseToken: "tok",
      leaseVersion: 1,
      leaseOwner: "worker-a",
      leaseExpiresAt: "2026-07-17T00:05:00.000Z",
      heartbeatAt: NOW,
    },
  };
}

const POLICY: TaskPolicy = { allowedCapabilities: ["generate"], timeoutMs: 1000 };

// A schedule that never fires: lets us drive timeout deterministically.
const inertSchedule: NonNullable<ProposeOptions["schedule"]> = () => ({ cancel: () => {} });

function deps(overrides: Partial<ProviderAdapterDeps> = {}): ProviderAdapterDeps {
  return {
    resolvePolicy: () => POLICY,
    outputManifestHash: () => "manifest-hash",
    deriveCompleteness: () => "complete",
    schedule: inertSchedule,
    ...overrides,
  };
}

function adapter(transport: ProviderTransport, d: Partial<ProviderAdapterDeps> = {}): AgentProviderAdapter {
  return new AgentProviderAdapter(new ProviderBridge(transport), deps(d));
}

function ctx() {
  return { task: durableTask(agentTask()), attempt: durableAttempt() };
}

test("valid provider output maps to {outputManifestHash, completeness, generated}", async () => {
  const transport: ProviderTransport = async () => ({ output: proposedRevision() });
  const result = await adapter(transport).generate(ctx());
  assert.equal(result.outputManifestHash, "manifest-hash");
  assert.equal(result.completeness, "complete");
  assert.deepEqual(result.generated, proposedRevision());
});

test("partial completeness is honored from deps", async () => {
  const transport: ProviderTransport = async () => ({ output: proposedRevision() });
  const result = await adapter(transport, { deriveCompleteness: () => "partial" }).generate(ctx());
  assert.equal(result.completeness, "partial");
});

test("malformed provider output throws a closed ProviderFailedError (never a candidate)", async () => {
  const transport: ProviderTransport = async () => ({ output: { not: "a revision" } });
  await assert.rejects(adapter(transport).generate(ctx()), (error: unknown) => {
    assert.ok(error instanceof ProviderAdapterError);
    assert.equal(error.name, "ProviderFailedError");
    assert.equal(error.code, "invalid_provider_output");
    return true;
  });
});

test("provider timeout maps to a ProviderTimeoutError (service -> timed_out)", async () => {
  // Schedule fires immediately so the guarded transport observes the timeout abort.
  const firingSchedule: NonNullable<ProposeOptions["schedule"]> = (cb) => {
    cb();
    return { cancel: () => {} };
  };
  const transport: ProviderTransport = (_req, signal) =>
    new Promise((_resolve, rejectPromise) => {
      if (signal.aborted) {
        rejectPromise(new Error("aborted"));
        return;
      }
      signal.addEventListener("abort", () => rejectPromise(new Error("aborted")), { once: true });
    });
  const svc = new AgentProviderAdapter(
    new ProviderBridge(transport),
    deps({ schedule: firingSchedule }),
  );
  await assert.rejects(svc.generate(ctx()), (error: unknown) => {
    assert.ok(error instanceof ProviderAdapterError);
    assert.equal(error.name, "ProviderTimeoutError");
    assert.equal(error.code, "provider_timed_out");
    return true;
  });
});

test("provider cancellation maps to ProviderFailedError", async () => {
  const controller = new AbortController();
  controller.abort();
  const transport: ProviderTransport = async () => ({ output: proposedRevision() });
  const svc = adapter(transport, { cancellationFor: () => controller.signal });
  await assert.rejects(svc.generate(ctx()), (error: unknown) => {
    assert.ok(error instanceof ProviderAdapterError);
    assert.equal(error.name, "ProviderFailedError");
    assert.equal(error.code, "provider_cancelled");
    return true;
  });
});

test("transport failure maps to ProviderFailedError", async () => {
  const transport: ProviderTransport = async () => {
    throw new Error("network down");
  };
  await assert.rejects(adapter(transport).generate(ctx()), (error: unknown) => {
    assert.ok(error instanceof ProviderAdapterError);
    assert.equal(error.name, "ProviderFailedError");
    assert.equal(error.code, "provider_transport_failed");
    return true;
  });
});

test("cost-limit breach maps to ProviderFailedError", async () => {
  const transport: ProviderTransport = async (): Promise<ProviderTransportResult> => ({
    output: proposedRevision(),
    costUnits: 100,
  });
  const svc = adapter(transport, {
    resolvePolicy: () => ({ allowedCapabilities: ["generate"], timeoutMs: 1000, maxCostUnits: 1 }),
  });
  await assert.rejects(svc.generate(ctx()), (error: unknown) => {
    assert.ok(error instanceof ProviderAdapterError);
    assert.equal(error.name, "ProviderFailedError");
    assert.equal(error.code, "cost_limit_exceeded");
    return true;
  });
});
