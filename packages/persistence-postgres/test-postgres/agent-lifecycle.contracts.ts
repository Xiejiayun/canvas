import assert from "node:assert/strict";
import { test } from "node:test";

import { AgentLifecycleRejected } from "@societas/agent-lifecycle";

import {
  createPgSqlClient,
  migratePostgresPersistence,
  PostgresAgentLifecycleFacade,
  PostgresMigrationError,
  type SqlClient,
} from "../src/index.js";
import { createQueuedTaskInput } from "./fixtures.js";
import { Barrier, sqlState, type PostgresContractHarness } from "./harness.js";

async function counts(pool: { query(text: string): Promise<{ rows: Record<string, unknown>[] }> }) {
  const result = await pool.query(
    `SELECT
       (SELECT COUNT(*)::int FROM agent_task) AS tasks,
       (SELECT COUNT(*)::int FROM agent_attempt) AS attempts,
       (SELECT COUNT(*)::int FROM idempotency_record WHERE operation = 'agent-task-create') AS idempotency,
       (SELECT COUNT(*)::int FROM outbox_event WHERE event_type = 'agent.task.queued.v1') AS outbox,
       (SELECT last_sequence::int FROM outbox_sequence_state WHERE singleton = TRUE) AS sequence`,
  );
  return result.rows[0];
}

function lifecycleCode(error: unknown): string | undefined {
  return error instanceof AgentLifecycleRejected ? error.rejection.code : undefined;
}

