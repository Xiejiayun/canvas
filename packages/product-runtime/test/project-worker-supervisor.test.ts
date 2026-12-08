import assert from "node:assert/strict";
import { test } from "node:test";
import { ProjectWorkerSupervisor } from "../src/project-worker-supervisor.js";

function worker() {
  let finish!: () => void;
  let started!: () => void;
  const ready = new Promise<void>((resolve) => { started = resolve; });
  const done = new Promise<void>((resolve) => { finish = resolve; });
  let starts = 0;
  let stops = 0;
  return {
    ready,
    get starts() { return starts; },
    get stops() { return stops; },
    async run() { starts++; started(); await done; },
    async stop() { stops++; finish(); },
  };
}

test("project workers discovered at startup and during a running session stop together", async () => {
  const first = worker();
  const second = worker();
  let discoveryCount = 0;
  const supervisor = new ProjectWorkerSupervisor(async () => {
    discoveryCount++;
    supervisor.add("project-a", first);
    if (discoveryCount >= 2) supervisor.add("project-b", second);
  }, 5);
  const run = supervisor.run();
  await Promise.all([first.ready, second.ready]);
  await supervisor.stop();
  await run;
  assert.equal(first.starts, 1);
  assert.equal(second.starts, 1);
  assert.equal(first.stops, 1);
  assert.equal(second.stops, 1);
});

test("a project worker failure is isolated from the supervisor and healthy projects", async () => {
  const healthy = worker();
  const failed = new Error("project worker failed");
  const observed: Array<{ projectId: string; error: unknown; backoffMs: number }> = [];
  let failingRuns = 0;
  const supervisor = new ProjectWorkerSupervisor(async () => {}, {
    pollMs: 25,
    maxBackoffMs: 50,
    onWorkerError: (projectId, error, backoffMs) => {
      observed.push({ projectId, error, backoffMs });
    },
  });
  supervisor.add("healthy", healthy);
  supervisor.add("failed", {
    async run() {
      failingRuns += 1;
      throw failed;
    },
    async stop() {},
  });
  const run = supervisor.run();
  await healthy.ready;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.ok(observed.length >= 1);
  assert.equal(observed[0]?.projectId, "failed");
  assert.equal(observed[0]?.error, failed);
  assert.ok(failingRuns >= 1);
  assert.equal(healthy.stops, 0, "healthy project worker must remain running while another fails");

  await supervisor.stop();
  await run;
  assert.equal(healthy.stops, 1);
});

test("supervisor evicts idle and overflow project workers to bound connection pressure", async () => {
  let now = 1_000;
  const first = worker();
  const second = worker();
  const third = worker();
  const supervisor = new ProjectWorkerSupervisor(async () => {}, {
    pollMs: 5,
    maxActiveWorkers: 2,
    idleEvictMs: 500,
    now: () => now,
  });
  supervisor.add("project-1", first);
  now += 100;
  supervisor.add("project-2", second);
  const run = supervisor.run();
  await Promise.all([first.ready, second.ready]);
  assert.equal(supervisor.activeCount, 2);

  now += 100;
  supervisor.add("project-3", third);
  await third.ready;
  assert.equal(supervisor.has("project-1"), false);
  assert.equal(first.stops, 1);
  assert.equal(supervisor.activeCount, 2);

  // Advance time past idleEvictMs for project-2, while touching project-3.
  now += 600;
  supervisor.touch("project-3");
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(supervisor.has("project-2"), false);
  assert.equal(second.stops, 1);
  assert.equal(supervisor.has("project-3"), true);

  await supervisor.stop();
  await run;
  assert.equal(third.stops, 1);
});

test("transient discovery errors are caught with backoff instead of crashing the supervisor", async () => {
  let attempts = 0;
  let discoverErrors = 0;
  const supervisor = new ProjectWorkerSupervisor(async () => {
    attempts += 1;
    if (attempts === 1) throw new Error("temporary DB failure");
    await supervisor.stop();
  }, {
    pollMs: 10,
    maxBackoffMs: 25,
    onDiscoverError: () => { discoverErrors += 1; },
  });
  await supervisor.run();
  assert.equal(attempts, 2);
  assert.equal(discoverErrors, 1);
});

test("shutdown during project discovery does not start a new worker", async () => {
  let release!: () => void;
  let discovered!: () => void;
  const started = new Promise<void>((resolve) => { discovered = resolve; });
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const late = worker();
  const supervisor = new ProjectWorkerSupervisor(async () => {
    discovered();
    await pending;
    supervisor.add("late", late);
  });
  const run = supervisor.run();
  await started;
  await supervisor.stop();
  release();
  await run;
  assert.equal(late.starts, 0);
});
