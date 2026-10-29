import type {
  BoardTransaction,
  ID,
  ISODateTime,
} from "@societas/board-schema";

import { rejectPersistence } from "./errors.js";
import type {
  BoardSnapshotRecord,
  CommitBoardTransactionInput,
  IdempotencyRecord,
  IdempotencyScope,
  OutboxEvent,
  OutboxEventDraft,
  PersistencePort,
} from "./types.js";

type JsonRecord = Record<string, unknown>;

function clone<T>(value: T): T {
  return structuredClone(value);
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
  const leftRecord = left as JsonRecord;
  const rightRecord = right as JsonRecord;
  const leftKeys = Object.keys(leftRecord).sort();
  const rightKeys = Object.keys(rightRecord).sort();
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key, index) => key === rightKeys[index] && deepEqual(leftRecord[key], rightRecord[key]),
    )
  );
}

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
    rejectPersistence("invalid_record", "snapshot document identity/revision does not match record");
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

function scopeKey(scope: IdempotencyScope, idempotencyKey: string): string {
  const parts = [
    scope.tenantId,
    scope.actorId,
    scope.operation,
    scope.boardId ?? "",
    idempotencyKey,
  ];
  return parts.map((part) => `${part.length}:${part}`).join("|");
}

function conflict(message: string, detail: Record<string, unknown>): never {
  rejectPersistence("conflicting_record", message, detail);
}

export class InMemoryPersistenceAdapter implements PersistencePort {
  readonly #snapshots = new Map<ID, BoardSnapshotRecord>();
  readonly #transactions = new Map<ID, BoardTransaction>();
  readonly #idempotencyRecords = new Map<string, IdempotencyRecord>();
  readonly #outboxEvents = new Map<ID, OutboxEvent>();
  #outboxSequence = 0;

  constructor(initialSnapshots: readonly BoardSnapshotRecord[] = []) {
    for (const input of initialSnapshots) {
      const snapshot = clone(input);
      validateSnapshot(snapshot);
      const existing = this.#snapshots.get(snapshot.snapshotId);
      if (existing !== undefined && !deepEqual(existing, snapshot)) {
        conflict("snapshotId already refers to a different seeded record", {
          snapshotId: snapshot.snapshotId,
        });
      }
      const sequenceConflict = [...this.#snapshots.values()].find(
        (candidate) =>
          candidate.boardId === snapshot.boardId &&
          candidate.boardSequence === snapshot.boardSequence &&
          candidate.snapshotId !== snapshot.snapshotId,
      );
      if (sequenceConflict !== undefined) {
        conflict("seeded boardSequence already has a different snapshot", {
          boardId: snapshot.boardId,
          boardSequence: snapshot.boardSequence,
        });
      }
      this.#snapshots.set(snapshot.snapshotId, snapshot);
    }
  }

  #latestBoardSnapshot(boardId: ID): BoardSnapshotRecord | undefined {
    return [...this.#snapshots.values()]
      .filter((snapshot) => snapshot.boardId === boardId)
      .sort((left, right) =>
        left.boardSequence !== right.boardSequence
          ? right.boardSequence - left.boardSequence
          : left.snapshotId < right.snapshotId
            ? -1
            : left.snapshotId > right.snapshotId
              ? 1
              : 0,
      )[0];
  }

  async getLatestBoardSnapshot(boardId: ID): Promise<BoardSnapshotRecord | undefined> {
    const snapshot = this.#latestBoardSnapshot(boardId);
    return snapshot === undefined ? undefined : clone(snapshot);
  }

  async getBoardSnapshot(snapshotId: ID): Promise<BoardSnapshotRecord | undefined> {
    const snapshot = this.#snapshots.get(snapshotId);
    return snapshot === undefined ? undefined : clone(snapshot);
  }

  async saveBoardSnapshot(snapshot: BoardSnapshotRecord): Promise<void> {
    const stored = clone(snapshot);
    validateSnapshot(stored);
    const existing = this.#snapshots.get(stored.snapshotId);
    if (existing !== undefined) {
      if (deepEqual(existing, stored)) return;
      conflict("snapshotId already refers to a different record", {
        snapshotId: stored.snapshotId,
      });
    }
    const sequenceConflict = [...this.#snapshots.values()].find(
      (candidate) =>
        candidate.boardId === stored.boardId &&
        candidate.boardSequence === stored.boardSequence,
    );
    if (sequenceConflict !== undefined) {
      conflict("boardSequence already has a different snapshot", {
        boardId: stored.boardId,
        boardSequence: stored.boardSequence,
      });
    }
    this.#snapshots.set(stored.snapshotId, stored);
  }

  async getBoardTransaction(transactionId: ID): Promise<BoardTransaction | undefined> {
    const transaction = this.#transactions.get(transactionId);
    return transaction === undefined ? undefined : clone(transaction);
  }

