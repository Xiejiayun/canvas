import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import type { CandidateSet } from "@societas/agent-contracts";
import { CandidateStoreRejected } from "@societas/candidate-store";
import { Pool } from "pg";
import { PersistenceRejected } from "@societas/persistence-ports";

import {
  createPgSqlClient,
  migratePostgresPersistence,
  PostgresCodecError,
  PostgresMigrationError,
  PostgresPersistenceAdapter,
  type SqlClient,
  type SqlExecutor,
} from "../src/index.js";
import {
  appendCandidateInput,
  boardBundle,
  boardSnapshot,
  createCandidateInput,
  idempotencyRecord,
  OFFSET_TIMESTAMP,
  outboxEvent,
  UTC_TIMESTAMP,
} from "./fixtures.js";
import {
  Barrier,
  PostgresContractHarness,
  sqlState,
  waitForCondition,
  type TestDatabase,
} from "./harness.js";
import { registerCandidateApplyContracts } from "./candidate-apply.contracts.js";
import { registerCandidatePreviewContracts } from "./candidate-preview.contracts.js";
import { registerBoardCommandIdempotencyContracts } from "./board-command-idempotency.contracts.js";
import { registerUndoLineageContracts } from "./undo-lineage.contracts.js";
import { registerBoardHistoryContracts } from "./board-history.contracts.js";
import { registerAgentLifecycleContracts } from "./agent-lifecycle.contracts.js";
import { registerPrototypeArtifactContracts } from "./prototype-artifact.contracts.js";
import { registerPlacementMutationContracts } from "./placement-mutations.contracts.js";
import { registerNativeArtifactMutationContracts } from "./native-artifact-mutations.contracts.js";
import { registerNativeUserReviewContracts } from "./native-user-reviews.contracts.js";
import { registerA26PersistenceContracts } from "./a26-persistence.contracts.js";
import { registerWorkflowGraphContracts } from "./workflow-graph.contracts.js";
import { registerWorkflowRunContracts } from "./workflow-run.contracts.js";
import { registerAgentOrchestrationContracts } from "./agent-orchestration.contracts.js";
import { registerProjectContextContracts } from "./project-context.contracts.js";
import { registerResearchSourceContracts } from "./research-source.contracts.js";
import { registerResearchFolderContracts } from "./research-folder.contracts.js";
import { registerResearchFolderSynthesisContracts } from "./research-folder-synthesis.contracts.js";
import { registerImageArtifactContracts } from "./image-artifact.contracts.js";
import { registerProjectMembershipContracts } from "./project-membership.contracts.js";
import { registerCanvasCommentContracts } from "./canvas-comment.contracts.js";
import { registerCanvasContracts } from "./canvas.contracts.js";
import { registerProjectShareLinkContracts } from "./project-share-link.contracts.js";
import { registerProjectApiTokenContracts } from "./project-api-token.contracts.js";
import { registerProjectWebhookContracts } from "./project-webhook.contracts.js";
import { registerWorkflowScheduleContracts } from "./workflow-schedule.contracts.js";
import { registerUserModelConnectionContracts } from "./user-model-connection.contracts.js";
import { registerGitHubCopilotConnectionContracts } from "./github-copilot-connection.contracts.js";

const harness = new PostgresContractHarness();
const CONCURRENT_ITERATIONS = 10;
const MIGRATION_LOCK_KEY = 4_812_665_001;

before(async () => {
  await harness.start();
});

after(async () => {
  await harness.stop();
});

registerCandidateApplyContracts(harness);
registerCandidatePreviewContracts(harness);
registerBoardCommandIdempotencyContracts(harness);
registerUndoLineageContracts(harness);
registerBoardHistoryContracts(harness);
registerAgentLifecycleContracts(harness);
registerPrototypeArtifactContracts(harness);
registerPlacementMutationContracts(harness);
registerNativeArtifactMutationContracts(harness);
registerNativeUserReviewContracts(harness);
registerA26PersistenceContracts(harness);
registerWorkflowGraphContracts(harness);
registerWorkflowRunContracts(harness);
registerAgentOrchestrationContracts(harness);
registerProjectContextContracts(harness);
registerResearchSourceContracts(harness);
registerResearchFolderContracts(harness);
registerResearchFolderSynthesisContracts(harness);
registerImageArtifactContracts(harness);
registerProjectMembershipContracts(harness);
registerCanvasCommentContracts(harness);
registerCanvasContracts(harness);
registerProjectShareLinkContracts(harness);
registerProjectApiTokenContracts(harness);
registerProjectWebhookContracts(harness);
registerWorkflowScheduleContracts(harness);
registerUserModelConnectionContracts(harness);
registerGitHubCopilotConnectionContracts(harness);

test("[OS01] v4 initializes from existing MAX and assigns the next sequence", async () => {
  await harness.withDatabase(async (database) => {
    await database.pool.query(
      `INSERT INTO outbox_event (
         event_id, sequence, event_type, tenant_id, project_id, board_id, actor_id,
         correlation_id, causation_id, payload, created_at, published_at
       ) VALUES ($1, 41, $2, $3, $4, $5, $6, $7, $8, $9, $10, NULL)`,
      [
        "existing-41",
        "board.transaction.accepted.v1",
        "tenant-1",
        "project-1",
        "board-1",
        "actor-1",
        "correlation-existing",
        "causation-existing",
        {},
        UTC_TIMESTAMP,
      ],
    );
    await database.pool.query("DROP TABLE outbox_sequence_state");
    await database.pool.query("DELETE FROM schema_migrations WHERE version = 4");
    await migratePostgresPersistence(database.client);
    const state = await database.pool.query(
      "SELECT last_sequence FROM outbox_sequence_state WHERE singleton = TRUE",
    );
    assert.equal(String(state.rows[0]?.["last_sequence"]), "41");
    const persisted = await database.boardAdapter.appendOutboxEvent(
      outboxEvent(42, "board-1", "next"),
    );
    assert.equal(persisted.sequence, 42);
  });
});

