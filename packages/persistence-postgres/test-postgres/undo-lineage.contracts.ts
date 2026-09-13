import assert from "node:assert/strict";
import { test } from "node:test";

import { UndoLineageRejected } from "@societas/undo-lineage-store";

import {
  PostgresUndoLineageStore,
  recoverUndoLineageProjection,
} from "../src/index.js";
import type { SqlClient } from "../src/index.js";
import {
  Barrier,
  PostgresContractHarness,
  sqlState,
  waitForCondition,
  type TestDatabase,
} from "./harness.js";

const TS = "2026-07-16T00:00:00.000Z";

interface AcceptedOptions {
  source?: string;
  requestedIntent?: string;
}

function acceptedPayload(transactionId: string, options: AcceptedOptions): unknown {
  const transaction = {
    transactionId,
    boardId: "board-1",
    actor: { actorId: "actor-1", actorType: "human" },
    source: options.source ?? "human",
    idempotencyKey: `key-${transactionId}`,
    preconditions: [],
    operations: [],
    createdArtifactRevisionIds: [],
    beforeBoardRevision: 0,
    afterBoardRevision: 1,
    acceptedAt: TS,
    boardSequence: 1,
  };
  return options.requestedIntent === undefined
    ? { transaction }
    : { transaction, requestedIntent: options.requestedIntent };
}

async function insertAccepted(
  database: TestDatabase,
  sequence: number,
  transactionId: string,
  options: AcceptedOptions = {},
  publishedAt: string | null = null,
): Promise<void> {
  await database.pool.query(
    `INSERT INTO outbox_event (
       event_id, sequence, event_type, tenant_id, project_id, board_id, actor_id,
       correlation_id, causation_id, payload, created_at, published_at
     ) VALUES ($1, $2, 'board.transaction.accepted', 'tenant-1', 'project-1', 'board-1',
       'actor-1', $3, $4, $5, $6, $7)`,
    [
      `event-${transactionId}`,
      sequence,
      `correlation-${transactionId}`,
      `causation-${transactionId}`,
      acceptedPayload(transactionId, options),
      TS,
      publishedAt,
    ],
  );
}

async function checkpoint(database: TestDatabase): Promise<number | undefined> {
  const result = await database.pool.query(
    "SELECT last_projected_sequence FROM projection_checkpoint WHERE projection_name = 'undo_lineage'",
  );
  const row = result.rows[0] as { last_projected_sequence: unknown } | undefined;
  return row === undefined ? undefined : Number(row.last_projected_sequence);
}

async function lineageState(
  database: TestDatabase,
  originalTransactionId: string,
): Promise<string | undefined> {
  const store = new PostgresUndoLineageStore(database.client);
  return (await store.getLineage(originalTransactionId))?.state;
}

async function lineageRows(database: TestDatabase): Promise<unknown[]> {
  const result = await database.pool.query(
    `SELECT original_transaction_id, state, undo_transaction_id, redo_transaction_id
     FROM undo_lineage ORDER BY original_transaction_id ASC`,
  );
  return result.rows;
}

async function roleRows(database: TestDatabase): Promise<unknown[]> {
  const result = await database.pool.query(
    "SELECT transaction_id, original_transaction_id, role FROM undo_transaction_role ORDER BY transaction_id ASC",
  );
  return result.rows;
}

async function tableCount(database: TestDatabase, table: string): Promise<number> {
  const result = await database.pool.query(`SELECT COUNT(*)::int AS count FROM ${table}`);
  return Number((result.rows[0] as { count: unknown }).count);
}

function afterMissingLineageRead(client: SqlClient, concurrentCommit: () => Promise<void>): SqlClient {
  let interleaved = false;
  return {
    query: client.query.bind(client),
    transaction: (fn) => client.transaction((tx) => fn({
      async query(text, params) {
        const result = await tx.query(text, params);
        if (!interleaved && text.includes("FROM undo_lineage") && result.rowCount === 0) {
          interleaved = true;
          // The missing-row FOR UPDATE locks nothing. Commit the other caller
          // before this READ COMMITTED transaction's next statement.
          await concurrentCommit();
        }
        return result;
      },
    })),
  };
}

