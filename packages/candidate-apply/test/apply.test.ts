import assert from "node:assert/strict";
import test from "node:test";
import type {
  CandidateRevisionDraft,
  CandidateStore,
} from "@societas/candidate-store";
import { InMemoryCandidateStore } from "@societas/candidate-store";
import type {
  BoardCommand,
  BoardTransaction,
  Precondition,
} from "@societas/board-schema";
import type {
  ApplyCommandContext,
  ApplyCommandResult,
} from "@societas/board-service";
import {
  applyCandidateSet,
  CandidateApplyRejected,
  InMemoryCandidateApplyIdempotencyStore,
  type ApplyCandidateSetContext,
  type BoardApplyPort,
  type CandidateApplyCurrentStateInput,
  type CandidateApplyCurrentStatePort,
} from "../src/index.js";

const APPLIED_AT = "2026-07-16T14:30:00.000Z";

function revision(id: string, preconditions: Precondition[]): CandidateRevisionDraft {
  return {
    id,
    proposedOperations: [
      { operationId: `operation-${id}`, schemaVersion: 1, type: "createElement" } as never,
    ],
    proposedArtifactRevisions: [],
    preconditions,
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
    id: "set-1",
    taskId: "task-1",
    creatorActorId: "actor-1",
    baseSnapshotId: "snapshot-7",
    baseBoardSequence: 7,
    completeness: "complete",
    previewModeHint: "overlay",
    idempotencyKey: "create-set-1",
    requestHash: "hash-create-set-1",
  });
  const revisions = [
    revision("revision-1", [
      {
        entityType: "context",
        entityId: "context-1",
        expectedRevisionId: "context-revision-1",
      },
    ]),
    revision("revision-2", [
      {
        entityType: "artifact",
        entityId: "artifact-1",
        expectedContentHash: "artifact-hash-1",
      },
    ]),
  ];
  for (const candidateRevision of revisions) {
    await store.appendCandidateRevision({
      candidateSetId: "set-1",
      actorId: "actor-1",
      idempotencyKey: `append-${candidateRevision.id}`,
      requestHash: `hash-append-${candidateRevision.id}`,
      revision: candidateRevision,
    });
  }
  await store.transitionCandidateSet({
    candidateSetId: "set-1",
    actorId: "actor-1",
    targetState: "ready",
  });
  return store;
}

function acceptedTransaction(command: BoardCommand, context: ApplyCommandContext): BoardTransaction {
  return {
    transactionId: context.transactionId,
    boardId: command.boardId,
    actor: context.actor,
    source: "agent-apply",
    idempotencyKey: command.idempotencyKey,
    preconditions: command.preconditions,
    operations: command.operations,
    beforeBoardRevision: 7,
    afterBoardRevision: 8,
    createdArtifactRevisionIds: [],
    acceptedAt: context.acceptedAt,
    boardSequence: 8,
  };
}

class FakeBoardApply implements BoardApplyPort {
  calls: Array<{ command: BoardCommand; context: ApplyCommandContext }> = [];
  result: "accepted" | "conflict" = "accepted";

  async applyCommand(
    command: BoardCommand,
    context: ApplyCommandContext,
  ): Promise<ApplyCommandResult> {
    this.calls.push({ command: structuredClone(command), context: structuredClone(context) });
    if (this.result === "conflict") {
      return {
        status: "conflict",
        rejection: { code: "precondition_failed", message: "stale board" },
      };
    }
    return { status: "accepted", transaction: acceptedTransaction(command, context) };
  }
}

class FakeCurrentState implements CandidateApplyCurrentStatePort {
  readonly calls: CandidateApplyCurrentStateInput[] = [];
  boardSequences = [7];
  currentPreconditionStates: Array<{
    entityType: "artifact" | "context" | "designSystem";
    entityId: string;
    revisionId?: string;
    contentHash?: string;
  }> = [
    {
      entityType: "context",
      entityId: "context-1",
      revisionId: "context-revision-1",
    },
    {
      entityType: "artifact",
      entityId: "artifact-1",
      contentHash: "artifact-hash-1",
    },
  ];