test("[OS02] separate pools share one monotonic sequence across board and standalone writes", async () => {
  await harness.withDatabase(async (database) => {
    const secondPool = database.createPool(2);
    try {
      const second = new PostgresPersistenceAdapter(createPgSqlClient(secondPool));
      const first = await database.boardAdapter.appendOutboxEvent(
        outboxEvent(1, "board-1", "standalone-a"),
      );
      await second.saveBoardSnapshot(boardSnapshot(0, "board-2", "seed"));
      await second.commitBoardTransaction(boardBundle(1, "board-2", "commit"));
      const third = await database.boardAdapter.appendOutboxEvent(
        outboxEvent(3, "board-1", "standalone-b"),
      );
      assert.equal(first.sequence, 1);
      assert.equal(third.sequence, 3);
      const rows = await database.pool.query(
        "SELECT sequence FROM outbox_event ORDER BY sequence ASC",
      );
      assert.deepEqual(rows.rows.map((row) => Number(row["sequence"])), [1, 2, 3]);
    } finally {
      await secondPool.end();
    }
  });
});

test("[OS03] allocator row lock blocks another pool until the holder commits", async () => {
  await harness.withDatabase(async (database) => {
    const holder = await database.pool.connect();
    const secondPool = database.createPool(1);
    const worker = await secondPool.connect();
    const workerResult = (result: { rows: unknown[]; rowCount: number | null }) => ({
      rows: result.rows as Record<string, unknown>[],
      rowCount: result.rowCount ?? 0,
    });
    const workerClient: SqlClient = {
      async query(text, params) {
        return workerResult(await worker.query(text, params as unknown[] | undefined));
      },
      async transaction(fn) {
        await worker.query("BEGIN");
        const executor: SqlExecutor = {
          async query(text, params) {
            return workerResult(await worker.query(text, params as unknown[] | undefined));
          },
        };
        try {
          const result = await fn(executor);
          await worker.query("COMMIT");
          return result;
        } catch (error) {
          await worker.query("ROLLBACK");
          throw error;
        }
      },
    };
    try {
      const pid = Number((await worker.query("SELECT pg_backend_pid() AS pid")).rows[0]?.["pid"]);
      await holder.query("BEGIN");
      await holder.query(
        "UPDATE outbox_sequence_state SET last_sequence = last_sequence WHERE singleton = TRUE",
      );
      const blocked = new PostgresPersistenceAdapter(workerClient).appendOutboxEvent(
        outboxEvent(1, "board-1", "blocked"),
      );
      await waitForCondition(
        async () => {
          const status = await database.pool.query(
            "SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1",
            [pid],
          );
          return status.rows[0]?.["wait_event_type"] === "Lock";
        },
        () => `worker pid ${pid} did not block on the allocator row`,
      );
      await holder.query("COMMIT");
      assert.equal((await blocked).sequence, 1);
    } finally {
      try { await holder.query("ROLLBACK"); } catch {
        // Release both clients even when rollback fails during test cleanup.
      }
      holder.release();
      worker.release();
      await secondPool.end();
    }
  });
});

test("[OS04] failure after allocation rolls back both the event and counter", async () => {
  await harness.withDatabase(async (database) => {
    const faultClient: SqlClient = {
      query: database.client.query.bind(database.client),
      transaction: (fn) => database.client.transaction((tx) => fn({
        query(text, params) {
          if (/^\s*INSERT INTO outbox_event/u.test(text)) {
            throw new Error("injected post-allocation failure");
          }
          return tx.query(text, params);
        },
      })),
    };
    await assert.rejects(
      new PostgresPersistenceAdapter(faultClient).appendOutboxEvent(
        outboxEvent(1, "board-1", "rollback"),
      ),
      /injected post-allocation failure/u,
    );
    assert.equal(await tableCount(database, "outbox_event"), 0);
    const state = await database.pool.query(
      "SELECT last_sequence FROM outbox_sequence_state WHERE singleton = TRUE",
    );
    assert.equal(String(state.rows[0]?.["last_sequence"]), "0");
  });
});

test("[OS05] exact replay returns the assigned event without advancing the allocator", async () => {
  await harness.withDatabase(async (database) => {
    const draft = outboxEvent(1, "board-1", "replay");
    const first = await database.boardAdapter.appendOutboxEvent(draft);
    const second = await database.boardAdapter.appendOutboxEvent(draft);
    assert.deepEqual(second, first);
    assert.equal(await tableCount(database, "outbox_event"), 1);
    const state = await database.pool.query(
      "SELECT last_sequence FROM outbox_sequence_state WHERE singleton = TRUE",
    );
    assert.equal(String(state.rows[0]?.["last_sequence"]), "1");
  });
});

