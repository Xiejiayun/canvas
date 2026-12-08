import assert from "node:assert/strict";
import test from "node:test";

import {
  ROOT_PARENT,
  type BoardDocument,
  type BoardTransaction,
} from "@societas/board-schema";
import { OutboxProjectionRejected } from "@societas/outbox-projection";
import type { OutboxRelayPort } from "@societas/outbox-relay";
import {
  InMemoryPersistenceAdapter,
  type OutboxEvent,
  type OutboxEventDraft,
} from "@societas/persistence-ports";
import { UndoLineageProjectionRejected } from "@societas/undo-lineage-projection";
import { UndoLineageRejected } from "@societas/undo-lineage-store";

import {
  OutboxRelayProjectionPump,
  OutboxRelayPumpRejected,
} from "../src/index.js";

function shape(id: string): Record<string, unknown> {
  return {
    id,
    type: "shape",
    schemaVersion: 1,
    transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 },
    opacity: 1,
    visible: true,
    locked: false,
    shape: "rectangle",
    width: 100,
    height: 80,
  };
}

function transaction(
  sequence: number,
  source: BoardTransaction["source"] = "human",
): BoardTransaction {
  return {
    transactionId: `transaction-${sequence}`,
    boardId: "board-1",
    actor: { actorId: "actor-1", actorType: "human" },
    source,
    idempotencyKey: `idempotency-${sequence}`,
    preconditions: [],
    operations: [
      {
        operationId: `operation-${sequence}`,
        schemaVersion: 1,
        type: "createElement",
        element: shape(`element-${sequence}`) as never,
      },
    ],
    beforeBoardRevision: sequence - 1,
    afterBoardRevision: sequence,
    createdArtifactRevisionIds: [],
    acceptedAt: `2026-07-16T14:00:0${sequence}.000Z`,
    boardSequence: sequence,
  };
}

function event(
  sequence: number,
  source: BoardTransaction["source"] = "human",
  requestedIntent?: string,
): OutboxEventDraft {
  const tx = transaction(sequence, source);
  return {
    eventId: `event-${sequence}`,
    eventType: "board.transaction.accepted",
    tenantId: "tenant-1",
    projectId: "project-1",
    boardId: "board-1",
    actorId: "actor-1",
    correlationId: `correlation-${sequence}`,
    causationId: `causation-${sequence}`,
    payload: (requestedIntent === undefined
      ? { transaction: tx }
      : { transaction: tx, requestedIntent }) as unknown as OutboxEvent["payload"],
    createdAt: `2026-07-16T14:00:0${sequence}.000Z`,
  };
}

function baseDocument(): BoardDocument {
  return {
    id: "board-1",
    projectId: "project-1",
    schemaVersion: 1,
    boardRevision: 0,
    contextRevisionId: "context-1",
    elements: {},
    orderByParent: { [ROOT_PARENT]: [] },
    createdAt: "2026-07-16T14:00:00.000Z",
    updatedAt: "2026-07-16T14:00:00.000Z",
  };
}

function boardEvent(boardId: string, revision: number, intent?: "undo" | "redo"): OutboxEventDraft {
  const value = event(revision, intent === "undo" ? "undo" : "human");
  const tx = transaction(revision, intent === "undo" ? "undo" : "human");
  tx.boardId = boardId;
  tx.transactionId = `${boardId}:transaction-${revision}`;
  tx.operations = [{
    operationId: `${boardId}:operation-${revision}`, schemaVersion: 1, type: "createElement",
    element: shape(`${boardId}:element-${revision}`) as never,
  }];
  return {
    ...value, eventId: `${boardId}:event-${revision}`, projectId: `project:${boardId}`, boardId,
    payload: { transaction: tx, ...(intent === undefined ? {} : { requestedIntent: `${intent}:${boardId}:transaction-1` }) } as unknown as OutboxEvent["payload"],
  };
}

function pump(
  port: OutboxRelayPort,
  options: { maxAttempts?: number } = {},
): OutboxRelayProjectionPump {
  return new OutboxRelayProjectionPump({
    port,
    clock: () => "2026-07-16T15:00:00.000Z",
    boardProjectionOptions: { readModelOptions: { baseDocument: baseDocument() } },
    ...(options.maxAttempts === undefined ? {} : { maxAttempts: options.maxAttempts }),
  });
}

test("empty source drains as a deterministic no-op", async () => {
  const subject = pump(new InMemoryPersistenceAdapter());
  assert.deepEqual(await subject.drain(), {
    status: "drained",
    publishedEventIds: [],
    allPublishedEventIds: [],
  });
  assert.deepEqual(subject.snapshot().collectedEventIds, []);
  assert.equal(subject.snapshot().boardReadModel.boardRevision, 0);
});

