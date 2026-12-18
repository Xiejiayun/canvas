import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  BoardDocument,
  BoardOperation,
  BoardTransaction,
  NewElementInput,
} from "@societas/board-schema";
import {
  CommandRejected,
  assertInverseEligible,
  generateInverseOperations,
  reduce,
} from "../src/index.js";
import { createOp, ctx, emptyBoard, frameInput, shapeInput } from "./fixtures.js";

function acceptedTransaction(
  beforeBoard: BoardDocument,
  operations: BoardOperation[],
): BoardTransaction {
  const boardSequence = beforeBoard.boardRevision + 1;
  return {
    transactionId: `tx-${boardSequence}`,
    boardId: beforeBoard.id,
    actor: { actorId: "user-1", actorType: "human" },
    source: "human",
    idempotencyKey: `key-${boardSequence}`,
    preconditions: [],
    operations,
    beforeBoardRevision: beforeBoard.boardRevision,
    afterBoardRevision: boardSequence,
    createdArtifactRevisionIds: [],
    acceptedAt: "2026-07-16T00:00:00.000Z",
    boardSequence,
  };
}

function applyTransaction(beforeBoard: BoardDocument, transaction: BoardTransaction): BoardDocument {
  return reduce(beforeBoard, transaction.operations, {
    actorId: transaction.actor.actorId,
    acceptedBoardSequence: transaction.boardSequence,
    acceptedAt: transaction.acceptedAt,
  }).board;
}

function applyLater(
  board: BoardDocument,
  operations: BoardOperation[],
  actorId = "collaborator-2",
): BoardDocument {
  return reduce(board, operations, ctx(board.boardRevision + 1, actorId)).board;
}

function expectRejected(
  fn: () => unknown,
  code: "unsupported_inverse" | "undo_conflict",
): void {
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof CommandRejected);
    assert.equal(error.rejection.code, code);
    return true;
  });
}

function baseBoard(): BoardDocument {
  const image: NewElementInput = {
    id: "image-1",
    type: "image",
    schemaVersion: 1,
    transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 },
    opacity: 1,
    visible: true,
    locked: false,
    artifactId: "artifact-1",
    artifactRevisionId: "revision-1",
    width: 320,
    height: 200,
  };
  return reduce(
    emptyBoard(),
    [
      createOp(frameInput("frame-a")),
      createOp(frameInput("frame-b")),
      createOp(shapeInput("shape-a"), "frame-a"),
      createOp(shapeInput("shape-b"), "frame-a"),
      createOp(image),
    ],
    ctx(1),
  ).board;
}

test("inverse generation is deterministic and reverses logical operation order", () => {
  const before = emptyBoard();
  const operations = [createOp(shapeInput("a")), createOp(shapeInput("b"))];
  const context = ctx(1);
  const first = generateInverseOperations(before, operations, context);
  const second = generateInverseOperations(before, operations, context);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.deepEqual(
    first.map((operation) =>
      operation.type === "deleteElements" ? operation.elementIds[0] : operation.type,
    ),
    ["b", "a"],
  );
});

test("update inverse restores fields while preserving a later transform", () => {
  const before = baseBoard();
  const operation: BoardOperation = {
    operationId: "update-width",
    schemaVersion: 1,
    type: "updateElementFields",
    elementId: "shape-a",
    fields: { width: 240 },
  };
  const transaction = acceptedTransaction(before, [operation]);
  const accepted = applyTransaction(before, transaction);
  const current = applyLater(accepted, [
    {
      operationId: "later-transform",
      schemaVersion: 1,
      type: "transformElements",
      transforms: [
        {
          elementId: "shape-a",
          transform: { x: 50, y: 10, scaleX: 1, scaleY: 1, rotation: 0 },
        },
      ],
    },
  ]);
  const inverse = assertInverseEligible(before, transaction, current);
  const undone = applyLater(current, inverse, "user-1");
  assert.equal((undone.elements["shape-a"] as { width: number }).width, 100);
  assert.equal(undone.elements["shape-a"]?.transform.x, 50);
});