test("[OS06] BIGINT beyond the JavaScript safe range fails closed and rolls back", async () => {
  await harness.withDatabase(async (database) => {
    await database.pool.query(
      "UPDATE outbox_sequence_state SET last_sequence = $1 WHERE singleton = TRUE",
      [Number.MAX_SAFE_INTEGER],
    );
    await assert.rejects(
      database.boardAdapter.appendOutboxEvent(outboxEvent(1, "board-1", "overflow")),
      (error: unknown) => error instanceof PostgresCodecError,
    );
    assert.equal(await tableCount(database, "outbox_event"), 0);
    const state = await database.pool.query(
      "SELECT last_sequence FROM outbox_sequence_state WHERE singleton = TRUE",
    );
    assert.equal(String(state.rows[0]?.["last_sequence"]), String(Number.MAX_SAFE_INTEGER));
  });
});

function countValue(row: Record<string, unknown> | undefined): number {
  assert.ok(row !== undefined);
  const value = row["count"];
  if (typeof value !== "number") {
    throw new TypeError("Expected PostgreSQL count to decode as a number");
  }
  return value;
}

async function tableCount(database: TestDatabase, table: string, where = ""): Promise<number> {
  assert.match(table, /^[a-z_]+$/);
  const result = await database.pool.query(
    `SELECT COUNT(*)::int AS count FROM ${table}${where.length === 0 ? "" : ` WHERE ${where}`}`,
  );
  return countValue(result.rows[0] as Record<string, unknown> | undefined);
}

async function expectCandidateCode(
  action: Promise<unknown>,
  code: CandidateStoreRejected["rejection"]["code"],
): Promise<void> {
  await assert.rejects(action, (error: unknown) => {
    assert.ok(error instanceof CandidateStoreRejected);
    assert.equal(error.rejection.code, code);
    return true;
  });
}

async function expectPersistenceCode(
  action: Promise<unknown>,
  code: PersistenceRejected["rejection"]["code"],
): Promise<void> {
  await assert.rejects(action, (error: unknown) => {
    assert.ok(error instanceof PersistenceRejected);
    assert.equal(error.rejection.code, code);
    return true;
  });
}

function fulfilled<T>(results: PromiseSettledResult<T>[]): PromiseFulfilledResult<T>[] {
  return results.filter((result): result is PromiseFulfilledResult<T> => result.status === "fulfilled");
}

function rejected<T>(results: PromiseSettledResult<T>[]): PromiseRejectedResult[] {
  return results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
}

async function migrationLedger(database: TestDatabase): Promise<
  Array<{ version: number; name: string; checksum: string; appliedAt: string }>
> {
  const result = await database.pool.query(
    `SELECT version, name, checksum, applied_at
     FROM schema_migrations
     ORDER BY version ASC`,
  );
  return result.rows.map((row) => ({
    version: Number(row["version"]),
    name: String(row["name"]),
    checksum: String(row["checksum"]),
    appliedAt: (row["applied_at"] as Date).toISOString(),
  }));
}

