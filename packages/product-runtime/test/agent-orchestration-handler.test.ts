import assert from "node:assert/strict";
import { test } from "node:test";

import type { AgentTask } from "@societas/agent-contracts";
import type { BlobReadRequest } from "@societas/blob-store-contracts";
import { createDefaultAgentRunPlan, createInitialAgentRunObservation } from "@societas/agent-runtime";
import type { StoredAgentOrchestrationRun } from "@societas/persistence-postgres";

import { createAgentOrchestrationHandler } from "../src/index.js";

const NOW = "2026-07-31T16:00:00.000Z";
const HASH = `sha256:${"a".repeat(64)}`;

function task(): AgentTask {
  return {
    id: "task-1", projectId: "project-1", boardId: "board-1", actorId: "agent-1",
    capability: "generate", structuredIntent: { goal: "Build" },
    selectionProjection: { selectedElementIds: [], pinnedContextRevisionId: "context-1", allowedOperationTypes: ["createElement"] },
    contextRevisionId: "context-1", baseBoardRevision: 0, visibility: "private", status: "running", createdAt: NOW,
  };
}

function storedRun(): StoredAgentOrchestrationRun {
  const run = createDefaultAgentRunPlan({
    runId: "run-1", generationId: "task-1", recipeId: "recipe-1", routerId: "router-1",
    modelPolicyRef: "policy-default", createdAt: NOW,
    budgets: { maxTokens: 1_000, maxWallClockMs: 60_000, maxCostMicros: 0 }, dataClass: "project_private",
  });
  const observation = createInitialAgentRunObservation(run);
  const research = observation.nodeObservations.find((node) => node.nodeId === "research")!;
  research.attemptIds.push("attempt-research");
  research.attemptRoutes.push({ policyId: "policy-default", selectedModelId: "model-1", selectedProviderId: "provider-1", fallbackModelIds: [] });
  observation.intermediateArtifacts.push({
    artifactRef: "artifact-1", nodeId: "research", attemptId: "attempt-research",
    kind: "agent-node-output", contentHash: HASH, createdAt: NOW,
  });
  return {
    projectId: "project-1", boardId: "board-1", taskId: "task-1",
    authorizedPhases: ["interpret", "spec", "code", "build", "critique", "repair", "package"],
    run, observationVersion: 2, observation,
    createdBy: "agent-1", createdAt: NOW, updatedBy: "agent-1", updatedAt: NOW,
  };
}

function taskAttempt() {
  const value = task();
  return {
    task: { task: value, version: 2, currentAttemptNumber: 1, queuedAt: NOW, updatedAt: NOW },
    attempt: {
      attempt: {
        id: "attempt-task", taskId: value.id, attemptNumber: 1, providerId: "provider-1", modelOrAgentId: "model-1",
        capabilityContractVersion: "v1", status: "running" as const, inputProjectionHash: "hash", startedAt: NOW,
      },
      leaseVersion: 1, queuedAt: NOW,
      lease: { leaseToken: "lease", leaseVersion: 1, leaseOwner: "worker", leaseExpiresAt: "2026-07-31T16:01:00.000Z", heartbeatAt: NOW },
    },
  };
}

function fixture() {
  const run = storedRun();
  const reads: BlobReadRequest[] = [];
  const handler = createAgentOrchestrationHandler({
    getRun: async (projectId, runId) => projectId === "project-1" && runId === "run-1" ? structuredClone(run) : undefined,
    listTaskRuns: async (projectId, boardId, taskId) => projectId === "project-1" && boardId === "board-1" && taskId === "task-1" ? [structuredClone(run)] : [],
  }, {
    getCurrentTaskAttempt: async (taskId) => taskId === "task-1" ? taskAttempt() : undefined,
  }, {
    async read(request) {
      reads.push(structuredClone(request));
      if (request.hash !== HASH) return undefined;
      const bytes = new TextEncoder().encode(JSON.stringify({ summary: "Research complete" }));
      return {
        descriptor: { hash: HASH, class: "derived", projectId: "project-1", scope: request.expectedScope, mediaType: "application/json", sizeBytes: bytes.byteLength, retention: { kind: "preview_cache", expiresAt: "2026-08-01T16:00:00.000Z" }, createdAt: NOW },
        bytes,
        verifiedHash: HASH,
      };
    },
  }, {
    projectId: "project-1", boardId: "board-1", callerActorId: "human-1", agentActorId: "agent-1",
    authorizeBoard: (boardId) => boardId === "board-1", now: () => NOW,
  });
  return { handler, reads };
}

test("lists and reads task-authorized durable Agent orchestration Runs", async () => {
  const { handler } = fixture();
  const list = await handler({ method: "GET", path: "/api/boards/board-1/agent-tasks/task-1/orchestration-runs" });
  const get = await handler({ method: "GET", path: "/api/boards/board-1/agent-tasks/task-1/orchestration-runs/run-1" });
  assert.equal(list.statusCode, 200);
  assert.equal((list.body as { runs: unknown[] }).runs.length, 1);
  assert.equal(get.statusCode, 200);
  assert.equal((get.body as { run: StoredAgentOrchestrationRun }).run.run.runId, "run-1");
});

test("reads hash-verified intermediate artifact content through its exact Attempt scope", async () => {
  const { handler, reads } = fixture();
  const response = await handler({ method: "GET", path: "/api/boards/board-1/agent-tasks/task-1/orchestration-runs/run-1/artifacts/artifact-1" });
  assert.equal(response.statusCode, 200);
  assert.deepEqual((response.body as { payload: unknown }).payload, { summary: "Research complete" });
  assert.equal(reads[0]?.access.actorId, "human-1");
  assert.deepEqual(reads[0]?.expectedScope, { class: "derived", revisionId: "artifact-1", attemptId: "attempt-research", outputKind: "agent_node_output" });
});

test("fails closed across Board, Task, Run, artifact, method, and route boundaries", async () => {
  const { handler } = fixture();
  assert.equal((await handler({ method: "GET", path: "/api/boards/other/agent-tasks/task-1/orchestration-runs" })).statusCode, 404);
  assert.equal((await handler({ method: "GET", path: "/api/boards/board-1/agent-tasks/other/orchestration-runs" })).statusCode, 404);
  assert.equal((await handler({ method: "GET", path: "/api/boards/board-1/agent-tasks/task-1/orchestration-runs/other" })).statusCode, 404);
  assert.equal((await handler({ method: "GET", path: "/api/boards/board-1/agent-tasks/task-1/orchestration-runs/run-1/artifacts/other" })).statusCode, 404);
  assert.equal((await handler({ method: "POST", path: "/api/boards/board-1/agent-tasks/task-1/orchestration-runs" })).statusCode, 405);
  assert.equal((await handler({ method: "GET", path: "/api/unknown" })).statusCode, 404);
  assert.equal((await handler({ method: "GET", path: "/api/boards/%E0%A4%A/agent-tasks/task-1/orchestration-runs" })).statusCode, 404);
  assert.equal((await handler(null)).statusCode, 400);
});
