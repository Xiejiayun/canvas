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

test("a project worker failure reaches runtime readiness and remaining workers can stop", async () => {
  const healthy = worker();
  const failed = new Error("project worker failed");
  const supervisor = new ProjectWorkerSupervisor(async () => {});
  supervisor.add("healthy", healthy);
  supervisor.add("failed", { async run() { throw failed; }, async stop() {} });
  await assert.rejects(supervisor.run(), (error) => error === failed);
  await supervisor.stop();
  assert.equal(healthy.stops, 1);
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
