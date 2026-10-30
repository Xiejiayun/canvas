import assert from "node:assert/strict";
import test from "node:test";

import type { BoardTransaction } from "@societas/board-schema";
import type { OutboxEvent } from "@societas/persistence-ports";
import {
  InMemoryUndoLineageStore,
  UndoLineageRejected,
} from "@societas/undo-lineage-store";

import {
  projectUndoLineageFromOutbox,
  UndoLineageProjectionRejected,
} from "../src/index.js";

const ACCEPTED_AT = "2026-07-16T00:00:00.000Z";

function transaction(
  transactionId: string,
  source: BoardTransaction["source"],
  boardSequence: number,
): BoardTransaction {
  return {
    transactionId,
    boardId: "board-1",
    actor: { actorId: "actor-1", actorType: "human" },
    source,
    idempotencyKey: `key-${transactionId}`,
    preconditions: [],
    operations: [],
    beforeBoardRevision: boardSequence - 1,
    afterBoardRevision: boardSequence,
    createdArtifactRevisionIds: [],
    acceptedAt: ACCEPTED_AT,
    boardSequence,
  };
}

function event(
  sequence: number,
  tx: BoardTransaction,
  requestedIntent?: string,
): OutboxEvent {
  return {
    eventId: `event-${sequence}`,
    sequence,
    eventType: "board.transaction.accepted",
    tenantId: "tenant-1",
    projectId: "project-1",
    boardId: tx.boardId,
    actorId: tx.actor.actorId,
    correlationId: `correlation-${sequence}`,
    causationId: `causation-${sequence}`,
    payload: (requestedIntent === undefined
      ? { transaction: tx }
      : { transaction: tx, requestedIntent }) as unknown as OutboxEvent["payload"],
    createdAt: ACCEPTED_AT,
  };
}

async function projectionRejection(
  action: () => Promise<unknown>,
): Promise<UndoLineageProjectionRejected> {
  try {
    await action();
  } catch (error) {
    assert.ok(error instanceof UndoLineageProjectionRejected);
    return error;
  }
  assert.fail("expected projection rejection");
}

test("empty stream yields an empty deterministic lineage store", async () => {
  const result = await projectUndoLineageFromOutbox([]);
  assert.deepEqual(result.projectedEventIds, []);
  assert.equal(await result.store.getLineage("missing"), undefined);
  assert.equal(await result.store.isUndone("missing"), false);
});

test("out-of-order original undo redo events fold by outbox sequence", async () => {
  const original = event(1, transaction("original-1", "human", 1));
  const undo = event(2, transaction("undo-1", "undo", 2), "undo:original-1");
  const redo = event(3, transaction("redo-1", "human", 3), "redo:original-1");
  const result = await projectUndoLineageFromOutbox([redo, original, undo]);
  assert.deepEqual(result.projectedEventIds, ["event-1", "event-2", "event-3"]);
  assert.deepEqual(await result.store.getLineage("original-1"), {
    originalTransactionId: "original-1",
    state: "redone",
    undoTransactionId: "undo-1",
    redoTransactionId: "redo-1",
  });
});

test("ordinary requestedIntent remains an active original transaction", async () => {
  const result = await projectUndoLineageFromOutbox([
    event(1, transaction("original-human", "human", 1), "Add a shape"),
    event(2, transaction("original-agent", "agent-apply", 2), "Create shape 2"),
  ]);
  assert.equal((await result.store.getLineage("original-human"))?.state, "active");
  assert.equal((await result.store.getLineage("original-agent"))?.state, "active");
});

test("trusted redo sources and repeated cycles replay without moving a later lineage backward", async () => {
  const events = [
    event(1, transaction("original", "human", 1)),
    event(2, transaction("undo1", "undo", 2), "undo:original"),
    event(3, transaction("redo1", "redo", 3), "redo:original"),
    event(4, transaction("undo2", "undo", 4), "undo:original"),
    event(5, transaction("redo2", "redo", 5), "redo:original"),
  ];
  const { store } = await projectUndoLineageFromOutbox(events);
  const latest = await store.getLineage("original");
  assert.equal(latest?.redoTransactionId, "redo2");
  await projectUndoLineageFromOutbox(events, { store });
  assert.deepEqual(await store.getLineage("original"), latest);
  await assert.rejects(projectUndoLineageFromOutbox([event(6, transaction("forged", "redo", 6))]), /redo transaction requires/);
});

test("non-transaction events and migration or system transactions are skipped", async () => {
  const nonTransaction = {
    ...event(1, transaction("ignored-event", "human", 1)),
    eventType: "artifact.created",
    payload: null,
  };
  const result = await projectUndoLineageFromOutbox([
    nonTransaction,
    event(2, transaction("migration-1", "migration", 2), "undo:ignored"),
    event(3, transaction("system-1", "system", 3), "redo:ignored"),
  ]);
  assert.deepEqual(result.projectedEventIds, []);
  assert.equal(await result.store.getLineage("migration-1"), undefined);
});

