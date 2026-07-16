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
import { handleCandidateApplyRequest } from "../src/index.js";

const ACCEPTED_AT = "2026-07-17T00:00:00.000Z";
const BOARD_ID = "board-1";
const ACTOR_ID = "agent-1";
const SET_ID = "set-1";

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

async function readyStore(): Promise<InMemoryCandidateStore> {
  const store = new InMemoryCandidateStore();
  await store.createCandidateSet({
    id: SET_ID,
    taskId: "task-1",
    creatorActorId: ACTOR_ID,
    baseSnapshotId: "snapshot-0",
    baseBoardSequence: 0,
    completeness: "complete",
    previewModeHint: "overlay",
    idempotencyKey: "create-set-1",
    requestHash: "hash-create-set-1",
  });
  await store.appendCandidateRevision({
    candidateSetId: SET_ID,
    actorId: ACTOR_ID,
    idempotencyKey: "append-revision-1",
    requestHash: "hash-append-revision-1",
    revision: revision("revision-1", "shape-a"),
  });
  await store.transitionCandidateSet({
    candidateSetId: SET_ID,
    actorId: ACTOR_ID,
    targetState: "ready",
  });
  return store;
}

class NoConflictClassifier implements ConflictClassifier {
  classify(): ConflictReport | null {
    return null;
  }
}

class AlwaysConflictClassifier implements ConflictClassifier {
  classify(): ConflictReport {
    return {
      conflicts: [
        { kind: "base_sequence_drift", operationId: "operation-shape-a", detail: {} },
      ],
    };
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

async function ports(
  candidateStore: InMemoryCandidateStore | undefined = undefined,
  conflictClassifier: ConflictClassifier = new NoConflictClassifier(),
) {
  candidateStore ??= await readyStore();
  const port = new InMemoryPersistenceAdapter([initialSnapshot()]);
  return {
    port,
    transportPorts: {
      facadePorts: {
        boardService: new BoardService(port),
        candidateStore,
        conflictClassifier,
        idempotencyStore: new InMemoryCandidateApplyIdempotencyStore(),
        boardId: BOARD_ID as ID,
        clientTimestamp: ACCEPTED_AT,
      },
      deps: {
        boardContext: boardContext(),
        commandId: "command-apply-set-1",
      },
    },
  };
}

function request(body: unknown): Record<string, unknown> {
  return {
    method: "POST",
    path: `/api/boards/${BOARD_ID}/candidate-sets/${SET_ID}/apply`,
    body,
  };
}

function applyBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    candidateSetId: SET_ID,
    actorId: ACTOR_ID,
    idempotencyKey: "apply-set-1",
    requestHash: "hash-apply-set-1",
    expectedBaseBoardSequence: 0,
    ...overrides,
  };
}

test("a ready candidate set applies on the real board and returns 200", async () => {
  const { port, transportPorts } = await ports();
  const response = await handleCandidateApplyRequest(request(applyBody()), transportPorts);

  assert.equal(response.statusCode, 200);
  if (response.statusCode !== 200) throw new Error("unreachable");
  assert.equal(response.body.result.status, "applied");
  assert.deepEqual(response.body.result.appliedRevisionIds, ["revision-1"]);

  const snapshot = await port.getLatestBoardSnapshot(BOARD_ID);
  assert.ok(snapshot);
  assert.equal(snapshot.document.boardRevision, 1);
  assert.ok(snapshot.document.elements["shape-a"]);
});

test("a classifier conflict returns 409 with the conflict report and no board write", async () => {
  const { port, transportPorts } = await ports(
    await readyStore(),
    new AlwaysConflictClassifier(),
  );
  const response = await handleCandidateApplyRequest(request(applyBody()), transportPorts);

  assert.equal(response.statusCode, 409);
  if (response.statusCode !== 409) throw new Error("unreachable");
  assert.equal(response.body.report.conflicts.length, 1);

  const snapshot = await port.getLatestBoardSnapshot(BOARD_ID);
  assert.equal(snapshot?.boardSequence, 0);
});

test("a candidate rejection surfaces as 422", async () => {
  const { transportPorts } = await ports();
  const response = await handleCandidateApplyRequest(
    request(applyBody({ expectedBaseBoardSequence: 5 })),
    transportPorts,
  );

  assert.equal(response.statusCode, 422);
  if (response.statusCode !== 422) throw new Error("unreachable");
  assert.equal(response.body.rejection.code, "candidate_base_mismatch");
});

test("a forbidden body field surfaces as 422 from candidate-apply", async () => {
  const { transportPorts } = await ports();
  const response = await handleCandidateApplyRequest(
    request(applyBody({ transactionId: "smuggled" })),
    transportPorts,
  );

  assert.equal(response.statusCode, 422);
  if (response.statusCode !== 422) throw new Error("unreachable");
  assert.equal(response.body.rejection.code, "forbidden_field");
});

test("envelope, method, route, and body-shape errors map to 400", async () => {
  const { transportPorts } = await ports();

  const badMethod = await handleCandidateApplyRequest(
    { ...request(applyBody()), method: "GET" },
    transportPorts,
  );
  assert.equal(badMethod.statusCode, 400);

  const badRoute = await handleCandidateApplyRequest(
    { ...request(applyBody()), path: "/api/boards/board-1/apply" },
    transportPorts,
  );
  assert.equal(badRoute.statusCode, 400);

  const extraKey = await handleCandidateApplyRequest(
    { ...request(applyBody()), extra: true },
    transportPorts,
  );
  assert.equal(extraKey.statusCode, 400);

  const bodyNotObject = await handleCandidateApplyRequest(
    request("nope"),
    transportPorts,
  );
  assert.equal(bodyNotObject.statusCode, 400);
});

test("a route/body candidateSetId mismatch is a 400 before any apply", async () => {
  const { port, transportPorts } = await ports();
  const response = await handleCandidateApplyRequest(
    request(applyBody({ candidateSetId: "set-2" })),
    transportPorts,
  );

  assert.equal(response.statusCode, 400);
  if (response.statusCode !== 400) throw new Error("unreachable");
  assert.equal(response.body.rejection.detail?.["path"], "$.body.candidateSetId");

  const snapshot = await port.getLatestBoardSnapshot(BOARD_ID);
  assert.equal(snapshot?.boardSequence, 0);
});
