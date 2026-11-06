import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import type { AgentAttempt, CandidateRevision, CandidateSet } from "@societas/agent-contracts";
import {
  AgentLifecycleRejected,
  type ClaimInput,
  type CompleteInput,
  type FailInput,
} from "@societas/agent-lifecycle";
import { CandidateStoreRejected } from "@societas/candidate-store";

import {
  createPgSqlClient,
  migratePostgresPersistence,
  PostgresAgentLifecycleFacade,
  PostgresCandidateStore,
  PostgresMigrationError,
  type SqlClient,
} from "../src/index.js";
import { agentAttempt, candidateRevisionDraft, createQueuedTaskInput } from "./fixtures.js";
import { Barrier, sqlState, waitForCondition, type PostgresContractHarness } from "./harness.js";

async function counts(pool: { query(text: string): Promise<{ rows: Record<string, unknown>[] }> }) {
  const result = await pool.query(
    `SELECT
       (SELECT COUNT(*)::int FROM agent_task) AS tasks,
       (SELECT COUNT(*)::int FROM agent_attempt) AS attempts,
       (SELECT COUNT(*)::int FROM idempotency_record WHERE operation = 'agent-task-create') AS idempotency,
       (SELECT COUNT(*)::int FROM outbox_event WHERE event_type = 'agent.task.queued.v1') AS outbox,
       (SELECT last_sequence::int FROM outbox_sequence_state WHERE singleton = TRUE) AS sequence`,
  );
  return result.rows[0];
}

function lifecycleCode(error: unknown): string | undefined {
  return error instanceof AgentLifecycleRejected ? error.rejection.code : undefined;
}

function candidateCode(error: unknown): string | undefined {
  return error instanceof CandidateStoreRejected ? error.rejection.code : undefined;
}

function claimInput(suffix: string, now = "2026-07-16T00:01:00.000Z"): ClaimInput {
  return {
    owner: `worker-${suffix}`,
    now,
    leaseToken: `lease-${suffix}`,
    leaseUntil: "2026-07-16T00:02:00.000Z",
  };
}

function completeInput(
  leaseToken: string,
  leaseVersion: number,
  suffix: string,
  completeness: "complete" | "partial" = "complete",
): CompleteInput {
  return {
    leaseToken,
    leaseVersion,
    now: "2026-07-16T00:01:30.000Z",
    outputManifestHash: `manifest-${suffix}`,
    finalRequestHash: `final-${suffix}`,
    completeness,
  };
}

function failInput(
  leaseToken: string,
  leaseVersion: number,
  kind: "failed" | "timed_out" | "cancelled",
): FailInput {
  return {
    leaseToken,
    leaseVersion,
    now: "2026-07-16T00:01:30.000Z",
    outcome: {
      kind,
      reason: kind === "failed" ? "provider_error" : kind,
      detail: { source: "contract" },
    },
  };
}

function generatedCandidates(
  taskId: string,
  attemptId: string,
  suffix: string,
  visibility: "private" | "shared" = "private",
  completeness: "complete" | "partial" = "complete",
): { candidateSet: CandidateSet; revisions: CandidateRevision[] } {
  const candidateSetId = `set-${suffix}`;
  const revisionId = `revision-${suffix}`;
  const draft = candidateRevisionDraft(revisionId, taskId);
  const revision: CandidateRevision = {
    ...draft,
    candidateSetId,
    revisionNumber: 1,
    provenance: { ...draft.provenance, attemptId },
  };
  return {
    candidateSet: {
      id: candidateSetId,
      taskId,
      baseSnapshotId: `snapshot-${suffix}`,
      baseBoardSequence: 0,
      visibility,
      completeness,
      previewModeHint: "overlay",
      state: "ready",
      revisionIds: [revisionId],
    },
    revisions: [revision],
  };
}

function lifecycleEvent(
  eventType: "agent.task.queued.v1" | "agent.attempt.terminal.v1",
  taskId: string,
  attemptId: string,
  leaseVersion: number,
  status: "queued" | "cancelled",
  createdAt: string,
) {
  return {
    eventId: `${eventType}:${attemptId}:${leaseVersion}`,
    eventType,
    tenantId: "tenant-1",
    projectId: "project-1",
    boardId: "board-1",
    actorId: "actor-1",
    correlationId: taskId,
    causationId: attemptId,
    payload: { taskId, attemptId, status, leaseVersion },
    createdAt,
  };
}

