import assert from "node:assert/strict";
import test from "node:test";

import type {
  ClaimedWorkflowSchedule,
  CompleteWorkflowScheduleTriggerInput,
} from "@societas/persistence-postgres";
import {
  InMemoryWorkflowRunStore,
  type WorkflowGraphDocument,
} from "@societas/workflow-graph";

import { WorkflowScheduleWorker } from "../src/index.js";

const GRAPH: WorkflowGraphDocument = {
  graphId: "graph-1",
  projectId: "project-1",
  boardId: "board-1",
  version: 3,
  blocks: [{ blockId: "input", kind: "input", label: "Brief", position: { x: 0, y: 0 }, config: { text: "Refresh" } }],
  edges: [],
  createdBy: "owner-1",
  updatedBy: "editor-1",
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-02T01:00:00.000Z",
};

function claimed(graphId = "graph-1"): ClaimedWorkflowSchedule {
  return {
    tenantId: "tenant-1",
    projectId: "project-1",
    scheduleId: "schedule-1",
    graphId,
    name: "Hourly refresh",
    cadence: { kind: "custom", intervalMinutes: 60, startsAt: "2026-08-02T00:00:00.000Z" },
    policy: { maxParallelism: 3, maxAttemptsPerBlock: 2 },
    status: "active",
    nextRunAt: "2026-08-02T02:00:00.000Z",
    createdBy: "owner-1",
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedBy: "owner-1",
    updatedAt: "2026-08-01T00:00:00.000Z",
    leaseToken: "worker-1:lease-1",
    leaseUntil: "2026-08-02T02:01:00.000Z",
  };
}

test("pins the current graph into one deterministic queued Run and advances from actual trigger time", async () => {
  const graphReader = {
    async getCurrentGraph(projectId: string, graphId: string) {
      return projectId === GRAPH.projectId && graphId === GRAPH.graphId ? structuredClone(GRAPH) : undefined;
    },
    async getGraphRevision(projectId: string, graphId: string, version: number) {
      return projectId === GRAPH.projectId && graphId === GRAPH.graphId && version === GRAPH.version
        ? structuredClone(GRAPH)
        : undefined;
    },
  };
  const runs = new InMemoryWorkflowRunStore(graphReader);
  let due: ClaimedWorkflowSchedule | undefined = claimed();
  const completed: CompleteWorkflowScheduleTriggerInput[] = [];
  const worker = new WorkflowScheduleWorker({
    schedules: {
      async claimDueSchedule() {
        const current = due;
        due = undefined;
        return current;
      },
      async completeTrigger(input) { completed.push(input); },
    },
    graphs: graphReader,
    runs,
    tenantId: "tenant-1",
    projectId: "project-1",
    actorId: "agent-1",
    owner: "worker-1",
    pollMs: 1_000,
    leaseMs: 60_000,
    now: () => "2026-08-02T02:42:00.000Z",
    newId: () => "lease-1",
  });
  assert.equal(await worker.runOnce(), 1);
  assert.equal(completed.length, 1);
  assert.equal(completed[0]?.nextRunAt, "2026-08-02T03:00:00.000Z");
  assert.equal(completed[0]?.triggeredAt, "2026-08-02T02:42:00.000Z");
  assert.equal(completed[0]?.result.status, "run_created");
  const runId = completed[0]?.result.status === "run_created" ? completed[0].result.runId : "";
  const snapshot = await runs.getRunSnapshot("project-1", runId);
  assert.equal(snapshot?.run.graphVersion, 3);
  assert.equal(snapshot?.run.createdAt, "2026-08-02T02:00:00.000Z");
  assert.deepEqual(snapshot?.run.policy, { maxParallelism: 3, maxAttemptsPerBlock: 2 });
});

test("records a visible failed occurrence when the graph is missing", async () => {
  let due: ClaimedWorkflowSchedule | undefined = claimed("missing-graph");
  let completion: CompleteWorkflowScheduleTriggerInput | undefined;
  const worker = new WorkflowScheduleWorker({
    schedules: {
      async claimDueSchedule() { const current = due; due = undefined; return current; },
      async completeTrigger(input) { completion = input; },
    },
    graphs: { async getCurrentGraph() { return undefined; } },
    runs: { async createRun() { throw new Error("must not create a Run"); } },
    tenantId: "tenant-1",
    projectId: "project-1",
    actorId: "agent-1",
    owner: "worker-1",
    pollMs: 1_000,
    leaseMs: 60_000,
    now: () => "2026-08-02T02:42:00.000Z",
    newId: () => "lease-1",
  });
  assert.equal(await worker.runOnce(), 1);
  assert.deepEqual(completion?.result, { status: "failed", errorCode: "workflow_graph_not_found" });
});

