import assert from "node:assert/strict";
import { test } from "node:test";

import type { AgentAttempt, AgentTask } from "@societas/agent-contracts";
import type { ID } from "@societas/board-schema";
import {
  AgentLifecycleService,
  AgentLifecycleRejected,
  type AgentLifecyclePort,
  type AgentProviderPort,
  type ClaimInput,
  type ClaimOutcome,
  type CompleteInput,
  type DurableTaskAttempt,
  type HeartbeatInput,
} from "@societas/agent-lifecycle";

import {
  AgentLifecycleWorker,
  type AgentLifecycleHeartbeatPort,
  type TimerHandle,
  type WorkerClock,
  type WorkerDeps,
} from "../src/index.js";

const NOW = "2026-07-17T00:00:00.000Z" as const;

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
    startedAt: NOW,
  };
  return {
    task: { task, version: 2, currentAttemptNumber: 1, queuedAt: NOW, updatedAt: NOW },
    attempt: {
      attempt,
      leaseVersion: 1,
      queuedAt: NOW,
      lease: {
        leaseToken: "tok",
        leaseVersion: 1,
        leaseOwner: "worker-a",
        leaseExpiresAt: "2026-07-17T00:05:00.000Z",
        heartbeatAt: NOW,
      },
    },
  };
}

function terminal(status: AgentTask["status"], attemptStatus: AgentAttempt["status"]): DurableTaskAttempt {
  const base = claimedTaskAttempt();
  return {
    task: { ...base.task, task: { ...base.task.task, status } },
    attempt: {
      attempt: { ...base.attempt.attempt, status: attemptStatus },
      leaseVersion: base.attempt.leaseVersion,
      queuedAt: base.attempt.queuedAt,
    },
  };
}

// A lifecycle port whose claim outcomes are scripted; each poll consumes the next.
class ScriptedLifecycle implements AgentLifecyclePort {
  readonly claims: ID[] = [];
  completeCount = 0;
  failCount = 0;
  #outcomes: ClaimOutcome[];

  constructor(outcomes: ClaimOutcome[]) {
    this.#outcomes = outcomes;
  }
  async claimOrReclaim(input: ClaimInput): Promise<ClaimOutcome> {
    this.claims.push(input.leaseToken);
    return this.#outcomes.shift() ?? { claimed: false };
  }
  async completeAttempt(
    _attemptId: ID,
    _input: CompleteInput,
    _generated: unknown,
  ): Promise<DurableTaskAttempt> {
    void _attemptId;
    void _input;
    void _generated;
    this.completeCount += 1;
    return terminal("ready", "succeeded");
  }
  async failAttempt(): Promise<DurableTaskAttempt> {
    this.failCount += 1;
    return terminal("failed", "failed");
  }
}

class RecordingHeartbeat implements AgentLifecycleHeartbeatPort {
  readonly beats: HeartbeatInput[] = [];
  #fail: boolean;
  constructor(fail = false) {
    this.#fail = fail;
  }
  async heartbeatAttempt(_attemptId: ID, input: HeartbeatInput): Promise<DurableTaskAttempt> {
    this.beats.push(input);
    if (this.#fail) {
      throw new Error("lease_fenced");
    }
    return claimedTaskAttempt();
  }
}

// A manual clock: cadence callbacks are collected and fired by the test; sleep resolves
// immediately so the poll loop never blocks on real timers.
class ManualClock implements WorkerClock {
  readonly cadences: Array<{ cb: () => void; canceled: boolean }> = [];
  now(): typeof NOW {
    return NOW;
  }
  everyMs(cb: () => void): TimerHandle {
    const entry = { cb, canceled: false };
    this.cadences.push(entry);
    return { cancel: () => (entry.canceled = true) };
  }
  async sleep(_ms: number): Promise<void> {
    void _ms;
    // resolve on next microtask
  }
}

function deps(clock: ManualClock, heartbeat: AgentLifecycleHeartbeatPort, overrides: Partial<WorkerDeps> = {}): WorkerDeps {
  let n = 0;
  return {
    clock,
    heartbeat,
    mintLeaseToken: () => `tok-${(n += 1)}`,
    owner: "worker-a",
    leaseMs: 60_000,
    heartbeatMs: 1_000,
    idleBackoffMs: 10,
    ...overrides,
  };
}

