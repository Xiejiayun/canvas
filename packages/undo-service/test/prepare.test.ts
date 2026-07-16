import assert from "node:assert/strict";
import test from "node:test";
import type {
  BoardDocument,
  BoardOperation,
  BoardTransaction,
  NewElementInput,
} from "@societas/board-schema";
import { ROOT_PARENT } from "@societas/board-schema";
import { reduce } from "@societas/operations";
import {
  prepareUndo,
  UndoRejected,
  type PrepareUndoContext,
  type UndoBoardView,
  type UndoTransactionLookup,
} from "../src/index.js";

const ACCEPTED_AT = "2026-07-16T14:45:00.000Z";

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

function shape(id: string, parentId?: string): NewElementInput {
  return {
    id,
    type: "shape",
    schemaVersion: 1,
    ...(parentId === undefined ? {} : { parentId }),
    transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 },
    opacity: 1,
    visible: true,
    locked: false,
    shape: "rectangle",
    width: 100,
    height: 100,
  };
}

function frame(id: string): NewElementInput {
  return {
    id,
    type: "frame",
    schemaVersion: 1,
    transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 },
    opacity: 1,
    visible: true,
    locked: false,
    width: 400,
    height: 400,
    clipContent: true,
  };
}

function image(id: string): NewElementInput {
  return {
    id,
    type: "image",
    schemaVersion: 1,
    transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 },
    opacity: 1,
    visible: true,
    locked: false,
    artifactId: "artifact-1",
    artifactRevisionId: "artifact-revision-1",
    width: 320,
    height: 200,
  };
}

function createOperation(
  element: NewElementInput,
  parentId?: string,
): BoardOperation {
  return {
    operationId: `create-${element.id}`,
    schemaVersion: 1,
    type: "createElement",
    element,
    ...(parentId === undefined ? {} : { parentId }),
  };
}

function reduceBoard(
  board: BoardDocument,
  operations: BoardOperation[],
  sequence: number,
  actorId = "actor-1",
): BoardDocument {
  return reduce(board, operations, {
    actorId,
    acceptedBoardSequence: sequence,
    acceptedAt: ACCEPTED_AT,
  }).board;
}

function setupBoard(): BoardDocument {
  return reduceBoard(
    emptyBoard(),
    [
      createOperation(frame("frame-a")),
      createOperation(frame("frame-b")),
      createOperation(shape("shape-a", "frame-a"), "frame-a"),
      createOperation(shape("shape-b", "frame-a"), "frame-a"),
      createOperation(image("image-1")),
    ],
    1,
  );
}

function transaction(
  beforeBoard: BoardDocument,
  operations: BoardOperation[],
  overrides: Partial<BoardTransaction> = {},
): BoardTransaction {
  const sequence = beforeBoard.boardRevision + 1;
  return {
    transactionId: "transaction-target",
    boardId: beforeBoard.id,
    actor: { actorId: "actor-1", actorType: "human" },
    source: "human",
    idempotencyKey: "original-idempotency",
    preconditions: [],
    operations,
    beforeBoardRevision: beforeBoard.boardRevision,
    afterBoardRevision: sequence,
    createdArtifactRevisionIds: [],
    acceptedAt: ACCEPTED_AT,
    boardSequence: sequence,
    ...overrides,
  };
}

class FakeLookup implements UndoTransactionLookup {
  constructor(readonly transaction: BoardTransaction | undefined) {}

  async getBoardTransaction(): Promise<BoardTransaction | undefined> {
    return this.transaction === undefined
      ? undefined
      : structuredClone(this.transaction);
  }
}

class FakeBoardView implements UndoBoardView {
  constructor(
    readonly beforeBoard: BoardDocument | undefined,
    readonly currentBoard: BoardDocument | undefined,
  ) {}

  async getCurrentBoard(): Promise<BoardDocument | undefined> {
    return this.currentBoard === undefined
      ? undefined
      : structuredClone(this.currentBoard);
  }

  async getBoardAtSequence(): Promise<BoardDocument | undefined> {
    return this.beforeBoard === undefined
      ? undefined
      : structuredClone(this.beforeBoard);
  }
}

function context(
  target: BoardTransaction | undefined,
  beforeBoard: BoardDocument | undefined,
  currentBoard: BoardDocument | undefined,
): PrepareUndoContext {
  return {
    transactions: new FakeLookup(target),
    boardView: new FakeBoardView(beforeBoard, currentBoard),
    actorId: "actor-1",
    commandId: "command-undo-target",
    clientTimestamp: ACCEPTED_AT,
  };
}

