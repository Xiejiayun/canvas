import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  BoardDocument,
  BoardTransaction,
} from "@societas/board-schema";

import {
  InMemoryPersistenceAdapter,
  PersistenceRejected,
  type BoardSnapshotRecord,
  type CommitBoardTransactionInput,
  type IdempotencyRecord,
  type OutboxEvent,
} from "../src/index.js";

const ACCEPTED_AT = "2026-07-16T00:00:00.000Z";

function board(boardRevision: number, boardId = "board-1"): BoardDocument {
  return {
    id: boardId,
    projectId: "project-1",
    schemaVersion: 1,
    boardRevision,
    contextRevisionId: "context-1",
    elements: {},
    orderByParent: { root: [] },
    createdAt: ACCEPTED_AT,
    updatedAt: ACCEPTED_AT,
  };
}

function snapshot(sequence: number, boardId = "board-1"): BoardSnapshotRecord {
  return {
    snapshotId: `snapshot-${boardId}-${sequence}`,
    boardId,
    boardSequence: sequence,
    document: board(sequence, boardId),
    contentHash: `hash-${boardId}-${sequence}`,
    createdAt: ACCEPTED_AT,
    verified: true,
  };
}

function transaction(sequence: number, boardId = "board-1"): BoardTransaction {
  return {
    transactionId: `transaction-${boardId}-${sequence}`,
    boardId,
    actor: { actorId: "actor-1", actorType: "human" },
    source: "human",
    idempotencyKey: `key-${boardId}-${sequence}`,
    preconditions: [],
    operations: [],
    beforeBoardRevision: sequence - 1,
    afterBoardRevision: sequence,
    createdArtifactRevisionIds: [],
    acceptedAt: ACCEPTED_AT,
    boardSequence: sequence,
  };
}

function idempotency(sequence: number, boardId = "board-1"): IdempotencyRecord {
  return {
    scope: {
      tenantId: "tenant-1",
      actorId: "actor-1",
      operation: "board-command",
      boardId,
    },
    idempotencyKey: `key-${boardId}-${sequence}`,
    requestHash: `request-${boardId}-${sequence}`,
    result: { transactionId: `transaction-${boardId}-${sequence}` },
    createdAt: ACCEPTED_AT,
  };
}

function outbox(sequence: number, boardId = "board-1"): OutboxEvent {
  return {
    eventId: `event-${boardId}-${sequence}`,
    sequence,
    eventType: "board.transaction.accepted.v1",
    tenantId: "tenant-1",
    projectId: "project-1",
    boardId,
    actorId: "actor-1",
    correlationId: `correlation-${boardId}-${sequence}`,
    causationId: `command-${boardId}-${sequence}`,
    payload: { transactionId: `transaction-${boardId}-${sequence}` },
    createdAt: ACCEPTED_AT,
  };
}

function bundle(sequence: number, boardId = "board-1"): CommitBoardTransactionInput {
  return {
    snapshot: snapshot(sequence, boardId),
    transaction: transaction(sequence, boardId),
    idempotencyRecord: idempotency(sequence, boardId),
    outboxEvent: outbox(sequence, boardId),
  };
}

function expectRejected(
  promise: Promise<unknown>,
  code: PersistenceRejected["rejection"]["code"],
): Promise<void> {
  return assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof PersistenceRejected);
    assert.equal(error.rejection.code, code);
    return true;
  });
}

test("atomic commit persists snapshot, transaction, idempotency, and outbox", async () => {
  const adapter = new InMemoryPersistenceAdapter([snapshot(0)]);
  const input = bundle(1);
  await adapter.commitBoardTransaction(input);
  input.snapshot.document.boardRevision = 99;
  assert.equal((await adapter.getLatestBoardSnapshot("board-1"))?.boardSequence, 1);
  assert.equal((await adapter.getBoardTransaction("transaction-board-1-1"))?.boardSequence, 1);
  assert.equal(
    (
      await adapter.getIdempotencyRecord(input.idempotencyRecord.scope, "key-board-1-1")
    )?.requestHash,
    "request-board-1-1",
  );
  assert.deepEqual(
    (await adapter.listPendingOutboxEvents()).map((event) => event.eventId),
    ["event-board-1-1"],
  );
});

test("constructor seeds defensive revision-zero snapshots for bootstrap", async () => {
  const initial = snapshot(0);
  const adapter = new InMemoryPersistenceAdapter([initial]);
  initial.document.boardRevision = 99;
  assert.equal((await adapter.getLatestBoardSnapshot("board-1"))?.boardSequence, 0);
  await adapter.commitBoardTransaction(bundle(1));
  assert.equal((await adapter.getLatestBoardSnapshot("board-1"))?.boardSequence, 1);
});

test("same atomic bundle is idempotent without duplicate records", async () => {
  const adapter = new InMemoryPersistenceAdapter();
  await adapter.saveBoardSnapshot(snapshot(0));
  const input = bundle(1);
  await adapter.commitBoardTransaction(input);
  await adapter.commitBoardTransaction(input);
  assert.equal((await adapter.listBoardTransactions("board-1")).length, 1);
  assert.equal((await adapter.listPendingOutboxEvents()).length, 1);
});

