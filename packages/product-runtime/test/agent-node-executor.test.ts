import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import type { AgentTask } from "@societas/agent-contracts";
import type { BlobDescriptor, BlobPutRequest } from "@societas/blob-store-contracts";
import type { PromptContextProjection } from "@societas/project-context";
import {
  createDefaultAgentRunPlan,
  type AgentNodeExecutionContext,
} from "@societas/agent-runtime";

import { ProductAgentNodeExecutor } from "../src/index.js";

const NOW = "2026-07-31T15:00:00.000Z";

const promptContext: PromptContextProjection = {
  contextRevisionId: "context-1",
  projectMemory: { revisionId: "context-1", revisionNumber: 1, excerpt: "Goals\n- Clear", characterCount: 13, sourceCharacterCount: 13, estimatedTokens: 4, truncated: false },
  artifactReferences: [],
  text: "PROJECT MEMORY @ revision context-1\nGoals\n- Clear",
  characterCount: 51,
  estimatedTokens: 13,
  truncated: false,
};

function task(): AgentTask {
  return {
    id: "task-1",
    projectId: "project-1",
    boardId: "board-1",
    actorId: "agent-1",
    capability: "prototype-semantic-edit",
    structuredIntent: { goal: "Improve the selected dashboard" },
    selectionProjection: {
      selectedElementIds: ["element-1"],
      pinnedContextRevisionId: "context-1",
      allowedOperationTypes: ["replaceArtifactRevision"],
    },
    contextRevisionId: "context-1",
    baseBoardRevision: 1,
    visibility: "private",
    status: "running",
    createdAt: NOW,
  };
}

function run() {
  return createDefaultAgentRunPlan({
    runId: "run-1",
    generationId: "task-1",
    recipeId: "recipe-1",
    routerId: "router-1",
    modelPolicyRef: "policy-default",
    createdAt: NOW,
    budgets: { maxTokens: 4_000, maxWallClockMs: 60_000, maxCostMicros: 1_000 },
    dataClass: "project_private",
  });
}

function context(nodeId: string): AgentNodeExecutionContext {
  const agentRun = run();
  const node = agentRun.phaseDag.find((candidate) => candidate.nodeId === nodeId)!;
  return {
    run: agentRun,
    node,
    persona: agentRun.personas.find((candidate) => candidate.personaId === node.personaId)!,
    route: {
      policyId: "policy-default",
      selectedModelId: "model-1",
      selectedProviderId: "provider-1",
      fallbackModelIds: [],
    },
    attemptId: `attempt-${nodeId}`,
    dependencyOutputRefs: ["dependency-output"],
    sources: [],
    intermediateArtifacts: [],
    findings: [],
  };
}

class BlobSink {
  readonly puts: BlobPutRequest[] = [];

  async put(request: BlobPutRequest): Promise<BlobDescriptor> {
    this.puts.push(structuredClone(request));
    assert.equal(`sha256:${createHash("sha256").update(request.bytes).digest("hex")}`, request.expectedHash);
    return {
      hash: request.expectedHash,
      class: request.class,
      projectId: request.access.projectId,
      scope: structuredClone(request.scope),
      mediaType: request.mediaType,
      sizeBytes: request.bytes.byteLength,
      retention: structuredClone(request.retention),
      createdAt: NOW,
    };
  }
}

test("deterministic reviewer persists a hash-addressed output and one bounded finding", async () => {
  const blobs = new BlobSink();
  const executor = new ProductAgentNodeExecutor({ task: task(), blobStore: blobs, mode: "fake", now: () => NOW });
  const result = await executor.execute(context("review"));

  assert.equal(result.outputRefs?.length, 1);
  assert.equal(result.findings?.[0]?.reviewerNodeId, "review");
  assert.equal(result.findings?.[0]?.subjectNodeId, "operate");
  assert.equal(result.findings?.[0]?.repairAttempt, 0);
  assert.equal(result.intermediateArtifacts?.[0]?.attemptId, "attempt-review");
  assert.equal(blobs.puts[0]?.scope.class, "derived");
  assert.equal(blobs.puts[0]?.scope.class === "derived" ? blobs.puts[0].scope.outputKind : undefined, "agent_node_output");
  assert.deepEqual(blobs.puts[0]?.retention, { kind: "referenced" });
  const payload = JSON.parse(new TextDecoder().decode(blobs.puts[0]!.bytes)) as Record<string, unknown>;
  assert.equal(payload["nodeId"], "review");
});

test("deterministic repair resolves only supplied hard findings", async () => {
  const blobs = new BlobSink();
  const repair = context("repair");
  repair.findings = [{
    findingId: "finding-1",
    reviewerNodeId: "review",
    subjectNodeId: "operate",
    severity: "blocker",
    status: "open",
    summary: "Repair required",
    evidenceRefs: ["artifact-review"],
    repairAttempt: 0,
    createdAt: NOW,
  }];
  const result = await new ProductAgentNodeExecutor({ task: task(), blobStore: blobs, mode: "fake", now: () => NOW }).execute(repair);
  assert.deepEqual(result.resolvedFindingIds, ["finding-1"]);
  assert.deepEqual(result.findings, []);
});

test("Aerial node execution uses the routed model and validates reviewer authority", async () => {
  const blobs = new BlobSink();
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    return new Response(JSON.stringify({
      output: [{ content: [{ type: "output_text", text: JSON.stringify({
        summary: "The assembled candidate passes review",
        findings: [],
        resolvedFindingIds: [],
      }) }] }],
      usage: { input_tokens: 120, output_tokens: 40 },
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const result = await new ProductAgentNodeExecutor({
    task: task(),
    blobStore: blobs,
    mode: "aerial",
    now: () => NOW,
    promptContext,
    aerial: {
      baseUrl: "http://aerial.test/v1/",
      apiKeyFile: "ignored",
      timeoutMs: 1_000,
      fetchImpl,
      readApiKey: async () => "secret",
    },
  }).execute(context("review"));
  assert.equal(calls[0]?.url, "http://aerial.test/v1/responses");
  assert.equal(calls[0]?.body["model"], "model-1");
  assert.match(String(calls[0]?.body["input"]), /PROJECT MEMORY @ revision context-1/u);
  assert.deepEqual(result.usage.inputTokens, 120);
  assert.deepEqual(result.findings, []);
});

test("Aerial rejects findings outside the reviewer write set before storing output", async () => {
  const blobs = new BlobSink();
  const executor = new ProductAgentNodeExecutor({
    task: task(),
    blobStore: blobs,
    mode: "aerial",
    now: () => NOW,
    aerial: {
      baseUrl: "http://aerial.test/v1",
      apiKeyFile: "ignored",
      timeoutMs: 1_000,
      readApiKey: async () => "secret",
      fetchImpl: async () => new Response(JSON.stringify({
        output: [{ content: [{ type: "output_text", text: JSON.stringify({
          summary: "Bad finding",
          findings: [{ severity: "blocker", subjectNodeId: "build", summary: "Outside scope" }],
          resolvedFindingIds: [],
        }) }] }],
      }), { status: 200 }),
    },
  });
  await assert.rejects(executor.execute(context("review")), /outside reviewer authority/);
  assert.equal(blobs.puts.length, 0);
});