function retryAttempt(taskId: string, attemptNumber: number, suffix: string): AgentAttempt {
  return {
    ...agentAttempt(taskId, `attempt-${suffix}`),
    attemptNumber,
  };
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => `${JSON.stringify(key)}:${stableJson(child)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function completionDigest(finalRequestHash: string, generated: unknown): string {
  return createHash("sha256")
    .update(stableJson({ finalRequestHash, generated }))
    .digest("hex");
}

async function lifecycleWriteCounts(
  pool: { query(text: string): Promise<{ rows: Record<string, unknown>[] }> },
) {
  const result = await pool.query(
    `SELECT
       (SELECT COUNT(*)::int FROM candidate_set) AS candidate_sets,
       (SELECT COUNT(*)::int FROM candidate_revision) AS revisions,
       (SELECT COUNT(*)::int FROM candidate_create_idempotency) AS create_idempotency,
       (SELECT COUNT(*)::int FROM candidate_append_idempotency) AS append_idempotency,
       (SELECT COUNT(*)::int FROM idempotency_record
        WHERE operation = 'agent-task-complete') AS completion_idempotency,
       (SELECT COUNT(*)::int FROM outbox_event) AS outbox,
       (SELECT last_sequence::int FROM outbox_sequence_state WHERE singleton = TRUE) AS sequence`,
  );
  return result.rows[0];
}

export function registerAgentLifecycleContracts(harness: PostgresContractHarness): void {
  test("[AL01] atomic create persists a coherent queued task and exact replay is write-free", async () => {
    await harness.withDatabase(async ({ lifecycleFacade, pool }) => {
      const input = createQueuedTaskInput("task-al01");
      const first = await lifecycleFacade.createQueuedTask(input);
      assert.equal(first.task.task.status, "queued");
      assert.equal(first.task.version, 2);
      assert.equal(first.task.currentAttemptNumber, 1);
      assert.equal(first.attempt.attempt.status, "queued");
      assert.equal(first.attempt.leaseVersion, 0);
      assert.equal(first.task.queuedAt, first.attempt.queuedAt);
      assert.deepEqual(await lifecycleFacade.getCurrentTaskAttempt("task-al01"), first);
      const before = await counts(pool);
      const replayInput = structuredClone(input);
      replayInput.outboxEvent.eventId = "event-task-al01-retry";
      const replay = await lifecycleFacade.createQueuedTask(replayInput);
      assert.deepEqual(replay, first);
      assert.deepEqual(await counts(pool), before);
      const changed = structuredClone(input);
      changed.requestHash = "changed-request";
      await assert.rejects(
        lifecycleFacade.createQueuedTask(changed),
        (error: unknown) => lifecycleCode(error) === "idempotency_conflict",
      );
      assert.deepEqual(await counts(pool), before);
    });
  });

  test("[AL02] concurrent same-key create converges to one task and one atomic lifecycle-plus-presence pair", async () => {
    await harness.withDatabase(async ({ createPool, pool }) => {
      const secondPool = createPool(2);
      try {
        const firstFacade = new PostgresAgentLifecycleFacade(createPgSqlClient(pool));
        const secondFacade = new PostgresAgentLifecycleFacade(createPgSqlClient(secondPool));
        const firstInput = createQueuedTaskInput("task-al02");
        const secondInput = structuredClone(firstInput);
        secondInput.outboxEvent.eventId = "event-task-al02-second";
        const barrier = new Barrier(2);
        const run = async (facade: PostgresAgentLifecycleFacade, input: typeof firstInput) => {
          await barrier.wait();
          return facade.createQueuedTask(input);
        };
        const [left, right] = await Promise.all([
          run(firstFacade, firstInput),
          run(secondFacade, secondInput),
        ]);
        assert.deepEqual(left, right);
        assert.deepEqual(await counts(pool), {
          tasks: 1,
          attempts: 1,
          idempotency: 1,
          outbox: 1,
          sequence: 2,
        });
      } finally {
        await secondPool.end();
      }
    });
  });

  test("[AL02B] current task reads cannot tear across a concurrent worker claim", async () => {
    await harness.withDatabase(async ({ createPool, pool }) => {
      const readerPool = createPool(1);
      const workerPool = createPool(1);
      let releaseRead: (() => void) | undefined;
      try {
        const seed = new PostgresAgentLifecycleFacade(createPgSqlClient(pool));
        await seed.createQueuedTask(createQueuedTaskInput("task-al02b"));
        const baseReader = createPgSqlClient(readerPool);
        let taskRowRead!: () => void;
        const release = new Promise<void>((resolve) => { releaseRead = resolve; });
        const observed = new Promise<void>((resolve) => { taskRowRead = resolve; });
        let paused = false;
        const intercept = async (
          query: (text: string, params?: readonly unknown[]) => Promise<{ rows: Record<string, unknown>[]; rowCount: number }>,
          text: string,
          params?: readonly unknown[],
        ) => {
          const result = await query(text, params);
          if (!paused && /FROM agent_task WHERE task_id = \$1/u.test(text)) {
            paused = true;
            taskRowRead();
            await release;
          }
          return result;
        };
        const readerClient: SqlClient = {
          query: (text, params) => intercept(baseReader.query.bind(baseReader), text, params),
          transaction: (fn) => baseReader.transaction((tx) => fn({
            query: (text, params) => intercept(tx.query.bind(tx), text, params),
          })),
        };
        const reader = new PostgresAgentLifecycleFacade(readerClient);
        const worker = new PostgresAgentLifecycleFacade(createPgSqlClient(workerPool));
        const currentPromise = reader.getCurrentTaskAttempt("task-al02b");
        await observed;

        assert.deepEqual(await worker.claimOrReclaim(claimInput("al02b-skipped")), { claimed: false });
        releaseRead!();
        const current = await currentPromise;
        assert.equal(current?.task.task.status, "queued");
        assert.equal(current?.attempt.attempt.status, "queued");

        const claimed = await worker.claimOrReclaim(claimInput("al02b-claimed"));
        assert.equal(claimed.claimed, true);
        if (claimed.claimed) {
          assert.equal(claimed.taskAttempt.task.task.status, "running");
          assert.equal(claimed.taskAttempt.attempt.attempt.status, "running");
        }
      } finally {
        releaseRead?.();
        await readerPool.end();
        await workerPool.end();
      }
    });
  });

  test("[AL03] failure after every create write rolls back rows and the outbox counter", async () => {
    const failures = [
      /^\s*INSERT INTO agent_task/u,
      /^\s*INSERT INTO agent_attempt/u,
      /^\s*INSERT INTO idempotency_record/u,
      /^\s*UPDATE outbox_sequence_state/u,
      /^\s*INSERT INTO outbox_event/u,
    ];
    for (const [index, pattern] of failures.entries()) {
      await harness.withDatabase(async ({ client, pool }) => {
        const faultClient: SqlClient = {
          query: client.query.bind(client),
          transaction: (fn) => client.transaction((tx) => fn({
            async query(text, params) {
              const result = await tx.query(text, params);
              if (pattern.test(text)) throw new Error(`injected lifecycle failure ${index}`);
              return result;
            },
          })),
        };
        await assert.rejects(
          new PostgresAgentLifecycleFacade(faultClient).createQueuedTask(
            createQueuedTaskInput(`task-al03-${index}`),
          ),
          new RegExp(`injected lifecycle failure ${index}`, "u"),
        );
        assert.deepEqual(await counts(pool), {
          tasks: 0,
          attempts: 0,
          idempotency: 0,
          outbox: 0,
          sequence: 0,
        });
      });
    }
  });

  test("[AL04] reads reject status projection and cross-row queuedAt corruption", async () => {
    await harness.withDatabase(async ({ lifecycleFacade, pool }) => {
      await lifecycleFacade.createQueuedTask(createQueuedTaskInput("task-al04"));
      await assert.rejects(
        pool.query("UPDATE agent_task SET status = 'running' WHERE task_id = 'task-al04'"),
        (error: unknown) => sqlState(error) === "23514",
      );
      await pool.query(
        "UPDATE agent_attempt SET queued_at = queued_at + interval '1 second' WHERE task_id = 'task-al04'",
      );
      await assert.rejects(
        lifecycleFacade.getCurrentTaskAttempt("task-al04"),
        (error: unknown) => lifecycleCode(error) === "corrupt_record",
      );
    });
  });

  test("[AL05] candidate task FK rejects orphans", async () => {
    await harness.withDatabase(async ({ pool }) => {
      await assert.rejects(
        pool.query(
          `INSERT INTO candidate_set
             (candidate_set_id, task_id, creator_actor_id, base_snapshot_id,
              base_board_sequence, visibility, completeness, preview_mode_hint, state)
           VALUES ('orphan-set', 'missing-task', 'actor-1', 'snapshot-1', 0,
                   'private', 'complete', 'overlay', 'draft')`,
        ),
        (error: unknown) => sqlState(error) === "23503",
      );
    });
  });

  test("[AL06] v6 orphan preflight aborts the whole migration without synthetic history", async () => {
    await harness.withDatabase(async ({ client, pool }) => {
      await pool.query("ALTER TABLE candidate_set DROP CONSTRAINT candidate_set_task_fkey");
      await pool.query("DROP TABLE agent_attempt, agent_task CASCADE");
      await pool.query("DELETE FROM schema_migrations WHERE version = 6");
      const originalLedger = await pool.query("SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version ASC");
      await pool.query(
        `INSERT INTO candidate_set
           (candidate_set_id, task_id, creator_actor_id, base_snapshot_id,
            base_board_sequence, visibility, completeness, preview_mode_hint, state)
         VALUES ('legacy-orphan', 'legacy-task', 'actor-1', 'snapshot-1', 0,
                 'private', 'complete', 'overlay', 'draft')`,
      );
      await assert.rejects(
        migratePostgresPersistence(client),
        (error: unknown) => sqlState(error) === "23503",
      );
      const ledger = await pool.query("SELECT COUNT(*)::int AS count FROM schema_migrations WHERE version = 6");
      assert.equal(ledger.rows[0]?.["count"], 0);
      const preserved = await pool.query("SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version ASC");
      assert.deepEqual(preserved.rows, originalLedger.rows);
      const tables = await pool.query(
        "SELECT to_regclass('agent_task') AS task, to_regclass('agent_attempt') AS attempt",
      );
      assert.equal(tables.rows[0]?.["task"], null);
      assert.equal(tables.rows[0]?.["attempt"], null);
      const candidate = await pool.query("SELECT task_id FROM candidate_set WHERE candidate_set_id = 'legacy-orphan'");
      assert.equal(candidate.rows[0]?.["task_id"], "legacy-task");
    });
  });

  test("[AL07] v6 checksum drift fails closed without changing the ledger", async () => {
    await harness.withDatabase(async ({ client, pool }) => {
      const before = await pool.query(
        "SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version ASC",
      );
      await pool.query("UPDATE schema_migrations SET checksum = 'drifted-v6' WHERE version = 6");
      await assert.rejects(
        migratePostgresPersistence(client),
        (error: unknown) =>
          error instanceof PostgresMigrationError
          && error.version === 6
          && error.migrationName === "durable_agent_lifecycle",
      );
      const after = await pool.query(
        "SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version ASC",
      );
      assert.deepEqual(
        after.rows.slice(0, 5),
        before.rows.slice(0, 5),
      );
      assert.equal(after.rows[5]?.["checksum"], "drifted-v6");
      assert.deepEqual(after.rows.slice(6), before.rows.slice(6));
      assert.equal(after.rows.length, before.rows.length);
    });
  });

  test("[AL08] exact create replay survives pool restart without advancing outbox", async () => {
    await harness.withDatabase(async ({ createPool, pool }) => {
      const firstPool = createPool(2);
      const input = createQueuedTaskInput("task-al08");
      let first;
      try {
        first = await new PostgresAgentLifecycleFacade(
          createPgSqlClient(firstPool),
        ).createQueuedTask(input);
      } finally {
        await firstPool.end();
      }
      const secondPool = createPool(2);
      try {
        const replayInput = structuredClone(input);
        replayInput.outboxEvent.eventId = "event-task-al08-after-restart";
        const replay = await new PostgresAgentLifecycleFacade(
          createPgSqlClient(secondPool),
        ).createQueuedTask(replayInput);
        assert.deepEqual(replay, first);
        assert.deepEqual(await counts(pool), {
          tasks: 1,
          attempts: 1,
          idempotency: 1,
          outbox: 1,
          sequence: 2,
        });
      } finally {
        await secondPool.end();
      }
    });
  });

  test("[AL09] tied queued tasks are claimed disjointly and running events are coherent", async () => {
    await harness.withDatabase(async ({ createPool, lifecycleFacade, pool }) => {
      await lifecycleFacade.createQueuedTask(createQueuedTaskInput("task-al09-a"));
      await lifecycleFacade.createQueuedTask(createQueuedTaskInput("task-al09-b"));
      const secondPool = createPool(2);
      try {
        const secondFacade = new PostgresAgentLifecycleFacade(createPgSqlClient(secondPool));
        const barrier = new Barrier(2);
        const claimOne = async (facade: PostgresAgentLifecycleFacade, suffix: string) => {
          await barrier.wait();
          return facade.claimOrReclaim(claimInput(suffix));
        };
        const [left, right] = await Promise.all([
          claimOne(lifecycleFacade, "al09-left"),
          claimOne(secondFacade, "al09-right"),
        ]);
        assert.equal(left.claimed, true);
        assert.equal(right.claimed, true);
        if (!left.claimed || !right.claimed) throw new Error("expected both tasks to be claimed");
        assert.deepEqual(
          [left.taskAttempt.task.task.id, right.taskAttempt.task.task.id].sort(),
          ["task-al09-a", "task-al09-b"],
        );
        const events = await pool.query(
          `SELECT event_type, correlation_id, causation_id, payload, created_at
           FROM outbox_event WHERE event_type = 'agent.attempt.running.v1'
           ORDER BY correlation_id ASC`,
        );
        assert.equal(events.rows.length, 2);
        for (const row of events.rows) {
          const payload = row["payload"] as Record<string, unknown>;
          assert.equal(payload["status"], "running");
          assert.equal(row["correlation_id"], payload["taskId"]);
          assert.equal(row["causation_id"], payload["attemptId"]);
          assert.equal(new Date(String(row["created_at"])).toISOString(), "2026-07-16T00:01:00.000Z");
        }
      } finally {
        await secondPool.end();
      }
    });
  });

  for (const scenario of [
    { id: "AL09B", name: "created", pollOffset: -1, queueOffset: 0 },
    { id: "AL09C", name: "queued", pollOffset: 10, queueOffset: 20 },
  ]) {
    test(`[${scenario.id}] a task ${scenario.name} after the poll timestamp stays queued until the next eligible poll`, async () => {
      await harness.withDatabase(async ({ lifecycleFacade, pool }) => {
        const input = createQueuedTaskInput(`task-${scenario.id.toLowerCase()}`);
        const createdAt = Date.parse(input.task.createdAt);
        input.queuedAt = new Date(createdAt + scenario.queueOffset).toISOString();
        input.outboxEvent.createdAt = input.queuedAt;
        const early = claimInput(`${scenario.id}-early`, new Date(createdAt + scenario.pollOffset).toISOString());
        // The worker samples its clock before the SQL selection sees new commits.
        await lifecycleFacade.createQueuedTask(input);
        const before = await lifecycleFacade.getCurrentTaskAttempt(input.task.id);
        const beforeCounts = await counts(pool);

        assert.deepEqual(await lifecycleFacade.claimOrReclaim(early), { claimed: false });
        assert.deepEqual(await lifecycleFacade.getCurrentTaskAttempt(input.task.id), before);
        assert.deepEqual(await counts(pool), beforeCounts, "Deferring a future queue timestamp must not emit events or mutate state.");

        const next = await lifecycleFacade.claimOrReclaim(claimInput(`${scenario.id}-next`, input.queuedAt));
        assert.equal(next.claimed, true);
        if (!next.claimed) throw new Error("expected the next eligible poll to claim the queued task");
        assert.equal(next.taskAttempt.task.task.id, input.task.id);
        assert.equal(next.taskAttempt.task.updatedAt, input.queuedAt);
        assert.equal(next.taskAttempt.attempt.attempt.startedAt, input.queuedAt);
        assert.equal(next.taskAttempt.attempt.lease?.leaseToken, `lease-${scenario.id}-next`);
        const events = await pool.query("SELECT created_at FROM outbox_event WHERE event_type = 'agent.attempt.running.v1'");
        assert.equal(events.rows.length, 1);
        const eventCreatedAt = events.rows[0]?.["created_at"];
        assert.ok(eventCreatedAt instanceof Date);
        assert.equal(eventCreatedAt.toISOString(), input.queuedAt);
      });
    });
  }

  test("[AL10] expired running attempt is reclaimed in place and stale completion is fenced", async () => {
    await harness.withDatabase(async ({ lifecycleFacade, pool }) => {
      await lifecycleFacade.createQueuedTask(createQueuedTaskInput("task-al10"));
      const first = await lifecycleFacade.claimOrReclaim(claimInput("al10-first"));
      assert.equal(first.claimed, true);
      if (!first.claimed) throw new Error("expected initial claim");
      const reclaimed = await lifecycleFacade.claimOrReclaim({
        owner: "worker-al10-second",
        now: "2026-07-16T00:03:00.000Z",
        leaseToken: "lease-al10-second",
        leaseUntil: "2026-07-16T00:04:00.000Z",
      });
      assert.equal(reclaimed.claimed, true);
      if (!reclaimed.claimed) throw new Error("expected reclaim");
      assert.equal(reclaimed.taskAttempt.attempt.attempt.id, first.taskAttempt.attempt.attempt.id);
      assert.equal(reclaimed.taskAttempt.attempt.leaseVersion, first.taskAttempt.attempt.leaseVersion + 1);
      await assert.rejects(
        lifecycleFacade.completeAttempt(
          first.taskAttempt.attempt.attempt.id,
          completeInput("lease-al10-first", first.taskAttempt.attempt.leaseVersion, "al10"),
          generatedCandidates("task-al10", first.taskAttempt.attempt.attempt.id, "al10"),
        ),
        (error: unknown) => lifecycleCode(error) === "lease_fenced",
      );
      const events = await pool.query(
        "SELECT event_id, payload FROM outbox_event WHERE event_type = 'agent.attempt.running.v1' ORDER BY sequence ASC",
      );
      assert.equal(events.rows.length, 2);
      assert.deepEqual(events.rows.map((row) => (row["payload"] as Record<string, unknown>)["leaseVersion"]), [1, 2]);
    });
  });

  test("[AL11] exact completion replay survives restart and preserves candidate authorization", async () => {
    await harness.withDatabase(async ({ createPool, lifecycleFacade, pool }) => {
      await lifecycleFacade.createQueuedTask(createQueuedTaskInput("task-al11-private"));
      const privateClaim = await lifecycleFacade.claimOrReclaim(claimInput("al11-private"));
      if (!privateClaim.claimed) throw new Error("expected private claim");
      const privateGenerated = generatedCandidates(
        "task-al11-private",
        privateClaim.taskAttempt.attempt.attempt.id,
        "al11-private",
      );
      const privateComplete = completeInput(
        "lease-al11-private",
        privateClaim.taskAttempt.attempt.leaseVersion,
        "al11-private",
      );
      const completed = await lifecycleFacade.completeAttempt(
        privateClaim.taskAttempt.attempt.attempt.id,
        privateComplete,
        privateGenerated,
      );
      const completionEvent = await pool.query(
        `SELECT event_id, event_type, correlation_id, causation_id, payload, created_at
         FROM outbox_event WHERE event_type = 'agent.attempt.completed.v1'`,
      );
      assert.equal(completionEvent.rows.length, 1);
      assert.equal(completionEvent.rows[0]?.["event_id"], `agent.attempt.completed.v1:${privateClaim.taskAttempt.attempt.attempt.id}:1`);
      assert.equal(completionEvent.rows[0]?.["correlation_id"], "task-al11-private");
      assert.equal(completionEvent.rows[0]?.["causation_id"], privateClaim.taskAttempt.attempt.attempt.id);
      assert.deepEqual(completionEvent.rows[0]?.["payload"], {
        taskId: "task-al11-private",
        attemptId: privateClaim.taskAttempt.attempt.attempt.id,
        status: "succeeded",
        leaseVersion: 1,
      });
      assert.equal(new Date(String(completionEvent.rows[0]?.["created_at"])).toISOString(), privateComplete.now);
      const beforeReplay = await lifecycleWriteCounts(pool);

      const restartPool = createPool(2);
      try {
        const restartedLifecycle = new PostgresAgentLifecycleFacade(createPgSqlClient(restartPool));
        assert.deepEqual(
          await restartedLifecycle.completeAttempt(
            privateClaim.taskAttempt.attempt.attempt.id,
            privateComplete,
            structuredClone(privateGenerated),
          ),
          completed,
        );
        assert.deepEqual(await lifecycleWriteCounts(pool), beforeReplay);
        const restartedCandidates = new PostgresCandidateStore(createPgSqlClient(restartPool));
        assert.deepEqual(
          await restartedCandidates.getCandidateSet(privateGenerated.candidateSet.id, "actor-1"),
          privateGenerated.candidateSet,
        );
        await assert.rejects(
          restartedCandidates.getCandidateSet(privateGenerated.candidateSet.id, "actor-2"),
          (error: unknown) => candidateCode(error) === "candidate_not_visible",
        );
        await restartedCandidates.shareCandidateSet({
          candidateSetId: privateGenerated.candidateSet.id,
          actorId: "actor-1",
        });
        assert.equal(
          (await restartedCandidates.getCandidateSet(privateGenerated.candidateSet.id, "actor-2"))?.visibility,
          "shared",
        );
        assert.deepEqual(
          await restartedLifecycle.completeAttempt(
            privateClaim.taskAttempt.attempt.attempt.id,
            privateComplete,
            structuredClone(privateGenerated),
          ),
          completed,
        );
        const changedVisibility = structuredClone(privateGenerated);
        changedVisibility.candidateSet.visibility = "shared";
        await assert.rejects(
          restartedLifecycle.completeAttempt(
            privateClaim.taskAttempt.attempt.attempt.id,
            privateComplete,
            changedVisibility,
          ),
          (error: unknown) => lifecycleCode(error) === "completion_payload_conflict",
        );
        await restartedCandidates.transitionCandidateSet({
          candidateSetId: privateGenerated.candidateSet.id,
          actorId: "actor-1",
          targetState: "applied",
        });
        assert.deepEqual(
          await restartedLifecycle.completeAttempt(
            privateClaim.taskAttempt.attempt.attempt.id,
            privateComplete,
            structuredClone(privateGenerated),
          ),
          completed,
        );
        const changedState = structuredClone(privateGenerated);
        changedState.candidateSet.state = "applied";
        await assert.rejects(
          restartedLifecycle.completeAttempt(
            privateClaim.taskAttempt.attempt.attempt.id,
            privateComplete,
            changedState,
          ),
          (error: unknown) => lifecycleCode(error) === "completion_payload_conflict",
        );
        const changed = structuredClone(privateGenerated);
        changed.revisions[0]!.previewRefs.push("changed");
        await assert.rejects(
          restartedLifecycle.completeAttempt(
            privateClaim.taskAttempt.attempt.attempt.id,
            privateComplete,
            changed,
          ),
          (error: unknown) => lifecycleCode(error) === "completion_payload_conflict",
        );
      } finally {
        await restartPool.end();
      }

      await lifecycleFacade.createQueuedTask(createQueuedTaskInput("task-al11-shared"));
      const sharedClaim = await lifecycleFacade.claimOrReclaim({
        ...claimInput("al11-shared", "2026-07-16T00:05:00.000Z"),
        leaseUntil: "2026-07-16T00:06:00.000Z",
      });
      if (!sharedClaim.claimed) throw new Error("expected shared claim");
      const sharedGenerated = generatedCandidates(
        "task-al11-shared",
        sharedClaim.taskAttempt.attempt.attempt.id,
        "al11-shared",
        "shared",
      );
      await lifecycleFacade.completeAttempt(
        sharedClaim.taskAttempt.attempt.attempt.id,
        { ...completeInput("lease-al11-shared", sharedClaim.taskAttempt.attempt.leaseVersion, "al11-shared"), now: "2026-07-16T00:05:30.000Z" },
        sharedGenerated,
      );
      const sharedPool = createPool(2);
      try {
        const sharedStore = new PostgresCandidateStore(createPgSqlClient(sharedPool));
        assert.deepEqual(
          await sharedStore.getCandidateSet(sharedGenerated.candidateSet.id, "actor-2"),
          sharedGenerated.candidateSet,
        );
      } finally {
        await sharedPool.end();
      }
    });
  });

  test("[AL12] malformed generated payload is rejected before opening a transaction", async () => {
    let transactions = 0;
    const client: SqlClient = {
      query: async () => ({ rows: [], rowCount: 0 }),
      transaction: async () => {
        transactions += 1;
        throw new Error("transaction must not open");
      },
    };
    await assert.rejects(
      new PostgresAgentLifecycleFacade(client).completeAttempt(
        "attempt-al12",
        completeInput("lease-al12", 1, "al12"),
        { candidateSet: {}, revisions: [] },
      ),
    );
    assert.equal(transactions, 0);
  });

  test("[AL13] failure after every completion write rolls back candidates, lifecycle, outbox, and sequence", async () => {
    const failures = [
      /^\s*INSERT INTO candidate_set/u,
      /^\s*INSERT INTO candidate_create_idempotency/u,
      /^\s*INSERT INTO candidate_revision/u,
      /^\s*INSERT INTO candidate_append_idempotency/u,
      /^\s*UPDATE candidate_set SET state/u,
      /^\s*UPDATE candidate_set SET visibility/u,
      /^\s*UPDATE agent_task SET/u,
      /^\s*UPDATE agent_attempt SET/u,
      /^\s*INSERT INTO idempotency_record/u,
      /^\s*UPDATE outbox_sequence_state/u,
      /^\s*INSERT INTO outbox_event/u,
    ];
    for (const [index, pattern] of failures.entries()) {
      await harness.withDatabase(async ({ client, lifecycleFacade, pool }) => {
        const taskId = `task-al13-${index}`;
        await lifecycleFacade.createQueuedTask(createQueuedTaskInput(taskId));
        const claimed = await lifecycleFacade.claimOrReclaim(claimInput(`al13-${index}`));
        if (!claimed.claimed) throw new Error("expected completion claim");
        const before = await lifecycleWriteCounts(pool);
        const faultClient: SqlClient = {
          query: client.query.bind(client),
          transaction: (fn) => client.transaction((tx) => fn({
            async query(text, params) {
              const result = await tx.query(text, params);
              if (pattern.test(text)) throw new Error(`injected completion failure ${index}`);
              return result;
            },
          })),
        };
        await assert.rejects(
          new PostgresAgentLifecycleFacade(faultClient).completeAttempt(
            claimed.taskAttempt.attempt.attempt.id,
            completeInput(`lease-al13-${index}`, claimed.taskAttempt.attempt.leaseVersion, `al13-${index}`),
            generatedCandidates(taskId, claimed.taskAttempt.attempt.attempt.id, `al13-${index}`, "shared"),
          ),
        );
        assert.deepEqual(await lifecycleWriteCounts(pool), before);
        assert.deepEqual(await lifecycleFacade.getCurrentTaskAttempt(taskId), claimed.taskAttempt);
      });
    }
  });

  test("[AL14] terminal events are neutral, coherent, replay-safe, and atomically rolled back", async () => {
    await harness.withDatabase(async ({ client, lifecycleFacade, pool }) => {
      for (const kind of ["failed", "timed_out", "cancelled"] as const) {
        const taskId = `task-al14-${kind}`;
        await lifecycleFacade.createQueuedTask(createQueuedTaskInput(taskId));
        const claimed = await lifecycleFacade.claimOrReclaim(claimInput(`al14-${kind}`));
        if (!claimed.claimed) throw new Error(`expected ${kind} claim`);
        const input = failInput(`lease-al14-${kind}`, claimed.taskAttempt.attempt.leaseVersion, kind);
        const failed = await lifecycleFacade.failAttempt(claimed.taskAttempt.attempt.attempt.id, input);
        const beforeReplay = await lifecycleWriteCounts(pool);
        assert.deepEqual(await lifecycleFacade.failAttempt(claimed.taskAttempt.attempt.attempt.id, input), failed);
        assert.deepEqual(await lifecycleWriteCounts(pool), beforeReplay);
        await assert.rejects(
          lifecycleFacade.failAttempt(claimed.taskAttempt.attempt.attempt.id, {
            ...input,
            outcome: { ...input.outcome, reason: "changed" },
          }),
          (error: unknown) => lifecycleCode(error) === "completion_payload_conflict",
        );
      }
      const events = await pool.query(
        `SELECT event_type, payload FROM outbox_event
         WHERE event_type = 'agent.attempt.terminal.v1' ORDER BY sequence ASC`,
      );
      assert.deepEqual(
        events.rows.map((row) => ({
          eventType: row["event_type"],
          status: (row["payload"] as Record<string, unknown>)["status"],
        })),
        [
          { eventType: "agent.attempt.terminal.v1", status: "failed" },
          { eventType: "agent.attempt.terminal.v1", status: "timed_out" },
          { eventType: "agent.attempt.terminal.v1", status: "cancelled" },
        ],
      );

      const taskId = "task-al14-rollback";
      await lifecycleFacade.createQueuedTask(createQueuedTaskInput(taskId));
      const claimed = await lifecycleFacade.claimOrReclaim(claimInput("al14-rollback"));
      if (!claimed.claimed) throw new Error("expected rollback claim");
      for (const [index, pattern] of [
        /^\s*UPDATE agent_task SET/u,
        /^\s*UPDATE agent_attempt SET/u,
        /^\s*UPDATE outbox_sequence_state/u,
        /^\s*INSERT INTO outbox_event/u,
      ].entries()) {
        const faultClient: SqlClient = {
          query: client.query.bind(client),
          transaction: (fn) => client.transaction((tx) => fn({
            async query(text, params) {
              const result = await tx.query(text, params);
              if (pattern.test(text)) throw new Error(`injected failure finalize ${index}`);
              return result;
            },
          })),
        };
        const before = await lifecycleWriteCounts(pool);
        await assert.rejects(
          new PostgresAgentLifecycleFacade(faultClient).failAttempt(
            claimed.taskAttempt.attempt.attempt.id,
            failInput("lease-al14-rollback", claimed.taskAttempt.attempt.leaseVersion, "failed"),
          ),
        );
        assert.deepEqual(await lifecycleWriteCounts(pool), before);
        assert.deepEqual(await lifecycleFacade.getCurrentTaskAttempt(taskId), claimed.taskAttempt);
      }
    });
  });

  test("[AL15] active leases are skipped and every claim write boundary rolls back atomically", async () => {
    await harness.withDatabase(async ({ client, lifecycleFacade, pool }) => {
      await lifecycleFacade.createQueuedTask(createQueuedTaskInput("task-al15-active"));
      const active = await lifecycleFacade.claimOrReclaim(claimInput("al15-active"));
      if (!active.claimed) throw new Error("expected active claim");
      const beforeSkip = await lifecycleWriteCounts(pool);
      assert.deepEqual(
        await lifecycleFacade.claimOrReclaim({
          owner: "worker-al15-skip",
          now: "2026-07-16T00:01:30.000Z",
          leaseToken: "lease-al15-skip",
          leaseUntil: "2026-07-16T00:03:00.000Z",
        }),
        { claimed: false },
      );
      assert.deepEqual(await lifecycleWriteCounts(pool), beforeSkip);

      for (const [index, pattern] of [
        /^\s*UPDATE agent_task SET/u,
        /^\s*UPDATE agent_attempt SET/u,
        /^\s*UPDATE outbox_sequence_state/u,
        /^\s*INSERT INTO outbox_event/u,
      ].entries()) {
        const taskId = `task-al15-rollback-${index}`;
        await lifecycleFacade.createQueuedTask(createQueuedTaskInput(taskId));
        const before = await lifecycleWriteCounts(pool);
        const faultClient: SqlClient = {
          query: client.query.bind(client),
          transaction: (fn) => client.transaction((tx) => fn({
            async query(text, params) {
              const result = await tx.query(text, params);
              if (pattern.test(text)) throw new Error(`injected claim failure ${index}`);
              return result;
            },
          })),
        };
        await assert.rejects(
          new PostgresAgentLifecycleFacade(faultClient).claimOrReclaim({
            ...claimInput(`al15-rollback-${index}`),
            now: `2026-07-16T00:0${index + 3}:00.000Z`,
            leaseUntil: `2026-07-16T00:0${index + 4}:00.000Z`,
          }),
        );
        assert.deepEqual(await lifecycleWriteCounts(pool), before);
        assert.equal((await lifecycleFacade.getTask(taskId))?.task.status, "queued");
      }
    });
  });

  test("[AL16] concurrent identical completion finalizers converge to one durable result", async () => {
    await harness.withDatabase(async ({ createPool, lifecycleFacade, pool }) => {
      await lifecycleFacade.createQueuedTask(createQueuedTaskInput("task-al16"));
      const claimed = await lifecycleFacade.claimOrReclaim(claimInput("al16"));
      if (!claimed.claimed) throw new Error("expected completion claim");
      const input = completeInput("lease-al16", claimed.taskAttempt.attempt.leaseVersion, "al16");
      const generated = generatedCandidates("task-al16", claimed.taskAttempt.attempt.attempt.id, "al16");
      const secondPool = createPool(2);
      try {
        const secondFacade = new PostgresAgentLifecycleFacade(createPgSqlClient(secondPool));
        const barrier = new Barrier(2);
        const finalize = async (facade: PostgresAgentLifecycleFacade) => {
          await barrier.wait();
          return facade.completeAttempt(
            claimed.taskAttempt.attempt.attempt.id,
            structuredClone(input),
            structuredClone(generated),
          );
        };
        const [left, right] = await Promise.all([
          finalize(lifecycleFacade),
          finalize(secondFacade),
        ]);
        assert.deepEqual(left, right);
        const durable = await lifecycleFacade.getCurrentTaskAttempt("task-al16");
        assert.deepEqual(left, durable);
        const counts = await pool.query(
          `SELECT
             (SELECT COUNT(*)::int FROM candidate_set WHERE task_id = 'task-al16') AS candidate_sets,
             (SELECT COUNT(*)::int FROM candidate_revision WHERE candidate_set_id = 'set-al16') AS revisions,
             (SELECT COUNT(*)::int FROM outbox_event WHERE event_type = 'agent.attempt.completed.v1') AS completion_events`,
        );
        assert.deepEqual(counts.rows[0], { candidate_sets: 1, revisions: 1, completion_events: 1 });
      } finally {
        await secondPool.end();
      }
    });
  });

  test("[AL17] missing or malformed immutable completion snapshots fail as corrupt_record", async () => {
    await harness.withDatabase(async ({ lifecycleFacade, pool }) => {
      const completeTask = async (suffix: string) => {
        const taskId = `task-al17-${suffix}`;
        await lifecycleFacade.createQueuedTask(createQueuedTaskInput(taskId));
        const claimed = await lifecycleFacade.claimOrReclaim(claimInput(`al17-${suffix}`));
        if (!claimed.claimed) throw new Error(`expected ${suffix} claim`);
        const input = completeInput(
          `lease-al17-${suffix}`,
          claimed.taskAttempt.attempt.leaseVersion,
          `al17-${suffix}`,
        );
        const generated = generatedCandidates(
          taskId,
          claimed.taskAttempt.attempt.attempt.id,
          `al17-${suffix}`,
        );
        await lifecycleFacade.completeAttempt(claimed.taskAttempt.attempt.attempt.id, input, generated);
        return { claimed, input, generated };
      };

      const missing = await completeTask("missing");
      await pool.query(
        `DELETE FROM idempotency_record
         WHERE operation = 'agent-task-complete' AND idempotency_key = $1`,
        [`${missing.claimed.taskAttempt.attempt.attempt.id}:1`],
      );
      await assert.rejects(
        lifecycleFacade.completeAttempt(
          missing.claimed.taskAttempt.attempt.attempt.id,
          missing.input,
          missing.generated,
        ),
        (error: unknown) => lifecycleCode(error) === "corrupt_record",
      );

      const malformed = await completeTask("malformed");
      await pool.query(
        `UPDATE idempotency_record SET result = '{}'::jsonb
         WHERE operation = 'agent-task-complete' AND idempotency_key = $1`,
        [`${malformed.claimed.taskAttempt.attempt.attempt.id}:1`],
      );
      await assert.rejects(
        lifecycleFacade.completeAttempt(
          malformed.claimed.taskAttempt.attempt.attempt.id,
          malformed.input,
          malformed.generated,
        ),
        (error: unknown) => lifecycleCode(error) === "corrupt_record",
      );

      const staleDigest = await completeTask("stale-digest");
      const staleKey = `${staleDigest.claimed.taskAttempt.attempt.attempt.id}:1`;
      const staleRow = await pool.query(
        `SELECT result FROM idempotency_record
         WHERE operation = 'agent-task-complete' AND idempotency_key = $1`,
        [staleKey],
      );
      const staleResult = structuredClone(staleRow.rows[0]?.["result"]) as {
        generated: { candidateSet: CandidateSet };
      };
      staleResult.generated.candidateSet.visibility = "shared";
      await pool.query(
        `UPDATE idempotency_record SET result = $2::jsonb
         WHERE operation = 'agent-task-complete' AND idempotency_key = $1`,
        [staleKey, JSON.stringify(staleResult)],
      );
      await assert.rejects(
        lifecycleFacade.completeAttempt(
          staleDigest.claimed.taskAttempt.attempt.attempt.id,
          staleDigest.input,
          staleDigest.generated,
        ),
        (error: unknown) => lifecycleCode(error) === "corrupt_record",
      );

      const invalid = await completeTask("invalid");
      const invalidKey = `${invalid.claimed.taskAttempt.attempt.attempt.id}:1`;
      const invalidRow = await pool.query(
        `SELECT result FROM idempotency_record
         WHERE operation = 'agent-task-complete' AND idempotency_key = $1`,
        [invalidKey],
      );
      const invalidResult = structuredClone(invalidRow.rows[0]?.["result"]) as {
        generated: { candidateSet: CandidateSet };
      };
      invalidResult.generated.candidateSet.state = "draft";
      await pool.query(
        `UPDATE idempotency_record SET result = $2::jsonb, request_hash = $3
         WHERE operation = 'agent-task-complete' AND idempotency_key = $1`,
        [
          invalidKey,
          JSON.stringify(invalidResult),
          completionDigest("final-al17-invalid", invalidResult.generated),
        ],
      );
      await assert.rejects(
        lifecycleFacade.completeAttempt(
          invalid.claimed.taskAttempt.attempt.attempt.id,
          invalid.input,
          invalid.generated,
        ),
        (error: unknown) => lifecycleCode(error) === "corrupt_record",
      );
    });
  });

  test("[AL18] heartbeat extends the live lease without emitting events and stale fences fail", async () => {
    await harness.withDatabase(async ({ lifecycleFacade, pool }) => {
      await lifecycleFacade.createQueuedTask(createQueuedTaskInput("task-al18"));
      const claimed = await lifecycleFacade.claimOrReclaim(claimInput("al18"));
      if (!claimed.claimed) throw new Error("expected claim");
      const attemptId = claimed.taskAttempt.attempt.attempt.id;
      const before = await lifecycleWriteCounts(pool);
      const heartbeated = await lifecycleFacade.heartbeatAttempt(attemptId, {
        leaseToken: "lease-al18",
        leaseVersion: 1,
        now: "2026-07-16T00:01:30.000Z",
        leaseUntil: "2026-07-16T00:03:00.000Z",
      });
      assert.equal(heartbeated.attempt.lease?.heartbeatAt, "2026-07-16T00:01:30.000Z");
      assert.equal(heartbeated.attempt.lease?.leaseExpiresAt, "2026-07-16T00:03:00.000Z");
      assert.deepEqual(await lifecycleWriteCounts(pool), before);
      assert.deepEqual(
        await lifecycleFacade.claimOrReclaim({
          ...claimInput("al18-too-early", "2026-07-16T00:02:30.000Z"),
          leaseUntil: "2026-07-16T00:03:30.000Z",
        }),
        { claimed: false },
      );
      await assert.rejects(
        lifecycleFacade.heartbeatAttempt(attemptId, {
          leaseToken: "lease-al18-stale",
          leaseVersion: 1,
          now: "2026-07-16T00:02:31.000Z",
          leaseUntil: "2026-07-16T00:03:31.000Z",
        }),
        (error: unknown) => lifecycleCode(error) === "lease_fenced",
      );
      const reclaimed = await lifecycleFacade.claimOrReclaim({
        ...claimInput("al18-reclaim", "2026-07-16T00:03:00.000Z"),
        leaseUntil: "2026-07-16T00:04:00.000Z",
      });
      if (!reclaimed.claimed) throw new Error("expected reclaim");
      assert.equal(reclaimed.taskAttempt.attempt.leaseVersion, 2);
      await assert.rejects(
        lifecycleFacade.heartbeatAttempt(attemptId, {
          leaseToken: "lease-al18",
          leaseVersion: 1,
          now: "2026-07-16T00:03:10.000Z",
          leaseUntil: "2026-07-16T00:04:10.000Z",
        }),
        (error: unknown) => lifecycleCode(error) === "lease_fenced",
      );
    });
  });

  test("[AL19] retry is version-CAS atomic, creates exactly one next attempt, and rolls back", async () => {
    await harness.withDatabase(async ({ client, createPool, lifecycleFacade, pool }) => {
      await lifecycleFacade.createQueuedTask(createQueuedTaskInput("task-al19"));
      const claimed = await lifecycleFacade.claimOrReclaim(claimInput("al19"));
      if (!claimed.claimed) throw new Error("expected claim");
      const failed = await lifecycleFacade.failAttempt(
        claimed.taskAttempt.attempt.attempt.id,
        failInput("lease-al19", 1, "failed"),
      );
      const freshAttempt = retryAttempt("task-al19", 2, "al19-retry");
      const input = {
        expectedVersion: failed.task.version,
        freshAttempt,
        now: "2026-07-16T00:02:00.000Z",
        outboxEvent: lifecycleEvent(
          "agent.task.queued.v1",
          "task-al19",
          freshAttempt.id,
          0,
          "queued",
          "2026-07-16T00:02:00.000Z",
        ),
      };
      const secondPool = createPool(1);
      let releaseWinner!: () => void;
      const commitGate = new Promise<void>((resolve) => { releaseWinner = resolve; });
      let winnerUpdated = false;
      const heldClient: SqlClient = {
        query: client.query.bind(client),
        transaction: (fn) => client.transaction((tx) => fn({
          async query(text, params) {
            const result = await tx.query(text, params);
            if (/^\s*UPDATE agent_task SET/u.test(text)) {
              winnerUpdated = true;
              await commitGate;
            }
            return result;
          },
        })),
      };
      let winner: Promise<unknown> | undefined;
      let contender: Promise<unknown> | undefined;
      try {
        const secondFacade = new PostgresAgentLifecycleFacade(createPgSqlClient(secondPool));
        const pid = Number((await secondPool.query("SELECT pg_backend_pid() AS pid")).rows[0]?.["pid"]);
        winner = new PostgresAgentLifecycleFacade(heldClient).retryTask("task-al19", input);
        void winner.catch(() => undefined);
        await waitForCondition(() => winnerUpdated, () => "winning retry did not update the current attempt");
        contender = secondFacade.retryTask("task-al19", structuredClone(input));
        void contender.catch(() => undefined);
        // Force the second READ COMMITTED statement to begin before the winner
        // commits its new current_attempt_number, then wait on the task row lock.
        await waitForCondition(async () => {
          const status = await pool.query("SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1", [pid]);
          return status.rows[0]?.["wait_event_type"] === "Lock";
        }, () => "contending retry did not block behind the winning transaction");
        releaseWinner();
        const results = await Promise.allSettled([winner, contender]);
        assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
        const rejected = results.find((result) => result.status === "rejected");
        assert.equal(
          rejected?.status === "rejected" ? lifecycleCode(rejected.reason) : undefined,
          "expected_version_mismatch",
        );
      } finally {
        releaseWinner();
        await Promise.allSettled([winner, contender].filter((pending) => pending !== undefined));
        await secondPool.end();
      }
      const durable = await lifecycleFacade.getCurrentTaskAttempt("task-al19");
      assert.equal(durable?.task.currentAttemptNumber, 2);
      assert.equal(durable?.task.task.status, "queued");
      assert.equal(durable?.attempt.attempt.id, freshAttempt.id);
      const rows = await pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM agent_attempt WHERE task_id = 'task-al19') AS attempts,
           (SELECT COUNT(*)::int FROM outbox_event
            WHERE event_type = 'agent.task.queued.v1' AND payload ->> 'taskId' = 'task-al19') AS queued_events`,
      );
      assert.deepEqual(rows.rows[0], { attempts: 2, queued_events: 2 });
    });

    const failurePatterns = [
      /^\s*INSERT INTO agent_attempt/u,
      /^\s*UPDATE agent_task SET/u,
      /^\s*UPDATE outbox_sequence_state/u,
      /^\s*INSERT INTO outbox_event/u,
    ];
    for (const [index, pattern] of failurePatterns.entries()) {
      await harness.withDatabase(async ({ client, lifecycleFacade, pool }) => {
        const taskId = `task-al19-rollback-${index}`;
        await lifecycleFacade.createQueuedTask(createQueuedTaskInput(taskId));
        const claimed = await lifecycleFacade.claimOrReclaim(claimInput(`al19-rollback-${index}`));
        if (!claimed.claimed) throw new Error("expected claim");
        const failed = await lifecycleFacade.failAttempt(
          claimed.taskAttempt.attempt.attempt.id,
          failInput(`lease-al19-rollback-${index}`, 1, "failed"),
        );
        const before = await lifecycleWriteCounts(pool);
        const freshAttempt = retryAttempt(taskId, 2, `al19-rollback-${index}`);
        const faultClient: SqlClient = {
          query: client.query.bind(client),
          transaction: (fn) => client.transaction((tx) => fn({
            async query(text, params) {
              const result = await tx.query(text, params);
              if (pattern.test(text)) throw new Error(`injected retry failure ${index}`);
              return result;
            },
          })),
        };
        await assert.rejects(
          new PostgresAgentLifecycleFacade(faultClient).retryTask(taskId, {
            expectedVersion: failed.task.version,
            freshAttempt,
            now: "2026-07-16T00:02:00.000Z",
            outboxEvent: lifecycleEvent(
              "agent.task.queued.v1",
              taskId,
              freshAttempt.id,
              0,
              "queued",
              "2026-07-16T00:02:00.000Z",
            ),
          }),
          new RegExp(`injected retry failure ${index}`, "u"),
        );
        assert.deepEqual(await lifecycleWriteCounts(pool), before);
        assert.equal((await lifecycleFacade.getCurrentTaskAttempt(taskId))?.task.task.status, "failed");
      });
    }
  });

  test("[AL19B] attempt finalizers wait for the parent before locking its child", async () => {
    for (const operation of ["complete", "fail"] as const) await harness.withDatabase(async ({ createPool, lifecycleFacade, pool }) => {
      const suffix = `al19-lock-${operation}`;
      const taskId = `task-${suffix}`;
      await lifecycleFacade.createQueuedTask(createQueuedTaskInput(taskId));
      const claimed = await lifecycleFacade.claimOrReclaim(claimInput(suffix));
      if (!claimed.claimed) throw new Error("expected claim");
      const attemptId = claimed.taskAttempt.attempt.attempt.id;
      const holder = await pool.connect();
      const secondPool = createPool(1);
      let finalizer: Promise<unknown> | undefined;
      try {
        const pid = Number((await secondPool.query("SELECT pg_backend_pid() AS pid")).rows[0]?.["pid"]);
        await holder.query("BEGIN");
        await holder.query("SELECT task_id FROM agent_task WHERE task_id = $1 FOR UPDATE", [taskId]);
        const secondFacade = new PostgresAgentLifecycleFacade(createPgSqlClient(secondPool));
        finalizer = operation === "complete"
          ? secondFacade.completeAttempt(attemptId, completeInput(`lease-${suffix}`, 1, suffix), generatedCandidates(taskId, attemptId, suffix))
          : secondFacade.failAttempt(attemptId, failInput(`lease-${suffix}`, 1, "failed"));
        void finalizer.catch(() => undefined);
        await waitForCondition(async () => {
          const status = await pool.query("SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1", [pid]);
          return status.rows[0]?.["wait_event_type"] === "Lock";
        }, () => `${operation} did not wait on its task row`);
        // If the finalizer acquired the attempt first, a task-first mutation would
        // deadlock here. NOWAIT turns that lock inversion into an immediate failure.
        await holder.query("SELECT attempt_id FROM agent_attempt WHERE attempt_id = $1 FOR UPDATE NOWAIT", [attemptId]);
        await holder.query("COMMIT");
        await finalizer;
        const current = await lifecycleFacade.getCurrentTaskAttempt(taskId);
        assert.equal(current?.task.task.status, operation === "complete" ? "ready" : "failed");
        assert.equal(current?.attempt.attempt.id, attemptId);
      } finally {
        try { await holder.query("ROLLBACK"); } catch { /* The holder may already have committed. */ }
        await finalizer?.catch(() => undefined);
        holder.release();
        await secondPool.end();
      }
    });
  });

  test("[AL20] queued and running cancellation are atomic terminal transitions with one event", async () => {
    await harness.withDatabase(async ({ createPool, lifecycleFacade, pool }) => {
      await lifecycleFacade.createQueuedTask(createQueuedTaskInput("task-al20-queued"));
      const queued = await lifecycleFacade.getCurrentTaskAttempt("task-al20-queued");
      if (queued === undefined) throw new Error("expected queued task");
      const queuedInput = {
        expectedVersion: queued.task.version,
        now: "2026-07-16T00:01:00.000Z",
        outboxEvent: lifecycleEvent(
          "agent.attempt.terminal.v1",
          "task-al20-queued",
          queued.attempt.attempt.id,
          0,
          "cancelled",
          "2026-07-16T00:01:00.000Z",
        ),
      };
      const secondPool = createPool(2);
      try {
        const secondFacade = new PostgresAgentLifecycleFacade(createPgSqlClient(secondPool));
        const results = await Promise.allSettled([
          lifecycleFacade.cancelTask("task-al20-queued", queuedInput),
          secondFacade.cancelTask("task-al20-queued", structuredClone(queuedInput)),
        ]);
        assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
        const rejected = results.find((result) => result.status === "rejected");
        assert.equal(
          rejected?.status === "rejected" ? lifecycleCode(rejected.reason) : undefined,
          "expected_version_mismatch",
        );
      } finally {
        await secondPool.end();
      }
      const queuedCancelled = await lifecycleFacade.getCurrentTaskAttempt("task-al20-queued");
      assert.equal(queuedCancelled?.attempt.attempt.startedAt, undefined);
      assert.equal(queuedCancelled?.attempt.completingFence, undefined);

      await lifecycleFacade.createQueuedTask(createQueuedTaskInput("task-al20-running"));
      const claimed = await lifecycleFacade.claimOrReclaim(claimInput("al20-running"));
      if (!claimed.claimed) throw new Error("expected claim");
      const runningCancelled = await lifecycleFacade.cancelTask("task-al20-running", {
        expectedVersion: claimed.taskAttempt.task.version,
        now: "2026-07-16T00:01:30.000Z",
        outboxEvent: lifecycleEvent(
          "agent.attempt.terminal.v1",
          "task-al20-running",
          claimed.taskAttempt.attempt.attempt.id,
          1,
          "cancelled",
          "2026-07-16T00:01:30.000Z",
        ),
      });
      assert.equal(runningCancelled.attempt.attempt.startedAt, "2026-07-16T00:01:00.000Z");
      assert.deepEqual(runningCancelled.attempt.completingFence, {
        leaseToken: "lease-al20-running",
        leaseVersion: 1,
      });
      const events = await pool.query(
        `SELECT event_type, payload FROM outbox_event
         WHERE event_type = 'agent.attempt.terminal.v1'
         ORDER BY sequence ASC`,
      );
      assert.equal(events.rows.length, 2);
      assert.deepEqual(events.rows.map((row) => row["event_type"]), [
        "agent.attempt.terminal.v1",
        "agent.attempt.terminal.v1",
      ]);
    });

    const failurePatterns = [
      /^\s*UPDATE agent_task SET/u,
      /^\s*UPDATE agent_attempt SET/u,
      /^\s*UPDATE outbox_sequence_state/u,
      /^\s*INSERT INTO outbox_event/u,
    ];
    for (const [index, pattern] of failurePatterns.entries()) {
      await harness.withDatabase(async ({ client, lifecycleFacade, pool }) => {
        const taskId = `task-al20-rollback-${index}`;
        await lifecycleFacade.createQueuedTask(createQueuedTaskInput(taskId));
        const queued = await lifecycleFacade.getCurrentTaskAttempt(taskId);
        if (queued === undefined) throw new Error("expected queued task");
        const before = await lifecycleWriteCounts(pool);
        const faultClient: SqlClient = {
          query: client.query.bind(client),
          transaction: (fn) => client.transaction((tx) => fn({
            async query(text, params) {
              const result = await tx.query(text, params);
              if (pattern.test(text)) throw new Error(`injected cancel failure ${index}`);
              return result;
            },
          })),
        };
        await assert.rejects(
          new PostgresAgentLifecycleFacade(faultClient).cancelTask(taskId, {
            expectedVersion: queued.task.version,
            now: "2026-07-16T00:01:00.000Z",
            outboxEvent: lifecycleEvent(
              "agent.attempt.terminal.v1",
              taskId,
              queued.attempt.attempt.id,
              0,
              "cancelled",
              "2026-07-16T00:01:00.000Z",
            ),
          }),
          new RegExp(`injected cancel failure ${index}`, "u"),
        );
        assert.deepEqual(await lifecycleWriteCounts(pool), before);
        assert.equal((await lifecycleFacade.getCurrentTaskAttempt(taskId))?.task.task.status, "queued");
      });
    }
  });

  test("[AL21] restart reads include published and pending task events and authorized candidate sets", async () => {
    await harness.withDatabase(async ({ boardAdapter, createPool, lifecycleFacade }) => {
      const createInput = createQueuedTaskInput("task-al21");
      createInput.outboxEvent.correlationId = "task-al21";
      await lifecycleFacade.createQueuedTask(createInput);
      const claimed = await lifecycleFacade.claimOrReclaim(claimInput("al21"));
      if (!claimed.claimed) throw new Error("expected claim");
      const generated = generatedCandidates(
        "task-al21",
        claimed.taskAttempt.attempt.attempt.id,
        "al21",
      );
      await lifecycleFacade.completeAttempt(
        claimed.taskAttempt.attempt.attempt.id,
        completeInput("lease-al21", 1, "al21"),
        generated,
      );
      await boardAdapter.appendOutboxEvent({
        eventId: "event-al21-forged-payload",
        eventType: "agent.test.forged-payload.v1",
        tenantId: "tenant-1",
        projectId: "project-1",
        boardId: "board-1",
        actorId: "actor-1",
        correlationId: "task-foreign",
        causationId: "attempt-foreign",
        payload: { taskId: "task-al21" },
        createdAt: "2026-07-16T00:03:00.000Z",
      });
      await boardAdapter.appendOutboxEvent({
        eventId: "event-al21-correlation-owned",
        eventType: "agent.test.correlation-owned.v1",
        tenantId: "tenant-1",
        projectId: "project-1",
        boardId: "board-1",
        actorId: "actor-1",
        correlationId: "task-al21",
        causationId: "attempt-al21-drifted",
        payload: { taskId: "task-drifted" },
        createdAt: "2026-07-16T00:03:30.000Z",
      });
      await boardAdapter.markOutboxEventPublished("event-task-al21", "2026-07-16T00:04:00.000Z");
      const restartPool = createPool(2);
      try {
        const restarted = new PostgresAgentLifecycleFacade(createPgSqlClient(restartPool));
        const events = await restarted.listTaskEventsAfter("task-al21");
        assert.deepEqual(events.map((event) => event.eventType), [
          "agent.task.queued.v1",
          "agent.job.presence.changed",
          "agent.attempt.running.v1",
          "agent.job.presence.changed",
          "agent.attempt.completed.v1",
          "agent.job.presence.changed",
          "agent.test.correlation-owned.v1",
        ]);
        assert.deepEqual(
          events.filter((event) => event.eventType === "agent.job.presence.changed").map((event) => event.payload),
          [
            { jobId: "task-al21", memberId: "actor-1", type: "generate", status: "queued" },
            { jobId: "task-al21", memberId: "actor-1", type: "generate", status: "running" },
            { jobId: "task-al21", memberId: "actor-1", type: "generate", status: "done" },
          ],
        );
        assert.equal(events[0]?.publishedAt, "2026-07-16T00:04:00.000Z");
        assert.equal(events[1]?.publishedAt, undefined);
        assert.deepEqual(
          await restarted.listTaskEventsAfter("task-al21", events[0]?.sequence),
          events.slice(1),
        );
        assert.deepEqual(
          await restarted.listCandidateSetsForTask("task-al21", "actor-1"),
          [generated.candidateSet],
        );
        assert.deepEqual(
          await restarted.listCandidateSetsForTask("task-al21", "actor-2"),
          [],
        );
      } finally {
        await restartPool.end();
      }
    });
  });

  test("[AL22] a failed coarse-Presence append rolls back its lifecycle transition and sequence", async () => {
    await harness.withDatabase(async ({ client, pool }) => {
      let outboxInserts = 0;
      const faultClient: SqlClient = {
        query: client.query.bind(client),
        transaction: (fn) => client.transaction((tx) => fn({
          async query(text, params) {
            const result = await tx.query(text, params);
            if (/^\s*INSERT INTO outbox_event/u.test(text) && ++outboxInserts === 2) {
              throw new Error("injected create Presence append failure");
            }
            return result;
          },
        })),
      };
      await assert.rejects(
        new PostgresAgentLifecycleFacade(faultClient).createQueuedTask(createQueuedTaskInput("task-al22-create")),
        /injected create Presence append failure/u,
      );
      assert.deepEqual(await counts(pool), { tasks: 0, attempts: 0, idempotency: 0, outbox: 0, sequence: 0 });
    });

    await harness.withDatabase(async ({ client, lifecycleFacade, pool }) => {
      const taskId = "task-al22-complete";
      await lifecycleFacade.createQueuedTask(createQueuedTaskInput(taskId));
      const claimed = await lifecycleFacade.claimOrReclaim(claimInput("al22"));
      if (!claimed.claimed) throw new Error("expected completion claim");
      const before = await lifecycleWriteCounts(pool);
      let outboxInserts = 0;
      const faultClient: SqlClient = {
        query: client.query.bind(client),
        transaction: (fn) => client.transaction((tx) => fn({
          async query(text, params) {
            const result = await tx.query(text, params);
            if (/^\s*INSERT INTO outbox_event/u.test(text) && ++outboxInserts === 2) {
              throw new Error("injected completion Presence append failure");
            }
            return result;
          },
        })),
      };
      await assert.rejects(
        new PostgresAgentLifecycleFacade(faultClient).completeAttempt(
          claimed.taskAttempt.attempt.attempt.id,
          completeInput("lease-al22", claimed.taskAttempt.attempt.leaseVersion, "al22"),
          generatedCandidates(taskId, claimed.taskAttempt.attempt.attempt.id, "al22"),
        ),
        /injected completion Presence append failure/u,
      );
      assert.deepEqual(await lifecycleWriteCounts(pool), before);
      assert.equal((await lifecycleFacade.getCurrentTaskAttempt(taskId))?.task.task.status, "running");
    });
  });
}