export function registerUndoLineageContracts(harness: PostgresContractHarness): void {
  test("[UL01] fresh recovery folds an undo/redo history into durable lineage", async () => {
    await harness.withDatabase(async (database) => {
      await insertAccepted(database, 1, "tx-original");
      await insertAccepted(database, 2, "tx-undo", {
        source: "undo",
        requestedIntent: "undo:tx-original",
      });
      await insertAccepted(database, 3, "tx-redo", {
        requestedIntent: "redo:tx-original",
      });

      const result = await recoverUndoLineageProjection(database.client);

      assert.equal(result.lastProjectedSequence, 3);
      assert.deepEqual(result.projectedEventIds, [
        "event-tx-original",
        "event-tx-undo",
        "event-tx-redo",
      ]);
      assert.equal(await lineageState(database, "tx-original"), "redone");
      assert.equal(await checkpoint(database), 3);
      assert.deepEqual(await roleRows(database), [
        { transaction_id: "tx-original", original_transaction_id: "tx-original", role: "original" },
        { transaction_id: "tx-redo", original_transaction_id: "tx-original", role: "redo" },
        { transaction_id: "tx-undo", original_transaction_id: "tx-original", role: "undo" },
      ]);
    });
  });

  test("[UL02] published events are recovered from full history, not pending-only", async () => {
    await harness.withDatabase(async (database) => {
      await insertAccepted(database, 1, "tx-original", {}, TS);
      await insertAccepted(
        database,
        2,
        "tx-undo",
        { source: "undo", requestedIntent: "undo:tx-original" },
        TS,
      );

      const pending = await database.boardAdapter.listPendingOutboxEvents();
      assert.equal(pending.length, 0);
      const history = await database.boardAdapter.listOutboxEventsAfter();
      assert.equal(history.length, 2);

      const result = await recoverUndoLineageProjection(database.client);
      assert.equal(result.lastProjectedSequence, 2);
      assert.equal(await lineageState(database, "tx-original"), "undone");
    });
  });

  test("[UL03] recovery from a rewound checkpoint replays into byte-equivalent state without duplicates", async () => {
    await harness.withDatabase(async (database) => {
      await insertAccepted(database, 1, "tx-original");
      await insertAccepted(database, 2, "tx-undo", {
        source: "undo",
        requestedIntent: "undo:tx-original",
      });
      await insertAccepted(database, 3, "tx-redo", {
        requestedIntent: "redo:tx-original",
      });

      const first = await recoverUndoLineageProjection(database.client);
      assert.equal(first.lastProjectedSequence, 3);
      const lineageAfterFirst = await lineageRows(database);
      const rolesAfterFirst = await roleRows(database);
      assert.equal(lineageAfterFirst.length, 1);
      assert.equal(rolesAfterFirst.length, 3);

      // Rewind ONLY the checkpoint, leaving the fully materialized projection.
      await database.pool.query(
        "UPDATE projection_checkpoint SET last_projected_sequence = 0 WHERE projection_name = 'undo_lineage'",
      );

      const second = await recoverUndoLineageProjection(database.client);
      assert.equal(second.lastProjectedSequence, 3);

      // The full history is idempotently re-applied: rows are byte-for-byte
      // equal and no duplicate lineage/role rows appear.
      assert.deepEqual(await lineageRows(database), lineageAfterFirst);
      assert.deepEqual(await roleRows(database), rolesAfterFirst);
      assert.equal(await tableCount(database, "undo_lineage"), 1);
      assert.equal(await tableCount(database, "undo_transaction_role"), 3);
      assert.equal(await checkpoint(database), 3);
    });
  });

  test("[UL04] a crash mid-recovery rolls back projection writes and the checkpoint", async () => {
    await harness.withDatabase(async (database) => {
      await insertAccepted(database, 1, "tx-original");
      await insertAccepted(database, 2, "tx-undo", {
        source: "undo",
        requestedIntent: "undo:tx-original",
      });

      const marker = new Error("injected mid-recovery crash");
      const faultClient: SqlClient = {
        query: database.client.query.bind(database.client),
        transaction: (fn) =>
          database.client.transaction((tx) =>
            fn({
              query(text, params) {
                if (/UPDATE undo_lineage/u.test(text)) {
                  throw marker;
                }
                return tx.query(text, params);
              },
            }),
          ),
      };

      await assert.rejects(recoverUndoLineageProjection(faultClient), marker);

      assert.equal(await checkpoint(database), undefined);
      assert.equal(await lineageState(database, "tx-original"), undefined);
      assert.equal(await tableCount(database, "undo_lineage"), 0);
      assert.equal(await tableCount(database, "undo_transaction_role"), 0);
    });
  });

  test("[UL05] a second recovery deterministically waits on the checkpoint lock until the first commits", async () => {
    await harness.withDatabase(async (database) => {
      await insertAccepted(database, 1, "tx-original");
      await insertAccepted(database, 2, "tx-undo", {
        source: "undo",
        requestedIntent: "undo:tx-original",
      });

      const gate = new Barrier(2);
      let released = false;

      // Projector A acquires the advisory + checkpoint lock, then parks inside
      // the transaction until we release it, so B is forced to wait.
      const holderPool = database.createPool(2);
      const secondPool = database.createPool(2);
      try {
        const { createPgSqlClient } = await import("../src/index.js");
        const holderClient = createPgSqlClient(holderPool);

        const holder = holderClient.transaction(async (tx) => {
          await tx.query("SELECT pg_advisory_xact_lock($1)", [4_812_665_002]);
          await tx.query(
            `SELECT last_projected_sequence FROM projection_checkpoint
             WHERE projection_name = 'undo_lineage' FOR UPDATE`,
          );
          await gate.wait();
          // Hold until the observer confirms B is waiting on the lock.
          await waitForCondition(
            () => released,
            () => "holder was never released",
          );
        });

        await gate.wait();

        const secondClient = createPgSqlClient(secondPool);
        const waiter = recoverUndoLineageProjection(secondClient);

        // Observe projector B blocked on the advisory lock via pg_locks.
        await waitForCondition(
          async () => {
            const result = await database.pool.query(
              `SELECT COUNT(*)::int AS count FROM pg_locks
               WHERE locktype = 'advisory' AND NOT granted`,
            );
            return Number((result.rows[0] as { count: unknown }).count) >= 1;
          },
          () => "second projector never appeared as waiting on the advisory lock",
        );

        released = true;
        await holder;

        const result = await waiter;
        assert.equal(result.lastProjectedSequence, 2);
        assert.equal(await lineageState(database, "tx-original"), "undone");
        assert.equal(await checkpoint(database), 2);
        assert.equal(await tableCount(database, "undo_transaction_role"), 2);
      } finally {
        await holderPool.end();
        await secondPool.end();
      }
    });
  });

  test("[UL06] the DB uniquely constrains a transaction id to one lineage role across originals", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresUndoLineageStore(database.client);
      await store.registerOriginal({ originalTransactionId: "tx-a" });
      await store.registerOriginal({ originalTransactionId: "tx-b" });
      await store.recordUndo({
        originalTransactionId: "tx-a",
        undoTransactionId: "tx-shared",
      });

      // Bypass the store pre-check to prove the DB uniqueness constraint itself
      // rejects the cross-lineage reuse with SQLSTATE 23505 and no partial write.
      await assert.rejects(
        database.client.transaction((tx) =>
          tx.query(
            `INSERT INTO undo_transaction_role (transaction_id, original_transaction_id, role)
             VALUES ('tx-shared', 'tx-b', 'redo')`,
          ),
        ),
        (error: unknown) => {
          assert.equal(sqlState(error), "23505");
          return true;
        },
      );

      assert.deepEqual(await roleRows(database), [
        { transaction_id: "tx-a", original_transaction_id: "tx-a", role: "original" },
        { transaction_id: "tx-b", original_transaction_id: "tx-b", role: "original" },
        { transaction_id: "tx-shared", original_transaction_id: "tx-a", role: "undo" },
      ]);
    });
  });

  test("[UL07] recovery over an empty history succeeds with no projection and no checkpoint row", async () => {
    await harness.withDatabase(async (database) => {
      const result = await recoverUndoLineageProjection(database.client);

      assert.deepEqual(result.projectedEventIds, []);
      // Empty history convention: no events => sentinel -1 and no checkpoint row
      // is written (the projection has nothing to advance past).
      assert.equal(result.lastProjectedSequence, -1);
      assert.equal(await checkpoint(database), undefined);
      assert.equal(await tableCount(database, "undo_lineage"), 0);
      assert.equal(await tableCount(database, "undo_transaction_role"), 0);
    });
  });

  test("[UL08] getLineage and isUndone reject invalid input like the in-memory store", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresUndoLineageStore(database.client);

      for (const invalid of ["", 42, null, undefined, {}]) {
        await assert.rejects(store.getLineage(invalid as never), (error: unknown) => {
          assert.ok(error instanceof UndoLineageRejected);
          assert.equal(error.rejection.code, "invalid_input");
          return true;
        });
        await assert.rejects(store.isUndone(invalid as never), (error: unknown) => {
          assert.ok(error instanceof UndoLineageRejected);
          assert.equal(error.rejection.code, "invalid_input");
          return true;
        });
      }
    });
  });

  test("[UL09] an undone lineage carrying a redo transaction is rejected by the state CHECK", async () => {
    await harness.withDatabase(async (database) => {
      await assert.rejects(
        database.client.transaction((tx) =>
          tx.query(
            `INSERT INTO undo_lineage (original_transaction_id, state, undo_transaction_id, redo_transaction_id)
             VALUES ('tx-x', 'undone', 'tx-undo', 'tx-redo')`,
          ),
        ),
        (error: unknown) => {
          assert.equal(sqlState(error), "23514");
          return true;
        },
      );
      assert.equal(await tableCount(database, "undo_lineage"), 0);
    });
  });

  test("[UL10] concurrent exact registration converges on the actual durable record without duplicates", async () => {
    await harness.withDatabase(async (database) => {
      const secondPool = database.createPool(2);
      try {
        const { createPgSqlClient } = await import("../src/index.js");
        const storeB = new PostgresUndoLineageStore(createPgSqlClient(secondPool));
        let b: Awaited<ReturnType<typeof storeB.registerOriginal>> | undefined;
        const storeA = new PostgresUndoLineageStore(afterMissingLineageRead(database.client, async () => {
          b = await storeB.registerOriginal({ originalTransactionId: "tx-race" });
        }));
        const a = await storeA.registerOriginal({ originalTransactionId: "tx-race" });
        assert.notEqual(b, undefined, "the concurrent registration must commit between the two reads");

        // Both callers return the actual durable record (not a hard-coded
        // 'active'), matching the single committed row exactly.
        const durable = await storeA.getLineage("tx-race");
        assert.deepEqual(a, durable);
        assert.deepEqual(b, durable);
        assert.equal(await tableCount(database, "undo_lineage"), 1);
        assert.equal(await tableCount(database, "undo_transaction_role"), 1);
      } finally {
        await secondPool.end();
      }
    });
  });

  test("[UL12] a register losing the race to an already-undone lineage returns the undone record", async () => {
    await harness.withDatabase(async (database) => {
      const secondPool = database.createPool(2);
      try {
        const { createPgSqlClient } = await import("../src/index.js");
        const winner = new PostgresUndoLineageStore(createPgSqlClient(secondPool));
        const store = new PostgresUndoLineageStore(afterMissingLineageRead(database.client, async () => {
          await winner.registerOriginal({ originalTransactionId: "tx-original" });
          await winner.recordUndo({ originalTransactionId: "tx-original", undoTransactionId: "tx-undo" });
        }));

        // Both the registration and undo commit between this caller's reads.
        // The replay must return the latest durable state, not stale 'active'.
        const late = await store.registerOriginal({ originalTransactionId: "tx-original" });
        assert.equal(late.state, "undone");
        assert.deepEqual(late, await store.getLineage("tx-original"));
        assert.equal(await tableCount(database, "undo_lineage"), 1);
        assert.equal(await tableCount(database, "undo_transaction_role"), 2);
      } finally { await secondPool.end(); }
    });
  });

  test("[UL11] cross-lineage role reuse maps to a canonical conflict, not a raw PostgreSQL error", async () => {
    await harness.withDatabase(async (database) => {
      const secondPool = database.createPool(2);
      try {
        const { createPgSqlClient } = await import("../src/index.js");
        const storeA = new PostgresUndoLineageStore(database.client);
        const storeB = new PostgresUndoLineageStore(createPgSqlClient(secondPool));
        await storeA.registerOriginal({ originalTransactionId: "tx-a" });
        await storeA.registerOriginal({ originalTransactionId: "tx-b" });

        const results = await Promise.allSettled([
          storeA.recordUndo({ originalTransactionId: "tx-a", undoTransactionId: "tx-shared" }),
          storeB.recordUndo({ originalTransactionId: "tx-b", undoTransactionId: "tx-shared" }),
        ]);

        const rejected = results.filter((r) => r.status === "rejected");
        assert.equal(rejected.length, 1);
        const reason = (rejected[0] as PromiseRejectedResult).reason;
        assert.ok(reason instanceof UndoLineageRejected);
        assert.equal(reason.rejection.code, "lineage_conflict");

        assert.equal(await tableCount(database, "undo_transaction_role"), 3);
      } finally {
        await secondPool.end();
      }
    });
  });
}
