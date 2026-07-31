import assert from "node:assert/strict";
import { test } from "node:test";

import type { CandidateRevision } from "@societas/agent-contracts";
import type { BoardDocument } from "@societas/board-schema";

import {
  CandidatePreviewFacadeRejected,
  PostgresCandidatePreviewFacade,
  PostgresCodecError,
  type SqlClient,
  type SqlExecutor,
  type SqlResult,
} from "../src/index.js";

function board(sequence: number, boardId = "board-1"): BoardDocument {
  return {
    id: boardId,
    projectId: "project-1",
    schemaVersion: 1,
    boardRevision: sequence,
    contextRevisionId: "context-1",
    elements: {},
    orderByParent: { root: [] },
    createdAt: "2026-07-17T00:00:00.000Z",
    updatedAt: "2026-07-17T00:00:00.000Z",
  };
}

function revision(number: number): CandidateRevision {
  return {
    id: `revision-${number}`,
    candidateSetId: "set-1",
    revisionNumber: number,
    ...(number === 1 ? {} : { parentRevisionId: `revision-${number - 1}` }),
    proposedOperations: [],
    proposedArtifactRevisions: [],
    preconditions: [{ entityType: "board", entityId: "board-1", expectedRevision: 0 }],
    previewRefs: [],
    validation: { status: "valid", messages: [] },
    provenance: {
      source: "agent-apply",
      taskId: "task-1",
      attemptId: "attempt-1",
      providerId: "provider-1",
      modelOrAgentId: "model-1",
    },
  };
}

function fakeClient(currentSequence = 0, baseBoardId = "board-1", baseSequence = 0) {
  const queries: string[] = [];
  let transactions = 0;
  const query = async (text: string, params?: readonly unknown[]): Promise<SqlResult> => {
    queries.push(text.trim());
    if (text.includes("FROM candidate_set")) {
      return { rows: [{
        candidate_set_id: "set-1", task_id: "task-1", creator_actor_id: "agent-1",
        base_snapshot_id: "snapshot-0", base_board_sequence: "0", visibility: "private",
        completeness: "complete", preview_mode_hint: "overlay", state: "ready",
      }], rowCount: 1 };
    }
    if (text.includes("SELECT candidate_revision_id, revision_number")) {
      return { rows: [
        { candidate_revision_id: "revision-1", revision_number: "1", parent_revision_id: null },
        { candidate_revision_id: "revision-2", revision_number: "2", parent_revision_id: "revision-1" },
      ], rowCount: 2 };
    }
    if (text.includes("FROM candidate_revision") && text.includes("candidate_revision_id =")) {
      const revisionId = String(params?.[0]);
      const payload = revision(revisionId === "revision-2" ? 2 : 1);
      return { rows: [{ candidate_revision_id: payload.id, candidate_set_id: "set-1", revision_number: String(payload.revisionNumber), parent_revision_id: payload.parentRevisionId ?? null, payload }], rowCount: 1 };
    }
    if (text.includes("FROM candidate_revision") && text.includes("WHERE candidate_set_id")) {
      return { rows: [1, 2].map((number) => {
        const payload = revision(number);
        return { candidate_revision_id: payload.id, candidate_set_id: "set-1", revision_number: String(number), parent_revision_id: payload.parentRevisionId ?? null, payload };
      }), rowCount: 2 };
    }
    if (text.includes("WHERE snapshot_id")) {
      return { rows: [{ snapshot_id: "snapshot-0", board_id: baseBoardId, board_sequence: String(baseSequence), document: board(baseSequence, baseBoardId), content_hash: "hash-0", created_at: "2026-07-17T00:00:00.000Z" }], rowCount: 1 };
    }
    if (text.includes("FROM board_head")) {
      return { rows: [{ current_sequence: String(currentSequence) }], rowCount: 1 };
    }
    if (text.includes("ORDER BY board_sequence DESC")) {
      return { rows: [{ snapshot_id: `snapshot-${currentSequence}`, board_id: "board-1", board_sequence: String(currentSequence), document: board(currentSequence), content_hash: `hash-${currentSequence}`, created_at: "2026-07-17T00:00:00.000Z" }], rowCount: 1 };
    }
    throw new Error(`unexpected query: ${text}`);
  };
  const client: SqlClient = {
    query,
    async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      transactions += 1;
      return fn({ query });
    },
  };
  return { client, queries, transactions: () => transactions };
}

test("loads the candidate, ordered revisions, base and current board in one read-only transaction", async () => {
  const fake = fakeClient(0);
  const result = await new PostgresCandidatePreviewFacade(fake.client).previewCandidateSet(
    "board-1", "set-1", "agent-1",
  );
  assert.equal(fake.transactions(), 1);
  assert.deepEqual(result.revisions.map((item) => item.id), ["revision-1", "revision-2"]);
  assert.equal(result.preview.verdict, "clean");
  assert.deepEqual(result.artifactDiffs, []);
  assert.equal(fake.queries.some((query) => /\b(?:INSERT|UPDATE|DELETE)\b/u.test(query)), false);
});

test("reports sequence drift and fails closed on board ownership or head corruption", async () => {
  const stale = await new PostgresCandidatePreviewFacade(fakeClient(1).client).previewCandidateSet(
    "board-1", "set-1", "agent-1",
  );
  assert.equal(stale.preview.verdict, "stale");
  assert.equal(stale.preview.currentBoardSequence, 1);

  await assert.rejects(
    () => new PostgresCandidatePreviewFacade(fakeClient(0, "board-2").client).previewCandidateSet("board-1", "set-1", "agent-1"),
    CandidatePreviewFacadeRejected,
  );
  await assert.rejects(
    () => new PostgresCandidatePreviewFacade(fakeClient(1, "board-1", 1).client).previewCandidateSet("board-1", "set-1", "agent-1"),
    CandidatePreviewFacadeRejected,
  );

  const corrupt = fakeClient(1);
  const original = corrupt.client.query;
  corrupt.client.query = original;
  await assert.rejects(
    () => new PostgresCandidatePreviewFacade({
      ...corrupt.client,
      async transaction(fn) {
        return fn({ query: async (text, params) => {
          if (text.includes("ORDER BY board_sequence DESC")) {
            return { rows: [{ snapshot_id: "snapshot-0", board_id: "board-1", board_sequence: "0", document: board(0), content_hash: "hash-0", created_at: "2026-07-17T00:00:00.000Z" }], rowCount: 1 };
          }
          return corrupt.client.query(text, params);
        } });
      },
    }).previewCandidateSet("board-1", "set-1", "agent-1"),
    PostgresCodecError,
  );
});
