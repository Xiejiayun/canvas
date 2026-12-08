import assert from "node:assert/strict";
import { test } from "node:test";

import type { BoardDocument, BoardTransaction } from "@societas/board-schema";
import {
  PersistenceRejected,
  type BoardSnapshotRecord,
  type CommitBoardTransactionInput,
  type IdempotencyRecord,
  type OutboxEventDraft,
} from "@societas/persistence-ports";

import {
  PostgresPersistenceAdapter,
  type SqlClient,
  type SqlExecutor,
  type SqlResult,
} from "../src/index.js";
import {
  assertJsonCompatible,
  PostgresCodecError,
  rowToOutbox,
  rowToSnapshot,
  rowToTransaction,
  validateStoredJson,
} from "../src/codec.js";

const ACCEPTED_AT = "2026-07-16T00:00:00.000Z";

function board(boardRevision: number, boardId = "board-1"): BoardDocument {
  return {
    id: boardId,
    projectId: "project-1",
    schemaVersion: 1,
    boardRevision,
    contextRevisionId: "context-1",
    elements: {},
    orderByParent: { root: [] },
    createdAt: ACCEPTED_AT,
    updatedAt: ACCEPTED_AT,
  };
}

function snapshot(sequence: number, boardId = "board-1"): BoardSnapshotRecord {
  return {
    snapshotId: `snapshot-${boardId}-${sequence}`,
    boardId,
    boardSequence: sequence,
    document: board(sequence, boardId),
    contentHash: `hash-${boardId}-${sequence}`,
    createdAt: ACCEPTED_AT,
    verified: true,
  };
}

function transaction(sequence: number, boardId = "board-1"): BoardTransaction {
  return {
    transactionId: `transaction-${boardId}-${sequence}`,
    boardId,
    actor: { actorId: "actor-1", actorType: "human" },
    source: "human",
    idempotencyKey: `key-${boardId}-${sequence}`,
    preconditions: [],
    operations: [],
    beforeBoardRevision: sequence - 1,
    afterBoardRevision: sequence,
    createdArtifactRevisionIds: [],
    acceptedAt: ACCEPTED_AT,
    boardSequence: sequence,
  };
}

function idempotency(sequence: number, boardId = "board-1"): IdempotencyRecord {
  return {
    scope: {
      tenantId: "tenant-1",
      actorId: "actor-1",
      operation: "board-command",
      boardId,
    },
    idempotencyKey: `key-${boardId}-${sequence}`,
    requestHash: `request-${boardId}-${sequence}`,
    result: { transactionId: `transaction-${boardId}-${sequence}` },
    createdAt: ACCEPTED_AT,
  };
}

function outbox(sequence: number, boardId = "board-1"): OutboxEventDraft {
  return {
    eventId: `event-${boardId}-${sequence}`,
    eventType: "board.transaction.accepted.v1",
    tenantId: "tenant-1",
    projectId: "project-1",
    boardId,
    actorId: "actor-1",
    correlationId: `correlation-${boardId}-${sequence}`,
    causationId: `command-${boardId}-${sequence}`,
    payload: { transactionId: `transaction-${boardId}-${sequence}` },
    createdAt: ACCEPTED_AT,
  };
}

function bundle(sequence: number, boardId = "board-1"): CommitBoardTransactionInput {
  return {
    snapshot: snapshot(sequence, boardId),
    transaction: transaction(sequence, boardId),
    idempotencyRecord: idempotency(sequence, boardId),
    outboxEvent: outbox(sequence, boardId),
  };
}

function expectRejected(
  promise: Promise<unknown>,
  code: PersistenceRejected["rejection"]["code"],
): Promise<void> {
  return assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof PersistenceRejected);
    assert.equal((error as PersistenceRejected).rejection.code, code);
    return true;
  });
}

interface FakeSnapshotRow {
  [column: string]: unknown;
  snapshot_id: string;
  board_id: string;
  board_sequence: number;
  document: unknown;
  content_hash: string;
  created_at: string;
}
interface FakeTransactionRow {
  [column: string]: unknown;
  transaction_id: string;
  board_id: string;
  board_sequence: number;
  payload: unknown;
}
interface FakeIdempotencyRow {
  [column: string]: unknown;
  tenant_id: string;
  actor_id: string;
  operation: string;
  board_scope: string;
  idempotency_key: string;
  board_id: string | null;
  request_hash: string;
  result: unknown;
  created_at: string;
}
interface FakeOutboxRow {
  [column: string]: unknown;
  event_id: string;
  sequence: number;
  event_type: string;
  tenant_id: string;
  project_id: string;
  board_id: string | null;
  actor_id: string;
  correlation_id: string;
  causation_id: string;
  payload: unknown;
  created_at: string;
  published_at: string | null;
}

