import assert from "node:assert/strict";
import test from "node:test";

import {
  ROOT_PARENT,
  type BoardCommand,
  type BoardDocument,
  type BoardTransaction,
  type ID,
  type NewElementInput,
} from "@societas/board-schema";
import {
  BoardService,
  type ApplyCommandContext,
} from "@societas/board-service";
import {
  InMemoryPersistenceAdapter,
  type BoardSnapshotRecord,
} from "@societas/persistence-ports";
import type {
  RunUndoRedoDeps,
  UndoRedoLineageServicePorts,
} from "@societas/undo-redo-lineage-service";

import {
  encodeUndoRedoResult,
  handleUndoRedoRequest,
  type UndoRedoTransportPorts,
  type UndoRedoTransportResponse,
} from "../src/index.js";

const ACCEPTED_AT = "2026-07-16T22:00:00.000Z";
const BOARD_ID = "board-1";
const PATH = `/api/boards/${BOARD_ID}`;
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

function createCommand(element: NewElementInput): BoardCommand {
  return {
    commandId: `command-create-${element.id}`,
    boardId: BOARD_ID,
    idempotencyKey: `create-${element.id}`,
    baseBoardRevision: 0,
    preconditions: [
      { entityType: "board", entityId: BOARD_ID, expectedRevision: 0 },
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

function request(
  kind: "undo" | "redo",
  targetTransactionId: string,
  baseBoardSequence: number,
): Record<string, unknown> {
  return {
    method: "POST",
    path: `${PATH}/${kind}`,
    body: {
      targetTransactionId,
      idempotencyKey: `${kind}-${targetTransactionId}`,
      baseBoardSequence,
    },
  };
}

function rejectionCode(response: UndoRedoTransportResponse): string | undefined {
  if (!("rejection" in response.body)) return undefined;
  return response.body.rejection.code;
}

class Harness {
  readonly port = new InMemoryPersistenceAdapter([initialSnapshot()]);
  readonly service = new BoardService(this.port);
  readonly #boardsBySequence = new Map<number, BoardDocument>([
    [0, emptyBoard()],
  ]);
  #contextCounter = 0;

  context(): ApplyCommandContext {
    const sequence = (this.#contextCounter += 1);
    return {
      tenantId: "tenant-1",
      actor: { actorId: ACTOR_ID, actorType: "human" },
      transactionId: `transaction-${sequence}`,
      acceptedAt: ACCEPTED_AT,
      snapshotId: `snapshot-${sequence}`,
      outboxEventId: `outbox-${sequence}`,
      outboxSequence: sequence,
      correlationId: `correlation-${sequence}`,
      source: "human",
    };
  }

  async applyOriginal(): Promise<BoardTransaction> {
    const result = await this.service.applyCommand(
      createCommand(shape("shape-a")),
      this.context(),
    );
    assert.equal(result.status, "accepted");
    if (result.status !== "accepted") throw new Error("unreachable");
    await this.recordCurrentSequence();
    return result.transaction;
  }

  facadePorts(): UndoRedoLineageServicePorts {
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

  deps(commandId: string): RunUndoRedoDeps {
    return { applyContext: this.context(), commandId };
  }

  transportPorts(): UndoRedoTransportPorts {
    return {
      facadePorts: this.facadePorts(),
      undoDeps: this.deps("command-undo"),
      redoDeps: this.deps("command-redo"),
    };
  }

  async recordCurrentSequence(): Promise<void> {
    const snapshot = await this.port.getLatestBoardSnapshot(BOARD_ID);
    assert.ok(snapshot);
    this.#boardsBySequence.set(snapshot.boardSequence, snapshot.document);
  }

  async currentBoard(): Promise<BoardDocument> {
    const snapshot = await this.port.getLatestBoardSnapshot(BOARD_ID);
    assert.ok(snapshot);
    return snapshot.document;
  }
}

test("real create can be undone and redone through transport", async () => {
  const harness = new Harness();
  const original = await harness.applyOriginal();
  const ports = harness.transportPorts();

  const undone = await handleUndoRedoRequest(
    request("undo", original.transactionId, 1),
    ports,
  );
  assert.equal(undone.statusCode, 200);
  await harness.recordCurrentSequence();
  const revertedBoard = await harness.currentBoard();
  assert.deepEqual(revertedBoard.orderByParent[ROOT_PARENT], []);
  assert.equal(revertedBoard.elements["shape-a"], undefined);

  const redone = await handleUndoRedoRequest(
    request("redo", original.transactionId, 2),
    ports,
  );
  assert.equal(redone.statusCode, 200);
  await harness.recordCurrentSequence();
  const restoredBoard = await harness.currentBoard();
  assert.deepEqual(restoredBoard.orderByParent[ROOT_PARENT], ["shape-a"]);
  assert.ok(restoredBoard.elements["shape-a"]);
});

test("redo before undo maps redo_not_undone to 422", async () => {
  const harness = new Harness();
  const original = await harness.applyOriginal();

  const response = await handleUndoRedoRequest(
    request("redo", original.transactionId, 1),
    harness.transportPorts(),
  );

  assert.equal(response.statusCode, 422);
  assert.equal(rejectionCode(response), "redo_not_undone");
});

test("stale undo base maps undo_conflict to 422", async () => {
  const harness = new Harness();
  const original = await harness.applyOriginal();

  const response = await handleUndoRedoRequest(
    request("undo", original.transactionId, 0),
    harness.transportPorts(),
  );

  assert.equal(response.statusCode, 422);
  assert.equal(rejectionCode(response), "undo_conflict");
});

test("envelope, route, and body validation errors map to 400", async (t) => {
  const harness = new Harness();
  const ports = harness.transportPorts();
  const cases: Array<[string, unknown, string]> = [
    ["envelope", null, "$"],
    [
      "method",
      { method: "GET", path: `${PATH}/undo`, body: {} },
      "$.method",
    ],
    [
      "route",
      { method: "POST", path: `${PATH}/commands`, body: {} },
      "$.path",
    ],
    [
      "body",
      {
        method: "POST",
        path: `${PATH}/undo`,
        body: {
          targetTransactionId: "transaction-1",
          idempotencyKey: "undo-1",
          baseBoardSequence: -1,
        },
      },
      "$.body.baseBoardSequence",
    ],
  ];

  for (const [name, raw, path] of cases) {
    await t.test(name, async () => {
      const response = await handleUndoRedoRequest(raw, ports);
      assert.equal(response.statusCode, 400);
      assert.equal(rejectionCode(response), "invalid_request");
      assert.equal(
        "rejection" in response.body
          ? response.body.rejection.detail?.["path"]
          : undefined,
        path,
      );
    });
  }
});

test("facade conflict encoding maps to 409 and clones the rejection", () => {
  const rejection = {
    code: "precondition_failed" as const,
    message: "board revision changed",
    detail: { expectedRevision: 1, actualRevision: 2 },
  };
  const response = encodeUndoRedoResult({
    status: "conflict",
    targetTransactionId: "transaction-1",
    rejection,
  });

  assert.equal(response.statusCode, 409);
  assert.deepEqual(response.body, { rejection });
  assert.notEqual(
    "rejection" in response.body ? response.body.rejection : undefined,
    rejection,
  );
});

test("unknown facade exceptions are rethrown", async () => {
  const sentinel = new Error("unexpected persistence failure");
  const harness = new Harness();
  const ports = harness.transportPorts();
  ports.facadePorts = {
    ...ports.facadePorts,
    port: {
      ...ports.facadePorts.port,
      listPendingOutboxEvents: async () => {
        throw sentinel;
      },
    },
  };

  await assert.rejects(
    handleUndoRedoRequest(
      request("undo", "transaction-1", 1),
      ports,
    ),
    (error: unknown) => error === sentinel,
  );
});
