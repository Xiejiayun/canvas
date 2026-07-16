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
import {
  redoWithLineage,
  replayLineage,
  undoWithLineage,
  type UndoRedoLineageServicePorts,
} from "../src/index.js";

const ACCEPTED_AT = "2026-07-17T00:00:00.000Z";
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
      { entityType: "board", entityId: BOARD_ID, expectedRevision },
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
 * Drives the real BoardService and records the board at each sequence so the
 * facade's historical board view can serve undo's reverse-patch lookups.
 */
class Harness {
  readonly port = new InMemoryPersistenceAdapter([initialSnapshot()]);
  readonly service = new BoardService(this.port);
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

  ports(): UndoRedoLineageServicePorts {
    return {
      boardService: this.service,
      port: this.port,
      history: {
        getBoardAtSequence: async (_boardId: ID, sequence: number) => {
          const board = this.#boardsBySequence.get(sequence);
          return board === undefined ? undefined : structuredClone(board);
        },
      },
      actorId: ACTOR_ID,
      clientTimestamp: ACCEPTED_AT,
    };
  }

  async recordCurrentSequence(): Promise<void> {
    const snapshot = await this.port.getLatestBoardSnapshot(BOARD_ID);
    assert.ok(snapshot);
    this.#boardsBySequence.set(snapshot.boardSequence, snapshot.document);
  }

  async currentRevision(): Promise<number> {
    const snapshot = await this.port.getLatestBoardSnapshot(BOARD_ID);
    assert.ok(snapshot);
    return snapshot.document.boardRevision;
  }
}

test("replayLineage folds the outbox so an original create is registered", async () => {
  const harness = new Harness();
  const original = await harness.apply(
    createCommand(shape("shape-a"), 0, "create-a"),
  );

  const { store, projectedEventIds } = await replayLineage({
    port: harness.port,
  });

  assert.deepEqual(projectedEventIds, ["outbox-1"]);
  assert.equal(await store.isUndone(original.transactionId), false);
});

test("undoWithLineage reverts the board using outbox-folded lineage", async () => {
  const harness = new Harness();
  const original = await harness.apply(
    createCommand(shape("shape-a"), 0, "create-a"),
  );
  assert.equal(await harness.currentRevision(), 1);

  const result = await undoWithLineage(
    {
      targetTransactionId: original.transactionId,
      idempotencyKey: "undo-a",
      baseBoardSequence: 1,
    },
    harness.ports(),
    { applyContext: harness.applyContext(), commandId: "command-undo" },
  );
  await harness.recordCurrentSequence();

  assert.equal(result.status, "accepted");
  if (result.status !== "accepted") throw new Error("unreachable");
  assert.equal(result.targetTransactionId, original.transactionId);

  const snapshot = await harness.port.getLatestBoardSnapshot(BOARD_ID);
  assert.ok(snapshot);
  assert.deepEqual(snapshot.document.orderByParent[ROOT_PARENT], []);
  assert.equal(snapshot.document.elements["shape-a"], undefined);

  const { store } = await replayLineage({ port: harness.port });
  assert.equal(await store.isUndone(original.transactionId), true);
});

test("redoWithLineage re-applies after the undo is durably folded", async () => {
  const harness = new Harness();
  const original = await harness.apply(
    createCommand(shape("shape-a"), 0, "create-a"),
  );

  await undoWithLineage(
    {
      targetTransactionId: original.transactionId,
      idempotencyKey: "undo-a",
      baseBoardSequence: 1,
    },
    harness.ports(),
    { applyContext: harness.applyContext(), commandId: "command-undo" },
  );
  await harness.recordCurrentSequence();
  const undoRevision = await harness.currentRevision();

  const redone = await redoWithLineage(
    {
      targetTransactionId: original.transactionId,
      idempotencyKey: "redo-a",
      baseBoardSequence: undoRevision,
    },
    harness.ports(),
    { applyContext: harness.applyContext(), commandId: "command-redo" },
  );
  await harness.recordCurrentSequence();

  assert.equal(redone.status, "accepted");
  if (redone.status !== "accepted") throw new Error("unreachable");
  const snapshot = await harness.port.getLatestBoardSnapshot(BOARD_ID);
  assert.ok(snapshot);
  assert.deepEqual(snapshot.document.orderByParent[ROOT_PARENT], ["shape-a"]);
  assert.ok(snapshot.document.elements["shape-a"]);
});

test("redoWithLineage rejects redo_not_undone when nothing was undone", async () => {
  const harness = new Harness();
  const original = await harness.apply(
    createCommand(shape("shape-a"), 0, "create-a"),
  );

  await assert.rejects(
    redoWithLineage(
      {
        targetTransactionId: original.transactionId,
        idempotencyKey: "redo-a",
        baseBoardSequence: 1,
      },
      harness.ports(),
      { applyContext: harness.applyContext(), commandId: "command-redo" },
    ),
    (error: unknown) =>
      error instanceof Error &&
      (error as { rejection?: { code?: string } }).rejection?.code ===
        "redo_not_undone",
  );
});

test("undoWithLineage rejects a stale baseBoardSequence before applying", async () => {
  const harness = new Harness();
  const original = await harness.apply(
    createCommand(shape("shape-a"), 0, "create-a"),
  );

  await assert.rejects(
    undoWithLineage(
      {
        targetTransactionId: original.transactionId,
        idempotencyKey: "undo-a",
        baseBoardSequence: 0,
      },
      harness.ports(),
      { applyContext: harness.applyContext(), commandId: "command-undo" },
    ),
    (error: unknown) =>
      error instanceof Error &&
      (error as { rejection?: { code?: string } }).rejection?.code ===
        "undo_conflict",
  );
});
