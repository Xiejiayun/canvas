import assert from "node:assert/strict";
import { test } from "node:test";

import {
  PostgresCandidatePreviewFacade,
} from "../src/index.js";
import {
  appendCandidateInput,
  boardSnapshot,
  createCandidateInput,
  ensureQueuedLifecycleTask,
} from "./fixtures.js";
import type { PostgresContractHarness } from "./harness.js";

export function registerCandidatePreviewContracts(harness: PostgresContractHarness): void {
  test("[CP01] preview reads a private candidate atomically and remains write-free", async () => {
    await harness.withDatabase(async (database) => {
      await database.boardAdapter.saveBoardSnapshot(boardSnapshot(0));
      await ensureQueuedLifecycleTask(database.lifecycleFacade, "task-set-preview", "agent-1");
      await database.candidateStore.createCandidateSet({
        ...createCandidateInput("set-preview", "agent-1", "create-preview", "hash-preview", 0),
        taskId: "task-set-preview",
        baseSnapshotId: "snapshot-board-1-0-a",
      });
      await database.candidateStore.appendCandidateRevision(
        appendCandidateInput("set-preview", "revision-preview", "agent-1"),
      );
      await database.candidateStore.transitionCandidateSet({
        candidateSetId: "set-preview", actorId: "agent-1", targetState: "ready",
      });
      const before = await database.pool.query("SELECT COUNT(*)::int AS count FROM board_transaction");
      const result = await new PostgresCandidatePreviewFacade(database.client).previewCandidateSet(
        "board-1", "set-preview", "agent-1",
      );
      const after = await database.pool.query("SELECT COUNT(*)::int AS count FROM board_transaction");
      assert.equal(result.preview.verdict, "clean");
      assert.deepEqual(result.revisions.map((revision) => revision.id), ["revision-preview"]);
      assert.equal(before.rows[0]?.["count"], after.rows[0]?.["count"]);
    });
  });

  test("[CP02] preview reports stale after the board head advances", async () => {
    await harness.withDatabase(async (database) => {
      await database.boardAdapter.saveBoardSnapshot(boardSnapshot(0));
      await ensureQueuedLifecycleTask(database.lifecycleFacade, "task-set-stale", "agent-1");
      await database.candidateStore.createCandidateSet({
        ...createCandidateInput("set-stale", "agent-1", "create-stale", "hash-stale", 0),
        taskId: "task-set-stale",
        baseSnapshotId: "snapshot-board-1-0-a",
      });
      await database.candidateStore.appendCandidateRevision(
        appendCandidateInput("set-stale", "revision-stale", "agent-1"),
      );
      await database.candidateStore.transitionCandidateSet({
        candidateSetId: "set-stale", actorId: "agent-1", targetState: "ready",
      });
      await database.boardAdapter.saveBoardSnapshot(boardSnapshot(1));
      const result = await new PostgresCandidatePreviewFacade(database.client).previewCandidateSet(
        "board-1", "set-stale", "agent-1",
      );
      assert.equal(result.preview.verdict, "stale");
      assert.equal(result.preview.currentBoardSequence, 1);
      assert.equal(result.preview.drifts[0]?.kind, "base_sequence_drift");
    });
  });
}
