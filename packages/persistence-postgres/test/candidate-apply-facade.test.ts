import assert from "node:assert/strict";
import { test } from "node:test";

import type { CandidateRevisionDraft } from "@societas/candidate-store";
import type {
  ApplyResult,
  CandidateApplyAtomicDeps,
} from "@societas/candidate-apply";
import { CandidateApplyRejected } from "@societas/candidate-apply";

import {
  PostgresCandidateApplyFacade,
  PostgresCandidateStore,
  PostgresCodecError,
  type CandidateApplyImmutableStateResolver,
  type SqlClient,
  type SqlExecutor,
  type SqlResult,
} from "../src/index.js";

const ACCEPTED_AT = "2026-07-16T00:00:00.000Z";
const BOARD_ID = "board-1";

interface BoardDocument {
  id: string;
  projectId: string;
  schemaVersion: number;
  boardRevision: number;
  contextRevisionId: string;
  elements: Record<string, unknown>;
  orderByParent: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

function board(boardRevision: number): BoardDocument {
  return {
    id: BOARD_ID,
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

interface SnapshotRow {
  [column: string]: unknown;
  snapshot_id: string;
  board_id: string;
  board_sequence: number;
  document: unknown;
  content_hash: string;
  created_at: string;
}
interface TransactionRow {
  [column: string]: unknown;
  transaction_id: string;
  board_id: string;
  board_sequence: number;
  payload: unknown;
}
interface IdemRow {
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
interface OutboxRow {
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
interface SetRow {
  [column: string]: unknown;
  candidate_set_id: string;
  task_id: string;
  creator_actor_id: string;
  base_snapshot_id: string;
  base_board_sequence: number;
  visibility: string;
  completeness: string;
  preview_mode_hint: string;
  state: string;
}
interface RevisionRow {
  [column: string]: unknown;
  candidate_revision_id: string;
  candidate_set_id: string;
  revision_number: number;
  parent_revision_id: string | null;
  payload: unknown;
}
interface ApplyIdemRow {
  [column: string]: unknown;
  actor_id: string;
  candidate_set_id: string;
  idempotency_key: string;
  request_hash: string;
  result: unknown;
  applied_transaction_id: string | null;
  created_at: string;
}

class FakeDb {
  snapshots: SnapshotRow[] = [];
  transactions: TransactionRow[] = [];
  idempotency: IdemRow[] = [];
  outbox: OutboxRow[] = [];
  outboxSequence = 0;
  head = new Map<string, number>();
  sets: SetRow[] = [];
  revisions: RevisionRow[] = [];
  applyIdem: ApplyIdemRow[] = [];
}

function empty(): SqlResult {
  return { rows: [], rowCount: 0 };
}
function jsonb(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}
function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function runQuery(db: FakeDb, rawText: string, params: readonly unknown[] = []): SqlResult {
  const text = normalize(rawText);
  const p = params;

  if (text.startsWith("SELECT pg_advisory_xact_lock")) return empty();

  if (text.startsWith("SELECT current_sequence FROM board_head")) {
    const seq = db.head.get(p[0] as string);
    return seq === undefined ? empty() : { rows: [{ current_sequence: seq }], rowCount: 1 };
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
      .sort((a, b) => (a.board_sequence !== b.board_sequence ? b.board_sequence - a.board_sequence : a.snapshot_id < b.snapshot_id ? -1 : 1))
      .slice(0, 1);
    return { rows, rowCount: rows.length };
  }
  if (text.startsWith("SELECT snapshot_id, board_id, board_sequence, document, content_hash, created_at FROM board_snapshot WHERE snapshot_id")) {
    const rows = db.snapshots.filter((r) => r.snapshot_id === p[0]);
    return { rows, rowCount: rows.length };
  }
  if (text.startsWith("INSERT INTO board_snapshot")) {
    const [snapshot_id, board_id, board_sequence, document, content_hash, created_at] = p as [string, string, number, unknown, string, string];
    if (db.snapshots.some((r) => r.snapshot_id === snapshot_id || (r.board_id === board_id && r.board_sequence === board_sequence))) return empty();
    db.snapshots.push({ snapshot_id, board_id, board_sequence, document: jsonb(document), content_hash, created_at });
    return { rows: [{ snapshot_id }], rowCount: 1 };
  }

  if (text.startsWith("SELECT transaction_id, board_id, board_sequence, payload FROM board_transaction WHERE transaction_id")) {
    const rows = db.transactions.filter((r) => r.transaction_id === p[0]);
    return { rows, rowCount: rows.length };
  }
  if (text.startsWith("SELECT transaction_id, board_id, board_sequence, payload FROM board_transaction WHERE board_id")) {
    const rows = db.transactions
      .filter((r) => r.board_id === p[0] && r.board_sequence > (p[1] as number))
      .sort((a, b) => (a.board_sequence !== b.board_sequence ? a.board_sequence - b.board_sequence : a.transaction_id < b.transaction_id ? -1 : 1));
    return { rows, rowCount: rows.length };
  }
  if (text.startsWith("SELECT transaction_id FROM board_transaction WHERE board_id")) {
    const rows = db.transactions.filter((r) => r.board_id === p[0] && r.board_sequence === (p[1] as number));
    return { rows: rows.map((r) => ({ transaction_id: r.transaction_id })), rowCount: rows.length };
  }
  if (text.startsWith("INSERT INTO board_transaction")) {
    const [transaction_id, board_id, board_sequence, payload] = p as [string, string, number, unknown];
    if (db.transactions.some((r) => r.transaction_id === transaction_id || (r.board_id === board_id && r.board_sequence === board_sequence))) return empty();
    db.transactions.push({ transaction_id, board_id, board_sequence, payload: jsonb(payload) });
    return { rows: [{ transaction_id }], rowCount: 1 };
  }

  if (text.startsWith("SELECT tenant_id, actor_id, operation, board_id, idempotency_key, request_hash, result, created_at FROM idempotency_record")) {
    const rows = db.idempotency.filter(
      (r) => r.tenant_id === p[0] && r.actor_id === p[1] && r.operation === p[2] && r.board_scope === p[3] && r.idempotency_key === p[4],
    );
    return { rows, rowCount: rows.length };
  }
  if (text.startsWith("INSERT INTO idempotency_record")) {
    const [tenant_id, actor_id, operation, board_scope, idempotency_key, board_id, request_hash, result, created_at] = p as [
      string, string, string, string, string, string | null, string, unknown, string,
    ];
    if (db.idempotency.some((r) => r.tenant_id === tenant_id && r.actor_id === actor_id && r.operation === operation && r.board_scope === board_scope && r.idempotency_key === idempotency_key)) return empty();
    db.idempotency.push({ tenant_id, actor_id, operation, board_scope, idempotency_key, board_id, request_hash, result: jsonb(result), created_at });
    return { rows: [{ idempotency_key }], rowCount: 1 };
  }

  if (text.startsWith("SELECT last_sequence FROM outbox_sequence_state")) {
    return { rows: [{ last_sequence: db.outboxSequence }], rowCount: 1 };
  }
  if (text.startsWith("UPDATE outbox_sequence_state SET last_sequence")) {
    db.outboxSequence += 1;
    return { rows: [{ last_sequence: db.outboxSequence }], rowCount: 1 };
  }
  if (text.startsWith("SELECT published_at FROM outbox_event WHERE event_id")) {
    const row = db.outbox.find((r) => r.event_id === p[0]);
    return row === undefined ? empty() : { rows: [{ published_at: row.published_at }], rowCount: 1 };
  }
  if (text.includes("FROM outbox_event WHERE event_id")) {
    const rows = db.outbox.filter((r) => r.event_id === p[0]);
    return { rows, rowCount: rows.length };
  }
  if (text.includes("FROM outbox_event WHERE published_at IS NULL AND sequence")) {
    const rows = db.outbox
      .filter((r) => r.published_at === null && r.sequence > (p[0] as number))
      .sort((a, b) => (a.sequence !== b.sequence ? a.sequence - b.sequence : a.event_id < b.event_id ? -1 : 1));
    return { rows, rowCount: rows.length };
  }
  if (text.startsWith("INSERT INTO outbox_event")) {
    const [event_id, sequence, event_type, tenant_id, project_id, board_id, actor_id, correlation_id, causation_id, payload, created_at, published_at] = p as [
      string, number, string, string, string, string | null, string, string, string, unknown, string, string | null,
    ];
    if (db.outbox.some((r) => r.event_id === event_id || r.sequence === sequence)) return empty();
    db.outbox.push({ event_id, sequence, event_type, tenant_id, project_id, board_id, actor_id, correlation_id, causation_id, payload: jsonb(payload), created_at, published_at });
    return { rows: [{ event_id }], rowCount: 1 };
  }
  if (text.startsWith("UPDATE outbox_event SET published_at")) {
    const row = db.outbox.find((r) => r.event_id === p[0]);
    if (row !== undefined) row.published_at = p[1] as string;
    return { rows: [], rowCount: row === undefined ? 0 : 1 };
  }

  if (text.startsWith("SELECT request_hash, candidate_set_id FROM candidate_create_idempotency")) {
    return empty();
  }
  if (text.startsWith("SELECT request_hash, candidate_revision_id FROM candidate_append_idempotency")) {
    return empty();
  }

  if (text.startsWith("SELECT candidate_set_id FROM candidate_set WHERE candidate_set_id = $1 FOR UPDATE")) {
    const rows = db.sets.filter((r) => r.candidate_set_id === p[0]).map((r) => ({ candidate_set_id: r.candidate_set_id }));
    return { rows, rowCount: rows.length };
  }
  if (text.startsWith("SELECT candidate_set_id, task_id, creator_actor_id")) {
    const rows = db.sets.filter((r) => r.candidate_set_id === p[0]).map((r) => ({ ...r }));
    return { rows, rowCount: rows.length };
  }
  if (text.startsWith("SELECT candidate_revision_id, revision_number, parent_revision_id FROM candidate_revision WHERE candidate_set_id")) {
    const rows = db.revisions
      .filter((r) => r.candidate_set_id === p[0])
      .sort((a, b) => a.revision_number - b.revision_number)
      .map((r) => ({ candidate_revision_id: r.candidate_revision_id, revision_number: r.revision_number, parent_revision_id: r.parent_revision_id }));
    return { rows, rowCount: rows.length };
  }
  if (text.startsWith("SELECT candidate_revision_id, candidate_set_id, revision_number, parent_revision_id, payload FROM candidate_revision WHERE candidate_revision_id")) {
    const rows = db.revisions.filter((r) => r.candidate_revision_id === p[0]).map((r) => ({ ...r }));
    return { rows, rowCount: rows.length };
  }
  if (text.startsWith("UPDATE candidate_set SET state")) {
    const row = db.sets.find((r) => r.candidate_set_id === p[0]);
    if (row !== undefined) row.state = p[1] as string;
    return { rows: [], rowCount: row === undefined ? 0 : 1 };
  }
  if (text.startsWith("INSERT INTO candidate_set")) {
    const [id, task, creator, snap, seq, vis, comp, hint, state] = p as [
      string, string, string, string, number, string, string, string, string,
    ];
    if (db.sets.some((r) => r.candidate_set_id === id)) return empty();
    db.sets.push({
      candidate_set_id: id, task_id: task, creator_actor_id: creator, base_snapshot_id: snap,
      base_board_sequence: seq, visibility: vis, completeness: comp, preview_mode_hint: hint, state,
    });
    return { rows: [{ candidate_set_id: id }], rowCount: 1 };
  }
  if (text.startsWith("INSERT INTO candidate_revision")) {
    const [revId, setId, num, parent, payload] = p as [string, string, number, string | null, unknown];
    if (db.revisions.some((r) => r.candidate_revision_id === revId)) return empty();
    if (db.revisions.some((r) => r.candidate_set_id === setId && r.revision_number === num)) return empty();
    db.revisions.push({ candidate_revision_id: revId, candidate_set_id: setId, revision_number: num, parent_revision_id: parent, payload });
    return { rows: [{ candidate_revision_id: revId }], rowCount: 1 };
  }
  if (text.startsWith("INSERT INTO candidate_create_idempotency")) {
    return { rows: [], rowCount: 1 };
  }
  if (text.startsWith("INSERT INTO candidate_append_idempotency")) {
    return { rows: [], rowCount: 1 };
  }

  if (text.startsWith("SELECT") && text.includes("FROM candidate_apply_idempotency")) {
    const rows = db.applyIdem
      .filter((r) => r.actor_id === p[0] && r.candidate_set_id === p[1] && r.idempotency_key === p[2])
      .map((r) => ({ ...r }));
    return { rows, rowCount: rows.length };
  }
  if (text.startsWith("INSERT INTO candidate_apply_idempotency")) {
    const [actor_id, candidate_set_id, idempotency_key, request_hash, result, applied_transaction_id, created_at] = p as [
      string, string, string, string, unknown, string | null, string,
    ];
    if (db.applyIdem.some((r) => r.actor_id === actor_id && r.candidate_set_id === candidate_set_id && r.idempotency_key === idempotency_key)) {
      throw new Error("duplicate candidate_apply_idempotency primary key");
    }
    db.applyIdem.push({ actor_id, candidate_set_id, idempotency_key, request_hash, result: jsonb(result), applied_transaction_id, created_at });
    return { rows: [], rowCount: 1 };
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
  copy.sets = structuredClone(db.sets);
  copy.revisions = structuredClone(db.revisions);
  copy.applyIdem = structuredClone(db.applyIdem);
  return copy;
}
function restoreDb(target: FakeDb, source: FakeDb): void {
  target.snapshots = source.snapshots;
  target.transactions = source.transactions;
  target.idempotency = source.idempotency;
  target.outbox = source.outbox;
  target.outboxSequence = source.outboxSequence;
  target.head = source.head;
  target.sets = source.sets;
  target.revisions = source.revisions;
  target.applyIdem = source.applyIdem;
}

interface ClientOptions {
  onQuery?: (text: string) => void;
  txDepth?: { begins: number };
}

function createFakeClient(db: FakeDb, options: ClientOptions = {}): SqlClient {
  const executor: SqlExecutor = {
    async query(text, params) {
      options.onQuery?.(normalize(text));
      return runQuery(db, text, params);
    },
  };
  return {
    query: executor.query,
    async transaction(fn) {
      if (options.txDepth !== undefined) options.txDepth.begins += 1;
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

function revisionDraft(id = "revision-1"): CandidateRevisionDraft {
  return {
    id,
    proposedOperations: [
      {
        operationId: `operation-${id}`,
        schemaVersion: 1,
        type: "createElement",
        element: {
          id: `shape-${id}`,
          type: "shape",
          schemaVersion: 1,
          transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 },
          opacity: 1,
          visible: true,
          locked: false,
          shape: "rectangle",
          width: 100,
          height: 80,
        },
      },
    ],
    proposedArtifactRevisions: [],
    preconditions: [],
    previewRefs: [],
    validation: { status: "valid", messages: [] },
    provenance: {
      source: "agent-apply",
      taskId: "task-1",
      attemptId: "attempt-1",
      providerId: "provider-1",
      modelOrAgentId: "model-1",
    },
  };
}

async function seedReadySet(
  db: FakeDb,
  actorId = "agent-1",
  candidateSetId = "set-1",
): Promise<void> {
  const store = new PostgresCandidateStore(createFakeClient(db));
  await store.createCandidateSet({
    id: candidateSetId,
    taskId: "task-1",
    creatorActorId: actorId,
    baseSnapshotId: "snapshot-board-1-0",
    baseBoardSequence: 0,
    completeness: "complete",
    previewModeHint: "overlay",
    idempotencyKey: `create-${candidateSetId}`,
    requestHash: `hash-create-${candidateSetId}`,
  });
  await store.appendCandidateRevision({
    candidateSetId,
    actorId,
    idempotencyKey: `append-${candidateSetId}`,
    requestHash: `hash-append-${candidateSetId}`,
    revision: revisionDraft(`revision-${candidateSetId}`),
  });
  await store.transitionCandidateSet({ candidateSetId, actorId, targetState: "ready" });
}

function seedBoardSnapshot(db: FakeDb): void {
  db.snapshots.push({
    snapshot_id: "snapshot-board-1-0",
    board_id: BOARD_ID,
    board_sequence: 0,
    document: jsonb(board(0)),
    content_hash: "hash-board-1-0",
    created_at: ACCEPTED_AT,
  });
  db.head.set(BOARD_ID, 0);
}

function advanceBoardSnapshot(db: FakeDb): void {
  db.snapshots.push({
    snapshot_id: "snapshot-board-1-1-current",
    board_id: BOARD_ID,
    board_sequence: 1,
    document: jsonb(board(1)),
    content_hash: "hash-board-1-1-current",
    created_at: ACCEPTED_AT,
  });
  db.head.set(BOARD_ID, 1);
}

function deps(actorId = "agent-1"): CandidateApplyAtomicDeps {
  return {
    boardId: BOARD_ID,
    commandId: "command-1",
    clientTimestamp: ACCEPTED_AT,
    boardContext: {
      tenantId: "tenant-1",
      actor: { actorId, actorType: "agent" },
      transactionId: "transaction-1",
      acceptedAt: ACCEPTED_AT,
      snapshotId: "snapshot-board-1-1",
      outboxEventId: "event-1",
      correlationId: "correlation-1",
    },
  };
}

function applyInput(
  actorId = "agent-1",
  candidateSetId = "set-1",
  idempotencyKey = "apply-1",
  requestHash = "hash-apply-1",
): Record<string, unknown> {
  return { candidateSetId, actorId, idempotencyKey, requestHash, expectedBaseBoardSequence: 0 };
}

function immutableStateResolver(): CandidateApplyImmutableStateResolver {
  return {
    async resolveCurrentStates() {
      return [];
    },
  };
}

async function rejectionOf(action: () => Promise<unknown>): Promise<unknown> {
  try {
    await action();
    return undefined;
  } catch (error) {
    return error;
  }
}

function rejectionCode(error: unknown): string | undefined {
  return error instanceof CandidateApplyRejected ? error.rejection.code : undefined;
}

test("happy path applies the board command, transitions the set, and durably records the result", async () => {
  const db = new FakeDb();
  seedBoardSnapshot(db);
  await seedReadySet(db);
  const facade = new PostgresCandidateApplyFacade(createFakeClient(db), immutableStateResolver());

  const result = await facade.applyCandidateSet(applyInput(), deps());

  assert.equal(result.status, "applied");
  assert.equal(db.transactions.length, 1);
  assert.equal(db.sets[0]?.state, "applied");
  assert.equal(db.applyIdem.length, 1);
  assert.equal(db.applyIdem[0]?.applied_transaction_id, db.transactions[0]?.transaction_id);
  assert.equal((db.applyIdem[0]?.result as { status: string }).status, "applied");
});

test("all collaborators run inside a single outer transaction", async () => {
  const db = new FakeDb();
  seedBoardSnapshot(db);
  await seedReadySet(db);
  const txDepth = { begins: 0 };
  const facade = new PostgresCandidateApplyFacade(
    createFakeClient(db, { txDepth }),
    immutableStateResolver(),
  );

  await facade.applyCandidateSet(applyInput(), deps());

  assert.equal(txDepth.begins, 1);
});

test("exact replay returns the durable applied result without a second board write", async () => {
  const db = new FakeDb();
  seedBoardSnapshot(db);
  await seedReadySet(db);
  const facade = new PostgresCandidateApplyFacade(createFakeClient(db), immutableStateResolver());

  const first = await facade.applyCandidateSet(applyInput(), deps());
  const replay = await facade.applyCandidateSet(applyInput(), deps());

  assert.deepEqual(replay, first);
  assert.equal(db.transactions.length, 1);
  assert.equal(db.applyIdem.length, 1);
});

test("reusing an idempotency key with a different request hash is rejected", async () => {
  const db = new FakeDb();
  seedBoardSnapshot(db);
  await seedReadySet(db);
  const facade = new PostgresCandidateApplyFacade(createFakeClient(db), immutableStateResolver());

  await facade.applyCandidateSet(applyInput(), deps());
  const error = await rejectionOf(() =>
    facade.applyCandidateSet(applyInput("agent-1", "set-1", "apply-1", "different-hash"), deps()),
  );
  assert.ok(error instanceof Error);
  assert.match(String((error as { message?: string }).message ?? error), /reused|idempotency/i);
  assert.equal(db.transactions.length, 1);
});

test("a preflight conflict durably records the conflict result and writes no board transaction", async () => {
  const db = new FakeDb();
  seedBoardSnapshot(db);
  await seedReadySet(db);
  advanceBoardSnapshot(db);
  const facade = new PostgresCandidateApplyFacade(createFakeClient(db), immutableStateResolver());

  const result = await facade.applyCandidateSet(applyInput(), deps());

  assert.equal(result.status, "conflict");
  assert.equal(db.transactions.length, 0);
  assert.equal(db.sets[0]?.state, "ready");
  assert.equal(db.applyIdem.length, 1);
  assert.equal(db.applyIdem[0]?.applied_transaction_id, null);

  const replay = await facade.applyCandidateSet(applyInput(), deps());
  assert.deepEqual(replay, result);
  assert.equal(db.applyIdem.length, 1);
});

test("a distinct key against an already-applied set is rejected as not-ready with no second board write", async () => {
  const db = new FakeDb();
  seedBoardSnapshot(db);
  await seedReadySet(db);
  const facade = new PostgresCandidateApplyFacade(createFakeClient(db), immutableStateResolver());

  await facade.applyCandidateSet(applyInput(), deps());
  assert.equal(db.transactions.length, 1);

  const error = await rejectionOf(() =>
    facade.applyCandidateSet(applyInput("agent-1", "set-1", "apply-2", "hash-apply-2"), deps()),
  );
  assert.ok(error instanceof Error);
  assert.match(String((error as { message?: string }).message ?? error), /ready/i);
  assert.equal(db.transactions.length, 1);
});

test("a non-creator is rejected before any apply-idempotency lookup or board write", async () => {
  const db = new FakeDb();
  seedBoardSnapshot(db);
  await seedReadySet(db, "agent-1");
  const facade = new PostgresCandidateApplyFacade(createFakeClient(db), immutableStateResolver());

  const error = await rejectionOf(() =>
    facade.applyCandidateSet(applyInput("agent-2", "set-1", "apply-x", "hash-x"), deps("agent-2")),
  );
  assert.ok(error instanceof Error);
  assert.equal(db.transactions.length, 0);
  assert.equal(db.applyIdem.length, 0);
});

test("the durable apply codec round-trips an applied result and rejects a corrupt stored row", async () => {
  const db = new FakeDb();
  seedBoardSnapshot(db);
  await seedReadySet(db);
  const facade = new PostgresCandidateApplyFacade(createFakeClient(db), immutableStateResolver());
  await facade.applyCandidateSet(applyInput(), deps());

  const row = db.applyIdem[0];
  assert.ok(row);
  row.applied_transaction_id = "does-not-match";

  const error = await rejectionOf(() => facade.applyCandidateSet(applyInput(), deps()));
  assert.ok(error instanceof PostgresCodecError);
});

test("input taxonomy rejects a non-object with invalid_input before opening a transaction", async () => {
  const db = new FakeDb();
  seedBoardSnapshot(db);
  await seedReadySet(db);
  const txDepth = { begins: 0 };
  const facade = new PostgresCandidateApplyFacade(
    createFakeClient(db, { txDepth }),
    immutableStateResolver(),
  );

  const error = await rejectionOf(() => facade.applyCandidateSet(null, deps()));
  assert.equal(rejectionCode(error), "invalid_input");
  assert.equal(txDepth.begins, 0);
});

test("input taxonomy rejects an unknown field with forbidden_field before opening a transaction", async () => {
  const db = new FakeDb();
  seedBoardSnapshot(db);
  await seedReadySet(db);
  const txDepth = { begins: 0 };
  const facade = new PostgresCandidateApplyFacade(
    createFakeClient(db, { txDepth }),
    immutableStateResolver(),
  );

  const error = await rejectionOf(() =>
    facade.applyCandidateSet({ ...applyInput(), unexpected: "x" }, deps()),
  );
  assert.equal(rejectionCode(error), "forbidden_field");
  assert.equal(txDepth.begins, 0);
});

test("a replay whose apply context is not the applying agent is rejected with invalid_apply_context", async () => {
  const db = new FakeDb();
  seedBoardSnapshot(db);
  await seedReadySet(db);
  const facade = new PostgresCandidateApplyFacade(createFakeClient(db), immutableStateResolver());
  await facade.applyCandidateSet(applyInput(), deps());
  assert.equal(db.applyIdem.length, 1);

  const mismatchedContext: CandidateApplyAtomicDeps = {
    ...deps(),
    boardContext: { ...deps().boardContext, actor: { actorId: "agent-2", actorType: "agent" } },
  };
  const error = await rejectionOf(() =>
    facade.applyCandidateSet(applyInput(), mismatchedContext),
  );
  assert.equal(rejectionCode(error), "invalid_apply_context");
});

test("a candidate whose base snapshot belongs to another board is rejected with candidate_base_mismatch", async () => {
  const db = new FakeDb();
  seedBoardSnapshot(db);
  await seedReadySet(db);
  db.snapshots.push({
    snapshot_id: "snapshot-board-2-0",
    board_id: "board-2",
    board_sequence: 0,
    document: jsonb({ ...board(0), id: "board-2" }),
    content_hash: "hash-board-2-0",
    created_at: ACCEPTED_AT,
  });
  const foreignSet = db.sets.find((r) => r.candidate_set_id === "set-1");
  assert.ok(foreignSet);
  foreignSet.base_snapshot_id = "snapshot-board-2-0";
  const facade = new PostgresCandidateApplyFacade(createFakeClient(db), immutableStateResolver());

  const error = await rejectionOf(() => facade.applyCandidateSet(applyInput(), deps()));
  assert.equal(rejectionCode(error), "candidate_base_mismatch");
  assert.equal(db.transactions.length, 0);
  assert.equal(db.applyIdem.length, 0);
});

test("the durable apply record stamps created_at from the board accepted timestamp", async () => {
  const db = new FakeDb();
  seedBoardSnapshot(db);
  await seedReadySet(db);
  const facade = new PostgresCandidateApplyFacade(createFakeClient(db), immutableStateResolver());

  await facade.applyCandidateSet(applyInput(), deps());

  assert.equal(db.applyIdem[0]?.created_at, ACCEPTED_AT);
});

test("the apply codec rejects a stored result carrying an unexpected key", async () => {
  const db = new FakeDb();
  seedBoardSnapshot(db);
  await seedReadySet(db);
  const facade = new PostgresCandidateApplyFacade(createFakeClient(db), immutableStateResolver());
  const applied = await facade.applyCandidateSet(applyInput(), deps());
  assert.equal(applied.status, "applied");

  const row = db.applyIdem[0];
  assert.ok(row);
  row.result = { ...(row.result as Record<string, unknown>), unexpected: "x" };

  const error = await rejectionOf(() => facade.applyCandidateSet(applyInput(), deps()));
  assert.ok(error instanceof PostgresCodecError);
});

test("the apply codec rejects a stored conflict report carrying an unknown conflict kind", async () => {
  const db = new FakeDb();
  seedBoardSnapshot(db);
  await seedReadySet(db);
  advanceBoardSnapshot(db);
  const facade = new PostgresCandidateApplyFacade(createFakeClient(db), immutableStateResolver());
  const conflict = await facade.applyCandidateSet(applyInput(), deps());
  assert.equal(conflict.status, "conflict");

  const row = db.applyIdem[0];
  assert.ok(row);
  const corrupt: ApplyResult = {
    status: "conflict",
    report: { conflicts: [{ kind: "not-a-kind" as never, operationId: "op-1", detail: {} }] },
  };
  row.result = jsonb(corrupt);

  const error = await rejectionOf(() => facade.applyCandidateSet(applyInput(), deps()));
  assert.ok(error instanceof PostgresCodecError);
});
