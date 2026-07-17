import { createHash } from "node:crypto";
import type { SqlClient, SqlExecutor } from "./sql-client.js";

export class PostgresMigrationError extends Error {
  readonly version: number;
  readonly migrationName: string;

  constructor(message: string, version: number, migrationName: string) {
    super(message);
    this.name = "PostgresMigrationError";
    this.version = version;
    this.migrationName = migrationName;
  }
}

interface Migration {
  version: number;
  name: string;
  statements: readonly string[];
}

const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: "initial_board_persistence",
    statements: [
      `CREATE TABLE board_head (
         board_id TEXT PRIMARY KEY,
         current_sequence BIGINT NOT NULL
       )`,
      `CREATE TABLE board_snapshot (
         snapshot_id TEXT NOT NULL,
         board_id TEXT NOT NULL,
         board_sequence BIGINT NOT NULL,
         document JSONB NOT NULL,
         content_hash TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         CONSTRAINT board_snapshot_pkey PRIMARY KEY (snapshot_id),
         CONSTRAINT board_snapshot_board_sequence_key UNIQUE (board_id, board_sequence)
       )`,
      `CREATE TABLE board_transaction (
         transaction_id TEXT NOT NULL,
         board_id TEXT NOT NULL,
         board_sequence BIGINT NOT NULL,
         payload JSONB NOT NULL,
         CONSTRAINT board_transaction_pkey PRIMARY KEY (transaction_id),
         CONSTRAINT board_transaction_board_sequence_key UNIQUE (board_id, board_sequence)
       )`,
      `CREATE TABLE idempotency_record (
         tenant_id TEXT NOT NULL,
         actor_id TEXT NOT NULL,
         operation TEXT NOT NULL,
         board_scope TEXT NOT NULL,
         idempotency_key TEXT NOT NULL,
         board_id TEXT,
         request_hash TEXT NOT NULL,
         result JSONB NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         CONSTRAINT idempotency_record_pkey
           PRIMARY KEY (tenant_id, actor_id, operation, board_scope, idempotency_key),
         CONSTRAINT idempotency_record_board_scope_check
           CHECK (board_scope = COALESCE(board_id, ''))
       )`,
      `CREATE TABLE outbox_event (
         event_id TEXT NOT NULL,
         sequence BIGINT NOT NULL,
         event_type TEXT NOT NULL,
         tenant_id TEXT NOT NULL,
         project_id TEXT NOT NULL,
         board_id TEXT,
         actor_id TEXT NOT NULL,
         correlation_id TEXT NOT NULL,
         causation_id TEXT NOT NULL,
         payload JSONB NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         published_at TIMESTAMPTZ,
         CONSTRAINT outbox_event_pkey PRIMARY KEY (event_id),
         CONSTRAINT outbox_event_sequence_key UNIQUE (sequence)
       )`,
      `CREATE INDEX outbox_event_pending_idx
         ON outbox_event (sequence)
         WHERE published_at IS NULL`,
      `CREATE INDEX board_snapshot_board_seq_idx
         ON board_snapshot (board_id, board_sequence DESC)`,
      `CREATE INDEX board_transaction_board_seq_idx
         ON board_transaction (board_id, board_sequence, transaction_id)`,
    ],
  },
  {
    version: 2,
    name: "candidate_persistence",
    statements: [
      `CREATE TABLE candidate_set (
         candidate_set_id TEXT PRIMARY KEY,
         task_id TEXT NOT NULL,
         creator_actor_id TEXT NOT NULL,
         base_snapshot_id TEXT NOT NULL,
         base_board_sequence BIGINT NOT NULL,
         visibility TEXT NOT NULL,
         completeness TEXT NOT NULL,
         preview_mode_hint TEXT NOT NULL,
         state TEXT NOT NULL,
         CONSTRAINT candidate_set_base_board_sequence_check
           CHECK (base_board_sequence >= 0),
         CONSTRAINT candidate_set_visibility_check
           CHECK (visibility IN ('private', 'shared')),
         CONSTRAINT candidate_set_completeness_check
           CHECK (completeness IN ('complete', 'partial')),
         CONSTRAINT candidate_set_preview_mode_hint_check
           CHECK (preview_mode_hint IN ('overlay', 'preview-branch')),
         CONSTRAINT candidate_set_state_check
           CHECK (state IN ('draft', 'ready', 'discarded', 'applied', 'expired'))
       )`,
      `CREATE TABLE candidate_revision (
         candidate_revision_id TEXT PRIMARY KEY,
         candidate_set_id TEXT NOT NULL,
         revision_number BIGINT NOT NULL,
         parent_revision_id TEXT,
         payload JSONB NOT NULL,
         CONSTRAINT candidate_revision_revision_number_check
           CHECK (revision_number >= 1),
         CONSTRAINT candidate_revision_set_fkey
           FOREIGN KEY (candidate_set_id)
           REFERENCES candidate_set (candidate_set_id),
         CONSTRAINT candidate_revision_set_number_key
           UNIQUE (candidate_set_id, revision_number),
         CONSTRAINT candidate_revision_set_id_key
           UNIQUE (candidate_set_id, candidate_revision_id),
         CONSTRAINT candidate_revision_parent_fkey
           FOREIGN KEY (candidate_set_id, parent_revision_id)
           REFERENCES candidate_revision (candidate_set_id, candidate_revision_id)
       )`,
      `CREATE INDEX candidate_set_task_idx
         ON candidate_set (task_id, candidate_set_id)`,
      `CREATE TABLE candidate_create_idempotency (
         creator_actor_id TEXT NOT NULL,
         idempotency_key TEXT NOT NULL,
         request_hash TEXT NOT NULL,
         candidate_set_id TEXT NOT NULL,
         CONSTRAINT candidate_create_idempotency_pkey
           PRIMARY KEY (creator_actor_id, idempotency_key),
         CONSTRAINT candidate_create_idempotency_set_fkey
           FOREIGN KEY (candidate_set_id)
           REFERENCES candidate_set (candidate_set_id)
       )`,
      `CREATE TABLE candidate_append_idempotency (
         actor_id TEXT NOT NULL,
         candidate_set_id TEXT NOT NULL,
         idempotency_key TEXT NOT NULL,
         request_hash TEXT NOT NULL,
         candidate_revision_id TEXT NOT NULL,
         CONSTRAINT candidate_append_idempotency_pkey
           PRIMARY KEY (actor_id, candidate_set_id, idempotency_key),
         CONSTRAINT candidate_append_idempotency_revision_fkey
           FOREIGN KEY (candidate_set_id, candidate_revision_id)
           REFERENCES candidate_revision (candidate_set_id, candidate_revision_id)
       )`,
    ],
  },
  {
    version: 3,
    name: "candidate_apply_idempotency",
    statements: [
      `CREATE TABLE candidate_apply_idempotency (
         actor_id TEXT NOT NULL,
         candidate_set_id TEXT NOT NULL,
         idempotency_key TEXT NOT NULL,
         request_hash TEXT NOT NULL,
         result JSONB NOT NULL,
         applied_transaction_id TEXT,
         created_at TIMESTAMPTZ NOT NULL,
         CONSTRAINT candidate_apply_idempotency_pkey
           PRIMARY KEY (actor_id, candidate_set_id, idempotency_key),
         CONSTRAINT candidate_apply_idempotency_set_fkey
           FOREIGN KEY (candidate_set_id)
           REFERENCES candidate_set (candidate_set_id),
         CONSTRAINT candidate_apply_idempotency_transaction_fkey
           FOREIGN KEY (applied_transaction_id)
           REFERENCES board_transaction (transaction_id),
         CONSTRAINT candidate_apply_idempotency_result_check
           CHECK (
             COALESCE(
               CASE result->>'status'
                 WHEN 'applied' THEN
                   applied_transaction_id IS NOT NULL
                   AND applied_transaction_id = result->>'transactionId'
                 WHEN 'conflict' THEN
                   applied_transaction_id IS NULL
                 ELSE FALSE
               END,
               FALSE
             )
           )
       )`,
      `CREATE UNIQUE INDEX candidate_apply_idempotency_applied_set_idx
         ON candidate_apply_idempotency (candidate_set_id)
         WHERE applied_transaction_id IS NOT NULL`,
    ],
  },
  {
    version: 4,
    name: "persistence_owned_outbox_sequence",
    statements: [
      `CREATE TABLE outbox_sequence_state (
         singleton BOOLEAN PRIMARY KEY CHECK (singleton),
         last_sequence BIGINT NOT NULL CHECK (last_sequence >= 0)
       )`,
      `INSERT INTO outbox_sequence_state (singleton, last_sequence)
         SELECT TRUE, COALESCE(MAX(sequence), 0)
         FROM outbox_event`,
    ],
  },
  {
    version: 5,
    name: "durable_undo_lineage_projection",
    statements: [
      `CREATE TABLE undo_lineage (
         original_transaction_id TEXT PRIMARY KEY,
         state TEXT NOT NULL,
         undo_transaction_id TEXT,
         redo_transaction_id TEXT,
         CONSTRAINT undo_lineage_state_check
           CHECK (state IN ('active', 'undone', 'redone')),
         CONSTRAINT undo_lineage_undone_requires_undo_check
           CHECK (
             state <> 'undone'
             OR (undo_transaction_id IS NOT NULL AND redo_transaction_id IS NULL)
           ),
         CONSTRAINT undo_lineage_redone_requires_both_check
           CHECK (
             state <> 'redone'
             OR (undo_transaction_id IS NOT NULL AND redo_transaction_id IS NOT NULL)
           ),
         CONSTRAINT undo_lineage_active_has_no_compensation_check
           CHECK (
             state <> 'active'
             OR (undo_transaction_id IS NULL AND redo_transaction_id IS NULL)
           )
       )`,
      `CREATE TABLE undo_transaction_role (
         transaction_id TEXT PRIMARY KEY,
         original_transaction_id TEXT NOT NULL,
         role TEXT NOT NULL,
         CONSTRAINT undo_transaction_role_role_check
           CHECK (role IN ('original', 'undo', 'redo')),
         CONSTRAINT undo_transaction_role_original_fkey
           FOREIGN KEY (original_transaction_id)
           REFERENCES undo_lineage (original_transaction_id),
         CONSTRAINT undo_transaction_role_original_self_check
           CHECK (role <> 'original' OR transaction_id = original_transaction_id),
         CONSTRAINT undo_transaction_role_original_role_key
           UNIQUE (original_transaction_id, role)
       )`,
      `CREATE TABLE projection_checkpoint (
         projection_name TEXT PRIMARY KEY,
         last_projected_sequence BIGINT NOT NULL,
         CONSTRAINT projection_checkpoint_sequence_check
           CHECK (last_projected_sequence >= 0)
      )`,
    ],
  },
  {
    version: 6,
    name: "durable_agent_lifecycle",
    statements: [
      `CREATE TABLE agent_task (
         task_id TEXT PRIMARY KEY,
         tenant_id TEXT NOT NULL,
         project_id TEXT NOT NULL,
         board_id TEXT NOT NULL,
         actor_id TEXT NOT NULL,
         status TEXT NOT NULL,
         version BIGINT NOT NULL,
         current_attempt_number BIGINT NOT NULL,
         queued_at TIMESTAMPTZ NOT NULL,
         updated_at TIMESTAMPTZ NOT NULL,
         payload JSONB NOT NULL,
         CONSTRAINT agent_task_identity_check
           CHECK (task_id <> '' AND tenant_id <> '' AND project_id <> '' AND board_id <> '' AND actor_id <> ''),
         CONSTRAINT agent_task_status_check
           CHECK (status IN (
             'created', 'planning', 'queued', 'running', 'ready',
             'ready_with_partial_candidates', 'failed', 'timed_out', 'cancelled'
           )),
         CONSTRAINT agent_task_version_check CHECK (version >= 1),
         CONSTRAINT agent_task_current_attempt_check CHECK (current_attempt_number >= 1),
         CONSTRAINT agent_task_payload_projection_check
           CHECK (
             jsonb_typeof(payload) = 'object'
             AND payload->>'id' IS NOT DISTINCT FROM task_id
             AND payload->>'projectId' IS NOT DISTINCT FROM project_id
             AND payload->>'boardId' IS NOT DISTINCT FROM board_id
             AND payload->>'actorId' IS NOT DISTINCT FROM actor_id
             AND payload->>'status' IS NOT DISTINCT FROM status
           ),
         CONSTRAINT agent_task_time_order_check
           CHECK (
             payload ? 'createdAt'
             AND (payload->>'createdAt')::timestamptz <= queued_at
             AND queued_at <= updated_at
           )
       )`,
      `CREATE TABLE agent_attempt (
         attempt_id TEXT PRIMARY KEY,
         task_id TEXT NOT NULL,
         attempt_number BIGINT NOT NULL,
         status TEXT NOT NULL,
         lease_version BIGINT NOT NULL,
         queued_at TIMESTAMPTZ NOT NULL,
         lease_token TEXT,
         lease_owner TEXT,
         lease_expires_at TIMESTAMPTZ,
         heartbeat_at TIMESTAMPTZ,
         completing_fence_token TEXT,
         completing_fence_version BIGINT,
         final_request_hash TEXT,
         terminal_outcome JSONB,
         payload JSONB NOT NULL,
         CONSTRAINT agent_attempt_task_fkey FOREIGN KEY (task_id) REFERENCES agent_task (task_id),
         CONSTRAINT agent_attempt_task_number_key UNIQUE (task_id, attempt_number),
         CONSTRAINT agent_attempt_lease_token_key UNIQUE (lease_token),
         CONSTRAINT agent_attempt_identity_check CHECK (attempt_id <> '' AND task_id <> ''),
         CONSTRAINT agent_attempt_number_check CHECK (attempt_number >= 1),
         CONSTRAINT agent_attempt_lease_version_check CHECK (lease_version >= 0),
         CONSTRAINT agent_attempt_status_check
           CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'timed_out', 'cancelled')),
         CONSTRAINT agent_attempt_payload_projection_check
           CHECK (
             jsonb_typeof(payload) = 'object'
             AND payload->>'id' IS NOT DISTINCT FROM attempt_id
             AND payload->>'taskId' IS NOT DISTINCT FROM task_id
             AND payload ? 'attemptNumber'
             AND (payload->>'attemptNumber')::bigint = attempt_number
             AND payload->>'status' IS NOT DISTINCT FROM status
           ),
         CONSTRAINT agent_attempt_live_lease_check
           CHECK (
             (status = 'running'
               AND lease_token IS NOT NULL AND lease_owner IS NOT NULL
               AND lease_expires_at IS NOT NULL AND heartbeat_at IS NOT NULL)
             OR
             (status <> 'running'
               AND lease_token IS NULL AND lease_owner IS NULL
               AND lease_expires_at IS NULL AND heartbeat_at IS NULL)
           ),
         CONSTRAINT agent_attempt_live_lease_version_check CHECK (status <> 'running' OR lease_version >= 1),
         CONSTRAINT agent_attempt_live_lease_time_check
           CHECK (
             status <> 'running'
             OR ((payload->>'startedAt')::timestamptz <= heartbeat_at AND heartbeat_at < lease_expires_at)
           ),
         CONSTRAINT agent_attempt_fence_check
           CHECK (
             (completing_fence_token IS NULL AND completing_fence_version IS NULL)
             OR (completing_fence_token IS NOT NULL AND completing_fence_version = lease_version)
           ),
         CONSTRAINT agent_attempt_terminal_outcome_check
           CHECK (
             terminal_outcome IS NULL
             OR (jsonb_typeof(terminal_outcome) = 'object'
               AND terminal_outcome ? 'kind'
               AND terminal_outcome ? 'reason'
               AND terminal_outcome->>'kind' IN ('failed', 'timed_out', 'cancelled')
               AND terminal_outcome->>'reason' <> '')
           ),
         CONSTRAINT agent_attempt_status_shape_check
           CHECK (
             CASE status
               WHEN 'queued' THEN
                 lease_version = 0
                 AND NOT (payload ? 'startedAt') AND NOT (payload ? 'finishedAt')
                 AND NOT (payload ? 'outputManifestHash')
                 AND completing_fence_token IS NULL AND final_request_hash IS NULL
                 AND terminal_outcome IS NULL
               WHEN 'running' THEN
                 payload ? 'startedAt' AND NOT (payload ? 'finishedAt')
                 AND NOT (payload ? 'outputManifestHash')
                 AND completing_fence_token IS NULL AND final_request_hash IS NULL
                 AND terminal_outcome IS NULL
               WHEN 'succeeded' THEN
                 payload ? 'startedAt' AND payload ? 'finishedAt'
                 AND payload ? 'outputManifestHash'
                 AND completing_fence_token IS NOT NULL AND final_request_hash IS NOT NULL
                 AND terminal_outcome IS NULL
               WHEN 'failed' THEN
                 payload ? 'startedAt' AND payload ? 'finishedAt'
                 AND NOT (payload ? 'outputManifestHash')
                 AND completing_fence_token IS NOT NULL AND final_request_hash IS NULL
                 AND terminal_outcome IS NOT NULL
                 AND terminal_outcome->>'kind' = 'failed'
               WHEN 'timed_out' THEN
                 payload ? 'startedAt' AND payload ? 'finishedAt'
                 AND NOT (payload ? 'outputManifestHash')
                 AND completing_fence_token IS NOT NULL AND final_request_hash IS NULL
                 AND terminal_outcome IS NOT NULL
                 AND terminal_outcome->>'kind' = 'timed_out'
               WHEN 'cancelled' THEN
                 payload ? 'finishedAt' AND NOT (payload ? 'outputManifestHash')
                 AND final_request_hash IS NULL AND terminal_outcome IS NOT NULL
                 AND terminal_outcome->>'kind' = 'cancelled'
                 AND ((payload ? 'startedAt') = (completing_fence_token IS NOT NULL))
               ELSE FALSE
             END
           )
       )`,
      `ALTER TABLE agent_task
         ADD CONSTRAINT agent_task_current_attempt_fkey
         FOREIGN KEY (task_id, current_attempt_number)
         REFERENCES agent_attempt (task_id, attempt_number)
         DEFERRABLE INITIALLY DEFERRED`,
      `CREATE INDEX agent_task_authorized_read_idx
         ON agent_task (tenant_id, project_id, board_id, task_id)`,
      `CREATE INDEX agent_task_live_queue_idx
         ON agent_task (status, queued_at, task_id)
         WHERE status IN ('queued', 'running')`,
      `CREATE INDEX agent_attempt_claim_idx
         ON agent_attempt (status, queued_at, task_id, attempt_number)
         WHERE status IN ('queued', 'running')`,
      `DO $$
       BEGIN
         IF EXISTS (
           SELECT 1 FROM candidate_set candidate
           LEFT JOIN agent_task task ON task.task_id = candidate.task_id
           WHERE task.task_id IS NULL
         ) THEN
           RAISE EXCEPTION 'candidate_set contains orphan task_id values'
             USING ERRCODE = '23503', CONSTRAINT = 'candidate_set_task_fkey';
         END IF;
       END
       $$`,
      `ALTER TABLE candidate_set
         ADD CONSTRAINT candidate_set_task_fkey
         FOREIGN KEY (task_id) REFERENCES agent_task (task_id)`,
    ],
  },
  {
    version: 7,
    name: "prototype_artifact_persistence",
    statements: [
      `CREATE TABLE prototype_artifact (
         artifact_id TEXT PRIMARY KEY,
         project_id TEXT NOT NULL,
         kind TEXT NOT NULL,
         current_revision_id TEXT NOT NULL,
         created_by TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         deleted_at TIMESTAMPTZ,
         CONSTRAINT prototype_artifact_kind_check CHECK (kind IN ('ui', 'diagram', 'blank'))
       )`,
      `CREATE TABLE prototype_artifact_revision (
         revision_id TEXT PRIMARY KEY,
         artifact_id TEXT NOT NULL REFERENCES prototype_artifact (artifact_id),
         project_id TEXT NOT NULL,
         revision_number INTEGER NOT NULL CHECK (revision_number > 0),
         parent_revision_id TEXT REFERENCES prototype_artifact_revision (revision_id),
         status TEXT NOT NULL,
         document JSONB NOT NULL,
         content_hash TEXT NOT NULL,
         created_by TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         CONSTRAINT prototype_artifact_revision_status_check CHECK (status IN ('draft', 'kept')),
         CONSTRAINT prototype_artifact_revision_number_key UNIQUE (artifact_id, revision_number)
       )`,
      `CREATE INDEX prototype_artifact_project_idx
         ON prototype_artifact (project_id, created_at, artifact_id)
         WHERE deleted_at IS NULL`,
      `CREATE INDEX prototype_artifact_revision_artifact_idx
         ON prototype_artifact_revision (artifact_id, revision_number DESC)`,
    ],
  },
];

