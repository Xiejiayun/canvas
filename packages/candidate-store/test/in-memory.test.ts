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

async function rejectionCode(
  action: () => Promise<unknown>,
): Promise<string | undefined> {
  try {
    await action();
    return undefined;
  } catch (error) {
    assert.ok(error instanceof CandidateStoreRejected);
    return error.rejection.code;
  }
}

test("create defaults to creator-private draft state", async () => {
  const store = new InMemoryCandidateStore();
  const created = await store.createCandidateSet(createInput());
  assert.equal(created.visibility, "private");
  assert.equal(created.state, "draft");
  assert.deepEqual(created.revisionIds, []);
});

test("state machine allows only draft to ready to one terminal state", async () => {
  const store = new InMemoryCandidateStore();
  await store.createCandidateSet(createInput());
  assert.equal(
    await rejectionCode(() =>
      store.transitionCandidateSet({
        candidateSetId: "set-1",
        actorId: "actor-1",
        targetState: "applied",
      }),
    ),
    "invalid_state_transition",
  );
  assert.equal(
    await rejectionCode(() =>
      store.transitionCandidateSet({
        candidateSetId: "set-1",
        actorId: "actor-1",
        targetState: "ready",
      }),
    ),
    "invalid_state_transition",
  );
  await store.appendCandidateRevision(appendInput());
  assert.equal(
    (
      await store.transitionCandidateSet({
        candidateSetId: "set-1",
        actorId: "actor-1",
        targetState: "ready",
      })
    ).state,
    "ready",
  );
  assert.equal(
    (
      await store.transitionCandidateSet({
        candidateSetId: "set-1",
        actorId: "actor-1",
        targetState: "applied",
      })
    ).state,
    "applied",
  );
  assert.equal(
    await rejectionCode(() =>
      store.transitionCandidateSet({
        candidateSetId: "set-1",
        actorId: "actor-1",
        targetState: "discarded",
      }),
    ),
    "invalid_state_transition",
  );
});

test("private candidates reject non-creator reads and lists filter them", async () => {
  const store = new InMemoryCandidateStore();
  await store.createCandidateSet(createInput());
  await store.appendCandidateRevision(appendInput());
  assert.equal(
    await rejectionCode(() => store.getCandidateSet("set-1", "actor-2")),
    "candidate_not_visible",
  );
  assert.equal(
    await rejectionCode(() => store.getCandidateRevision("revision-1", "actor-2")),
    "candidate_not_visible",
  );
  assert.deepEqual(await store.listCandidateSetsForTask("task-1", "actor-2"), []);
});

test("only the creator may share and shared candidates become readable", async () => {
  const store = new InMemoryCandidateStore();
  await store.createCandidateSet(createInput());
  await store.appendCandidateRevision(appendInput());
  assert.equal(
    await rejectionCode(() =>
      store.shareCandidateSet({ candidateSetId: "set-1", actorId: "actor-2" }),
    ),
    "candidate_mutation_forbidden",
  );
  const shared = await store.shareCandidateSet({
    candidateSetId: "set-1",
    actorId: "actor-1",
  });
  assert.equal(shared.visibility, "shared");
  assert.equal(
    (
      await store.shareCandidateSet({ candidateSetId: "set-1", actorId: "actor-1" })
    ).visibility,
    "shared",
  );
  assert.equal((await store.getCandidateSet("set-1", "actor-2"))?.id, "set-1");
  assert.equal(
    (await store.getCandidateRevision("revision-1", "actor-2"))?.id,
    "revision-1",
  );
});

test("append assigns monotonic revisions and store-owned lineage", async () => {
  const store = new InMemoryCandidateStore();
  await store.createCandidateSet(createInput());
  const first = await store.appendCandidateRevision(appendInput("revision-1"));
  await store.transitionCandidateSet({
    candidateSetId: "set-1",
    actorId: "actor-1",
    targetState: "ready",
  });
  const second = await store.appendCandidateRevision(appendInput("revision-2"));
  assert.equal(first.candidateSetId, "set-1");
  assert.equal(first.revisionNumber, 1);
  assert.equal(first.parentRevisionId, undefined);
  assert.equal(second.candidateSetId, "set-1");
  assert.equal(second.revisionNumber, 2);
  assert.equal(second.parentRevisionId, "revision-1");
  assert.deepEqual(
    (await store.listCandidateRevisions("set-1", "actor-1")).map((item) => item.id),
    ["revision-1", "revision-2"],
  );
});

test("revision payload rejects caller-owned candidate binding fields", async () => {
  const store = new InMemoryCandidateStore();
  await store.createCandidateSet(createInput());
  for (const field of ["candidateSetId", "revisionNumber", "parentRevisionId"]) {
    const input = appendInput();
    (input["revision"] as Record<string, unknown>)[field] = "attacker-value";
    assert.equal(
      await rejectionCode(() => store.appendCandidateRevision(input)),
      "forbidden_field",
    );
  }
});

test("create and append idempotency replay exact results and reject hash conflicts", async () => {
  const store = new InMemoryCandidateStore();
  const create = createInput();
  assert.deepEqual(
    await store.createCandidateSet(create),
    await store.createCandidateSet(create),
  );
  const conflictingCreate = { ...create, requestHash: "different" };
  assert.equal(
    await rejectionCode(() => store.createCandidateSet(conflictingCreate)),
    "idempotency_key_reused",
  );
  const append = appendInput();
  assert.deepEqual(
    await store.appendCandidateRevision(append),
    await store.appendCandidateRevision(append),
  );
  assert.equal((await store.listCandidateRevisions("set-1", "actor-1")).length, 1);
  const conflictingAppend = { ...append, requestHash: "different" };
  assert.equal(
    await rejectionCode(() => store.appendCandidateRevision(conflictingAppend)),
    "idempotency_key_reused",
  );
});

test("terminal sets reject new revisions", async () => {
  const store = new InMemoryCandidateStore();
  await store.createCandidateSet(createInput());
  await store.appendCandidateRevision(appendInput());
  await store.transitionCandidateSet({
    candidateSetId: "set-1",
    actorId: "actor-1",
    targetState: "ready",
  });
  await store.transitionCandidateSet({
    candidateSetId: "set-1",
    actorId: "actor-1",
    targetState: "expired",
  });
  assert.equal(
    await rejectionCode(() => store.appendCandidateRevision(appendInput("revision-2"))),
    "candidate_set_terminal",
  );
});

test("all returned candidates and revisions are defensive clones", async () => {
  const store = new InMemoryCandidateStore();
  const created = await store.createCandidateSet(createInput());
  created.revisionIds.push("forged");
  const appended = await store.appendCandidateRevision(appendInput());
  appended.previewRefs.push("forged-preview");
  const readSet = await store.getCandidateSet("set-1", "actor-1");
  const readRevision = await store.getCandidateRevision("revision-1", "actor-1");
  assert.deepEqual(readSet?.revisionIds, ["revision-1"]);
  assert.deepEqual(readRevision?.previewRefs, []);
  readSet?.revisionIds.push("forged-again");
  readRevision?.validation.messages.push("forged-message");
  assert.deepEqual(
    (await store.getCandidateSet("set-1", "actor-1"))?.revisionIds,
    ["revision-1"],
  );
  assert.deepEqual(
    (await store.getCandidateRevision("revision-1", "actor-1"))?.validation.messages,
    [],
  );
});