  async loadCurrentState(input: CandidateApplyCurrentStateInput) {
    this.calls.push(structuredClone(input));
    const currentBoardSequence =
      this.boardSequences[Math.min(this.calls.length - 1, this.boardSequences.length - 1)] ??
      7;
    return {
      currentBoardSequence,
      board: { elementRevision: () => undefined },
      currentPreconditionStates: structuredClone(this.currentPreconditionStates),
    };
  }
}

class DelayedCandidateStore implements CandidateStore {
  transitionCompleted = false;

  constructor(private readonly delegate: CandidateStore) {}

  async createCandidateSet(input: unknown) {
    return this.delegate.createCandidateSet(input);
  }

  async appendCandidateRevision(input: unknown) {
    return this.delegate.appendCandidateRevision(input);
  }

  async transitionCandidateSet(input: unknown) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    const candidateSet = await this.delegate.transitionCandidateSet(input);
    this.transitionCompleted = true;
    return candidateSet;
  }

  async shareCandidateSet(input: unknown) {
    return this.delegate.shareCandidateSet(input);
  }

  async getCandidateSet(candidateSetId: string, requesterActorId: string) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    return this.delegate.getCandidateSet(candidateSetId, requesterActorId);
  }

  async getCandidateRevision(revisionId: string, requesterActorId: string) {
    return this.delegate.getCandidateRevision(revisionId, requesterActorId);
  }

  async listCandidateSetsForTask(taskId: string, requesterActorId: string) {
    return this.delegate.listCandidateSetsForTask(taskId, requesterActorId);
  }

  async listCandidateRevisions(candidateSetId: string, requesterActorId: string) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    return this.delegate.listCandidateRevisions(candidateSetId, requesterActorId);
  }
}

async function context(
  candidateStore: CandidateStore | undefined = undefined,
  boardApply = new FakeBoardApply(),
  currentState = new FakeCurrentState(),
): Promise<ApplyCandidateSetContext & {
  boardApply: FakeBoardApply;
  currentState: FakeCurrentState;
}> {
  candidateStore ??= await readyStore();
  return {
    candidateStore,
    boardApply,
    currentState,
    idempotencyStore: new InMemoryCandidateApplyIdempotencyStore(),
    boardId: "board-1",
    commandId: "command-apply-set-1",
    clientTimestamp: APPLIED_AT,
    boardContext: {
      tenantId: "tenant-1",
      actor: { actorId: "actor-1", actorType: "agent" },
      transactionId: "transaction-8",
      acceptedAt: APPLIED_AT,
      snapshotId: "snapshot-8",
      outboxEventId: "outbox-8",
      correlationId: "correlation-1",
    },
  };
}

function input(): Record<string, unknown> {
  return {
    candidateSetId: "set-1",
    actorId: "actor-1",
    idempotencyKey: "apply-set-1",
    requestHash: "hash-apply-set-1",
    expectedBaseBoardSequence: 7,
  };
}

function rejectionCode(action: () => Promise<unknown>): Promise<string | undefined> {
  return action().then(
    () => undefined,
    (error: unknown) => {
      assert.ok(error instanceof CandidateApplyRejected);
      return error.rejection.code;
    },
  );
}

