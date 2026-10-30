import { test } from "node:test";
import assert from "node:assert/strict";
import type {
  BoardCommand,
  BoardDocument,
  CreateElementOperation,
  NewElementInput,
  Precondition,
} from "@societas/board-schema";
import { ROOT_PARENT } from "@societas/board-schema";
import {
  InMemoryPersistenceAdapter,
  type BoardSnapshotRecord,
  type IdempotencyScope,
} from "@societas/persistence-ports";
import {
  BoardService,
  type ApplyCommandContext,
} from "../src/index.js";

const ACCEPTED_AT = "2026-07-16T12:00:00.000Z";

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

function shape(order: "normal" | "reordered" = "normal"): NewElementInput {
  const base = {
    id: "shape-1",
    type: "shape" as const,
    schemaVersion: 1,
    transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 },
    opacity: 1,
    visible: true,
    locked: false,
    shape: "rectangle" as const,
    width: 100,
    height: 80,
  };
  if (order === "normal") return base;
  return {
    height: base.height,
    width: base.width,
    shape: base.shape,
    locked: base.locked,
    visible: base.visible,
    opacity: base.opacity,
    transform: {
      rotation: base.transform.rotation,
      scaleY: base.transform.scaleY,
      scaleX: base.transform.scaleX,
      y: base.transform.y,
      x: base.transform.x,
    },
    schemaVersion: base.schemaVersion,
    type: base.type,
    id: base.id,
  };
}

function command(
  options: {
    element?: NewElementInput;
    expectedBoardRevision?: number;
    idempotencyKey?: string;
  } = {},
): BoardCommand {
  const operation: CreateElementOperation = {
    operationId: "operation-1",
    schemaVersion: 1,
    type: "createElement",
    element: options.element ?? shape(),
  };
  return {
    commandId: "command-1",
    boardId: "board-1",
    idempotencyKey: options.idempotencyKey ?? "idempotency-1",
    preconditions:
      options.expectedBoardRevision === undefined
        ? []
        : [
            {
              entityType: "board",
              entityId: "board-1",
              expectedRevision: options.expectedBoardRevision,
            },
          ],
    operations: [operation],
    clientTimestamp: ACCEPTED_AT,
  };
}

function context(suffix = "1"): ApplyCommandContext {
  return {
    tenantId: "tenant-1",
    actor: { actorId: "user-1", actorType: "human" },
    transactionId: `transaction-${suffix}`,
    acceptedAt: ACCEPTED_AT,
    snapshotId: `snapshot-${suffix}`,
    outboxEventId: `outbox-${suffix}`,
    correlationId: "correlation-1",
  };
}

function scope(): IdempotencyScope {
  return {
    tenantId: "tenant-1",
    actorId: "user-1",
    operation: "board-command",
    boardId: "board-1",
  };
}

test("bootstrap persists revision zero and returns transactions after cursor", async () => {
  const port = new InMemoryPersistenceAdapter();
  const service = new BoardService(port);

  const result = await service.bootstrapBoard({ initialSnapshot: snapshot() });

  assert.equal(result.boardSequence, 0);
  assert.equal(result.snapshot.snapshotId, "snapshot-0");
  assert.deepEqual(result.transactions, []);
  assert.deepEqual(await port.getLatestBoardSnapshot("board-1"), snapshot());
});

test("accepted command atomically writes snapshot, transaction, idempotency and outbox", async () => {
  const port = new InMemoryPersistenceAdapter();
  const service = new BoardService(port);
  await service.bootstrapBoard({ initialSnapshot: snapshot() });

  const applyContext = context();
  applyContext.createdArtifactRevisionIds = ["artifact-revision-1"];
  const result = await service.applyCommand(command(), applyContext);

  assert.equal(result.status, "accepted");
  if (result.status !== "accepted") return;
  assert.equal(result.transaction.source, "human");
  assert.equal(result.transaction.beforeBoardRevision, 0);
  assert.equal(result.transaction.afterBoardRevision, 1);
  assert.equal(result.transaction.boardSequence, 1);
  assert.deepEqual(result.transaction.createdArtifactRevisionIds, ["artifact-revision-1"]);
  assert.equal((await port.getLatestBoardSnapshot("board-1"))?.boardSequence, 1);
  assert.equal((await port.listBoardTransactions("board-1")).length, 1);
  assert.equal((await port.listPendingOutboxEvents()).length, 1);
  assert.equal(
    (await port.getIdempotencyRecord(scope(), "idempotency-1"))?.requestHash
      .match(/^board-command:v2:[0-9a-f]{64}$/u)?.[0]
      .length,
    81,
  );
});

