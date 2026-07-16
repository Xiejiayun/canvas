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
    await ensureLedger(tx);
    await tx.query("SELECT pg_advisory_xact_lock($1)", [4_812_665_001]);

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
