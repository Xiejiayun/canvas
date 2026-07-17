import type { BoardTransaction, ID, ISODateTime } from "@societas/board-schema";
import { rejectPersistence } from "@societas/persistence-ports";
import type {
  BoardSnapshotRecord,
  CommitBoardTransactionInput,
  IdempotencyRecord,
  IdempotencyScope,
  OutboxEvent,
  OutboxEventDraft,
  PersistencePort,
} from "@societas/persistence-ports";

import {
  assertJsonCompatible,
  boardScopeOf,
  canonicalizeIdempotencyInput,
  canonicalizeOutboxDraftInput,
  canonicalizeOutboxInput,
  canonicalizeSnapshotInput,
  canonicalizeTransactionInput,
  idempotencyToRow,
  int8ToSafeNumber,
  normalizeInputTimestamp,
  outboxToRow,
  PostgresCodecError,
  rowToIdempotency,
  rowToOutbox,
  rowToSnapshot,
  rowToTransaction,
  snapshotToRow,
  toCanonicalUtc,
} from "./codec.js";
import type { SqlExecutor, SqlClient } from "./sql-client.js";

function requireNonEmpty(value: string, field: string): void {
  if (typeof value !== "string" || value === "") {
    rejectPersistence("invalid_record", `${field} must be a non-empty string`);
  }
}

function requireSequence(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    rejectPersistence("invalid_record", `${field} must be a safe integer >= 0`);
  }
}

function validateSnapshot(snapshot: BoardSnapshotRecord): void {
  requireNonEmpty(snapshot.snapshotId, "snapshot.snapshotId");
  requireNonEmpty(snapshot.boardId, "snapshot.boardId");
  requireSequence(snapshot.boardSequence, "snapshot.boardSequence");
  requireNonEmpty(snapshot.contentHash, "snapshot.contentHash");
  requireNonEmpty(snapshot.createdAt, "snapshot.createdAt");
  if (snapshot.verified !== true) {
    rejectPersistence("invalid_record", "snapshot.verified must be true");
  }
  if (
    snapshot.document.id !== snapshot.boardId ||
    snapshot.document.boardRevision !== snapshot.boardSequence
  ) {
    rejectPersistence(
      "invalid_record",
      "snapshot document identity/revision does not match record",
    );
  }
}

function validateTransaction(transaction: BoardTransaction): void {
  requireNonEmpty(transaction.transactionId, "transaction.transactionId");
  requireNonEmpty(transaction.boardId, "transaction.boardId");
  requireSequence(transaction.beforeBoardRevision, "transaction.beforeBoardRevision");
  requireSequence(transaction.afterBoardRevision, "transaction.afterBoardRevision");
  requireSequence(transaction.boardSequence, "transaction.boardSequence");
  if (
    transaction.afterBoardRevision !== transaction.boardSequence ||
    transaction.afterBoardRevision <= transaction.beforeBoardRevision
  ) {
    rejectPersistence("invalid_record", "transaction revisions must advance to boardSequence");
  }
}

function validateScope(scope: IdempotencyScope): void {
  requireNonEmpty(scope.tenantId, "idempotency.scope.tenantId");
  requireNonEmpty(scope.actorId, "idempotency.scope.actorId");
  requireNonEmpty(scope.operation, "idempotency.scope.operation");
  if (scope.boardId !== undefined) requireNonEmpty(scope.boardId, "idempotency.scope.boardId");
}

function validateIdempotency(record: IdempotencyRecord): void {
  validateScope(record.scope);
  requireNonEmpty(record.idempotencyKey, "idempotency.idempotencyKey");
  requireNonEmpty(record.requestHash, "idempotency.requestHash");
  requireNonEmpty(record.createdAt, "idempotency.createdAt");
}

function validateOutboxDraft(event: OutboxEventDraft): void {
  if ("sequence" in event || "publishedAt" in event) {
    rejectPersistence(
      "invalid_record",
      "outbox sequence and publishedAt are persistence-owned",
    );
  }
  requireNonEmpty(event.eventId, "outbox.eventId");
  requireNonEmpty(event.eventType, "outbox.eventType");
  requireNonEmpty(event.tenantId, "outbox.tenantId");
  requireNonEmpty(event.projectId, "outbox.projectId");
  if (event.boardId !== undefined) requireNonEmpty(event.boardId, "outbox.boardId");
  requireNonEmpty(event.actorId, "outbox.actorId");
  requireNonEmpty(event.correlationId, "outbox.correlationId");
  requireNonEmpty(event.causationId, "outbox.causationId");
  requireNonEmpty(event.createdAt, "outbox.createdAt");
}

