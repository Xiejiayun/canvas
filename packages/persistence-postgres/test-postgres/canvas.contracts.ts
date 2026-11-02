import assert from "node:assert/strict";
import { test } from "node:test";

import { bindSqlClientToTransaction, CanvasStoreError, createPgSqlClient, migratePostgresPersistence, PostgresCanvasStore, type CanvasRecord, type SqlClient } from "../src/index.js";
import type { PostgresContractHarness } from "./harness.js";

const NOW = "2026-09-14T01:00:00.000Z";
const LATER = "2026-09-14T02:00:00.000Z";
const LATEST = "2026-09-14T03:00:00.000Z";
const record = (canvasId: string): CanvasRecord => ({ tenantId: "tenant-1", projectId: "project-1", canvasId, title: `Title ${canvasId}`, intent: `Intent ${canvasId}`, createdBy: "owner-1", createdAt: NOW });

async function snapshot(sql: SqlClient, canvasId: string, sequence: number, createdAt: string, elements: Record<string, unknown> = {}) {
  await sql.query(
    `INSERT INTO board_snapshot (snapshot_id, board_id, board_sequence, document, content_hash, created_at)
     VALUES ($1, $2, $3, $4::jsonb, 'test-hash', $5)`,
    [`snapshot-${canvasId}-${sequence}`, canvasId, sequence, JSON.stringify({ id: canvasId, projectId: "project-1", elements }), createdAt],
  );
}

