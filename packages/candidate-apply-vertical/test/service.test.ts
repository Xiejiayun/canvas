import assert from "node:assert/strict";
import test from "node:test";
import type {
  BoardDocument,
  BoardOperation,
  ID,
  NewElementInput,
} from "@societas/board-schema";
import { ROOT_PARENT } from "@societas/board-schema";
import {
  BoardService,
  type ApplyCommandContext,
} from "@societas/board-service";
import {
  InMemoryCandidateApplyIdempotencyStore,
  CandidateApplyRejected,
  type ConflictClassifier,
} from "@societas/candidate-apply";
import type { ConflictReport } from "@societas/candidate-conflict";
import {
  InMemoryCandidateStore,
  type CandidateRevisionDraft,
} from "@societas/candidate-store";
import {
  InMemoryPersistenceAdapter,
  type BoardSnapshotRecord,
} from "@societas/persistence-ports";
import { applyCandidateSetVertical } from "../src/index.js";

const ACCEPTED_AT = "2026-07-17T00:00:00.000Z";
const BOARD_ID = "board-1";
const ACTOR_ID = "agent-1";

function emptyBoard(): BoardDocument {
  return {
    id: BOARD_ID,
    projectId: "project-1",
    schemaVersion: 1,
    boardRevision: 0,
    contextRevisionId: "context-1",
    elements: {},
    orderByParent: { [ROOT_PARENT]: [] },
    createdAt: ACCEPTED_AT,
    updatedAt: ACCEPTED_AT,
  };
}

function initialSnapshot(): BoardSnapshotRecord {
  return {
    snapshotId: "snapshot-0",
    boardId: BOARD_ID,
    boardSequence: 0,
    document: emptyBoard(),
    contentHash: "initial-hash",
    createdAt: ACCEPTED_AT,
    verified: true,
  };
}

function shape(id: string): NewElementInput {
  return {
    id,
    type: "shape",
    schemaVersion: 1,
    transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 },
    opacity: 1,
    visible: true,
    locked: false,
    shape: "rectangle",
    width: 100,
    height: 80,
  };
}

function createOperation(elementId: string): BoardOperation {
  return {
    operationId: `operation-${elementId}`,
    schemaVersion: 1,
    type: "createElement",
    element: shape(elementId),
  };
}

function revision(id: string, elementId: string): CandidateRevisionDraft {
  return {
    id,
    proposedOperations: [createOperation(elementId)],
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
  };
}

/**
 * Builds a ready candidate set whose flattened operations create real elements
 * against a board that starts at revision 0.
 */
async function readyStore(): Promise<InMemoryCandidateStore> {
  const store = new InMemoryCandidateStore();
  await store.createCandidateSet({
    id: "set-1",
    taskId: "task-1",
    creatorActorId: ACTOR_ID,
    baseSnapshotId: "snapshot-0",
    baseBoardSequence: 0,
    completeness: "complete",
    previewModeHint: "overlay",
    idempotencyKey: "create-set-1",
    requestHash: "hash-create-set-1",
  });
  const revisions: Array<[string, string]> = [
    ["revision-1", "shape-a"],
    ["revision-2", "shape-b"],
  ];
  for (const [id, elementId] of revisions) {
    await store.appendCandidateRevision({
      candidateSetId: "set-1",
      actorId: ACTOR_ID,
      idempotencyKey: `append-${id}`,
      requestHash: `hash-append-${id}`,
      revision: revision(id, elementId),
    });
  }
  await store.transitionCandidateSet({
    candidateSetId: "set-1",
    actorId: ACTOR_ID,
    targetState: "ready",
  });
  return store;
}

class NoConflictClassifier implements ConflictClassifier {
  calls = 0;
  classify(): ConflictReport | null {
    this.calls += 1;
    return null;
  }
}

function boardContext(): ApplyCommandContext {
  return {
    tenantId: "tenant-1",
    actor: { actorId: ACTOR_ID, actorType: "agent" },
    transactionId: "transaction-1",
    acceptedAt: ACCEPTED_AT,
    snapshotId: "snapshot-1",
    outboxEventId: "outbox-1",
    outboxSequence: 1,
    correlationId: "correlation-1",
  };
}

