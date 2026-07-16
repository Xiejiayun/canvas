import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ROOT_PARENT,
  type BoardDocument,
  type BoardTransaction,
} from "@societas/board-schema";
import type { OutboxEvent } from "@societas/persistence-ports";

import {
  OutboxProjectionRejected,
  projectBoardReadModelFromOutbox,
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

function expectRejected(
  invoke: () => unknown,
  code: OutboxProjectionRejected["rejection"]["code"],
  path: string,
): void {
  assert.throws(invoke, (error: unknown) => {
    assert.ok(error instanceof OutboxProjectionRejected);
    assert.equal(error.rejection.code, code);
    assert.equal(error.rejection.path, path);
    return true;
  });
}

test("out-of-order accepted events project a contiguous board read model", () => {
  const result = projectBoardReadModelFromOutbox(
    [acceptedEvent(2), acceptedEvent(1)],
    { readModelOptions: { baseDocument: baseDocument() } },
  );
  assert.equal(result.readModel.boardRevision, 2);
  assert.deepEqual(result.projectedEventIds, ["event-1", "event-2"]);
  assert.deepEqual(
    result.transactions.map((tx) => tx.transactionId),
    ["transaction-1", "transaction-2"],
  );
  assert.ok(result.readModel.document.elements["element-1"]);
  assert.ok(result.readModel.document.elements["element-2"]);
});

test("non-accepted event types are ignored, not rejected", () => {
  const unrelated: OutboxEvent = {
    ...acceptedEvent(9),
    eventId: "event-unrelated",
    eventType: "board.snapshot.compacted",
    payload: { note: "not a transaction" },
  };
  const result = projectBoardReadModelFromOutbox(
    [unrelated, acceptedEvent(1)],
    { readModelOptions: { baseDocument: baseDocument() } },
  );
  assert.deepEqual(result.projectedEventIds, ["event-1"]);
  assert.equal(result.readModel.boardRevision, 1);
});

test("empty stream yields a deterministic empty read model", () => {
  const result = projectBoardReadModelFromOutbox([]);
  assert.equal(result.readModel.boardRevision, 0);
  assert.deepEqual(result.projectedEventIds, []);
  assert.deepEqual(result.transactions, []);
});

test("non-array input is rejected with JSONPath", () => {
  expectRejected(
    () => projectBoardReadModelFromOutbox({} as never),
    "invalid_type",
    "$",
  );
});

test("unknown envelope fields are rejected", () => {
  const bad = { ...acceptedEvent(1), rogue: true } as never;
  expectRejected(
    () => projectBoardReadModelFromOutbox([bad]),
    "forbidden_field",
    "$[0].rogue",
  );
});

test("missing payload transaction is rejected", () => {
  const bad = { ...acceptedEvent(1), payload: {} } as never;
  expectRejected(
    () => projectBoardReadModelFromOutbox([bad]),
    "missing_required_field",
    "$[0].payload.transaction",
  );
});

test("duplicate sequences are rejected", () => {
  const dup = { ...acceptedEvent(1), eventId: "event-dup" } as OutboxEvent;
  expectRejected(
    () => projectBoardReadModelFromOutbox([acceptedEvent(1), dup]),
    "invalid_value",
    "$[1].sequence",
  );
});

test("duplicate event ids are rejected", () => {
  const dup = { ...acceptedEvent(2), eventId: "event-1" } as OutboxEvent;
  expectRejected(
    () => projectBoardReadModelFromOutbox([acceptedEvent(1), dup]),
    "invalid_value",
    "$[1].eventId",
  );
});

test("negative sequence is rejected as an unsafe value", () => {
  const bad = { ...acceptedEvent(1), sequence: -1 } as never;
  expectRejected(
    () => projectBoardReadModelFromOutbox([bad]),
    "invalid_value",
    "$[0].sequence",
  );
});
