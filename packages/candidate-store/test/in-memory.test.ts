import assert from "node:assert/strict";
import test from "node:test";
import {
  CandidateStoreRejected,
  InMemoryCandidateStore,
  type CandidateRevisionDraft,
  type CreateCandidateSetInput,
} from "../src/index.js";

function createInput(
  id = "set-1",
  creatorActorId = "actor-1",
): CreateCandidateSetInput {
  return {
    id,
    taskId: "task-1",
    creatorActorId,
    baseSnapshotId: "snapshot-1",
    baseBoardSequence: 7,
    completeness: "complete",
    previewModeHint: "overlay",
    idempotencyKey: `create-${id}`,
    requestHash: `hash-create-${id}`,
  };
}

function revision(id = "revision-1"): CandidateRevisionDraft {
  return {
    id,
    proposedOperations: [
      { operationId: `operation-${id}`, schemaVersion: 1, type: "createElement" } as never,
    ],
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

function appendInput(
  revisionId = "revision-1",
  idempotencyKey = `append-${revisionId}`,
): Record<string, unknown> {
  return {
    candidateSetId: "set-1",
    actorId: "actor-1",
    idempotencyKey,
    requestHash: `hash-${idempotencyKey}`,
    revision: revision(revisionId),
  };
}

function rejectionCode(action: () => unknown): string | undefined {
  try {
    action();
    return undefined;
  } catch (error) {
    assert.ok(error instanceof CandidateStoreRejected);
    return error.rejection.code;
  }
}

test("create defaults to creator-private draft state", () => {
  const store = new InMemoryCandidateStore();
  const created = store.createCandidateSet(createInput());
  assert.equal(created.visibility, "private");
  assert.equal(created.state, "draft");
  assert.deepEqual(created.revisionIds, []);
});

test("state machine allows only draft to ready to one terminal state", () => {
  const store = new InMemoryCandidateStore();
  store.createCandidateSet(createInput());
  assert.equal(
    rejectionCode(() =>
      store.transitionCandidateSet({
        candidateSetId: "set-1",
        actorId: "actor-1",
        targetState: "applied",
      }),
    ),
    "invalid_state_transition",
  );
  assert.equal(
    rejectionCode(() =>
      store.transitionCandidateSet({
        candidateSetId: "set-1",
        actorId: "actor-1",
        targetState: "ready",
      }),
    ),
    "invalid_state_transition",
  );
  store.appendCandidateRevision(appendInput());
  assert.equal(
    store.transitionCandidateSet({
      candidateSetId: "set-1",
      actorId: "actor-1",
      targetState: "ready",
    }).state,
    "ready",
  );
  assert.equal(
    store.transitionCandidateSet({
      candidateSetId: "set-1",
      actorId: "actor-1",
      targetState: "applied",
    }).state,
    "applied",
  );
  assert.equal(
    rejectionCode(() =>
      store.transitionCandidateSet({
        candidateSetId: "set-1",
        actorId: "actor-1",
        targetState: "discarded",
      }),
    ),
    "invalid_state_transition",
  );
});

test("private candidates reject non-creator reads and lists filter them", () => {
  const store = new InMemoryCandidateStore();
  store.createCandidateSet(createInput());
  store.appendCandidateRevision(appendInput());
  assert.equal(
    rejectionCode(() => store.getCandidateSet("set-1", "actor-2")),
    "candidate_not_visible",
  );
  assert.equal(
    rejectionCode(() => store.getCandidateRevision("revision-1", "actor-2")),
    "candidate_not_visible",
  );
  assert.deepEqual(store.listCandidateSetsForTask("task-1", "actor-2"), []);
});

test("only the creator may share and shared candidates become readable", () => {
  const store = new InMemoryCandidateStore();
  store.createCandidateSet(createInput());
  store.appendCandidateRevision(appendInput());
  assert.equal(
    rejectionCode(() =>
      store.shareCandidateSet({ candidateSetId: "set-1", actorId: "actor-2" }),
    ),
    "candidate_mutation_forbidden",
  );
  const shared = store.shareCandidateSet({
    candidateSetId: "set-1",
    actorId: "actor-1",
  });
  assert.equal(shared.visibility, "shared");
  assert.equal(
    store.shareCandidateSet({ candidateSetId: "set-1", actorId: "actor-1" }).visibility,
    "shared",
  );
  assert.equal(store.getCandidateSet("set-1", "actor-2")?.id, "set-1");
  assert.equal(store.getCandidateRevision("revision-1", "actor-2")?.id, "revision-1");
});

test("append assigns monotonic revisions and store-owned lineage", () => {
  const store = new InMemoryCandidateStore();
  store.createCandidateSet(createInput());
  const first = store.appendCandidateRevision(appendInput("revision-1"));
  store.transitionCandidateSet({
    candidateSetId: "set-1",
    actorId: "actor-1",
    targetState: "ready",
  });
  const second = store.appendCandidateRevision(appendInput("revision-2"));
  assert.equal(first.candidateSetId, "set-1");
  assert.equal(first.revisionNumber, 1);
  assert.equal(first.parentRevisionId, undefined);
  assert.equal(second.candidateSetId, "set-1");
  assert.equal(second.revisionNumber, 2);
  assert.equal(second.parentRevisionId, "revision-1");
  assert.deepEqual(
    store.listCandidateRevisions("set-1", "actor-1").map((item) => item.id),
    ["revision-1", "revision-2"],
  );
});

test("revision payload rejects caller-owned candidate binding fields", () => {
  const store = new InMemoryCandidateStore();
  store.createCandidateSet(createInput());
  for (const field of ["candidateSetId", "revisionNumber", "parentRevisionId"]) {
    const input = appendInput();
    (input["revision"] as Record<string, unknown>)[field] = "attacker-value";
    assert.equal(
      rejectionCode(() => store.appendCandidateRevision(input)),
      "forbidden_field",
    );
  }
});

test("create and append idempotency replay exact results and reject hash conflicts", () => {
  const store = new InMemoryCandidateStore();
  const create = createInput();
  assert.deepEqual(store.createCandidateSet(create), store.createCandidateSet(create));
  const conflictingCreate = { ...create, requestHash: "different" };
  assert.equal(
    rejectionCode(() => store.createCandidateSet(conflictingCreate)),
    "idempotency_key_reused",
  );
  const append = appendInput();
  assert.deepEqual(
    store.appendCandidateRevision(append),
    store.appendCandidateRevision(append),
  );
  assert.equal(store.listCandidateRevisions("set-1", "actor-1").length, 1);
  const conflictingAppend = { ...append, requestHash: "different" };
  assert.equal(
    rejectionCode(() => store.appendCandidateRevision(conflictingAppend)),
    "idempotency_key_reused",
  );
});

test("terminal sets reject new revisions", () => {
  const store = new InMemoryCandidateStore();
  store.createCandidateSet(createInput());
  store.appendCandidateRevision(appendInput());
  store.transitionCandidateSet({
    candidateSetId: "set-1",
    actorId: "actor-1",
    targetState: "ready",
  });
  store.transitionCandidateSet({
    candidateSetId: "set-1",
    actorId: "actor-1",
    targetState: "expired",
  });
  assert.equal(
    rejectionCode(() => store.appendCandidateRevision(appendInput("revision-2"))),
    "candidate_set_terminal",
  );
});

test("all returned candidates and revisions are defensive clones", () => {
  const store = new InMemoryCandidateStore();
  const created = store.createCandidateSet(createInput());
  created.revisionIds.push("forged");
  const appended = store.appendCandidateRevision(appendInput());
  appended.previewRefs.push("forged-preview");
  const readSet = store.getCandidateSet("set-1", "actor-1");
  const readRevision = store.getCandidateRevision("revision-1", "actor-1");
  assert.deepEqual(readSet?.revisionIds, ["revision-1"]);
  assert.deepEqual(readRevision?.previewRefs, []);
  readSet?.revisionIds.push("forged-again");
  readRevision?.validation.messages.push("forged-message");
  assert.deepEqual(store.getCandidateSet("set-1", "actor-1")?.revisionIds, ["revision-1"]);
  assert.deepEqual(
    store.getCandidateRevision("revision-1", "actor-1")?.validation.messages,
    [],
  );
});