test("outbox payload carries requestedIntent when the command sets one", async () => {
  const port = new InMemoryPersistenceAdapter();
  const service = new BoardService(port);
  await service.bootstrapBoard({ initialSnapshot: snapshot() });

  const withIntent: BoardCommand = {
    ...command(),
    requestedIntent: "undo:transaction-original",
  };
  await service.applyCommand(withIntent, context());

  const events = await port.listPendingOutboxEvents();
  assert.equal(events.length, 1);
  assert.deepEqual((events[0]?.payload as { requestedIntent?: string }).requestedIntent, "undo:transaction-original");
});

test("an intent string cannot grant restore privilege; trusted undo restores the same identity", async () => {
  const port = new InMemoryPersistenceAdapter();
  const service = new BoardService(port);
  await service.bootstrapBoard({ initialSnapshot: snapshot() });
  await service.applyCommand(command(), context());
  const created = (await port.getLatestBoardSnapshot("board-1"))!.document.elements["shape-1"]!;
  await service.applyCommand({ ...command({ idempotencyKey: "delete" }), operations: [{ operationId: "delete", schemaVersion: 1, type: "deleteElements", elementIds: [created.id] }] }, context("delete"));
  const restore: BoardCommand = { ...command({ idempotencyKey: "forged" }), requestedIntent: "undo:transaction-delete", operations: [{ operationId: "restore", schemaVersion: 1, type: "restoreElements", elements: [{ element: created, expectedDeletedRevision: 2, index: 0 }] }] };
  const forged = await service.applyCommand(restore, context("forged"));
  assert.equal(forged.status, "conflict");
  assert.equal((await port.getLatestBoardSnapshot("board-1"))!.document.elements[created.id], undefined);
  assert.equal((await service.applyCommand({ ...restore, idempotencyKey: "trusted" }, { ...context("trusted"), source: "undo" })).status, "accepted");
  assert.equal((await port.getLatestBoardSnapshot("board-1"))!.document.elements[created.id]?.elementRevision, 3);
});

test("outbox payload omits requestedIntent when the command has none", async () => {
  const port = new InMemoryPersistenceAdapter();
  const service = new BoardService(port);
  await service.bootstrapBoard({ initialSnapshot: snapshot() });

  await service.applyCommand(command(), context());

  const events = await port.listPendingOutboxEvents();
  assert.equal(events.length, 1);
  assert.ok(!("requestedIntent" in (events[0]?.payload as object)));
});

test("injected transaction source is honored for agent-apply actors", async () => {
  const port = new InMemoryPersistenceAdapter();
  const service = new BoardService(port);
  await service.bootstrapBoard({ initialSnapshot: snapshot() });

  const result = await service.applyCommand(command(), {
    ...context(),
    actor: { actorId: "agent-1", actorType: "agent" },
    source: "agent-apply",
  });

  assert.equal(result.status, "accepted");
  if (result.status !== "accepted") return;
  assert.equal(result.transaction.source, "agent-apply");
  assert.deepEqual(result.transaction.actor, {
    actorId: "agent-1",
    actorType: "agent",
  });
});

test("same semantic request with different object key order deduplicates", async () => {
  const port = new InMemoryPersistenceAdapter();
  const service = new BoardService(port);
  await service.bootstrapBoard({ initialSnapshot: snapshot() });
  const first = await service.applyCommand(
    command({ element: shape("normal") }),
    context("1"),
  );

  const retry = await service.applyCommand(
    command({ element: shape("reordered") }),
    context("2"),
  );

  assert.deepEqual(retry, first);
  assert.equal((await port.listBoardTransactions("board-1")).length, 1);
  assert.equal((await port.listPendingOutboxEvents()).length, 1);
});

test("same semantic request replays when server command identity and timestamp regenerate", async () => {
  const port = new InMemoryPersistenceAdapter();
  const service = new BoardService(port);
  await service.bootstrapBoard({ initialSnapshot: snapshot() });
  const first = await service.applyCommand(command(), context("1"));

  const retry = await service.applyCommand(
    {
      ...command(),
      commandId: "command-restarted",
      clientTimestamp: "2026-07-17T13:00:01.000Z",
    },
    {
      ...context("2"),
      acceptedAt: "2026-07-17T13:00:02.000Z",
    },
  );

  assert.deepEqual(retry, first);
  assert.equal((await port.listBoardTransactions("board-1")).length, 1);
  assert.equal((await port.listOutboxEventsAfter()).length, 1);
  assert.equal((await port.getLatestBoardSnapshot("board-1"))?.boardSequence, 1);
});