test("[01] fresh migration installs v1 through v47 with required relations", async () => {
  await harness.withDatabase(async (database) => {
    await migratePostgresPersistence(database.client);
    assert.deepEqual(
      (await migrationLedger(database)).map(({ version, name }) => ({ version, name })),
      [
        { version: 1, name: "initial_board_persistence" },
        { version: 2, name: "candidate_persistence" },
        { version: 3, name: "candidate_apply_idempotency" },
        { version: 4, name: "persistence_owned_outbox_sequence" },
        { version: 5, name: "durable_undo_lineage_projection" },
        { version: 6, name: "durable_agent_lifecycle" },
        { version: 7, name: "prototype_artifact_persistence" },
        { version: 8, name: "a26_changeset_uow_and_blob_store" },
        { version: 9, name: "workflow_graph_revisions" },
        { version: 10, name: "workflow_run_event_log" },
        { version: 11, name: "workflow_run_execution_lease" },
        { version: 12, name: "agent_orchestration_observations" },
        { version: 13, name: "project_context_revisions" },
        { version: 14, name: "workflow_branch_decisions" },
        { version: 15, name: "workflow_branch_lookup" },
        { version: 16, name: "research_source_revisions" },
        { version: 17, name: "research_source_utf8_files" },
        { version: 18, name: "research_source_web_pages" },
        { version: 19, name: "research_source_youtube_transcripts" },
        { version: 20, name: "research_folders" },
        { version: 21, name: "research_folder_syntheses" },
        { version: 22, name: "google_auth_sessions" },
        { version: 23, name: "image_artifact_revisions" },
        { version: 24, name: "prototype_artifact_restore_provenance" },
        { version: 25, name: "project_workspace_memberships" },
        { version: 26, name: "project_access_requests" },
        { version: 27, name: "canvas_comment_threads" },
        { version: 28, name: "project_share_links" },
        { version: 29, name: "project_api_tokens" },
        { version: 30, name: "project_webhooks" },
        { version: 31, name: "workflow_schedules" },
        { version: 32, name: "user_model_connections" },
        { version: 33, name: "github_copilot_connections" },
        { version: 34, name: "canvas_sessions_and_board_comments" },
        { version: 35, name: "personal_workspaces" },
        { version: 36, name: "html_app_artifacts" },
        { version: 37, name: "durable_canvas_generations" },
        { version: 38, name: "canvas_soft_deletion" },
        { version: 39, name: "prototype_artifact_fork_origin" },
        { version: 40, name: "repeated_board_history_compensation" },
        { version: 41, name: "native_artifact_resources_and_private_drafts" },
        { version: 42, name: "native_artifact_document_kinds" },
        { version: 43, name: "durable_native_artifact_exports" },
        { version: 44, name: "native_personal_review_history" },
        { version: 45, name: "saved_app_personal_reviews" },
        { version: 46, name: "canvas_and_artifact_read_indexes" },
        { version: 47, name: "hot_path_indexes_and_duplicate_cleanup" },
      ],
    );
    const requiredRelations = [
      "board_head",
      "board_snapshot",
      "board_transaction",
      "candidate_append_idempotency",
      "candidate_apply_idempotency",
      "candidate_create_idempotency",
      "candidate_revision",
      "candidate_set",
      "idempotency_record",
      "outbox_event",
      "outbox_sequence_state",
      "agent_task",
      "agent_attempt",
      "projection_checkpoint",
      "prototype_artifact",
      "prototype_artifact_revision",
      "prototype_artifact_fork",
      "artifact_resource_upload",
      "artifact_revision_resource",
      "artifact_edit_draft",
      "artifact_draft_resource",
      "artifact_draft_checkpoint",
      "artifact_export_job",
      "undo_lineage",
      "undo_transaction_role",
      "workflow_graph",
      "workflow_graph_revision",
      "workflow_graph_save_idempotency",
      "user_model_connection",
      "workflow_run",
      "workflow_run_event",
      "workflow_run_start_idempotency",
      "workflow_run_execution_lease",
      "agent_orchestration_run",
      "agent_orchestration_observation_revision",
      "agent_orchestration_save_idempotency",
      "project_context_head",
      "project_context_revision",
      "project_context_save_idempotency",
      "workflow_branch_decision",
      "research_source",
      "research_source_revision",
      "research_source_ingest_idempotency",
      "research_folder",
      "research_folder_revision",
      "research_folder_member",
      "research_folder_ingest_idempotency",
      "research_folder_synthesis_member",
      "google_auth_identity",
      "google_auth_login_attempt",
      "google_auth_session",
      "image_artifact",
      "image_artifact_revision",
      "image_artifact_write_idempotency",
      "project_membership",
      "project_access_request",
      "project_access_request_create_idempotency",
      "project_access_request_resolve_idempotency",
      "project_membership_change_idempotency",
      "canvas",
      "canvas_generation_run",
      "canvas_comment_thread",
      "canvas_comment_message",
      "canvas_comment_write_idempotency",
      "canvas_comment_activity",
      "project_share_link",
      "project_share_link_write_idempotency",
      "project_api_token",
      "project_webhook_subscription",
      "project_webhook_delivery",
      "project_webhook_delivery_attempt",
      "workflow_schedule",
      "workflow_schedule_create_idempotency",
      "workflow_schedule_trigger",
      "user_github_copilot_connection",
      "github_copilot_oauth_attempt",
      "user_personal_workspace",
    ];
    const relations = await database.pool.query(
      `SELECT relname
       FROM pg_class
       WHERE relkind = 'r'
         AND relname = ANY($1::text[])
       ORDER BY relname ASC`,
      [requiredRelations],
    );
    assert.deepEqual(relations.rows.map((row) => row["relname"]), [...requiredRelations].sort());
    const canvasDeletionColumn = await database.pool.query(
      `SELECT data_type, is_nullable
       FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'canvas' AND column_name = 'deleted_at'`,
    );
    assert.deepEqual(canvasDeletionColumn.rows, [{ data_type: "timestamp with time zone", is_nullable: "YES" }]);
    const copilotSequence = await database.pool.query("SELECT relkind FROM pg_class WHERE relname = 'github_copilot_connection_version' AND relnamespace = 'public'::regnamespace");
    assert.deepEqual(copilotSequence.rows, [{ relkind: "S" }]);
    const lineageConstraint = await database.pool.query(
      `SELECT conname
       FROM pg_constraint
       WHERE conrelid = 'candidate_revision'::regclass
         AND contype = 'f'
         AND conname = 'candidate_revision_parent_fkey'`,
    );
    assert.deepEqual(lineageConstraint.rows, [{ conname: "candidate_revision_parent_fkey" }]);
  }, { migrate: false });
});

test("[02] repeated migration is an exact no-op", async () => {
  await harness.withDatabase(async (database) => {
    await migratePostgresPersistence(database.client);
    const beforeLedger = await migrationLedger(database);
    await migratePostgresPersistence(database.client);
    assert.deepEqual(await migrationLedger(database), beforeLedger);
  }, { migrate: false });
});