class FakeDb {
  snapshots: FakeSnapshotRow[] = [];
  transactions: FakeTransactionRow[] = [];
  idempotency: FakeIdempotencyRow[] = [];
  outbox: FakeOutboxRow[] = [];
  outboxSequence = 0;
  head = new Map<string, number>();
}

function empty(): SqlResult {
  return { rows: [], rowCount: 0 };
}

function jsonbRoundTrip(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function runQuery(db: FakeDb, rawText: string, params: readonly unknown[] = []): SqlResult {
  const text = normalize(rawText);
  const p = params;

  if (text.startsWith("SELECT current_sequence FROM board_head")) {
    const seq = db.head.get(p[0] as string);
    return seq === undefined
      ? empty()
      : { rows: [{ current_sequence: seq }], rowCount: 1 };
  }
  if (text.startsWith("INSERT INTO board_head")) {
    if (!db.head.has(p[0] as string)) {
      db.head.set(p[0] as string, 0);
      return { rows: [], rowCount: 1 };
    }
    return empty();
  }
  if (text.startsWith("UPDATE board_head SET current_sequence")) {
    db.head.set(p[0] as string, p[1] as number);
    return { rows: [], rowCount: 1 };
  }

  if (text.startsWith("SELECT snapshot_id, board_id, board_sequence, document, content_hash, created_at FROM board_snapshot WHERE board_id")) {
    const rows = db.snapshots
      .filter((r) => r.board_id === p[0])
      .sort((a, b) =>
        a.board_sequence !== b.board_sequence
          ? b.board_sequence - a.board_sequence
          : a.snapshot_id < b.snapshot_id
            ? -1
            : 1,
      )
      .slice(0, 1);
    return { rows, rowCount: rows.length };
  }
  if (text.startsWith("SELECT snapshot_id, board_id, board_sequence, document, content_hash, created_at FROM board_snapshot WHERE snapshot_id")) {
    const rows = db.snapshots.filter((r) => r.snapshot_id === p[0]);
    return { rows, rowCount: rows.length };
  }
  if (text.startsWith("INSERT INTO board_snapshot")) {
    const [snapshot_id, board_id, board_sequence, document, content_hash, created_at] = p as [
      string, string, number, unknown, string, string,
    ];
    const conflict = db.snapshots.some(
      (r) =>
        r.snapshot_id === snapshot_id ||
        (r.board_id === board_id && r.board_sequence === board_sequence),
    );
    if (conflict) return empty();
    db.snapshots.push({ snapshot_id, board_id, board_sequence, document: jsonbRoundTrip(document), content_hash, created_at });
    return { rows: [{ snapshot_id }], rowCount: 1 };
  }

  if (text.startsWith("SELECT transaction_id, board_id, board_sequence, payload FROM board_transaction WHERE transaction_id")) {
    const rows = db.transactions.filter((r) => r.transaction_id === p[0]);
    return { rows, rowCount: rows.length };
  }
  if (text.startsWith("SELECT transaction_id, board_id, board_sequence, payload FROM board_transaction WHERE board_id")) {
    const rows = db.transactions
      .filter((r) => r.board_id === p[0] && r.board_sequence > (p[1] as number))
      .sort((a, b) =>
        a.board_sequence !== b.board_sequence
          ? a.board_sequence - b.board_sequence
          : a.transaction_id < b.transaction_id
            ? -1
            : 1,
      );
    return { rows, rowCount: rows.length };
  }
  if (text.startsWith("SELECT transaction_id FROM board_transaction WHERE board_id")) {
    const rows = db.transactions.filter(
      (r) => r.board_id === p[0] && r.board_sequence === (p[1] as number),
    );
    return { rows: rows.map((r) => ({ transaction_id: r.transaction_id })), rowCount: rows.length };
  }
  if (text.startsWith("INSERT INTO board_transaction")) {
    const [transaction_id, board_id, board_sequence, payload] = p as [
      string, string, number, unknown,
    ];
    const conflict = db.transactions.some(
      (r) =>
        r.transaction_id === transaction_id ||
        (r.board_id === board_id && r.board_sequence === board_sequence),
    );
    if (conflict) return empty();
    db.transactions.push({ transaction_id, board_id, board_sequence, payload: jsonbRoundTrip(payload) });
    return { rows: [{ transaction_id }], rowCount: 1 };
  }

  if (text.startsWith("SELECT tenant_id, actor_id, operation, board_id, idempotency_key, request_hash, result, created_at FROM idempotency_record")) {
    const rows = db.idempotency.filter(
      (r) =>
        r.tenant_id === p[0] &&
        r.actor_id === p[1] &&
        r.operation === p[2] &&
        r.board_scope === p[3] &&
        r.idempotency_key === p[4],
    );
    return { rows, rowCount: rows.length };
  }
  if (text.startsWith("INSERT INTO idempotency_record")) {
    const [tenant_id, actor_id, operation, board_scope, idempotency_key, board_id, request_hash, result, created_at] =
      p as [string, string, string, string, string, string | null, string, unknown, string];
    const conflict = db.idempotency.some(
      (r) =>
        r.tenant_id === tenant_id &&
        r.actor_id === actor_id &&
        r.operation === operation &&
        r.board_scope === board_scope &&
        r.idempotency_key === idempotency_key,
    );
    if (conflict) return empty();
    db.idempotency.push({
      tenant_id, actor_id, operation, board_scope, idempotency_key,
      board_id, request_hash, result: jsonbRoundTrip(result), created_at,
    });
    return { rows: [{ idempotency_key }], rowCount: 1 };
  }

  if (text.startsWith("SELECT last_sequence FROM outbox_sequence_state")) {
    return { rows: [{ last_sequence: db.outboxSequence }], rowCount: 1 };
  }
  if (text.startsWith("UPDATE outbox_sequence_state SET last_sequence")) {
    db.outboxSequence += 1;
    return { rows: [{ last_sequence: db.outboxSequence }], rowCount: 1 };
  }
  if (text.startsWith("SELECT event_id, published_at FROM outbox_event WHERE event_id = ANY($1::text[])")) {
    const ids = new Set(p[0] as string[]);
    const rows = db.outbox
      .filter((r) => ids.has(r.event_id))
      .sort((a, b) => (a.event_id < b.event_id ? -1 : a.event_id > b.event_id ? 1 : 0))
      .map((r) => ({ event_id: r.event_id, published_at: r.published_at }));
    return { rows, rowCount: rows.length };
  }
  if (text.startsWith("SELECT published_at FROM outbox_event WHERE event_id")) {
    const row = db.outbox.find((r) => r.event_id === p[0]);
    return row === undefined
      ? empty()
      : { rows: [{ published_at: row.published_at }], rowCount: 1 };
  }
  if (text.includes("FROM outbox_event WHERE event_id")) {
    const rows = db.outbox.filter((r) => r.event_id === p[0]);
    return { rows, rowCount: rows.length };
  }
  if (text.includes("FROM outbox_event WHERE published_at IS NULL AND sequence")) {
    let rows = db.outbox
      .filter((r) => r.published_at === null && r.sequence > (p[0] as number))
      .sort((a, b) =>
        a.sequence !== b.sequence
          ? a.sequence - b.sequence
          : a.event_id < b.event_id
            ? -1
            : 1,
      );
    if (text.includes("LIMIT $2")) {
      rows = rows.slice(0, p[1] as number);
    }
    return { rows, rowCount: rows.length };
  }
  if (text.includes("FROM outbox_event WHERE sequence > $1")) {
    let rows = db.outbox
      .filter((r) => r.sequence > (p[0] as number))
      .sort((a, b) =>
        a.sequence !== b.sequence
          ? a.sequence - b.sequence
          : a.event_id < b.event_id
            ? -1
            : 1,
      );
    if (text.includes("LIMIT $2")) {
      rows = rows.slice(0, p[1] as number);
    }
    return { rows, rowCount: rows.length };
  }
  if (text.startsWith("INSERT INTO outbox_event")) {
    const [event_id, sequence, event_type, tenant_id, project_id, board_id, actor_id, correlation_id, causation_id, payload, created_at, published_at] =
      p as [string, number, string, string, string, string | null, string, string, string, unknown, string, string | null];
    const conflict = db.outbox.some((r) => r.event_id === event_id || r.sequence === sequence);
    if (conflict) return empty();
    db.outbox.push({
      event_id, sequence, event_type, tenant_id, project_id, board_id, actor_id,
      correlation_id, causation_id, payload: jsonbRoundTrip(payload), created_at, published_at,
    });
    return { rows: [{ event_id }], rowCount: 1 };
  }
  if (text.startsWith("UPDATE outbox_event SET published_at = $2 WHERE event_id = ANY($1::text[])")) {
    const ids = new Set(p[0] as string[]);
    let updated = 0;
    for (const row of db.outbox) {
      if (ids.has(row.event_id)) {
        row.published_at = p[1] as string;
        updated += 1;
      }
    }
    return { rows: [], rowCount: updated };
  }
  if (text.startsWith("UPDATE outbox_event SET published_at")) {
    const row = db.outbox.find((r) => r.event_id === p[0]);
    if (row !== undefined) row.published_at = p[1] as string;
    return { rows: [], rowCount: row === undefined ? 0 : 1 };
  }
  if (text.startsWith("SELECT COALESCE( (SELECT s.document->>'projectId' FROM board_head bh")) {
    const boardId = p[0] as string;
    const headSeq = db.head.get(boardId);
    const snap = headSeq !== undefined
      ? db.snapshots.find((s) => s.board_id === boardId && s.board_sequence === headSeq)
      : db.snapshots
          .filter((s) => s.board_id === boardId)
          .sort((a, b) => b.board_sequence - a.board_sequence)[0];
    const projectId = snap ? (snap.document as { projectId?: string }).projectId ?? null : null;
    return { rows: [{ project_id: projectId }], rowCount: 1 };
  }

  throw new Error(`FakeDb: unhandled query: ${text}`);
}

function snapshotDb(db: FakeDb): FakeDb {
  const copy = new FakeDb();
  copy.snapshots = structuredClone(db.snapshots);
  copy.transactions = structuredClone(db.transactions);
  copy.idempotency = structuredClone(db.idempotency);
  copy.outbox = structuredClone(db.outbox);
  copy.outboxSequence = db.outboxSequence;
  copy.head = new Map(db.head);
  return copy;
}

function restoreDb(target: FakeDb, source: FakeDb): void {
  target.snapshots = source.snapshots;
  target.transactions = source.transactions;
  target.idempotency = source.idempotency;
  target.outbox = source.outbox;
  target.outboxSequence = source.outboxSequence;
  target.head = source.head;
}

function createFakeClient(db: FakeDb): SqlClient {
  const executor: SqlExecutor = {
    async query(text, params) {
      return runQuery(db, text, params);
    },
  };
  return {
    query: executor.query,
    async transaction(fn) {
      const backup = snapshotDb(db);
      try {
        return await fn(executor);
      } catch (error) {
        restoreDb(db, backup);
        throw error;
      }
    },
  };
}

function makeAdapter(): { adapter: PostgresPersistenceAdapter; db: FakeDb } {
  const db = new FakeDb();
  return { adapter: new PostgresPersistenceAdapter(createFakeClient(db)), db };
}

test("atomic commit persists snapshot, transaction, idempotency, and outbox", async () => {
  const { adapter } = makeAdapter();
  await adapter.saveBoardSnapshot(snapshot(0));
  const input = bundle(1);
  await adapter.commitBoardTransaction(input);
  assert.equal((await adapter.getLatestBoardSnapshot("board-1"))?.boardSequence, 1);
  assert.equal((await adapter.getBoardTransaction("transaction-board-1-1"))?.boardSequence, 1);
  assert.equal(
    (await adapter.getIdempotencyRecord(input.idempotencyRecord.scope, "key-board-1-1"))
      ?.requestHash,
    "request-board-1-1",
  );
  assert.deepEqual(
    (await adapter.listPendingOutboxEvents()).map((event) => event.eventId),
    ["event-board-1-1"],
  );
});

test("read paths defensively clone; caller mutation does not leak into store", async () => {
  const { adapter } = makeAdapter();
  const input = snapshot(0);
  await adapter.saveBoardSnapshot(input);
  const read = await adapter.getLatestBoardSnapshot("board-1");
  assert.ok(read);
  read.document.boardRevision = 99;
  assert.equal((await adapter.getLatestBoardSnapshot("board-1"))?.document.boardRevision, 0);
});

test("same atomic bundle is idempotent without duplicate records", async () => {
  const { adapter } = makeAdapter();
  await adapter.saveBoardSnapshot(snapshot(0));
  const input = bundle(1);
  await adapter.commitBoardTransaction(input);
  await adapter.commitBoardTransaction(input);
  assert.equal((await adapter.listBoardTransactions("board-1")).length, 1);
  assert.equal((await adapter.listPendingOutboxEvents()).length, 1);
});

test("offset-equivalent timestamps replay as the same commit without conflict", async () => {
  const { adapter } = makeAdapter();
  await adapter.saveBoardSnapshot(snapshot(0));
  await adapter.commitBoardTransaction(bundle(1));

  const offsetInstant = "2026-07-16T02:00:00.000+02:00";
  const replay = bundle(1);
  replay.transaction.acceptedAt = offsetInstant;
  replay.snapshot.createdAt = offsetInstant;
  replay.snapshot.document.createdAt = offsetInstant;
  replay.snapshot.document.updatedAt = offsetInstant;
  replay.idempotencyRecord.createdAt = offsetInstant;
  replay.outboxEvent.createdAt = offsetInstant;

  await adapter.commitBoardTransaction(replay);
  assert.equal((await adapter.listBoardTransactions("board-1")).length, 1);
  assert.equal((await adapter.listPendingOutboxEvents()).length, 1);
  assert.equal(
    (await adapter.getBoardTransaction("transaction-board-1-1"))?.acceptedAt,
    ACCEPTED_AT,
  );
  const stored = await adapter.getLatestBoardSnapshot("board-1");
  assert.equal(stored?.createdAt, ACCEPTED_AT);
  assert.equal(stored?.document.createdAt, ACCEPTED_AT);
  assert.equal(stored?.document.updatedAt, ACCEPTED_AT);
});

test("a genuinely different acceptedAt instant still conflicts on replay", async () => {
  const { adapter } = makeAdapter();
  await adapter.saveBoardSnapshot(snapshot(0));
  await adapter.commitBoardTransaction(bundle(1));

  const divergent = bundle(1);
  divergent.transaction.acceptedAt = "2026-07-16T01:00:00.000Z";
  await expectRejected(adapter.commitBoardTransaction(divergent), "conflicting_record");
  assert.equal((await adapter.listBoardTransactions("board-1")).length, 1);
});

test("a genuinely different document updatedAt instant still conflicts on replay", async () => {
  const { adapter } = makeAdapter();
  await adapter.saveBoardSnapshot(snapshot(0));
  await adapter.commitBoardTransaction(bundle(1));

  const divergent = bundle(1);
  divergent.snapshot.document.updatedAt = "2026-07-16T01:00:00.000Z";
  await expectRejected(adapter.commitBoardTransaction(divergent), "conflicting_record");
  assert.equal((await adapter.listBoardTransactions("board-1")).length, 1);
});

test("conflicting idempotency reuse rejects and rolls back the whole bundle", async () => {
  const { adapter } = makeAdapter();
  await adapter.saveBoardSnapshot(snapshot(0));
  const first = bundle(1);
  await adapter.commitBoardTransaction(first);
  const second = bundle(2);
  second.idempotencyRecord.scope = first.idempotencyRecord.scope;
  second.idempotencyRecord.idempotencyKey = first.idempotencyRecord.idempotencyKey;
  await expectRejected(adapter.commitBoardTransaction(second), "idempotency_key_reused");
  assert.equal((await adapter.getLatestBoardSnapshot("board-1"))?.boardSequence, 1);
  assert.equal(await adapter.getBoardTransaction("transaction-board-1-2"), undefined);
  assert.equal((await adapter.listPendingOutboxEvents()).length, 1);
});

test("stale beforeBoardRevision is a conflicting_record", async () => {
  const { adapter } = makeAdapter();
  await adapter.saveBoardSnapshot(snapshot(0));
  await adapter.commitBoardTransaction(bundle(1));
  const stale = bundle(1);
  stale.snapshot.snapshotId = "snapshot-x";
  stale.transaction.transactionId = "transaction-x";
  stale.idempotencyRecord.idempotencyKey = "key-x";
  stale.outboxEvent.eventId = "event-x";
  await expectRejected(adapter.commitBoardTransaction(stale), "conflicting_record");
});

test("misaligned atomic records reject as invalid_record before any write", async () => {
  const { adapter } = makeAdapter();
  await adapter.saveBoardSnapshot(snapshot(0));
  const input = bundle(1);
  input.snapshot.boardId = "board-2";
  input.snapshot.document.id = "board-2";
  await expectRejected(adapter.commitBoardTransaction(input), "invalid_record");
  assert.equal((await adapter.listPendingOutboxEvents()).length, 0);
});

test("saveBoardSnapshot rejects a different record for an existing id", async () => {
  const { adapter } = makeAdapter();
  await adapter.saveBoardSnapshot(snapshot(0));
  const divergent = snapshot(0);
  divergent.contentHash = "different";
  await expectRejected(adapter.saveBoardSnapshot(divergent), "conflicting_record");
});

test("saveBoardSnapshot is a no-op on exact replay", async () => {
  const { adapter } = makeAdapter();
  await adapter.saveBoardSnapshot(snapshot(0));
  await adapter.saveBoardSnapshot(snapshot(0));
  assert.equal((await adapter.getBoardSnapshot("snapshot-board-1-0"))?.boardSequence, 0);
});

test("listPendingOutboxEvents filters published and orders by (sequence, eventId)", async () => {
  const { adapter } = makeAdapter();
  await adapter.saveBoardSnapshot(snapshot(0));
  await adapter.commitBoardTransaction(bundle(1));
  await adapter.commitBoardTransaction(bundle(2));
  await adapter.markOutboxEventPublished("event-board-1-1", ACCEPTED_AT);
  const pending = await adapter.listPendingOutboxEvents();
  assert.deepEqual(pending.map((e) => e.eventId), ["event-board-1-2"]);
});

test("markOutboxEventPublished is idempotent and conflicts on divergent time", async () => {
  const { adapter } = makeAdapter();
  await adapter.saveBoardSnapshot(snapshot(0));
  await adapter.commitBoardTransaction(bundle(1));
  await adapter.markOutboxEventPublished("event-board-1-1", ACCEPTED_AT);
  await adapter.markOutboxEventPublished("event-board-1-1", ACCEPTED_AT);
  await expectRejected(
    adapter.markOutboxEventPublished("event-board-1-1", "2026-07-16T01:00:00.000Z"),
    "conflicting_record",
  );
});

test("markOutboxEventPublished on an unknown event is record_not_found", async () => {
  const { adapter } = makeAdapter();
  await expectRejected(
    adapter.markOutboxEventPublished("missing", ACCEPTED_AT),
    "record_not_found",
  );
});

test("bootstrap requires beforeBoardRevision zero", async () => {
  const { adapter } = makeAdapter();
  const input = bundle(2); // beforeRevision=1 with no prior snapshot
  await expectRejected(adapter.commitBoardTransaction(input), "conflicting_record");
});

test("listBoardTransactions orders by (boardSequence, transactionId) after cursor", async () => {
  const { adapter } = makeAdapter();
  await adapter.saveBoardSnapshot(snapshot(0));
  await adapter.commitBoardTransaction(bundle(1));
  await adapter.commitBoardTransaction(bundle(2));
  const all = await adapter.listBoardTransactions("board-1");
  assert.deepEqual(all.map((t) => t.boardSequence), [1, 2]);
  const after = await adapter.listBoardTransactions("board-1", 1);
  assert.deepEqual(after.map((t) => t.boardSequence), [2]);
});

test("saveBoardSnapshot advances board_head to a higher sequence", async () => {
  const { adapter, db } = makeAdapter();
  await adapter.saveBoardSnapshot(snapshot(0));
  assert.equal(db.head.get("board-1"), 0);
  await adapter.saveBoardSnapshot(snapshot(1));
  assert.equal(db.head.get("board-1"), 1);
});

test("saveBoardSnapshot never regresses board_head for an older snapshot", async () => {
  const { adapter, db } = makeAdapter();
  await adapter.saveBoardSnapshot(snapshot(0));
  await adapter.saveBoardSnapshot(snapshot(5));
  assert.equal(db.head.get("board-1"), 5);
  await adapter.saveBoardSnapshot(snapshot(2));
  assert.equal(db.head.get("board-1"), 5);
});

test("a subsequent commit CASes against the head that saveBoardSnapshot advanced", async () => {
  const { adapter } = makeAdapter();
  await adapter.saveBoardSnapshot(snapshot(0));
  await adapter.saveBoardSnapshot(snapshot(1));
  await adapter.commitBoardTransaction(bundle(2));
  assert.equal((await adapter.getLatestBoardSnapshot("board-1"))?.boardSequence, 2);
  const stale = bundle(1);
  stale.snapshot.snapshotId = "snapshot-stale";
  stale.transaction.transactionId = "transaction-stale";
  stale.idempotencyRecord.idempotencyKey = "key-stale";
  stale.outboxEvent.eventId = "event-stale";
  await expectRejected(adapter.commitBoardTransaction(stale), "conflicting_record");
});

test("bootstrap commit seeds board_head via ON CONFLICT DO NOTHING then advances it", async () => {
  const statements: string[] = [];
  const db = new FakeDb();
  const base = createFakeClient(db);
  const tracing: SqlClient = {
    query: base.query,
    async transaction(fn) {
      return base.transaction(async (tx) => {
        const traced: SqlExecutor = {
          async query(text, params) {
            statements.push(normalize(text));
            return tx.query(text, params);
          },
        };
        return fn(traced);
      });
    },
  };
  const adapter = new PostgresPersistenceAdapter(tracing);
  await adapter.commitBoardTransaction(bundle(1));
  const headInsert = statements.findIndex((s) => s.startsWith("INSERT INTO board_head"));
  const headLock = statements.findIndex((s) =>
    s.startsWith("SELECT current_sequence FROM board_head"),
  );
  assert.ok(headInsert >= 0, "expected a board_head bootstrap insert");
  assert.ok(headLock > headInsert, "expected FOR UPDATE lock to follow the bootstrap insert");
  assert.equal(db.head.get("board-1"), 1);
});

test("commit fails operationally when board_head disagrees with latest snapshot", async () => {
  const { adapter, db } = makeAdapter();
  await adapter.saveBoardSnapshot(snapshot(0));
  await adapter.commitBoardTransaction(bundle(1));
  db.head.set("board-1", 99);
  await assert.rejects(adapter.commitBoardTransaction(bundle(2)), (error: unknown) => {
    assert.ok(error instanceof PostgresCodecError);
    return true;
  });
});

test("exact replay with an offset-equivalent timestamp is a no-op, not a conflict", async () => {
  const { adapter } = makeAdapter();
  await adapter.saveBoardSnapshot(snapshot(0));
  const input = bundle(1);
  await adapter.commitBoardTransaction(input);
  const replay = bundle(1);
  replay.snapshot.createdAt = "2026-07-16T02:00:00.000+02:00";
  replay.idempotencyRecord.createdAt = "2026-07-16T02:00:00.000+02:00";
  replay.outboxEvent.createdAt = "2026-07-16T02:00:00.000+02:00";
  await adapter.commitBoardTransaction(replay);
  assert.equal((await adapter.listBoardTransactions("board-1")).length, 1);
});

test("markOutboxEventPublished treats offset-equivalent times as the same publish", async () => {
  const { adapter } = makeAdapter();
  await adapter.saveBoardSnapshot(snapshot(0));
  await adapter.commitBoardTransaction(bundle(1));
  await adapter.markOutboxEventPublished("event-board-1-1", ACCEPTED_AT);
  await adapter.markOutboxEventPublished("event-board-1-1", "2026-07-16T02:00:00.000+02:00");
  assert.equal((await adapter.listPendingOutboxEvents()).length, 0);
});

test("assertJsonCompatible rejects non-plain and cyclic values", () => {
  for (const bad of [
    new Date(),
    new Map(),
    new Set(),
    { when: new Date() },
    (() => {
      const cycle: Record<string, unknown> = {};
      cycle.self = cycle;
      return cycle;
    })(),
    { nested: { value: undefined } },
    123n,
  ]) {
    assert.throws(() => assertJsonCompatible(bad, "field"), PersistenceRejected);
  }
});

test("assertJsonCompatible accepts plain JSON structures", () => {
  const value = { a: 1, b: [true, "x", null], c: { d: 2.5 } };
  assert.deepEqual(assertJsonCompatible(value, "field"), value);
});

test("rowToSnapshot throws PostgresCodecError on document/column drift", () => {
  assert.throws(
    () =>
      rowToSnapshot({
        snapshot_id: "s-1",
        board_id: "board-1",
        board_sequence: 3,
        document: board(4),
        content_hash: "h",
        created_at: ACCEPTED_AT,
      }),
    PostgresCodecError,
  );
});

test("rowToTransaction throws PostgresCodecError when payload disagrees with columns", () => {
  assert.throws(
    () =>
      rowToTransaction({
        transaction_id: "t-1",
        board_id: "board-1",
        board_sequence: 2,
        payload: transaction(5),
      }),
    PostgresCodecError,
  );
});

test("a lost transaction insert race maps to conflicting_record, not a raw 500", async () => {
  const db = new FakeDb();
  const base = createFakeClient(db);
  let seeded = false;
  const racing: SqlClient = {
    query: base.query,
    async transaction(fn) {
      return base.transaction(async (tx) => {
        const wrapped: SqlExecutor = {
          async query(text, params) {
            if (!seeded && normalize(text).startsWith("INSERT INTO board_transaction")) {
              seeded = true;
              db.transactions.push({
                transaction_id: params?.[0] as string,
                board_id: "other-board",
                board_sequence: 999,
                payload: transaction(1),
              });
            }
            return tx.query(text, params);
          },
        };
        return fn(wrapped);
      });
    },
  };
  const adapter = new PostgresPersistenceAdapter(racing);
  await expectRejected(adapter.commitBoardTransaction(bundle(1)), "conflicting_record");
});

test("rowToOutbox rejects corrupt stored JSON operationally", () => {
  assert.throws(
    () =>
      rowToOutbox({
        event_id: "e-1",
        sequence: 1,
        event_type: "t",
        tenant_id: "tenant-1",
        project_id: "project-1",
        board_id: "board-1",
        actor_id: "actor-1",
        correlation_id: "c-1",
        causation_id: "cmd-1",
        payload: new Date(),
        created_at: ACCEPTED_AT,
        published_at: null,
      }),
    PostgresCodecError,
  );
});

test("assertJsonCompatible rejects symbol-keyed objects and sparse array holes", () => {
  const symbolKeyed: Record<string | symbol, unknown> = { a: 1 };
  symbolKeyed[Symbol("s")] = 2;
  assert.throws(() => assertJsonCompatible(symbolKeyed, "field"), PersistenceRejected);

  const sparse = [1];
  sparse[3] = 4;
  assert.throws(() => assertJsonCompatible(sparse, "field"), PersistenceRejected);
});

test("validateStoredJson accepts a plain structure and rejects a bad one", () => {
  const value = { a: [1, null, "x"], b: { c: true } };
  assert.deepEqual(validateStoredJson(value, "field"), value);
  assert.throws(() => validateStoredJson(new Map(), "field"), PostgresCodecError);
});

test("saveBoardSnapshot fails operationally when head disagrees with latest", async () => {
  const { adapter, db } = makeAdapter();
  await adapter.saveBoardSnapshot(snapshot(0));
  await adapter.saveBoardSnapshot(snapshot(1));
  db.head.set("board-1", 99);
  await assert.rejects(adapter.saveBoardSnapshot(snapshot(2)), (error: unknown) => {
    assert.ok(error instanceof PostgresCodecError);
    return true;
  });
});

test("exact commit replay fails operationally when board head is corrupt", async () => {
  const { adapter, db } = makeAdapter();
  await adapter.commitBoardTransaction(bundle(1));
  db.head.set("board-1", 99);
  await assert.rejects(adapter.commitBoardTransaction(bundle(1)), (error: unknown) => {
    assert.ok(error instanceof PostgresCodecError);
    return true;
  });
});

test("outbox list limits, batch markOutboxEventsPublished, and resolveBoardProjectId work deterministically", async () => {
  const { adapter } = makeAdapter();
  await adapter.saveBoardSnapshot(snapshot(0));
  await adapter.commitBoardTransaction(bundle(1));
  await adapter.commitBoardTransaction(bundle(2));
  await adapter.commitBoardTransaction(bundle(3));

  assert.equal(await adapter.resolveBoardProjectId("board-1"), "project-1");
  assert.equal(await adapter.resolveBoardProjectId("missing-board"), undefined);

  const firstTwo = await adapter.listPendingOutboxEvents(-1, 2);
  assert.deepEqual(firstTwo.map((e) => e.eventId), ["event-board-1-1", "event-board-1-2"]);

  const afterOneLimitOne = await adapter.listOutboxEventsAfter(1, 1);
  assert.deepEqual(afterOneLimitOne.map((e) => e.eventId), ["event-board-1-2"]);

  await adapter.markOutboxEventsPublished(["event-board-1-1", "event-board-1-2"], ACCEPTED_AT);
  // Idempotent replay with same timestamp succeeds
  await adapter.markOutboxEventsPublished(["event-board-1-1", "event-board-1-2"], ACCEPTED_AT);
  // Divergent timestamp conflicts
  await expectRejected(
    adapter.markOutboxEventsPublished(["event-board-1-1"], "2026-07-16T01:00:00.000Z"),
    "conflicting_record",
  );
  // Missing event rejects
  await expectRejected(
    adapter.markOutboxEventsPublished(["event-board-1-3", "missing"], ACCEPTED_AT),
    "record_not_found",
  );
  const remaining = await adapter.listPendingOutboxEvents();
  assert.deepEqual(remaining.map((e) => e.eventId), ["event-board-1-3"]);
});