test("ready candidate revisions flatten into one atomic board command and transition applied", async () => {
  const ctx = await context();
  const result = await applyCandidateSet(input(), ctx);
  assert.deepEqual(result, {
    status: "applied",
    transactionId: "transaction-8",
    appliedRevisionIds: ["revision-1", "revision-2"],
  });
  assert.equal(ctx.boardApply.calls.length, 1);
  assert.equal(ctx.boardApply.calls[0]?.context.source, "agent-apply");
  assert.deepEqual(
    ctx.boardApply.calls[0]?.command.operations.map((operation) => operation.operationId),
    ["operation-revision-1", "operation-revision-2"],
  );
  assert.deepEqual(ctx.boardApply.calls[0]?.command.preconditions[0], {
    entityType: "board",
    entityId: "board-1",
    expectedRevision: 7,
  });
  assert.deepEqual(ctx.currentState.calls, [
    {
      boardId: "board-1",
      candidateSet: {
        ...(await ctx.candidateStore.getCandidateSet("set-1", "actor-1")),
        state: "ready",
      },
      revisions: await ctx.candidateStore.listCandidateRevisions("set-1", "actor-1"),
    },
  ]);
  assert.deepEqual(ctx.boardApply.calls[0]?.command.preconditions.slice(1), [
    {
      entityType: "context",
      entityId: "context-1",
      expectedRevisionId: "context-revision-1",
    },
    {
      entityType: "artifact",
      entityId: "artifact-1",
      expectedContentHash: "artifact-hash-1",
    },
  ]);
  assert.deepEqual(
    ctx.boardApply.calls[0]?.context.currentPreconditionStates,
    ctx.currentState.currentPreconditionStates,
  );
  assert.equal(
    (await ctx.candidateStore.getCandidateSet("set-1", "actor-1"))?.state,
    "applied",
  );
});

test("artifact proposals materialize after Board acceptance and are recorded on the transaction context", async () => {
  const store = new InMemoryCandidateStore();
  await store.createCandidateSet({
    id: "set-1",
    taskId: "task-1",
    creatorActorId: "actor-1",
    baseSnapshotId: "snapshot-7",
    baseBoardSequence: 7,
    completeness: "complete",
    previewModeHint: "preview-branch",
    idempotencyKey: "create-artifact-set",
    requestHash: "hash-create-artifact-set",
  });
  const artifactRevision = revision("revision-artifact", [{
    entityType: "artifact",
    entityId: "artifact-1",
    expectedRevisionId: "artifact-revision-1",
    expectedContentHash: "artifact-hash-1",
  }]);
  artifactRevision.proposedOperations = [{
    operationId: "operation-replace-artifact",
    schemaVersion: 1,
    type: "replaceArtifactRevision",
    elementId: "element-1",
    artifactId: "artifact-1",
    artifactRevisionId: "artifact-revision-2",
  }];
  artifactRevision.proposedArtifactRevisions = [{
    proposedRevisionId: "artifact-revision-2",
    artifactId: "artifact-1",
    baseArtifactRevisionId: "artifact-revision-1",
    recipeKind: "prototype_document",
    contentHash: "artifact-hash-2",
  }];
  await store.appendCandidateRevision({
    candidateSetId: "set-1",
    actorId: "actor-1",
    idempotencyKey: "append-artifact-revision",
    requestHash: "hash-append-artifact-revision",
    revision: artifactRevision,
  });
  await store.transitionCandidateSet({
    candidateSetId: "set-1",
    actorId: "actor-1",
    targetState: "ready",
  });
  const boardApply = new FakeBoardApply();
  const currentState = new FakeCurrentState();
  currentState.currentPreconditionStates = [{
    entityType: "artifact",
    entityId: "artifact-1",
    revisionId: "artifact-revision-1",
    contentHash: "artifact-hash-1",
  }];
  const ctx = await context(store, boardApply, currentState);
  const materialized: string[] = [];
  ctx.artifactMaterializer = {
    async materializeProposedArtifactRevisions(materializeInput) {
      assert.equal(boardApply.calls.length, 1);
      assert.equal(materializeInput.actorId, "actor-1");
      materialized.push("artifact-revision-2");
      return ["artifact-revision-2"];
    },
  };

  const result = await applyCandidateSet(input(), ctx);

  assert.equal(result.status, "applied");
  assert.deepEqual(materialized, ["artifact-revision-2"]);
  assert.deepEqual(boardApply.calls[0]?.context.createdArtifactRevisionIds, ["artifact-revision-2"]);
});

