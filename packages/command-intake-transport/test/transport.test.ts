import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ROOT_PARENT,
  type BoardDocument,
} from "@societas/board-schema";
import {
  BoardService,
  type ApplyCommandContext,
} from "@societas/board-service";
import {
  InMemoryPersistenceAdapter,
  type BoardSnapshotRecord,
} from "@societas/persistence-ports";

import { handleBoardCommandRequest } from "../src/index.js";

const ACCEPTED_AT = "2026-07-16T17:00:00.000Z";
const PATH = "/api/boards/board-1/commands";

function board(): BoardDocument {
  return {
    id: "board-1",
    projectId: "project-1",
    schemaVersion: 1,
    boardRevision: 0,
    contextRevisionId: "context-1",
    elements: {},
    orderByParent: { [ROOT_PARENT]: [] },
    createdAt: ACCEPTED_AT,
    updatedAt: ACCEPTED_AT,
  };
}

function snapshot(): BoardSnapshotRecord {
  return {
    snapshotId: "snapshot-0",
    boardId: "board-1",
    boardSequence: 0,
    document: board(),
    contentHash: "initial-hash",
    createdAt: ACCEPTED_AT,
    verified: true,
  };
}

function context(sequence: number): ApplyCommandContext {
  return {
    tenantId: "tenant-1",
    actor: { actorId: "user-1", actorType: "human" },
    transactionId: `transaction-${sequence}`,
    acceptedAt: ACCEPTED_AT,
    snapshotId: `snapshot-${sequence}`,
    outboxEventId: `outbox-${sequence}`,
    outboxSequence: sequence,
    correlationId: `correlation-${sequence}`,
    source: "human",
  };
}

function request(body: unknown): Record<string, unknown> {
  return { method: "POST", path: PATH, body };
}

function commandBody(
  sequence: number,
  expectedRevision: number,
  operations: Record<string, unknown>[],
): Record<string, unknown> {
  return {
    commandId: `command-${sequence}`,
    boardId: "board-1",
    requestedIntent: `Transport command ${sequence}`,
    idempotencyKey: `idempotency-${sequence}`,
    baseBoardRevision: expectedRevision,
    preconditions: [
      {
        entityType: "board",
        entityId: "board-1",
        expectedRevision,
      },
    ],
    operations,
    clientTimestamp: ACCEPTED_AT,
  };
}

function frame(id: string): Record<string, unknown> {
  return {
    id,
    type: "frame",
    schemaVersion: 1,
    transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 },
    opacity: 1,
    visible: true,
    locked: false,
    width: 400,
    height: 300,
    clipContent: false,
  };
}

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

test("accepts create, reorder, and reparent transport requests", async () => {
  const adapter = new InMemoryPersistenceAdapter([snapshot()]);
  const service = new BoardService(adapter);
  const create = await handleBoardCommandRequest(
    request(
      commandBody(1, 0, [
        {
          operationId: "create-frame-a",
          schemaVersion: 1,
          type: "createElement",
          element: frame("frame-a"),
        },
        {
          operationId: "create-frame-b",
          schemaVersion: 1,
          type: "createElement",
          element: frame("frame-b"),
        },
        {
          operationId: "create-child-a",
          schemaVersion: 1,
          type: "createElement",
          element: shape("child-a"),
          parentId: "frame-a",
          index: 0,
        },
        {
          operationId: "create-child-b",
          schemaVersion: 1,
          type: "createElement",
          element: shape("child-b"),
          parentId: "frame-a",
          index: 1,
        },
      ]),
    ),
    { boardService: service, applyContext: context(1) },
  );
  assert.equal(create.statusCode, 200);
  assert.equal("transaction" in create.body, true);

  const reorder = await handleBoardCommandRequest(
    request(
      commandBody(2, 1, [
        {
          operationId: "reorder-frame-a",
          schemaVersion: 1,
          type: "reorderChildren",
          parentKey: "frame-a",
          orderedChildIds: ["child-b", "child-a"],
        },
      ]),
    ),
    { boardService: service, applyContext: context(2) },
  );
  assert.equal(reorder.statusCode, 200);

  const reparent = await handleBoardCommandRequest(
    request(
      commandBody(3, 2, [
        {
          operationId: "reparent-child-b",
          schemaVersion: 1,
          type: "reparentElements",
          moves: [{ elementId: "child-b", newParentId: "frame-b", index: 0 }],
        },
      ]),
    ),
    { boardService: service, applyContext: context(3) },
  );
  assert.equal(reparent.statusCode, 200);

  const latest = await adapter.getLatestBoardSnapshot("board-1");
  assert.equal(latest?.boardSequence, 3);
  assert.deepEqual(latest?.document.orderByParent[ROOT_PARENT], [
    "frame-a",
    "frame-b",
  ]);
  assert.deepEqual(latest?.document.orderByParent["frame-a"], ["child-a"]);
  assert.deepEqual(latest?.document.orderByParent["frame-b"], ["child-b"]);
  assert.equal(latest?.document.elements["child-b"]?.parentId, "frame-b");
});