interface Harness {
  port: InMemoryPersistenceAdapter;
  service: BoardService;
  candidateStore: InMemoryCandidateStore;
  classifier: NoConflictClassifier;
  idempotencyStore: InMemoryCandidateApplyIdempotencyStore;
}

async function harness(
  candidateStore: InMemoryCandidateStore | undefined = undefined,
): Promise<Harness> {
  candidateStore ??= await readyStore();
  const port = new InMemoryPersistenceAdapter([initialSnapshot()]);
  return {
    port,
    service: new BoardService(port),
    candidateStore,
    classifier: new NoConflictClassifier(),
    idempotencyStore: new InMemoryCandidateApplyIdempotencyStore(),
  };
}

function ports(h: Harness) {
  return {
    boardService: h.service,
    candidateStore: h.candidateStore,
    conflictClassifier: h.classifier,
    idempotencyStore: h.idempotencyStore,
    boardId: BOARD_ID as ID,
    clientTimestamp: ACCEPTED_AT,
  };
}

function input(): Record<string, unknown> {
  return {
    candidateSetId: "set-1",
    actorId: ACTOR_ID,
    idempotencyKey: "apply-set-1",
    requestHash: "hash-apply-set-1",
    expectedBaseBoardSequence: 0,
  };
}

test("ready candidate set lands as one accepted transaction on the real board", async () => {
  const h = await harness();
  const result = await applyCandidateSetVertical(input(), ports(h), {
    boardContext: boardContext(),
    commandId: "command-apply-set-1",
  });

  assert.equal(result.status, "applied");
  if (result.status !== "applied") throw new Error("unreachable");
  assert.deepEqual(result.appliedRevisionIds, ["revision-1", "revision-2"]);

  const snapshot = await h.port.getLatestBoardSnapshot(BOARD_ID);
  assert.ok(snapshot);
  assert.equal(snapshot.document.boardRevision, 1);
  assert.deepEqual(snapshot.document.orderByParent[ROOT_PARENT], ["shape-a", "shape-b"]);
  assert.ok(snapshot.document.elements["shape-a"]);
  assert.ok(snapshot.document.elements["shape-b"]);

  const transaction = await h.port.getBoardTransaction(result.transactionId);
  assert.ok(transaction);
  assert.equal(transaction.source, "agent-apply");
  assert.equal(
    (await h.candidateStore.getCandidateSet("set-1", ACTOR_ID))?.state,
    "applied",
  );
});

test("idempotent replay returns the prior result without a second board write", async () => {
  const h = await harness();
  const first = await applyCandidateSetVertical(input(), ports(h), {
    boardContext: boardContext(),
    commandId: "command-apply-set-1",
  });
  const before = await h.port.getLatestBoardSnapshot(BOARD_ID);

  const replay = await applyCandidateSetVertical(input(), ports(h), {
    boardContext: boardContext(),
    commandId: "command-apply-set-1",
  });
  const after = await h.port.getLatestBoardSnapshot(BOARD_ID);

  assert.deepEqual(replay, first);
  assert.equal(before?.boardSequence, after?.boardSequence);
});

test("a stale expectedBaseBoardSequence is rejected by the candidate store before any board write", async () => {
  const h = await harness();
  await assert.rejects(
    applyCandidateSetVertical(
      { ...input(), expectedBaseBoardSequence: 5 },
      ports(h),
      { boardContext: boardContext(), commandId: "command-apply-set-1" },
    ),
    (error: unknown) =>
      error instanceof CandidateApplyRejected &&
      error.rejection.code === "candidate_base_mismatch",
  );
  const snapshot = await h.port.getLatestBoardSnapshot(BOARD_ID);
  assert.equal(snapshot?.boardSequence, 0);
});

test("a non-agent board context is rejected before touching the board", async () => {
  const h = await harness();
  const humanContext: ApplyCommandContext = {
    ...boardContext(),
    actor: { actorId: ACTOR_ID, actorType: "human" },
  };
  await assert.rejects(
    applyCandidateSetVertical(input(), ports(h), {
      boardContext: humanContext,
      commandId: "command-apply-set-1",
    }),
    (error: unknown) =>
      error instanceof CandidateApplyRejected &&
      error.rejection.code === "invalid_apply_context",
  );
  const snapshot = await h.port.getLatestBoardSnapshot(BOARD_ID);
  assert.equal(snapshot?.boardSequence, 0);
});