test("awaits delayed candidate reads and transition before returning applied", async () => {
  const candidateStore = new DelayedCandidateStore(await readyStore());
  const ctx = await context(candidateStore);

  const result = await applyCandidateSet(input(), ctx);

  assert.equal(result.status, "applied");
  assert.equal(candidateStore.transitionCompleted, true);
  assert.equal(
    (await candidateStore.getCandidateSet("set-1", "actor-1"))?.state,
    "applied",
  );
});

test("non-ready candidate rejects before classifier or board apply", async () => {
  const store = new InMemoryCandidateStore();
  await store.createCandidateSet({
    id: "set-1",
    taskId: "task-1",
    creatorActorId: "actor-1",
    baseSnapshotId: "snapshot-7",
    baseBoardSequence: 7,
    completeness: "complete",
    previewModeHint: "overlay",
    idempotencyKey: "create-set-1",
    requestHash: "hash-create-set-1",
  });
  const ctx = await context(store);
  assert.equal(await rejectionCode(() => applyCandidateSet(input(), ctx)), "candidate_set_not_ready");
  assert.equal(ctx.currentState.calls.length, 0);
  assert.equal(ctx.boardApply.calls.length, 0);
});

test("classifier conflict is returned idempotently without board apply or transition", async () => {
  const ctx = await context();
  ctx.currentState.boardSequences = [8];
  const first = await applyCandidateSet(input(), ctx);
  ctx.currentState.boardSequences = [7];
  const replay = await applyCandidateSet(input(), ctx);
  assert.deepEqual(replay, first);
  assert.equal(first.status, "conflict");
  assert.equal(ctx.currentState.calls.length, 1);
  assert.equal(ctx.boardApply.calls.length, 0);
  assert.equal(
    (await ctx.candidateStore.getCandidateSet("set-1", "actor-1"))?.state,
    "ready",
  );
});

test("successful apply replays after the set becomes terminal without a second board write", async () => {
  const ctx = await context();
  const first = await applyCandidateSet(input(), ctx);
  const replay = await applyCandidateSet(input(), ctx);
  assert.deepEqual(replay, first);
  assert.equal(ctx.boardApply.calls.length, 1);
  assert.equal(ctx.currentState.calls.length, 1);
});

test("same idempotency key with a different request hash rejects", async () => {
  const ctx = await context();
  await applyCandidateSet(input(), ctx);
  assert.equal(
    await rejectionCode(() =>
      applyCandidateSet({ ...input(), requestHash: "different-hash" }, ctx),
    ),
    "idempotency_key_reused",
  );
  assert.equal(ctx.boardApply.calls.length, 1);
});

test("board conflict is reclassified and never transitions the candidate", async () => {
  const ctx = await context();
  ctx.boardApply.result = "conflict";
  ctx.currentState.boardSequences = [7, 8];
  const result = await applyCandidateSet(input(), ctx);
  assert.equal(result.status, "conflict");
  assert.equal(ctx.boardApply.calls.length, 1);
  assert.equal(ctx.currentState.calls.length, 2);
  assert.equal(
    (await ctx.candidateStore.getCandidateSet("set-1", "actor-1"))?.state,
    "ready",
  );
});

test("closed input rejects smuggled server fields and numeric coercion", async () => {
  const ctx = await context();
  assert.equal(
    await rejectionCode(() =>
      applyCandidateSet({ ...input(), transactionId: "attacker-transaction" }, ctx),
    ),
    "forbidden_field",
  );
  assert.equal(
    await rejectionCode(() =>
      applyCandidateSet({ ...input(), actorId: 123 }, ctx),
    ),
    "invalid_input",
  );
  assert.equal(ctx.boardApply.calls.length, 0);
});

test("board context must identify the same applying agent", async () => {
  const ctx = await context();
  ctx.boardContext.actor = { actorId: "actor-1", actorType: "human" };
  assert.equal(
    await rejectionCode(() => applyCandidateSet(input(), ctx)),
    "invalid_apply_context",
  );
  assert.equal(ctx.boardApply.calls.length, 0);
});