test("maps closed envelope failures to 400", async () => {
  const service = new BoardService(new InMemoryPersistenceAdapter([snapshot()]));
  const validBody = commandBody(1, 0, [
    {
      operationId: "create-shape",
      schemaVersion: 1,
      type: "createElement",
      element: shape("shape-1"),
    },
  ]);
  const cases: Array<{ raw: unknown; path: string }> = [
    { raw: { method: "POST", path: PATH }, path: "$.body" },
    {
      raw: { method: "POST", path: PATH, body: validBody, headers: {} },
      path: "$.headers",
    },
    { raw: { method: 42, path: PATH, body: validBody }, path: "$.method" },
    { raw: { method: "GET", path: PATH, body: validBody }, path: "$.method" },
    {
      raw: { method: "POST", path: "/api/boards//commands", body: validBody },
      path: "$.path",
    },
    {
      raw: {
        method: "POST",
        path: "/api/boards/other-board/commands",
        body: validBody,
      },
      path: "$.body.boardId",
    },
  ];

  for (const [index, entry] of cases.entries()) {
    const response = await handleBoardCommandRequest(entry.raw, {
      boardService: service,
      applyContext: context(index + 1),
    });
    assert.equal(response.statusCode, 400);
    assert.equal("rejection" in response.body, true);
    if (!("rejection" in response.body)) continue;
    assert.equal(response.body.rejection.code, "invalid_request");
    assert.equal(response.body.rejection.detail?.["path"], entry.path);
  }
});

test("maps a parsed but invalid command body to 422", async () => {
  const service = new BoardService(new InMemoryPersistenceAdapter([snapshot()]));
  const response = await handleBoardCommandRequest(
    request(
      commandBody(1, 0, [
        {
          operationId: "unsupported-operation",
          schemaVersion: 1,
          type: "moveElement",
        },
      ]),
    ),
    { boardService: service, applyContext: context(1) },
  );

  assert.equal(response.statusCode, 422);
  assert.equal("rejection" in response.body, true);
  if (!("rejection" in response.body)) return;
  assert.equal(response.body.rejection.code, "unsupported_value");
  assert.equal(
    response.body.rejection.detail?.["path"],
    "$.operations[0].type",
  );
});

test("maps stale board preconditions to a 409 conflict", async () => {
  const adapter = new InMemoryPersistenceAdapter([snapshot()]);
  const service = new BoardService(adapter);
  const accepted = await handleBoardCommandRequest(
    request(
      commandBody(1, 0, [
        {
          operationId: "create-shape",
          schemaVersion: 1,
          type: "createElement",
          element: shape("shape-1"),
        },
      ]),
    ),
    { boardService: service, applyContext: context(1) },
  );
  assert.equal(accepted.statusCode, 200);

  const conflict = await handleBoardCommandRequest(
    request(
      commandBody(2, 0, [
        {
          operationId: "update-shape",
          schemaVersion: 1,
          type: "updateElementFields",
          elementId: "shape-1",
          fields: { opacity: 0.5 },
        },
      ]),
    ),
    { boardService: service, applyContext: context(2) },
  );

  assert.equal(conflict.statusCode, 409);
  assert.equal("rejection" in conflict.body, true);
  if (!("rejection" in conflict.body)) return;
  assert.equal(conflict.body.rejection.code, "precondition_failed");
  assert.equal((await adapter.getLatestBoardSnapshot("board-1"))?.boardSequence, 1);
});
