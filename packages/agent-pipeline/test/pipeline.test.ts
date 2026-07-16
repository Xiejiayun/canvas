import assert from "node:assert/strict";
import { test } from "node:test";

import type { AgentTask, CandidateRevision } from "@societas/agent-contracts";

import {
  generateCandidate,
  PipelineRejected,
  type BasePin,
  type ProposedRevision,
  type ProviderFn,
} from "../src/index.js";

function agentTask(): AgentTask {
  return {
    id: "task-1",
    projectId: "proj-1",
    boardId: "board-1",
    actorId: "actor-1",
    capability: "generate",
    structuredIntent: { goal: "x" },
    selectionProjection: {
      selectedElementIds: ["el-1"],
      pinnedContextRevisionId: "ctx-1",
      allowedOperationTypes: ["createElement"],
    },
    contextRevisionId: "ctx-1",
    baseBoardRevision: 3,
    visibility: "shared",
    status: "running",
    createdAt: "2026-07-16T00:00:00.000Z",
  };
}

function base(): BasePin {
  return { snapshotId: "snap-1", boardSequence: 3 };
}

function proposedRevision(): ProposedRevision {
  return {
    id: "rev-1",
    revisionNumber: 1,
    proposedOperations: [
      { operationId: "op-1", schemaVersion: 1, type: "createElement" } as never,
    ],
    proposedArtifactRevisions: [],
    preconditions: [],
    previewRefs: [],
    validation: { status: "valid", messages: [] },
    provenance: {
      source: "agent-apply",
      taskId: "task-1",
      attemptId: "attempt-1",
      providerId: "prov-1",
      modelOrAgentId: "model-1",
    },
  };
}

function provider(revision: ProposedRevision = proposedRevision()): ProviderFn {
  return () => ({ revision });
}

test("generation assembles a private ready candidate without apply output", async () => {
  const result = await generateCandidate({
    task: agentTask(),
    base: base(),
    provider: provider(),
  });

  assert.deepEqual(result.candidateSet, {
    id: "task-1:candidate-set",
    taskId: "task-1",
    baseSnapshotId: "snap-1",
    baseBoardSequence: 3,
    visibility: "private",
    completeness: "complete",
    previewModeHint: "overlay",
    state: "ready",
    revisionIds: ["rev-1"],
  });
  assert.equal(result.revision.candidateSetId, "task-1:candidate-set");
  assert.equal("transaction" in result, false);
});

test("candidate set pins the supplied board base", async () => {
  const result = await generateCandidate({
    task: agentTask(),
    base: { snapshotId: "snap-9", boardSequence: 7 },
    provider: provider(),
  });
  assert.equal(result.candidateSet.baseSnapshotId, "snap-9");
  assert.equal(result.candidateSet.baseBoardSequence, 7);
});

test("generation awaits an asynchronous provider", async () => {
  let release: ((value: { revision: ProposedRevision }) => void) | undefined;
  const providerResult = new Promise<{ revision: ProposedRevision }>((resolve) => {
    release = resolve;
  });
  let settled = false;
  const generated = generateCandidate({
    task: agentTask(),
    base: base(),
    provider: () => providerResult,
  }).then((result) => {
    settled = true;
    return result;
  });

  await Promise.resolve();
  assert.equal(settled, false);
  release?.({ revision: proposedRevision() });
  const result = await generated;
  assert.equal(result.revision.id, "rev-1");
});

test("invalid provider output is rejected before candidate assembly", async () => {
  const bad = proposedRevision();
  (bad as Record<string, unknown>)["parentRevisionId"] = "rev-0";
  await assert.rejects(
    generateCandidate({ task: agentTask(), base: base(), provider: provider(bad) }),
    (error: unknown) => {
      assert.ok(error instanceof PipelineRejected);
      assert.equal(error.rejection.code, "invalid_provider_output");
      return true;
    },
  );
});

test("empty proposed operations are rejected", async () => {
  const empty = proposedRevision();
  empty.proposedOperations = [];
  await assert.rejects(
    generateCandidate({ task: agentTask(), base: base(), provider: provider(empty) }),
    (error: unknown) => {
      assert.ok(error instanceof PipelineRejected);
      assert.equal(error.rejection.code, "empty_candidate_set");
      return true;
    },
  );
});

test("generation is deterministic for the same inputs", async () => {
  const first = await generateCandidate({ task: agentTask(), base: base(), provider: provider() });
  const second = await generateCandidate({ task: agentTask(), base: base(), provider: provider() });
  assert.deepEqual(first, second);
});

test("candidate set id derives only from the task id", async () => {
  const task = agentTask();
  task.id = "task-xyz";
  const result = await generateCandidate({ task, base: base(), provider: provider() });
  assert.equal(result.candidateSet.id, "task-xyz:candidate-set");
  assert.equal(result.revision.candidateSetId, "task-xyz:candidate-set");
});

test("provider cannot forge the owned candidate set id", async () => {
  const forged = proposedRevision();
  (forged as CandidateRevision).candidateSetId = "attacker-set";
  const result = await generateCandidate({
    task: agentTask(),
    base: base(),
    provider: () => ({ revision: forged }),
  });
  assert.equal(result.revision.candidateSetId, "task-1:candidate-set");
});
