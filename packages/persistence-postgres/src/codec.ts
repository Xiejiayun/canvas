import type {
  BoardDocument,
  BoardTransaction,
  ID,
  ISODateTime,
} from "@societas/board-schema";
import { rejectPersistence } from "@societas/persistence-ports";
import type {
  BoardSnapshotRecord,
  IdempotencyRecord,
  IdempotencyScope,
  JsonValue,
  OutboxEvent,
  OutboxEventDraft,
} from "@societas/persistence-ports";

export const EMPTY_BOARD_SCOPE = "";

export class PostgresCodecError extends Error {
  readonly field: string;

  constructor(message: string, field: string) {
    super(message);
    this.name = "PostgresCodecError";
    this.field = field;
  }
}

function codecFail(field: string, reason: string): never {
  throw new PostgresCodecError(`${field} ${reason}`, field);
}

function formatJsonPath(rootField: string, path: readonly (string | number)[]): string {
  let out = rootField;
  for (let i = 0; i < path.length; i += 1) {
    const seg = path[i]!;
    out += typeof seg === "number" ? `[${seg}]` : `.${seg}`;
  }
  return out;
}

export function validateStoredJson(value: unknown, field: string): JsonValue {
  const path: (string | number)[] = [];
  checkStoredJson(value, field, path, new Set());
  return value as JsonValue;
}

function checkStoredJson(
  value: unknown,
  rootField: string,
  path: (string | number)[],
  seen: Set<object>,
): void {
  if (value === null) return;
  const kind = typeof value;
  if (kind === "boolean" || kind === "string") return;
  if (kind === "number") {
    if (!Number.isFinite(value as number)) {
      codecFail(formatJsonPath(rootField, path), "is not a finite JSON number");
    }
    return;
  }
  if (kind !== "object") {
    codecFail(formatJsonPath(rootField, path), `is not JSON-serializable (${kind})`);
  }
  const object = value as object;
  if (seen.has(object)) {
    codecFail(formatJsonPath(rootField, path), "contains a circular reference");
  }
  seen.add(object);
  try {
    if (Array.isArray(object)) {
      for (let index = 0; index < object.length; index += 1) {
        if (!(index in object)) {
          path.push(index);
          codecFail(formatJsonPath(rootField, path), "is a sparse array hole");
        }
        path.push(index);
        checkStoredJson(object[index], rootField, path, seen);
        path.pop();
      }
      return;
    }
    const proto = Object.getPrototypeOf(object);
    if (proto !== null && proto !== Object.prototype) {
      codecFail(
        formatJsonPath(rootField, path),
        `is not a plain JSON object (${object.constructor?.name ?? "unknown"})`,
      );
    }
    if (Object.getOwnPropertySymbols(object).length > 0) {
      codecFail(formatJsonPath(rootField, path), "has symbol-keyed properties");
    }
    const source = object as Record<string, unknown>;
    for (const key in source) {
      if (!Object.hasOwn(source, key)) continue;
      const child = source[key];
      path.push(key);
      if (child === undefined) {
        codecFail(formatJsonPath(rootField, path), "is undefined");
      }
      checkStoredJson(child, rootField, path, seen);
      path.pop();
    }
  } finally {
    seen.delete(object);
  }
}

export function assertJsonCompatible(value: unknown, field: string): JsonValue {
  const path: (string | number)[] = [];
  checkJsonInPlace(value, field, path, new Set());
  return value as JsonValue;
}

