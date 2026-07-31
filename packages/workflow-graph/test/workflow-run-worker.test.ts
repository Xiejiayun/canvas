import assert from "node:assert/strict";
import { test } from "node:test";

import {
  InMemoryWorkflowRunStore,
  WorkflowRunEngine,
  WorkflowRunWorker,
  type AppendClaimedWorkflowRunEventInput,
  type ClaimWorkflowRunInput,
  type ClaimedWorkflowRun,
  type HeartbeatWorkflowRunInput,
  type ReleaseWorkflowRunInput,
  type WorkflowBlockExecutionInput,
  type WorkflowGraphDocument,
  type WorkflowGraphReader,
  type WorkflowPortOutput,
  type WorkflowRun,
  type WorkflowRunExecutionLease,
  type WorkflowRunExecutionStore,
  type WorkflowRunWorkerClock,
} from "../src/index.js";

const NOW = "2026-07-31T12:00:00.000Z";

function graph(): WorkflowGraphDocument {
  return {
    graphId: "graph-1",
    projectId: "project-1",
    boardId: "board-1",
    version: 1,
    blocks: [{
      blockId: "input",
      kind: "input",
      label: "Brief",
      position: { x: 0, y: 0 },
      config: { text: "Build a dashboard" },
    }],
    edges: [],
    createdBy: "human-1",
    updatedBy: "human-1",
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function run(): WorkflowRun {
  return {
    runId: "run-1",
    projectId: "project-1",
    graphId: "graph-1",
    graphVersion: 1,
    policy: { maxParallelism: 1, maxAttemptsPerBlock: 2 },
    createdBy: "human-1",
    createdAt: NOW,
  };
}

function reader(document: WorkflowGraphDocument): WorkflowGraphReader {
  return {
    async getGraphRevision() {
      return structuredClone(document);
    },
  };
}

class TestExecutionStore extends InMemoryWorkflowRunStore implements WorkflowRunExecutionStore {
  claimed = false;
  released = 0;
  heartbeats = 0;
  failHeartbeat = false;
  lease: WorkflowRunExecutionLease | undefined;

  async claimRun(input: ClaimWorkflowRunInput): Promise<ClaimedWorkflowRun | undefined> {
    if (this.claimed) return undefined;
    const snapshot = await this.getRunSnapshot(input.projectId, "run-1");
    if (snapshot === undefined) return undefined;
    this.claimed = true;
    this.lease = {
      leaseToken: input.leaseToken,
      leaseVersion: 1,
      owner: input.owner,
      heartbeatAt: input.now,
      expiresAt: input.leaseUntil,
    };
    return { snapshot, lease: structuredClone(this.lease) };
  }

  async heartbeatRun(input: HeartbeatWorkflowRunInput): Promise<WorkflowRunExecutionLease> {
    this.heartbeats += 1;
    if (this.failHeartbeat) throw new Error("lease lost");
    this.#assertFence(input);
    this.lease = {
      ...this.lease!,
      heartbeatAt: input.now,
      expiresAt: input.leaseUntil,
    };
    return structuredClone(this.lease);
  }

  async appendClaimedEvent(input: AppendClaimedWorkflowRunEventInput) {
    this.#assertFence(input);
    return this.appendEvent(input);
  }

  async releaseRun(input: ReleaseWorkflowRunInput): Promise<void> {
    this.#assertFence(input);
    this.released += 1;
  }

  #assertFence(input: { leaseToken: string; leaseVersion: number }): void {
    if (
      input.leaseToken !== this.lease?.leaseToken
      || input.leaseVersion !== this.lease.leaseVersion
    ) throw new Error("lease fenced");
  }
}

class TestClock implements WorkflowRunWorkerClock {
  #time = Date.parse(NOW);
  #tick: (() => void) | undefined;
  #sleepResolve: (() => void) | undefined;
  readonly sleeping = new Promise<void>((resolve) => { this.#sleepResolve = resolve; });
  #wake: (() => void) | undefined;

  now(): string {
    return new Date(this.#time += 1_000).toISOString();
  }

  everyMs(callback: () => void): { cancel(): void } {
    this.#tick = callback;
    return { cancel: () => { this.#tick = undefined; } };
  }

  sleep(): Promise<void> {
    this.#sleepResolve?.();
    return new Promise((resolve) => { this.#wake = resolve; });
  }

  tick(): void {
    this.#tick?.();
  }

  wake(): void {
    this.#wake?.();
  }
}

function inputOutput(input: WorkflowBlockExecutionInput): WorkflowPortOutput[] {
  if (input.block.kind !== "input") throw new Error("expected input block");
  return [{ portId: "value", context: { kind: "text", value: input.block.config.text } }];
}

function runtime(
  document: WorkflowGraphDocument,
  store: WorkflowRunExecutionStore,
  clock: WorkflowRunWorkerClock,
  executeBlock: (input: WorkflowBlockExecutionInput) => Promise<WorkflowPortOutput[]>,
  eventStart = 0,
) {
  let event = eventStart;
  return new WorkflowRunEngine({
    graphReader: reader(document),
    runStore: store,
    executor: { executeBlock },
    clock,
    mintEventId: () => `event-${++event}`,
  });
}

test("worker heartbeats one claimed run, completes it, and releases the lease", async () => {
  const document = graph();
  const store = new TestExecutionStore(reader(document));
  await store.createRun({ run: run(), idempotencyKey: "start-1" });
  const clock = new TestClock();
  let finish!: () => void;
  let started!: () => void;
  const didStart = new Promise<void>((resolve) => { started = resolve; });
  const gate = new Promise<void>((resolve) => { finish = resolve; });
  const engine = runtime(document, store, clock, async (input) => {
    started();
    await gate;
    return inputOutput(input);
  });
  const worker = new WorkflowRunWorker(store, engine, {
    projectId: "project-1",
    owner: "worker-1",
    leaseMs: 10_000,
    heartbeatMs: 1_000,
    idleBackoffMs: 1,
    clock,
    mintLeaseToken: () => "lease-1",
  });

  const running = worker.run();
  await didStart;
  clock.tick();
  await new Promise<void>((resolve) => setImmediate(resolve));
  finish();
  await clock.sleeping;
  await worker.stop();
  clock.wake();
  await running;

  assert.equal(store.heartbeats, 1);
  assert.equal(store.released, 1);
  assert.equal((await store.getRunSnapshot("project-1", "run-1"))?.status, "succeeded");
});

test("heartbeat loss interrupts provider work and fails the supervising worker", async () => {
  const document = graph();
  const store = new TestExecutionStore(reader(document));
  store.failHeartbeat = true;
  await store.createRun({ run: run(), idempotencyKey: "start-1" });
  const clock = new TestClock();
  let started!: () => void;
  const didStart = new Promise<void>((resolve) => { started = resolve; });
  const engine = runtime(document, store, clock, (input) => new Promise((_resolve, reject) => {
    started();
    input.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  }));
  const worker = new WorkflowRunWorker(store, engine, {
    projectId: "project-1",
    owner: "worker-1",
    leaseMs: 10_000,
    heartbeatMs: 1_000,
    idleBackoffMs: 1,
    clock,
    mintLeaseToken: () => "lease-1",
  });

  const running = worker.run();
  await didStart;
  clock.tick();
  await assert.rejects(running, /lease lost/u);
  assert.equal(store.released, 0);
});

test("stop interrupts provider work, releases the lease, and leaves the Run recoverable", async () => {
  const document = graph();
  const store = new TestExecutionStore(reader(document));
  await store.createRun({ run: run(), idempotencyKey: "start-1" });
  const clock = new TestClock();
  let started!: () => void;
  const didStart = new Promise<void>((resolve) => { started = resolve; });
  const engine = runtime(document, store, clock, (input) => new Promise((_resolve, reject) => {
    started();
    input.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  }));
  const worker = new WorkflowRunWorker(store, engine, {
    projectId: "project-1",
    owner: "worker-1",
    leaseMs: 10_000,
    heartbeatMs: 1_000,
    idleBackoffMs: 1,
    clock,
    mintLeaseToken: () => "lease-1",
  });

  const running = worker.run();
  await didStart;
  await worker.stop();
  await running;

  assert.equal(store.released, 1);
  assert.equal((await store.getRunSnapshot("project-1", "run-1"))?.status, "running");
  const recovery = runtime(document, store, clock, async (input) => inputOutput(input), 2);
  const recovered = await recovery.execute("project-1", "run-1");
  assert.equal(recovered.status, "succeeded");
  assert.deepEqual(recovered.blocks[0]?.attempts.map((attempt) => attempt.status), [
    "failed",
    "succeeded",
  ]);
  assert.equal(recovered.blocks[0]?.attempts[0]?.error?.code, "execution_interrupted");
});
