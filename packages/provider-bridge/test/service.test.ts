import assert from "node:assert/strict";
import { test } from "node:test";

import type { AgentTask } from "@societas/agent-contracts";
import type { ProposedRevision } from "@societas/agent-pipeline";

import {
  ProviderBridge,
  ProviderBridgeRejected,
  type ProposeOptions,
  type ProviderTransport,
  type ProviderTransportResult,
  type TaskPolicy,
} from "../src/index.js";

function task(capability = "generate"): AgentTask {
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
    status: "ready",
    createdAt: "2026-07-16T00:00:00.000Z",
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

const POLICY: TaskPolicy = {
  allowedCapabilities: ["generate"],
  timeoutMs: 1000,
};

// A schedule that never fires: lets us drive timeout/cancel deterministically
// without real timers.
function inertSchedule(): NonNullable<ProposeOptions["schedule"]> {
  return () => ({ cancel: () => {} });
}

function options(overrides: Partial<ProposeOptions> = {}): ProposeOptions {
  return {
    policy: POLICY,
    schedule: inertSchedule(),
    ...overrides,
  };
}

function okTransport(
  result: ProviderTransportResult = { output: proposedRevision() },
): ProviderTransport {
  return async () => result;
}

async function expectRejected(
  promise: Promise<unknown>,
  code: ProviderBridgeRejected["rejection"]["code"],
): Promise<ProviderBridgeRejected> {
  try {
    await promise;
  } catch (error: unknown) {
    assert.ok(error instanceof ProviderBridgeRejected, `expected ProviderBridgeRejected, got ${String(error)}`);
    assert.equal(error.rejection.code, code);
    return error;
  }
  throw new assert.AssertionError({ message: `expected rejection ${code} but resolved` });
}

test("valid provider output is validated into a ProviderResult", async () => {
  const bridge = new ProviderBridge(okTransport());
  const result = await bridge.propose(task(), options());
  assert.equal(result.revision.id, "rev-1");
  assert.equal(result.revision.revisionNumber, 1);
});

test("the request derived for the transport carries only task-scoped fields", async () => {
  let captured: unknown;
  const transport: ProviderTransport = async (request) => {
    captured = request;
    return { output: proposedRevision() };
  };
  const bridge = new ProviderBridge(transport);
  await bridge.propose(task(), options());
  assert.deepEqual(captured, {
    taskId: "task-1",
    capability: "generate",
    structuredIntent: { goal: "x" },
    selectionProjection: {
      selectedElementIds: ["el-1"],
      pinnedContextRevisionId: "ctx-1",
      allowedOperationTypes: ["createElement"],
    },
    contextRevisionId: "ctx-1",
    baseBoardRevision: 3,
  });
});

test("a capability outside policy is refused before the transport runs", async () => {
  let called = false;
  const transport: ProviderTransport = async () => {
    called = true;
    return { output: proposedRevision() };
  };
  const bridge = new ProviderBridge(transport);
  await expectRejected(
    bridge.propose(task("exfiltrate"), options()),
    "capability_not_allowed",
  );
  assert.equal(called, false);
});

test("transport failure surfaces as a structured transport error", async () => {
  const bridge = new ProviderBridge(async () => {
    throw new Error("socket hang up");
  });
  const rejected = await expectRejected(
    bridge.propose(task(), options()),
    "provider_transport_failed",
  );
  assert.equal(rejected.rejection.detail?.["cause"], "socket hang up");
});

test("a timeout aborts the transport and rejects as timed out", async () => {
  let sawAbort = false;
  const transport: ProviderTransport = (_request, signal) =>
    new Promise((_resolve, rejectPromise) => {
      const onAbort = (): void => {
        sawAbort = true;
        rejectPromise(new Error("aborted"));
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    });
  // Fire the scheduled timeout immediately so no real timer is needed.
  const schedule: NonNullable<ProposeOptions["schedule"]> = (callback) => {
    callback();
    return { cancel: () => {} };
  };
  const bridge = new ProviderBridge(transport);
  await expectRejected(
    bridge.propose(task(), options({ schedule })),
    "provider_timed_out",
  );
  assert.equal(sawAbort, true);
});

test("cancellation before dispatch is refused without calling the transport", async () => {
  let called = false;
  const controller = new AbortController();
  controller.abort();
  const transport: ProviderTransport = async () => {
    called = true;
    return { output: proposedRevision() };
  };
  const bridge = new ProviderBridge(transport);
  await expectRejected(
    bridge.propose(task(), options({ cancellation: controller.signal })),
    "provider_cancelled",
  );
  assert.equal(called, false);
});

test("cancellation during dispatch aborts and rejects as cancelled", async () => {
  const controller = new AbortController();
  const transport: ProviderTransport = (_request, signal) =>
    new Promise((_resolve, rejectPromise) => {
      signal.addEventListener("abort", () => rejectPromise(new Error("aborted")));
      controller.abort();
    });
  const bridge = new ProviderBridge(transport);
  await expectRejected(
    bridge.propose(task(), options({ cancellation: controller.signal })),
    "provider_cancelled",
  );
});

test("cost above the ceiling is rejected", async () => {
  const bridge = new ProviderBridge(
    okTransport({ output: proposedRevision(), costUnits: 12 }),
  );
  await expectRejected(
    bridge.propose(task(), options({ policy: { ...POLICY, maxCostUnits: 10 } })),
    "cost_limit_exceeded",
  );
});

test("cost within the ceiling is accepted", async () => {
  const bridge = new ProviderBridge(
    okTransport({ output: proposedRevision(), costUnits: 5 }),
  );
  const result = await bridge.propose(
    task(),
    options({ policy: { ...POLICY, maxCostUnits: 10 } }),
  );
  assert.equal(result.revision.id, "rev-1");
});

test("non-object provider output is rejected", async () => {
  const bridge = new ProviderBridge(okTransport({ output: "not-a-proposal" }));
  await expectRejected(bridge.propose(task(), options()), "invalid_provider_output");
});

test("provider output with a malformed operation is rejected", async () => {
  const bad = { ...proposedRevision(), proposedOperations: [{ nope: true } as never] };
  const bridge = new ProviderBridge(okTransport({ output: bad }));
  const rejected = await expectRejected(
    bridge.propose(task(), options()),
    "invalid_provider_output",
  );
  assert.match(String(rejected.rejection.detail?.["cause"]), /operationId|type|schemaVersion/);
});

test("provider output smuggling a candidateSetId is refused", async () => {
  const smuggled = { ...proposedRevision(), candidateSetId: "attacker-owned-set" };
  const bridge = new ProviderBridge(okTransport({ output: smuggled }));
  const rejected = await expectRejected(
    bridge.propose(task(), options()),
    "invalid_provider_output",
  );
  assert.match(String(rejected.rejection.message), /candidateSetId/);
});

test("a non-positive policy timeout is rejected", async () => {
  const bridge = new ProviderBridge(okTransport());
  await expectRejected(
    bridge.propose(task(), options({ policy: { ...POLICY, timeoutMs: 0 } })),
    "provider_timed_out",
  );
});
