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

const CLONE_SHALLOW_RECORD = true;

function clonePlain<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    const len = value.length;
    if (len === 0) return [] as unknown as T;
    const out = new Array<unknown>(len);
    for (let i = 0; i < len; i += 1) out[i] = clonePlain(value[i]);
    return out as unknown as T;
  }
  const src = value as Record<string, unknown>;
  const dst: Record<string, unknown> = {};
  for (const key in src) {
    if (Object.hasOwn(src, key)) dst[key] = clonePlain(src[key]);
  }
  return dst as T;
}

function cloneOutboxEvent(event: OutboxEvent): OutboxEvent {
  if (!CLONE_SHALLOW_RECORD) return clonePlain(event);
  return {
    eventId: event.eventId,
    sequence: event.sequence,
    eventType: event.eventType,
    tenantId: event.tenantId,
    projectId: event.projectId,
    ...(event.boardId === undefined ? {} : { boardId: event.boardId }),
    actorId: event.actorId,
    correlationId: event.correlationId,
    causationId: event.causationId,
    payload: clonePlain(event.payload),
    createdAt: event.createdAt,
    ...(event.publishedAt === undefined ? {} : { publishedAt: event.publishedAt }),
  };
}

const clone = clonePlain;

function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || left === null || typeof right !== "object" || right === null) {
    return false;
  }
  const leftIsArr = Array.isArray(left);
  const rightIsArr = Array.isArray(right);
  if (leftIsArr || rightIsArr) {
    if (!leftIsArr || !rightIsArr || left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
      if (!deepEqual(left[i], right[i])) return false;
    }
    return true;
  }
  const leftRecord = left as JsonRecord;
  const rightRecord = right as JsonRecord;
  let leftCount = 0;
  for (const key in leftRecord) {
    if (!Object.hasOwn(leftRecord, key)) continue;
    leftCount += 1;
    if (!Object.hasOwn(rightRecord, key) || !deepEqual(leftRecord[key], rightRecord[key])) {
      return false;
    }
  }
  let rightCount = 0;
  for (const key in rightRecord) {
    if (Object.hasOwn(rightRecord, key)) rightCount += 1;
  }
  return leftCount === rightCount;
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
  const b = scope.boardId ?? "";
  return `${scope.tenantId.length}:${scope.tenantId}|${scope.actorId.length}:${scope.actorId}|${scope.operation.length}:${scope.operation}|${b.length}:${b}|${idempotencyKey.length}:${idempotencyKey}`;
}

function conflict(message: string, detail: Record<string, unknown>): never {
  rejectPersistence("conflicting_record", message, detail);
}

function snapshotPrecedes(candidate: BoardSnapshotRecord, current: BoardSnapshotRecord): boolean {
  if (candidate.boardSequence !== current.boardSequence) {
    return candidate.boardSequence > current.boardSequence;
  }
  return candidate.snapshotId < current.snapshotId;
}