export function registerAgentLifecycleContracts(harness: PostgresContractHarness): void {
  test("[AL01] atomic create persists a coherent queued task and exact replay is write-free", async () => {
    await harness.withDatabase(async ({ lifecycleFacade, pool }) => {
      const input = createQueuedTaskInput("task-al01");
      const first = await lifecycleFacade.createQueuedTask(input);
      assert.equal(first.task.task.status, "queued");
      assert.equal(first.task.version, 2);
      assert.equal(first.task.currentAttemptNumber, 1);
      assert.equal(first.attempt.attempt.status, "queued");
      assert.equal(first.attempt.leaseVersion, 0);
      assert.equal(first.task.queuedAt, first.attempt.queuedAt);
      assert.deepEqual(await lifecycleFacade.getCurrentTaskAttempt("task-al01"), first);
      const before = await counts(pool);
      const replayInput = structuredClone(input);
      replayInput.outboxEvent.eventId = "event-task-al01-retry";
      const replay = await lifecycleFacade.createQueuedTask(replayInput);
      assert.deepEqual(replay, first);
      assert.deepEqual(await counts(pool), before);
      const changed = structuredClone(input);
      changed.requestHash = "changed-request";
      await assert.rejects(
        lifecycleFacade.createQueuedTask(changed),
        (error: unknown) => lifecycleCode(error) === "idempotency_conflict",
      );
      assert.deepEqual(await counts(pool), before);
    });
  });

  test("[AL02] concurrent same-key create converges to one task, attempt, event, and sequence", async () => {
    await harness.withDatabase(async ({ createPool, pool }) => {
      const secondPool = createPool(2);
      try {
        const firstFacade = new PostgresAgentLifecycleFacade(createPgSqlClient(pool));
        const secondFacade = new PostgresAgentLifecycleFacade(createPgSqlClient(secondPool));
        const firstInput = createQueuedTaskInput("task-al02");
        const secondInput = structuredClone(firstInput);
        secondInput.outboxEvent.eventId = "event-task-al02-second";
        const barrier = new Barrier(2);
        const run = async (facade: PostgresAgentLifecycleFacade, input: typeof firstInput) => {
          await barrier.wait();
          return facade.createQueuedTask(input);
        };
        const [left, right] = await Promise.all([
          run(firstFacade, firstInput),
          run(secondFacade, secondInput),
        ]);
        assert.deepEqual(left, right);
        assert.deepEqual(await counts(pool), {
          tasks: 1,
          attempts: 1,
          idempotency: 1,
          outbox: 1,
          sequence: 1,
        });
      } finally {
        await secondPool.end();
      }
    });
  });

  test("[AL03] failure after every create write rolls back rows and the outbox counter", async () => {
    const failures = [
      /^\s*INSERT INTO agent_task/u,
      /^\s*INSERT INTO agent_attempt/u,
      /^\s*INSERT INTO idempotency_record/u,
      /^\s*UPDATE outbox_sequence_state/u,
      /^\s*INSERT INTO outbox_event/u,
    ];
    for (const [index, pattern] of failures.entries()) {
      await harness.withDatabase(async ({ client, pool }) => {
        const faultClient: SqlClient = {
          query: client.query.bind(client),
          transaction: (fn) => client.transaction((tx) => fn({
            async query(text, params) {
              const result = await tx.query(text, params);
              if (pattern.test(text)) throw new Error(`injected lifecycle failure ${index}`);
              return result;
            },
          })),
        };
        await assert.rejects(
          new PostgresAgentLifecycleFacade(faultClient).createQueuedTask(
            createQueuedTaskInput(`task-al03-${index}`),
          ),
          new RegExp(`injected lifecycle failure ${index}`, "u"),
        );
        assert.deepEqual(await counts(pool), {
          tasks: 0,
          attempts: 0,
          idempotency: 0,
          outbox: 0,
          sequence: 0,
        });
      });
    }
  });

  test("[AL04] reads reject status projection and cross-row queuedAt corruption", async () => {
    await harness.withDatabase(async ({ lifecycleFacade, pool }) => {
      await lifecycleFacade.createQueuedTask(createQueuedTaskInput("task-al04"));
      await assert.rejects(
        pool.query("UPDATE agent_task SET status = 'running' WHERE task_id = 'task-al04'"),
        (error: unknown) => sqlState(error) === "23514",
      );
      await pool.query(
        "UPDATE agent_attempt SET queued_at = queued_at + interval '1 second' WHERE task_id = 'task-al04'",
      );
      await assert.rejects(
        lifecycleFacade.getCurrentTaskAttempt("task-al04"),
        (error: unknown) => lifecycleCode(error) === "corrupt_record",
      );
    });
  });

  test("[AL05] candidate task FK rejects orphans", async () => {
    await harness.withDatabase(async ({ pool }) => {
      await assert.rejects(
        pool.query(
          `INSERT INTO candidate_set
             (candidate_set_id, task_id, creator_actor_id, base_snapshot_id,
              base_board_sequence, visibility, completeness, preview_mode_hint, state)
           VALUES ('orphan-set', 'missing-task', 'actor-1', 'snapshot-1', 0,
                   'private', 'complete', 'overlay', 'draft')`,
        ),
        (error: unknown) => sqlState(error) === "23503",
      );
    });
  });

  test("[AL06] v6 orphan preflight aborts the whole migration without synthetic history", async () => {
    await harness.withDatabase(async ({ client, pool }) => {
      await pool.query("ALTER TABLE candidate_set DROP CONSTRAINT candidate_set_task_fkey");
      await pool.query("DROP TABLE agent_attempt, agent_task CASCADE");
      await pool.query("DELETE FROM schema_migrations WHERE version = 6");
      await pool.query(
        `INSERT INTO candidate_set
           (candidate_set_id, task_id, creator_actor_id, base_snapshot_id,
            base_board_sequence, visibility, completeness, preview_mode_hint, state)
         VALUES ('legacy-orphan', 'legacy-task', 'actor-1', 'snapshot-1', 0,
                 'private', 'complete', 'overlay', 'draft')`,
      );
      await assert.rejects(
        migratePostgresPersistence(client),
        (error: unknown) => sqlState(error) === "23503",
      );
      const ledger = await pool.query("SELECT COUNT(*)::int AS count FROM schema_migrations WHERE version = 6");
      assert.equal(ledger.rows[0]?.["count"], 0);
      const preserved = await pool.query("SELECT version FROM schema_migrations ORDER BY version ASC");
      assert.deepEqual(preserved.rows.map((row) => Number(row["version"])), [1, 2, 3, 4, 5]);
      const tables = await pool.query(
        "SELECT to_regclass('agent_task') AS task, to_regclass('agent_attempt') AS attempt",
      );
      assert.equal(tables.rows[0]?.["task"], null);
      assert.equal(tables.rows[0]?.["attempt"], null);
      const candidate = await pool.query("SELECT task_id FROM candidate_set WHERE candidate_set_id = 'legacy-orphan'");
      assert.equal(candidate.rows[0]?.["task_id"], "legacy-task");
    });
  });

  test("[AL07] v6 checksum drift fails closed without changing the ledger", async () => {
    await harness.withDatabase(async ({ client, pool }) => {
      const before = await pool.query(
        "SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version ASC",
      );
      await pool.query("UPDATE schema_migrations SET checksum = 'drifted-v6' WHERE version = 6");
      await assert.rejects(
        migratePostgresPersistence(client),
        (error: unknown) =>
          error instanceof PostgresMigrationError
          && error.version === 6
          && error.migrationName === "durable_agent_lifecycle",
      );
      const after = await pool.query(
        "SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version ASC",
      );
      assert.deepEqual(
        after.rows.slice(0, 5),
        before.rows.slice(0, 5),
      );
      assert.equal(after.rows[5]?.["checksum"], "drifted-v6");
      assert.equal(after.rows.length, 6);
    });
  });

  test("[AL08] exact create replay survives pool restart without advancing outbox", async () => {
    await harness.withDatabase(async ({ createPool, pool }) => {
      const firstPool = createPool(2);
      const input = createQueuedTaskInput("task-al08");
      let first;
      try {
        first = await new PostgresAgentLifecycleFacade(
          createPgSqlClient(firstPool),
        ).createQueuedTask(input);
      } finally {
        await firstPool.end();
      }
      const secondPool = createPool(2);
      try {
        const replayInput = structuredClone(input);
        replayInput.outboxEvent.eventId = "event-task-al08-after-restart";
        const replay = await new PostgresAgentLifecycleFacade(
          createPgSqlClient(secondPool),
        ).createQueuedTask(replayInput);
        assert.deepEqual(replay, first);
        assert.deepEqual(await counts(pool), {
          tasks: 1,
          attempts: 1,
          idempotency: 1,
          outbox: 1,
          sequence: 1,
        });
      } finally {
        await secondPool.end();
      }
    });
  });
}