test("conflicting idempotency reuse rejects atomically", async () => {
  const adapter = new InMemoryPersistenceAdapter();
  await adapter.saveBoardSnapshot(snapshot(0));
  const first = bundle(1);
  await adapter.commitBoardTransaction(first);
  const second = bundle(2);
  second.idempotencyRecord.scope = first.idempotencyRecord.scope;
  second.idempotencyRecord.idempotencyKey = first.idempotencyRecord.idempotencyKey;
  await expectRejected(adapter.commitBoardTransaction(second), "idempotency_key_reused");
  assert.equal((await adapter.getLatestBoardSnapshot("board-1"))?.boardSequence, 1);
  assert.equal((await adapter.getBoardTransaction("transaction-board-1-2")), undefined);
  assert.equal((await adapter.listPendingOutboxEvents()).length, 1);
});

test("misaligned atomic records leave every store unchanged", async () => {
  const adapter = new InMemoryPersistenceAdapter();
  await adapter.saveBoardSnapshot(snapshot(0));
  const input = bundle(1);
  input.outboxEvent.boardId = "other-board";
  await expectRejected(adapter.commitBoardTransaction(input), "invalid_record");
  assert.equal((await adapter.getLatestBoardSnapshot("board-1"))?.boardSequence, 0);
  assert.deepEqual(await adapter.listBoardTransactions("board-1"), []);
  assert.deepEqual(await adapter.listPendingOutboxEvents(), []);
  assert.equal(
    await adapter.getIdempotencyRecord(input.idempotencyRecord.scope, "key-board-1-1"),
    undefined,
  );
});

test("competing commits from one revision cannot both persist", async () => {
  const adapter = new InMemoryPersistenceAdapter([snapshot(0)]);
  const left = bundle(1);
  const right = bundle(1);
  right.snapshot.snapshotId = "snapshot-competing";
  right.transaction.transactionId = "transaction-competing";
  right.transaction.idempotencyKey = "key-competing";
  right.idempotencyRecord.idempotencyKey = "key-competing";
  right.idempotencyRecord.requestHash = "request-competing";
  right.outboxEvent.eventId = "event-competing";
  const results = await Promise.allSettled([
    adapter.commitBoardTransaction(left),
    adapter.commitBoardTransaction(right),
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.filter((result) => result.status === "rejected").length, 1);
  assert.equal((await adapter.listBoardTransactions("board-1")).length, 1);
  assert.equal((await adapter.listPendingOutboxEvents()).length, 1);
});

test("transaction and outbox reads are deterministically ordered", async () => {
  const adapter = new InMemoryPersistenceAdapter();
  await adapter.saveBoardSnapshot(snapshot(0, "board-a"));
  await adapter.saveBoardSnapshot(snapshot(0, "board-b"));
  for (let sequence = 1; sequence <= 12; sequence += 1) {
    const boardId = sequence % 2 === 0 ? "board-a" : "board-b";
    const boardSequence = Math.ceil(sequence / 2);
    const input = bundle(boardSequence, boardId);
    input.outboxEvent.sequence = 13 - sequence;
    await adapter.commitBoardTransaction(input);
  }
  assert.deepEqual(
    (await adapter.listBoardTransactions("board-a", 2)).map((item) => item.boardSequence),
    [3, 4, 5, 6],
  );
  assert.deepEqual(
    (await adapter.listPendingOutboxEvents(8)).map((event) => event.sequence),
    [9, 10, 11, 12],
  );
});

test("outbox publishing is idempotent and removes events from pending reads", async () => {
  const adapter = new InMemoryPersistenceAdapter();
  const event = outbox(1);
  await adapter.appendOutboxEvent(event);
  await adapter.markOutboxEventPublished(event.eventId, ACCEPTED_AT);
  await adapter.markOutboxEventPublished(event.eventId, ACCEPTED_AT);
  assert.deepEqual(await adapter.listPendingOutboxEvents(), []);
  await expectRejected(
    adapter.markOutboxEventPublished(event.eventId, "2026-07-16T00:00:01.000Z"),
    "conflicting_record",
  );
});

test("snapshot and idempotency repositories reject conflicting duplicate identities", async () => {
  const adapter = new InMemoryPersistenceAdapter();
  const firstSnapshot = snapshot(0);
  await adapter.saveBoardSnapshot(firstSnapshot);
  await adapter.saveBoardSnapshot(firstSnapshot);
  const changedSnapshot = snapshot(0);
  changedSnapshot.contentHash = "different";
  await expectRejected(adapter.saveBoardSnapshot(changedSnapshot), "conflicting_record");

  const firstRecord = idempotency(1);
  await adapter.saveIdempotencyRecord(firstRecord);
  await adapter.saveIdempotencyRecord(firstRecord);
  const changedRecord = idempotency(1);
  changedRecord.requestHash = "different";
  await expectRejected(adapter.saveIdempotencyRecord(changedRecord), "idempotency_key_reused");
});