function upperBoundOutboxSequence(events: readonly OutboxEvent[], afterSequence: number): number {
  let lo = 0;
  let hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (events[mid]!.sequence <= afterSequence) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function upperBoundTxSequence(txs: readonly BoardTransaction[], afterBoardSequence: number): number {
  let lo = 0;
  let hi = txs.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (txs[mid]!.boardSequence <= afterBoardSequence) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export class InMemoryPersistenceAdapter implements PersistencePort {
  readonly #snapshots = new Map<ID, BoardSnapshotRecord>();
  readonly #latestSnapshotByBoard = new Map<ID, BoardSnapshotRecord>();
  readonly #snapshotByBoardSeq = new Map<string, BoardSnapshotRecord>();
  readonly #transactions = new Map<ID, BoardTransaction>();
  readonly #txByBoardSeq = new Map<string, BoardTransaction>();
  readonly #txListByBoard = new Map<ID, BoardTransaction[]>();
  readonly #idempotencyRecords = new Map<string, IdempotencyRecord>();
  readonly #outboxEvents = new Map<ID, OutboxEvent>();
  readonly #outboxBySequence: OutboxEvent[] = [];
  readonly #pendingOutbox = new Map<ID, OutboxEvent>();
  #outboxSequence = 0;

  constructor(initialSnapshots: readonly BoardSnapshotRecord[] = []) {
    for (const input of initialSnapshots) {
      const snapshot = clone(input);
      validateSnapshot(snapshot);
      const existing = this.#snapshots.get(snapshot.snapshotId);
      if (existing !== undefined) {
        if (deepEqual(existing, snapshot)) continue;
        conflict("snapshotId already refers to a different seeded record", {
          snapshotId: snapshot.snapshotId,
        });
      }
      const seqKey = `${snapshot.boardId.length}:${snapshot.boardId}|${snapshot.boardSequence}`;
      const sequenceConflict = this.#snapshotByBoardSeq.get(seqKey);
      if (sequenceConflict !== undefined && sequenceConflict.snapshotId !== snapshot.snapshotId) {
        conflict("seeded boardSequence already has a different snapshot", {
          boardId: snapshot.boardId,
          boardSequence: snapshot.boardSequence,
        });
      }
      this.#indexSnapshot(snapshot, seqKey);
    }
  }

  #indexSnapshot(snapshot: BoardSnapshotRecord, seqKey: string): void {
    this.#snapshots.set(snapshot.snapshotId, snapshot);
    this.#snapshotByBoardSeq.set(seqKey, snapshot);
    const currentLatest = this.#latestSnapshotByBoard.get(snapshot.boardId);
    if (currentLatest === undefined || snapshotPrecedes(snapshot, currentLatest)) {
      this.#latestSnapshotByBoard.set(snapshot.boardId, snapshot);
    }
  }

  #indexTransaction(transaction: BoardTransaction, seqKey: string): void {
    this.#transactions.set(transaction.transactionId, transaction);
    this.#txByBoardSeq.set(seqKey, transaction);
    let list = this.#txListByBoard.get(transaction.boardId);
    if (list === undefined) {
      list = [transaction];
      this.#txListByBoard.set(transaction.boardId, list);
      return;
    }
    const last = list[list.length - 1];
    if (
      last === undefined ||
      last.boardSequence < transaction.boardSequence ||
      (last.boardSequence === transaction.boardSequence && last.transactionId <= transaction.transactionId)
    ) {
      list.push(transaction);
      return;
    }
    list.push(transaction);
    list.sort((left, right) =>
      left.boardSequence !== right.boardSequence
        ? left.boardSequence - right.boardSequence
        : left.transactionId < right.transactionId
          ? -1
          : left.transactionId > right.transactionId
            ? 1
            : 0,
    );
  }

  #latestBoardSnapshot(boardId: ID): BoardSnapshotRecord | undefined {
    return this.#latestSnapshotByBoard.get(boardId);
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
    const seqKey = `${stored.boardId.length}:${stored.boardId}|${stored.boardSequence}`;
    if (this.#snapshotByBoardSeq.has(seqKey)) {
      conflict("boardSequence already has a different snapshot", {
        boardId: stored.boardId,
        boardSequence: stored.boardSequence,
      });
    }
    this.#indexSnapshot(stored, seqKey);
  }

  async getBoardTransaction(transactionId: ID): Promise<BoardTransaction | undefined> {
    const transaction = this.#transactions.get(transactionId);
    return transaction === undefined ? undefined : clone(transaction);
  }

  async listBoardTransactions(
    boardId: ID,
    afterBoardSequence = -1,
  ): Promise<BoardTransaction[]> {
    const list = this.#txListByBoard.get(boardId);
    if (list === undefined || list.length === 0) return [];
    const start = upperBoundTxSequence(list, afterBoardSequence);
    const count = list.length - start;
    if (count <= 0) return [];
    const out = new Array<BoardTransaction>(count);
    for (let i = 0; i < count; i += 1) {
      out[i] = clone(list[start + i]!);
    }
    return out;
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
    const persisted: OutboxEvent = { ...stored, sequence: this.#outboxSequence + 1 };
    this.#outboxEvents.set(stored.eventId, persisted);
    this.#outboxBySequence.push(persisted);
    this.#pendingOutbox.set(stored.eventId, persisted);
    this.#outboxSequence = persisted.sequence;
    return clone(persisted);
  }

  async listPendingOutboxEvents(afterSequence = -1): Promise<OutboxEvent[]> {
    if (this.#pendingOutbox.size === 0) return [];
    const out: OutboxEvent[] = [];
    // JavaScript Map preserves insertion order, and outbox sequence is strictly monotonic on insertion!
    for (const event of this.#pendingOutbox.values()) {
      if (event.sequence > afterSequence) {
        out.push(cloneOutboxEvent(event));
      }
    }
    return out;
  }

  async listOutboxEventsAfter(afterSequence = -1): Promise<OutboxEvent[]> {
    const start = upperBoundOutboxSequence(this.#outboxBySequence, afterSequence);
    const count = this.#outboxBySequence.length - start;
    if (count <= 0) return [];
    const out = new Array<OutboxEvent>(count);
    for (let i = 0; i < count; i += 1) {
      out[i] = cloneOutboxEvent(this.#outboxBySequence[start + i]!);
    }
    return out;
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
    const updated: OutboxEvent = { ...existing, publishedAt };
    this.#outboxEvents.set(eventId, updated);
    this.#outboxBySequence[existing.sequence - 1] = updated;
    this.#pendingOutbox.delete(eventId);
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
    if (
      existingSnapshot !== undefined ||
      existingTransaction !== undefined ||
      existingIdempotency !== undefined ||
      existingOutbox !== undefined
    ) {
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

    const seqKey = `${transaction.boardId.length}:${transaction.boardId}|${transaction.boardSequence}`;
    if (this.#txByBoardSeq.has(seqKey)) {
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

    this.#indexSnapshot(snapshot, seqKey);
    this.#indexTransaction(transaction, seqKey);
    this.#idempotencyRecords.set(idempotencyStorageKey, idempotencyRecord);
    const persistedOutbox: OutboxEvent = { ...outboxEvent, sequence: this.#outboxSequence + 1 };
    this.#outboxEvents.set(outboxEvent.eventId, persistedOutbox);
    this.#outboxBySequence.push(persistedOutbox);
    this.#pendingOutbox.set(outboxEvent.eventId, persistedOutbox);
    this.#outboxSequence = persistedOutbox.sequence;
  }
}