test("[03] v1 to v3 upgrade preserves v1 checksum and applied_at", async () => {
  await harness.withDatabase(async (database) => {
    await migratePostgresPersistence(database.client);
    const v1Before = (await migrationLedger(database)).find((row) => row.version === 1);
    assert.ok(v1Before !== undefined);
    await database.client.transaction(async (tx) => {
      await tx.query("DROP TABLE candidate_apply_idempotency");
      await tx.query("DROP TABLE candidate_append_idempotency");
      await tx.query("DROP TABLE candidate_create_idempotency");
      await tx.query("DROP TABLE candidate_revision");
      await tx.query("DROP TABLE candidate_set");
      await tx.query("DELETE FROM schema_migrations WHERE version IN (2, 3)");
    });

    await migratePostgresPersistence(database.client);
    const ledger = await migrationLedger(database);
    const v1After = ledger.find((row) => row.version === 1);
    assert.deepEqual(v1After, v1Before);
    assert.equal(ledger.find((row) => row.version === 2)?.name, "candidate_persistence");
    assert.equal(
      ledger.find((row) => row.version === 3)?.name,
      "candidate_apply_idempotency",
    );
    const relation = await database.pool.query("SELECT to_regclass('candidate_revision') AS name");
    assert.equal(relation.rows[0]?.["name"], "candidate_revision");
    const applyRelation = await database.pool.query(
      "SELECT to_regclass('candidate_apply_idempotency') AS name",
    );
    assert.equal(applyRelation.rows[0]?.["name"], "candidate_apply_idempotency");
  }, { migrate: false });
});

test("[04] concurrent migrations to v47 serialize through the advisory lock", async () => {
  for (let iteration = 0; iteration < CONCURRENT_ITERATIONS; iteration += 1) {
    await harness.withDatabase(async (database) => {
      const holder = await database.pool.connect();
      await holder.query("BEGIN");
      await holder.query("SELECT pg_advisory_xact_lock($1::bigint)", [MIGRATION_LOCK_KEY]);
      const barrier = new Barrier(2);
      const migrate = async (): Promise<void> => {
        await barrier.wait();
        await migratePostgresPersistence(database.client);
      };
      const first = migrate();
      const second = migrate();
      let conditionError: unknown;
      try {
        await waitForCondition(
          async () => {
            const waiting = await database.pool.query(
              `SELECT COUNT(*)::int AS count
               FROM pg_locks
               WHERE locktype = 'advisory' AND NOT granted`,
            );
            return countValue(waiting.rows[0] as Record<string, unknown> | undefined) >= 2;
          },
          async () => JSON.stringify((await database.pool.query(
            `SELECT locktype, mode, granted, pid
             FROM pg_locks
             WHERE locktype = 'advisory'
             ORDER BY pid ASC`,
          )).rows),
        );
      } catch (error) {
        conditionError = error;
      } finally {
        await holder.query("COMMIT");
        holder.release();
      }
      await Promise.all([first, second]);
      if (conditionError !== undefined) throw conditionError;
      assert.deepEqual((await migrationLedger(database)).map((row) => row.version), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47]);
    }, { migrate: false });
  }
});

test("[05] checksum drift on v2 raises PostgresMigrationError", async () => {
  await harness.withDatabase(async (database) => {
    await migratePostgresPersistence(database.client);
    await database.pool.query(
      "UPDATE schema_migrations SET checksum = $2 WHERE version = $1",
      [2, "drifted-checksum"],
    );
    await assert.rejects(migratePostgresPersistence(database.client), (error: unknown) => {
      assert.ok(error instanceof PostgresMigrationError);
      assert.equal(error.version, 2);
      assert.equal(error.migrationName, "candidate_persistence");
      return true;
    });
  }, { migrate: false });
});

test("[06] JSONB round-trips nested values through the real driver", async () => {
  await harness.withDatabase(async ({ boardAdapter }) => {
    const nested = {
      array: [1, true, null, { deep: "value" }],
      object: { alpha: "beta", count: 2 },
    };
    const idempotency = idempotencyRecord(1, "board-json", "json", UTC_TIMESTAMP, nested);
    const event = outboxEvent(1, "board-json", "json", UTC_TIMESTAMP, nested);
    await boardAdapter.saveIdempotencyRecord(idempotency);
    await boardAdapter.appendOutboxEvent(event);
    assert.deepEqual(
      (await boardAdapter.getIdempotencyRecord(idempotency.scope, idempotency.idempotencyKey))?.result,
      nested,
    );
    assert.deepEqual((await boardAdapter.listPendingOutboxEvents())[0]?.payload, nested);
  });
});

test("[07] TIMESTAMPTZ values normalize offset-equivalent timestamps", async () => {
  await harness.withDatabase(async ({ boardAdapter, pool }) => {
    const snapshot = boardSnapshot(1, "board-time", "time", OFFSET_TIMESTAMP);
    const idempotency = idempotencyRecord(1, "board-time", "time", OFFSET_TIMESTAMP);
    const event = outboxEvent(1, "board-time", "time", OFFSET_TIMESTAMP);
    await boardAdapter.saveBoardSnapshot(snapshot);
    await boardAdapter.saveIdempotencyRecord(idempotency);
    await boardAdapter.appendOutboxEvent(event);
    await boardAdapter.markOutboxEventPublished(event.eventId, OFFSET_TIMESTAMP);

    assert.equal((await boardAdapter.getBoardSnapshot(snapshot.snapshotId))?.createdAt, UTC_TIMESTAMP);
    assert.equal(
      (await boardAdapter.getIdempotencyRecord(idempotency.scope, idempotency.idempotencyKey))?.createdAt,
      UTC_TIMESTAMP,
    );
    const stored = await pool.query(
      "SELECT created_at, published_at FROM outbox_event WHERE event_id = $1",
      [event.eventId],
    );
    assert.equal((stored.rows[0]?.["created_at"] as Date).toISOString(), UTC_TIMESTAMP);
    assert.equal((stored.rows[0]?.["published_at"] as Date).toISOString(), UTC_TIMESTAMP);
  });
});