const HASH_DEPS = { now: () => NOW, computeFinalRequestHash: () => "server-hash" };

function service(lifecycle: AgentLifecyclePort, provider: AgentProviderPort): AgentLifecycleService {
  return new AgentLifecycleService(lifecycle, provider, HASH_DEPS);
}

test("poll with nothing claimable never runs the provider", async () => {
  const lifecycle = new ScriptedLifecycle([{ claimed: false }]);
  const provider: AgentProviderPort = {
    async generate() {
      throw new Error("provider must not run");
    },
  };
  const clock = new ManualClock();
  const heartbeat = new RecordingHeartbeat();
  const worker = new AgentLifecycleWorker(service(lifecycle, provider), deps(clock, heartbeat));

  const runPromise = worker.run();
  await worker.stop();
  await runPromise;

  assert.equal(lifecycle.completeCount, 0);
  assert.equal(lifecycle.failCount, 0);
  assert.equal(heartbeat.beats.length, 0);
});

test("heartbeat cadence fires WHILE the provider runs and stops after it settles", async () => {
  const lifecycle = new ScriptedLifecycle([{ claimed: true, taskAttempt: claimedTaskAttempt() }]);
  const clock = new ManualClock();
  const heartbeat = new RecordingHeartbeat();
  let releaseProvider!: () => void;
  const providerGate = new Promise<void>((resolve) => (releaseProvider = resolve));
  const provider: AgentProviderPort = {
    async generate() {
      // Cadence must be registered by now; fire two heartbeats while we're "running".
      // The beats are serialized, so let the first drain before firing the second.
      const cadence = clock.cadences[0];
      assert.ok(cadence, "heartbeat cadence should be registered during provider run");
      cadence.cb();
      await Promise.resolve(); // first beat (microtask-resolving) drains
      await Promise.resolve();
      cadence.cb();
      await Promise.resolve();
      await providerGate;
      return { outputManifestHash: "out", completeness: "complete", generated: {} };
    },
  };
  const worker = new AgentLifecycleWorker(service(lifecycle, provider), deps(clock, heartbeat));

  const runPromise = worker.run();
  // Let the provider register cadence + fire beats, then release it.
  await Promise.resolve();
  releaseProvider();
  await worker.stop();
  await runPromise;

  assert.equal(heartbeat.beats.length, 2);
  assert.equal(heartbeat.beats[0]?.leaseToken, "tok");
  assert.equal(heartbeat.beats[0]?.leaseVersion, 1);
  // Cadence stopped after provider settled.
  assert.equal(clock.cadences[0]?.canceled, true);
  assert.equal(lifecycle.completeCount, 1);
});

test("heartbeat failure is surfaced but does not abort the provider/finalize", async () => {
  const lifecycle = new ScriptedLifecycle([{ claimed: true, taskAttempt: claimedTaskAttempt() }]);
  const clock = new ManualClock();
  const heartbeat = new RecordingHeartbeat(true);
  const errors: unknown[] = [];
  const provider: AgentProviderPort = {
    async generate() {
      clock.cadences[0]?.cb();
      // Let the (async) heartbeat rejection settle into onHeartbeatError.
      await Promise.resolve();
      await Promise.resolve();
      return { outputManifestHash: "out", completeness: "complete", generated: {} };
    },
  };
  const worker = new AgentLifecycleWorker(
    service(lifecycle, provider),
    deps(clock, heartbeat, { onHeartbeatError: (e) => errors.push(e) }),
  );

  const runPromise = worker.run();
  await worker.stop();
  await runPromise;

  assert.equal(errors.length, 1);
  assert.equal((errors[0] as Error).message, "lease_fenced");
  // Provider still completed despite the fenced heartbeat.
  assert.equal(lifecycle.completeCount, 1);
});

test("crash before finalize: executeAndFinalize rejection propagates, no completion", async () => {
  // Model a crash by having failAttempt itself throw (finalize txn never commits).
  class CrashingLifecycle extends ScriptedLifecycle {
    override async failAttempt(): Promise<DurableTaskAttempt> {
      throw new Error("crash before finalize commit");
    }
  }
  const lifecycle = new CrashingLifecycle([{ claimed: true, taskAttempt: claimedTaskAttempt() }]);
  const clock = new ManualClock();
  const heartbeat = new RecordingHeartbeat();
  const provider: AgentProviderPort = {
    async generate() {
      throw new Error("provider blew up");
    },
  };
  const worker = new AgentLifecycleWorker(service(lifecycle, provider), deps(clock, heartbeat));

  await assert.rejects(worker.run(), /crash before finalize commit/);
  assert.equal(lifecycle.completeCount, 0);
  assert.equal(lifecycle.failCount, 0);
});