test("reuses existing run and advances nextRunAt when createRun throws conflicting_record after a graph edit", async () => {
  let version = 3;
  const graphReader = {
    async getCurrentGraph(projectId: string, graphId: string) {
      return projectId === GRAPH.projectId && graphId === GRAPH.graphId
        ? { ...structuredClone(GRAPH), version }
        : undefined;
    },
    async getGraphRevision(projectId: string, graphId: string, rev: number) {
      return projectId === GRAPH.projectId && graphId === GRAPH.graphId && (rev === 3 || rev === 4)
        ? { ...structuredClone(GRAPH), version: rev }
        : undefined;
    },
  };
  const runs = new InMemoryWorkflowRunStore(graphReader);
  let completeCount = 0;
  const completed: CompleteWorkflowScheduleTriggerInput[] = [];
  let due: ClaimedWorkflowSchedule | undefined = claimed();
  const worker = new WorkflowScheduleWorker({
    schedules: {
      async claimDueSchedule() {
        const current = due;
        due = undefined;
        return current;
      },
      async completeTrigger(input) {
        completeCount += 1;
        if (completeCount === 1) throw new Error("lease expired before completeTrigger committed");
        completed.push(input);
      },
    },
    graphs: graphReader,
    runs: {
      createRun: async (input) => {
        try {
          return await runs.createRun(input);
        } catch (error) {
          throw Object.assign(new Error(error instanceof Error ? error.message : String(error)), { code: "conflicting_record" });
        }
      },
      getRunSnapshot: (projectId, runId) => runs.getRunSnapshot(projectId, runId),
    },
    tenantId: "tenant-1",
    projectId: "project-1",
    actorId: "agent-1",
    owner: "worker-1",
    pollMs: 1_000,
    leaseMs: 60_000,
    now: () => "2026-08-02T02:42:00.000Z",
    newId: () => "lease-1",
  });

  // First trigger creates the run at graph version 3, then fails before completeTrigger commits.
  await assert.rejects(() => worker.runOnce(), /lease expired/);

  // Graph is edited to version 4 before the schedule is redelivered.
  version = 4;
  due = claimed();
  assert.equal(await worker.runOnce(), 1);
  assert.equal(completed.length, 1);
  assert.equal(completed[0]?.nextRunAt, "2026-08-02T03:00:00.000Z");
  assert.equal(completed[0]?.result.status, "run_created");
  if (completed[0]?.result.status === "run_created") {
    assert.equal(completed[0].result.graphVersion, 3);
  }
});

test("records failed trigger and advances nextRunAt when conflicting_record has no reusable run", async () => {
  let due: ClaimedWorkflowSchedule | undefined = claimed();
  let completion: CompleteWorkflowScheduleTriggerInput | undefined;
  const worker = new WorkflowScheduleWorker({
    schedules: {
      async claimDueSchedule() { const current = due; due = undefined; return current; },
      async completeTrigger(input) { completion = input; },
    },
    graphs: { async getCurrentGraph() { return structuredClone(GRAPH); } },
    runs: {
      async createRun() {
        throw Object.assign(new Error("idempotency conflict"), { code: "conflicting_record" });
      },
      async getRunSnapshot() { return undefined; },
    },
    tenantId: "tenant-1",
    projectId: "project-1",
    actorId: "agent-1",
    owner: "worker-1",
    pollMs: 1_000,
    leaseMs: 60_000,
    now: () => "2026-08-02T02:42:00.000Z",
    newId: () => "lease-1",
  });
  assert.equal(await worker.runOnce(), 1);
  assert.equal(completion?.nextRunAt, "2026-08-02T03:00:00.000Z");
  assert.deepEqual(completion?.result, { status: "failed", errorCode: "workflow_schedule_run_conflict", graphVersion: 3 });
});

test("WorkflowScheduleWorker run() catches transient DB errors with backoff instead of crashing", async () => {
  let polls = 0;
  let errors = 0;
  const worker = new WorkflowScheduleWorker({
    schedules: {
      async claimDueSchedule() {
        polls += 1;
        if (polls === 1) throw new Error("transient postgres connection reset");
        await worker.stop();
        return undefined;
      },
      async completeTrigger() {},
    },
    graphs: { async getCurrentGraph() { return undefined; } },
    runs: { async createRun() { throw new Error("unused"); } },
    tenantId: "tenant-1",
    projectId: "project-1",
    actorId: "agent-1",
    owner: "worker-1",
    pollMs: 10,
    maxBackoffMs: 20,
    leaseMs: 60_000,
    onError: () => { errors += 1; },
  });
  await worker.run();
  assert.equal(polls, 2);
  assert.equal(errors, 1);
});
