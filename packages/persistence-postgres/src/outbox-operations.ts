import { rejectPersistence } from "@societas/persistence-ports";
import type { OutboxEvent, OutboxEventDraft } from "@societas/persistence-ports";

import {
  canonicalizeOutboxDraftInput,
  canonicalizeOutboxInput,
  int8ToSafeNumber,
  outboxToRow,
  PostgresCodecError,
  rowToOutbox,
} from "./codec.js";
import type { SqlExecutor } from "./sql-client.js";

const OUTBOX_COLUMNS =
  "event_id, sequence, event_type, tenant_id, project_id, board_id, actor_id, " +
  "correlation_id, causation_id, payload, created_at, published_at";

function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
      return false;
    }
    return left.every((value, index) => deepEqual(value, right[index]));
  }
  if (
    typeof left !== "object" ||
    left === null ||
    typeof right !== "object" ||
    right === null
  ) {
    return false;
  }
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord).sort();
  const rightKeys = Object.keys(rightRecord).sort();
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key, index) =>
        key === rightKeys[index] && deepEqual(leftRecord[key], rightRecord[key]),
    )
  );
}

export function outboxDraftOf(event: OutboxEvent): OutboxEventDraft {
  const { sequence: _sequence, publishedAt: _publishedAt, ...draft } = event;
  void _sequence;
  void _publishedAt;
  return draft;
}

function conflict(message: string, detail: Record<string, unknown>): never {
  rejectPersistence("conflicting_record", message, detail);
}

export async function lockOutboxSequenceState(tx: SqlExecutor): Promise<number> {
  const result = await tx.query(
    "SELECT last_sequence FROM outbox_sequence_state WHERE singleton = TRUE FOR UPDATE",
  );
  const row = result.rows[0] as { last_sequence?: unknown } | undefined;
  if (row?.last_sequence === undefined) {
    throw new PostgresCodecError(
      "outbox sequence state singleton is missing",
      "outbox_sequence_state.last_sequence",
    );
  }
  return int8ToSafeNumber(row.last_sequence, "outbox_sequence_state.last_sequence");
}

export async function allocateOutboxSequence(tx: SqlExecutor): Promise<number> {
  const result = await tx.query(
    `UPDATE outbox_sequence_state
     SET last_sequence = last_sequence + 1
     WHERE singleton = TRUE
     RETURNING last_sequence`,
  );
  const row = result.rows[0] as { last_sequence?: unknown } | undefined;
  if (row?.last_sequence === undefined) {
    throw new PostgresCodecError(
      "outbox sequence state singleton is missing",
      "outbox_sequence_state.last_sequence",
    );
  }
  return int8ToSafeNumber(row.last_sequence, "outbox_sequence_state.last_sequence");
}

export async function getOutboxEvent(
  tx: SqlExecutor,
  eventId: string,
): Promise<OutboxEvent | undefined> {
  const result = await tx.query(
    `SELECT ${OUTBOX_COLUMNS} FROM outbox_event WHERE event_id = $1`,
    [eventId],
  );
  const row = result.rows[0];
  return row === undefined ? undefined : rowToOutbox(row as never);
}

export async function listTaskOutboxEventsAfter(
  tx: SqlExecutor,
  taskId: string,
  afterSequence = -1,
): Promise<OutboxEvent[]> {
  const result = await tx.query(
    `SELECT ${OUTBOX_COLUMNS} FROM outbox_event
     WHERE sequence > $1 AND correlation_id = $2
     ORDER BY sequence ASC, event_id ASC`,
    [afterSequence, taskId],
  );
  return result.rows.map((row) => rowToOutbox(row as never));
}

export async function listOutboxEventsAfter(
  tx: SqlExecutor,
  afterSequence = -1,
  limit?: number,
): Promise<OutboxEvent[]> {
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) {
    rejectPersistence("invalid_record", "limit must be a positive safe integer");
  }
  const result = limit === undefined
    ? await tx.query(
        `SELECT ${OUTBOX_COLUMNS} FROM outbox_event
         WHERE sequence > $1
         ORDER BY sequence ASC, event_id ASC`,
        [afterSequence],
      )
    : await tx.query(
        `SELECT ${OUTBOX_COLUMNS} FROM outbox_event
         WHERE sequence > $1
         ORDER BY sequence ASC, event_id ASC
         LIMIT $2`,
        [afterSequence, limit],
      );
  return result.rows.map((row) => rowToOutbox(row as never));
}

export async function listProjectOutboxEventsAfter(
  tx: SqlExecutor,
  projectId: string,
  afterSequence: number,
  limit: number,
): Promise<OutboxEvent[]> {
  const result = await tx.query(
    `SELECT ${OUTBOX_COLUMNS} FROM outbox_event
     WHERE project_id = $1 AND sequence > $2
     ORDER BY sequence ASC, event_id ASC
     LIMIT $3`,
    [projectId, afterSequence, limit],
  );
  return result.rows.map((row) => rowToOutbox(row as never));
}

export async function insertOutboxEvent(
  tx: SqlExecutor,
  event: OutboxEvent,
): Promise<boolean> {
  const row = outboxToRow(event);
  const inserted = await tx.query(
    `INSERT INTO outbox_event (${OUTBOX_COLUMNS})
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     ON CONFLICT DO NOTHING
     RETURNING event_id`,
    [
      row.eventId,
      row.sequence,
      row.eventType,
      row.tenantId,
      row.projectId,
      row.boardId,
      row.actorId,
      row.correlationId,
      row.causationId,
      row.payload,
      row.createdAt,
      row.publishedAt,
    ],
  );
  if (inserted.rowCount === 1) return true;

  const existingById = await getOutboxEvent(tx, row.eventId);
  if (existingById !== undefined) {
    if (deepEqual(existingById, canonicalizeOutboxInput(event))) return false;
    conflict("eventId already refers to a different outbox event", { eventId: event.eventId });
  }
  conflict("sequence already refers to a different outbox event", { sequence: event.sequence });
}

export async function appendOutboxEvent(
  tx: SqlExecutor,
  event: OutboxEventDraft,
): Promise<OutboxEvent> {
  await lockOutboxSequenceState(tx);
  const canonicalDraft = canonicalizeOutboxDraftInput(event);
  const existing = await getOutboxEvent(tx, event.eventId);
  if (existing !== undefined) {
    if (deepEqual(outboxDraftOf(existing), canonicalDraft)) return structuredClone(existing);
    conflict("eventId already refers to a different outbox event", { eventId: event.eventId });
  }
  const persisted = {
    ...canonicalDraft,
    sequence: await allocateOutboxSequence(tx),
  };
  await insertOutboxEvent(tx, persisted);
  return structuredClone(persisted);
}