test("interleaved canvas events drain and recover without mixing board revisions", async () => {
  const port = new InMemoryPersistenceAdapter();
  const first = await port.appendOutboxEvent(event(1));
  const other = event(1);
  other.eventId = "other-board-event";
  other.boardId = "board-2";
  const otherTransaction = (other.payload as Record<string, unknown>)["transaction"] as BoardTransaction;
  otherTransaction.boardId = "board-2";
  otherTransaction.transactionId = "other-board-transaction";
  const second = await port.appendOutboxEvent(other);
  const third = await port.appendOutboxEvent(event(2));
  const subject = pump(port);
  assert.equal((await subject.drain()).status, "drained");
  const snapshot = subject.snapshot();
  assert.equal(snapshot.boardReadModels.get("board-1")?.boardRevision, 2);
  assert.equal(snapshot.boardReadModels.get("board-2")?.boardRevision, 1);
  assert.equal(snapshot.boardReadModels.get("board-2")?.document.elements["element-2"], undefined);
  const recovered = pump(new InMemoryPersistenceAdapter());
  await recovered.recover([first, second, third]);
  assert.equal(recovered.snapshot().boardReadModels.get("board-1")?.boardRevision, 2);
  assert.equal(recovered.snapshot().boardReadModels.get("board-2")?.boardRevision, 1);
  assert.equal((await recovered.drain()).status, "drained");
});

test("one drain projects a sorted batch and advances the cursor", async () => {
  const port = new InMemoryPersistenceAdapter();
  await port.appendOutboxEvent(event(1));
  await port.appendOutboxEvent(event(2, "undo", "undo:transaction-1"));
  await port.appendOutboxEvent(event(3, "human", "redo:transaction-1"));
  const subject = pump(port);
  const result = await subject.drain();
  assert.equal(result.status, "drained");
  assert.deepEqual(result.publishedEventIds, ["event-1", "event-2", "event-3"]);
  assert.deepEqual(result.cursor, { eventId: "event-3", sequence: 3 });
  const snapshot = subject.snapshot();
  assert.deepEqual(snapshot.collectedEventIds, ["event-1", "event-2", "event-3"]);
  assert.equal(snapshot.boardReadModel.boardRevision, 3);
  assert.equal((await snapshot.lineageStore.getLineage("transaction-1"))?.state, "redone");
});

test("a second drain projects only newly pending events", async () => {
  const port = new InMemoryPersistenceAdapter();
  await port.appendOutboxEvent(event(1));
  const subject = pump(port);
  assert.deepEqual((await subject.drain()).publishedEventIds, ["event-1"]);
  await port.appendOutboxEvent(event(2));
  assert.deepEqual((await subject.drain()).publishedEventIds, ["event-2"]);
  assert.deepEqual(subject.snapshot().collectedEventIds, ["event-1", "event-2"]);
  assert.deepEqual((await subject.drain()).publishedEventIds, []);
});

test("recovery hydrates published history before projecting a new pending event", async () => {
  const port = new InMemoryPersistenceAdapter();
  const first = await port.appendOutboxEvent(event(1));
  await port.markOutboxEventPublished(first.eventId, "2026-07-16T15:00:00.000Z");
  await port.appendOutboxEvent(event(2));

  const subject = pump(port);
  await subject.recover([{ ...first, publishedAt: "2026-07-16T15:00:00.000Z" }]);
  const result = await subject.drain();

  assert.equal(result.status, "drained");
  assert.deepEqual(result.publishedEventIds, ["event-2"]);
  assert.deepEqual(subject.snapshot().collectedEventIds, ["event-1", "event-2"]);
  assert.equal(subject.snapshot().boardReadModel.boardRevision, 2);
});