function checkJsonInPlace(
  value: unknown,
  rootField: string,
  path: (string | number)[],
  seen: Set<object>,
): void {
  if (value === null) return;
  const kind = typeof value;
  if (kind === "boolean" || kind === "string") return;
  if (kind === "number") {
    if (!Number.isFinite(value as number)) {
      rejectPersistence("invalid_record", `${formatJsonPath(rootField, path)} must be a finite JSON number`);
    }
    return;
  }
  if (kind !== "object") {
    rejectPersistence(
      "invalid_record",
      `${formatJsonPath(rootField, path)} is not JSON-serializable (${kind})`,
    );
  }
  const object = value as object;
  if (seen.has(object)) {
    rejectPersistence("invalid_record", `${formatJsonPath(rootField, path)} contains a circular reference`);
  }
  seen.add(object);
  try {
    if (Array.isArray(object)) {
      const len = object.length;
      for (let index = 0; index < len; index += 1) {
        if (!(index in object)) {
          path.push(index);
          rejectPersistence("invalid_record", `${formatJsonPath(rootField, path)} is a sparse array hole`);
        }
        path.push(index);
        checkJsonInPlace(object[index], rootField, path, seen);
        path.pop();
      }
      return;
    }
    const proto = Object.getPrototypeOf(object);
    if (proto !== null && proto !== Object.prototype) {
      rejectPersistence(
        "invalid_record",
        `${formatJsonPath(rootField, path)} is not a plain JSON object (${object.constructor?.name ?? "unknown"})`,
      );
    }
    if (Object.getOwnPropertySymbols(object).length > 0) {
      rejectPersistence("invalid_record", `${formatJsonPath(rootField, path)} has symbol-keyed properties`);
    }
    const source = object as Record<string, unknown>;
    for (const key in source) {
      if (!Object.hasOwn(source, key)) continue;
      const child = source[key];
      path.push(key);
      if (child === undefined) {
        rejectPersistence("invalid_record", `${formatJsonPath(rootField, path)} must not be undefined`);
      }
      checkJsonInPlace(child, rootField, path, seen);
      path.pop();
    }
  } finally {
    seen.delete(object);
  }
}

export function int8ToSafeNumber(value: unknown, field: string): number {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) {
      codecFail(field, "must be a safe integer >= 0");
    }
    return value;
  }
  if (typeof value !== "string") {
    codecFail(field, "must be a BIGINT string or number");
  }
  let parsed: bigint;
  try {
    parsed = BigInt(value);
  } catch {
    return codecFail(field, "is not an integer");
  }
  if (parsed < 0n || parsed > BigInt(Number.MAX_SAFE_INTEGER)) {
    codecFail(field, "is outside the safe integer range");
  }
  return Number(parsed);
}

export function requireSafeSequence(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    rejectPersistence("invalid_record", `${field} must be a safe integer >= 0`);
  }
  return value;
}

export function toCanonicalUtc(value: unknown, field: string): ISODateTime {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      codecFail(field, "is an invalid timestamp");
    }
    return value.toISOString();
  }
  if (typeof value === "string") {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      codecFail(field, "is an invalid timestamp");
    }
    return date.toISOString();
  }
  return codecFail(field, "must be a timestamp");
}

export function normalizeInputTimestamp(value: ISODateTime, field: string): ISODateTime {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    rejectPersistence("invalid_record", `${field} is an invalid timestamp`);
  }
  return date.toISOString();
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

export function boardScopeOf(scope: IdempotencyScope): string {
  return scope.boardId ?? EMPTY_BOARD_SCOPE;
}

function canonicalizeDocumentTimestamps(document: BoardDocument): BoardDocument {
  return {
    ...document,
    createdAt: normalizeInputTimestamp(document.createdAt, "snapshot.document.createdAt"),
    updatedAt: normalizeInputTimestamp(document.updatedAt, "snapshot.document.updatedAt"),
  };
}

function canonicalizeStoredDocumentTimestamps(document: BoardDocument): BoardDocument {
  return {
    ...document,
    createdAt: toCanonicalUtc(document.createdAt, "snapshot.document.createdAt"),
    updatedAt: toCanonicalUtc(document.updatedAt, "snapshot.document.updatedAt"),
  };
}

export function canonicalizeSnapshotInput(snapshot: BoardSnapshotRecord): BoardSnapshotRecord {
  return {
    ...snapshot,
    document: canonicalizeDocumentTimestamps(snapshot.document),
    createdAt: normalizeInputTimestamp(snapshot.createdAt, "snapshot.createdAt"),
  };
}

export function canonicalizeTransactionInput(transaction: BoardTransaction): BoardTransaction {
  return {
    ...transaction,
    acceptedAt: normalizeInputTimestamp(transaction.acceptedAt, "transaction.acceptedAt"),
  };
}

export function canonicalizeIdempotencyInput(record: IdempotencyRecord): IdempotencyRecord {
  return {
    ...record,
    createdAt: normalizeInputTimestamp(record.createdAt, "idempotency.createdAt"),
  };
}

