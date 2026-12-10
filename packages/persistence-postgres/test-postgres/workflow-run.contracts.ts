import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createWorkflowRunEvent,
  WorkflowRunEngine,
  type WorkflowBlockExecutionInput,
  type WorkflowGraphDocument,
  type WorkflowPortOutput,
  type WorkflowRun,
  type WorkflowRunSnapshot,
} from "@societas/workflow-graph";

import {
  createPgSqlClient,
  PostgresCodecError,
  PostgresWorkflowGraphStore,
  PostgresWorkflowBranchDecisionStore,
  PostgresWorkflowRunStore,
  WorkflowBranchDecisionStoreError,
  WorkflowRunStoreError,
  type SqlClient,
  type SqlExecutor,
} from "../src/index.js";
import { waitForCondition, type PostgresContractHarness } from "./harness.js";

const NOW = "2026-07-31T12:00:00.000Z";

function graph(overrides: Partial<WorkflowGraphDocument> = {}): WorkflowGraphDocument {
  return {
    graphId: "graph-1",
    projectId: "project-1",
    boardId: "board-1",
    version: 1,
    blocks: [
      {
        blockId: "input",
        kind: "input",
        label: "Brief",
        position: { x: 0, y: 0 },
        config: { text: "Build a dashboard" },
      },
      {
        blockId: "prototype",
        kind: "prototype",
        label: "Prototype",
        position: { x: 240, y: 0 },
        config: { intent: "Build the dashboard" },
      },
    ],
    edges: [{
      edgeId: "edge-1",
      sourceBlockId: "input",
      sourcePortId: "value",
      targetBlockId: "prototype",
      targetPortId: "instructions",
    }],
    createdBy: "human-1",
    updatedBy: "human-1",
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function run(overrides: Partial<WorkflowRun> = {}): WorkflowRun {
  return {
    runId: "run-1",
    projectId: "project-1",
    graphId: "graph-1",
    graphVersion: 1,
    policy: { maxParallelism: 2, maxAttemptsPerBlock: 2 },
    createdBy: "human-1",
    createdAt: NOW,
    ...overrides,
  };
}

function output(input: WorkflowBlockExecutionInput): WorkflowPortOutput[] {
  if (input.block.kind === "input") {
    return [{ portId: "value", context: { kind: "text", value: input.block.config.text } }];
  }
  return [{
    portId: "artifact",
    context: { kind: "artifact-revision", value: { revisionId: "prototype-revision-1" } },
  }];
}

async function saveGraph(store: PostgresWorkflowGraphStore, document: WorkflowGraphDocument): Promise<void> {
  await store.saveGraph({
    document,
    expectedVersion: 0,
    actorId: document.updatedBy,
    idempotencyKey: "save-graph-1",
  });
}

async function expectCode(action: Promise<unknown>, code: WorkflowRunStoreError["code"]): Promise<void> {
  await assert.rejects(action, (error: unknown) => {
    assert.ok(error instanceof WorkflowRunStoreError);
    assert.equal(error.code, code);
    return true;
  });
}

function afterRunHeader(client: SqlClient, afterRead: (executor: SqlExecutor) => Promise<void>): SqlClient {
  let armed = true;
  const observe = (executor: SqlExecutor): SqlExecutor => ({
    async query(text, params) {
      const result = await executor.query(text, params);
      if (armed && text.includes("wr.document AS run_document")) {
        armed = false;
        await afterRead(executor);
      }
      return result;
    },
  });
  return {
    ...observe(client),
    transaction: (work) => client.transaction((tx) => work(observe(tx))),
  };
}

export function registerWorkflowRunContracts(harness: PostgresContractHarness): void {
  for (const method of ["snapshot", "branches"] as const) {
    test(`[${method === "snapshot" ? "WR08" : "WR09"}] ${method} reads stay consistent while another pool commits between header and events`, async () => {
      await harness.withDatabase(async (database) => {
        await saveGraph(new PostgresWorkflowGraphStore(database.client), graph());
        const store = new PostgresWorkflowRunStore(database.client);
        await store.createRun({ run: run(), idempotencyKey: "base-1" });
        const branches = [1, 2].map((number) => run({
          runId: `branch-run-${number}`,
          branch: { branchId: `branch-${number}`, baseRunId: "run-1", rootBlockId: "input", rerunMode: "downstream", reusedBlocks: [] },
        }));
        const initial = await Promise.all(branches.map((branch) => store.createRun({ run: branch, idempotencyKey: branch.runId })));
        const writerPool = database.createPool(1);
        try {
          // A locking read must fail this test instead of hanging the interleaving.
          await writerPool.query("SET statement_timeout = '5s'");
          const writer = new PostgresWorkflowRunStore(createPgSqlClient(writerPool));
          const committed: WorkflowRunSnapshot[] = [];
          const reader = new PostgresWorkflowRunStore(afterRunHeader(database.client, async () => {
            for (const branch of branches) {
              committed.push(await writer.appendEvent({
                projectId: "project-1", runId: branch.runId,
                event: { type: "run_started", eventId: `started-${branch.runId}`, observedAt: "2026-07-31T12:00:01.000Z" },
              }));
            }
          }));
          const read = (target: PostgresWorkflowRunStore) => method === "snapshot"
            ? target.getRunSnapshot("project-1", branches[0]!.runId).then((snapshot) => [snapshot])
            : target.listBranchRuns("project-1", "run-1");
          assert.deepEqual(await read(reader), method === "snapshot" ? initial.slice(0, 1) : initial);
          assert.equal(committed.length, 2, "both writers must commit before the event read resumes");
          assert.deepEqual(await read(store), method === "snapshot" ? committed.slice(0, 1) : committed);
        } finally {
          await writerPool.end();
        }
      });
    });
  }

  test("[WR10] complete event reads reject a durable event beyond the stored projection", async () => {
    await harness.withDatabase(async (database) => {
      await saveGraph(new PostgresWorkflowGraphStore(database.client), graph());
      const store = new PostgresWorkflowRunStore(database.client);
      await store.createRun({ run: run(), idempotencyKey: "base-1" });
      const branch = run({
        runId: "branch-run-1",
        branch: { branchId: "branch-1", baseRunId: "run-1", rootBlockId: "input", rerunMode: "downstream", reusedBlocks: [] },
      });
      await store.createRun({ run: branch, idempotencyKey: "branch-1" });
      const event = createWorkflowRunEvent(branch.runId, 1, {
        type: "run_started", eventId: "unprojected-start", observedAt: "2026-07-31T12:00:01.000Z",
      });
      await database.pool.query(
        `INSERT INTO workflow_run_event (project_id, run_id, sequence, event_id, event, event_hash, observed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [branch.projectId, branch.runId, event.sequence, event.eventId, event, event.eventHash, event.observedAt],
      );
      const isProjectionError = (error: unknown) => error instanceof PostgresCodecError && error.field === "workflow_run.snapshot";
      await assert.rejects(store.getRunSnapshot("project-1", branch.runId), isProjectionError);
      await assert.rejects(store.listBranchRuns("project-1", "run-1"), isProjectionError);
      await assert.rejects(store.createRun({ run: branch, idempotencyKey: "branch-1" }), isProjectionError);
    });
  });

  test("[WR11] create replay excludes an append between its header and event reads", async () => {
    await harness.withDatabase(async (database) => {
      await saveGraph(new PostgresWorkflowGraphStore(database.client), graph());
      const store = new PostgresWorkflowRunStore(database.client);
      const input = { run: run(), idempotencyKey: "start-1" };
      const initial = await store.createRun(input);
      const writerPool = database.createPool(1);
      let append: Promise<{ snapshot: WorkflowRunSnapshot } | { error: unknown }> | undefined;
      try {
        await writerPool.query("SET statement_timeout = '10s'");
        const writerPid = (await writerPool.query("SELECT pg_backend_pid() AS pid")).rows[0].pid as number;
        const writer = new PostgresWorkflowRunStore(createPgSqlClient(writerPool));
        let finished = false;
        const reader = new PostgresWorkflowRunStore(afterRunHeader(database.client, async (tx) => {
          const readerPid = (await tx.query("SELECT pg_backend_pid() AS pid")).rows[0]!["pid"] as number;
          append = writer.appendEvent({
            projectId: "project-1", runId: "run-1",
            event: { type: "run_started", eventId: "concurrent-start", observedAt: "2026-07-31T12:00:01.000Z" },
          }).then((snapshot) => { finished = true; return { snapshot }; }, (error: unknown) => { finished = true; return { error }; });
          let blocked = false;
          await waitForCondition(async () => {
            blocked = (await database.pool.query("SELECT $1 = ANY(pg_blocking_pids($2)) AS blocked", [readerPid, writerPid])).rows[0].blocked === true;
            return blocked || finished;
          }, () => "append neither waited for the replay nor completed");
          assert.equal(blocked, true, "the replay must hold the run stable until both reads finish");
          assert.equal(finished, false);
        }));
        assert.deepEqual(await reader.createRun(input), initial);
        assert.ok(append);
        const result = await append;
        if ("error" in result) throw result.error;
        assert.equal(result.snapshot.highWaterSequence, 1);
        assert.deepEqual(await store.getRunSnapshot("project-1", "run-1"), result.snapshot);
      } finally {
        await append;
        await writerPool.end();
      }
    });
  });

  test("[WR01] creates, replays, and recovers a queued run pinned to one graph revision", async () => {
    await harness.withDatabase(async (database) => {
      await saveGraph(new PostgresWorkflowGraphStore(database.client), graph());
      const store = new PostgresWorkflowRunStore(database.client);
      const initial = await store.createRun({ run: run(), idempotencyKey: "start-1" });
      const replay = await store.createRun({ run: run(), idempotencyKey: "start-1" });

      assert.equal(initial.status, "queued");
      assert.deepEqual(replay, initial);
      assert.deepEqual(await new PostgresWorkflowRunStore(database.client).getRunSnapshot(
        "project-1",
        "run-1",
      ), initial);
      assert.deepEqual(await store.listRunEvents("project-1", "run-1"), []);
      const counts = await database.pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM workflow_run) AS runs,
           (SELECT COUNT(*)::int FROM workflow_run_event) AS events,
           (SELECT COUNT(*)::int FROM workflow_run_start_idempotency) AS starts`,
      );
      assert.deepEqual(counts.rows[0], { runs: 1, events: 0, starts: 1 });
    });
  });

  test("[WR02] executes through PostgreSQL and reconstructs dependency outputs after restart", async () => {
    await harness.withDatabase(async (database) => {
      const graphStore = new PostgresWorkflowGraphStore(database.client);
      const document = graph();
      await saveGraph(graphStore, document);
      const runStore = new PostgresWorkflowRunStore(database.client, { tenantId: "tenant-1", boardId: "board-1" });
      await runStore.createRun({ run: run(), idempotencyKey: "start-1" });
      let eventId = 0;
      let time = Date.parse(NOW);
      const runtime = new WorkflowRunEngine({
        graphReader: graphStore,
        runStore,
        executor: { executeBlock: async (input) => output(input) },
        clock: { now: () => new Date(time += 1_000).toISOString() },
        mintEventId: () => `event-${++eventId}`,
      });

      const snapshot = await runtime.execute("project-1", "run-1");
      assert.equal(snapshot.status, "succeeded");
      assert.deepEqual(
        snapshot.blocks.find((block) => block.blockId === "prototype")?.attempts[0]?.outputs,
        [{
          portId: "artifact",
          context: { kind: "artifact-revision", value: { revisionId: "prototype-revision-1" } },
        }],
      );
      assert.deepEqual(
        await new PostgresWorkflowRunStore(database.client).getRunSnapshot("project-1", "run-1"),
        snapshot,
      );
      assert.deepEqual(
        (await runStore.listRunEvents("project-1", "run-1")).map((event) => event.sequence),
        [1, 2, 3, 4, 5, 6],
      );
      const webhookEvents = await database.pool.query(
        `SELECT event_type, payload FROM outbox_event
         WHERE project_id = 'project-1' AND event_type LIKE 'workflow.%'
         ORDER BY sequence ASC`,
      );
      assert.deepEqual(webhookEvents.rows.map((row) => row["event_type"]), [
        "workflow.run.created.v1",
        "workflow.run.started.v1",
        "workflow.block.started.v1",
        "workflow.block.succeeded.v1",
        "workflow.block.started.v1",
        "workflow.block.succeeded.v1",
        "workflow.run.succeeded.v1",
      ]);
      assert.equal(webhookEvents.rows.at(-1)?.["payload"]?.status, "succeeded");
      assert.deepEqual(
        (await runStore.listRunEvents("project-1", "run-1", 4)).map((event) => event.sequence),
        [5, 6],
      );
    });
  });

  test("[WR03] isolates Projects and rejects changed start or event idempotency reuse", async () => {
    await harness.withDatabase(async (database) => {
      const graphStore = new PostgresWorkflowGraphStore(database.client);
      await saveGraph(graphStore, graph());
      await saveGraph(graphStore, graph({
        projectId: "project-2",
        boardId: "board-2",
        createdBy: "human-2",
        updatedBy: "human-2",
      }));
      const store = new PostgresWorkflowRunStore(database.client);
      await store.createRun({ run: run(), idempotencyKey: "start-1" });
      await expectCode(
        store.createRun({ run: run({ graphVersion: 2 }), idempotencyKey: "start-1" }),
        "conflicting_record",
      );
      await store.createRun({
        run: run({ projectId: "project-2", createdBy: "human-2" }),
        idempotencyKey: "start-1",
      });
      assert.equal((await store.getRunSnapshot("project-1", "run-1"))?.run.createdBy, "human-1");
      assert.equal((await store.getRunSnapshot("project-2", "run-1"))?.run.createdBy, "human-2");

      const started = {
        projectId: "project-1",
        runId: "run-1",
        event: { type: "run_started", eventId: "event-1", observedAt: "2026-07-31T12:00:01.000Z" } as const,
      };
      await store.appendEvent(started);
      assert.equal((await store.appendEvent(started)).highWaterSequence, 1);
      await expectCode(store.appendEvent({
        ...started,
        event: {
          type: "run_cancel_requested",
          eventId: "event-1",
          observedAt: "2026-07-31T12:00:01.000Z",
          requestedBy: "human-1",
        },
      }), "conflicting_record");
    });
  });

  test("[WR04] concurrent independent block starts serialize into one gap-free event stream", async () => {
    await harness.withDatabase(async (database) => {
      const document = graph({
        blocks: [
          { blockId: "a", kind: "input", label: "A", position: { x: 0, y: 0 }, config: { text: "A" } },
          { blockId: "b", kind: "input", label: "B", position: { x: 120, y: 0 }, config: { text: "B" } },
        ],
        edges: [],
      });
      await saveGraph(new PostgresWorkflowGraphStore(database.client), document);
      const first = new PostgresWorkflowRunStore(database.client);
      await first.createRun({ run: run(), idempotencyKey: "start-1" });
      await first.appendEvent({
        projectId: "project-1",
        runId: "run-1",
        event: { type: "run_started", eventId: "event-1", observedAt: "2026-07-31T12:00:01.000Z" },
      });
      const secondPool = database.createPool(2);
      try {
        const second = new PostgresWorkflowRunStore(createPgSqlClient(secondPool));
        await Promise.all([
          first.appendEvent({
            projectId: "project-1",
            runId: "run-1",
            event: {
              type: "block_started",
              eventId: "event-a",
              observedAt: "2026-07-31T12:00:02.000Z",
              blockId: "a",
              attemptNumber: 1,
            },
          }),
          second.appendEvent({
            projectId: "project-1",
            runId: "run-1",
            event: {
              type: "block_started",
              eventId: "event-b",
              observedAt: "2026-07-31T12:00:02.000Z",
              blockId: "b",
              attemptNumber: 1,
            },
          }),
        ]);
        const events = await first.listRunEvents("project-1", "run-1");
        assert.deepEqual(events.map((event) => event.sequence), [1, 2, 3]);
        assert.deepEqual(
          new Set(events.slice(1).map((event) => event.type === "block_started" && event.blockId)),
          new Set(["a", "b"]),
        );
      } finally {
        await secondPool.end();
      }
    });
  });

  test("[WR05] a late projection write failure rolls back the immutable event", async () => {
    await harness.withDatabase(async (database) => {
      await saveGraph(new PostgresWorkflowGraphStore(database.client), graph());
      const store = new PostgresWorkflowRunStore(database.client);
      await store.createRun({ run: run(), idempotencyKey: "start-1" });
      const faultClient: SqlClient = {
        query: database.client.query.bind(database.client),
        transaction: (action) => database.client.transaction((tx) => action({
          query(text, params) {
            if (/^\s*UPDATE workflow_run/u.test(text)) throw new Error("injected run projection failure");
            return tx.query(text, params);
          },
        })),
      };
      await assert.rejects(
        new PostgresWorkflowRunStore(faultClient).appendEvent({
          projectId: "project-1",
          runId: "run-1",
          event: {
            type: "run_started",
            eventId: "event-1",
            observedAt: "2026-07-31T12:00:01.000Z",
          },
        }),
        /injected run projection failure/u,
      );
      assert.equal((await store.getRunSnapshot("project-1", "run-1"))?.highWaterSequence, 0);
      assert.deepEqual(await store.listRunEvents("project-1", "run-1"), []);

      await database.pool.query(
        `UPDATE workflow_run
         SET snapshot = jsonb_set(snapshot, '{status}', '"succeeded"'::jsonb),
             status = 'succeeded'`,
      );
      await assert.rejects(
        store.getRunSnapshot("project-1", "run-1"),
        (error: unknown) => error instanceof PostgresCodecError
          && error.field === "workflow_run.snapshot",
      );
    });
  });

  test("[WR06] execution leases renew, release, reclaim, and fence stale worker events", async () => {
    await harness.withDatabase(async (database) => {
      await saveGraph(new PostgresWorkflowGraphStore(database.client), graph());
      const store = new PostgresWorkflowRunStore(database.client);
      await store.createRun({ run: run(), idempotencyKey: "start-1" });
      const now = new Date(Math.max(Date.now(), Date.parse(NOW) + 1_000));
      const first = await store.claimRun({
        projectId: "project-1",
        owner: "worker-1",
        leaseToken: "lease-1",
        now: now.toISOString(),
        leaseUntil: new Date(now.getTime() + 5_000).toISOString(),
      });
      assert.ok(first);
      assert.equal(first.lease.leaseVersion, 1);
      assert.equal(await store.claimRun({
        projectId: "project-1",
        owner: "worker-2",
        leaseToken: "lease-2",
        now: now.toISOString(),
        leaseUntil: new Date(now.getTime() + 5_000).toISOString(),
      }), undefined);

      const heartbeatAt = new Date(now.getTime() + 1_000).toISOString();
      const heartbeat = await store.heartbeatRun({
        projectId: "project-1",
        runId: "run-1",
        leaseToken: first.lease.leaseToken,
        leaseVersion: first.lease.leaseVersion,
        now: heartbeatAt,
        leaseUntil: new Date(now.getTime() + 10_000).toISOString(),
      });
      assert.equal(heartbeat.heartbeatAt, heartbeatAt);
      await store.appendClaimedEvent({
        projectId: "project-1",
        runId: "run-1",
        leaseToken: heartbeat.leaseToken,
        leaseVersion: heartbeat.leaseVersion,
        event: { type: "run_started", eventId: "event-1", observedAt: heartbeatAt },
      });
      await store.releaseRun({
        projectId: "project-1",
        runId: "run-1",
        leaseToken: heartbeat.leaseToken,
        leaseVersion: heartbeat.leaseVersion,
      });

      const secondNow = new Date(now.getTime() + 2_000);
      const second = await store.claimRun({
        projectId: "project-1",
        owner: "worker-2",
        leaseToken: "lease-2",
        now: secondNow.toISOString(),
        leaseUntil: new Date(secondNow.getTime() + 5_000).toISOString(),
      });
      assert.ok(second);
      assert.equal(second.lease.leaseVersion, 2);
      await expectCode(store.appendClaimedEvent({
        projectId: "project-1",
        runId: "run-1",
        leaseToken: heartbeat.leaseToken,
        leaseVersion: heartbeat.leaseVersion,
        event: {
          type: "block_started",
          eventId: "stale-event",
          observedAt: secondNow.toISOString(),
          blockId: "input",
          attemptNumber: 1,
        },
      }), "lease_fenced");
      const snapshot = await store.appendClaimedEvent({
        projectId: "project-1",
        runId: "run-1",
        leaseToken: second.lease.leaseToken,
        leaseVersion: second.lease.leaseVersion,
        event: {
          type: "block_started",
          eventId: "event-2",
          observedAt: secondNow.toISOString(),
          blockId: "input",
          attemptNumber: 1,
        },
      });
      assert.equal(snapshot.highWaterSequence, 2);
    });
  });

  test("[WR07] branch lineage survives restart and one append-only promote decision wins", async () => {
    await harness.withDatabase(async (database) => {
      const graphStore = new PostgresWorkflowGraphStore(database.client);
      const document = graph();
      await saveGraph(graphStore, document);
      const runStore = new PostgresWorkflowRunStore(database.client);
      await runStore.createRun({ run: run(), idempotencyKey: "base-1" });
      let eventId = 0;
      let time = Date.parse(NOW);
      const runtime = new WorkflowRunEngine({
        graphReader: graphStore,
        runStore,
        executor: { executeBlock: async (input) => output(input) },
        clock: { now: () => new Date(time += 1_000).toISOString() },
        mintEventId: () => `event-branch-${++eventId}`,
      });
      const base = await runtime.execute("project-1", "run-1");
      const input = base.blocks.find((block) => block.blockId === "input")!;
      const branchRun = run({
        runId: "run-branch-1",
        createdAt: "2026-07-31T12:00:06.000Z",
        branch: {
          branchId: "branch-1",
          baseRunId: "run-1",
          rootBlockId: "prototype",
          rerunMode: "local",
          reusedBlocks: [{
            blockId: "input",
            sourceRunId: "run-1",
            sourceAttemptNumber: 1,
            outputs: structuredClone(input.attempts[0]!.outputs!),
          }],
          modelRoute: { providerId: "provider-2", modelId: "model-2", displayName: "Model Two" },
        },
      });
      await runStore.createRun({ run: branchRun, idempotencyKey: "branch-1" });
      const completed = await runtime.execute("project-1", "run-branch-1");
      assert.equal(completed.status, "succeeded");
      assert.equal(completed.blocks.find((block) => block.blockId === "input")?.reusedFrom?.sourceRunId, "run-1");
      assert.equal((await new PostgresWorkflowRunStore(database.client).getRunSnapshot("project-1", "run-branch-1"))?.run.branch?.modelRoute?.modelId, "model-2");
      assert.deepEqual(
        (await new PostgresWorkflowRunStore(database.client).listBranchRuns("project-1", "run-1")).map((item) => item.run.runId),
        ["run-branch-1"],
      );

      const decisions = new PostgresWorkflowBranchDecisionStore(database.client);
      const decision = {
        decisionId: "decision-1",
        projectId: "project-1",
        branchId: "branch-1",
        runId: "run-branch-1",
        decision: "promoted" as const,
        decidedBy: "human-1",
        decidedAt: "2026-07-31T12:02:00.000Z",
      };
      assert.deepEqual(await decisions.decide({ decision, idempotencyKey: "decide-1" }), decision);
      assert.deepEqual(await decisions.decide({ decision, idempotencyKey: "decide-1" }), decision);
      await assert.rejects(decisions.decide({
        decision: { ...decision, decisionId: "decision-2", decision: "discarded" },
        idempotencyKey: "decide-2",
      }), (error: unknown) => error instanceof WorkflowBranchDecisionStoreError && error.code === "conflicting_record");
      assert.deepEqual(await new PostgresWorkflowBranchDecisionStore(database.client).getDecision("project-1", "branch-1"), decision);
    });
  });
}