test("interleaved boards retain separate projections and one global cursor across restart", async () => {
  const port = new InMemoryPersistenceAdapter();
  const first = await port.appendOutboxEvent(boardEvent("board-a", 1));
  await port.appendOutboxEvent(boardEvent("board-b", 1));
  await port.appendOutboxEvent(boardEvent("board-a", 2, "undo"));
  await port.appendOutboxEvent(boardEvent("board-b", 2, "undo"));
  const subject = new OutboxRelayProjectionPump({ port, clock: () => "2026-07-16T15:00:00.000Z" });
  const drained = await subject.drain();
  assert.equal(drained.status, "drained");
  assert.deepEqual(drained.cursor, { eventId: "board-b:event-2", sequence: 4 });
  assert.equal(subject.snapshot().boardReadModel.document.id, "board-b");
  assert.deepEqual([...subject.snapshot().boardReadModels.keys()].sort(), ["board-a", "board-b"]);
  assert.throws(() => subject.snapshot("missing-board"), /Unknown board/);
  for (const boardId of ["board-a", "board-b"]) {
    const snapshot = subject.snapshot(boardId);
    assert.equal(snapshot.boardReadModel.document.id, boardId);
    assert.equal(snapshot.boardReadModel.boardRevision, 2);
    assert.deepEqual(Object.keys(snapshot.boardReadModel.document.elements), [`${boardId}:element-1`, `${boardId}:element-2`]);
    assert.deepEqual(snapshot.collectedEventIds, drained.publishedEventIds);
    assert.deepEqual(snapshot.cursor, drained.cursor);
    assert.equal(await snapshot.lineageStore.isUndone(`${boardId}:transaction-1`), true);
  }
  delete subject.snapshot("board-a").boardReadModel.document.elements["board-a:element-1"];
  assert.ok(subject.snapshot("board-a").boardReadModel.document.elements["board-a:element-1"]);
  await subject.recover([first]);
  await assert.rejects(subject.recover([{ ...first, boardId: "board-b" }]), (error: unknown) =>
    error instanceof OutboxRelayPumpRejected && error.rejection.code === "duplicate_event");
  await assert.rejects(subject.recover([{ ...first, eventId: "late-event", sequence: 4 }]), (error: unknown) =>
    error instanceof OutboxRelayPumpRejected && error.rejection.code === "non_monotonic_sequence");
  assert.deepEqual(subject.snapshot("board-a").cursor, drained.cursor);

  const restarted = new OutboxRelayProjectionPump({ port, clock: () => "2026-07-16T15:00:00.000Z" });
  await restarted.recover(await port.listOutboxEventsAfter());
  for (const boardId of ["board-a", "board-b"]) {
    assert.deepEqual(restarted.snapshot(boardId).boardReadModel.document, subject.snapshot(boardId).boardReadModel.document);
  }
  await port.appendOutboxEvent(boardEvent("board-b", 3, "redo"));
  const resumed = await restarted.drain();
  assert.equal(resumed.status, "drained");
  assert.deepEqual(resumed.publishedEventIds, ["board-b:event-3"]);
  assert.deepEqual(resumed.cursor, { eventId: "board-b:event-3", sequence: 5 });
  assert.equal(restarted.snapshot("board-a").boardReadModel.boardRevision, 2);
  assert.equal(restarted.snapshot("board-b").boardReadModel.boardRevision, 3);
  assert.equal(await restarted.snapshot("board-a").lineageStore.isUndone("board-a:transaction-1"), true);
  assert.equal(await restarted.snapshot("board-b").lineageStore.isUndone("board-b:transaction-1"), false);
});

test("a configured board base and entity state are never copied to another board", async () => {
  const port = new InMemoryPersistenceAdapter();
  await port.appendOutboxEvent(boardEvent("board-1", 1));
  await port.appendOutboxEvent(boardEvent("board-2", 1));
  const subject = new OutboxRelayProjectionPump({ port, clock: () => "2026-07-16T15:00:00.000Z",
    boardProjectionOptions: { readModelOptions: { baseDocument: baseDocument(), entityStates: [{ entityType: "context", entityId: "context-1", revisionId: "private-context-revision" }] } },
  });
  assert.equal((await subject.drain()).status, "drained");
  assert.equal(subject.snapshot("board-1").boardReadModel.document.projectId, "project-1");
  assert.equal(subject.snapshot("board-1").boardReadModel.entityRevisionId("context", "context-1"), "private-context-revision");
  assert.equal(subject.snapshot("board-2").boardReadModel.document.id, "board-2");
  assert.equal(subject.snapshot("board-2").boardReadModel.entityRevisionId("context", "context-1"), undefined);
});

test("non-board receipts preserve every board and a mismatched board envelope advances none", async () => {
  const port = new InMemoryPersistenceAdapter();
  const first = boardEvent("board-a", 1);
  delete first.boardId;
  await port.appendOutboxEvent(first);
  await port.appendOutboxEvent({ ...boardEvent("board-a", 1), eventId: "task-event", eventType: "agent.task.changed", payload: {} });
  await port.appendOutboxEvent(boardEvent("board-b", 1));
  const subject = new OutboxRelayProjectionPump({ port, clock: () => "2026-07-16T15:00:00.000Z" });
  const drained = await subject.drain();
  assert.equal(drained.status, "drained");
  assert.deepEqual(subject.snapshot("board-a").collectedEventIds, ["board-a:event-1", "task-event", "board-b:event-1"]);
  assert.equal(subject.snapshot("board-a").boardReadModel.boardRevision, 1);
  assert.equal(subject.snapshot("board-b").boardReadModel.boardRevision, 1);
  await port.appendOutboxEvent({ ...boardEvent("board-a", 2), boardId: "board-b" });
  const failed = await subject.drain();
  assert.equal(failed.status, "failed");
  assert.match(String(failed.error), /event boardId must match its transaction boardId/);
  assert.deepEqual(failed.cursor, drained.cursor);
  assert.equal(subject.snapshot("board-a").boardReadModel.boardRevision, 1);
  assert.equal(subject.snapshot("board-b").boardReadModel.boardRevision, 1);
  assert.equal(await subject.snapshot("board-a").lineageStore.getLineage("board-a:transaction-2"), undefined);
});

