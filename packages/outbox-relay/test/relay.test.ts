import assert from "node:assert/strict";
import { test } from "node:test";

import {
  InMemoryPersistenceAdapter,
  type OutboxEventDraft,
} from "@societas/persistence-ports";

import { OutboxRelay, OutboxRelayRejected } from "../src/index.js";

function event(sequence: number): OutboxEventDraft {
  return {
    eventId: `event-${sequence}`,
    eventType: "board.transaction.accepted.v1",
    tenantId: "tenant-1",
    projectId: "project-1",
    boardId: "board-1",
    actorId: "actor-1",
    correlationId: `correlation-${sequence}`,
    causationId: `transaction-${sequence}`,
    payload: { sequence },
    createdAt: "2026-07-16T00:00:00.000Z",
  };
}

async function seededPort(count = 3): Promise<InMemoryPersistenceAdapter> {
  const port = new InMemoryPersistenceAdapter();
  for (let sequence = 1; sequence <= count; sequence += 1) {
    await port.appendOutboxEvent(event(sequence));
  }
  return port;
}

test("publishes pending events in deterministic sequence order", async () => {
  const port = await seededPort();
  const published: string[] = [];
  let clockCalls = 0;
  const relay = new OutboxRelay({
    port,
    clock: () => `2026-07-16T00:00:0${++clockCalls}.000Z`,
    publish: async (input) => {
      published.push(input.eventId);
    },
  });
  assert.deepEqual(await relay.runOnce(), {
    status: "drained",
    publishedEventIds: ["event-1", "event-2", "event-3"],
  });
  assert.deepEqual(published, ["event-1", "event-2", "event-3"]);
  assert.deepEqual(await port.listPendingOutboxEvents(), []);
  assert.deepEqual(await relay.runOnce(), { status: "drained", publishedEventIds: [] });
  assert.equal(clockCalls, 3);
});

test("retries a failed publish with injected backoff then marks once", async () => {
  const port = await seededPort(1);
  let attempts = 0;
  const backoffs: number[] = [];
  const relay = new OutboxRelay({
    port,
    maxAttempts: 3,
    clock: () => "2026-07-16T00:00:01.000Z",
    publish: async () => {
      attempts += 1;
      if (attempts < 3) throw new Error("temporary");
    },
    backoff: async ({ attempt }) => {
      backoffs.push(attempt);
    },
  });
  assert.equal((await relay.runOnce()).status, "drained");
  assert.equal(attempts, 3);
  assert.deepEqual(backoffs, [1, 2]);
  assert.deepEqual(await port.listPendingOutboxEvents(), []);
});

test("bounded failure keeps the event pending and preserves later order", async () => {
  const port = await seededPort(2);
  const invoked: string[] = [];
  const relay: OutboxRelay = new OutboxRelay({
    port,
    maxAttempts: 2,
    clock: () => "2026-07-16T00:00:01.000Z",
    publish: async (input) => {
      invoked.push(input.eventId);
      throw new Error("offline");
    },
  });
  const result = await relay.runOnce();
  assert.equal(result.status, "failed");
  assert.deepEqual(invoked, ["event-1", "event-1"]);
  assert.deepEqual(
    (await port.listPendingOutboxEvents()).map((input) => input.eventId),
    ["event-1", "event-2"],
  );
});

test("graceful stop waits for the current event and stops at the boundary", async () => {
  const port = await seededPort(2);
  const invoked: string[] = [];
  const relay = new OutboxRelay({
    port,
    clock: () => "2026-07-16T00:00:01.000Z",
    publish: async (input) => {
      invoked.push(input.eventId);
      relay.requestStop();
    },
  });
  assert.deepEqual(await relay.runOnce(), {
    status: "stopped",
    publishedEventIds: ["event-1"],
  });
  assert.deepEqual(invoked, ["event-1"]);
  assert.deepEqual(
    (await port.listPendingOutboxEvents()).map((input) => input.eventId),
    ["event-2"],
  );
  relay.resume();
  assert.equal((await relay.runOnce()).status, "stopped");
});

test("rejects overlapping runs as an in-process worker lease", async () => {
  const port = await seededPort(1);
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const relay = new OutboxRelay({
    port,
    clock: () => "2026-07-16T00:00:01.000Z",
    publish: async () => gate,
  });
  const active = relay.runOnce();
  await assert.rejects(relay.runOnce(), (error: unknown) => {
    assert.ok(error instanceof OutboxRelayRejected);
    assert.equal(error.code, "relay_already_running");
    return true;
  });
  release?.();
  await active;
});

test("rejects invalid retry configuration", () => {
  assert.throws(
    () =>
      new OutboxRelay({
        port: new InMemoryPersistenceAdapter(),
        clock: () => "2026-07-16T00:00:01.000Z",
        publish: async () => undefined,
        maxAttempts: 0,
      }),
    (error: unknown) =>
      error instanceof OutboxRelayRejected && error.code === "invalid_configuration",
  );
  assert.throws(
    () =>
      new OutboxRelay({
        port: new InMemoryPersistenceAdapter(),
        clock: () => "2026-07-16T00:00:01.000Z",
        publish: async () => undefined,
        batchSize: 0,
      }),
    (error: unknown) =>
      error instanceof OutboxRelayRejected && error.code === "invalid_configuration",
  );
});

test("supports batched pending fetch and batch marking when batchSize and markOutboxEventsPublished are provided", async () => {
  const backing = await seededPort(3);
  const batchMarkCalls: string[][] = [];
  let singleMarkCalls = 0;
  let lastRequestedLimit: number | undefined;
  const port = {
    listPendingOutboxEvents: async (afterSequence?: number, limit?: number) => {
      lastRequestedLimit = limit;
      const all = await backing.listPendingOutboxEvents(afterSequence);
      return limit === undefined ? all : all.slice(0, limit);
    },
    markOutboxEventPublished: async (eventId: string, publishedAt: string) => {
      singleMarkCalls += 1;
      await backing.markOutboxEventPublished(eventId, publishedAt);
    },
    markOutboxEventsPublished: async (eventIds: readonly string[], publishedAt: string) => {
      batchMarkCalls.push([...eventIds]);
      for (const id of eventIds) {
        await backing.markOutboxEventPublished(id, publishedAt);
      }
    },
  };

  const published: string[] = [];
  const relay = new OutboxRelay({
    port,
    batchSize: 2,
    clock: () => "2026-07-16T00:00:01.000Z",
    publish: async (input) => {
      published.push(input.eventId);
    },
  });

  const first = await relay.runOnce();
  assert.deepEqual(first, { status: "drained", publishedEventIds: ["event-1", "event-2"] });
  assert.equal(lastRequestedLimit, 2);
  assert.equal(singleMarkCalls, 0);
  assert.deepEqual(batchMarkCalls, [["event-1", "event-2"]]);

  const second = await relay.runOnce();
  assert.deepEqual(second, { status: "drained", publishedEventIds: ["event-3"] });
  assert.deepEqual(batchMarkCalls, [["event-1", "event-2"], ["event-3"]]);
  assert.deepEqual(published, ["event-1", "event-2", "event-3"]);
});