test("durable cancellation drains late finalization and the worker runs the next attempt", async () => {
  class CancelledLifecycle extends ScriptedLifecycle {
    override async failAttempt(): Promise<DurableTaskAttempt> {
      throw new AgentLifecycleRejected({ code: "completion_payload_conflict", message: "failure replay outcome differs" });
    }
  }
  const lifecycle = new CancelledLifecycle([
    { claimed: true, taskAttempt: claimedTaskAttempt() },
    { claimed: true, taskAttempt: claimedTaskAttempt() },
  ]);
  const cancelled = terminal("cancelled", "cancelled");
  cancelled.attempt.completingFence = { leaseToken: "tok", leaseVersion: 1 };
  let runs = 0;
  const worker: AgentLifecycleWorker = new AgentLifecycleWorker(service(lifecycle, {
    async generate() {
      if (++runs === 1) throw new Error("SDK aborted after user cancellation");
      void worker.stop();
      return { outputManifestHash: "out", completeness: "complete", generated: {} };
    },
  }), deps(new ManualClock(), new RecordingHeartbeat(), { getCurrentTaskAttempt: async () => cancelled }));
  await worker.run();
  await worker.stop();
  assert.equal(runs, 2);
  assert.equal(lifecycle.completeCount, 1);
});

test("cancellation recovery does not hide a different durable status or lease", async () => {
  for (const variant of ["missing", "failed", "different-attempt", "different-lease"] as const) {
    class RejectedLifecycle extends ScriptedLifecycle {
      override async failAttempt(): Promise<DurableTaskAttempt> {
        throw new AgentLifecycleRejected({ code: "completion_payload_conflict", message: variant });
      }
    }
    const current = terminal("cancelled", "cancelled");
    current.attempt.completingFence = { leaseToken: "tok", leaseVersion: 1 };
    if (variant === "failed") current.task.task.status = "failed";
    if (variant === "different-attempt") current.attempt.attempt.id = "other-attempt";
    if (variant === "different-lease") current.attempt.completingFence.leaseVersion = 2;
    const lifecycle = new RejectedLifecycle([{ claimed: true, taskAttempt: claimedTaskAttempt() }]);
    const worker = new AgentLifecycleWorker(service(lifecycle, { async generate() { throw new Error("aborted"); } }),
      deps(new ManualClock(), new RecordingHeartbeat(), { getCurrentTaskAttempt: async () => variant === "missing" ? undefined : current }));
    await assert.rejects(worker.run(), (error: unknown) => error instanceof AgentLifecycleRejected && error.rejection.message === variant);
  }
});

test("bounded stop drains the in-flight attempt and rejects new claims after stop", async () => {
  const lifecycle = new ScriptedLifecycle([
    { claimed: true, taskAttempt: claimedTaskAttempt() },
    { claimed: true, taskAttempt: claimedTaskAttempt() },
  ]);
  const clock = new ManualClock();
  const heartbeat = new RecordingHeartbeat();
  let releaseProvider!: () => void;
  const gate = new Promise<void>((resolve) => (releaseProvider = resolve));
  let providerRuns = 0;
  const provider: AgentProviderPort = {
    async generate() {
      providerRuns += 1;
      await gate;
      return { outputManifestHash: "out", completeness: "complete", generated: {} };
    },
  };
  const worker = new AgentLifecycleWorker(service(lifecycle, provider), deps(clock, heartbeat));

  const runPromise = worker.run();
  await Promise.resolve(); // let first claim + provider start
  const stopPromise = worker.stop(); // request stop while first attempt is in-flight
  releaseProvider(); // let the in-flight finalize commit
  await stopPromise;
  await runPromise;

  // Exactly one attempt ran; the second scripted claim was never consumed.
  assert.equal(providerRuns, 1);
  assert.equal(lifecycle.completeCount, 1);
  assert.equal(lifecycle.claims.length, 1);
  assert.equal(worker.stopping, true);
});

