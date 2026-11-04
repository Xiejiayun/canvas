import assert from "node:assert/strict";
import { test } from "node:test";

import {
  InMemoryWorkflowBranchDecisionStore,
  InMemoryWorkflowRunStore,
  WorkflowRunEngine,
  type WorkflowBlockExecutionInput,
  type WorkflowGraphDocument,
  type WorkflowPortOutput,
  type WorkflowRunSnapshot,
} from "@societas/workflow-graph";

import { createWorkflowRunHandler } from "../src/index.js";
import type { WorkflowRunHandlerConfig } from "../src/workflow-run-handler.js";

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
  if (input.block.kind === "input") {
    return [{ portId: "value", context: { kind: "text", value: input.block.config.text } }];
  }
  if (input.block.kind === "prototype") {
    return [{ portId: "artifact", context: { kind: "artifact-revision", value: { revisionId: `${input.runId}:prototype` } } }];
  }
  throw new Error("unexpected block");
}

function setup(document = graph(), authorized = true, resolveModelRoutes?: WorkflowRunHandlerConfig["resolveModelRoutes"]) {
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
  const handle = createWorkflowRunHandler({
    graphReader,
    runStore: store,
    branchDecisions: new InMemoryWorkflowBranchDecisionStore(),
    engine,
  }, {
    projectId: "project-1",
    actorId: "human-1",
    authorizeProject: () => authorized,
    ...(resolveModelRoutes === undefined ? {} : { resolveModelRoutes }),
    modelRoutes: [
      { providerId: "provider-1", modelId: "model-1", displayName: "Model One" },
      { providerId: "provider-2", modelId: "model-2", displayName: "Model Two" },
    ],
  }, clock);
  return { handle, store, engine };
}

function snapshot(response: { body: unknown }): WorkflowRunSnapshot {
  return (response.body as { snapshot: WorkflowRunSnapshot }).snapshot;
}

test("account routes resolve lazily, replace service routes, and do not block disconnected history or cancellation", async () => {
  let reads = 0;
  let routes = [{ providerId: "account-model-connection", modelId: "personal-one", displayName: "Personal One" }];
  const { handle, engine } = setup(graph(), true, async () => { reads += 1; return routes; });
  const created = await handle({ method: "POST", path: "/api/projects/project-1/workflows/graph-1/runs", body: { idempotencyKey: "base" } });
  const base = snapshot(created).run.runId;
  assert.equal(reads, 0);
  await engine.execute("project-1", base);
  assert.deepEqual((await handle({ method: "GET", path: "/api/projects/project-1/workflow-models" })).body,
    { schemaVersion: 2, projectId: "project-1", models: routes, capabilities: { imageGeneration: { enabled: false } } });
  const path = `/api/projects/project-1/workflow-runs/${encodeURIComponent(base)}`;
  const branch = (idempotencyKey: string, modelId?: string) => handle({ method: "POST", path: `${path}/rerun`,
    body: { idempotencyKey, rootBlockId: "input", rerunMode: "local", ...(modelId === undefined ? {} : { modelId }) } });
  assert.equal((await branch("service-model", "model-1")).statusCode, 422);
  assert.deepEqual(snapshot(await branch("personal-model", "personal-one")).run.branch?.modelRoute, routes[0]);
  routes = [];
  assert.equal((await branch("disconnected-model", "personal-one")).statusCode, 422);
  const before = reads;
  assert.equal((await handle({ method: "GET", path })).statusCode, 200);
  assert.equal((await handle({ method: "GET", path: `${path}/events` })).statusCode, 200);
  const automatic = snapshot(await branch("current-model"));
  assert.equal((await handle({ method: "POST", path: `/api/projects/project-1/workflow-runs/${encodeURIComponent(automatic.run.runId)}/cancel`, body: { idempotencyKey: "cancel" } })).statusCode, 200);
  assert.equal(reads, before);
  let unauthorizedReads = 0;
  const denied = setup(graph(), false, async () => { unauthorizedReads += 1; return routes; });
  assert.equal((await denied.handle({ method: "GET", path: "/api/projects/project-1/workflow-models" })).statusCode, 404);
  assert.equal(unauthorizedReads, 0);
});

test("unavailable account routes return an actionable safe failure without disabling history", async () => {
  const { handle, engine } = setup(graph(), true, async () => { throw new Error("private provider failure"); });
  const created = await handle({ method: "POST", path: "/api/projects/project-1/workflows/graph-1/runs", body: { idempotencyKey: "base" } });
  const runId = snapshot(created).run.runId;
  await engine.execute("project-1", runId);
  const path = `/api/projects/project-1/workflow-runs/${encodeURIComponent(runId)}`;
  const models = await handle({ method: "GET", path: "/api/projects/project-1/workflow-models" });
  const branch = await handle({ method: "POST", path: `${path}/rerun`, body: { idempotencyKey: "branch", rootBlockId: "input", rerunMode: "local", modelId: "personal-model" } });
  for (const result of [models, branch]) {
    assert.equal(result.statusCode, 503);
    assert.equal((result.body as { rejection: { code: string } }).rejection.code, "workflow_model_unavailable");
    assert.doesNotMatch(JSON.stringify(result.body), /private provider failure/u);
  }
  assert.equal((await handle({ method: "GET", path })).statusCode, 200);
});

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

