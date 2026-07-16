import assert from "node:assert/strict";
import test from "node:test";
import type {
  BoardCommand,
  BoardDocument,
  BoardTransaction,
  ID,
  NewElementInput,
} from "@societas/board-schema";
import { ROOT_PARENT } from "@societas/board-schema";
import {
  BoardService,
  type ApplyCommandContext,
} from "@societas/board-service";
import {
  InMemoryPersistenceAdapter,
  type BoardSnapshotRecord,
} from "@societas/persistence-ports";
import type { PrepareRedoContext } from "@societas/redo-service";
import { InMemoryUndoLineageStore } from "@societas/undo-lineage-store";
import type { PrepareUndoContext } from "@societas/undo-service";
import { runRedo, runUndo } from "../src/index.js";

const ACCEPTED_AT = "2026-07-16T15:00:00.000Z";
const BOARD_ID = "board-1";
const ACTOR_ID = "user-1";

function emptyBoard(): BoardDocument {
  return {
    id: BOARD_ID,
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

function initialSnapshot(): BoardSnapshotRecord {
  return {
    snapshotId: "snapshot-0",
    boardId: BOARD_ID,
    boardSequence: 0,
    document: emptyBoard(),
    contentHash: "initial-hash",
    createdAt: ACCEPTED_AT,
    verified: true,
  };
}

function shape(id: string): NewElementInput {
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

function createCommand(
  element: NewElementInput,
  expectedRevision: number,
  idempotencyKey: string,
): BoardCommand {
  return {
    commandId: `command-create-${element.id}`,
    boardId: BOARD_ID,
    idempotencyKey,
    baseBoardRevision: expectedRevision,
    preconditions: [
      {
        entityType: "board",
        entityId: BOARD_ID,
        expectedRevision,
      },
    ],
    operations: [
      {
        operationId: `create-${element.id}`,
        schemaVersion: 1,
        type: "createElement",
        element,
      },
    ],
    clientTimestamp: ACCEPTED_AT,
  };
}

/**
 * Drives the real BoardService and records the board document at each sequence
 * so undo/redo board views can be reconstructed from persisted snapshots.
 */
class Harness {
  readonly port = new InMemoryPersistenceAdapter([initialSnapshot()]);
  readonly service = new BoardService(this.port);
  readonly lineage = new InMemoryUndoLineageStore();
  readonly #boardsBySequence = new Map<number, BoardDocument>([
    [0, emptyBoard()],
  ]);
  #applyCounter = 0;

  applyContext(): ApplyCommandContext {
    const suffix = `${(this.#applyCounter += 1)}`;
    return {
      tenantId: "tenant-1",
      actor: { actorId: ACTOR_ID, actorType: "human" },
      transactionId: `transaction-${suffix}`,
      acceptedAt: ACCEPTED_AT,
      snapshotId: `snapshot-${suffix}`,
      outboxEventId: `outbox-${suffix}`,
      outboxSequence: this.#applyCounter,
      correlationId: `correlation-${suffix}`,
    };
  }

  async apply(command: BoardCommand): Promise<BoardTransaction> {
    const result = await this.service.applyCommand(command, this.applyContext());
    assert.equal(result.status, "accepted");
    if (result.status !== "accepted") throw new Error("unreachable");
    const snapshot = await this.port.getLatestBoardSnapshot(BOARD_ID);
    assert.ok(snapshot);
    this.#boardsBySequence.set(snapshot.boardSequence, snapshot.document);
    return result.transaction;
  }

  async currentBoard(): Promise<BoardDocument | undefined> {
    const snapshot = await this.port.getLatestBoardSnapshot(BOARD_ID);
    return snapshot === undefined ? undefined : structuredClone(snapshot.document);
  }

  boardAtSequence(sequence: number): BoardDocument | undefined {
    const board = this.#boardsBySequence.get(sequence);
    return board === undefined ? undefined : structuredClone(board);
  }

  undoContext(): PrepareUndoContext {
    return {
      transactions: {
        getBoardTransaction: (id: ID) => this.port.getBoardTransaction(id),
      },
      boardView: {
        getCurrentBoard: () => this.currentBoard(),
        getBoardAtSequence: async (_boardId: ID, sequence: number) =>
          this.boardAtSequence(sequence),
      },
      actorId: ACTOR_ID,
      commandId: "command-undo",
      clientTimestamp: ACCEPTED_AT,
    };
  }

  redoContext(): PrepareRedoContext {
    return {
      transactions: {
        getBoardTransaction: (id: ID) => this.port.getBoardTransaction(id),
      },
      boardView: {
        getCurrentBoard: () => this.currentBoard(),
      },
      undoLineage: {
        isUndone: (id: ID) => this.lineage.isUndone(id),
      },
      actorId: ACTOR_ID,
      commandId: "command-redo",
      clientTimestamp: ACCEPTED_AT,
    };
  }
}

async function currentRevision(harness: Harness): Promise<number> {
  const board = await harness.currentBoard();
  assert.ok(board);
  return board.boardRevision;
}

test("undo reverts the board, records lineage, and marks the original undone", async () => {
  const harness = new Harness();
  const original = await harness.apply(createCommand(shape("shape-a"), 0, "create-a"));
  assert.equal(await currentRevision(harness), 1);

  await harness.lineage.registerOriginal({ originalTransactionId: original.transactionId });

  const result = await runUndo(
    {
      targetTransactionId: original.transactionId,
      idempotencyKey: "undo-a",
      baseBoardSequence: 1,
    },
    {
      boardService: harness.service,
      applyContext: harness.applyContext(),
      lineageStore: harness.lineage,
      undoContext: harness.undoContext(),
    },
  );

  assert.equal(result.status, "accepted");
  if (result.status !== "accepted") throw new Error("unreachable");
  assert.equal(result.targetTransactionId, original.transactionId);
  assert.equal(result.lineage.state, "undone");
  assert.equal(result.lineage.undoTransactionId, result.transaction.transactionId);

  const reverted = await harness.currentBoard();
  assert.ok(reverted);
  assert.deepEqual(reverted.orderByParent[ROOT_PARENT], []);
  assert.equal(reverted.elements["shape-a"], undefined);
  assert.equal(await harness.lineage.isUndone(original.transactionId), true);
});

test("redo after undo re-applies the change and advances lineage to redone", async () => {
  const harness = new Harness();
  const original = await harness.apply(createCommand(shape("shape-a"), 0, "create-a"));
  await harness.lineage.registerOriginal({ originalTransactionId: original.transactionId });

  const undone = await runUndo(
    {
      targetTransactionId: original.transactionId,
      idempotencyKey: "undo-a",
      baseBoardSequence: 1,
    },
    {
      boardService: harness.service,
      applyContext: harness.applyContext(),
      lineageStore: harness.lineage,
      undoContext: harness.undoContext(),
    },
  );
  assert.equal(undone.status, "accepted");
  const undoRevision = await currentRevision(harness);

  const redone = await runRedo(
    {
      targetTransactionId: original.transactionId,
      idempotencyKey: "redo-a",
      baseBoardSequence: undoRevision,
    },
    {
      boardService: harness.service,
      applyContext: harness.applyContext(),
      lineageStore: harness.lineage,
      redoContext: harness.redoContext(),
    },
  );

  assert.equal(redone.status, "accepted");
  if (redone.status !== "accepted") throw new Error("unreachable");
  assert.equal(redone.targetTransactionId, original.transactionId);
  assert.equal(redone.lineage.state, "redone");
  assert.equal(redone.lineage.redoTransactionId, redone.transaction.transactionId);

  const forward = await harness.currentBoard();
  assert.ok(forward);
  assert.deepEqual(forward.orderByParent[ROOT_PARENT], ["shape-a"]);
  assert.ok(forward.elements["shape-a"]);
});

test("redo on a transaction that was never undone rejects as redo_not_undone", async () => {
  const harness = new Harness();
  const original = await harness.apply(createCommand(shape("shape-a"), 0, "create-a"));
  await harness.lineage.registerOriginal({ originalTransactionId: original.transactionId });

  await assert.rejects(
    runRedo(
      {
        targetTransactionId: original.transactionId,
        idempotencyKey: "redo-a",
        baseBoardSequence: 1,
      },
      {
        boardService: harness.service,
        applyContext: harness.applyContext(),
        lineageStore: harness.lineage,
        redoContext: harness.redoContext(),
      },
    ),
    (error: unknown) =>
      error instanceof Error &&
      (error as { rejection?: { code?: string } }).rejection?.code ===
        "redo_not_undone",
  );
});

test("stale baseBoardSequence rejects during preparation before any apply", async () => {
  const harness = new Harness();
  const original = await harness.apply(createCommand(shape("shape-a"), 0, "create-a"));
  await harness.lineage.registerOriginal({ originalTransactionId: original.transactionId });

  await assert.rejects(
    runUndo(
      {
        targetTransactionId: original.transactionId,
        idempotencyKey: "undo-a",
        baseBoardSequence: 0,
      },
      {
        boardService: harness.service,
        applyContext: harness.applyContext(),
        lineageStore: harness.lineage,
        undoContext: harness.undoContext(),
      },
    ),
    (error: unknown) =>
      error instanceof Error &&
      (error as { rejection?: { code?: string } }).rejection?.code ===
        "undo_conflict",
  );
});

test("re-issuing an accepted undo against its now-stale base does not advance the board twice", async () => {
  const harness = new Harness();
  const original = await harness.apply(createCommand(shape("shape-a"), 0, "create-a"));
  await harness.lineage.registerOriginal({ originalTransactionId: original.transactionId });

  const first = await runUndo(
    {
      targetTransactionId: original.transactionId,
      idempotencyKey: "undo-a",
      baseBoardSequence: 1,
    },
    {
      boardService: harness.service,
      applyContext: harness.applyContext(),
      lineageStore: harness.lineage,
      undoContext: harness.undoContext(),
    },
  );
  assert.equal(first.status, "accepted");
  if (first.status !== "accepted") throw new Error("unreachable");
  const revisionAfterFirst = await currentRevision(harness);

  // A duplicate submission still carries the base sequence that was current when
  // the undo was first issued (1). prepareUndo's freshness gate now sees the
  // advanced board and rejects before any second apply, so the board never
  // double-advances. This CAS gate — not the service idempotency cache — is the
  // vertical layer's replay protection.
  await assert.rejects(
    runUndo(
      {
        targetTransactionId: original.transactionId,
        idempotencyKey: "undo-a",
        baseBoardSequence: 1,
      },
      {
        boardService: harness.service,
        applyContext: harness.applyContext(),
        lineageStore: harness.lineage,
        undoContext: harness.undoContext(),
      },
    ),
    (error: unknown) =>
      error instanceof Error &&
      (error as { rejection?: { code?: string } }).rejection?.code ===
        "undo_conflict",
  );

  assert.equal(await currentRevision(harness), revisionAfterFirst);
});