export function registerCanvasContracts(harness: PostgresContractHarness): void {
  test("[CV05] canvas deletion is scoped, durable, idempotent and prevents resurrection", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresCanvasStore(database.client);
      await store.create(record("canvas-delete"));
      await store.create(record("canvas-keep"));
      await snapshot(database.client, "canvas-delete", 0, NOW);
      assert.equal(await store.delete("tenant-other", "project-1", "canvas-delete", LATER), false);
      assert.equal(await store.delete("tenant-1", "project-other", "canvas-delete", LATER), false);
      assert.equal(await store.delete("tenant-1", "project-1", "missing", LATER), false);
      assert.equal(await store.delete("tenant-1", "project-1", "canvas-delete", LATER), true);
      assert.equal(await store.delete("tenant-1", "project-1", "canvas-delete", LATEST), true);
      const reloaded = new PostgresCanvasStore(database.client);
      assert.equal(await reloaded.get("tenant-1", "project-1", "canvas-delete"), undefined);
      assert.equal((await reloaded.get("tenant-1", "project-1", "canvas-delete", { includeDeleted: true }))?.deletedAt, LATER);
      assert.deepEqual((await reloaded.list("tenant-1", "project-1")).map(canvas => canvas.canvasId), ["canvas-keep"]);
      await assert.rejects(reloaded.create(record("canvas-delete")), (error: unknown) => error instanceof CanvasStoreError && error.code === "idempotency_conflict");
      assert.equal((await database.client.query("SELECT * FROM board_snapshot WHERE board_id = 'canvas-delete'")).rowCount, 1);
    });
  });

  test("[CV01] canvas history survives store restart and orders current board snapshots with artifact counts", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresCanvasStore(database.client);
      for (const id of ["canvas-a", "canvas-b", "canvas-c"]) await store.create({ ...record(id), ...(id === "canvas-c" ? { intent: "" } : {}) });
      await snapshot(database.client, "canvas-a", 0, LATEST, { obsolete: { type: "ui", artifactId: "gone" } });
      await snapshot(database.client, "canvas-a", 1, LATER, { web: { type: "ui", artifactId: "web" }, diagram: { type: "diagram", artifactId: "diagram" }, poster: { type: "poster", artifactId: "poster" }, scene: { type: "model3d", artifactId: "scene" }, invalid: { type: "poster" }, frame: { type: "frame" } });
      await snapshot(database.client, "canvas-b", 0, LATER);
      const reloaded = new PostgresCanvasStore(database.client);
      const history = await reloaded.list("tenant-1", "project-1");
      assert.deepEqual(history.map(({ canvasId, updatedAt, prototypeCount }) => ({ canvasId, updatedAt, prototypeCount })), [
        { canvasId: "canvas-a", updatedAt: LATER, prototypeCount: 4 },
        { canvasId: "canvas-b", updatedAt: LATER, prototypeCount: 0 },
        { canvasId: "canvas-c", updatedAt: NOW, prototypeCount: 0 },
      ]);
      assert.deepEqual(await reloaded.get("tenant-1", "project-1", "canvas-b"), record("canvas-b"));
      assert.equal((await reloaded.get("tenant-1", "project-1", "canvas-c"))?.intent, "");
      assert.equal(await reloaded.get("tenant-2", "project-1", "canvas-b"), undefined);
      assert.equal(await reloaded.get("tenant-1", "project-2", "canvas-b"), undefined);
      assert.deepEqual(await reloaded.list("tenant-2", "project-1"), []);
      assert.deepEqual(await reloaded.list("tenant-1", "project-2"), []);
    });
  });

  test("[CV06] unfinished tasks remain discoverable across restart, lease expiry and completion without leaking other scopes", async () => {
    await harness.withDatabase(async database => {
      const store = new PostgresCanvasStore(database.client);
      await store.create(record("tasks"));
      await store.create({ ...record("empty"), createdAt: LATER });
      for (const [id, status, scope] of [
        ["running", "running", {}], ["expired", "running", {}], ["failed", "failed", {}], ["done", "completed", {}],
        ["foreign-tenant", "failed", { tenantId: "other" }], ["foreign-project", "failed", { projectId: "other" }], ["foreign-board", "failed", { boardId: "other" }],
      ] as const) {
        await database.client.query(`INSERT INTO canvas_generation_run
          (tenant_id, project_id, board_id, generation_id, prototype_id, actor_id, request, status, owner_token, lease_expires_at, updated_at)
          VALUES ($1,$2,$3,$4,$4,'owner-1','{}'::jsonb,$5,$6,
          CASE WHEN $5 = 'running' THEN clock_timestamp() + $7 * interval '1 hour' ELSE NULL END,$8)`,
        ["tenantId" in scope ? scope.tenantId : "tenant-1", "projectId" in scope ? scope.projectId : "project-1", "boardId" in scope ? scope.boardId : "tasks", id, status, status === "running" ? id : null, id === "expired" ? -1 : 1, LATEST]);
      }
      const reloaded = new PostgresCanvasStore(database.client);
      const catalog = await reloaded.list("tenant-1", "project-1");
      assert.deepEqual(catalog.map(canvas => canvas.canvasId), ["tasks", "empty"]);
      assert.equal(catalog[0]?.prototypeCount, 0);
      assert.equal(catalog[0]?.updatedAt, LATEST);
      assert.deepEqual(catalog[0]?.generationActivity, { running: 1, interrupted: 1, failed: 1 });
      assert.equal(catalog[1]?.generationActivity, undefined);
      assert.deepEqual(await reloaded.generationSummary("tenant-1", "project-1", "tasks"), { updatedAt: LATEST, generationActivity: { running: 1, interrupted: 1, failed: 1 } });
      await database.client.query("UPDATE canvas_generation_run SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE generation_id = 'running'");
      assert.deepEqual((await reloaded.list("tenant-1", "project-1"))[0]?.generationActivity, { running: 0, interrupted: 2, failed: 1 });
      await database.client.query("UPDATE canvas_generation_run SET status = 'completed', owner_token = NULL, lease_expires_at = NULL WHERE tenant_id = 'tenant-1' AND project_id = 'project-1' AND board_id = 'tasks'");
      await snapshot(database.client, "tasks", 0, LATEST, { scene: { type: "model3d", artifactId: "scene-result" } });
      const completed = (await reloaded.list("tenant-1", "project-1"))[0]!;
      assert.equal(completed.generationActivity, undefined);
      assert.equal(completed.prototypeCount, 1);
    });
  });

  test("[CV02] concurrent canvas creation replays once and rejects changed payload, creator, or scope without leaking records", async () => {
    await harness.withDatabase(async (database) => {
      const first = new PostgresCanvasStore(database.client);
      const pool = database.createPool(2);
      try {
        const second = new PostgresCanvasStore(createPgSqlClient(pool));
        const input = record("canvas-concurrent");
        const results = await Promise.all([first.create(input), second.create(input)]);
        assert.deepEqual(results.map((result) => result.replayed).sort(), [false, true]);
        assert.deepEqual((await second.create({ ...input, createdAt: LATER })).canvas, input);
        for (const changed of [{ title: "Changed title" }, { intent: "Changed intent" }, { createdBy: "other-owner" }, { tenantId: "other-tenant" }, { projectId: "other-project" }]) {
          await assert.rejects(first.create({ ...input, ...changed }), (error: unknown) => error instanceof CanvasStoreError && error.code === "idempotency_conflict" && error.message === "Canvas identifier is already in use");
        }
        assert.equal((await first.list(input.tenantId, input.projectId)).length, 1);
        assert.deepEqual(await first.list("other-tenant", input.projectId), []);
      } finally {
        await pool.end();
      }
    });
  });

  test("[CV03] canvas metadata and initial board snapshot share their caller transaction", async () => {
    await harness.withDatabase(async (database) => {
      await assert.rejects(database.client.transaction(async (tx) => {
        const bound = bindSqlClientToTransaction(tx);
        await new PostgresCanvasStore(bound).create(record("canvas-rollback"));
        await snapshot(bound, "canvas-rollback", 0, NOW);
        throw new Error("abort initial board");
      }), /abort initial board/);
      assert.equal(await new PostgresCanvasStore(database.client).get("tenant-1", "project-1", "canvas-rollback"), undefined);
      assert.equal((await database.client.query("SELECT * FROM board_snapshot WHERE board_id = 'canvas-rollback'")).rowCount, 0);
      await database.client.transaction(async (tx) => {
        const bound = bindSqlClientToTransaction(tx);
        await new PostgresCanvasStore(bound).create(record("canvas-committed"));
        await snapshot(bound, "canvas-committed", 0, NOW);
      });
      assert.equal((await new PostgresCanvasStore(database.client).list("tenant-1", "project-1")).length, 1);
    });
  });

  test("[CV04] appending the canvas migration preserves legacy comments, replays, and prior migration checksums", async () => {
    await harness.withDatabase(async (database) => {
      const legacyClient: SqlClient = {
        query: (query, params) => database.client.query(query, params),
        transaction: (action) => database.client.transaction(async (tx) => {
          let canvasMigration = false;
          return action({ query: async (query, params) => {
            if (query.startsWith("CREATE TABLE canvas (")) canvasMigration = true;
            return canvasMigration ? { rows: [], rowCount: 0 } : tx.query(query, params);
          } });
        }),
      };
      await migratePostgresPersistence(legacyClient);
      await database.client.query(`INSERT INTO canvas_comment_thread
        (tenant_id, project_id, thread_id, anchor_kind, anchor_x, anchor_y, status, created_by, created_by_display_name, created_at, updated_at)
        VALUES ('tenant-1', 'project-1', 'legacy-thread', 'coordinate', 1, 2, 'open', 'owner-1', 'Owner', $1, $1)`, [NOW]);
      await database.client.query(`INSERT INTO canvas_comment_write_idempotency
        (tenant_id, project_id, actor_id, idempotency_key, operation, request_hash, result, created_at)
        VALUES ('tenant-1', 'project-1', 'owner-1', 'legacy-replay', 'create_thread', 'legacy-hash', '{"legacy":true}'::jsonb, $1)`, [NOW]);
      const beforeComments = await database.client.query("SELECT to_jsonb(t) AS record FROM canvas_comment_thread t");
      const beforeReplay = await database.client.query("SELECT to_jsonb(t) AS record FROM canvas_comment_write_idempotency t");
      const beforeLedger = await database.client.query("SELECT * FROM schema_migrations ORDER BY version");
      assert.equal(beforeLedger.rowCount, 33);
      await migratePostgresPersistence(database.client);
      assert.deepEqual((await database.client.query("SELECT to_jsonb(t) - 'board_id' AS record FROM canvas_comment_thread t")).rows, beforeComments.rows);
      assert.deepEqual((await database.client.query("SELECT to_jsonb(t) - 'board_id' AS record FROM canvas_comment_write_idempotency t")).rows, beforeReplay.rows);
      assert.deepEqual((await database.client.query("SELECT * FROM schema_migrations WHERE version <= 33 ORDER BY version")).rows, beforeLedger.rows);
      assert.equal((await database.client.query("SELECT board_id FROM canvas_comment_thread")).rows[0]?.board_id, null);
      await migratePostgresPersistence(database.client);
    }, { migrate: false });
  });
}