test("update inverse rejects a later change to the same field", () => {
  const before = baseBoard();
  const operation: BoardOperation = {
    operationId: "update-width",
    schemaVersion: 1,
    type: "updateElementFields",
    elementId: "shape-a",
    fields: { width: 240 },
  };
  const transaction = acceptedTransaction(before, [operation]);
  const accepted = applyTransaction(before, transaction);
  const current = applyLater(accepted, [
    {
      operationId: "later-width",
      schemaVersion: 1,
      type: "updateElementFields",
      elementId: "shape-a",
      fields: { width: 300 },
    },
  ]);
  expectRejected(() => assertInverseEligible(before, transaction, current), "undo_conflict");
});

test("update that introduced an optional field is structurally unsupported", () => {
  const before = baseBoard();
  expectRejected(
    () =>
      generateInverseOperations(
        before,
        [
          {
            operationId: "add-fill",
            schemaVersion: 1,
            type: "updateElementFields",
            elementId: "shape-a",
            fields: { fill: "#fff" },
          },
        ],
        ctx(2),
      ),
    "unsupported_inverse",
  );
});

test("transform inverse is scope-limited and rejects overlapping later transform", () => {
  const before = baseBoard();
  const operation: BoardOperation = {
    operationId: "move-shape",
    schemaVersion: 1,
    type: "transformElements",
    transforms: [
      {
        elementId: "shape-a",
        transform: { x: 20, y: 30, scaleX: 1, scaleY: 1, rotation: 5 },
      },
    ],
  };
  const transaction = acceptedTransaction(before, [operation]);
  const accepted = applyTransaction(before, transaction);
  const unrelated = applyLater(accepted, [
    {
      operationId: "later-width",
      schemaVersion: 1,
      type: "updateElementFields",
      elementId: "shape-a",
      fields: { width: 140 },
    },
  ]);
  assert.doesNotThrow(() => assertInverseEligible(before, transaction, unrelated));
  const overlapping = applyLater(accepted, [
    {
      operationId: "later-move",
      schemaVersion: 1,
      type: "transformElements",
      transforms: [
        {
          elementId: "shape-a",
          transform: { x: 99, y: 30, scaleX: 1, scaleY: 1, rotation: 5 },
        },
      ],
    },
  ]);
  expectRejected(() => assertInverseEligible(before, transaction, overlapping), "undo_conflict");
});

test("reparent inverse restores both parent orders", () => {
  const before = baseBoard();
  const operation: BoardOperation = {
    operationId: "reparent-shape",
    schemaVersion: 1,
    type: "reparentElements",
    moves: [{ elementId: "shape-a", newParentId: "frame-b" }],
  };
  const transaction = acceptedTransaction(before, [operation]);
  const accepted = applyTransaction(before, transaction);
  const inverse = assertInverseEligible(before, transaction, accepted);
  const undone = applyLater(accepted, inverse, "user-1");
  assert.deepEqual(undone.orderByParent["frame-a"], ["shape-a", "shape-b"]);
  assert.deepEqual(undone.orderByParent["frame-b"], []);
  assert.equal(undone.elements["shape-a"]?.parentId, "frame-a");
});

test("reparent inverse rejects later order changes on either parent side", () => {
  const before = baseBoard();
  const operation: BoardOperation = {
    operationId: "reparent-shape",
    schemaVersion: 1,
    type: "reparentElements",
    moves: [{ elementId: "shape-a", newParentId: "frame-b" }],
  };
  const transaction = acceptedTransaction(before, [operation]);
  const accepted = applyTransaction(before, transaction);
  const oldSideChanged = applyLater(accepted, [createOp(shapeInput("later-old"), "frame-a")]);
  expectRejected(() => assertInverseEligible(before, transaction, oldSideChanged), "undo_conflict");
  const newSideChanged = applyLater(accepted, [createOp(shapeInput("later-new"), "frame-b")]);
  expectRejected(() => assertInverseEligible(before, transaction, newSideChanged), "undo_conflict");
});

test("reorder inverse restores order and rejects a later reorder", () => {
  const before = baseBoard();
  const operation: BoardOperation = {
    operationId: "reorder",
    schemaVersion: 1,
    type: "reorderChildren",
    parentKey: "frame-a",
    orderedChildIds: ["shape-b", "shape-a"],
  };
  const transaction = acceptedTransaction(before, [operation]);
  const accepted = applyTransaction(before, transaction);
  const inverse = assertInverseEligible(before, transaction, accepted);
  const undone = applyLater(accepted, inverse, "user-1");
  assert.deepEqual(undone.orderByParent["frame-a"], ["shape-a", "shape-b"]);
  const current = applyLater(accepted, [
    {
      operationId: "later-reorder",
      schemaVersion: 1,
      type: "reorderChildren",
      parentKey: "frame-a",
      orderedChildIds: ["shape-a", "shape-b"],
    },
  ]);
  expectRejected(() => assertInverseEligible(before, transaction, current), "undo_conflict");
});

