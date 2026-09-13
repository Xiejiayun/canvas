import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ProductRuntime,
  GenerationInteractionBroker,
  type RuntimeComposition,
  type RuntimeHttpServer,
  type RuntimePool,
  type RuntimeRelay,
  type RuntimeWorker,
  type GoogleAuthStore,
} from "../src/index.js";

interface Deferred {
  promise: Promise<void>;
  resolve(): void;
  reject(error: unknown): void;
}

interface FakePool extends RuntimePool {
  readonly name: "pool";
}

type FailurePoint = "migrate" | "recover" | "buildLifecycle" | "buildHttp" | "listen";

function deferred(): Deferred {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function createComposition(input?: {
  failAt?: FailurePoint;
  workerRun?: Deferred;
  relayRun?: Deferred;
  closeGate?: Deferred;
}) {
  const log: string[] = [];
  const workerRun = input?.workerRun ?? deferred();
  const relayRun = input?.relayRun ?? deferred();
  let readinessProbe: (() => boolean) | undefined;

  const pool: FakePool = {
    name: "pool",
    async close() {
      log.push("pool.close");
    },
  };
  const worker: RuntimeWorker = {
    run() {
      log.push("worker.run");
      return workerRun.promise;
    },
    async stop() {
      log.push("worker.stop");
      workerRun.resolve();
    },
  };
  const relay: RuntimeRelay = {
    run() {
      log.push("relay.run");
      return relayRun.promise;
    },
    async stopAndDrain() {
      log.push("relay.stopAndDrain");
      relayRun.resolve();
    },
  };
  const http: RuntimeHttpServer = {
    async listen() {
      log.push("http.listen");
      assert.equal(readinessProbe?.(), false);
      if (input?.failAt === "listen") throw new Error("listen failed");
    },
    async close() {
      log.push("http.close");
      await input?.closeGate?.promise;
    },
  };
  const authStore: GoogleAuthStore = {
    async createLoginAttempt() {},
    async consumeLoginAttempt() { return undefined; },
    async upsertIdentity(input) { return input; },
    async createSession() {},
    async getSession() { return undefined; },
    async revokeSession() {},
  };
  const composition: RuntimeComposition<FakePool> = {
    async openPool() {
      log.push("openPool");
      return pool;
    },
    async migrate() {
      log.push("migrate");
      if (input?.failAt === "migrate") throw new Error("migrate failed");
    },
    async recover() {
      log.push("recover");
      if (input?.failAt === "recover") throw new Error("recover failed");
    },
    async buildLifecycle() {
      log.push("buildLifecycle");
      if (input?.failAt === "buildLifecycle") throw new Error("build failed");
      return {
        workspaceHandler: async () => ({ statusCode: 200, body: {} }),
        workflowGraphHandler: async () => ({ statusCode: 200, body: {} }),
        workflowRunHandler: async () => ({ statusCode: 200, body: {} }),
        workflowScheduleHandler: async () => ({ statusCode: 200, body: {} }),
        handler: async () => ({ statusCode: 200, body: {} }),
        candidateHandler: async () => ({ statusCode: 200, body: {} }),
        presenceHandler: async () => ({ statusCode: 200, body: {} }),
        authStore,
        apiTokenStore: { authenticateToken: async () => undefined },
        worker,
        relay,
      };
    },
    async buildHttp(runtimeInput) {
      log.push("buildHttp");
      readinessProbe = runtimeInput.isReady;
      if (input?.failAt === "buildHttp") throw new Error("http build failed");
      return http;
    },
  };

  return { composition, log, workerRun, relayRun };
}

test("passes the worker interaction broker into the HTTP composition unchanged", async () => {
  const fixture = createComposition();
  const broker = new GenerationInteractionBroker();
  const buildLifecycle = fixture.composition.buildLifecycle;
  fixture.composition.buildLifecycle = async (pool) => ({ ...await buildLifecycle(pool), generationInteractions: broker });
  const buildHttp = fixture.composition.buildHttp;
  let shared = false;
  fixture.composition.buildHttp = async (input) => { shared = input.generationInteractions === broker; return buildHttp(input); };
  const runtime = new ProductRuntime(fixture.composition);
  try { await runtime.start(); assert.equal(shared, true); }
  finally { await runtime.stop(); broker.close(); }
});

test("starts barriers in exact order and becomes ready only after listen", async () => {
  const fake = createComposition();
  const runtime = new ProductRuntime(fake.composition);

  assert.equal(runtime.isReady(), false);
  await runtime.start();

  assert.equal(runtime.isReady(), true);
  assert.deepEqual(fake.log, [
    "openPool",
    "migrate",
    "recover",
    "buildLifecycle",
    "buildHttp",
    "relay.run",
    "worker.run",
    "http.listen",
  ]);
  await runtime.stop();
});

test("rolls back acquired resources in reverse ownership order", async () => {
  const cases: Array<{
    failAt: FailurePoint;
    cleanup: string[];
  }> = [
    { failAt: "migrate", cleanup: ["pool.close"] },
    { failAt: "recover", cleanup: ["pool.close"] },
    { failAt: "buildLifecycle", cleanup: ["pool.close"] },
    { failAt: "buildHttp", cleanup: ["worker.stop", "relay.stopAndDrain", "pool.close"] },
    {
      failAt: "listen",
      cleanup: ["http.close", "worker.stop", "relay.stopAndDrain", "pool.close"],
    },
  ];

  for (const { failAt, cleanup } of cases) {
    const fake = createComposition({ failAt });
    const runtime = new ProductRuntime(fake.composition);

    await assert.rejects(runtime.start());
    assert.equal(runtime.isReady(), false);
    assert.deepEqual(fake.log.slice(-cleanup.length), cleanup, failAt);
    await runtime.stop();
  }
});

test("stops intake, worker finalization, relay, and pool exactly once", async () => {
  const closeGate = deferred();
  const fake = createComposition({ closeGate });
  const runtime = new ProductRuntime(fake.composition);
  await runtime.start();

  const firstStop = runtime.stop();
  const secondStop = runtime.stop();
  await Promise.resolve();
  assert.equal(runtime.isReady(), false);
  assert.equal(fake.log.filter((entry) => entry === "http.close").length, 1);

  closeGate.resolve();
  await Promise.all([firstStop, secondStop]);
  await runtime.stop();

  assert.deepEqual(fake.log.slice(-4), [
    "http.close",
    "worker.stop",
    "relay.stopAndDrain",
    "pool.close",
  ]);
  assert.equal(fake.log.filter((entry) => entry === "worker.stop").length, 1);
  assert.equal(fake.log.filter((entry) => entry === "relay.stopAndDrain").length, 1);
  assert.equal(fake.log.filter((entry) => entry === "pool.close").length, 1);
});

test("background worker or relay failure removes readiness", async () => {
  for (const failedComponent of ["worker", "relay"] as const) {
    const workerRun = deferred();
    const relayRun = deferred();
    const fake = createComposition({ workerRun, relayRun });
    const runtime = new ProductRuntime(fake.composition);
    await runtime.start();
    assert.equal(runtime.isReady(), true);

    (failedComponent === "worker" ? workerRun : relayRun).reject(new Error(`${failedComponent} failed`));
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(runtime.isReady(), false, failedComponent);

    await runtime.stop();
  }
});

test("start is one-shot even after a completed shutdown", async () => {
  const fake = createComposition();
  const runtime = new ProductRuntime(fake.composition);
  await runtime.start();
  await runtime.stop();

  await assert.rejects(runtime.start(), /may only be called once/);
});