function input(baseBoardSequence: number): Record<string, unknown> {
  return {
    targetTransactionId: "transaction-target",
    idempotencyKey: "undo-idempotency",
    baseBoardSequence,
  };
}

async function rejectionCode(
  action: () => Promise<unknown>,
): Promise<string | undefined> {
  try {
    await action();
    return undefined;
  } catch (error) {
    assert.ok(error instanceof UndoRejected);
    return error.rejection.code;
  }
}

const REVERSIBLE_CASES: Array<{
  name: string;
  before: () => BoardDocument;
  operation: () => BoardOperation;
}> = [
  {
    name: "createElement",
    before: emptyBoard,
    operation: () => createOperation(shape("created-shape")),
  },
  {
    name: "updateElementFields",
    before: setupBoard,
    operation: () => ({
      operationId: "update-shape",
      schemaVersion: 1,
      type: "updateElementFields",
      elementId: "shape-a",
      fields: { width: 180 },
    }),
  },
  {
    name: "transformElements",
    before: setupBoard,
    operation: () => ({
      operationId: "transform-shape",
      schemaVersion: 1,
      type: "transformElements",
      transforms: [
        {
          elementId: "shape-a",
          transform: { x: 20, y: 10, scaleX: 1, scaleY: 1, rotation: 0 },
        },
      ],
    }),
  },
  {
    name: "reparentElements",
    before: setupBoard,
    operation: () => ({
      operationId: "reparent-shape",
      schemaVersion: 1,
      type: "reparentElements",
      moves: [{ elementId: "shape-a", newParentId: "frame-b" }],
    }),
  },
  {
    name: "reorderChildren",
    before: setupBoard,
    operation: () => ({
      operationId: "reorder-shapes",
      schemaVersion: 1,
      type: "reorderChildren",
      parentKey: "frame-a",
      orderedChildIds: ["shape-b", "shape-a"],
    }),
  },
  {
    name: "replaceArtifactRevision",
    before: setupBoard,
    operation: () => ({
      operationId: "replace-image",
      schemaVersion: 1,
      type: "replaceArtifactRevision",
      elementId: "image-1",
      artifactId: "artifact-1",
      artifactRevisionId: "artifact-revision-2",
    }),
  },
];

for (const reversible of REVERSIBLE_CASES) {
  test(`prepares ${reversible.name} as a forward undo command`, async () => {
    const before = reversible.before();
    const target = transaction(before, [reversible.operation()]);
    const current = reduceBoard(before, target.operations, target.boardSequence);
    const prepared = await prepareUndo(
      input(current.boardRevision),
      context(target, before, current),
    );
    assert.equal(prepared.source, "undo");
    assert.equal(prepared.targetTransactionId, target.transactionId);
    assert.equal(prepared.command.requestedIntent, `undo:${target.transactionId}`);
    assert.equal(prepared.command.baseBoardRevision, current.boardRevision);
    assert.equal(prepared.command.idempotencyKey, "undo-idempotency");
    assert.ok(prepared.command.operations.length > 0);
    assert.deepEqual(prepared.command.preconditions, [
      {
        entityType: "board",
        entityId: "board-1",
        expectedRevision: current.boardRevision,
      },
    ]);
  });
}

test("multi-operation undo preserves reverse logical order", async () => {
  const before = setupBoard();
  const target = transaction(before, [
    {
      operationId: "update-first",
      schemaVersion: 1,
      type: "updateElementFields",
      elementId: "shape-a",
      fields: { width: 180 },
    },
    {
      operationId: "transform-second",
      schemaVersion: 1,
      type: "transformElements",
      transforms: [
        {
          elementId: "shape-a",
          transform: { x: 30, y: 0, scaleX: 1, scaleY: 1, rotation: 0 },
        },
      ],
    },
  ]);
  const current = reduceBoard(before, target.operations, target.boardSequence);
  const prepared = await prepareUndo(
    input(current.boardRevision),
    context(target, before, current),
  );
  assert.deepEqual(
    prepared.command.operations.map((operation) => operation.operationId),
    ["inverse:transform-second:transform", "inverse:update-first:fields"],
  );
});

test("missing target transaction rejects", async () => {
  assert.equal(
    await rejectionCode(() =>
      prepareUndo(input(0), context(undefined, undefined, emptyBoard())),
    ),
    "undo_target_not_found",
  );
});

