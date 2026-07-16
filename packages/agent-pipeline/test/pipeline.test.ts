import assert from "node:assert/strict";
import { test } from "node:test";

import type { AgentTask, CandidateRevision } from "@societas/agent-contracts";
import type { BoardDocument, BoardTransaction } from "@societas/board-schema";

import {
  PipelineRejected,
  runCandidateApply,
  type AcceptanceContext,
  type BasePin,
  type ProposedRevision,
  type ProviderFn,
  type RebaseFn,
  type RebaseOutcome,
} from "../src/index.js";

// ---------- fixtures ----------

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
    status: "ready",
    createdAt: "2026-07-16T00:00:00.000Z",
  };
}

function base(): BasePin {
  return { snapshotId: "snap-1", boardSequence: 3 };
}

function acceptance(): AcceptanceContext {
  return {
    transactionId: "tx-4",
    actor: { actorId: "actor-1", actorType: "agent" },
    idempotencyKey: "key-4",
    acceptedAt: "2026-07-16T00:00:01.000Z",
  };
}

function currentBoard(): BoardDocument {
  return {
    id: "board-1",
    boardRevision: 3,
    elements: {},
    orderByParent: {},
  } as unknown as BoardDocument;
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

function applyingRebase(): RebaseFn {
  return (_board, revision, ctx): RebaseOutcome => {
    const transaction: BoardTransaction = {
      transactionId: ctx.acceptance.transactionId,
      boardId: "board-1",
      actor: ctx.acceptance.actor,
      source: "agent-apply",
      idempotencyKey: ctx.acceptance.idempotencyKey,
      preconditions: revision.preconditions,
      operations: revision.proposedOperations,
      beforeBoardRevision: ctx.baseBoardSequence,
      afterBoardRevision: ctx.baseBoardSequence + 1,
      createdArtifactRevisionIds: ctx.acceptance.createdArtifactRevisionIds ?? [],
      acceptedAt: ctx.acceptance.acceptedAt,
      boardSequence: ctx.baseBoardSequence + 1,
    };
    return { status: "apply", transaction };
  };
}

function conflictingRebase(): RebaseFn {
  return (): RebaseOutcome => ({
    status: "conflict",
    reason: "precondition stale",
    detail: { entityId: "el-1" },
  });
}

// ---------- happy path ----------

test("task → candidate → apply produces a canonical transaction", () => {
  const result = runCandidateApply({
    task: agentTask(),
    base: base(),
    acceptance: acceptance(),
    currentBoard: currentBoard(),
    provider: provider(),
    rebase: applyingRebase(),
  });
  assert.equal(result.status, "applied");
  if (result.status !== "applied") return;
  assert.equal(result.candidateSet.state, "applied");
  assert.equal(result.candidateSet.baseSnapshotId, "snap-1");
  assert.equal(result.candidateSet.baseBoardSequence, 3);
  assert.deepEqual(result.candidateSet.revisionIds, ["rev-1"]);
  assert.equal(result.revision.candidateSetId, "task-1:candidate-set");
  assert.equal(result.transaction.boardSequence, 4);
});

test("candidate set pins the base it was computed against", () => {
  const result = runCandidateApply({
    task: agentTask(),
    base: { snapshotId: "snap-9", boardSequence: 7 },
    acceptance: acceptance(),
    currentBoard: currentBoard(),
    provider: provider(),
    rebase: applyingRebase(),
  });
  assert.equal(result.candidateSet.baseSnapshotId, "snap-9");
  assert.equal(result.candidateSet.baseBoardSequence, 7);
});

// ---------- conflict path ----------

test("rebase conflict returns to candidate, never force-applies", () => {
  const result = runCandidateApply({
    task: agentTask(),
    base: base(),
    acceptance: acceptance(),
    currentBoard: currentBoard(),
    provider: provider(),
    rebase: conflictingRebase(),
  });
  assert.equal(result.status, "conflict");
  if (result.status !== "conflict") return;
  // candidate is preserved (not applied) so the caller can rebase/re-preview
  assert.equal(result.candidateSet.state, "ready");
  assert.equal(result.reason, "precondition stale");
  assert.deepEqual(result.detail, { entityId: "el-1" });
  assert.ok(result.revision, "revision preserved for re-preview");
});

// ---------- provider output is untrusted ----------

test("invalid provider output is rejected before assembly/apply", () => {
  const bad = proposedRevision();
  // revision 1 must not carry a parent — contract violation
  (bad as Record<string, unknown>)["parentRevisionId"] = "rev-0";
  let rebaseCalled = false;
  assert.throws(
    () =>
      runCandidateApply({
        task: agentTask(),
        base: base(),
        acceptance: acceptance(),
        currentBoard: currentBoard(),
        provider: provider(bad),
        rebase: () => {
          rebaseCalled = true;
          return { status: "conflict", reason: "unreached" };
        },
      }),
    (error: unknown) => {
      assert.ok(error instanceof PipelineRejected);
      assert.equal(error.rejection.code, "invalid_provider_output");
      return true;
    },
  );
  assert.equal(rebaseCalled, false, "apply must not run on invalid output");
});

test("empty proposed operations are rejected", () => {
  const empty = proposedRevision();
  empty.proposedOperations = [];
  assert.throws(
    () =>
      runCandidateApply({
        task: agentTask(),
        base: base(),
        acceptance: acceptance(),
        currentBoard: currentBoard(),
        provider: provider(empty),
        rebase: applyingRebase(),
      }),
    (error: unknown) => {
      assert.ok(error instanceof PipelineRejected);
      assert.equal(error.rejection.code, "empty_candidate_set");
      return true;
    },
  );
});

// ---------- determinism ----------

test("pipeline is deterministic: same inputs → identical result", () => {
  const inputs = () => ({
    task: agentTask(),
    base: base(),
    acceptance: acceptance(),
    currentBoard: currentBoard(),
    provider: provider(),
    rebase: applyingRebase(),
  });
  const first = runCandidateApply(inputs());
  const second = runCandidateApply(inputs());
  assert.equal(JSON.stringify(first), JSON.stringify(second));
});

test("candidate set id derives from the task id only", () => {
  const task = agentTask();
  task.id = "task-xyz";
  const result = runCandidateApply({
    task,
    base: base(),
    acceptance: acceptance(),
    currentBoard: currentBoard(),
    provider: provider(),
    rebase: applyingRebase(),
  });
  assert.equal(result.candidateSet.id, "task-xyz:candidate-set");
  assert.equal(result.revision.candidateSetId, "task-xyz:candidate-set");
});

// ---------- provider never writes canonical directly ----------

test("provider output is bound into the owned candidate set id, not its own", () => {
  const forged = proposedRevision();
  // provider tries to smuggle a foreign set id; pipeline overwrites it
  (forged as CandidateRevision).candidateSetId = "attacker-set";
  const result = runCandidateApply({
    task: agentTask(),
    base: base(),
    acceptance: acceptance(),
    currentBoard: currentBoard(),
    provider: () => ({ revision: forged }),
    rebase: applyingRebase(),
  });
  assert.equal(result.revision.candidateSetId, "task-1:candidate-set");
});
