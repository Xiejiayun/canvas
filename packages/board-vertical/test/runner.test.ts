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

import { runBoardInteraction } from "../src/index.js";

const ACCEPTED_AT = "2026-07-16T15:00:00.000Z";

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

function harness(initialDocument = emptyBoard()): {
  boardService: BoardService;
  currentDocument(): BoardDocument;
} {
  let latest = snapshot(initialDocument);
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
    async commitBoardTransaction(input: { snapshot: SnapshotView }) {
      latest = structuredClone(input.snapshot);
    },
  };
  return {
    boardService: new BoardService(port as never),
    currentDocument: () => structuredClone(latest.document),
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
): Record<string, unknown> {
  return {
    commandId: `command-${sequence}`,
    boardId: "board-1",
    requestedIntent: `Create shape ${sequence}`,
    idempotencyKey: `idempotency-${sequence}`,
    baseBoardRevision: expectedRevision,
    preconditions: [
      {
        entityType: "board",
        entityId: "board-1",
        expectedRevision,
      },
    ],
    operations: [
      {
        operationId: `operation-${sequence}`,
        schemaVersion: 1,
        type: "createElement",
        element: {
          id: `shape-${sequence}`,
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
      },
    ],
    clientTimestamp: ACCEPTED_AT,
  };
}

test("runs intake through board-service into a revision-one read model", async () => {
  const state = harness();

  const result = await runBoardInteraction(command(1, 0), {
    boardService: state.boardService,
    applyContext: context(1),
    readModelOptions: { baseDocument: emptyBoard() },
  });

  assert.equal(result.status, "accepted");
  if (result.status !== "accepted") return;
  assert.equal(result.transaction.beforeBoardRevision, 0);
  assert.equal(result.transaction.afterBoardRevision, 1);
  assert.equal(result.transaction.transactionId, "transaction-1");
  assert.equal(result.transaction.actor.actorId, "user-1");
  assert.equal(result.transaction.source, "human");
  assert.equal(result.transaction.acceptedAt, ACCEPTED_AT);
  assert.equal(result.readModel.boardRevision, 1);
  assert.equal(result.readModel.document.elements["shape-1"]?.type, "shape");
  assert.equal(state.currentDocument().boardRevision, 1);
});

test("projects a single accepted transaction from a non-empty pre-command base", async () => {
  const state = harness();
  const first = await runBoardInteraction(command(1, 0), {
    boardService: state.boardService,
    applyContext: context(1),
    readModelOptions: { baseDocument: emptyBoard() },
  });
  assert.equal(first.status, "accepted");
  if (first.status !== "accepted") return;

  const second = await runBoardInteraction(command(2, 1), {
    boardService: state.boardService,
    applyContext: context(2),
    readModelOptions: { baseDocument: first.readModel.document },
  });

  assert.equal(second.status, "accepted");
  if (second.status !== "accepted") return;
  assert.equal(second.transaction.beforeBoardRevision, 1);
  assert.equal(second.readModel.boardRevision, 2);
  assert.deepEqual(Object.keys(second.readModel.document.elements).sort(), [
    "shape-1",
    "shape-2",
  ]);
});

test("returns a stale board precondition conflict without advancing projection", async () => {
  const state = harness();
  const impossibleProjectionBase = {
    ...emptyBoard(),
    id: "different-board",
    boardRevision: 99,
  };

  const result = await runBoardInteraction(command(1, 1), {
    boardService: state.boardService,
    applyContext: context(1),
    readModelOptions: { baseDocument: impossibleProjectionBase },
  });

  assert.equal(result.status, "conflict");
  if (result.status !== "conflict") return;
  assert.equal(result.rejection.code, "precondition_failed");
  assert.equal("readModel" in result, false);
  assert.equal(state.currentDocument().boardRevision, 0);
  assert.deepEqual(state.currentDocument().elements, {});
});