  async listBoardTransactions(
    boardId: ID,
    afterBoardSequence = -1,
  ): Promise<BoardTransaction[]> {
    return [...this.#transactions.values()]
      .filter(
        (transaction) =>
          transaction.boardId === boardId && transaction.boardSequence > afterBoardSequence,
      )
      .sort((left, right) =>
        left.boardSequence !== right.boardSequence
          ? left.boardSequence - right.boardSequence
          : left.transactionId < right.transactionId
            ? -1
            : left.transactionId > right.transactionId
              ? 1
              : 0,
      )
      .map(clone);
  }

  async getIdempotencyRecord(
    scope: IdempotencyScope,
    idempotencyKey: string,
  ): Promise<IdempotencyRecord | undefined> {
    validateScope(scope);
    requireNonEmpty(idempotencyKey, "idempotencyKey");
    const record = this.#idempotencyRecords.get(scopeKey(scope, idempotencyKey));
    return record === undefined ? undefined : clone(record);
  }

  async saveIdempotencyRecord(record: IdempotencyRecord): Promise<void> {
    const stored = clone(record);
    validateIdempotency(stored);
    const key = scopeKey(stored.scope, stored.idempotencyKey);
    const existing = this.#idempotencyRecords.get(key);
    if (existing !== undefined) {
      if (deepEqual(existing, stored)) return;
      rejectPersistence("idempotency_key_reused", "idempotency key was reused with different data", {
        idempotencyKey: stored.idempotencyKey,
      });
    }
    this.#idempotencyRecords.set(key, stored);
  }

  async appendOutboxEvent(event: OutboxEventDraft): Promise<OutboxEvent> {
    const stored = clone(event);
    validateOutboxDraft(stored);
    const existing = this.#outboxEvents.get(stored.eventId);
    if (existing !== undefined) {
      if (deepEqual(draftOf(existing), stored)) return clone(existing);
      conflict("eventId already refers to a different outbox event", {
        eventId: stored.eventId,
      });
    }
    const persisted = { ...stored, sequence: this.#outboxSequence + 1 };
    this.#outboxEvents.set(stored.eventId, persisted);
    this.#outboxSequence = persisted.sequence;
    return clone(persisted);
  }

  async listPendingOutboxEvents(afterSequence = -1): Promise<OutboxEvent[]> {
    return [...this.#outboxEvents.values()]
      .filter((event) => event.publishedAt === undefined && event.sequence > afterSequence)
      .sort((left, right) =>
        left.sequence !== right.sequence
          ? left.sequence - right.sequence
          : left.eventId < right.eventId
            ? -1
            : left.eventId > right.eventId
              ? 1
              : 0,
      )
      .map(clone);
  }

  async listOutboxEventsAfter(afterSequence = -1): Promise<OutboxEvent[]> {
    return [...this.#outboxEvents.values()]
      .filter((event) => event.sequence > afterSequence)
      .sort((left, right) =>
        left.sequence !== right.sequence
          ? left.sequence - right.sequence
          : left.eventId < right.eventId
            ? -1
            : left.eventId > right.eventId
              ? 1
              : 0,
      )
      .map(clone);
  }

  async markOutboxEventPublished(eventId: ID, publishedAt: ISODateTime): Promise<void> {
    requireNonEmpty(eventId, "eventId");
    requireNonEmpty(publishedAt, "publishedAt");
    const existing = this.#outboxEvents.get(eventId);
    if (existing === undefined) {
      rejectPersistence("record_not_found", "outbox event was not found", { eventId });
    }
    if (existing.publishedAt !== undefined) {
      if (existing.publishedAt === publishedAt) return;
      conflict("outbox event was already published at a different time", { eventId });
    }
    this.#outboxEvents.set(eventId, { ...existing, publishedAt });
  }

  async commitBoardTransaction(input: CommitBoardTransactionInput): Promise<void> {
    const stored = clone(input);
    validateSnapshot(stored.snapshot);
    validateTransaction(stored.transaction);
    validateIdempotency(stored.idempotencyRecord);
    validateOutboxDraft(stored.outboxEvent);
    const { snapshot, transaction, idempotencyRecord, outboxEvent } = stored;
    if (
      snapshot.boardId !== transaction.boardId ||
      snapshot.boardSequence !== transaction.afterBoardRevision ||
      (idempotencyRecord.scope.boardId !== undefined &&
        idempotencyRecord.scope.boardId !== transaction.boardId) ||
      (outboxEvent.boardId !== undefined && outboxEvent.boardId !== transaction.boardId)
    ) {
      rejectPersistence("invalid_record", "atomic board commit records do not align");
    }

    const idempotencyStorageKey = scopeKey(
      idempotencyRecord.scope,
      idempotencyRecord.idempotencyKey,
    );
    const existingSnapshot = this.#snapshots.get(snapshot.snapshotId);
    const existingTransaction = this.#transactions.get(transaction.transactionId);
    const existingIdempotency = this.#idempotencyRecords.get(idempotencyStorageKey);
    const existingOutbox = this.#outboxEvents.get(outboxEvent.eventId);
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
        deepEqual(existingSnapshot, snapshot) &&
        deepEqual(existingTransaction, transaction) &&
        deepEqual(existingIdempotency, idempotencyRecord) &&
        deepEqual(draftOf(existingOutbox), outboxEvent)
      ) {
        return;
      }
      if (existingIdempotency !== undefined && !deepEqual(existingIdempotency, idempotencyRecord)) {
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

    const sequenceTransaction = [...this.#transactions.values()].find(
      (candidate) =>
        candidate.boardId === transaction.boardId &&
        candidate.boardSequence === transaction.boardSequence,
    );
    if (sequenceTransaction !== undefined) {
      conflict("boardSequence already has a different transaction", {
        boardId: transaction.boardId,
        boardSequence: transaction.boardSequence,
      });
    }
    const latest = this.#latestBoardSnapshot(transaction.boardId);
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

    this.#snapshots.set(snapshot.snapshotId, snapshot);
    this.#transactions.set(transaction.transactionId, transaction);
    this.#idempotencyRecords.set(idempotencyStorageKey, idempotencyRecord);
    const persistedOutbox = { ...outboxEvent, sequence: this.#outboxSequence + 1 };
    this.#outboxEvents.set(outboxEvent.eventId, persistedOutbox);
    this.#outboxSequence = persistedOutbox.sequence;
  }
}
