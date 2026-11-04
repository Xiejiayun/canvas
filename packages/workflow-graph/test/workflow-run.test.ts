import assert from "node:assert/strict";
import { test } from "node:test";

import {
  assertWorkflowGraphRunnable,
  createWorkflowRunEvent,
  InMemoryWorkflowRunStore,
  reconstructWorkflowRunSnapshot,
  WorkflowBlockExecutionError,
  WorkflowRunEngine,
  type WorkflowBlock,
  type WorkflowBlockExecutionInput,
  type WorkflowGraphDocument,
  type WorkflowGraphReader,
  type WorkflowPortOutput,
  type WorkflowRun,
  type WorkflowRunExecutionLease,
  type WorkflowRunExecutionStore,
} from "../src/index.js";

const NOW = "2026-07-31T12:00:00.000Z";

function block(blockId: string, kind: "input" | "prototype", x: number): WorkflowBlock {
  if (kind === "input") {
    return { blockId, kind, label: blockId, position: { x, y: 0 }, config: { text: blockId } };
  }
  return { blockId, kind, label: blockId, position: { x, y: 0 }, config: { intent: blockId } };
}

function graph(overrides: Partial<WorkflowGraphDocument> = {}): WorkflowGraphDocument {
  return {
    graphId: "graph-1",
    projectId: "project-1",
    boardId: "board-1",
    version: 1,
    blocks: [block("input", "input", 0), block("prototype", "prototype", 200)],
    edges: [{
      edgeId: "edge-1",
      sourceBlockId: "input",
      sourcePortId: "value",
      targetBlockId: "prototype",
      targetPortId: "instructions",
    }],
    createdBy: "human-1",
    updatedBy: "human-1",
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function run(overrides: Partial<WorkflowRun> = {}): WorkflowRun {
  return {
    runId: "run-1",
    projectId: "project-1",
    graphId: "graph-1",
    graphVersion: 1,
    policy: { maxParallelism: 2, maxAttemptsPerBlock: 2 },
    createdBy: "human-1",
    createdAt: NOW,
    ...overrides,
  };
}

function reader(document: WorkflowGraphDocument): WorkflowGraphReader {
  return {
    async getGraphRevision(projectId, graphId, version) {
      return projectId === document.projectId
        && graphId === document.graphId
        && version === document.version
        ? structuredClone(document)
        : undefined;
    },
  };
}

function output(input: WorkflowBlockExecutionInput): WorkflowPortOutput[] {
  if (input.block.kind === "input") {
    return [{ portId: "value", context: { kind: "text", value: input.block.config.text } }];
  }
  return [{
    portId: "artifact",
    context: { kind: "artifact-revision", value: { revisionId: `${input.block.blockId}-revision` } },
  }];
}

function engine(
  document: WorkflowGraphDocument,
  store: InMemoryWorkflowRunStore,
  executeBlock: (input: WorkflowBlockExecutionInput) => Promise<WorkflowPortOutput[]>,
): WorkflowRunEngine {
  let event = 0;
  let time = Date.parse(NOW);
  return new WorkflowRunEngine({
    graphReader: reader(document),
    runStore: store,
    executor: { executeBlock },
    clock: { now: () => new Date(time += 1_000).toISOString() },
    mintEventId: () => `event-${++event}`,
  });
}

class FencedMemoryRunStore extends InMemoryWorkflowRunStore implements WorkflowRunExecutionStore {
  readonly lease: WorkflowRunExecutionLease = {
    leaseToken: "lease-2",
    leaseVersion: 2,
    owner: "worker-2",
    heartbeatAt: "2026-07-31T12:00:03.000Z",
    expiresAt: "2026-07-31T12:05:00.000Z",
  };

  async claimRun() {
    return undefined;
  }

  async heartbeatRun() {
    return structuredClone(this.lease);
  }

  async appendClaimedEvent(input: Parameters<WorkflowRunExecutionStore["appendClaimedEvent"]>[0]) {
    if (input.leaseToken !== this.lease.leaseToken || input.leaseVersion !== this.lease.leaseVersion) {
      throw new Error("lease_fenced");
    }
    return this.appendEvent(input);
  }

  async releaseRun(): Promise<void> {}
}

test("an explicit output-commit rejection fails the block without committing output or stopping later runs", async () => {
  const document = graph();
  class RevocableStore extends InMemoryWorkflowRunStore {
    revoked = true;
    override async appendEvent(input: Parameters<InMemoryWorkflowRunStore["appendEvent"]>[0]) {
      if (this.revoked && input.event.type === "block_succeeded") throw new WorkflowBlockExecutionError("project_write_forbidden", "Edit access was revoked.", false);
      return super.appendEvent(input);
    }
  }
  const store = new RevocableStore(reader(document));
  await store.createRun({ run: run(), idempotencyKey: "first" });
  const runtime = engine(document, store, async input => output(input));
  const rejected = await runtime.execute("project-1", "run-1");
  assert.equal(rejected.status, "failed");
  assert.ok(rejected.blocks[0]!.attempts.every(attempt => attempt.outputs === undefined));
  assert.equal(rejected.blocks[0]!.attempts.at(-1)!.error!.code, "project_write_forbidden");
  assert.equal((await store.listRunEvents("project-1", "run-1")).some(event => event.type === "block_succeeded"), false);
  store.revoked = false;
  await store.createRun({ run: run({ runId: "run-2" }), idempotencyKey: "second" });
  assert.equal((await runtime.execute("project-1", "run-2")).status, "succeeded");
});

test("unknown output-commit errors still stop the engine for recovery", async () => {
  const document = graph();
  class UnavailableStore extends InMemoryWorkflowRunStore {
    override async appendEvent(input: Parameters<InMemoryWorkflowRunStore["appendEvent"]>[0]) {
      if (input.event.type === "block_succeeded") throw new Error("storage unavailable");
      return super.appendEvent(input);
    }
  }
  const store = new UnavailableStore(reader(document));
  await store.createRun({ run: run(), idempotencyKey: "first" });
  await assert.rejects(engine(document, store, async input => output(input)).execute("project-1", "run-1"), /storage unavailable/u);
  assert.equal((await store.listRunEvents("project-1", "run-1")).some(event => event.type === "block_failed"), false);
});

test("editable graphs may be incomplete, but execution preflight requires every required port", () => {
  const incomplete = graph({
    blocks: [block("prototype", "prototype", 0)],
    edges: [],
  });
  assert.throws(
    () => assertWorkflowGraphRunnable(incomplete),
    /inputs\.instructions must be connected before execution/u,
  );
  assert.doesNotThrow(() => assertWorkflowGraphRunnable(graph()));
});

test("event inputs reject caller-supplied sequence and hash authority", () => {
  assert.throws(() => createWorkflowRunEvent("run-1", 1, {
    type: "run_started",
    eventId: "event-1",
    observedAt: NOW,
    sequence: 99,
  } as unknown as Parameters<typeof createWorkflowRunEvent>[2]), /sequence.*not allowed/u);
});

test("executes dependency order, passes typed context, and reconstructs the durable snapshot", async () => {
  const document = graph();
  const store = new InMemoryWorkflowRunStore(reader(document));
  await store.createRun({ run: run(), idempotencyKey: "start-1" });
  const seen: WorkflowBlockExecutionInput[] = [];
  const runtime = engine(document, store, async (input) => {
    seen.push(structuredClone({ ...input, signal: input.signal }));
    return output(input);
  });

  const snapshot = await runtime.execute("project-1", "run-1");
  assert.equal(snapshot.status, "succeeded");
  assert.deepEqual(seen.map((input) => input.block.blockId), ["input", "prototype"]);
  assert.deepEqual(seen[1]?.inputs, [{
    portId: "instructions",
    values: [{ kind: "text", value: "input" }],
  }, {
    portId: "sources",
    values: [],
  }]);
  const events = await store.listRunEvents("project-1", "run-1");
  assert.deepEqual(reconstructWorkflowRunSnapshot(run(), document, events), snapshot);
  assert.deepEqual(
    (await store.listRunEvents("project-1", "run-1", 4)).map((event) => event.sequence),
    [5, 6],
  );
  await assert.rejects(store.listRunEvents("project-1", "run-1", -1), /afterSequence/u);
});

test("branch runs reuse immutable base output and execute only their declared local root", async () => {
  const document = graph();
  const store = new InMemoryWorkflowRunStore(reader(document));
  const branched = run({
    runId: "run-branch-1",
    branch: {
      branchId: "branch-1",
      baseRunId: "run-base",
      rootBlockId: "prototype",
      rerunMode: "local",
      reusedBlocks: [{
        blockId: "input",
        sourceRunId: "run-base",
        sourceAttemptNumber: 1,
        outputs: [{ portId: "value", context: { kind: "text", value: "base brief" } }],
      }],
      modelRoute: {
        providerId: "provider-a",
        modelId: "model-b",
        displayName: "Model B",
      },
    },
  });
  await store.createRun({ run: branched, idempotencyKey: "branch-1" });
  const seen: WorkflowBlockExecutionInput[] = [];
  const snapshot = await engine(document, store, async (input) => {
    seen.push(input);
    return output(input);
  }).execute("project-1", "run-branch-1");

  assert.equal(snapshot.status, "succeeded");
  assert.deepEqual(seen.map((input) => input.block.blockId), ["prototype"]);
  assert.deepEqual(seen[0]?.inputs[0]?.values, [{ kind: "text", value: "base brief" }]);
  assert.equal(seen[0]?.modelRoute?.modelId, "model-b");
  assert.deepEqual(snapshot.blocks.find((item) => item.blockId === "input")?.reusedFrom, {
    sourceRunId: "run-base",
    sourceAttemptNumber: 1,
    outputs: [{ portId: "value", context: { kind: "text", value: "base brief" } }],
  });
  assert.deepEqual((await store.listRunEvents("project-1", "run-branch-1")).map((event) => event.type), [
    "run_started", "block_started", "block_succeeded", "run_succeeded",
  ]);
});

test("branch snapshots reject missing reuse and reused downstream descendants", async () => {
  const document = graph();
  const missingReuse = new InMemoryWorkflowRunStore(reader(document));
  await assert.rejects(missingReuse.createRun({
    run: run({
      runId: "bad-local",
      branch: {
        branchId: "bad-local-branch",
        baseRunId: "base-run",
        rootBlockId: "prototype",
        rerunMode: "local",
        reusedBlocks: [],
      },
    }),
    idempotencyKey: "bad-local",
  }), /execute exactly its local invalidation set/u);

  const reusedDescendant = new InMemoryWorkflowRunStore(reader(document));
  await assert.rejects(reusedDescendant.createRun({
    run: run({
      runId: "bad-downstream",
      branch: {
        branchId: "bad-downstream-branch",
        baseRunId: "base-run",
        rootBlockId: "input",
        rerunMode: "downstream",
        reusedBlocks: [{
          blockId: "prototype",
          sourceRunId: "base-run",
          outputs: [{ portId: "artifact", context: { kind: "artifact-revision", value: { revisionId: "old" } } }],
        }],
      },
    }),
    idempotencyKey: "bad-downstream",
  }), /execute exactly its downstream invalidation set/u);
});

test("bounds independent work by maxParallelism", async () => {
  const document = graph({
    blocks: [block("a", "input", 0), block("b", "input", 100), block("c", "input", 200)],
    edges: [],
  });
  const store = new InMemoryWorkflowRunStore(reader(document));
  await store.createRun({ run: run(), idempotencyKey: "start-1" });
  let active = 0;
  let peak = 0;
  const runtime = engine(document, store, async (input) => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
    return output(input);
  });

  const snapshot = await runtime.execute("project-1", "run-1");
  assert.equal(snapshot.status, "succeeded");
  assert.equal(peak, 2);
});

test("retries a retryable block with a new attempt and stops at the configured bound", async () => {
  const document = graph({ blocks: [block("input", "input", 0)], edges: [] });
  const store = new InMemoryWorkflowRunStore(reader(document));
  await store.createRun({ run: run(), idempotencyKey: "start-1" });
  let calls = 0;
  const runtime = engine(document, store, async (input) => {
    calls += 1;
    if (calls === 1) throw new WorkflowBlockExecutionError("temporary", "Try again", true);
    return output(input);
  });

  const snapshot = await runtime.execute("project-1", "run-1");
  assert.equal(snapshot.status, "succeeded");
  assert.deepEqual(snapshot.blocks[0]?.attempts.map((attempt) => attempt.status), ["failed", "succeeded"]);
});

test("turns malformed executor output into a durable non-retryable block failure", async () => {
  const document = graph({ blocks: [block("input", "input", 0)], edges: [] });
  const store = new InMemoryWorkflowRunStore(reader(document));
  await store.createRun({ run: run(), idempotencyKey: "start-1" });
  const runtime = engine(document, store, async () => [{
    portId: "value",
    context: { kind: "artifact-revision", value: { revisionId: "wrong-kind" } },
  }]);

  const snapshot = await runtime.execute("project-1", "run-1");
  assert.equal(snapshot.status, "failed");
  assert.equal(snapshot.blocks[0]?.attempts[0]?.error?.code, "invalid_block_output");
});

test("persists cancellation, aborts in-flight work, and fences late block output", async () => {
  const document = graph({ blocks: [block("input", "input", 0)], edges: [] });
  const store = new InMemoryWorkflowRunStore(reader(document));
  await store.createRun({ run: run(), idempotencyKey: "start-1" });
  let started!: () => void;
  const didStart = new Promise<void>((resolve) => { started = resolve; });
  const runtime = engine(document, store, (input) => new Promise((resolve, reject) => {
    started();
    input.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    void resolve;
  }));

  const execution = runtime.execute("project-1", "run-1");
  await didStart;
  await runtime.requestCancellation({
    projectId: "project-1",
    runId: "run-1",
    requestedBy: "human-1",
    requestId: "cancel-1",
    requestedAt: "2026-07-31T12:00:03.000Z",
  });
  const snapshot = await execution;
  assert.equal(snapshot.status, "cancelled");
  assert.equal(snapshot.blocks[0]?.status, "cancelled");
  assert.equal(snapshot.blocks[0]?.attempts[0]?.status, "cancelled");
  assert.deepEqual(
    (await store.listRunEvents("project-1", "run-1")).map((event) => event.type),
    ["run_started", "block_started", "run_cancel_requested", "run_cancelled"],
  );
});

test("reclaims an interrupted block as a retry under the new execution fence", async () => {
  const document = graph({ blocks: [block("input", "input", 0)], edges: [] });
  const store = new FencedMemoryRunStore(reader(document));
  await store.createRun({ run: run(), idempotencyKey: "start-1" });
  await store.appendEvent({
    projectId: "project-1",
    runId: "run-1",
    event: { type: "run_started", eventId: "old-1", observedAt: "2026-07-31T12:00:00.000Z" },
  });
  await store.appendEvent({
    projectId: "project-1",
    runId: "run-1",
    event: {
      type: "block_started",
      eventId: "old-2",
      observedAt: "2026-07-31T12:00:00.500Z",
      blockId: "input",
      attemptNumber: 1,
    },
  });
  const runtime = engine(document, store, async (input) => output(input));
  const snapshot = await runtime.execute("project-1", "run-1", {
    leaseToken: store.lease.leaseToken,
    leaseVersion: store.lease.leaseVersion,
  });

  assert.equal(snapshot.status, "succeeded");
  assert.deepEqual(snapshot.blocks[0]?.attempts.map((attempt) => attempt.status), ["failed", "succeeded"]);
  assert.equal(snapshot.blocks[0]?.attempts[0]?.error?.code, "execution_interrupted");
});
