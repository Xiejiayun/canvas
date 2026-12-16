import assert from "node:assert/strict";
import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  executeDurableGeneration,
  type GenerationRunRecord,
  type GenerationRunStore,
} from "../src/generation-run-store.js";
import { clearTokenFileCacheForTesting, readCachedTokenFile } from "../src/token-file-cache.js";

function baseRun(): GenerationRunRecord {
  return {
    tenantId: "tenant-1",
    projectId: "project-1",
    boardId: "board-1",
    generationId: "gen-1",
    prototypeId: "proto-1",
    actorId: "actor-1",
    request: { intent: "Test", kind: "web" },
    status: "running",
    pagePreviews: [],
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
  };
}

test("a disconnect during claim releases the lease without starting or detaching a provider", async () => {
  const controller = new AbortController();
  const events: string[] = [];
  const store: GenerationRunStore = {
    async claim() { controller.abort(); return { run: baseRun(), token: "late-lease" }; },
    async finish(_scope, _id, token, status) { events.push(`${token}:${status}`); },
    async list() { return []; }, async get() { return undefined; },
    async renew() { events.push("renew"); }, async save() { events.push("save"); },
    async commitDraft() { events.push("commit"); return undefined; },
  };
  await executeDurableGeneration(store, baseRun(), controller.signal, undefined, async () => undefined,
    async () => { events.push("provider"); return { statusCode: 201, body: {} }; },
    () => { events.push("claimed"); });
  assert.deepEqual(events, ["late-lease:interrupted"]);
});

test("executeDurableGeneration recovers pending write queue after a failed save so finish still runs", async () => {
  const events: string[] = [];
  let saveCalls = 0;
  const store: GenerationRunStore = {
    async list() { return []; },
    async get() { return undefined; },
    async claim() {
      events.push("claim");
      return { run: baseRun(), token: "lease-token-1" };
    },
    async renew() {
      events.push("renew");
    },
    async save(_scope, _id, _token, update) {
      saveCalls += 1;
      const label = update.checkpoint ? "checkpoint" : update.providerInput ? "providerInput" : "progress";
      events.push(`save:${saveCalls}:${label}`);
      if (saveCalls === 1) {
        throw new Error("transient save error");
      }
    },
    async finish(_scope, _id, _token, status) {
      events.push(`finish:${status}`);
    },
    async commitDraft() {
      events.push("commitDraft");
      return undefined;
    },
  };

  const response = await executeDurableGeneration(
    store,
    {
      tenantId: "tenant-1",
      projectId: "project-1",
      boardId: "board-1",
      generationId: "gen-1",
      prototypeId: "proto-1",
      actorId: "actor-1",
      request: { intent: "Test", kind: "web" },
    },
    undefined,
    undefined,
    async () => undefined,
    async (execution) => {
      // Queue #1: checkpoint write fails with a transient error.
      await assert.rejects(
        () => execution.onCheckpoint!({
          version: 1,
          providerId: "fake",
          prototypeId: "proto-1",
          tasks: [],
          progress: { steps: [], sources: [] },
        }),
        /transient save error/,
      );
      // Queue #2: subsequent save must still execute (queue is NOT poisoned by #1).
      await execution.saveProviderInput({
        kind: "web",
        prototypeId: "proto-1",
        intent: "Test",
        promptContext: { text: "", sources: [] } as never,
        now: "2026-10-01T00:00:00.000Z",
      });
      return { statusCode: 201, body: { ok: true } };
    },
  );

  // Verify both the subsequent queued save and finish still executed even after an earlier queued rejection.
  assert.equal(response.statusCode, 201);
  assert.deepEqual(events, ["claim", "save:1:checkpoint", "save:2:providerInput", "finish:completed"]);
});

test("executeDurableGeneration stops and awaits in-flight heartbeat inside queue before committing terminal status", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const events: string[] = [];
  let releaseRenew!: () => void;
  let renewStarted!: () => void;
  const renewEntered = new Promise<void>((resolve) => { renewStarted = resolve; });
  const renewGate = new Promise<void>((resolve) => { releaseRenew = resolve; });

  const store: GenerationRunStore = {
    async list() { return []; },
    async get() { return undefined; },
    async claim() {
      events.push("claim");
      return { run: baseRun(), token: "lease-token-2" };
    },
    async renew() {
      events.push("renew:start");
      renewStarted();
      await renewGate;
      events.push("renew:end");
    },
    async save() {
      events.push("save");
    },
    async finish(_scope, _id, _token, status) {
      events.push(`finish:${status}`);
    },
    async commitDraft() {
      events.push("commitDraft");
      return undefined;
    },
  };

  let finishExecution!: () => void;
  const executionReady = new Promise<void>((resolve) => { finishExecution = resolve; });

  const runPromise = executeDurableGeneration(
    store,
    {
      tenantId: "tenant-1",
      projectId: "project-1",
      boardId: "board-1",
      generationId: "gen-2",
      prototypeId: "proto-2",
      actorId: "actor-1",
      request: { intent: "Test", kind: "web" },
    },
    undefined,
    undefined,
    async () => undefined,
    async (execution) => {
      await executionReady;
      // Trigger commitDraft while renew is still in flight; commitDraft must await renew completion first.
      await execution.commitDraft({} as Parameters<typeof execution.commitDraft>[0]);
      return { statusCode: 201, body: { ok: true } };
    },
  );

  // Advance timer to trigger heartbeat renew.
  await Promise.resolve();
  t.mock.timers.tick(10_000);
  await renewEntered;

  // Let execution proceed to commitDraft while renew is still blocked.
  finishExecution();
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(events, ["claim", "renew:start"], "commitDraft must wait for in-flight heartbeat");

  releaseRenew();
  const response = await runPromise;
  assert.equal(response.statusCode, 201);
  assert.deepEqual(events, ["claim", "renew:start", "renew:end", "commitDraft", "finish:completed"]);
});

test("readCachedTokenFile caches token while mtime is unchanged and reloads on rotation", async () => {
  clearTokenFileCacheForTesting();
  const dir = await mkdtemp(join(tmpdir(), "canvas-token-cache-"));
  const file = join(dir, "runner.token");
  try {
    await writeFile(file, "  secret-v1  \n", "utf8");
    const t1 = new Date("2026-10-01T00:00:01.000Z");
    await utimes(file, t1, t1);
    assert.equal(await readCachedTokenFile(file), "secret-v1");

    // Overwrite file but keep identical mtime -> returns cached value.
    await writeFile(file, "secret-ignored-same-mtime", "utf8");
    await utimes(file, t1, t1);
    assert.equal(await readCachedTokenFile(file), "secret-v1");

    // Advance mtime -> reloads rotated secret.
    const t2 = new Date("2026-10-01T00:00:05.000Z");
    await writeFile(file, "  secret-v2 \n", "utf8");
    await utimes(file, t2, t2);
    assert.equal(await readCachedTokenFile(file), "secret-v2");
  } finally {
    clearTokenFileCacheForTesting();
    await rm(dir, { recursive: true, force: true });
  }
});