test("mark retry redelivers publish without double projection", async () => {
  const delegate = new InMemoryPersistenceAdapter();
  await delegate.appendOutboxEvent(event(1));
  let markAttempts = 0;
  const port: OutboxRelayPort = {
    listPendingOutboxEvents: (afterSequence) =>
      delegate.listPendingOutboxEvents(afterSequence),
    markOutboxEventPublished: async (eventId, publishedAt) => {
      markAttempts += 1;
      if (markAttempts === 1) throw new Error("temporary mark failure");
      await delegate.markOutboxEventPublished(eventId, publishedAt);
    },
  };
  const subject = pump(port, { maxAttempts: 2 });
  const result = await subject.drain();
  assert.equal(result.status, "drained");
  assert.equal(markAttempts, 2);
  assert.deepEqual(subject.snapshot().collectedEventIds, ["event-1"]);
  assert.equal(subject.snapshot().boardReadModel.boardRevision, 1);
});

test("projection rejection is preserved as the failed result error", async () => {
  const port = new InMemoryPersistenceAdapter();
  const malformed = event(1);
  malformed.payload = {};
  await port.appendOutboxEvent(malformed);
  const result = await pump(port).drain();
  assert.equal(result.status, "failed");
  assert.ok(result.error instanceof OutboxProjectionRejected);
  assert.deepEqual(result.publishedEventIds, []);
});

test("lineage projection and store conflicts preserve original error identity", async () => {
  const mismatchPort = new InMemoryPersistenceAdapter();
  await mismatchPort.appendOutboxEvent(event(1, "undo"));
  const mismatch = await pump(mismatchPort).drain();
  assert.equal(mismatch.status, "failed");
  assert.ok(mismatch.error instanceof UndoLineageProjectionRejected);

  const conflictPort = new InMemoryPersistenceAdapter();
  await conflictPort.appendOutboxEvent(event(1));
  await conflictPort.appendOutboxEvent(event(2, "undo", "undo:transaction-1"));
  await conflictPort.appendOutboxEvent(event(3, "undo", "undo:transaction-1"));
  const subject = pump(conflictPort);
  const conflict = await subject.drain();
  assert.equal(conflict.status, "failed");
  assert.ok(conflict.error instanceof UndoLineageRejected);
  assert.deepEqual(conflict.publishedEventIds, ["event-1", "event-2"]);
  assert.deepEqual(conflict.cursor, { eventId: "event-2", sequence: 2 });
});

test("non-monotonic new events fail without moving the cursor", async () => {
  const first: OutboxEvent = { ...event(1), sequence: 1 };
  const older: OutboxEvent = { ...event(1), eventId: "event-older", sequence: 1 };
  let reads = 0;
  const port: OutboxRelayPort = {
    listPendingOutboxEvents: async () => reads++ === 0 ? [first] : [older],
    markOutboxEventPublished: async () => undefined,
  };
  const seeded = pump(port);
  await seeded.drain();
  const result = await seeded.drain();
  assert.equal(result.status, "failed");
  assert.ok(result.error instanceof OutboxRelayPumpRejected);
  assert.deepEqual(result.cursor, { eventId: "event-1", sequence: 1 });
});

test("recover scales linearly across large histories and bounds retained event history", async () => {
  const port = new InMemoryPersistenceAdapter();
  const events: OutboxEvent[] = [];
  for (let seq = 1; seq <= 250; seq += 1) {
    const draft = event(seq);
    const tx = (draft.payload as Record<string, unknown>)["transaction"] as BoardTransaction;
    tx.acceptedAt = `2026-07-16T14:00:${String(seq % 60).padStart(2, "0")}.000Z`;
    draft.createdAt = tx.acceptedAt;
    events.push({ ...draft, sequence: seq });
  }
  const subject = new OutboxRelayProjectionPump({
    port,
    clock: () => "2026-07-16T15:00:00.000Z",
    boardProjectionOptions: { readModelOptions: { baseDocument: baseDocument() } },
    maxRetainedEventHistory: 50,
  });
  await subject.recover(events);
  const snap = subject.snapshot();
  assert.equal(snap.boardReadModel.boardRevision, 250);
  assert.equal(Object.keys(snap.boardReadModel.document.elements).length, 250);
  assert.equal(snap.collectedEventIds.length, 50);
  assert.equal(snap.collectedEventIds[0], "event-201");
  assert.equal(snap.collectedEventIds[49], "event-250");
  assert.deepEqual(snap.cursor, { eventId: "event-250", sequence: 250 });
});
