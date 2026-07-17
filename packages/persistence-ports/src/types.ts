import type {
  BoardDocument,
  BoardTransaction,
  ID,
  ISODateTime,
} from "@societas/board-schema";

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export interface BoardSnapshotRecord {
  snapshotId: ID;
  boardId: ID;
  boardSequence: number;
  document: BoardDocument;
  contentHash: string;
  createdAt: ISODateTime;
  verified: true;
}

export interface IdempotencyScope {
  tenantId: ID;
  actorId: ID;
  operation: string;
  boardId?: ID;
}

export interface IdempotencyRecord {
  scope: IdempotencyScope;
  idempotencyKey: string;
  requestHash: string;
  result: unknown;
  createdAt: ISODateTime;
}

export interface OutboxEvent {
  eventId: ID;
  sequence: number;
  eventType: string;
  tenantId: ID;
  projectId: ID;
  boardId?: ID;
  actorId: ID;
  correlationId: ID;
  causationId: ID;
  payload: JsonValue;
  createdAt: ISODateTime;
  publishedAt?: ISODateTime;
}

export type OutboxEventDraft = Omit<OutboxEvent, "sequence" | "publishedAt">;

export interface CommitBoardTransactionInput {
  snapshot: BoardSnapshotRecord;
  transaction: BoardTransaction;
  idempotencyRecord: IdempotencyRecord;
  outboxEvent: OutboxEventDraft;
}

export interface BoardSnapshotRepository {
  getLatestBoardSnapshot(boardId: ID): Promise<BoardSnapshotRecord | undefined>;
  getBoardSnapshot(snapshotId: ID): Promise<BoardSnapshotRecord | undefined>;
  saveBoardSnapshot(snapshot: BoardSnapshotRecord): Promise<void>;
}

export interface BoardTransactionRepository {
  getBoardTransaction(transactionId: ID): Promise<BoardTransaction | undefined>;
  listBoardTransactions(
    boardId: ID,
    afterBoardSequence?: number,
  ): Promise<BoardTransaction[]>;
}

export interface IdempotencyRepository {
  getIdempotencyRecord(
    scope: IdempotencyScope,
    idempotencyKey: string,
  ): Promise<IdempotencyRecord | undefined>;
  saveIdempotencyRecord(record: IdempotencyRecord): Promise<void>;
}

export interface OutboxRepository {
  appendOutboxEvent(event: OutboxEventDraft): Promise<OutboxEvent>;
  listPendingOutboxEvents(afterSequence?: number): Promise<OutboxEvent[]>;
  listOutboxEventsAfter(afterSequence?: number): Promise<OutboxEvent[]>;
  markOutboxEventPublished(eventId: ID, publishedAt: ISODateTime): Promise<void>;
}

export interface BoardPersistenceUnitOfWork {
  commitBoardTransaction(input: CommitBoardTransactionInput): Promise<void>;
}

export interface PersistencePort
  extends BoardSnapshotRepository,
    BoardTransactionRepository,
    IdempotencyRepository,
    OutboxRepository,
    BoardPersistenceUnitOfWork {}
