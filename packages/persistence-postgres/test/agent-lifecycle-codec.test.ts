import assert from "node:assert/strict";
import { test } from "node:test";

import { AgentLifecycleRejected } from "@societas/agent-lifecycle";

import {
  decodeGeneratedCandidates,
  rowToAgentTask,
} from "../src/agent-lifecycle-codec.js";

function generated() {
  return {
    candidateSet: {
      id: "set-1",
      taskId: "task-1",
      baseSnapshotId: "snapshot-1",
      baseBoardSequence: 0,
      visibility: "private",
      completeness: "complete",
      previewModeHint: "overlay",
      state: "ready",
      revisionIds: ["revision-1"],
    },
    revisions: [
      {
        id: "revision-1",
        candidateSetId: "set-1",
        revisionNumber: 1,
        proposedOperations: [],
        proposedArtifactRevisions: [],
        preconditions: [],
        previewRefs: [],
        validation: { status: "valid", messages: [] },
        provenance: {
          source: "agent-apply",
          taskId: "task-1",
          attemptId: "attempt-1",
          providerId: "provider-1",
          modelOrAgentId: "model-1",
        },
      },
    ],
  };
}

test("generated candidate decoding is closed and preserves task linkage", () => {
  const value = generated();
  const decoded = decodeGeneratedCandidates(value, "task-1");
  assert.deepEqual(decoded, value);
  value.candidateSet.taskId = "other-task";
  assert.throws(
    () => decodeGeneratedCandidates(value, "task-1"),
    (error: unknown) =>
      error instanceof AgentLifecycleRejected && error.rejection.code === "corrupt_record",
  );
});

test("malformed generated candidates fail before a persistence operation can start", () => {
  const malformed = { ...generated(), unexpected: true };
  assert.throws(
    () => decodeGeneratedCandidates(malformed, "task-1"),
    (error: unknown) =>
      error instanceof AgentLifecycleRejected && error.rejection.code === "corrupt_record",
  );
});

test("lifecycle row decoding maps unsafe BIGINT and stored JSON errors to corrupt_record", () => {
  const payload = {
    id: "task-1",
    projectId: "project-1",
    boardId: "board-1",
    actorId: "actor-1",
    capability: "generate",
    structuredIntent: {},
    selectionProjection: {
      selectedElementIds: [],
      pinnedContextRevisionId: "context-1",
      allowedOperationTypes: [],
    },
    contextRevisionId: "context-1",
    baseBoardRevision: 0,
    visibility: "private",
    status: "queued",
    createdAt: "2026-07-17T00:00:00.000Z",
  };
  const row = {
    task_id: "task-1",
    tenant_id: "tenant-1",
    project_id: "project-1",
    board_id: "board-1",
    actor_id: "actor-1",
    status: "queued",
    version: String(BigInt(Number.MAX_SAFE_INTEGER) + 1n),
    current_attempt_number: "1",
    queued_at: payload.createdAt,
    updated_at: payload.createdAt,
    payload,
  };
  assert.throws(
    () => rowToAgentTask(row),
    (error: unknown) =>
      error instanceof AgentLifecycleRejected && error.rejection.code === "corrupt_record",
  );
  assert.throws(
    () => rowToAgentTask({ ...row, version: "1", payload: new Date() }),
    (error: unknown) =>
      error instanceof AgentLifecycleRejected && error.rejection.code === "corrupt_record",
  );
  const owned = rowToAgentTask({ ...row, version: "1", payload: { ...payload, requestedByActorId: "authenticated-user" } });
  assert.equal(owned.durable.task.requestedByActorId, "authenticated-user");
});
