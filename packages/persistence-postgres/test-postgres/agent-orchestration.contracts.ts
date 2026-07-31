import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  AgentPhaseNode,
  AgentRun,
  AgentRunObservation,
} from "@societas/agent-lifecycle-contracts";

import {
  AgentOrchestrationStoreError,
  createPgSqlClient,
  PostgresAgentOrchestrationStore,
  type CreateAgentOrchestrationRunInput,
  type SqlClient,
} from "../src/index.js";
import { createQueuedTaskInput, ensureQueuedLifecycleTask } from "./fixtures.js";
import type { PostgresContractHarness, TestDatabase } from "./harness.js";

const NOW = "2026-07-31T12:00:00.000Z";
const LATER = "2026-07-31T12:05:00.000Z";
const AUTHORIZED_PHASES = ["interpret", "code", "critique"] as const;

function node(
  nodeId: string,
  phase: AgentPhaseNode["phase"],
  role: AgentPhaseNode["role"],
  dependsOn: string[],
  parentNodeId?: string,
): AgentPhaseNode {
  return {
    nodeId,
    ...(parentNodeId === undefined ? {} : { parentNodeId }),
    phase,
    role,
    personaId: `persona-${role}`,
    objective: `Complete ${phase}`,
    dependsOn,
    inputs: [],
    outputs: [],
    sourceRefs: [],
    capabilities: ["read_context"],
    budgets: { maxTokens: 2_000, maxWallClockMs: 60_000, maxCostMicros: 0 },
    modelPolicyRef: "policy-default",
    modelRequirements: {
      capabilities: ["reasoning"],
      minimumContextTokens: 8_000,
      dataClass: "project_private",
    },
    reviewSubjectNodeIds: role === "reviewer" ? ["specialist"] : [],
    idempotencyKey: `node-${nodeId}`,
  };
}

function run(overrides: Partial<AgentRun> = {}): AgentRun {
  return {
    runId: "run-1",
    generationId: "generation-1",
    recipeId: "recipe-1",
    providerId: "router-1",
    rootNodeId: "planner",
    personas: [
      { personaId: "persona-planner", role: "planner", name: "Planner", description: "Plans work", capabilityTags: ["planning"] },
      { personaId: "persona-specialist", role: "specialist", name: "Specialist", description: "Builds output", capabilityTags: ["code"] },
      { personaId: "persona-reviewer", role: "reviewer", name: "Reviewer", description: "Reviews output", capabilityTags: ["review"] },
    ],
    modelPolicyRefs: ["policy-default"],
    maxRepairAttempts: 2,
    phaseDag: [
      node("planner", "interpret", "planner", []),
      node("specialist", "code", "specialist", ["planner"], "planner"),
      node("reviewer", "critique", "reviewer", ["specialist"], "planner"),
    ],
    status: "planned",
    createdAt: NOW,
    ...overrides,
  };
}

function observation(
  status: AgentRunObservation["status"] = "planned",
  updatedAt = NOW,
): AgentRunObservation {
  return {
    runId: "run-1",
    status,
    nodeObservations: [
      { nodeId: "planner", status: status === "planned" ? "queued" : "succeeded", attemptIds: status === "planned" ? [] : ["attempt-planner-1"], attemptRoutes: status === "planned" ? [] : [{ policyId: "policy-default", selectedModelId: "model-1", selectedProviderId: "provider-1", fallbackModelIds: [] }], progress: { completed: status === "planned" ? 0 : 1, total: 1, unit: "task", message: status === "planned" ? "Queued" : "Complete" }, usage: { inputTokens: status === "planned" ? 0 : 100, outputTokens: status === "planned" ? 0 : 100, costMicros: 0, wallClockMs: status === "planned" ? 0 : 1_000 }, outputRefs: [], updatedAt },
      { nodeId: "specialist", status: status === "planned" ? "blocked" : "running", attemptIds: status === "planned" ? [] : ["attempt-specialist-1"], attemptRoutes: status === "planned" ? [] : [{ policyId: "policy-default", selectedModelId: "model-1", selectedProviderId: "provider-1", fallbackModelIds: [] }], progress: { completed: 0, total: 1, unit: "task", message: status === "planned" ? "Waiting for planner" : "Building" }, usage: { inputTokens: status === "planned" ? 0 : 200, outputTokens: 0, costMicros: 0, wallClockMs: status === "planned" ? 0 : 2_000 }, outputRefs: [], updatedAt },
      { nodeId: "reviewer", status: "blocked", attemptIds: [], attemptRoutes: [], progress: { completed: 0, total: 1, unit: "task", message: "Waiting for specialist" }, usage: { inputTokens: 0, outputTokens: 0, costMicros: 0, wallClockMs: 0 }, outputRefs: [], updatedAt },
    ],
    sources: [],
    intermediateArtifacts: [],
    handoffs: [],
    findings: [],
    updatedAt,
  };
}

