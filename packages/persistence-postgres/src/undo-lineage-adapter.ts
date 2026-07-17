import type { ID } from "@societas/board-schema";
import type {
  UndoLineageRecord,
  UndoLineageStore,
} from "@societas/undo-lineage-store";
import { projectUndoLineageFromOutbox } from "@societas/undo-lineage-projection";

import * as undoLineageOps from "./undo-lineage-operations.js";
import { int8ToSafeNumber, rowToOutbox } from "./codec.js";
import { bindSqlClientToTransaction } from "./sql-client.js";
import type { SqlClient, SqlExecutor } from "./sql-client.js";

const UNDO_LINEAGE_CHECKPOINT = "undo_lineage";
const CHECKPOINT_ADVISORY_KEY = 4_812_665_002;

export class PostgresUndoLineageStore implements UndoLineageStore {
  readonly #client: SqlClient;

  constructor(client: SqlClient) {
    this.#client = client;
  }

  async registerOriginal(input: unknown): Promise<UndoLineageRecord> {
    return this.#client.transaction((tx) => undoLineageOps.registerOriginal(tx, input));
  }

  async recordUndo(input: unknown): Promise<UndoLineageRecord> {
    return this.#client.transaction((tx) => undoLineageOps.recordUndo(tx, input));
  }

  async recordRedo(input: unknown): Promise<UndoLineageRecord> {
    return this.#client.transaction((tx) => undoLineageOps.recordRedo(tx, input));
  }

  async getLineage(originalTransactionId: ID): Promise<UndoLineageRecord | undefined> {
    return this.#client.transaction((tx) =>
      undoLineageOps.getLineage(tx, originalTransactionId),
    );
  }

  async isUndone(originalTransactionId: ID): Promise<boolean> {
    const lineage = await this.getLineage(originalTransactionId);
    return lineage?.state === "undone";
  }
}

async function lockCheckpoint(tx: SqlExecutor): Promise<number> {
  await tx.query("SELECT pg_advisory_xact_lock($1)", [CHECKPOINT_ADVISORY_KEY]);
  const result = await tx.query(
    `SELECT last_projected_sequence FROM projection_checkpoint
     WHERE projection_name = $1 FOR UPDATE`,
    [UNDO_LINEAGE_CHECKPOINT],
  );
  const row = result.rows[0] as { last_projected_sequence: unknown } | undefined;
  if (row === undefined) return -1;
  return int8ToSafeNumber(row.last_projected_sequence, "projectionCheckpoint.lastProjectedSequence");
}

async function saveCheckpoint(tx: SqlExecutor, sequence: number): Promise<void> {
  await tx.query(
    `INSERT INTO projection_checkpoint (projection_name, last_projected_sequence)
     VALUES ($1, $2)
     ON CONFLICT (projection_name)
     DO UPDATE SET last_projected_sequence = EXCLUDED.last_projected_sequence`,
    [UNDO_LINEAGE_CHECKPOINT, sequence],
  );
}

export interface UndoLineageRecoveryResult {
  projectedEventIds: ID[];
  lastProjectedSequence: number;
}

/**
 * Rebuilds the durable undo-lineage projection from the full outbox history
 * after the persisted checkpoint, then advances the checkpoint — all inside a
 * single transaction so a crash before commit rolls back both the projection
 * writes and the checkpoint advance.
 */
export async function recoverUndoLineageProjection(
  client: SqlClient,
): Promise<UndoLineageRecoveryResult> {
  return client.transaction(async (tx) => {
    const checkpoint = await lockCheckpoint(tx);
    const bound = bindSqlClientToTransaction(tx);
    const store = new PostgresUndoLineageStore(bound);
    const events = await listOutboxEventsAfter(tx, checkpoint);
    const { projectedEventIds } = await projectUndoLineageFromOutbox(events, { store });
    const maxSequence = events.reduce(
      (max, event) => (event.sequence > max ? event.sequence : max),
      checkpoint,
    );
    if (maxSequence > checkpoint) {
      await saveCheckpoint(tx, maxSequence);
    }
    return { projectedEventIds, lastProjectedSequence: maxSequence };
  });
}

const OUTBOX_HISTORY_COLUMNS =
  "event_id, sequence, event_type, tenant_id, project_id, board_id, actor_id, " +
  "correlation_id, causation_id, payload, created_at, published_at";

async function listOutboxEventsAfter(tx: SqlExecutor, afterSequence: number) {
  const result = await tx.query(
    `SELECT ${OUTBOX_HISTORY_COLUMNS} FROM outbox_event
     WHERE sequence > $1
     ORDER BY sequence ASC, event_id ASC`,
    [afterSequence],
  );
  return result.rows.map((row) => rowToOutbox(row as never));
}