test("artifact revision inverse preserves unrelated later fields and rejects revision overlap", () => {
  const before = baseBoard();
  const operation: BoardOperation = {
    operationId: "replace-revision",
    schemaVersion: 1,
    type: "replaceArtifactRevision",
    elementId: "image-1",
    artifactId: "artifact-1",
    artifactRevisionId: "revision-2",
  };
  const transaction = acceptedTransaction(before, [operation]);
  const accepted = applyTransaction(before, transaction);
  const unrelated = applyLater(accepted, [
    {
      operationId: "resize-image",
      schemaVersion: 1,
      type: "updateElementFields",
      elementId: "image-1",
      fields: { width: 400 },
    },
  ]);
  const inverse = assertInverseEligible(before, transaction, unrelated);
  const undone = applyLater(unrelated, inverse, "user-1");
  assert.equal(
    (undone.elements["image-1"] as { artifactRevisionId: string }).artifactRevisionId,
    "revision-1",
  );
  assert.equal((undone.elements["image-1"] as { width: number }).width, 400);
  const overlapping = applyLater(accepted, [
    {
      operationId: "newer-revision",
      schemaVersion: 1,
      type: "replaceArtifactRevision",
      elementId: "image-1",
      artifactId: "artifact-1",
      artifactRevisionId: "revision-3",
    },
  ]);
  expectRejected(() => assertInverseEligible(before, transaction, overlapping), "undo_conflict");
});

test("create inverse rejects a later child added to the created container", () => {
  const before = baseBoard();
  const operation = createOp(frameInput("created-frame"));
  const transaction = acceptedTransaction(before, [operation]);
  const accepted = applyTransaction(before, transaction);
  const current = applyLater(accepted, [createOp(shapeInput("collaborator-child"), "created-frame")]);
  expectRejected(() => assertInverseEligible(before, transaction, current), "undo_conflict");
});

test("board-context, unknown type, and unsupported schema reject structurally", () => {
  const before = baseBoard();
  const unsupported: BoardOperation[] = [
    {
      operationId: "context",
      schemaVersion: 1,
      type: "setBoardContext",
      contextRevisionId: "ctx-2",
    },
    { operationId: "future", schemaVersion: 1, type: "future-op" } as never,
    {
      operationId: "future-version",
      schemaVersion: 2,
      type: "transformElements",
      transforms: [],
    },
  ];
  for (const operation of unsupported) {
    expectRejected(
      () => generateInverseOperations(before, [operation], ctx(2)),
      "unsupported_inverse",
    );
  }
});

test("multi-operation transaction undo eligibility and inverse generation preserve z-order and sibling subtree order", () => {
  const before = baseBoard();
  const operations: BoardOperation[] = [
    createOp(shapeInput("batch-1"), "frame-a"),
    createOp(shapeInput("batch-2"), "frame-a"),
    {
      operationId: "del-shape-a",
      schemaVersion: 1,
      type: "deleteElements",
      elementIds: ["shape-a"],
    },
    {
      operationId: "move-batch-1",
      schemaVersion: 1,
      type: "transformElements",
      transforms: [{ elementId: "batch-1", transform: { x: 42, y: 84, scaleX: 1, scaleY: 1, rotation: 0 } }],
    },
  ];
  const transaction = acceptedTransaction(before, operations);
  const accepted = applyTransaction(before, transaction);
  const inverse = assertInverseEligible(before, transaction, accepted);
  const undone = reduce(accepted, inverse, { ...ctx(accepted.boardRevision + 1), allowElementRestore: true }).board;
  assert.deepEqual(undone.orderByParent["frame-a"], ["shape-a", "shape-b"]);
  assert.equal(undone.elements["batch-1"], undefined);
  assert.equal(undone.elements["batch-2"], undefined);
  assert.equal(undone.elements["shape-a"]?.id, "shape-a");
});