test("regenerated fields do not hide a changed semantic request", async (t) => {
  const cases: Array<[string, (value: BoardCommand) => BoardCommand]> = [
    ["requested intent", (value) => ({ ...value, requestedIntent: "different" })],
    ["base revision", (value) => ({ ...value, baseBoardRevision: 7 })],
    [
      "precondition",
      (value) => ({
        ...value,
        preconditions: [{ entityType: "board", entityId: "board-1", expectedRevision: 7 }],
      }),
    ],
    [
      "operation",
      (value) => ({
        ...value,
        operations: [{ ...value.operations[0]!, operationId: "operation-changed" }],
      }),
    ],
  ];

  for (const [name, change] of cases) {
    await t.test(name, async () => {
      const port = new InMemoryPersistenceAdapter();
      const service = new BoardService(port);
      await service.bootstrapBoard({ initialSnapshot: snapshot() });
      await service.applyCommand(command(), context("1"));

      const result = await service.applyCommand(
        change({
          ...command(),
          commandId: "command-restarted",
          clientTimestamp: "2026-07-17T13:00:01.000Z",
        }),
        context("2"),
      );

      assert.equal(result.status, "conflict");
      if (result.status !== "conflict") return;
      assert.equal(result.rejection.code, "idempotency_key_reused");
      assert.equal((await port.listBoardTransactions("board-1")).length, 1);
      assert.equal((await port.listOutboxEventsAfter()).length, 1);
    });
  }
});

test("same idempotency key with a different request returns structured reuse conflict", async () => {
  const port = new InMemoryPersistenceAdapter();
  const service = new BoardService(port);
  await service.bootstrapBoard({ initialSnapshot: snapshot() });
  await service.applyCommand(command(), context("1"));
  const differentElement = { ...shape(), id: "shape-2" };

  const result = await service.applyCommand(
    command({ element: differentElement }),
    context("2"),
  );

  assert.equal(result.status, "conflict");
  if (result.status !== "conflict") return;
  assert.equal(result.rejection.code, "idempotency_key_reused");
  assert.equal((await port.listBoardTransactions("board-1")).length, 1);
});

test("stale precondition conflict is saved and replayed without canonical writes", async () => {
  const port = new InMemoryPersistenceAdapter();
  const service = new BoardService(port);
  await service.bootstrapBoard({ initialSnapshot: snapshot() });
  const stale = command({ expectedBoardRevision: 7 });

  const first = await service.applyCommand(stale, context("1"));
  const retry = await service.applyCommand(stale, context("2"));

  assert.deepEqual(retry, first);
  assert.equal(first.status, "conflict");
  if (first.status !== "conflict") return;
  assert.equal(first.rejection.code, "precondition_failed");
  assert.equal((await port.getLatestBoardSnapshot("board-1"))?.boardSequence, 0);
  assert.deepEqual(await port.listBoardTransactions("board-1"), []);
  assert.deepEqual(await port.listPendingOutboxEvents(), []);
  assert.equal(
    (await port.getIdempotencyRecord(scope(), "idempotency-1"))?.result !==
      undefined,
    true,
  );
});

test("trusted immutable reference states are validated and preserved on the transaction", async () => {
  const port = new InMemoryPersistenceAdapter();
  const service = new BoardService(port);
  await service.bootstrapBoard({ initialSnapshot: snapshot() });
  const preconditions: Precondition[] = [
    {
      entityType: "context",
      entityId: "context-ref",
      expectedRevisionId: "context-1",
    },
    {
      entityType: "designSystem",
      entityId: "design-ref",
      expectedRevisionId: "design-1",
    },
    {
      entityType: "artifact",
      entityId: "artifact-1",
      expectedRevisionId: "artifact-revision-1",
      expectedContentHash: "artifact-hash-1",
    },
  ];

  const result = await service.applyCommand(
    { ...command(), preconditions },
    {
      ...context(),
      currentPreconditionStates: [
        {
          entityType: "context",
          entityId: "context-ref",
          revisionId: "context-1",
        },
        {
          entityType: "designSystem",
          entityId: "design-ref",
          revisionId: "design-1",
        },
        {
          entityType: "artifact",
          entityId: "artifact-1",
          revisionId: "artifact-revision-1",
          contentHash: "artifact-hash-1",
        },
      ],
    },
  );

  assert.equal(result.status, "accepted");
  if (result.status !== "accepted") return;
  assert.deepEqual(result.transaction.preconditions, preconditions);
});

test("missing trusted immutable reference state fails closed without canonical writes", async () => {
  const port = new InMemoryPersistenceAdapter();
  const service = new BoardService(port);
  await service.bootstrapBoard({ initialSnapshot: snapshot() });
  const externalCommand: BoardCommand = {
    ...command(),
    preconditions: [
      {
        entityType: "artifact",
        entityId: "artifact-1",
        expectedContentHash: "artifact-hash-1",
      },
    ],
  };

  const first = await service.applyCommand(externalCommand, context());
  const replay = await service.applyCommand(externalCommand, context("2"));

  assert.deepEqual(replay, first);
  assert.equal(first.status, "conflict");
  if (first.status !== "conflict") return;
  assert.equal(first.rejection.code, "precondition_failed");
  assert.equal((await port.listBoardTransactions("board-1")).length, 0);
  assert.equal((await port.listOutboxEventsAfter()).length, 0);
  assert.equal((await port.getLatestBoardSnapshot("board-1"))?.boardSequence, 0);
});