test("creates a model-routed branch, compares it, and records one terminal decision", async () => {
  const { handle, engine } = setup();
  const created = await handle({
    method: "POST",
    path: "/api/projects/project-1/workflows/graph-1/runs",
    body: { idempotencyKey: "base-run" },
  });
  const baseRunId = snapshot(created).run.runId;
  await engine.execute("project-1", baseRunId);

  const models = await handle({ method: "GET", path: "/api/projects/project-1/workflow-models" });
  assert.equal((models.body as { schemaVersion: number }).schemaVersion, 2);
  assert.deepEqual((models.body as { models: unknown[] }).models, [
    { providerId: "provider-1", modelId: "model-1", displayName: "Model One" },
    { providerId: "provider-2", modelId: "model-2", displayName: "Model Two" },
  ]);
  assert.deepEqual((models.body as { capabilities: unknown }).capabilities, { imageGeneration: { enabled: false } });
  const branched = await handle({
    method: "POST",
    path: `/api/projects/project-1/workflow-runs/${encodeURIComponent(baseRunId)}/rerun`,
    body: {
      idempotencyKey: "branch-run",
      rootBlockId: "input",
      rerunMode: "local",
      modelId: "model-2",
    },
  });
  assert.equal(branched.statusCode, 202);
  const branch = snapshot(branched);
  assert.equal(branch.run.branch?.baseRunId, baseRunId);
  assert.equal(branch.run.branch?.modelRoute?.modelId, "model-2");
  await engine.execute("project-1", branch.run.runId);

  const branchList = await handle({
    method: "GET",
    path: `/api/projects/project-1/workflow-runs/${encodeURIComponent(baseRunId)}/branches`,
  });
  assert.deepEqual(
    (branchList.body as { branches: WorkflowRunSnapshot[] }).branches.map((item) => item.run.runId),
    [branch.run.runId],
  );

  const compare = await handle({
    method: "GET",
    path: `/api/projects/project-1/workflow-runs/${encodeURIComponent(branch.run.runId)}/compare`,
  });
  assert.equal(compare.statusCode, 200);
  assert.equal((compare.body as { blocks: Array<{ outcome: string }> }).blocks[0]?.outcome, "unchanged");
  const promoteRequest = {
    method: "POST",
    path: `/api/projects/project-1/workflow-runs/${encodeURIComponent(branch.run.runId)}/promote`,
    body: { idempotencyKey: "promote-1" },
  };
  const promoted = await handle(promoteRequest);
  assert.equal((promoted.body as { decision: { decision: string } }).decision.decision, "promoted");
  assert.deepEqual(await handle(promoteRequest), promoted);
  assert.equal((await handle({
    method: "POST",
    path: `/api/projects/project-1/workflow-runs/${encodeURIComponent(branch.run.runId)}/discard`,
    body: { idempotencyKey: "discard-1" },
  })).statusCode, 409);

  assert.equal((await handle({
    method: "POST",
    path: `/api/projects/project-1/workflow-runs/${encodeURIComponent(baseRunId)}/rerun`,
    body: { idempotencyKey: "bad-model", rootBlockId: "input", rerunMode: "downstream", modelId: "missing" },
  })).statusCode, 422);
});

test("splits local rerun from downstream invalidation on a pinned graph", async () => {
  const document = graph();
  document.blocks.push({
    blockId: "prototype",
    kind: "prototype",
    label: "Prototype",
    position: { x: 220, y: 0 },
    config: { intent: "Build" },
  });
  document.edges.push({
    edgeId: "edge-1",
    sourceBlockId: "input",
    sourcePortId: "value",
    targetBlockId: "prototype",
    targetPortId: "instructions",
  });
  const { handle, engine } = setup(document);
  const created = await handle({ method: "POST", path: "/api/projects/project-1/workflows/graph-1/runs", body: { idempotencyKey: "base-chain" } });
  const baseRunId = snapshot(created).run.runId;
  await engine.execute("project-1", baseRunId);
  const rerun = async (rerunMode: "local" | "downstream") => snapshot(await handle({
    method: "POST",
    path: `/api/projects/project-1/workflow-runs/${encodeURIComponent(baseRunId)}/rerun`,
    body: { idempotencyKey: `chain-${rerunMode}`, rootBlockId: "input", rerunMode },
  }));
  const local = await rerun("local");
  const downstream = await rerun("downstream");
  assert.deepEqual(local.run.branch?.reusedBlocks.map((block) => block.blockId), ["prototype"]);
  assert.deepEqual(downstream.run.branch?.reusedBlocks, []);
  assert.equal((await engine.execute("project-1", local.run.runId)).blocks.find((block) => block.blockId === "prototype")?.reusedFrom?.sourceRunId, baseRunId);
  assert.deepEqual((await engine.execute("project-1", downstream.run.runId)).blocks.map((block) => [block.blockId, block.attempts.length]), [["input", 1], ["prototype", 1]]);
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