test("[08] BIGINT safe boundary round-trips and unsafe values fail closed", async () => {
  await harness.withDatabase(async ({ boardAdapter, candidateStore, pool }) => {
    const safe = Number.MAX_SAFE_INTEGER;
    const snapshot = boardSnapshot(safe, "board-bigint", "safe");
    await boardAdapter.saveBoardSnapshot(snapshot);
    assert.equal((await boardAdapter.getBoardSnapshot(snapshot.snapshotId))?.boardSequence, safe);

    await candidateStore.createCandidateSet(
      createCandidateInput("set-bigint", "actor-1", "create-bigint", "hash-bigint", safe),
    );
    assert.equal((await candidateStore.getCandidateSet("set-bigint", "actor-1"))?.baseBoardSequence, safe);
    await pool.query(
      "UPDATE candidate_set SET base_board_sequence = $2::bigint WHERE candidate_set_id = $1",
      ["set-bigint", "9007199254740992"],
    );
    await assert.rejects(candidateStore.getCandidateSet("set-bigint", "actor-1"), PostgresCodecError);
  });
});

test("[09] same-revision board commits CAS to exactly one winner", async () => {
  await harness.withDatabase(async ({ boardAdapter, pool }) => {
    for (let iteration = 0; iteration < CONCURRENT_ITERATIONS; iteration += 1) {
      const boardId = `board_cas_${iteration}`;
      const barrier = new Barrier(2);
      const run = async (suffix: string): Promise<void> => {
        await barrier.wait();
        await boardAdapter.commitBoardTransaction(
          boardBundle(1, boardId, suffix, UTC_TIMESTAMP),
        );
      };
      const results = await Promise.allSettled([run("a"), run("b")]);
      assert.equal(fulfilled(results).length, 1);
      assert.equal(rejected(results).length, 1);
      const failure = rejected(results)[0]?.reason;
      assert.ok(failure instanceof PersistenceRejected);
      assert.equal(failure.rejection.code, "conflicting_record");
      const counts = await pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM board_snapshot WHERE board_id = $1) AS snapshots,
           (SELECT COUNT(*)::int FROM board_transaction WHERE board_id = $1) AS transactions,
           (SELECT COUNT(*)::int FROM idempotency_record WHERE board_id = $1) AS idempotency,
           (SELECT COUNT(*)::int FROM outbox_event WHERE board_id = $1) AS outbox,
           (SELECT current_sequence::int FROM board_head WHERE board_id = $1) AS head`,
        [boardId],
      );
      assert.deepEqual(counts.rows[0], {
        snapshots: 1,
        transactions: 1,
        idempotency: 1,
        outbox: 1,
        head: 1,
      });
    }
  });
});

test("[10] board snapshot unique conflicts map to canonical rejection", async () => {
  await harness.withDatabase(async ({ boardAdapter }) => {
    const first = boardSnapshot(1, "board-unique", "first");
    await boardAdapter.saveBoardSnapshot(first);
    await expectPersistenceCode(
      boardAdapter.saveBoardSnapshot({ ...first, contentHash: "different" }),
      "conflicting_record",
    );
    await expectPersistenceCode(
      boardAdapter.saveBoardSnapshot(boardSnapshot(1, "board-unique", "second")),
      "conflicting_record",
    );
  });
});

test("[11] late board commit failure rolls back every earlier write", async () => {
  await harness.withDatabase(async ({ boardAdapter, pool }) => {
    await pool.query(
      `ALTER TABLE outbox_event
       ADD CONSTRAINT contract_outbox_rollback_check
       CHECK (event_type <> 'test.rollback')`,
    );
    const bundle = boardBundle(1, "board-rollback", "rollback");
    bundle.outboxEvent.eventType = "test.rollback";
    await assert.rejects(boardAdapter.commitBoardTransaction(bundle), (error: unknown) => {
      assert.equal(sqlState(error), "23514");
      return true;
    });
    for (const table of [
      "board_head",
      "board_snapshot",
      "board_transaction",
      "idempotency_record",
      "outbox_event",
    ]) {
      assert.equal(await tableCount({ pool } as TestDatabase, table), 0);
    }
  });
});

test("[12] exact board replay accepts offset-equivalent timestamps", async () => {
  await harness.withDatabase(async ({ boardAdapter, pool }) => {
    await boardAdapter.commitBoardTransaction(boardBundle(1, "board-replay", "same", UTC_TIMESTAMP));
    await boardAdapter.commitBoardTransaction(boardBundle(1, "board-replay", "same", OFFSET_TIMESTAMP));
    const counts = await pool.query(
      `SELECT
         (SELECT COUNT(*)::int FROM board_snapshot) AS snapshots,
         (SELECT COUNT(*)::int FROM board_transaction) AS transactions,
         (SELECT COUNT(*)::int FROM idempotency_record) AS idempotency,
         (SELECT COUNT(*)::int FROM outbox_event) AS outbox`,
    );
    assert.deepEqual(counts.rows[0], {
      snapshots: 1,
      transactions: 1,
      idempotency: 1,
      outbox: 1,
    });
  });
});

test("[13] concurrent candidate create preserves scope and id precedence", async () => {
  await harness.withDatabase(async ({ candidateStore, pool }) => {
    for (let iteration = 0; iteration < CONCURRENT_ITERATIONS; iteration += 1) {
      const exactId = `set_create_exact_${iteration}`;
      const exact = createCandidateInput(exactId, "actor-1", `exact-key-${iteration}`, `exact-hash-${iteration}`);
      const exactBarrier = new Barrier(2);
      const exactRun = async (): Promise<CandidateSet> => {
        await exactBarrier.wait();
        return candidateStore.createCandidateSet(exact);
      };
      const exactResults = await Promise.all([exactRun(), exactRun()]);
      assert.deepEqual(exactResults[0], exactResults[1]);

      const reusedId = `set_create_reused_${iteration}`;
      const reusedBarrier = new Barrier(2);
      const reusedRun = async (hash: string): Promise<CandidateSet> => {
        await reusedBarrier.wait();
        return candidateStore.createCandidateSet(
          createCandidateInput(reusedId, "actor-1", `reused-key-${iteration}`, hash),
        );
      };
      const reusedResults = await Promise.allSettled([
        reusedRun(`hash-a-${iteration}`),
        reusedRun(`hash-b-${iteration}`),
      ]);
      assert.equal(fulfilled(reusedResults).length, 1);
      const reusedFailure = rejected(reusedResults)[0]?.reason;
      assert.ok(reusedFailure instanceof CandidateStoreRejected);
      assert.equal(reusedFailure.rejection.code, "idempotency_key_reused");

      await expectCandidateCode(
        candidateStore.createCandidateSet(
          createCandidateInput(exactId, "actor-2", `other-key-${iteration}`, `other-hash-${iteration}`),
        ),
        "candidate_set_exists",
      );
    }
    assert.equal(await tableCount({ pool } as TestDatabase, "candidate_create_idempotency"), 20);
    assert.equal(await tableCount({ pool } as TestDatabase, "candidate_set"), 20);
  });
});

test("[14] concurrent append on one set assigns contiguous lineage", async () => {
  await harness.withDatabase(async ({ candidateStore }) => {
    for (let iteration = 0; iteration < CONCURRENT_ITERATIONS; iteration += 1) {
      const setId = `set_append_distinct_${iteration}`;
      await candidateStore.createCandidateSet(createCandidateInput(setId));
      const barrier = new Barrier(2);
      const append = async (suffix: string) => {
        await barrier.wait();
        return candidateStore.appendCandidateRevision(
          appendCandidateInput(setId, `revision_${iteration}_${suffix}`),
        );
      };
      await Promise.all([append("a"), append("b")]);
      const revisions = await candidateStore.listCandidateRevisions(setId, "actor-1");
      assert.deepEqual(revisions.map((revision) => revision.revisionNumber), [1, 2]);
      assert.equal(revisions[1]?.parentRevisionId, revisions[0]?.id);
    }
  });
});

test("[15] concurrent append exact replay and reused hash classify after the row lock", async () => {
  await harness.withDatabase(async ({ candidateStore }) => {
    for (let iteration = 0; iteration < CONCURRENT_ITERATIONS; iteration += 1) {
      const setId = `set_append_replay_${iteration}`;
      await candidateStore.createCandidateSet(createCandidateInput(setId));
      const input = appendCandidateInput(
        setId,
        `revision_replay_${iteration}`,
        "actor-1",
        `append-replay-key-${iteration}`,
        `append-replay-hash-${iteration}`,
      );
      const barrier = new Barrier(2);
      const run = async () => {
        await barrier.wait();
        return candidateStore.appendCandidateRevision(input);
      };
      const revisions = await Promise.all([run(), run()]);
      assert.deepEqual(revisions[0], revisions[1]);
      await expectCandidateCode(
        candidateStore.appendCandidateRevision({ ...input, requestHash: `different-${iteration}` }),
        "idempotency_key_reused",
      );
    }
  });
});

test("[16] cross-set concurrent revision id race has one canonical winner", async () => {
  await harness.withDatabase(async ({ candidateStore, pool }) => {
    for (let iteration = 0; iteration < CONCURRENT_ITERATIONS; iteration += 1) {
      const leftSet = `set_revision_left_${iteration}`;
      const rightSet = `set_revision_right_${iteration}`;
      const revisionId = `revision_global_${iteration}`;
      await candidateStore.createCandidateSet(createCandidateInput(leftSet));
      await candidateStore.createCandidateSet(createCandidateInput(rightSet));
      const barrier = new Barrier(2);
      const append = async (setId: string) => {
        await barrier.wait();
        return candidateStore.appendCandidateRevision(appendCandidateInput(setId, revisionId));
      };
      const results = await Promise.allSettled([append(leftSet), append(rightSet)]);
      assert.equal(fulfilled(results).length, 1);
      const failure = rejected(results)[0]?.reason;
      assert.ok(failure instanceof CandidateStoreRejected);
      assert.equal(failure.rejection.code, "candidate_revision_exists");
      const rows = await pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM candidate_revision WHERE candidate_revision_id = $1) AS revisions,
           (SELECT COUNT(*)::int FROM candidate_append_idempotency WHERE candidate_revision_id = $1) AS idempotency`,
        [revisionId],
      );
      assert.deepEqual(rows.rows[0], { revisions: 1, idempotency: 1 });
    }
  });
});

