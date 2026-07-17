import assert from "node:assert/strict";
import { test } from "node:test";

import type { BoardCommand, CreateElementOperation } from "@societas/board-schema";
import { BoardService, type ApplyCommandContext } from "@societas/board-service";

import {
  createPgSqlClient,
  PostgresPersistenceAdapter,
} from "../src/index.js";
import { boardSnapshot, UTC_TIMESTAMP } from "./fixtures.js";
import type { PostgresContractHarness, TestDatabase } from "./harness.js";

const BOARD_ID = "board-command-idempotency";
const IDEMPOTENCY_KEY = "restart-safe-command";

function command(
  boardId = BOARD_ID,
  overrides: Partial<BoardCommand> = {},
): BoardCommand {
  const operation: CreateElementOperation = {
    operationId: "create-shape",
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
  };
  return {
    commandId: "command-server-1",
    boardId,
    requestedIntent: "create the demo shape",
    idempotencyKey: IDEMPOTENCY_KEY,
    baseBoardRevision: 0,
    preconditions: [
      { entityType: "board", entityId: boardId, expectedRevision: 0 },
    ],
    operations: [operation],
    clientTimestamp: UTC_TIMESTAMP,
    ...overrides,
  };
}

function context(
  suffix: string,
  overrides: Partial<ApplyCommandContext> = {},
): ApplyCommandContext {
  return {
    tenantId: "tenant-1",
    actor: { actorId: "actor-1", actorType: "human" },
    transactionId: `transaction-${suffix}`,
    acceptedAt: `2026-07-17T13:00:0${suffix}.000Z`,
    snapshotId: `snapshot-${suffix}`,
    outboxEventId: `event-${suffix}`,
    correlationId: `correlation-${suffix}`,
    ...overrides,
  };
}

async function bootstrap(service: BoardService, boardId = BOARD_ID): Promise<void> {
  await service.bootstrapBoard({
    initialSnapshot: boardSnapshot(0, boardId, "bootstrap", UTC_TIMESTAMP),
  });
}

async function counts(database: TestDatabase, boardId = BOARD_ID) {
  const result = await database.pool.query(
    `SELECT
       (SELECT COUNT(*)::int FROM board_snapshot WHERE board_id = $1) AS snapshots,
       (SELECT COUNT(*)::int FROM board_transaction WHERE board_id = $1) AS transactions,
       (SELECT COUNT(*)::int FROM idempotency_record WHERE board_id = $1) AS idempotency,
       (SELECT COUNT(*)::int FROM outbox_event WHERE board_id = $1) AS outbox,
       (SELECT current_sequence::int FROM board_head WHERE board_id = $1) AS head,
       (SELECT last_sequence::int FROM outbox_sequence_state WHERE singleton = TRUE) AS outbox_sequence`,
    [boardId],
  );
  return result.rows[0];
}

