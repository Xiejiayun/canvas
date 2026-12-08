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

const DEFAULT_RECOVERY_BATCH_SIZE = 500;

export interface RecoverUndoLineageOptions {
  batchSize?: number;
}

/**
 * Rebuilds the durable undo-lineage projection from outbox history after the
 * persisted checkpoint in bounded transactional batches, advancing the
 * checkpoint atomically with each batch so crashes roll back the in-flight
 * batch without holding a single unbounded transaction across the entire table.
 */
export async function recoverUndoLineageProjection(
  client: SqlClient,
  options: RecoverUndoLineageOptions = {},
): Promise<UndoLineageRecoveryResult> {
  const batchSize = options.batchSize ?? DEFAULT_RECOVERY_BATCH_SIZE;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new RangeError("batchSize must be a positive safe integer");
  }
  const allProjectedEventIds: ID[] = [];
  let lastProjectedSequence = -1;

  while (true) {
    const batch = await client.transaction(async (tx) => {
      const checkpoint = await lockCheckpoint(tx);
      const bound = bindSqlClientToTransaction(tx);
      const store = new PostgresUndoLineageStore(bound);
      const events = await listOutboxEventsAfter(tx, checkpoint, batchSize);
      if (events.length === 0) {
        return { projectedEventIds: [] as ID[], lastProjectedSequence: checkpoint, hasMore: false };
      }
      const { projectedEventIds } = await projectUndoLineageFromOutbox(events, { store });
      const maxSequence = events.reduce(
        (max, event) => (event.sequence > max ? event.sequence : max),
        checkpoint,
      );
      if (maxSequence > checkpoint) {
        await saveCheckpoint(tx, maxSequence);
      }
      return {
        projectedEventIds,
        lastProjectedSequence: maxSequence,
        hasMore: events.length === batchSize,
      };
    });
    allProjectedEventIds.push(...batch.projectedEventIds);
    lastProjectedSequence = batch.lastProjectedSequence;
    if (!batch.hasMore) break;
  }

  return { projectedEventIds: allProjectedEventIds, lastProjectedSequence };
}

const OUTBOX_HISTORY_COLUMNS =
  "event_id, sequence, event_type, tenant_id, project_id, board_id, actor_id, " +
  "correlation_id, causation_id, payload, created_at, published_at";

async function listOutboxEventsAfter(tx: SqlExecutor, afterSequence: number, limit: number) {
  const result = await tx.query(
    `SELECT ${OUTBOX_HISTORY_COLUMNS} FROM outbox_event
     WHERE sequence > $1
     ORDER BY sequence ASC, event_id ASC
     LIMIT $2`,
    [afterSequence, limit],
  );
  return result.rows.map((row) => rowToOutbox(row as never));
}