test("[17] lineage composite foreign key rejects a cross-set parent", async () => {
  await harness.withDatabase(async ({ candidateStore, pool }) => {
    await candidateStore.createCandidateSet(createCandidateInput("set-lineage-a"));
    await candidateStore.createCandidateSet(createCandidateInput("set-lineage-b"));
    const parent = await candidateStore.appendCandidateRevision(
      appendCandidateInput("set-lineage-a", "revision-lineage-a"),
    );
    const sameSetParent = await candidateStore.appendCandidateRevision(
      appendCandidateInput("set-lineage-b", "revision-lineage-b-1"),
    );
    const payload = structuredClone(sameSetParent);
    await assert.rejects(
      pool.query(
        `INSERT INTO candidate_revision
           (candidate_revision_id, candidate_set_id, revision_number, parent_revision_id, payload)
         VALUES ($1, $2, $3, $4, $5)`,
        ["revision-lineage-b-2", "set-lineage-b", 2, parent.id, payload],
      ),
      (error: unknown) => {
        assert.equal(sqlState(error), "23503");
        return true;
      },
    );
    const appended = await candidateStore.appendCandidateRevision(
      appendCandidateInput("set-lineage-b", "revision-lineage-b-2"),
    );
    assert.equal(appended.parentRevisionId, sameSetParent.id);
  });
});