export function canonicalizeOutboxInput(event: OutboxEvent): OutboxEvent {
  const base: OutboxEvent = {
    ...event,
    createdAt: normalizeInputTimestamp(event.createdAt, "outbox.createdAt"),
  };
  return event.publishedAt === undefined
    ? base
    : { ...base, publishedAt: normalizeInputTimestamp(event.publishedAt, "outbox.publishedAt") };
}

export function canonicalizeOutboxDraftInput(event: OutboxEventDraft): OutboxEventDraft {
  return {
    ...event,
    createdAt: normalizeInputTimestamp(event.createdAt, "outbox.createdAt"),
  };
}

export function requireStringColumn(value: unknown, field: string): string {
  if (typeof value !== "string" || value === "") {
    codecFail(field, "must be a non-empty string");
  }
  return value;
}

export function snapshotToRow(snapshot: BoardSnapshotRecord): {
  snapshotId: ID;
  boardId: ID;
  boardSequence: number;
  document: JsonValue;
  contentHash: string;
  createdAt: ISODateTime;
} {
  return {
    snapshotId: snapshot.snapshotId,
    boardId: snapshot.boardId,
    boardSequence: snapshot.boardSequence,
    document: assertJsonCompatible(
      canonicalizeDocumentTimestamps(snapshot.document),
      "snapshot.document",
    ),
    contentHash: snapshot.contentHash,
    createdAt: normalizeInputTimestamp(snapshot.createdAt, "snapshot.createdAt"),
  };
}

export function rowToSnapshot(row: {
  snapshot_id: unknown;
  board_id: unknown;
  board_sequence: unknown;
  document: unknown;
  content_hash: unknown;
  created_at: unknown;
}): BoardSnapshotRecord {
  const document = clone(row.document);
  if (typeof document !== "object" || document === null || Array.isArray(document)) {
    codecFail("snapshot.document", "must be a JSON object");
  }
  const boardId = requireStringColumn(row.board_id, "snapshot.boardId");
  const boardSequence = int8ToSafeNumber(row.board_sequence, "snapshot.boardSequence");
  const doc = document as BoardDocument;
  if (doc.id !== boardId || doc.boardRevision !== boardSequence) {
    codecFail("snapshot.document", "identity/revision does not match stored columns");
  }
  return {
    snapshotId: requireStringColumn(row.snapshot_id, "snapshot.snapshotId"),
    boardId,
    boardSequence,
    document: canonicalizeStoredDocumentTimestamps(doc),
    contentHash: requireStringColumn(row.content_hash, "snapshot.contentHash"),
    createdAt: toCanonicalUtc(row.created_at, "snapshot.createdAt"),
    verified: true,
  };
}

export function rowToTransaction(row: {
  transaction_id: unknown;
  board_id: unknown;
  board_sequence: unknown;
  payload: unknown;
}): BoardTransaction {
  const payload = clone(row.payload);
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    codecFail("transaction.payload", "must be a JSON object");
  }
  const transaction = payload as BoardTransaction;
  const transactionId = requireStringColumn(row.transaction_id, "transaction.transactionId");
  const boardId = requireStringColumn(row.board_id, "transaction.boardId");
  const boardSequence = int8ToSafeNumber(row.board_sequence, "transaction.boardSequence");
  if (
    transaction.transactionId !== transactionId ||
    transaction.boardId !== boardId ||
    transaction.boardSequence !== boardSequence
  ) {
    codecFail("transaction.payload", "does not match stored columns");
  }
  return {
    ...transaction,
    acceptedAt: toCanonicalUtc(transaction.acceptedAt, "transaction.acceptedAt"),
  };
}

export function idempotencyToRow(record: IdempotencyRecord): {
  tenantId: ID;
  actorId: ID;
  operation: string;
  boardScope: string;
  idempotencyKey: string;
  boardId: ID | null;
  requestHash: string;
  result: JsonValue;
  createdAt: ISODateTime;
} {
  return {
    tenantId: record.scope.tenantId,
    actorId: record.scope.actorId,
    operation: record.scope.operation,
    boardScope: boardScopeOf(record.scope),
    idempotencyKey: record.idempotencyKey,
    boardId: record.scope.boardId ?? null,
    requestHash: record.requestHash,
    result: assertJsonCompatible(record.result, "idempotency.result"),
    createdAt: normalizeInputTimestamp(record.createdAt, "idempotency.createdAt"),
  };
}

