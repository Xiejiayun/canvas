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
  canonicalizeIdempotencyInput,
  canonicalizeOutboxDraftInput,
  canonicalizeSnapshotInput,
  canonicalizeTransactionInput,
  int8ToSafeNumber,
  normalizeInputTimestamp,
  PostgresCodecError,
  rowToOutbox,
  rowToSnapshot,
  rowToTransaction,
  snapshotToRow,
  toCanonicalUtc,
} from "./codec.js";
import {
  getIdempotencyRecord as getIdempotencyRecordOperation,
  insertIdempotencyRecord,
} from "./idempotency-operations.js";
import {
  allocateOutboxSequence,
  appendOutboxEvent as appendOutboxEventOperation,
  getOutboxEvent,
  insertOutboxEvent,
  lockOutboxSequenceState,
} from "./outbox-operations.js";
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
  void _sequence;
  void _publishedAt;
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
    return getIdempotencyRecordOperation(tx, scope, idempotencyKey);
  }

  async saveIdempotencyRecord(record: IdempotencyRecord): Promise<void> {
    validateIdempotency(record);
    await this.#client.transaction(async (tx) => {
      await this.#insertIdempotency(tx, record);
    });
  }

  async #insertIdempotency(tx: SqlExecutor, record: IdempotencyRecord): Promise<boolean> {
    return insertIdempotencyRecord(tx, record);
  }

  async appendOutboxEvent(event: OutboxEventDraft): Promise<OutboxEvent> {
    validateOutboxDraft(event);
    return this.#client.transaction((tx) => appendOutboxEventOperation(tx, event));
  }

  async #lockOutboxSequenceState(tx: SqlExecutor): Promise<number> {
    return lockOutboxSequenceState(tx);
  }

  async #allocateOutboxSequence(tx: SqlExecutor): Promise<number> {
    return allocateOutboxSequence(tx);
  }

  async #insertOutbox(tx: SqlExecutor, event: OutboxEvent): Promise<boolean> {
    return insertOutboxEvent(tx, event);
  }

  async listPendingOutboxEvents(afterSequence = -1, limit?: number): Promise<OutboxEvent[]> {
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) {
      rejectPersistence("invalid_record", "limit must be a positive safe integer");
    }
    const result = limit === undefined
      ? await this.#client.query(
          `SELECT ${OUTBOX_COLUMNS} FROM outbox_event
           WHERE published_at IS NULL AND sequence > $1
           ORDER BY sequence ASC, event_id ASC`,
          [afterSequence],
        )
      : await this.#client.query(
          `SELECT ${OUTBOX_COLUMNS} FROM outbox_event
           WHERE published_at IS NULL AND sequence > $1
           ORDER BY sequence ASC, event_id ASC
           LIMIT $2`,
          [afterSequence, limit],
        );
    return result.rows.map((row) => rowToOutbox(row as never));
  }

  async listOutboxEventsAfter(afterSequence = -1, limit?: number): Promise<OutboxEvent[]> {
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) {
      rejectPersistence("invalid_record", "limit must be a positive safe integer");
    }
    const result = limit === undefined
      ? await this.#client.query(
          `SELECT ${OUTBOX_COLUMNS} FROM outbox_event
           WHERE sequence > $1
           ORDER BY sequence ASC, event_id ASC`,
          [afterSequence],
        )
      : await this.#client.query(
          `SELECT ${OUTBOX_COLUMNS} FROM outbox_event
           WHERE sequence > $1
           ORDER BY sequence ASC, event_id ASC
           LIMIT $2`,
          [afterSequence, limit],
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

  async markOutboxEventsPublished(eventIds: readonly ID[], publishedAt: ISODateTime): Promise<void> {
    if (eventIds.length === 0) return;
    requireNonEmpty(publishedAt, "publishedAt");
    for (const eventId of eventIds) {
      requireNonEmpty(eventId, "eventId");
    }
    const uniqueIds = [...new Set(eventIds)];
    const canonicalPublishedAt = normalizeInputTimestamp(publishedAt, "publishedAt");
    await this.#client.transaction(async (tx) => {
      const current = await tx.query(
        `SELECT event_id, published_at FROM outbox_event
         WHERE event_id = ANY($1::text[])
         ORDER BY event_id ASC
         FOR UPDATE`,
        [uniqueIds],
      );
      const byId = new Map<string, unknown>();
      for (const row of current.rows) {
        byId.set(String(row["event_id"]), (row as { published_at: unknown }).published_at);
      }
      const toUpdate: string[] = [];
      for (const eventId of uniqueIds) {
        if (!byId.has(eventId)) {
          rejectPersistence("record_not_found", "outbox event was not found", { eventId });
        }
        const existingPublished = byId.get(eventId);
        if (existingPublished !== null && existingPublished !== undefined) {
          const existingIso = toCanonicalUtc(existingPublished, "outbox.publishedAt");
          if (existingIso !== canonicalPublishedAt) {
            conflict("outbox event was already published at a different time", { eventId });
          }
          continue;
        }
        toUpdate.push(eventId);
      }
      if (toUpdate.length > 0) {
        await tx.query(
          "UPDATE outbox_event SET published_at = $2 WHERE event_id = ANY($1::text[])",
          [toUpdate, canonicalPublishedAt],
        );
      }
    });
  }

  async resolveBoardProjectId(boardId: ID): Promise<string | undefined> {
    requireNonEmpty(boardId, "boardId");
    const result = await this.#client.query(
      `SELECT COALESCE(
         (SELECT s.document->>'projectId'
          FROM board_head bh
          JOIN board_snapshot s
            ON s.board_id = bh.board_id
           AND s.board_sequence = bh.current_sequence
          WHERE bh.board_id = $1),
         (SELECT s.document->>'projectId'
          FROM board_snapshot s
          WHERE s.board_id = $1
          ORDER BY s.board_sequence DESC, s.snapshot_id ASC
          LIMIT 1)
       ) AS project_id`,
      [boardId],
    );
    const projectId = result.rows[0]?.["project_id"];
    return typeof projectId === "string" && projectId.length > 0 ? projectId : undefined;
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
    return getOutboxEvent(tx, eventId);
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
