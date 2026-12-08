import assert from "node:assert/strict";
import { test } from "node:test";

import {
  validateAgentRun,
  validateAgentRunObservationTransition,
  type AgentModelPolicy,
  type AgentRun,
  type AgentRunObservation,
  type CuratedModel,
} from "@societas/agent-lifecycle-contracts";

import {
  AgentOrchestrator,
  createDefaultAgentRunPlan,
  createInitialAgentRunObservation,
  DEFAULT_AGENT_RUN_PHASES,
  type AgentNodeExecutionContext,
  type AgentNodeExecutionResult,
  type AgentNodeExecutor,
  type AgentOrchestrationIdentity,
  type AgentOrchestrationRecord,
  type AgentOrchestrationStorePort,
} from "../src/index.js";

const NOW = "2026-07-31T14:00:00.000Z";
const HASH = `sha256:${"a".repeat(64)}`;

const MODELS: CuratedModel[] = [
  {
    modelId: "model-primary",
    providerId: "provider-a",
    displayName: "Primary",
    capabilities: ["reasoning", "coding", "vision", "research", "tool_use", "structured_output", "long_context"],
    contextTokens: 128_000,
    allowedDataClasses: ["public", "project_private"],
    enabled: true,
  },
  {
    modelId: "model-fallback",
    providerId: "provider-a",
    displayName: "Fallback",
    capabilities: ["reasoning", "coding", "vision", "research", "tool_use", "structured_output", "long_context"],
    contextTokens: 128_000,
    allowedDataClasses: ["public", "project_private"],
    enabled: true,
  },
];

const POLICY: AgentModelPolicy = {
  policyId: "policy-default",
  allowedModelIds: ["model-primary", "model-fallback"],
  preferredModelIds: ["model-primary"],
  fallbackModelIds: ["model-fallback"],
  allowCrossProviderFallback: false,
};

function plan(): AgentRun {
  return createDefaultAgentRunPlan({
    runId: "run-1",
    generationId: "generation-1",
    recipeId: "recipe-1",
    routerId: "router-1",
    modelPolicyRef: "policy-default",
    createdAt: NOW,
    budgets: { maxTokens: 4_000, maxWallClockMs: 60_000, maxCostMicros: 1_000 },
    dataClass: "project_private",
  });
}

class MemoryStore implements AgentOrchestrationStorePort {
  record: AgentOrchestrationRecord;
  readonly observations: AgentRunObservation[];

  constructor(run: AgentRun, observation = createInitialAgentRunObservation(run)) {
    this.record = { projectId: "project-1", run: structuredClone(run), observationVersion: 1, observation: structuredClone(observation) };
    this.observations = [structuredClone(observation)];
  }

  async getRun(projectId: string, runId: string): Promise<AgentOrchestrationRecord | undefined> {
    return projectId === this.record.projectId && runId === this.record.run.runId
      ? structuredClone(this.record)
      : undefined;
  }

  async saveObservation(input: {
    projectId: string;
    runId: string;
    expectedVersion: number;
    observation: AgentRunObservation;
    actorId: string;
    idempotencyKey: string;
  }): Promise<AgentOrchestrationRecord> {
    assert.equal(input.projectId, this.record.projectId);
    assert.equal(input.runId, this.record.run.runId);
    assert.equal(input.expectedVersion, this.record.observationVersion);
    assert.equal(input.actorId, "agent-1");
    assert.equal(input.idempotencyKey, `agent-orchestration:run-1:observation:${input.expectedVersion + 1}`);
    validateAgentRunObservationTransition(this.record.observation, input.observation, this.record.run);
    this.record = {
      ...this.record,
      observationVersion: this.record.observationVersion + 1,
      observation: structuredClone(input.observation),
    };
    this.observations.push(structuredClone(input.observation));
    return structuredClone(this.record);
  }
}

class Identity implements AgentOrchestrationIdentity {
  #tick = 0;
  #attempt = 0;