// A heartbeat whose calls are gated: each beat blocks until the test releases it, so
// overlapping cadence ticks and drain-before-finalize can be observed deterministically.
class GatedHeartbeat implements AgentLifecycleHeartbeatPort {
  started = 0;
  finished = 0;
  #releases: Array<() => void> = [];
  async heartbeatAttempt(): Promise<DurableTaskAttempt> {
    this.started += 1;
    await new Promise<void>((resolve) => this.#releases.push(resolve));
    this.finished += 1;
    return claimedTaskAttempt();
  }
  release(): void {
    const next = this.#releases.shift();
    if (next) next();
  }
}

test("heartbeats are serialized: overlapping ticks are skipped and the in-flight beat drains before finalize", async () => {
  const clock = new ManualClock();
  const heartbeat = new GatedHeartbeat();
  let releaseProvider!: () => void;
  const providerGate = new Promise<void>((resolve) => (releaseProvider = resolve));
  let completeObservedFinished = -1;
  const provider: AgentProviderPort = {
    async generate() {
      const cadence = clock.cadences[0];
      assert.ok(cadence, "cadence registered");
      // First tick starts a beat (blocks, not yet released).
      cadence.cb();
      await Promise.resolve();
      assert.equal(heartbeat.started, 1, "one beat started");
      // Second tick while the first beat is still in flight: SKIPPED (serialized).
      cadence.cb();
      await Promise.resolve();
      assert.equal(heartbeat.started, 1, "overlapping tick skipped, still one beat");
      // Leave the beat in flight and settle the provider: the supervisor's finally must
      // drain it before finalize runs. Release it from outside via the microtask below.
      await providerGate;
      return { outputManifestHash: "out", completeness: "complete", generated: {} };
    },
  };
  // Observe how many beats had finished at the moment finalize (complete) runs.
  class ObservingLifecycle extends ScriptedLifecycle {
    override async completeAttempt(
      id: ID,
      input: CompleteInput,
      generated: unknown,
    ): Promise<DurableTaskAttempt> {
      completeObservedFinished = heartbeat.finished;
      return super.completeAttempt(id, input, generated);
    }
  }
  const observing = new ObservingLifecycle([{ claimed: true, taskAttempt: claimedTaskAttempt() }]);
  const worker = new AgentLifecycleWorker(service(observing, provider), deps(clock, heartbeat));

  const runPromise = worker.run();
  await Promise.resolve();
  // Settle the provider; the in-flight beat is still gated so the supervisor's finally
  // will be awaiting it (drain-before-finalize).
  releaseProvider();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(heartbeat.finished, 0, "finalize is blocked draining the in-flight beat");
  assert.equal(observing.completeCount, 0, "complete has not run while a beat drains");
  // Now release the beat; the drain resolves and finalize proceeds.
  heartbeat.release();
  await worker.stop();
  await runPromise;

  assert.equal(observing.completeCount, 1);
  assert.equal(heartbeat.started, 1);
  assert.equal(heartbeat.finished, 1);
  // Finalize observed the beat already drained (no beat raced the complete transaction).
  assert.equal(completeObservedFinished, 1);
  assert.equal(clock.cadences[0]?.canceled, true);
});

test("invalid worker config fails closed in the constructor", async () => {
  const clock = new ManualClock();
  const heartbeat = new RecordingHeartbeat();
  const lifecycle = new ScriptedLifecycle([]);
  const provider: AgentProviderPort = {
    async generate() {
      return { outputManifestHash: "out", completeness: "complete", generated: {} };
    },
  };
  const svc = service(lifecycle, provider);
  const bad: Array<Partial<WorkerDeps>> = [
    { owner: "" },
    { leaseMs: 0 },
    { leaseMs: Number.NaN },
    { heartbeatMs: 0 },
    { heartbeatMs: 60_000 }, // >= leaseMs
    { idleBackoffMs: -1 },
    { idleBackoffMs: Number.NaN },
  ];
  for (const override of bad) {
    assert.throws(
      () => new AgentLifecycleWorker(svc, deps(clock, heartbeat, override)),
      /AgentLifecycleWorker:/,
    );
  }
});

test("a second concurrent run() fails closed", async () => {
  const lifecycle = new ScriptedLifecycle([]); // nothing claimable
  const clock = new ManualClock();
  const heartbeat = new RecordingHeartbeat();
  const provider: AgentProviderPort = {
    async generate() {
      throw new Error("provider must not run");
    },
  };
  const worker = new AgentLifecycleWorker(service(lifecycle, provider), deps(clock, heartbeat));

  const runPromise = worker.run();
  await assert.rejects(worker.run(), /run\(\) is already active/);
  await worker.stop();
  await runPromise;
});

test("stop before run is terminal and prevents any claim", async () => {
  const lifecycle = new ScriptedLifecycle([{ claimed: true, taskAttempt: claimedTaskAttempt() }]);
  const clock = new ManualClock();
  const heartbeat = new RecordingHeartbeat();
  const provider: AgentProviderPort = {
    async generate() {
      throw new Error("provider must not run");
    },
  };
  const worker = new AgentLifecycleWorker(service(lifecycle, provider), deps(clock, heartbeat));

  await worker.stop();

  assert.equal(worker.stopping, true);
  await assert.rejects(worker.run(), /run\(\) is already active/);
  assert.equal(lifecycle.claims.length, 0);
});

test("transient poll errors back off exponentially when onPollError is configured instead of crashing run()", async () => {
  let attempts = 0;
  class FlakyLifecycle extends ScriptedLifecycle {
    override async claimOrReclaim(input: ClaimInput): Promise<ClaimOutcome> {
      attempts += 1;
      if (attempts <= 2) throw new Error("ECONNRESET");
      return super.claimOrReclaim(input);
    }
  }
  const sleeps: number[] = [];
  class RecordingClock extends ManualClock {
    override async sleep(ms: number): Promise<void> {
      sleeps.push(ms);
    }
  }
  const lifecycle = new FlakyLifecycle([{ claimed: true, taskAttempt: claimedTaskAttempt() }]);
  const clock = new RecordingClock();
  const heartbeat = new RecordingHeartbeat();
  const observed: Array<{ message: string; backoffMs: number }> = [];
  const provider: AgentProviderPort = {
    async generate() {
      void worker.stop();
      return { outputManifestHash: "out", completeness: "complete", generated: {} };
    },
  };
  const worker = new AgentLifecycleWorker(
    service(lifecycle, provider),
    deps(clock, heartbeat, {
      idleBackoffMs: 100,
      maxBackoffMs: 5_000,
      onPollError: (error, backoffMs) => {
        observed.push({ message: error instanceof Error ? error.message : String(error), backoffMs });
      },
    }),
  );

  await worker.run();
  await worker.stop();

  assert.equal(attempts, 3);
  assert.equal(lifecycle.completeCount, 1);
  assert.deepEqual(observed, [
    { message: "ECONNRESET", backoffMs: 100 },
    { message: "ECONNRESET", backoffMs: 200 },
  ]);
  assert.deepEqual(sleeps, [100, 200]);
});

test("stop() fires stopSignal and bounds in-flight drain when stopDrainTimeoutMs is configured", async () => {
  const lifecycle = new ScriptedLifecycle([{ claimed: true, taskAttempt: claimedTaskAttempt() }]);
  const clock = new ManualClock();
  const heartbeat = new RecordingHeartbeat();
  let aborted = false;
  let releaseProvider!: () => void;
  const hungProvider = new Promise<void>((resolve) => { releaseProvider = resolve; });
  const provider: AgentProviderPort = {
    async generate() {
      await hungProvider;
      return { outputManifestHash: "out", completeness: "complete", generated: {} };
    },
  };
  const worker = new AgentLifecycleWorker(
    service(lifecycle, provider),
    deps(clock, heartbeat, {
      stopDrainTimeoutMs: 30,
      onStopAbort: (signal) => { aborted = signal.aborted; },
    }),
  );

  const runPromise = worker.run();
  await Promise.resolve();
  const startedAt = Date.now();
  await worker.stop();
  const elapsedMs = Date.now() - startedAt;

  assert.equal(aborted, true);
  assert.equal(worker.stopSignal.aborted, true);
  assert.ok(elapsedMs < 1_000, `stop() should finish within bounded drain timeout, took ${elapsedMs}ms`);

  releaseProvider();
  await runPromise;
});
