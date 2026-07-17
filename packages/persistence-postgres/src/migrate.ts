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