function checksumOf(migration: Migration): string {
  const hash = createHash("sha256");
  hash.update(`${migration.version}\n${migration.name}\n`);
  for (const statement of migration.statements) {
    hash.update(statement);
    hash.update("\n");
  }
  return hash.digest("hex");
}

async function ensureLedger(tx: SqlExecutor): Promise<void> {
  await tx.query(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       version INTEGER PRIMARY KEY,
       name TEXT NOT NULL,
       checksum TEXT NOT NULL,
       applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
     )`,
  );
}

export async function migratePostgresPersistence(client: SqlClient): Promise<void> {
  await client.transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock($1)", [4_812_665_001]);
    await ensureLedger(tx);

    const recorded = await tx.query(
      "SELECT version, name, checksum FROM schema_migrations ORDER BY version ASC",
    );
    const byVersion = new Map<number, { name: string; checksum: string }>();
    for (const row of recorded.rows) {
      byVersion.set(Number(row.version), {
        name: String(row.name),
        checksum: String(row.checksum),
      });
    }

    for (const migration of MIGRATIONS) {
      const checksum = checksumOf(migration);
      const existing = byVersion.get(migration.version);
      if (existing !== undefined) {
        if (existing.checksum !== checksum) {
          throw new PostgresMigrationError(
            `migration ${migration.version} (${migration.name}) checksum drift: ` +
              `ledger has a different definition than the current code`,
            migration.version,
            migration.name,
          );
        }
        continue;
      }
      for (const statement of migration.statements) {
        await tx.query(statement);
      }
      await tx.query(
        "INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)",
        [migration.version, migration.name, checksum],
      );
    }
  });
}