export function rowToIdempotency(row: {
  tenant_id: unknown;
  actor_id: unknown;
  operation: unknown;
  board_id: unknown;
  idempotency_key: unknown;
  request_hash: unknown;
  result: unknown;
  created_at: unknown;
}): IdempotencyRecord {
  const scope: IdempotencyScope =
    row.board_id === null || row.board_id === undefined
      ? {
          tenantId: requireStringColumn(row.tenant_id, "idempotency.scope.tenantId"),
          actorId: requireStringColumn(row.actor_id, "idempotency.scope.actorId"),
          operation: requireStringColumn(row.operation, "idempotency.scope.operation"),
        }
      : {
          tenantId: requireStringColumn(row.tenant_id, "idempotency.scope.tenantId"),
          actorId: requireStringColumn(row.actor_id, "idempotency.scope.actorId"),
          operation: requireStringColumn(row.operation, "idempotency.scope.operation"),
          boardId: requireStringColumn(row.board_id, "idempotency.scope.boardId"),
        };
  return {
    scope,
    idempotencyKey: requireStringColumn(row.idempotency_key, "idempotency.idempotencyKey"),
    requestHash: requireStringColumn(row.request_hash, "idempotency.requestHash"),
    result: validateStoredJson(clone(row.result), "idempotency.result"),
    createdAt: toCanonicalUtc(row.created_at, "idempotency.createdAt"),
  };
}

export function outboxToRow(event: OutboxEvent): {
  eventId: ID;
  sequence: number;
  eventType: string;
  tenantId: ID;
  projectId: ID;
  boardId: ID | null;
  actorId: ID;
  correlationId: ID;
  causationId: ID;
  payload: JsonValue;
  createdAt: ISODateTime;
  publishedAt: ISODateTime | null;
} {
  return {
    eventId: event.eventId,
    sequence: requireSafeSequence(event.sequence, "outbox.sequence"),
    eventType: event.eventType,
    tenantId: event.tenantId,
    projectId: event.projectId,
    boardId: event.boardId ?? null,
    actorId: event.actorId,
    correlationId: event.correlationId,
    causationId: event.causationId,
    payload: assertJsonCompatible(event.payload, "outbox.payload"),
    createdAt: normalizeInputTimestamp(event.createdAt, "outbox.createdAt"),
    publishedAt:
      event.publishedAt === undefined
        ? null
        : normalizeInputTimestamp(event.publishedAt, "outbox.publishedAt"),
  };
}

export function rowToOutbox(row: {
  event_id: unknown;
  sequence: unknown;
  event_type: unknown;
  tenant_id: unknown;
  project_id: unknown;
  board_id: unknown;
  actor_id: unknown;
  correlation_id: unknown;
  causation_id: unknown;
  payload: unknown;
  created_at: unknown;
  published_at: unknown;
}): OutboxEvent {
  const base: OutboxEvent = {
    eventId: requireStringColumn(row.event_id, "outbox.eventId"),
    sequence: int8ToSafeNumber(row.sequence, "outbox.sequence"),
    eventType: requireStringColumn(row.event_type, "outbox.eventType"),
    tenantId: requireStringColumn(row.tenant_id, "outbox.tenantId"),
    projectId: requireStringColumn(row.project_id, "outbox.projectId"),
    actorId: requireStringColumn(row.actor_id, "outbox.actorId"),
    correlationId: requireStringColumn(row.correlation_id, "outbox.correlationId"),
    causationId: requireStringColumn(row.causation_id, "outbox.causationId"),
    payload: validateStoredJson(clone(row.payload), "outbox.payload"),
    createdAt: toCanonicalUtc(row.created_at, "outbox.createdAt"),
  };
  const withBoard: OutboxEvent =
    row.board_id === null || row.board_id === undefined
      ? base
      : { ...base, boardId: requireStringColumn(row.board_id, "outbox.boardId") };
  return row.published_at === null || row.published_at === undefined
    ? withBoard
    : { ...withBoard, publishedAt: toCanonicalUtc(row.published_at, "outbox.publishedAt") };
}
