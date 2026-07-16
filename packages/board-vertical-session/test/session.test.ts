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

import { runBoardSession } from "../src/index.js";

const ACCEPTED_AT = "2026-07-16T16:00:00.000Z";

interface SnapshotView {
  snapshotId: string;
  boardId: string;
  boardSequence: number;
  document: BoardDocument;
  contentHash: string;
  createdAt: string;
  verified: true;
}

interface IdempotencyView {
  idempotencyKey: string;
}

function emptyBoard(): BoardDocument {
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

function snapshot(document: BoardDocument): SnapshotView {
  return {
    snapshotId: `snapshot-${document.boardRevision}`,
    boardId: document.id,
    boardSequence: document.boardRevision,
    document: structuredClone(document),
    contentHash: `hash-${document.boardRevision}`,
    createdAt: document.updatedAt,
    verified: true,
  };
}

function harness(): {
  boardService: BoardService;
  currentDocument(): BoardDocument;
  committedDocuments(): BoardDocument[];
} {
  let latest = snapshot(emptyBoard());
  const commits: BoardDocument[] = [];
  const idempotency = new Map<string, unknown>();
  const port = {
    async getIdempotencyRecord(_scope: unknown, idempotencyKey: string) {
      return structuredClone(idempotency.get(idempotencyKey));
    },
    async saveIdempotencyRecord(record: IdempotencyView) {
      idempotency.set(record.idempotencyKey, structuredClone(record));
    },
    async getLatestBoardSnapshot(boardId: string) {
      return boardId === latest.boardId ? structuredClone(latest) : undefined;
    },
    async commitBoardTransaction(input: {
      snapshot: SnapshotView;
      idempotencyRecord: IdempotencyView;
    }) {
      latest = structuredClone(input.snapshot);
      idempotency.set(
        input.idempotencyRecord.idempotencyKey,
        structuredClone(input.idempotencyRecord),
      );
      commits.push(structuredClone(input.snapshot.document));
    },
  };
  return {
    boardService: new BoardService(port as never),
    currentDocument: () => structuredClone(latest.document),
    committedDocuments: () => structuredClone(commits),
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

function command(
  sequence: number,
  expectedRevision: number,
  operation: Record<string, unknown>,
  idempotencyKey = `idempotency-${sequence}`,
): Record<string, unknown> {
  return {
    commandId: `command-${sequence}`,
    boardId: "board-1",
    requestedIntent: `Board session command ${sequence}`,
    idempotencyKey,
    baseBoardRevision: expectedRevision,
    preconditions: [
      {
        entityType: "board",
        entityId: "board-1",
        expectedRevision,
      },
    ],
    operations: [operation],
    clientTimestamp: ACCEPTED_AT,
  };
}

function createCommand(sequence: number, expectedRevision: number) {
  return command(sequence, expectedRevision, {
    operationId: `operation-${sequence}`,
    schemaVersion: 1,
    type: "createElement",
    element: {
      id: "shape-1",
      type: "shape",
      schemaVersion: 1,
      transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 },
      opacity: 1,
      visible: true,
      locked: false,
      shape: "rectangle",
      width: 100,
      height: 80,
    },
  });
}

function createElementCommand(
  sequence: number,
  expectedRevision: number,
  element: Record<string, unknown>,
  parentId?: string,
  index?: number,
) {
  return command(sequence, expectedRevision, {
    operationId: `operation-${sequence}`,
    schemaVersion: 1,
    type: "createElement",
    element,
    ...(parentId === undefined ? {} : { parentId }),
    ...(index === undefined ? {} : { index }),
  });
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

function reorderCommand(
  sequence: number,
  expectedRevision: number,
  parentKey: string,
  orderedChildIds: string[],
) {
  return command(sequence, expectedRevision, {
    operationId: `operation-${sequence}`,
    schemaVersion: 1,
    type: "reorderChildren",
    parentKey,
    orderedChildIds,
  });
}

function reparentCommand(
  sequence: number,
  expectedRevision: number,
  elementId: string,
  newParentId: string,
  index: number,
) {
  return command(sequence, expectedRevision, {
    operationId: `operation-${sequence}`,
    schemaVersion: 1,
    type: "reparentElements",
    moves: [{ elementId, newParentId, index }],
  });
}

function updateCommand(sequence: number, expectedRevision: number) {
  return command(sequence, expectedRevision, {
    operationId: `operation-${sequence}`,
    schemaVersion: 1,
    type: "updateElementFields",
    elementId: "shape-1",
    fields: { opacity: 0.5, width: 120 },
  });
}

function transformCommand(sequence: number, expectedRevision: number) {
  return command(sequence, expectedRevision, {
    operationId: `operation-${sequence}`,
    schemaVersion: 1,
    type: "transformElements",
    transforms: [
      {
        elementId: "shape-1",
        transform: { x: 30, y: 20, scaleX: 1, scaleY: 1, rotation: 0 },
      },
    ],
  });
}

function deleteCommand(sequence: number, expectedRevision: number) {
  return command(sequence, expectedRevision, {
    operationId: `operation-${sequence}`,
    schemaVersion: 1,
    type: "deleteElements",
    elementIds: ["shape-1"],
  });
}

test("runs create, update, transform, and delete through sequential CAS", async () => {
  const state = harness();
  const contextIndices: number[] = [];

  const result = await runBoardSession(
    [
      createCommand(1, 0),
      updateCommand(2, 1),
      transformCommand(3, 2),
      deleteCommand(4, 3),
    ],
    {
      boardService: state.boardService,
      applyContextAt(index) {
        contextIndices.push(index);
        return context(index + 1);
      },
      readModelOptions: { baseDocument: emptyBoard() },
    },
  );

  assert.equal(result.status, "completed");
  if (result.status !== "completed") return;
  assert.deepEqual(contextIndices, [0, 1, 2, 3]);
  assert.equal(result.transactions.length, 4);
  assert.deepEqual(
    result.transactions.map((transaction) => transaction.operations[0]?.type),
    [
      "createElement",
      "updateElementFields",
      "transformElements",
      "deleteElements",
    ],
  );
  assert.equal(result.readModel.boardRevision, 4);
  assert.equal(result.readModel.document.elements["shape-1"], undefined);
  assert.equal(state.currentDocument().boardRevision, 4);

  const commits = state.committedDocuments();
  const updatedShape = commits[1]?.elements["shape-1"];
  assert.equal(updatedShape?.type, "shape");
  if (updatedShape?.type !== "shape") return;
  assert.equal(updatedShape.opacity, 0.5);
  assert.equal(updatedShape.width, 120);
  assert.equal(commits[2]?.elements["shape-1"]?.transform.x, 30);
  assert.equal(commits[2]?.elements["shape-1"]?.transform.y, 20);
  assert.equal(commits[3]?.elements["shape-1"], undefined);
});

test("stops at the first stale CAS without running later commands", async () => {
  const state = harness();
  const contextIndices: number[] = [];

  const result = await runBoardSession(
    [
      createCommand(1, 0),
      updateCommand(2, 0),
      deleteCommand(3, 1),
    ],
    {
      boardService: state.boardService,
      applyContextAt(index) {
        contextIndices.push(index);
        return context(index + 1);
      },
      readModelOptions: { baseDocument: emptyBoard() },
    },
  );

  assert.equal(result.status, "conflict");
  if (result.status !== "conflict") return;
  assert.equal(result.appliedCount, 1);
  assert.equal(result.rejection.code, "precondition_failed");
  assert.equal("readModel" in result, false);
  assert.deepEqual(contextIndices, [0, 1]);
  assert.equal(state.currentDocument().boardRevision, 1);
  assert.equal(state.currentDocument().elements["shape-1"]?.opacity, 1);
  assert.equal(state.committedDocuments().length, 1);
});

test("inserts, reorders, and reparents children with consistent parent orders", async () => {
  const state = harness();

  const result = await runBoardSession(
    [
      createElementCommand(1, 0, frame("frame-a")),
      createElementCommand(2, 1, frame("frame-b")),
      createElementCommand(3, 2, shape("child-a"), "frame-a", 0),
      createElementCommand(4, 3, shape("child-b"), "frame-a", 0),
      reorderCommand(5, 4, "frame-a", ["child-a", "child-b"]),
      reparentCommand(6, 5, "child-a", "frame-b", 0),
    ],
    {
      boardService: state.boardService,
      applyContextAt: (index) => context(index + 1),
      readModelOptions: { baseDocument: emptyBoard() },
    },
  );

  assert.equal(result.status, "completed");
  if (result.status !== "completed") return;
  assert.equal(result.readModel.boardRevision, 6);
  assert.deepEqual(result.readModel.document.orderByParent[ROOT_PARENT], [
    "frame-a",
    "frame-b",
  ]);
  assert.deepEqual(result.readModel.document.orderByParent["frame-a"], [
    "child-b",
  ]);
  assert.deepEqual(result.readModel.document.orderByParent["frame-b"], [
    "child-a",
  ]);
  assert.equal(
    result.readModel.document.elements["child-a"]?.parentId,
    "frame-b",
  );
  assert.equal(
    result.readModel.document.elements["child-b"]?.parentId,
    "frame-a",
  );

  const commits = state.committedDocuments();
  assert.deepEqual(commits[3]?.orderByParent["frame-a"], [
    "child-b",
    "child-a",
  ]);
  assert.deepEqual(commits[4]?.orderByParent["frame-a"], [
    "child-a",
    "child-b",
  ]);
});

test("a third-command CAS conflict preserves the first two accepted commands", async () => {
  const state = harness();
  const contextIndices: number[] = [];

  const result = await runBoardSession(
    [
      createCommand(1, 0),
      updateCommand(2, 1),
      transformCommand(3, 1),
      deleteCommand(4, 2),
    ],
    {
      boardService: state.boardService,
      applyContextAt(index) {
        contextIndices.push(index);
        return context(index + 1);
      },
      readModelOptions: { baseDocument: emptyBoard() },
    },
  );

  assert.equal(result.status, "conflict");
  if (result.status !== "conflict") return;
  assert.equal(result.appliedCount, 2);
  assert.equal(result.rejection.code, "precondition_failed");
  assert.deepEqual(contextIndices, [0, 1, 2]);
  assert.equal(state.currentDocument().boardRevision, 2);
  const currentShape = state.currentDocument().elements["shape-1"];
  assert.equal(currentShape?.opacity, 0.5);
  assert.equal(currentShape?.transform.x, 0);
  assert.equal(state.committedDocuments().length, 2);
});

test("same idempotency key with a different request stops as a conflict", async () => {
  const state = harness();
  const contextIndices: number[] = [];
  const first = createCommand(1, 0);
  first["idempotencyKey"] = "shared-key";
  const second = updateCommand(2, 1);
  second["idempotencyKey"] = "shared-key";

  const result = await runBoardSession([first, second, deleteCommand(3, 1)], {
    boardService: state.boardService,
    applyContextAt(index) {
      contextIndices.push(index);
      return context(index + 1);
    },
    readModelOptions: { baseDocument: emptyBoard() },
  });

  assert.equal(result.status, "conflict");
  if (result.status !== "conflict") return;
  assert.equal(result.appliedCount, 1);
  assert.equal(result.rejection.code, "idempotency_key_reused");
  assert.deepEqual(contextIndices, [0, 1]);
  assert.equal(state.currentDocument().boardRevision, 1);
  assert.equal(state.currentDocument().elements["shape-1"]?.opacity, 1);
  assert.equal(state.committedDocuments().length, 1);
});

test("an empty session returns the deterministic initial read model", async () => {
  const state = harness();
  let contextCalls = 0;

  const result = await runBoardSession([], {
    boardService: state.boardService,
    applyContextAt(index) {
      contextCalls += 1;
      return context(index + 1);
    },
    readModelOptions: { baseDocument: emptyBoard() },
  });

  assert.equal(result.status, "completed");
  if (result.status !== "completed") return;
  assert.equal(result.transactions.length, 0);
  assert.equal(result.readModel.boardRevision, 0);
  assert.deepEqual(result.readModel.document.elements, {});
  assert.equal(contextCalls, 0);
  assert.equal(state.committedDocuments().length, 0);
});
