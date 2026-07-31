import assert from "node:assert/strict";
import { test } from "node:test";

import {
  InMemoryWorkflowRunStore,
  WorkflowRunEngine,
  type WorkflowBlockExecutionInput,
  type WorkflowGraphDocument,
  type WorkflowPortOutput,
  type WorkflowRunSnapshot,
} from "@societas/workflow-graph";

import { createWorkflowRunHandler } from "../src/index.js";

const NOW = "2026-07-31T13:00:00.000Z";

function graph(complete = true): WorkflowGraphDocument {
  return {
    graphId: "graph-1",
    projectId: "project-1",
    boardId: "board-1",
    version: 1,
    blocks: complete
      ? [{
          blockId: "input",
          kind: "input",
          label: "Brief",
          position: { x: 0, y: 0 },
          config: { text: "Build a dashboard" },
        }]
      : [{
          blockId: "prototype",
          kind: "prototype",
          label: "Prototype",
          position: { x: 0, y: 0 },
          config: { intent: "Build a dashboard" },
        }],
    edges: [],
    createdBy: "human-1",
    updatedBy: "human-1",
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function output(input: WorkflowBlockExecutionInput): WorkflowPortOutput[] {
  if (input.block.kind !== "input") throw new Error("unexpected block");
  return [{ portId: "value", context: { kind: "text", value: input.block.config.text } }];
}

function setup(document = graph(), authorized = true) {
  const graphReader = {
    async getCurrentGraph(projectId: string, graphId: string) {
      return projectId === document.projectId && graphId === document.graphId
        ? structuredClone(document)
        : undefined;
    },
    async getGraphRevision(projectId: string, graphId: string, version: number) {
      return projectId === document.projectId && graphId === document.graphId && version === document.version
        ? structuredClone(document)
        : undefined;
    },
  };
  const store = new InMemoryWorkflowRunStore(graphReader);
  let time = Date.parse(NOW);
  let event = 0;
  const clock = { now: () => new Date(time += 1_000).toISOString() };
  const engine = new WorkflowRunEngine({
    graphReader,
    runStore: store,
    executor: { executeBlock: async (input) => output(input) },
    clock,
    mintEventId: () => `event-${++event}`,
  });
  const handle = createWorkflowRunHandler({ graphReader, runStore: store, engine }, {
    projectId: "project-1",
    actorId: "human-1",
    authorizeProject: () => authorized,
  }, clock);
  return { handle, store, engine };
}

function snapshot(response: { body: unknown }): WorkflowRunSnapshot {
  return (response.body as { snapshot: WorkflowRunSnapshot }).snapshot;
}

test("creates one queued Run pinned to the current graph and replays write-free", async () => {
  const { handle, store } = setup();
  const request = {
    method: "POST",
    path: "/api/projects/project-1/workflows/graph-1/runs",
    body: { idempotencyKey: "run-1", maxParallelism: 3, maxAttemptsPerBlock: 2 },
  };
  const created = await handle(request);
  const replay = await handle(request);

  assert.equal(created.statusCode, 202);
  assert.equal(replay.statusCode, 200);
  assert.deepEqual(snapshot(replay), snapshot(created));
  assert.match(snapshot(created).run.runId, /^workflow-run:[a-f0-9]{24}$/u);
  assert.equal(snapshot(created).run.graphVersion, 1);
  assert.deepEqual(snapshot(created).run.policy, { maxParallelism: 3, maxAttemptsPerBlock: 2 });
  assert.deepEqual(await store.listRunEvents("project-1", snapshot(created).run.runId), []);
});

test("reads events, cancels a queued Run idempotently, and creates a retry Run", async () => {
  const { handle } = setup();
  const created = await handle({
    method: "POST",
    path: "/api/projects/project-1/workflows/graph-1/runs",
    body: { idempotencyKey: "run-1" },
  });
  const runId = snapshot(created).run.runId;
  const runPath = `/api/projects/project-1/workflow-runs/${encodeURIComponent(runId)}`;
  assert.equal((await handle({ method: "GET", path: runPath })).statusCode, 200);
  assert.deepEqual((await handle({ method: "GET", path: `${runPath}/events` })).body, {
    schemaVersion: 1,
    projectId: "project-1",
    runId,
    events: [],
  });

  const cancelRequest = {
    method: "POST",
    path: `${runPath}/cancel`,
    body: { idempotencyKey: "cancel-1" },
  };
  const cancelled = await handle(cancelRequest);
  const replayedCancel = await handle(cancelRequest);
  assert.equal(snapshot(cancelled).status, "cancelled");
  assert.equal(snapshot(replayedCancel).status, "cancelled");
  assert.deepEqual(
    ((await handle({ method: "GET", path: `${runPath}/events` })).body as {
      events: Array<{ type: string }>;
    }).events.map((event) => event.type),
    ["run_cancel_requested", "run_cancelled"],
  );
  assert.deepEqual(
    ((await handle({ method: "GET", path: `${runPath}/events?afterSequence=1` })).body as {
      events: Array<{ sequence: number }>;
    }).events.map((event) => event.sequence),
    [2],
  );
  assert.equal((await handle({
    method: "GET",
    path: `${runPath}/events?afterSequence=-1`,
  })).statusCode, 400);

  const retried = await handle({
    method: "POST",
    path: `${runPath}/retry`,
    body: { idempotencyKey: "retry-1" },
  });
  assert.equal(retried.statusCode, 202);
  assert.equal(snapshot(retried).status, "queued");
  assert.notEqual(snapshot(retried).run.runId, runId);
  assert.equal(snapshot(retried).run.graphVersion, 1);
});

test("rejects incomplete graphs, invalid policy, unauthorized Projects, and bad routes", async () => {
  const incomplete = setup(graph(false));
  const notRunnable = await incomplete.handle({
    method: "POST",
    path: "/api/projects/project-1/workflows/graph-1/runs",
    body: { idempotencyKey: "run-1" },
  });
  assert.equal(notRunnable.statusCode, 422);

  const valid = setup();
  assert.equal((await valid.handle({
    method: "POST",
    path: "/api/projects/project-1/workflows/graph-1/runs",
    body: { idempotencyKey: "run-1", maxParallelism: 33 },
  })).statusCode, 400);
  assert.equal((await valid.handle({
    method: "GET",
    path: "/api/projects/project-1/workflow-runs/%2F",
  })).statusCode, 404);
  assert.equal((await setup(graph(), false).handle({
    method: "POST",
    path: "/api/projects/project-1/workflows/graph-1/runs",
    body: { idempotencyKey: "run-1" },
  })).statusCode, 404);
});