function draftOf(event: OutboxEvent): OutboxEventDraft {
  const { sequence: _sequence, publishedAt: _publishedAt, ...draft } = event;
  return draft;
}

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

function conflict(message: string, detail: Record<string, unknown>): never {
  rejectPersistence("conflicting_record", message, detail);
}

const SNAPSHOT_COLUMNS =
  "snapshot_id, board_id, board_sequence, document, content_hash, created_at";
const TRANSACTION_COLUMNS = "transaction_id, board_id, board_sequence, payload";
const IDEMPOTENCY_COLUMNS =
  "tenant_id, actor_id, operation, board_id, idempotency_key, request_hash, result, created_at";
const OUTBOX_COLUMNS =
  "event_id, sequence, event_type, tenant_id, project_id, board_id, actor_id, " +
  "correlation_id, causation_id, payload, created_at, published_at";

export class PostgresPersistenceAdapter implements PersistencePort {
  readonly #client: SqlClient;

  constructor(client: SqlClient) {
    this.#client = client;
  }

  async #lockBoardHead(tx: SqlExecutor, boardId: ID): Promise<number> {
    await tx.query(
      `INSERT INTO board_head (board_id, current_sequence)
       VALUES ($1, 0)
       ON CONFLICT (board_id) DO NOTHING`,
      [boardId],
    );
    const head = await tx.query(
      "SELECT current_sequence FROM board_head WHERE board_id = $1 FOR UPDATE",
      [boardId],
    );
    const row = head.rows[0];
    if (row === undefined) {
      throw new PostgresCodecError(
        "board_head row disappeared after upsert",
        "board_head.current_sequence",
      );
    }
    return int8ToSafeNumber(
      (row as { current_sequence: unknown }).current_sequence,
      "board_head.current_sequence",
    );
  }

  async #advanceBoardHead(
    tx: SqlExecutor,
    boardId: ID,
    currentSequence: number,
    targetSequence: number,
  ): Promise<void> {
    if (targetSequence > currentSequence) {
      await tx.query(
        "UPDATE board_head SET current_sequence = $2 WHERE board_id = $1",
        [boardId, targetSequence],
      );
    }
  }

  async getLatestBoardSnapshot(boardId: ID): Promise<BoardSnapshotRecord | undefined> {
    return this.#getLatestBoardSnapshot(this.#client, boardId);
  }

  async #getLatestBoardSnapshot(
    tx: SqlExecutor,
    boardId: ID,
  ): Promise<BoardSnapshotRecord | undefined> {
    const result = await tx.query(
      `SELECT ${SNAPSHOT_COLUMNS} FROM board_snapshot
       WHERE board_id = $1
       ORDER BY board_sequence DESC, snapshot_id ASC
       LIMIT 1`,
      [boardId],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : rowToSnapshot(row as never);
  }

  async getBoardSnapshot(snapshotId: ID): Promise<BoardSnapshotRecord | undefined> {
    const result = await this.#client.query(
      `SELECT ${SNAPSHOT_COLUMNS} FROM board_snapshot WHERE snapshot_id = $1`,
      [snapshotId],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : rowToSnapshot(row as never);
  }

  async saveBoardSnapshot(snapshot: BoardSnapshotRecord): Promise<void> {
    validateSnapshot(snapshot);
    await this.#client.transaction(async (tx) => {
      const currentSequence = await this.#lockBoardHead(tx, snapshot.boardId);
      const latest = await this.#getLatestBoardSnapshot(tx, snapshot.boardId);
      if (currentSequence !== (latest?.boardSequence ?? 0)) {
        throw new PostgresCodecError(
          "board_head is inconsistent with the latest persisted snapshot",
          "board_head.current_sequence",
        );
      }
      await this.#insertSnapshot(tx, snapshot);
      await this.#advanceBoardHead(
        tx,
        snapshot.boardId,
        currentSequence,
        snapshot.boardSequence,
      );
    });
  }

  async #insertSnapshot(tx: SqlExecutor, snapshot: BoardSnapshotRecord): Promise<boolean> {
    const row = snapshotToRow(snapshot);
    const canonical = canonicalizeSnapshotInput(snapshot);
    const inserted = await tx.query(
      `INSERT INTO board_snapshot (${SNAPSHOT_COLUMNS})
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT DO NOTHING
       RETURNING snapshot_id`,
      [
        row.snapshotId,
        row.boardId,
        row.boardSequence,
        row.document,
        row.contentHash,
        row.createdAt,
      ],
    );
    if (inserted.rowCount === 1) return true;

    const byId = await tx.query(
      `SELECT ${SNAPSHOT_COLUMNS} FROM board_snapshot WHERE snapshot_id = $1`,
      [row.snapshotId],
    );
    const existingById = byId.rows[0];
    if (existingById !== undefined) {
      if (deepEqual(rowToSnapshot(existingById as never), canonical)) return false;
      conflict("snapshotId already refers to a different record", {
        snapshotId: snapshot.snapshotId,
      });
    }
    conflict("boardSequence already has a different snapshot", {
      boardId: snapshot.boardId,
      boardSequence: snapshot.boardSequence,
    });
  }

  async getBoardTransaction(transactionId: ID): Promise<BoardTransaction | undefined> {
    const result = await this.#client.query(
      `SELECT ${TRANSACTION_COLUMNS} FROM board_transaction WHERE transaction_id = $1`,
      [transactionId],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : rowToTransaction(row as never);
  }

  async listBoardTransactions(
    boardId: ID,
    afterBoardSequence = -1,
  ): Promise<BoardTransaction[]> {
    const result = await this.#client.query(
      `SELECT ${TRANSACTION_COLUMNS} FROM board_transaction
       WHERE board_id = $1 AND board_sequence > $2
       ORDER BY board_sequence ASC, transaction_id ASC`,
      [boardId, afterBoardSequence],
    );
    return result.rows.map((row) => rowToTransaction(row as never));
  }

  async getIdempotencyRecord(
    scope: IdempotencyScope,
    idempotencyKey: string,
  ): Promise<IdempotencyRecord | undefined> {
    validateScope(scope);
    requireNonEmpty(idempotencyKey, "idempotencyKey");
    return this.#getIdempotencyRecord(this.#client, scope, idempotencyKey);
  }

  async #getIdempotencyRecord(
    tx: SqlExecutor,
    scope: IdempotencyScope,
    idempotencyKey: string,
  ): Promise<IdempotencyRecord | undefined> {
    const result = await tx.query(
      `SELECT ${IDEMPOTENCY_COLUMNS} FROM idempotency_record
       WHERE tenant_id = $1 AND actor_id = $2 AND operation = $3
         AND board_scope = $4 AND idempotency_key = $5`,
      [scope.tenantId, scope.actorId, scope.operation, boardScopeOf(scope), idempotencyKey],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : rowToIdempotency(row as never);
  }

  async saveIdempotencyRecord(record: IdempotencyRecord): Promise<void> {
    validateIdempotency(record);
    await this.#client.transaction(async (tx) => {
      await this.#insertIdempotency(tx, record);
    });
  }

  async #insertIdempotency(tx: SqlExecutor, record: IdempotencyRecord): Promise<boolean> {
    const row = idempotencyToRow(record);
    const inserted = await tx.query(
      `INSERT INTO idempotency_record
         (tenant_id, actor_id, operation, board_scope, idempotency_key,
          board_id, request_hash, result, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT DO NOTHING
       RETURNING idempotency_key`,
      [
        row.tenantId,
        row.actorId,
        row.operation,
        row.boardScope,
        row.idempotencyKey,
        row.boardId,
        row.requestHash,
        row.result,
        row.createdAt,
      ],
    );
    if (inserted.rowCount === 1) return true;

    const existing = await this.#getIdempotencyRecord(tx, record.scope, record.idempotencyKey);
    if (existing !== undefined && deepEqual(existing, canonicalizeIdempotencyInput(record))) {
      return false;
    }
    rejectPersistence(
      "idempotency_key_reused",
      "idempotency key was reused with different data",
      { idempotencyKey: record.idempotencyKey },
    );
  }

  async appendOutboxEvent(event: OutboxEventDraft): Promise<OutboxEvent> {
    validateOutboxDraft(event);
    return this.#client.transaction(async (tx) => {
      await this.#lockOutboxSequenceState(tx);
      const canonicalDraft = canonicalizeOutboxDraftInput(event);
      const existing = await this.#existsOutbox(tx, event.eventId);
      if (existing !== undefined) {
        if (deepEqual(draftOf(existing), canonicalDraft)) return structuredClone(existing);
        conflict("eventId already refers to a different outbox event", {
          eventId: event.eventId,
        });
      }
      const persisted = {
        ...canonicalDraft,
        sequence: await this.#allocateOutboxSequence(tx),
      };
      await this.#insertOutbox(tx, persisted);
      return structuredClone(persisted);
    });
  }

  async #lockOutboxSequenceState(tx: SqlExecutor): Promise<number> {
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

  async #allocateOutboxSequence(tx: SqlExecutor): Promise<number> {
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

  async #insertOutbox(tx: SqlExecutor, event: OutboxEvent): Promise<boolean> {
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

    const byId = await tx.query(
      `SELECT ${OUTBOX_COLUMNS} FROM outbox_event WHERE event_id = $1`,
      [row.eventId],
    );
    const existingById = byId.rows[0];
    if (existingById !== undefined) {
      if (deepEqual(rowToOutbox(existingById as never), canonicalizeOutboxInput(event))) {
        return false;
      }
      conflict("eventId already refers to a different outbox event", {
        eventId: event.eventId,
      });
    }
    conflict("sequence already refers to a different outbox event", {
      sequence: event.sequence,
    });
  }

  async listPendingOutboxEvents(afterSequence = -1): Promise<OutboxEvent[]> {
    const result = await this.#client.query(
      `SELECT ${OUTBOX_COLUMNS} FROM outbox_event
       WHERE published_at IS NULL AND sequence > $1
       ORDER BY sequence ASC, event_id ASC`,
      [afterSequence],
    );
    return result.rows.map((row) => rowToOutbox(row as never));
  }

  async listOutboxEventsAfter(afterSequence = -1): Promise<OutboxEvent[]> {
    const result = await this.#client.query(
      `SELECT ${OUTBOX_COLUMNS} FROM outbox_event
       WHERE sequence > $1
       ORDER BY sequence ASC, event_id ASC`,
      [afterSequence],
    );
    return result.rows.map((row) => rowToOutbox(row as never));
  }

  async markOutboxEventPublished(eventId: ID, publishedAt: ISODateTime): Promise<void> {
    requireNonEmpty(eventId, "eventId");
    requireNonEmpty(publishedAt, "publishedAt");
    const canonicalPublishedAt = normalizeInputTimestamp(publishedAt, "publishedAt");
    await this.#client.transaction(async (tx) => {
      const current = await tx.query(
        "SELECT published_at FROM outbox_event WHERE event_id = $1 FOR UPDATE",
        [eventId],
      );
      const row = current.rows[0];
      if (row === undefined) {
        rejectPersistence("record_not_found", "outbox event was not found", { eventId });
      }
      const existingPublished = (row as { published_at: unknown }).published_at;
      if (existingPublished !== null && existingPublished !== undefined) {
        const existingIso = toCanonicalUtc(existingPublished, "outbox.publishedAt");
        if (existingIso === canonicalPublishedAt) return;
        conflict("outbox event was already published at a different time", { eventId });
      }
      await tx.query(
        "UPDATE outbox_event SET published_at = $2 WHERE event_id = $1",
        [eventId, canonicalPublishedAt],
      );
    });
  }

  async commitBoardTransaction(input: CommitBoardTransactionInput): Promise<void> {
    validateSnapshot(input.snapshot);
    validateTransaction(input.transaction);
    validateIdempotency(input.idempotencyRecord);
    validateOutboxDraft(input.outboxEvent);
    const { snapshot, transaction, idempotencyRecord, outboxEvent } = input;
    if (
      snapshot.boardId !== transaction.boardId ||
      snapshot.boardSequence !== transaction.afterBoardRevision ||
      (idempotencyRecord.scope.boardId !== undefined &&
        idempotencyRecord.scope.boardId !== transaction.boardId) ||
      (outboxEvent.boardId !== undefined && outboxEvent.boardId !== transaction.boardId)
    ) {
      rejectPersistence("invalid_record", "atomic board commit records do not align");
    }

    await this.#client.transaction(async (tx) => {
      const canonicalSnapshot = canonicalizeSnapshotInput(snapshot);
      const canonicalTransaction = canonicalizeTransactionInput(transaction);
      const canonicalIdempotency = canonicalizeIdempotencyInput(idempotencyRecord);
      const canonicalOutbox = canonicalizeOutboxDraftInput(outboxEvent);

      const currentSequence = await this.#lockBoardHead(tx, transaction.boardId);
      await this.#lockOutboxSequenceState(tx);
      const latest = await this.#getLatestBoardSnapshot(tx, transaction.boardId);
      const latestSequence = latest?.boardSequence ?? 0;
      if (currentSequence !== latestSequence) {
        throw new PostgresCodecError(
          "board_head is inconsistent with the latest persisted snapshot",
          "board_head.current_sequence",
        );
      }

      const existingSnapshot = await this.#existsSnapshot(tx, snapshot.snapshotId);
      const existingTransaction = await this.#existsTransaction(tx, transaction.transactionId);
      const existingIdempotency = await this.#getIdempotencyRecord(
        tx,
        idempotencyRecord.scope,
        idempotencyRecord.idempotencyKey,
      );
      const existingOutbox = await this.#existsOutbox(tx, outboxEvent.eventId);
      const existingRecords = [
        existingSnapshot,
        existingTransaction,
        existingIdempotency,
        existingOutbox,
      ];
      if (existingRecords.some((record) => record !== undefined)) {
        if (
          existingSnapshot !== undefined &&
          existingTransaction !== undefined &&
          existingIdempotency !== undefined &&
          existingOutbox !== undefined &&
          deepEqual(existingSnapshot, canonicalSnapshot) &&
          deepEqual(existingTransaction, canonicalTransaction) &&
          deepEqual(existingIdempotency, canonicalIdempotency) &&
          deepEqual(draftOf(existingOutbox), canonicalOutbox)
        ) {
          return;
        }
        if (
          existingIdempotency !== undefined &&
          !deepEqual(existingIdempotency, canonicalIdempotency)
        ) {
          rejectPersistence(
            "idempotency_key_reused",
            "idempotency key was reused with different data",
            { idempotencyKey: idempotencyRecord.idempotencyKey },
          );
        }
        conflict("atomic board commit conflicts with an existing record", {
          transactionId: transaction.transactionId,
        });
      }

      const sequenceTransaction = await tx.query(
        `SELECT transaction_id FROM board_transaction
         WHERE board_id = $1 AND board_sequence = $2`,
        [transaction.boardId, transaction.boardSequence],
      );
      if (sequenceTransaction.rows[0] !== undefined) {
        conflict("boardSequence already has a different transaction", {
          boardId: transaction.boardId,
          boardSequence: transaction.boardSequence,
        });
      }

      if (
        (latest === undefined && transaction.beforeBoardRevision !== 0) ||
        (latest !== undefined && latest.boardSequence !== transaction.beforeBoardRevision)
      ) {
        conflict("transaction beforeBoardRevision is not the latest persisted snapshot", {
          boardId: transaction.boardId,
          beforeBoardRevision: transaction.beforeBoardRevision,
          latestBoardSequence: latest?.boardSequence,
        });
      }

      await this.#insertSnapshot(tx, snapshot);
      await this.#insertTransaction(tx, canonicalTransaction);
      await this.#insertIdempotency(tx, idempotencyRecord);
      await this.#insertOutbox(tx, {
        ...canonicalOutbox,
        sequence: await this.#allocateOutboxSequence(tx),
      });

      await this.#advanceBoardHead(
        tx,
        transaction.boardId,
        currentSequence,
        transaction.boardSequence,
      );
    });
  }

  async #existsSnapshot(tx: SqlExecutor, snapshotId: ID): Promise<BoardSnapshotRecord | undefined> {
    const result = await tx.query(
      `SELECT ${SNAPSHOT_COLUMNS} FROM board_snapshot WHERE snapshot_id = $1`,
      [snapshotId],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : rowToSnapshot(row as never);
  }

  async #existsTransaction(tx: SqlExecutor, transactionId: ID): Promise<BoardTransaction | undefined> {
    const result = await tx.query(
      `SELECT ${TRANSACTION_COLUMNS} FROM board_transaction WHERE transaction_id = $1`,
      [transactionId],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : rowToTransaction(row as never);
  }

  async #existsOutbox(tx: SqlExecutor, eventId: ID): Promise<OutboxEvent | undefined> {
    const result = await tx.query(
      `SELECT ${OUTBOX_COLUMNS} FROM outbox_event WHERE event_id = $1`,
      [eventId],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : rowToOutbox(row as never);
  }

  async #insertTransaction(tx: SqlExecutor, transaction: BoardTransaction): Promise<void> {
    const inserted = await tx.query(
      `INSERT INTO board_transaction (${TRANSACTION_COLUMNS})
       VALUES ($1, $2, $3, $4)
       ON CONFLICT DO NOTHING
       RETURNING transaction_id`,
      [
        transaction.transactionId,
        transaction.boardId,
        transaction.boardSequence,
        assertJsonCompatible(transaction, "transaction"),
      ],
    );
    if (inserted.rowCount === 1) return;
    conflict("transaction identity or boardSequence already exists", {
      transactionId: transaction.transactionId,
      boardId: transaction.boardId,
      boardSequence: transaction.boardSequence,
    });
  }
}
