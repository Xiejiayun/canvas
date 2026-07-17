import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  ApplyResult,
  CandidateApplyAtomicDeps,
  ConflictClassifier,
} from "@societas/candidate-apply";
import { CandidateApplyRejected } from "@societas/candidate-apply";
import type { Pool } from "pg";

import {
  createPgSqlClient,
  PostgresCandidateApplyFacade,
  PostgresCandidateStore,
  type SqlClient,
  type SqlExecutor,
  type SqlResult,
} from "../src/index.js";
import { boardDocument, UTC_TIMESTAMP } from "./fixtures.js";
import { type PostgresContractHarness, waitForCondition } from "./harness.js";

const ACCEPTED_AT = UTC_TIMESTAMP;
const BOARD_ID = "board-1";
const BASE_SNAPSHOT_ID = "snapshot-board-1-0";

function noConflictClassifier(): ConflictClassifier {
  return { classify: () => null };
}

function conflictClassifier(): ConflictClassifier {
  return {
    classify: () => ({
      conflicts: [{ kind: "base_sequence_drift", operationId: "op-1", detail: {} }],
    }),
  };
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
      outboxSequence: 1,
      correlationId: "correlation-1",
    },
  };
}

function applyInput(
  candidateSetId = "set-1",
  idempotencyKey = "apply-1",
  requestHash = "hash-apply-1",
  actorId = "agent-1",
): Record<string, unknown> {
  return { candidateSetId, actorId, idempotencyKey, requestHash, expectedBaseBoardSequence: 0 };
}

function rejectionCode(error: unknown): string | undefined {
  return error instanceof CandidateApplyRejected ? error.rejection.code : undefined;
}

async function rejectionOf(action: () => Promise<unknown>): Promise<unknown> {
  try {
    await action();
    return undefined;
  } catch (error) {
    return error;
  }
}

