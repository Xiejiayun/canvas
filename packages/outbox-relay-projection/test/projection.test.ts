import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ROOT_PARENT,
  type BoardDocument,
  type BoardTransaction,
} from "@societas/board-schema";
import type { OutboxEvent } from "@societas/persistence-ports";

import {
  OutboxRelayProjectionRejected,
  createProjectionSink,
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

function transaction(sequence: number): BoardTransaction {
  return {
    transactionId: `transaction-${sequence}`,
    boardId: "board-1",
    actor: { actorId: "actor-1", actorType: "human" },
    source: "human",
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

function acceptedEvent(sequence: number): OutboxEvent {
  return {
    eventId: `event-${sequence}`,
    sequence,
    eventType: "board.transaction.accepted",
    tenantId: "tenant-1",
    projectId: "project-1",
    boardId: "board-1",
    actorId: "actor-1",
    correlationId: `correlation-${sequence}`,
    causationId: `causation-${sequence}`,
    payload: { transaction: transaction(sequence) as never },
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

test("drained events project a contiguous board read model", async () => {
  const sink = createProjectionSink();
  await sink.publish(acceptedEvent(2));
  await sink.publish(acceptedEvent(1));
  const readModel = sink.project({ baseDocument: baseDocument() });
  assert.equal(readModel.boardRevision, 2);
  assert.ok(readModel.document.elements["element-1"]);
  assert.ok(readModel.document.elements["element-2"]);
});

test("empty sink projects a deterministic empty read model", () => {
  const sink = createProjectionSink();
  const readModel = sink.project();
  assert.equal(readModel.boardRevision, 0);
  assert.deepEqual(readModel.document.elements, {});
});

test("at-least-once redelivery of the same event is idempotent", async () => {
  const sink = createProjectionSink();
  await sink.publish(acceptedEvent(1));
  await sink.publish(acceptedEvent(1));
  assert.equal(sink.collectedEvents().length, 1);
  const readModel = sink.project({ baseDocument: baseDocument() });
  assert.equal(readModel.boardRevision, 1);
});

test("collectedEvents returns defensive copies", async () => {
  const sink = createProjectionSink();
  await sink.publish(acceptedEvent(1));
  const first = sink.collectedEvents();
  (first[0] as OutboxEvent).eventType = "mutated";
  const second = sink.collectedEvents();
  assert.equal(second[0]?.eventType, "board.transaction.accepted");
});

test("redelivering an event id with a different body is rejected", async () => {
  const sink = createProjectionSink();
  await sink.publish(acceptedEvent(1));
  const corrupted: OutboxEvent = { ...acceptedEvent(1), sequence: 99 };
  await assert.rejects(
    () => sink.publish(corrupted),
    (error: unknown) => {
      assert.ok(error instanceof OutboxRelayProjectionRejected);
      assert.equal(error.rejection.code, "duplicate_event");
      assert.deepEqual(error.rejection.detail, { eventId: "event-1" });
      return true;
    },
  );
});

test("projection-time contract violations surface from the projector", async () => {
  const sink = createProjectionSink();
  const gap = acceptedEvent(2);
  await sink.publish(gap);
  assert.throws(() => sink.project({ baseDocument: baseDocument() }));
});
