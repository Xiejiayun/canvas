import assert from "node:assert/strict";
import test from "node:test";
import type {
  BoardDocument,
  BoardTransaction,
} from "@societas/board-schema";
import { ROOT_PARENT } from "@societas/board-schema";
import {
  prepareRedo,
  RedoRejected,
  type PrepareRedoContext,
  type RedoBoardView,
  type RedoTransactionLookup,
  type UndoLineageView,
} from "../src/index.js";

const NOW = "2026-07-16T15:00:00.000Z";

function board(revision = 4, id = "board-1"): BoardDocument {
  return {
    id,
    projectId: "project-1",
    schemaVersion: 1,
    boardRevision: revision,
    contextRevisionId: "context-1",
    elements: {},
    orderByParent: { [ROOT_PARENT]: [] },
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function target(
  overrides: Partial<BoardTransaction> = {},
): BoardTransaction {
  return {
    transactionId: "transaction-original",
    boardId: "board-1",
    actor: { actorId: "actor-1", actorType: "human" },
    source: "human",
    idempotencyKey: "original-idempotency",
    preconditions: [],
    operations: [
      {
        operationId: "operation-original",
        schemaVersion: 1,
        type: "setBoardContext",
        contextRevisionId: "context-2",
      },
    ],
    beforeBoardRevision: 1,
    afterBoardRevision: 2,
    createdArtifactRevisionIds: [],
    acceptedAt: NOW,
    boardSequence: 2,
    ...overrides,
  };
}

class FakeLookup implements RedoTransactionLookup {
  constructor(readonly value: BoardTransaction | undefined) {}

  async getBoardTransaction(): Promise<BoardTransaction | undefined> {
    return this.value === undefined ? undefined : structuredClone(this.value);
  }
}

class FakeBoardView implements RedoBoardView {
  constructor(readonly value: BoardDocument | undefined) {}

  async getCurrentBoard(): Promise<BoardDocument | undefined> {
    return this.value === undefined ? undefined : structuredClone(this.value);
  }
}

class FakeLineage implements UndoLineageView {
  calls: string[] = [];

  constructor(readonly undone: boolean) {}

  async isUndone(transactionId: string): Promise<boolean> {
    this.calls.push(transactionId);
    return this.undone;
  }
}

function context(
  transaction: BoardTransaction | undefined = target(),
  currentBoard: BoardDocument | undefined = board(),
  undone = true,
): PrepareRedoContext & { undoLineage: FakeLineage } {
  return {
    transactions: new FakeLookup(transaction),
    boardView: new FakeBoardView(currentBoard),
    undoLineage: new FakeLineage(undone),
    actorId: "actor-1",
    commandId: "command-redo-original",
    clientTimestamp: NOW,
  };
}

function input(baseBoardSequence = 4): Record<string, unknown> {
  return {
    targetTransactionId: "transaction-original",
    idempotencyKey: "redo-idempotency",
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
    assert.ok(error instanceof RedoRejected);
    return error.rejection.code;
  }
}

test("prepares original human operations as a forward redo command", async () => {
  const original = target();
  const ctx = context(original);
  const prepared = await prepareRedo(input(), ctx);
  assert.equal(prepared.source, "human");
  assert.equal(prepared.targetTransactionId, original.transactionId);
  assert.equal(prepared.command.requestedIntent, "redo:transaction-original");
  assert.equal(prepared.command.idempotencyKey, "redo-idempotency");
  assert.deepEqual(prepared.command.operations, original.operations);
  assert.deepEqual(prepared.command.preconditions, [
    {
      entityType: "board",
      entityId: "board-1",
      expectedRevision: 4,
    },
  ]);
  assert.deepEqual(ctx.undoLineage.calls, ["transaction-original"]);
});

test("agent actor maps redo preparation source to agent-apply", async () => {
  const prepared = await prepareRedo(
    input(),
    context(
      target({
        actor: { actorId: "actor-1", actorType: "agent" },
        source: "agent-apply",
      }),
    ),
  );
  assert.equal(prepared.source, "agent-apply");
});

test("missing target rejects before lineage or board lookup", async () => {
  const ctx = context();
  ctx.transactions = new FakeLookup(undefined);
  assert.equal(
    await rejectionCode(() => prepareRedo(input(), ctx)),
    "redo_target_not_found",
  );
  assert.deepEqual(ctx.undoLineage.calls, []);
});

test("undo, migration, and system transactions are not valid original targets", async () => {
  for (const source of ["undo", "migration", "system"] as const) {
    const ctx = context(target({ source }));
    assert.equal(
      await rejectionCode(() => prepareRedo(input(), ctx)),
      "redo_target_not_supported",
    );
    assert.deepEqual(ctx.undoLineage.calls, []);
  }
});

test("original transaction must currently be undone", async () => {
  const ctx = context(target(), board(), false);
  assert.equal(
    await rejectionCode(() => prepareRedo(input(), ctx)),
    "redo_not_undone",
  );
  assert.deepEqual(ctx.undoLineage.calls, ["transaction-original"]);
});

test("remote actor transaction is forbidden", async () => {
  const ctx = context(
    target({ actor: { actorId: "collaborator-2", actorType: "human" } }),
  );
  assert.equal(
    await rejectionCode(() => prepareRedo(input(), ctx)),
    "redo_forbidden",
  );
  assert.deepEqual(ctx.undoLineage.calls, []);
});

test("stale base sequence and board mismatch reject as redo conflict", async () => {
  assert.equal(
    await rejectionCode(() => prepareRedo(input(3), context())),
    "redo_conflict",
  );
  assert.equal(
    await rejectionCode(() => prepareRedo(input(), context(target(), board(4, "other-board")))),
    "redo_conflict",
  );
  assert.equal(
    await rejectionCode(() => {
      const ctx = context();
      ctx.boardView = new FakeBoardView(undefined);
      return prepareRedo(input(), ctx);
    }),
    "redo_conflict",
  );
});

test("closed input rejects smuggled server fields and numeric coercion", async () => {
  const ctx = context();
  assert.equal(
    await rejectionCode(() =>
      prepareRedo({ ...input(), commandId: "attacker-command" }, ctx),
    ),
    "forbidden_field",
  );
  assert.equal(
    await rejectionCode(() =>
      prepareRedo({ ...input(), targetTransactionId: 123 }, ctx),
    ),
    "invalid_input",
  );
});

test("preparation is deterministic and returns defensive operation clones", async () => {
  const original = target();
  const ctx = context(original);
  const first = await prepareRedo(input(), ctx);
  const second = await prepareRedo(input(), ctx);
  assert.deepEqual(first, second);
  first.command.operations[0] = {
    operationId: "forged",
    schemaVersion: 1,
    type: "setBoardContext",
    contextRevisionId: "forged",
  };
  assert.deepEqual((await prepareRedo(input(), ctx)).command.operations, original.operations);
});