test("unsupported delete and board-context targets map to undo_unsupported", async () => {
  for (const operation of [
    {
      operationId: "delete-shape",
      schemaVersion: 1,
      type: "deleteElements",
      elementIds: ["shape-a"],
    },
    {
      operationId: "set-context",
      schemaVersion: 1,
      type: "setBoardContext",
      contextRevisionId: "context-2",
    },
  ] as BoardOperation[]) {
    const before = setupBoard();
    const target = transaction(before, [operation]);
    const current = reduceBoard(before, target.operations, target.boardSequence);
    assert.equal(
      await rejectionCode(() =>
        prepareUndo(input(current.boardRevision), context(target, before, current)),
      ),
      "undo_unsupported",
    );
  }
});

test("overlapping collaborator change maps to undo_conflict", async () => {
  const before = setupBoard();
  const target = transaction(before, [
    {
      operationId: "update-width",
      schemaVersion: 1,
      type: "updateElementFields",
      elementId: "shape-a",
      fields: { width: 180 },
    },
  ]);
  const accepted = reduceBoard(before, target.operations, target.boardSequence);
  const current = reduceBoard(
    accepted,
    [
      {
        operationId: "collaborator-width",
        schemaVersion: 1,
        type: "updateElementFields",
        elementId: "shape-a",
        fields: { width: 240 },
      },
    ],
    target.boardSequence + 1,
    "collaborator-2",
  );
  assert.equal(
    await rejectionCode(() =>
      prepareUndo(input(current.boardRevision), context(target, before, current)),
    ),
    "undo_conflict",
  );
});

test("closed input rejects server-field smuggling and numeric coercion", async () => {
  const before = emptyBoard();
  const target = transaction(before, [createOperation(shape("created-shape"))]);
  const current = reduceBoard(before, target.operations, target.boardSequence);
  const ctx = context(target, before, current);
  assert.equal(
    await rejectionCode(() =>
      prepareUndo({ ...input(current.boardRevision), commandId: "attacker" }, ctx),
    ),
    "forbidden_field",
  );
  assert.equal(
    await rejectionCode(() =>
      prepareUndo({ ...input(current.boardRevision), baseBoardSequence: "1" }, ctx),
    ),
    "invalid_input",
  );
});

test("preparation is deterministic for the same input and server context", async () => {
  const before = emptyBoard();
  const target = transaction(before, [createOperation(shape("created-shape"))]);
  const current = reduceBoard(before, target.operations, target.boardSequence);
  const ctx = context(target, before, current);
  assert.deepEqual(
    await prepareUndo(input(current.boardRevision), ctx),
    await prepareUndo(input(current.boardRevision), ctx),
  );
});

test("stale base sequence rejects before inverse preparation", async () => {
  const before = emptyBoard();
  const target = transaction(before, [createOperation(shape("created-shape"))]);
  const current = reduceBoard(before, target.operations, target.boardSequence);
  assert.equal(
    await rejectionCode(() => prepareUndo(input(0), context(target, before, current))),
    "undo_conflict",
  );
});

test("remote actor transaction is not eligible for the caller undo stack", async () => {
  const before = emptyBoard();
  const target = transaction(
    before,
    [createOperation(shape("created-shape"))],
    { actor: { actorId: "collaborator-2", actorType: "human" } },
  );
  const current = reduceBoard(before, target.operations, target.boardSequence, "collaborator-2");
  assert.equal(
    await rejectionCode(() =>
      prepareUndo(input(current.boardRevision), context(target, before, current)),
    ),
    "undo_forbidden",
  );
});

test("undo, migration, and system transactions require dedicated flows", async () => {
  for (const source of ["undo", "migration", "system"] as const) {
    const before = emptyBoard();
    const target = transaction(
      before,
      [createOperation(shape("created-shape"))],
      { source },
    );
    const current = reduceBoard(before, target.operations, target.boardSequence);
    assert.equal(
      await rejectionCode(() =>
        prepareUndo(input(current.boardRevision), context(target, before, current)),
      ),
      "undo_unsupported",
    );
  }
});

test("missing historical board view rejects without guessing an inverse", async () => {
  const before = emptyBoard();
  const target = transaction(before, [createOperation(shape("created-shape"))]);
  const current = reduceBoard(before, target.operations, target.boardSequence);
  assert.equal(
    await rejectionCode(() =>
      prepareUndo(input(current.boardRevision), context(target, undefined, current)),
    ),
    "undo_board_view_unavailable",
  );
});