  now(): string {
    return new Date(Date.parse(NOW) + ++this.#tick * 1_000).toISOString();
  }

  newId(): string {
    return `attempt-${++this.#attempt}`;
  }
}

function resultFor(context: AgentNodeExecutionContext, options: { finding?: boolean; resolve?: boolean } = {}): AgentNodeExecutionResult {
  const artifactRef = `artifact-${context.attemptId}`;
  const downstream = context.run.phaseDag.find((node) => node.dependsOn.includes(context.node.nodeId));
  const source = context.node.nodeId === "research"
    ? [{ sourceRef: "source-research-1", nodeId: context.node.nodeId, uri: "https://example.com/evidence", title: "Evidence", contentHash: HASH }]
    : [];
  return {
    usage: { inputTokens: 100, outputTokens: 100, costMicros: 10, wallClockMs: 500 },
    message: `${context.node.nodeId} complete`,
    outputRefs: [artifactRef],
    sources: source,
    intermediateArtifacts: [{ artifactRef, nodeId: context.node.nodeId, attemptId: context.attemptId, kind: "agent-output", contentHash: HASH, createdAt: NOW }],
    handoffs: downstream === undefined ? [] : [{
      handoffId: `handoff-${context.node.nodeId}-${downstream.nodeId}`,
      fromNodeId: context.node.nodeId,
      toNodeId: downstream.nodeId,
      summary: `Hand off ${context.node.nodeId}`,
      sourceRefs: source.map((item) => item.sourceRef),
      artifactRefs: [artifactRef],
      createdAt: NOW,
    }],
    findings: options.finding ? [{
      findingId: "finding-review-1",
      reviewerNodeId: context.node.nodeId,
      subjectNodeId: "operate",
      severity: "blocker",
      status: "open",
      summary: "Candidate needs one bounded repair",
      evidenceRefs: [artifactRef],
      repairAttempt: 0,
      createdAt: NOW,
    }] : [],
    resolvedFindingIds: options.resolve ? ["finding-review-1"] : [],
  };
}

function orchestrator(store: MemoryStore, executor: AgentNodeExecutor, maxAttemptsPerNode = 2): AgentOrchestrator {
  return new AgentOrchestrator(store, executor, {
    actorId: "agent-1",
    maxParallelism: 2,
    maxAttemptsPerNode,
    models: MODELS,
    policies: [POLICY],
    identity: new Identity(),
  });
}

test("default plan is planner-rooted, role-complete, parallel, and bounded to one repair", () => {
  const run = plan();
  assert.doesNotThrow(() => validateAgentRun(run, DEFAULT_AGENT_RUN_PHASES));
  assert.deepEqual(run.phaseDag.filter((node) => node.dependsOn.includes("strategist")).map((node) => node.nodeId), ["research", "build"]);
  assert.deepEqual(new Set(run.phaseDag.map((node) => node.role)), new Set(["planner", "strategist", "specialist", "operator", "reviewer"]));
  assert.equal(run.phaseDag.filter((node) => node.phase === "repair").length, 1);
  assert.equal(run.maxRepairAttempts, 1);
});

test("orchestrator runs parallel specialists, records lineage, repairs a blocker, and becomes ready", async () => {
  const store = new MemoryStore(plan());
  let active = 0;
  let maxActive = 0;
  const timeline: string[] = [];
  const executor: AgentNodeExecutor = {
    async execute(context) {
      timeline.push(`start:${context.node.nodeId}`);
      active += 1;
      maxActive = Math.max(maxActive, active);
      await Promise.resolve();
      active -= 1;
      timeline.push(`finish:${context.node.nodeId}`);
      return resultFor(context, {
        finding: context.node.nodeId === "review",
        resolve: context.node.nodeId === "repair",
      });
    },
  };

  const final = await orchestrator(store, executor).run("project-1", "run-1");
  assert.equal(final.observation.status, "succeeded");
  assert.equal(maxActive, 2);
  assert.ok(timeline.indexOf("start:research") < timeline.indexOf("finish:build"));
  assert.ok(timeline.indexOf("start:build") < timeline.indexOf("finish:research"));
  assert.equal(final.observation.findings[0]?.status, "resolved");
  assert.equal(final.observation.sources[0]?.sourceRef, "source-research-1");
  assert.equal(final.observation.nodeObservations.every((node) => node.status === "succeeded"), true);
  assert.equal(final.observation.nodeObservations.every((node) => node.attemptIds.length === 1), true);
  assert.equal(final.observation.intermediateArtifacts.length, final.run.phaseDag.length);
  assert.ok(final.observation.handoffs.length >= final.run.phaseDag.length - 2);
});

test("failed work retries with a fresh Attempt and the next eligible model without erasing evidence", async () => {
  const store = new MemoryStore(plan());
  let failedPrimaryBuild = false;
  const executor: AgentNodeExecutor = {
    async execute(context) {
      if (context.node.nodeId === "build" && context.route.selectedModelId === "model-primary" && !failedPrimaryBuild) {
        failedPrimaryBuild = true;
        throw new Error("transient build failure");
      }
      return resultFor(context);
    },
  };

  const final = await orchestrator(store, executor).run("project-1", "run-1");
  const build = final.observation.nodeObservations.find((node) => node.nodeId === "build")!;
  assert.equal(final.observation.status, "succeeded");
  assert.equal(build.status, "succeeded");
  assert.equal(build.attemptIds.length, 2);
  assert.deepEqual(build.attemptRoutes.map((route) => route.selectedModelId), ["model-primary", "model-fallback"]);
  assert.equal(new Set(build.attemptIds).size, 2);
  assert.equal(final.observation.nodeObservations.find((node) => node.nodeId === "repair")?.status, "skipped");
});

test("restart recovery fences an interrupted Attempt as failed before appending a retry", async () => {
  const run = plan();
  const interrupted = createInitialAgentRunObservation(run);
  interrupted.status = "running";
  interrupted.updatedAt = new Date(Date.parse(NOW) + 1_000).toISOString();
  interrupted.nodeObservations[0]!.status = "running";
  interrupted.nodeObservations[0]!.attemptIds.push("attempt-before-crash");
  interrupted.nodeObservations[0]!.attemptRoutes.push({
    policyId: "policy-default", selectedModelId: "model-primary", selectedProviderId: "provider-a", fallbackModelIds: ["model-fallback"],
  });
  interrupted.nodeObservations[0]!.progress.message = "Running";
  interrupted.nodeObservations[0]!.updatedAt = interrupted.updatedAt;
  const store = new MemoryStore(run, interrupted);
  const executor: AgentNodeExecutor = { execute: async (context) => resultFor(context) };

  const final = await orchestrator(store, executor).run("project-1", "run-1", { recoverInterrupted: true });
  const planner = final.observation.nodeObservations[0]!;
  assert.equal(final.observation.status, "succeeded");
  assert.deepEqual(planner.attemptIds.slice(0, 2), ["attempt-before-crash", "attempt-1"]);
  assert.deepEqual(planner.attemptRoutes.slice(0, 2).map((route) => route.selectedModelId), ["model-primary", "model-fallback"]);
  assert.ok(store.observations.some((observation) => observation.nodeObservations[0]?.status === "failed"));
});

test("a second caller does not fence an active Attempt without explicit recovery authority", async () => {
  const run = plan();
  const active = createInitialAgentRunObservation(run);
  active.status = "running";
  active.updatedAt = new Date(Date.parse(NOW) + 1_000).toISOString();
  active.nodeObservations[0]!.status = "running";
  active.nodeObservations[0]!.attemptIds = ["attempt-active"];
  active.nodeObservations[0]!.attemptRoutes = [{
    policyId: "policy-default", selectedModelId: "model-primary", selectedProviderId: "provider-a", fallbackModelIds: ["model-fallback"],
  }];
  active.nodeObservations[0]!.progress.message = "Running";
  active.nodeObservations[0]!.updatedAt = active.updatedAt;
  const store = new MemoryStore(run, active);
  let calls = 0;
  const final = await orchestrator(store, { execute: async () => { calls += 1; throw new Error("must not execute"); } }).run("project-1", "run-1");
  assert.equal(calls, 0);
  assert.deepEqual(final.observation, active);
  assert.equal(store.observations.length, 1);
});

test("unrepaired reviewer blockers fail the Run and cannot claim candidate readiness", async () => {
  const run = plan();
  run.phaseDag = run.phaseDag.filter((node) => !["repair", "verify-repair", "package"].includes(node.nodeId));
  run.maxRepairAttempts = 0;
  validateAgentRun(run, DEFAULT_AGENT_RUN_PHASES);
  const store = new MemoryStore(run);
  const executor: AgentNodeExecutor = {
    execute: async (context) => resultFor(context, { finding: context.node.nodeId === "review" }),
  };

  const final = await orchestrator(store, executor).run("project-1", "run-1");
  assert.equal(final.observation.status, "failed");
  assert.equal(final.observation.findings[0]?.status, "open");
  assert.equal(final.observation.nodeObservations.find((node) => node.nodeId === "review")?.status, "succeeded");
});

test("node budget overflow fails closed before dependent work or handoff", async () => {
  const store = new MemoryStore(plan());
  const executed: string[] = [];
  const executor: AgentNodeExecutor = {
    async execute(context) {
      executed.push(context.node.nodeId);
      const result = resultFor(context);
      if (context.node.nodeId === "planner") result.usage = { ...result.usage, inputTokens: 4_001 };
      return result;
    },
  };

  const final = await orchestrator(store, executor).run("project-1", "run-1");
  assert.equal(final.observation.status, "failed");
  assert.deepEqual(executed, ["planner"]);
  assert.equal(final.observation.nodeObservations[0]?.status, "failed");
  assert.equal(final.observation.nodeObservations[1]?.status, "cancelled");
  assert.equal(final.observation.handoffs.length, 0);
});

test("constructor and initial snapshot reject unsafe execution configuration", () => {
  const run = plan();
  assert.throws(() => new AgentOrchestrator(new MemoryStore(run), { execute: async () => { throw new Error("unused"); } }, {
    actorId: "agent-1", maxParallelism: 0, maxAttemptsPerNode: 1, models: MODELS, policies: [POLICY], identity: new Identity(),
  }), /maxParallelism/);
  assert.throws(() => createInitialAgentRunObservation({ ...run, status: "running" }), /must be planned/);
});

test("post-execution output validation errors durably transition affected nodes and run to failed", async () => {
  const store = new MemoryStore(plan());
  const executor: AgentNodeExecutor = {
    async execute(context) {
      const result = resultFor(context);
      if (context.node.nodeId === "planner") {
        // Trigger post-execution validation failure (unknown resolved finding id).
        return { ...result, resolvedFindingIds: ["finding-does-not-exist"] };
      }
      return result;
    },
  };

  const final = await orchestrator(store, executor).run("project-1", "run-1");
  assert.equal(final.observation.status, "failed");
  assert.equal(store.record.observation.status, "failed");
  const planner = final.observation.nodeObservations.find((node) => node.nodeId === "planner")!;
  assert.equal(planner.status, "failed");
  assert.match(planner.progress.message, /^output_validation_failed:/);
  assert.equal(
    final.observation.nodeObservations.some((node) => node.status === "running"),
    false,
    "no node may remain stuck in running after validation failure",
  );
  assert.equal(
    final.observation.nodeObservations.find((node) => node.nodeId === "strategist")?.status,
    "cancelled",
  );
});

test("malformed manifest output failing contract validation durably fails the run instead of leaving nodes running", async () => {
  const store = new MemoryStore(plan());
  const executor: AgentNodeExecutor = {
    async execute(context) {
      const result = resultFor(context);
      if (context.node.nodeId === "planner") {
        // Invalid contentHash violates validateAgentRunObservation manifest validation.
        return {
          ...result,
          intermediateArtifacts: [{
            artifactRef: `artifact-${context.attemptId}`,
            nodeId: context.node.nodeId,
            attemptId: context.attemptId,
            kind: "agent-output",
            contentHash: "not-a-sha256-digest",
            createdAt: NOW,
          }],
        };
      }
      return result;
    },
  };

  const final = await orchestrator(store, executor).run("project-1", "run-1");
  assert.equal(final.observation.status, "failed");
  assert.equal(store.record.observation.status, "failed");
  const planner = final.observation.nodeObservations.find((node) => node.nodeId === "planner")!;
  assert.equal(planner.status, "failed");
  assert.match(planner.progress.message, /^output_validation_failed:/);
  assert.equal(
    final.observation.nodeObservations.some((node) => node.status === "running"),
    false,
  );
});
