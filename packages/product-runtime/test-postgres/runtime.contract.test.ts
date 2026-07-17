import assert from "node:assert/strict";
import { test } from "node:test";

import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { Pool } from "pg";

import {
  createPostgresRuntimeComposition,
  ProductRuntime,
  type PostgresRuntimeHttpFactory,
  type PostgresRuntimePool,
  type ProductRuntimeConfig,
} from "../src/index.js";

const POSTGRES_IMAGE = "postgres:16.14-alpine3.24";

type LifecycleHandler = (raw: unknown) => Promise<ApiHandlerResponse>;
interface ApiHandlerResponse {
  statusCode: number;
  body: unknown;
}

function objectBody(response: ApiHandlerResponse): Record<string, unknown> {
  if (typeof response.body !== "object" || response.body === null || Array.isArray(response.body)) {
    throw new Error("expected object response body");
  }
  return response.body as Record<string, unknown>;
}

function taskAttemptBody(response: ApiHandlerResponse) {
  assert.equal(response.statusCode, 200);
  const body = objectBody(response);
  assert.ok("taskAttempt" in body);
  return body["taskAttempt"] as {
    task: { task: { id: string; status: string }; version: number };
    attempt: { attempt: { id: string } };
  };
}

async function waitForReadyTask(handler: LifecycleHandler, taskId: string) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const response = await handler({
      method: "GET",
      path: `/api/boards/board-demo/agent-tasks/${taskId}`,
    });
    const taskAttempt = taskAttemptBody(response);
    if (taskAttempt.task.task.status === "ready") return taskAttempt;
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`task ${taskId} did not become ready`);
}

test("real PostgreSQL runtime completes the deterministic local lifecycle", { timeout: 120_000 }, async () => {
  const container = await new PostgreSqlContainer(POSTGRES_IMAGE).start();
  let runtime: ProductRuntime<PostgresRuntimePool> | undefined;
  let verificationPool: Pool | undefined;
  try {
    const config: ProductRuntimeConfig = {
      nodeEnv: "test",
      host: "127.0.0.1",
      port: 3000,
      databaseUrl: container.getConnectionUri(),
      databasePoolSize: 4,
      tenantId: "tenant-demo",
      projectId: "project-demo",
      boardId: "board-demo",
      callerActorId: "human-demo",
      agentActorId: "agent-demo",
      providerId: "deterministic-fake-provider",
      modelOrAgentId: "deterministic-fake-v1",
      capabilityContractVersion: "v1",
      workerOwner: "runtime-smoke",
      workerLeaseMs: 5_000,
      workerHeartbeatMs: 500,
      workerIdleBackoffMs: 10,
      relayPollMs: 10,
      devAuthEnabled: true,
      providerMode: "fake",
    };
    let handler: LifecycleHandler | undefined;
    let readiness: (() => boolean) | undefined;
    let listening = false;
    const httpFactory: PostgresRuntimeHttpFactory = {
      async build(input) {
        handler = input.handler;
        readiness = input.isReady;
        return {
          async listen() {
            assert.equal(input.isReady(), false);
            listening = true;
          },
          async close() {
            listening = false;
          },
        };
      },
    };
    const composition = createPostgresRuntimeComposition(config, httpFactory);
    runtime = new ProductRuntime(composition);
    await runtime.start();
    assert.equal(listening, true);
    assert.equal(readiness?.(), true);
    assert.ok(handler);

    const createRequest = {
      method: "POST",
      path: "/api/boards/board-demo/agent-tasks",
      body: {
        capability: "layout",
        structuredIntent: { goal: "align" },
        selectionProjection: {
          selectedElementIds: [],
          pinnedContextRevisionId: "context-1",
          allowedOperationTypes: ["createElement"],
        },
        contextRevisionId: "context-1",
        baseBoardRevision: 0,
        visibility: "private",
        idempotencyKey: "runtime-smoke-create",
      },
    };
    const created = taskAttemptBody(await handler(createRequest));
    const replayed = taskAttemptBody(await handler(createRequest));
    assert.equal(replayed.task.task.id, created.task.task.id);
    assert.equal(replayed.attempt.attempt.id, created.attempt.attempt.id);

    const ready = await waitForReadyTask(handler, created.task.task.id);
    const events = await handler({
      method: "GET",
      path: `/api/boards/board-demo/agent-tasks/${created.task.task.id}/events?afterSequence=0`,
    });
    assert.equal(events.statusCode, 200);
    const eventsBody = objectBody(events);
    assert.ok(Array.isArray(eventsBody["events"]));
    const eventRecords = eventsBody["events"] as Array<{ eventType: string; sequence: number }>;
    assert.deepEqual(eventRecords.map((event) => event.eventType), [
      "agent.task.queued.v1",
      "agent.attempt.running.v1",
      "agent.attempt.completed.v1",
    ]);
    assert.deepEqual(
      eventRecords.map((event) => event.sequence),
      [...eventRecords].map((event) => event.sequence).sort((left, right) => left - right),
    );

    const candidateSets = await handler({
      method: "GET",
      path: `/api/boards/board-demo/agent-tasks/${created.task.task.id}/candidate-sets`,
    });
    assert.equal(candidateSets.statusCode, 200);
    const candidateSetsBody = objectBody(candidateSets);
    assert.ok(Array.isArray(candidateSetsBody["candidateSets"]));
    assert.equal(candidateSetsBody["candidateSets"].length, 1);

    for (const action of ["retry", "cancel"] as const) {
      const conflict: ApiHandlerResponse = await handler({
        method: "POST",
        path: `/api/boards/board-demo/agent-tasks/${created.task.task.id}/${action}`,
        body: { expectedVersion: ready.task.version - 1 },
      });
      assert.equal(conflict.statusCode, 409, action);
    }

    verificationPool = new Pool({ connectionString: config.databaseUrl });
    const artifacts = await verificationPool.query(
      `SELECT
        (SELECT COUNT(*)::int FROM schema_migrations WHERE version = 6) AS migration_v6,
        (SELECT COUNT(*)::int FROM agent_task WHERE task_id = $1) AS tasks,
        (SELECT COUNT(*)::int FROM agent_attempt WHERE task_id = $1) AS attempts,
        (SELECT COUNT(*)::int FROM candidate_set WHERE task_id = $1) AS candidate_sets,
        (SELECT COUNT(*)::int FROM outbox_event WHERE correlation_id = $1) AS events,
        (SELECT COUNT(*)::int FROM board_snapshot WHERE snapshot_id = 'snapshot:board-demo:0' AND board_sequence = 0) AS board_zero,
        (SELECT jsonb_array_length(payload->'proposedOperations') FROM candidate_revision WHERE candidate_set_id IN (SELECT candidate_set_id FROM candidate_set WHERE task_id = $1) LIMIT 1) AS proposed_operations`,
      [created.task.task.id],
    );
    assert.deepEqual(artifacts.rows[0], {
      migration_v6: 1,
      tasks: 1,
      attempts: 1,
      candidate_sets: 1,
      events: 3,
      board_zero: 1,
      proposed_operations: 1,
    });

    const shutdownStarted = Date.now();
    await runtime.stop();
    assert.ok(Date.now() - shutdownStarted < 5_000);
    assert.equal(listening, false);
    assert.equal(readiness?.(), false);
  } finally {
    await runtime?.stop();
    await verificationPool?.end();
    await container.stop();
  }
});