async function seedBoardSnapshot(
  client: SqlClient,
  boardId = BOARD_ID,
  snapshotId = BASE_SNAPSHOT_ID,
): Promise<void> {
  await client.transaction(async (tx) => {
    await tx.query(
      `INSERT INTO board_snapshot
         (snapshot_id, board_id, board_sequence, document, content_hash, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        snapshotId,
        boardId,
        0,
        { ...boardDocument(0, boardId), id: boardId },
        `hash-${boardId}-0`,
        ACCEPTED_AT,
      ],
    );
    await tx.query(
      "INSERT INTO board_head (board_id, current_sequence) VALUES ($1, $2)",
      [boardId, 0],
    );
  });
}

async function seedReadySet(
  client: SqlClient,
  candidateSetId = "set-1",
  baseSnapshotId = BASE_SNAPSHOT_ID,
  actorId = "agent-1",
): Promise<void> {
  const store = new PostgresCandidateStore(client);
  await store.createCandidateSet({
    id: candidateSetId,
    taskId: "task-1",
    creatorActorId: actorId,
    baseSnapshotId,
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
    revision: {
      id: `revision-${candidateSetId}`,
      proposedOperations: [],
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
    },
  });
  await store.transitionCandidateSet({ candidateSetId, actorId, targetState: "ready" });
}

interface BoardCounts {
  snapshots: number;
  transactions: number;
  idempotency: number;
  outbox: number;
  applyIdem: number;
  head: number | null;
  setState: string | undefined;
}

async function boardCounts(
  pool: Pool,
  boardId = BOARD_ID,
  candidateSetId = "set-1",
): Promise<BoardCounts> {
  const result = await pool.query(
    `SELECT
       (SELECT COUNT(*)::int FROM board_snapshot WHERE board_id = $1) AS snapshots,
       (SELECT COUNT(*)::int FROM board_transaction WHERE board_id = $1) AS transactions,
       (SELECT COUNT(*)::int FROM idempotency_record WHERE board_id = $1) AS idempotency,
       (SELECT COUNT(*)::int FROM outbox_event WHERE board_id = $1) AS outbox,
       (SELECT COUNT(*)::int FROM candidate_apply_idempotency WHERE candidate_set_id = $2) AS apply_idem,
       (SELECT current_sequence::int FROM board_head WHERE board_id = $1) AS head,
       (SELECT state FROM candidate_set WHERE candidate_set_id = $2) AS set_state`,
    [boardId, candidateSetId],
  );
  const row = result.rows[0] as Record<string, unknown>;
  return {
    snapshots: row["snapshots"] as number,
    transactions: row["transactions"] as number,
    idempotency: row["idempotency"] as number,
    outbox: row["outbox"] as number,
    applyIdem: row["apply_idem"] as number,
    head: (row["head"] as number | null) ?? null,
    setState: row["set_state"] as string | undefined,
  };
}

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

interface FailurePlan {
  prefix: string;
  occurrence: number;
  error: Error;
}

function failOnStatementClient(pool: Pool, plan: FailurePlan): SqlClient {
  const real = createPgSqlClient(pool);
  return {
    query: real.query.bind(real),
    async transaction(fn) {
      let seen = 0;
      return real.transaction(async (tx) => {
        const wrapped: SqlExecutor = {
          async query(text, params): Promise<SqlResult> {
            if (normalize(text).startsWith(plan.prefix)) {
              seen += 1;
              if (seen === plan.occurrence) {
                throw plan.error;
              }
            }
            return tx.query(text, params);
          },
        };
        return fn(wrapped);
      });
    },
  };
}

class Gate {
  #arrivedRelease!: () => void;
  #proceedRelease!: () => void;
  readonly arrived: Promise<void>;
  readonly #proceed: Promise<void>;

  constructor() {
    this.arrived = new Promise<void>((resolve) => {
      this.#arrivedRelease = resolve;
    });
    this.#proceed = new Promise<void>((resolve) => {
      this.#proceedRelease = resolve;
    });
  }

  markArrived(): Promise<void> {
    this.#arrivedRelease();
    return this.#proceed;
  }

  release(): void {
    this.#proceedRelease();
  }
}

interface PausePlan {
  prefix: string;
  occurrence: number;
  gate: Gate;
}

function pauseAfterStatementClient(pool: Pool, plan: PausePlan): SqlClient {
  const real = createPgSqlClient(pool);
  return {
    query: real.query.bind(real),
    async transaction(fn) {
      let seen = 0;
      return real.transaction(async (tx) => {
        const wrapped: SqlExecutor = {
          async query(text, params): Promise<SqlResult> {
            const result = await tx.query(text, params);
            if (normalize(text).startsWith(plan.prefix)) {
              seen += 1;
              if (seen === plan.occurrence) {
                await plan.gate.markArrived();
              }
            }
            return result;
          },
        };
        return fn(wrapped);
      });
    },
  };
}

async function ungrantedAdvisoryLockCount(pool: Pool): Promise<number> {
  const result = await pool.query(
    "SELECT COUNT(*)::int AS count FROM pg_locks WHERE locktype = 'advisory' AND NOT granted",
  );
  return (result.rows[0] as { count: number }).count;
}

export function registerCandidateApplyContracts(harness: PostgresContractHarness): void {
  test("[CA01] candidate apply commits the board, transitions the set, and durably records the result", async () => {
    await harness.withDatabase(async ({ client, pool }) => {
      await seedBoardSnapshot(client);
      await seedReadySet(client);
      const facade = new PostgresCandidateApplyFacade(client, noConflictClassifier());

      const result = await facade.applyCandidateSet(applyInput(), deps());

      assert.equal(result.status, "applied");
      const counts = await boardCounts(pool);
      assert.equal(counts.transactions, 1);
      assert.equal(counts.snapshots, 2);
      assert.equal(counts.outbox, 1);
      assert.equal(counts.applyIdem, 1);
      assert.equal(counts.head, 1);
      assert.equal(counts.setState, "applied");
    });
  });

  test("[CA02] a post-board-write failure before the candidate transition rolls back the whole apply unit of work", async () => {
    await harness.withDatabase(async ({ client, createPool }) => {
      await seedBoardSnapshot(client);
      await seedReadySet(client);
      const pool = createPool(4);
      try {
        const baseline = await boardCounts(pool);
        assert.equal(baseline.transactions, 0);
        assert.equal(baseline.snapshots, 1);
        assert.equal(baseline.applyIdem, 0);
        assert.equal(baseline.setState, "ready");

        const injected = new Error("injected candidate-transition failure");
        const failing = failOnStatementClient(pool, {
          prefix: "UPDATE candidate_set SET state",
          occurrence: 1,
          error: injected,
        });
        const facade = new PostgresCandidateApplyFacade(failing, noConflictClassifier());

        const error = await rejectionOf(() => facade.applyCandidateSet(applyInput(), deps()));
        assert.equal(error, injected);

        const after = await boardCounts(pool);
        assert.equal(after.transactions, baseline.transactions);
        assert.equal(after.snapshots, baseline.snapshots);
        assert.equal(after.idempotency, baseline.idempotency);
        assert.equal(after.outbox, baseline.outbox);
        assert.equal(after.applyIdem, baseline.applyIdem);
        assert.equal(after.head, baseline.head);
        assert.equal(after.setState, "ready");
      } finally {
        await pool.end();
      }
    });
  });

  test("[CA03] an apply-idempotency insert failure rolls back the committed board write", async () => {
    await harness.withDatabase(async ({ client, createPool }) => {
      await seedBoardSnapshot(client);
      await seedReadySet(client);
      const pool = createPool(4);
      try {
        const baseline = await boardCounts(pool);
        assert.equal(baseline.transactions, 0);
        assert.equal(baseline.setState, "ready");

        const injected = new Error("injected apply-idempotency failure");
        const failing = failOnStatementClient(pool, {
          prefix: "INSERT INTO candidate_apply_idempotency",
          occurrence: 1,
          error: injected,
        });
        const facade = new PostgresCandidateApplyFacade(failing, noConflictClassifier());

        const error = await rejectionOf(() => facade.applyCandidateSet(applyInput(), deps()));
        assert.equal(error, injected);

        const after = await boardCounts(pool);
        assert.equal(after.transactions, baseline.transactions);
        assert.equal(after.snapshots, baseline.snapshots);
        assert.equal(after.idempotency, baseline.idempotency);
        assert.equal(after.outbox, baseline.outbox);
        assert.equal(after.applyIdem, baseline.applyIdem);
        assert.equal(after.head, baseline.head);
        assert.equal(after.setState, "ready");
      } finally {
        await pool.end();
      }
    });
  });

  test("[CA04] a durable applied result replays across a fresh connection pool", async () => {
    await harness.withDatabase(async ({ createPool }) => {
      const seedPool = createPool(2);
      try {
        const seedClient = createPgSqlClient(seedPool);
        await seedBoardSnapshot(seedClient);
        await seedReadySet(seedClient);
      } finally {
        await seedPool.end();
      }

      const poolA = createPool(4);
      let first: ApplyResult;
      try {
        const facadeA = new PostgresCandidateApplyFacade(createPgSqlClient(poolA), noConflictClassifier());
        first = await facadeA.applyCandidateSet(applyInput(), deps());
        assert.equal(first.status, "applied");
      } finally {
        await poolA.end();
      }

      const poolB = createPool(4);
      try {
        const facadeB = new PostgresCandidateApplyFacade(createPgSqlClient(poolB), noConflictClassifier());
        const replay = await facadeB.applyCandidateSet(applyInput(), deps());
        assert.deepEqual(replay, first);
        const counts = await boardCounts(poolB);
        assert.equal(counts.transactions, 1);
        assert.equal(counts.applyIdem, 1);
      } finally {
        await poolB.end();
      }
    });
  });

  test("[CA05] two concurrent same-key applies across separate pools serialize on the candidate lock and the second returns the identical durable replay", async () => {
    await harness.withDatabase(async ({ client, createPool }) => {
      for (let iteration = 0; iteration < 10; iteration += 1) {
        const setId = `set_apply_${iteration}`;
        const boardId = `board_apply_${iteration}`;
        const snapshotId = `snapshot-${boardId}-0`;
        await seedBoardSnapshot(client, boardId, snapshotId);
        await seedReadySet(client, setId, snapshotId);
      }

      const poolA = createPool(4);
      const poolB = createPool(4);
      const monitorPool = createPool(2);
      try {
        for (let iteration = 0; iteration < 10; iteration += 1) {
          const setId = `set_apply_${iteration}`;
          const boardId = `board_apply_${iteration}`;
          const localDeps = depsFor(boardId, iteration);

          const gate = new Gate();
          const pausingA = pauseAfterStatementClient(poolA, {
            prefix: "SELECT pg_advisory_xact_lock",
            occurrence: 1,
            gate,
          });
          const firstFacade = new PostgresCandidateApplyFacade(pausingA, noConflictClassifier());
          const secondFacade = new PostgresCandidateApplyFacade(
            createPgSqlClient(poolB),
            noConflictClassifier(),
          );

          const first = firstFacade.applyCandidateSet(applyInputFor(setId, "apply-1"), localDeps);
          await gate.arrived;

          const second = secondFacade.applyCandidateSet(applyInputFor(setId, "apply-1"), localDeps);
          await waitForCondition(
            async () => (await ungrantedAdvisoryLockCount(monitorPool)) >= 1,
            async () => `no ungranted advisory lock for iteration ${iteration}`,
          );

          gate.release();

          const firstResult = await first;
          assert.equal(firstResult.status, "applied");
          const secondResult = await second;
          assert.deepEqual(
            secondResult,
            firstResult,
            `iteration ${iteration}: same-key replay must converge`,
          );

          const counts = await boardCounts(monitorPool, boardId, setId);
          assert.equal(counts.transactions, 1);
          assert.equal(counts.applyIdem, 1);
          assert.equal(counts.setState, "applied");
        }
      } finally {
        await monitorPool.end();
        await poolB.end();
        await poolA.end();
      }
    });
  });

  test("[CA06] applying a candidate whose base snapshot belongs to another board rejects with no writes", async () => {
    await harness.withDatabase(async ({ client, pool }) => {
      await seedBoardSnapshot(client);
      await seedReadySet(client);
      await client.transaction(async (tx) => {
        await tx.query(
          `INSERT INTO board_snapshot
             (snapshot_id, board_id, board_sequence, document, content_hash, created_at)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            "snapshot-board-2-0",
            "board-2",
            0,
            { ...boardDocument(0), id: "board-2" },
            "hash-board-2-0",
            ACCEPTED_AT,
          ],
        );
        await tx.query(
          "UPDATE candidate_set SET base_snapshot_id = $2 WHERE candidate_set_id = $1",
          ["set-1", "snapshot-board-2-0"],
        );
      });
      const baseline = await boardCounts(pool);
      const facade = new PostgresCandidateApplyFacade(client, noConflictClassifier());

      const error = await rejectionOf(() => facade.applyCandidateSet(applyInput(), deps()));
      assert.equal(rejectionCode(error), "candidate_base_mismatch");
      const after = await boardCounts(pool);
      assert.equal(after.snapshots, baseline.snapshots);
      assert.equal(after.transactions, baseline.transactions);
      assert.equal(after.idempotency, baseline.idempotency);
      assert.equal(after.outbox, baseline.outbox);
      assert.equal(after.applyIdem, baseline.applyIdem);
      assert.equal(after.head, baseline.head);
      assert.equal(after.setState, "ready");
    });
  });

  test("[CA07] a preflight conflict durably records the conflict and writes no board transaction", async () => {
    await harness.withDatabase(async ({ client, pool }) => {
      await seedBoardSnapshot(client);
      await seedReadySet(client);
      const facade = new PostgresCandidateApplyFacade(client, conflictClassifier());

      const result = await facade.applyCandidateSet(applyInput(), deps());
      assert.equal(result.status, "conflict");
      const counts = await boardCounts(pool);
      assert.equal(counts.transactions, 0);
      assert.equal(counts.applyIdem, 1);
      assert.equal(counts.setState, "ready");

      const replay = await facade.applyCandidateSet(applyInput(), deps());
      assert.deepEqual(replay, result);
      assert.equal((await boardCounts(pool)).applyIdem, 1);
    });
  });

  test("[CA08] two concurrent distinct-key applies across separate pools yield exactly one applied and one not-ready with a single board write", async () => {
    await harness.withDatabase(async ({ createPool }) => {
      const seedPool = createPool(2);
      try {
        const seedClient = createPgSqlClient(seedPool);
        await seedBoardSnapshot(seedClient);
        await seedReadySet(seedClient);
      } finally {
        await seedPool.end();
      }

      const poolA = createPool(4);
      const poolB = createPool(4);
      const monitorPool = createPool(2);
      try {
        const gate = new Gate();
        const pausingA = pauseAfterStatementClient(poolA, {
          prefix: "SELECT pg_advisory_xact_lock",
          occurrence: 1,
          gate,
        });
        const facadeA = new PostgresCandidateApplyFacade(pausingA, noConflictClassifier());
        const facadeB = new PostgresCandidateApplyFacade(
          createPgSqlClient(poolB),
          noConflictClassifier(),
        );

        const applyA = facadeA.applyCandidateSet(applyInputFor("set-1", "apply-a"), deps());
        await gate.arrived;

        const applyB = facadeB.applyCandidateSet(applyInputFor("set-1", "apply-b"), deps());
        await waitForCondition(
          async () => (await ungrantedAdvisoryLockCount(monitorPool)) >= 1,
          async () => "poolB did not form an ungranted advisory lock on the shared candidate",
        );

        gate.release();

        const resultA = await applyA;
        assert.equal(resultA.status, "applied");
        const errorB = await rejectionOf(() => applyB);
        assert.equal(rejectionCode(errorB), "candidate_set_not_ready");

        const counts = await boardCounts(monitorPool);
        assert.equal(counts.transactions, 1);
        assert.equal(counts.applyIdem, 1);
        assert.equal(counts.setState, "applied");
      } finally {
        await monitorPool.end();
        await poolB.end();
        await poolA.end();
      }
    });
  });
}

function depsFor(boardId: string, iteration: number): CandidateApplyAtomicDeps {
  return {
    boardId,
    commandId: `command-${iteration}`,
    clientTimestamp: ACCEPTED_AT,
    boardContext: {
      tenantId: "tenant-1",
      actor: { actorId: "agent-1", actorType: "agent" },
      transactionId: `transaction-${boardId}-1`,
      acceptedAt: ACCEPTED_AT,
      snapshotId: `snapshot-${boardId}-1`,
      outboxEventId: `event-${boardId}-1`,
      outboxSequence: iteration + 1,
      correlationId: `correlation-${boardId}`,
    },
  };
}

function applyInputFor(candidateSetId: string, key: string): Record<string, unknown> {
  return {
    candidateSetId,
    actorId: "agent-1",
    idempotencyKey: key,
    requestHash: `hash-${key}`,
    expectedBaseBoardSequence: 0,
  };
}