export function registerBoardCommandIdempotencyContracts(
  harness: PostgresContractHarness,
): void {
  test("[BCI01] exact semantic retry replays after pool close and adapter reconstruction", async () => {
    await harness.withDatabase(async (database) => {
      const poolA = database.createPool(4);
      const serviceA = new BoardService(
        new PostgresPersistenceAdapter(createPgSqlClient(poolA)),
      );
      await bootstrap(serviceA);
      const first = await serviceA.applyCommand(command(), context("1"));
      assert.equal(first.status, "accepted");
      const beforeRestart = await counts(database);
      await poolA.end();

      const poolB = database.createPool(4);
      try {
        const serviceB = new BoardService(
          new PostgresPersistenceAdapter(createPgSqlClient(poolB)),
        );
        const replay = await serviceB.applyCommand(
          command(BOARD_ID, {
            commandId: "command-server-after-restart",
            clientTimestamp: "2026-07-17T13:01:00.000Z",
          }),
          context("2"),
        );

        assert.deepEqual(replay, first);
        assert.deepEqual(await counts(database), beforeRestart);
      } finally {
        await poolB.end();
      }
    });
  });

  test("[BCI02] changed semantic payload after restart conflicts without durable increments", async () => {
    await harness.withDatabase(async (database) => {
      const serviceA = new BoardService(database.boardAdapter);
      await bootstrap(serviceA);
      await serviceA.applyCommand(command(), context("1"));
      const baseline = await counts(database);

      const poolB = database.createPool(4);
      try {
        const serviceB = new BoardService(
          new PostgresPersistenceAdapter(createPgSqlClient(poolB)),
        );
        const changed = command(BOARD_ID, {
          commandId: "command-server-after-restart",
          clientTimestamp: "2026-07-17T13:01:00.000Z",
          requestedIntent: "create a different shape",
        });
        const result = await serviceB.applyCommand(changed, context("2"));

        assert.equal(result.status, "conflict");
        if (result.status !== "conflict") return;
        assert.equal(result.rejection.code, "idempotency_key_reused");
        assert.deepEqual(await counts(database), baseline);
      } finally {
        await poolB.end();
      }
    });
  });

  test("[BCI03] tenant actor and board scopes never cross-replay", async () => {
    await harness.withDatabase(async (database) => {
      const service = new BoardService(database.boardAdapter);
      await bootstrap(service);
      await bootstrap(service, "board-command-idempotency-2");
      const first = await service.applyCommand(command(), context("1"));
      assert.equal(first.status, "accepted");

      const otherTenant = await service.applyCommand(
        command(BOARD_ID, { commandId: "command-tenant-2" }),
        context("2", { tenantId: "tenant-2" }),
      );
      const otherActor = await service.applyCommand(
        command(BOARD_ID, { commandId: "command-actor-2" }),
        context("3", { actor: { actorId: "actor-2", actorType: "human" } }),
      );
      const otherBoard = await service.applyCommand(
        command("board-command-idempotency-2", {
          commandId: "command-board-2",
        }),
        context("4"),
      );

      assert.notDeepEqual(otherTenant, first);
      assert.notDeepEqual(otherActor, first);
      assert.equal(otherBoard.status, "accepted");
      const scopes = await database.pool.query(
        `SELECT tenant_id, actor_id, board_id
         FROM idempotency_record
         WHERE operation = 'board-command' AND idempotency_key = $1
         ORDER BY tenant_id, actor_id, board_id`,
        [IDEMPOTENCY_KEY],
      );
      assert.deepEqual(scopes.rows, [
        { tenant_id: "tenant-1", actor_id: "actor-1", board_id: BOARD_ID },
        {
          tenant_id: "tenant-1",
          actor_id: "actor-1",
          board_id: "board-command-idempotency-2",
        },
        { tenant_id: "tenant-1", actor_id: "actor-2", board_id: BOARD_ID },
        { tenant_id: "tenant-2", actor_id: "actor-1", board_id: BOARD_ID },
      ]);
    });
  });

  test("[BCI04] published outbox history does not affect restart replay", async () => {
    await harness.withDatabase(async (database) => {
      const serviceA = new BoardService(database.boardAdapter);
      await bootstrap(serviceA);
      const first = await serviceA.applyCommand(command(), context("1"));
      await database.boardAdapter.markOutboxEventPublished(
        "event-1",
        "2026-07-17T13:02:00.000Z",
      );
      const baseline = await counts(database);

      const poolB = database.createPool(4);
      try {
        const serviceB = new BoardService(
          new PostgresPersistenceAdapter(createPgSqlClient(poolB)),
        );
        const replay = await serviceB.applyCommand(
          command(BOARD_ID, {
            commandId: "command-after-publication",
            clientTimestamp: "2026-07-17T13:03:00.000Z",
          }),
          context("2"),
        );
        assert.deepEqual(replay, first);
        assert.deepEqual(await counts(database), baseline);
        const event = await database.pool.query(
          "SELECT published_at IS NOT NULL AS published FROM outbox_event WHERE event_id = $1",
          ["event-1"],
        );
        assert.deepEqual(event.rows[0], { published: true });
      } finally {
        await poolB.end();
      }
    });
  });

  test("[BCI05] legacy unversioned request hashes fail closed without writes", async () => {
    await harness.withDatabase(async (database) => {
      const service = new BoardService(database.boardAdapter);
      await bootstrap(service);
      await database.pool.query(
        `INSERT INTO idempotency_record
           (tenant_id, actor_id, operation, board_scope, idempotency_key,
            board_id, request_hash, result, created_at)
         VALUES ($1, $2, 'board-command', $3, $4, $3, $5, $6, $7)`,
        [
          "tenant-1",
          "actor-1",
          BOARD_ID,
          IDEMPOTENCY_KEY,
          "a".repeat(64),
          { status: "conflict", rejection: { code: "legacy", message: "legacy" } },
          UTC_TIMESTAMP,
        ],
      );
      const baseline = await counts(database);

      const result = await service.applyCommand(command(), context("1"));

      assert.equal(result.status, "conflict");
      if (result.status !== "conflict") return;
      assert.equal(result.rejection.code, "idempotency_key_reused");
      assert.deepEqual(await counts(database), baseline);
    });
  });
}