function createInput(
  overrides: Partial<CreateAgentOrchestrationRunInput> = {},
): CreateAgentOrchestrationRunInput {
  return {
    projectId: "project-1",
    boardId: "board-1",
    taskId: "task-1",
    authorizedPhases: [...AUTHORIZED_PHASES],
    run: run(),
    observation: observation(),
    actorId: "actor-1",
    idempotencyKey: "create-run-1",
    ...overrides,
  };
}

async function seedTask(database: TestDatabase, input = createQueuedTaskInput()): Promise<void> {
  await database.lifecycleFacade.createQueuedTask(input);
}

async function expectCode(
  action: Promise<unknown>,
  code: AgentOrchestrationStoreError["code"],
): Promise<void> {
  await assert.rejects(action, (error: unknown) => {
    assert.ok(error instanceof AgentOrchestrationStoreError);
    assert.equal(error.code, code);
    return true;
  });
}

export function registerAgentOrchestrationContracts(harness: PostgresContractHarness): void {
  test("[AO01] creates, replays, lists, and restart-recovers one Agent Run and observation", async () => {
    await harness.withDatabase(async (database) => {
      await seedTask(database);
      const store = new PostgresAgentOrchestrationStore(database.client);
      const input = createInput();
      const first = await store.createRun(input);
      const replay = await store.createRun(input);

      assert.deepEqual(replay, first);
      assert.equal(first.observationVersion, 1);
      assert.deepEqual(first.run, input.run);
      assert.deepEqual(first.observation, input.observation);
      assert.deepEqual(await store.getRun("project-1", "run-1"), first);
      assert.deepEqual(await store.getObservationRevision("project-1", "run-1", 1), first);
      assert.deepEqual(await store.listTaskRuns("project-1", "board-1", "task-1"), [first]);
      assert.deepEqual(await new PostgresAgentOrchestrationStore(database.client).getRun("project-1", "run-1"), first);

      const counts = await database.pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM agent_orchestration_run) AS runs,
           (SELECT COUNT(*)::int FROM agent_orchestration_observation_revision) AS observations,
           (SELECT COUNT(*)::int FROM agent_orchestration_save_idempotency) AS saves`,
      );
      assert.deepEqual(counts.rows[0], { runs: 1, observations: 1, saves: 1 });
    });
  });

  test("[AO02] advances observation by CAS, preserves history, and replays exactly", async () => {
    await harness.withDatabase(async (database) => {
      await seedTask(database);
      const store = new PostgresAgentOrchestrationStore(database.client);
      const first = await store.createRun(createInput());
      const current = observation("running", LATER);
      const saved = await store.saveObservation({
        projectId: "project-1", runId: "run-1", expectedVersion: 1,
        observation: current, actorId: "actor-1", idempotencyKey: "observe-2",
      });
      const replay = await store.saveObservation({
        projectId: "project-1", runId: "run-1", expectedVersion: 1,
        observation: current, actorId: "actor-1", idempotencyKey: "observe-2",
      });

      assert.equal(saved.observationVersion, 2);
      assert.deepEqual(replay, saved);
      assert.deepEqual((await store.getObservationRevision("project-1", "run-1", 1))?.observation, first.observation);
      assert.deepEqual((await store.getRun("project-1", "run-1"))?.observation, current);
      await expectCode(store.saveObservation({
        projectId: "project-1", runId: "run-1", expectedVersion: 1,
        observation: { ...current, updatedAt: "2026-07-31T12:06:00.000Z" }, actorId: "actor-1", idempotencyKey: "stale",
      }), "conflicting_record");
    });
  });

  test("[AO03] rejects idempotency drift, missing tasks, and cross-Project task identity", async () => {
    await harness.withDatabase(async (database) => {
      await seedTask(database);
      const store = new PostgresAgentOrchestrationStore(database.client);
      await store.createRun(createInput());
      await expectCode(store.createRun(createInput({ boardId: "board-other" })), "conflicting_record");
      await expectCode(store.createRun(createInput({ taskId: "missing", run: run({ runId: "run-missing" }), observation: { ...observation(), runId: "run-missing" }, idempotencyKey: "missing" })), "missing_record");
      assert.equal(await store.getRun("project-other", "run-1"), undefined);
      assert.deepEqual(await store.listTaskRuns("project-1", "board-other", "task-1"), []);
    });
  });

  test("[AO04] equal Run IDs are isolated by Project", async () => {
    await harness.withDatabase(async (database) => {
      await seedTask(database);
      const projectTwoTask = createQueuedTaskInput("task-2", "actor-2", "board-2");
      projectTwoTask.task.projectId = "project-2";
      projectTwoTask.outboxEvent.projectId = "project-2";
      await seedTask(database, projectTwoTask);
      const store = new PostgresAgentOrchestrationStore(database.client);
      const first = await store.createRun(createInput());
      const second = await store.createRun(createInput({
        projectId: "project-2", boardId: "board-2", taskId: "task-2", actorId: "actor-2",
        idempotencyKey: "project-2-create",
      }));
      assert.equal((await store.getRun("project-1", "run-1"))?.projectId, first.projectId);
      assert.equal((await store.getRun("project-2", "run-1"))?.projectId, second.projectId);
    });
  });

  test("[AO05] concurrent observation saves produce one version-2 winner", async () => {
    await harness.withDatabase(async (database) => {
      await seedTask(database);
      await new PostgresAgentOrchestrationStore(database.client).createRun(createInput());
      const pool = database.createPool(2);
      try {
        const firstStore = new PostgresAgentOrchestrationStore(database.client);
        const secondStore = new PostgresAgentOrchestrationStore(createPgSqlClient(pool));
        const firstObservation = observation("running", LATER);
        const secondObservation = observation("partial", "2026-07-31T12:05:01.000Z");
        const results = await Promise.allSettled([
          firstStore.saveObservation({ projectId: "project-1", runId: "run-1", expectedVersion: 1, observation: firstObservation, actorId: "actor-1", idempotencyKey: "first" }),
          secondStore.saveObservation({ projectId: "project-1", runId: "run-1", expectedVersion: 1, observation: secondObservation, actorId: "actor-1", idempotencyKey: "second" }),
        ]);
        assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
        const rejected = results.find((result) => result.status === "rejected");
        assert.ok(rejected?.reason instanceof AgentOrchestrationStoreError);
        assert.equal(rejected.reason.code, "conflicting_record");
        assert.equal((await firstStore.getRun("project-1", "run-1"))?.observationVersion, 2);
      } finally {
        await pool.end();
      }
    });
  });

  test("[AO06] late create failure atomically rolls back Run, observation, and idempotency", async () => {
    await harness.withDatabase(async (database) => {
      await seedTask(database);
      const faultClient: SqlClient = {
        query: database.client.query.bind(database.client),
        transaction: (action) => database.client.transaction((tx) => action({
          query(text, params) {
            if (/^\s*INSERT INTO agent_orchestration_save_idempotency/u.test(text)) throw new Error("injected orchestration save failure");
            return tx.query(text, params);
          },
        })),
      };
      await assert.rejects(new PostgresAgentOrchestrationStore(faultClient).createRun(createInput()), /injected orchestration save failure/u);
      const counts = await database.pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM agent_orchestration_run) AS runs,
           (SELECT COUNT(*)::int FROM agent_orchestration_observation_revision) AS observations,
           (SELECT COUNT(*)::int FROM agent_orchestration_save_idempotency) AS saves`,
      );
      assert.deepEqual(counts.rows[0], { runs: 0, observations: 0, saves: 0 });
    });
  });

  test("[AO07] invalid reviewer lineage and content hashes fail before persistence", async () => {
    await harness.withDatabase(async (database) => {
      await ensureQueuedLifecycleTask(database.lifecycleFacade, "task-1");
      const invalid = observation();
      invalid.findings.push({
        findingId: "finding-1", reviewerNodeId: "specialist", subjectNodeId: "planner",
        severity: "blocker", status: "open", summary: "Invalid reviewer", evidenceRefs: [],
        repairAttempt: 1, createdAt: NOW,
      });
      await expectCode(new PostgresAgentOrchestrationStore(database.client).createRun(createInput({ observation: invalid })), "invalid_record");
      assert.equal((await database.pool.query("SELECT COUNT(*)::int AS count FROM agent_orchestration_run")).rows[0]?.["count"], 0);
    });
  });
}