test("[18] candidate visibility changes only through creator share", async () => {
  await harness.withDatabase(async ({ candidateStore }) => {
    const input = createCandidateInput("set-visibility");
    await candidateStore.createCandidateSet(input);
    await expectCandidateCode(
      candidateStore.getCandidateSet(input.id, "actor-2"),
      "candidate_not_visible",
    );
    assert.deepEqual(await candidateStore.listCandidateSetsForTask(input.taskId, "actor-2"), []);
    await expectCandidateCode(
      candidateStore.shareCandidateSet({ candidateSetId: input.id, actorId: "actor-2" }),
      "candidate_mutation_forbidden",
    );
    await candidateStore.shareCandidateSet({ candidateSetId: input.id, actorId: "actor-1" });
    assert.equal((await candidateStore.getCandidateSet(input.id, "actor-2"))?.visibility, "shared");
  });
});

test("[19] concurrent terminal transitions produce one final state", async () => {
  await harness.withDatabase(async ({ candidateStore }) => {
    for (let iteration = 0; iteration < CONCURRENT_ITERATIONS; iteration += 1) {
      const setId = `set_state_${iteration}`;
      await candidateStore.createCandidateSet(createCandidateInput(setId));
      await candidateStore.appendCandidateRevision(
        appendCandidateInput(setId, `revision_state_${iteration}`),
      );
      await candidateStore.transitionCandidateSet({
        candidateSetId: setId,
        actorId: "actor-1",
        targetState: "ready",
      });
      const barrier = new Barrier(2);
      const transition = async (targetState: "applied" | "discarded") => {
        await barrier.wait();
        return candidateStore.transitionCandidateSet({
          candidateSetId: setId,
          actorId: "actor-1",
          targetState,
        });
      };
      const results = await Promise.allSettled([transition("applied"), transition("discarded")]);
      assert.equal(fulfilled(results).length, 1);
      const failure = rejected(results)[0]?.reason;
      assert.ok(failure instanceof CandidateStoreRejected);
      assert.equal(failure.rejection.code, "invalid_state_transition");
      const state = (await candidateStore.getCandidateSet(setId, "actor-1"))?.state;
      assert.ok(state === "applied" || state === "discarded");
    }
  });
});

test("[20] transaction rollback releases a max-one pool client", async () => {
  await harness.withDatabase(async ({ databaseName, createPool }) => {
    const pool = createPool(1);
    const client = createPgSqlClient(pool);
    try {
      await pool.query("CREATE TABLE contract_pool_release (value INTEGER NOT NULL)");
      const marker = new Error("rollback marker");
      await assert.rejects(
        client.transaction(async (tx) => {
          await tx.query("INSERT INTO contract_pool_release (value) VALUES (1)");
          throw marker;
        }),
        marker,
      );
      assert.equal(countValue((await pool.query(
        "SELECT COUNT(*)::int AS count FROM contract_pool_release",
      )).rows[0] as Record<string, unknown> | undefined), 0);
      await client.transaction(async (tx) => {
        await tx.query("INSERT INTO contract_pool_release (value) VALUES (2)");
      });
      assert.equal(pool.totalCount, 1, databaseName);
      assert.equal(pool.idleCount, 1, databaseName);
      assert.equal(pool.waitingCount, 0, databaseName);
    } finally {
      await pool.end();
    }
  });
});

test("[21] constraint failure leaves the pool reusable", async () => {
  await harness.withDatabase(async ({ createPool }) => {
    const pool: Pool = createPool(1);
    const client = createPgSqlClient(pool);
    try {
      await pool.query(
        "CREATE TABLE contract_pool_constraint (value INTEGER NOT NULL CHECK (value > 0))",
      );
      await assert.rejects(
        client.transaction(async (tx) => {
          await tx.query("INSERT INTO contract_pool_constraint (value) VALUES (-1)");
        }),
        (error: unknown) => {
          assert.equal(sqlState(error), "23514");
          return true;
        },
      );
      await client.transaction(async (tx) => {
        await tx.query("INSERT INTO contract_pool_constraint (value) VALUES (1)");
      });
      assert.equal(countValue((await pool.query(
        "SELECT COUNT(*)::int AS count FROM contract_pool_constraint",
      )).rows[0] as Record<string, unknown> | undefined), 1);
      assert.equal(pool.waitingCount, 0);
    } finally {
      await pool.end();
    }
  });
});
