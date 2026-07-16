import assert from "node:assert/strict";
import test from "node:test";

import { CandidateStoreRejected, type CandidateRevisionDraft } from "@societas/candidate-store";

import {
  PostgresCandidateStore,
  PostgresCodecError,
  type SqlClient,
  type SqlExecutor,
  type SqlResult,
} from "../src/index.js";

function createInput(
  id = "set-1",
  creatorActorId = "actor-1",
  idempotencyKey = `create-${id}`,
): Record<string, unknown> {
  return {
    id,
    taskId: "task-1",
    creatorActorId,
    baseSnapshotId: "snapshot-1",
    baseBoardSequence: 7,
    completeness: "complete",
    previewModeHint: "overlay",
    idempotencyKey,
    requestHash: `hash-${idempotencyKey}`,
  };
}

function revision(id = "revision-1"): CandidateRevisionDraft {
  return {
    id,
    proposedOperations: [
      { operationId: `operation-${id}`, schemaVersion: 1, type: "createElement" } as never,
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

function appendInput(
  revisionId = "revision-1",
  candidateSetId = "set-1",
  actorId = "actor-1",
  idempotencyKey = `append-${revisionId}`,
): Record<string, unknown> {
  return {
    candidateSetId,
    actorId,
    idempotencyKey,
    requestHash: `hash-${idempotencyKey}`,
    revision: revision(revisionId),
  };
}

interface SetRow {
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
  candidate_revision_id: string;
  candidate_set_id: string;
  revision_number: number;
  parent_revision_id: string | null;
  payload: unknown;
}
interface CreateIdemRow {
  creator_actor_id: string;
  idempotency_key: string;
  request_hash: string;
  candidate_set_id: string;
}
interface AppendIdemRow {
  actor_id: string;
  candidate_set_id: string;
  idempotency_key: string;
  request_hash: string;
  candidate_revision_id: string;
}

class FakeDb {
  sets: SetRow[] = [];
  revisions: RevisionRow[] = [];
  createIdem: CreateIdemRow[] = [];
  appendIdem: AppendIdemRow[] = [];
}

function empty(): SqlResult {
  return { rows: [], rowCount: 0 };
}

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function runQuery(db: FakeDb, rawText: string, params: readonly unknown[] = []): SqlResult {
  const text = normalize(rawText);
  const p = params;

  if (text.startsWith("SELECT pg_advisory_xact_lock")) return empty();

  if (text.startsWith("SELECT request_hash, candidate_set_id FROM candidate_create_idempotency")) {
    const rows = db.createIdem
      .filter((r) => r.creator_actor_id === p[0] && r.idempotency_key === p[1])
      .map((r) => ({ request_hash: r.request_hash, candidate_set_id: r.candidate_set_id }));
    return { rows, rowCount: rows.length };
  }
  if (text.startsWith("SELECT request_hash, candidate_revision_id FROM candidate_append_idempotency")) {
    const rows = db.appendIdem
      .filter(
        (r) => r.actor_id === p[0] && r.candidate_set_id === p[1] && r.idempotency_key === p[2],
      )
      .map((r) => ({ request_hash: r.request_hash, candidate_revision_id: r.candidate_revision_id }));
    return { rows, rowCount: rows.length };
  }
  if (text.startsWith("SELECT candidate_set_id FROM candidate_set WHERE candidate_set_id = $1 FOR UPDATE")) {
    const rows = db.sets
      .filter((r) => r.candidate_set_id === p[0])
      .map((r) => ({ candidate_set_id: r.candidate_set_id }));
    return { rows, rowCount: rows.length };
  }
  if (text.startsWith("SELECT candidate_set_id, task_id, creator_actor_id")) {
    const rows = db.sets.filter((r) => r.candidate_set_id === p[0]).map((r) => ({ ...r }));
    return { rows, rowCount: rows.length };
  }
  if (
    text.startsWith(
      "SELECT candidate_revision_id, revision_number, parent_revision_id FROM candidate_revision WHERE candidate_set_id",
    )
  ) {
    const rows = db.revisions
      .filter((r) => r.candidate_set_id === p[0])
      .sort((a, b) => a.revision_number - b.revision_number)
      .map((r) => ({
        candidate_revision_id: r.candidate_revision_id,
        revision_number: r.revision_number,
        parent_revision_id: r.parent_revision_id,
      }));
    return { rows, rowCount: rows.length };
  }
  if (
    text.startsWith(
      "SELECT candidate_revision_id, candidate_set_id, revision_number, parent_revision_id, payload FROM candidate_revision WHERE candidate_revision_id",
    )
  ) {
    const rows = db.revisions.filter((r) => r.candidate_revision_id === p[0]).map((r) => ({ ...r }));
    return { rows, rowCount: rows.length };
  }
  if (text.startsWith("SELECT candidate_set_id FROM candidate_set WHERE task_id")) {
    const rows = db.sets
      .filter((r) => r.task_id === p[0])
      .sort((a, b) => (a.candidate_set_id < b.candidate_set_id ? -1 : 1))
      .map((r) => ({ candidate_set_id: r.candidate_set_id }));
    return { rows, rowCount: rows.length };
  }
  if (text.startsWith("INSERT INTO candidate_set")) {
    const [id, task, creator, snap, seq, vis, comp, hint, state] = p as [
      string, string, string, string, number, string, string, string, string,
    ];
    if (db.sets.some((r) => r.candidate_set_id === id)) {
      return empty();
    }
    db.sets.push({
      candidate_set_id: id,
      task_id: task,
      creator_actor_id: creator,
      base_snapshot_id: snap,
      base_board_sequence: seq,
      visibility: vis,
      completeness: comp,
      preview_mode_hint: hint,
      state,
    });
    return { rows: [{ candidate_set_id: id }], rowCount: 1 };
  }
  if (text.startsWith("INSERT INTO candidate_revision")) {
    const [revId, setId, num, parent, payload] = p as [
      string, string, number, string | null, unknown,
    ];
    if (db.revisions.some((r) => r.candidate_revision_id === revId)) {
      return empty();
    }
    if (db.revisions.some((r) => r.candidate_set_id === setId && r.revision_number === num)) {
      return empty();
    }
    db.revisions.push({
      candidate_revision_id: revId,
      candidate_set_id: setId,
      revision_number: num,
      parent_revision_id: parent,
      payload,
    });
    return { rows: [{ candidate_revision_id: revId }], rowCount: 1 };
  }
  if (text.startsWith("INSERT INTO candidate_create_idempotency")) {
    const [creator, key, hash, setId] = p as [string, string, string, string];
    db.createIdem.push({
      creator_actor_id: creator,
      idempotency_key: key,
      request_hash: hash,
      candidate_set_id: setId,
    });
    return { rows: [], rowCount: 1 };
  }
  if (text.startsWith("INSERT INTO candidate_append_idempotency")) {
    const [actor, setId, key, hash, revId] = p as [string, string, string, string, string];
    db.appendIdem.push({
      actor_id: actor,
      candidate_set_id: setId,
      idempotency_key: key,
      request_hash: hash,
      candidate_revision_id: revId,
    });
    return { rows: [], rowCount: 1 };
  }
  if (text.startsWith("UPDATE candidate_set SET state")) {
    const row = db.sets.find((r) => r.candidate_set_id === p[0]);
    if (row !== undefined) row.state = p[1] as string;
    return { rows: [], rowCount: row === undefined ? 0 : 1 };
  }
  if (text.startsWith("UPDATE candidate_set SET visibility")) {
    const row = db.sets.find((r) => r.candidate_set_id === p[0]);
    if (row !== undefined) row.visibility = p[1] as string;
    return { rows: [], rowCount: row === undefined ? 0 : 1 };
  }

  throw new Error(`FakeDb: unhandled query: ${text}`);
}

function snapshotDb(db: FakeDb): FakeDb {
  const copy = new FakeDb();
  copy.sets = structuredClone(db.sets);
  copy.revisions = structuredClone(db.revisions);
  copy.createIdem = structuredClone(db.createIdem);
  copy.appendIdem = structuredClone(db.appendIdem);
  return copy;
}

function restoreDb(target: FakeDb, source: FakeDb): void {
  target.sets = source.sets;
  target.revisions = source.revisions;
  target.createIdem = source.createIdem;
  target.appendIdem = source.appendIdem;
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

function makeStore(): { store: PostgresCandidateStore; db: FakeDb } {
  const db = new FakeDb();
  return { store: new PostgresCandidateStore(createFakeClient(db)), db };
}

async function rejectionCode(action: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await action();
    return undefined;
  } catch (error) {
    assert.ok(error instanceof CandidateStoreRejected);
    return error.rejection.code;
  }
}

test("createCandidateSet persists a private draft set", async () => {
  const { store } = makeStore();
  const set = await store.createCandidateSet(createInput());
  assert.equal(set.state, "draft");
  assert.equal(set.visibility, "private");
  assert.deepEqual(set.revisionIds, []);
  const read = await store.getCandidateSet("set-1", "actor-1");
  assert.equal(read?.id, "set-1");
});

test("createCandidateSet replays the same request and rejects a reused key", async () => {
  const { store } = makeStore();
  const first = await store.createCandidateSet(createInput());
  const replay = await store.createCandidateSet(createInput());
  assert.deepEqual(replay, first);
  const reused = { ...createInput(), id: "set-2", requestHash: "different" };
  assert.equal(await rejectionCode(() => store.createCandidateSet(reused)), "idempotency_key_reused");
});

test("createCandidateSet rejects a duplicate id under a different scope", async () => {
  const { store } = makeStore();
  await store.createCandidateSet(createInput());
  const dup = createInput("set-1", "actor-1", "create-other");
  assert.equal(await rejectionCode(() => store.createCandidateSet(dup)), "candidate_set_exists");
});

test("advisory-lock serialization: second same-scope create observes the replay row", async () => {
  const { store, db } = makeStore();
  const winner = await store.createCandidateSet(createInput());
  assert.equal(db.sets.length, 1);
  assert.equal(db.createIdem.length, 1);
  const loser = await store.createCandidateSet(createInput());
  assert.deepEqual(loser, winner);
  assert.equal(db.sets.length, 1);
});

test("a create id race under a different scope maps to candidate_set_exists", async () => {
  const db = new FakeDb();
  const base = createFakeClient(db);
  let seeded = false;
  const racing: SqlClient = {
    query: base.query,
    async transaction(fn) {
      return base.transaction(async (tx) =>
        fn({
          async query(text, params) {
            if (!seeded && normalize(text).startsWith("INSERT INTO candidate_set")) {
              seeded = true;
              db.sets.push({
                candidate_set_id: params?.[0] as string,
                task_id: "other-task",
                creator_actor_id: "other-actor",
                base_snapshot_id: "other-snapshot",
                base_board_sequence: 1,
                visibility: "private",
                completeness: "complete",
                preview_mode_hint: "overlay",
                state: "draft",
              });
            }
            return tx.query(text, params);
          },
        }),
      );
    },
  };
  const store = new PostgresCandidateStore(racing);
  assert.equal(
    await rejectionCode(() => store.createCandidateSet(createInput())),
    "candidate_set_exists",
  );
});

test("appendCandidateRevision assigns lineage and updates the set", async () => {
  const { store } = makeStore();
  await store.createCandidateSet(createInput());
  const rev1 = await store.appendCandidateRevision(appendInput("revision-1"));
  assert.equal(rev1.revisionNumber, 1);
  assert.equal(rev1.parentRevisionId, undefined);
  const rev2 = await store.appendCandidateRevision(appendInput("revision-2"));
  assert.equal(rev2.revisionNumber, 2);
  assert.equal(rev2.parentRevisionId, "revision-1");
  const set = await store.getCandidateSet("set-1", "actor-1");
  assert.deepEqual(set?.revisionIds, ["revision-1", "revision-2"]);
});

test("appendCandidateRevision replays and rejects reused key", async () => {
  const { store } = makeStore();
  await store.createCandidateSet(createInput());
  const first = await store.appendCandidateRevision(appendInput("revision-1"));
  const replay = await store.appendCandidateRevision(appendInput("revision-1"));
  assert.deepEqual(replay, first);
  const reused = { ...appendInput("revision-1"), requestHash: "different" };
  assert.equal(
    await rejectionCode(() => store.appendCandidateRevision(reused)),
    "idempotency_key_reused",
  );
});

test("append precedence: not found before creator/state", async () => {
  const { store } = makeStore();
  assert.equal(
    await rejectionCode(() => store.appendCandidateRevision(appendInput("revision-1"))),
    "candidate_set_not_found",
  );
});

test("append rejects a non-creator", async () => {
  const { store } = makeStore();
  await store.createCandidateSet(createInput());
  const foreign = appendInput("revision-1", "set-1", "actor-2");
  assert.equal(
    await rejectionCode(() => store.appendCandidateRevision(foreign)),
    "candidate_mutation_forbidden",
  );
});

test("append rejects on a terminal set", async () => {
  const { store } = makeStore();
  await store.createCandidateSet(createInput());
  await store.appendCandidateRevision(appendInput("revision-1"));
  await store.transitionCandidateSet({ candidateSetId: "set-1", actorId: "actor-1", targetState: "ready" });
  await store.transitionCandidateSet({ candidateSetId: "set-1", actorId: "actor-1", targetState: "discarded" });
  assert.equal(
    await rejectionCode(() => store.appendCandidateRevision(appendInput("revision-2"))),
    "candidate_set_terminal",
  );
});

test("append rejects a duplicate revision id", async () => {
  const { store } = makeStore();
  await store.createCandidateSet(createInput());
  await store.appendCandidateRevision(appendInput("revision-1"));
  const dup = appendInput("revision-1", "set-1", "actor-1", "append-dup");
  assert.equal(
    await rejectionCode(() => store.appendCandidateRevision(dup)),
    "candidate_revision_exists",
  );
});

test("a cross-set revision id race maps to candidate_revision_exists", async () => {
  const db = new FakeDb();
  const base = createFakeClient(db);
  const setup = new PostgresCandidateStore(base);
  await setup.createCandidateSet(createInput());
  let seeded = false;
  const racing: SqlClient = {
    query: base.query,
    async transaction(fn) {
      return base.transaction(async (tx) =>
        fn({
          async query(text, params) {
            if (!seeded && normalize(text).startsWith("INSERT INTO candidate_revision")) {
              seeded = true;
              db.revisions.push({
                candidate_revision_id: params?.[0] as string,
                candidate_set_id: "other-set",
                revision_number: 1,
                parent_revision_id: null,
                payload: params?.[4],
              });
            }
            return tx.query(text, params);
          },
        }),
      );
    },
  };
  const store = new PostgresCandidateStore(racing);
  assert.equal(
    await rejectionCode(() => store.appendCandidateRevision(appendInput("revision-1"))),
    "candidate_revision_exists",
  );
});

test("transition enforces the state machine and ready requires a revision", async () => {
  const { store } = makeStore();
  await store.createCandidateSet(createInput());
  assert.equal(
    await rejectionCode(() =>
      store.transitionCandidateSet({ candidateSetId: "set-1", actorId: "actor-1", targetState: "ready" }),
    ),
    "invalid_state_transition",
  );
  await store.appendCandidateRevision(appendInput("revision-1"));
  const ready = await store.transitionCandidateSet({
    candidateSetId: "set-1",
    actorId: "actor-1",
    targetState: "ready",
  });
  assert.equal(ready.state, "ready");
  assert.equal(
    await rejectionCode(() =>
      store.transitionCandidateSet({ candidateSetId: "set-1", actorId: "actor-1", targetState: "ready" }),
    ),
    "invalid_state_transition",
  );
});

test("share is idempotent and grants visibility to other actors", async () => {
  const { store } = makeStore();
  await store.createCandidateSet(createInput());
  assert.equal(await rejectionCode(() => store.getCandidateSet("set-1", "actor-2")), "candidate_not_visible");
  const shared = await store.shareCandidateSet({ candidateSetId: "set-1", actorId: "actor-1" });
  assert.equal(shared.visibility, "shared");
  const again = await store.shareCandidateSet({ candidateSetId: "set-1", actorId: "actor-1" });
  assert.equal(again.visibility, "shared");
  const read = await store.getCandidateSet("set-1", "actor-2");
  assert.equal(read?.id, "set-1");
});

test("listCandidateSetsForTask filters private sets and sorts by id", async () => {
  const { store } = makeStore();
  await store.createCandidateSet(createInput("set-b", "actor-1"));
  await store.createCandidateSet(createInput("set-a", "actor-2"));
  await store.shareCandidateSet({ candidateSetId: "set-a", actorId: "actor-2" });
  const visible = await store.listCandidateSetsForTask("task-1", "actor-1");
  assert.deepEqual(visible.map((s) => s.id), ["set-a", "set-b"]);
});

test("listCandidateRevisions returns revisions in order for a visible set", async () => {
  const { store } = makeStore();
  await store.createCandidateSet(createInput());
  await store.appendCandidateRevision(appendInput("revision-1"));
  await store.appendCandidateRevision(appendInput("revision-2"));
  const revs = await store.listCandidateRevisions("set-1", "actor-1");
  assert.deepEqual(revs.map((r) => r.id), ["revision-1", "revision-2"]);
});

test("getCandidateRevision enforces set visibility", async () => {
  const { store } = makeStore();
  await store.createCandidateSet(createInput());
  await store.appendCandidateRevision(appendInput("revision-1"));
  assert.equal(
    await rejectionCode(() => store.getCandidateRevision("revision-1", "actor-2")),
    "candidate_not_visible",
  );
  assert.equal(await store.getCandidateRevision("missing", "actor-1"), undefined);
});

test("read paths defensively clone; caller mutation does not leak", async () => {
  const { store } = makeStore();
  await store.createCandidateSet(createInput());
  const set = await store.getCandidateSet("set-1", "actor-1");
  assert.ok(set);
  set.revisionIds.push("forged");
  const reread = await store.getCandidateSet("set-1", "actor-1");
  assert.deepEqual(reread?.revisionIds, []);
});

test("corrupt set enum is an operational codec error", async () => {
  const { store, db } = makeStore();
  await store.createCandidateSet(createInput());
  const setRow = db.sets[0];
  assert.ok(setRow);
  setRow.completeness = "bogus";
  await assert.rejects(
    () => store.getCandidateSet("set-1", "actor-1"),
    (error: unknown) => error instanceof PostgresCodecError,
  );
});

test("corrupt revision payload column mismatch is an operational codec error", async () => {
  const { store, db } = makeStore();
  await store.createCandidateSet(createInput());
  await store.appendCandidateRevision(appendInput("revision-1"));
  const revRow = db.revisions[0];
  assert.ok(revRow);
  revRow.revision_number = 99;
  await assert.rejects(
    () => store.getCandidateRevision("revision-1", "actor-1"),
    (error: unknown) => error instanceof PostgresCodecError,
  );
});

test("corrupt revision lineage is an operational codec error", async () => {
  const { store, db } = makeStore();
  await store.createCandidateSet(createInput());
  await store.appendCandidateRevision(appendInput("revision-1"));
  await store.appendCandidateRevision(appendInput("revision-2"));
  const second = db.revisions[1];
  assert.ok(second);
  second.revision_number = 3;
  await assert.rejects(
    () => store.getCandidateSet("set-1", "actor-1"),
    (error: unknown) => error instanceof PostgresCodecError,
  );
});

test("corrupt idempotency references are operational codec errors", async () => {
  const { store, db } = makeStore();
  await store.createCandidateSet(createInput());
  db.sets.length = 0;
  await assert.rejects(
    () => store.createCandidateSet(createInput()),
    (error: unknown) => error instanceof PostgresCodecError,
  );
});