test("boundary validation rejects non-arrays, forbidden fields, and duplicates", async () => {
  assert.equal(
    (await projectionRejection(() => projectUndoLineageFromOutbox({}))).rejection.path,
    "$",
  );
  const withExtraEvent = {
    ...event(1, transaction("original-1", "human", 1)),
    commandId: "smuggled",
  };
  assert.equal(
    (await projectionRejection(() => projectUndoLineageFromOutbox([withExtraEvent])))
      .rejection.path,
    "$[0].commandId",
  );
  const withExtraPayload = event(1, transaction("original-1", "human", 1)) as OutboxEvent;
  (withExtraPayload.payload as Record<string, unknown>)["targetTransactionId"] = "smuggled";
  assert.equal(
    (await projectionRejection(() => projectUndoLineageFromOutbox([withExtraPayload])))
      .rejection.path,
    "$[0].payload.targetTransactionId",
  );
  const duplicate = event(1, transaction("original-2", "human", 2));
  duplicate.eventId = "different-event";
  assert.equal(
    (await projectionRejection(() =>
      projectUndoLineageFromOutbox([
        event(1, transaction("original-1", "human", 1)),
        duplicate,
      ]),
    )).rejection.path,
    "$[1].sequence",
  );
});

test("unsafe sequences and malformed accepted transactions carry JSONPath", async () => {
  const unsafe = event(1, transaction("original-1", "human", 1));
  unsafe.sequence = Number.MAX_SAFE_INTEGER + 1;
  assert.equal(
    (await projectionRejection(() => projectUndoLineageFromOutbox([unsafe])))
      .rejection.path,
    "$[0].sequence",
  );
  const malformed = event(1, transaction("original-1", "human", 1));
  delete (malformed.payload as { transaction?: Partial<BoardTransaction> }).transaction
    ?.transactionId;
  assert.equal(
    (await projectionRejection(() => projectUndoLineageFromOutbox([malformed])))
      .rejection.path,
    "$[0].payload.transaction.transactionId",
  );
});

test("reserved intent prefix mismatch is rejected at requestedIntent", async () => {
  const cases = [
    event(1, transaction("human-undo", "human", 1), "undo:original-1"),
    event(1, transaction("undo-redo", "undo", 1), "redo:original-1"),
    event(1, transaction("undo-ordinary", "undo", 1), "Undo the last shape"),
  ];
  for (const value of cases) {
    const rejection = await projectionRejection(() =>
      projectUndoLineageFromOutbox([value]),
    );
    assert.equal(rejection.rejection.code, "unsupported_value");
    assert.equal(rejection.rejection.path, "$[0].payload.requestedIntent");
  }
});

test("empty undo and redo targets are rejected as malformed", async () => {
  for (const value of [
    event(1, transaction("undo-1", "undo", 1), "undo:"),
    event(1, transaction("redo-1", "human", 1), "redo:"),
    event(1, transaction("migration-1", "migration", 1), "undo:"),
  ]) {
    const rejection = await projectionRejection(() =>
      projectUndoLineageFromOutbox([value]),
    );
    assert.equal(rejection.rejection.code, "invalid_value");
    assert.equal(rejection.rejection.path, "$[0].payload.requestedIntent");
  }
});

test("unknown or illegal lineage transitions surface store rejections", async () => {
  await assert.rejects(
    projectUndoLineageFromOutbox([
      event(1, transaction("undo-1", "undo", 1), "undo:missing"),
    ]),
    (error: unknown) =>
      error instanceof UndoLineageRejected &&
      error.rejection.code === "lineage_target_unknown",
  );
  await assert.rejects(
    projectUndoLineageFromOutbox([
      event(1, transaction("original-1", "human", 1)),
      event(2, transaction("undo-1", "undo", 2), "undo:original-1"),
      event(3, transaction("undo-2", "undo", 3), "undo:original-1"),
    ]),
    (error: unknown) =>
      error instanceof UndoLineageRejected && error.rejection.code === "lineage_conflict",
  );
});

test("an injected lineage store supports deterministic seeded replay", async () => {
  const store = new InMemoryUndoLineageStore();
  await store.registerOriginal({ originalTransactionId: "original-1" });
  const result = await projectUndoLineageFromOutbox(
    [event(2, transaction("undo-1", "undo", 2), "undo:original-1")],
    { store },
  );
  assert.equal(result.store, store);
  assert.equal(await store.isUndone("original-1"), true);
});
