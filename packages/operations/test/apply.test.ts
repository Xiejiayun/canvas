import { test } from "node:test";
import assert from "node:assert/strict";
import type { CandidateRevision } from "../../agent-contracts/src/index.js";
import type { BoardOperation } from "@societas/board-schema";
import {
  CommandRejected,
  rebaseCandidate,
  type RebaseCandidateContext,
} from "../src/index.js";
import { createOp, emptyBoard, shapeInput } from "./fixtures.js";

function candidate(
  proposedOperations: BoardOperation[],
  preconditions: CandidateRevision["preconditions"] = [],
): CandidateRevision {
  return {
    id: "candidate-revision-1",
    candidateSetId: "candidate-set-1",
    revisionNumber: 1,
    proposedOperations,
    proposedArtifactRevisions: [],
    preconditions,
    previewRefs: [],
    validation: { status: "valid", messages: [] },
    provenance: {
      source: "agent-apply",
      taskId: "task-1",
      attemptId: "attempt-1",
      providerId: "fake-provider",
      modelOrAgentId: "fake-model",
    },
  };
}

function context(baseBoardSequence: number): RebaseCandidateContext {
  return {
    baseBoardSequence,
    acceptance: {
      transactionId: "transaction-1",
      actor: { actorId: "user-1", actorType: "human" },
      idempotencyKey: "apply-candidate-set-1",
      acceptedAt: "2026-07-16T12:00:00.000Z",
    },
  };
}

test("satisfied preconditions produce an agent-apply transaction", () => {
  const board = emptyBoard();
  const revision = candidate(
    [createOp(shapeInput("shape-a"))],
    [{ entityType: "board", entityId: board.id, expectedRevision: 0 }],
  );

  const result = rebaseCandidate(board, revision, context(0));

  assert.equal(result.status, "apply");
  if (result.status !== "apply") return;
  assert.equal(result.transaction.source, "agent-apply");
  assert.equal(result.transaction.boardId, board.id);
  assert.deepEqual(result.transaction.actor, {
    actorId: "user-1",
    actorType: "human",
  });
  assert.deepEqual(result.transaction.operations, revision.proposedOperations);
  assert.deepEqual(result.transaction.preconditions, revision.preconditions);
});

test("stale preconditions return a structured conflict without applying", () => {
  const board = { ...emptyBoard(), boardRevision: 1 };
  const revision = candidate(
    [createOp(shapeInput("shape-a"))],
    [{ entityType: "board", entityId: board.id, expectedRevision: 0 }],
  );

  const result = rebaseCandidate(board, revision, context(0));

  assert.equal(result.status, "conflict");
  if (result.status !== "conflict") return;
  assert.equal(result.reason, "candidate_preconditions_stale");
  assert.equal(result.detail?.["candidateRevisionId"], revision.id);
  assert.equal(result.detail?.["currentBoardRevision"], 1);
  assert.deepEqual(result.detail?.["rejection"], {
    code: "precondition_failed",
    message: "stale board revision",
    detail: { expectedRevision: 0, actualRevision: 1 },
  });
  assert.equal(board.elements["shape-a"], undefined);
});

test("empty candidate operations are rejected", () => {
  assert.throws(
    () => rebaseCandidate(emptyBoard(), candidate([]), context(0)),
    (error: unknown) => {
      assert.ok(error instanceof CommandRejected);
      assert.equal(error.rejection.code, "invalid_field_value");
      return true;
    },
  );
});

test("accepted transaction sequence is current board revision plus one", () => {
  const board = { ...emptyBoard(), boardRevision: 7 };
  const result = rebaseCandidate(
    board,
    candidate([createOp(shapeInput("shape-a"))]),
    context(3),
  );

  assert.equal(result.status, "apply");
  if (result.status !== "apply") return;
  assert.equal(result.transaction.beforeBoardRevision, 7);
  assert.equal(result.transaction.afterBoardRevision, 8);
  assert.equal(result.transaction.boardSequence, 8);
});
