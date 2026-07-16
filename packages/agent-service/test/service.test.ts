import assert from "node:assert/strict";
import { test } from "node:test";

import type { AgentTask, CandidateRevision, CandidateSet } from "@societas/agent-contracts";
import type { AcceptanceContext, ProviderFn, RebaseFn } from "@societas/agent-pipeline";
import type { BoardDocument, BoardTransaction, ID } from "@societas/board-schema";

import {
  AgentServiceRejected,
  AgentTaskService,
  type AgentPersistencePort,
  type BoardBase,
} from "../src/index.js";

// ---------- in-memory port double ----------

class InMemoryPort implements AgentPersistencePort {
  boards = new Map<ID, BoardBase>();
  tasks = new Map<ID, AgentTask>();
  candidateSets = new Map<ID, CandidateSet>();
  candidateRevisions = new Map<ID, readonly CandidateRevision[]>();
  transactions: BoardTransaction[] = [];

  loadBoardBase(boardId: ID): BoardBase | undefined {
    return this.boards.get(boardId);
  }
  saveTask(task: AgentTask): void {
    this.tasks.set(task.id, task);
  }
  getTask(taskId: ID): AgentTask | undefined {
    return this.tasks.get(taskId);
  }
  saveCandidateSet(candidateSet: CandidateSet, revisions: readonly CandidateRevision[]): void {
    this.candidateSets.set(candidateSet.id, candidateSet);
    this.candidateRevisions.set(candidateSet.id, revisions);
  }
  getCandidateSet(candidateSetId: ID): CandidateSet | undefined {
    return this.candidateSets.get(candidateSetId);
  }
  updateCandidateSet(candidateSet: CandidateSet): void {
    this.candidateSets.set(candidateSet.id, candidateSet);
  }
  appendTransaction(transaction: BoardTransaction): void {
    this.transactions.push(transaction);
  }
}

// ---------- fixtures ----------

function board(): BoardBase {
  return {
    snapshotId: "snap-1",
    boardSequence: 3,
    document: {
      id: "board-1",
      boardRevision: 3,
      elements: {},
      orderByParent: {},
    } as unknown as BoardDocument,
  };
}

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
    visibility: "private",
    status: "created",
    createdAt: "2026-07-16T00:00:00.000Z",
  };
}

function acceptance(): AcceptanceContext {
  return {
    transactionId: "tx-4",
    actor: { actorId: "actor-1", actorType: "agent" },
    idempotencyKey: "key-4",
    acceptedAt: "2026-07-16T00:00:01.000Z",
  };
}

function provider(): ProviderFn {
  return () => ({
    revision: {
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
    },
  });
}

function applyingRebase(): RebaseFn {
  return (_board, revision, ctx) => ({
    status: "apply",
    transaction: {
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
    },
  });
}

function conflictingRebase(): RebaseFn {
  return () => ({ status: "conflict", reason: "precondition stale", detail: { entityId: "el-1" } });
}

function seeded(): { port: InMemoryPort; service: AgentTaskService } {
  const port = new InMemoryPort();
  port.boards.set("board-1", board());
  const service = new AgentTaskService(port);
  return { port, service };
}

// ---------- create ----------

test("createTask persists the task and rejects a duplicate id", () => {
  const { port, service } = seeded();
  service.createTask(agentTask());
  assert.equal(port.getTask("task-1")?.id, "task-1");
  assert.throws(
    () => service.createTask(agentTask()),
    (error: unknown) =>
      error instanceof AgentServiceRejected &&
      error.rejection.code === "task_already_terminal",
  );
});

// ---------- run: happy path ----------

test("runTask applies through the pipeline and appends one canonical transaction", () => {
  const { port, service } = seeded();
  service.createTask(agentTask());
  const result = service.runTask({
    taskId: "task-1",
    acceptance: acceptance(),
    provider: provider(),
    rebase: applyingRebase(),
  });
  assert.equal(result.status, "applied");
  if (result.status !== "applied") return;
  assert.equal(result.candidateSet.state, "applied");
  assert.equal(result.transaction.boardSequence, 4);
  assert.equal(port.transactions.length, 1);
  assert.equal(port.getCandidateSet(result.candidateSet.id)?.state, "applied");
});

// ---------- run: conflict never force-applies ----------

test("runTask conflict persists the candidate set but appends no transaction", () => {
  const { port, service } = seeded();
  service.createTask(agentTask());
  const result = service.runTask({
    taskId: "task-1",
    acceptance: acceptance(),
    provider: provider(),
    rebase: conflictingRebase(),
  });
  assert.equal(result.status, "conflict");
  if (result.status !== "conflict") return;
  assert.equal(result.candidateSet.state, "ready");
  assert.equal(result.reason, "precondition stale");
  assert.equal(port.transactions.length, 0);
  assert.equal(port.getCandidateSet(result.candidateSet.id)?.state, "ready");
});

// ---------- run: unknown task / board ----------

test("runTask rejects an unknown task", () => {
  const { service } = seeded();
  assert.throws(
    () =>
      service.runTask({
        taskId: "missing",
        acceptance: acceptance(),
        provider: provider(),
        rebase: applyingRebase(),
      }),
    (error: unknown) =>
      error instanceof AgentServiceRejected && error.rejection.code === "task_not_found",
  );
});

test("runTask rejects when the board is unknown", () => {
  const port = new InMemoryPort();
  const service = new AgentTaskService(port);
  service.createTask(agentTask());
  assert.throws(
    () =>
      service.runTask({
        taskId: "task-1",
        acceptance: acceptance(),
        provider: provider(),
        rebase: applyingRebase(),
      }),
    (error: unknown) =>
      error instanceof AgentServiceRejected && error.rejection.code === "board_not_found",
  );
});

// ---------- share ----------

test("shareCandidateSet flips a ready set to shared visibility", () => {
  const { port, service } = seeded();
  service.createTask(agentTask());
  const run = service.runTask({
    taskId: "task-1",
    acceptance: acceptance(),
    provider: provider(),
    rebase: conflictingRebase(),
  });
  const shared = service.shareCandidateSet(run.candidateSet.id);
  assert.equal(shared.visibility, "shared");
  assert.equal(port.getCandidateSet(run.candidateSet.id)?.visibility, "shared");
});

test("shareCandidateSet rejects an already-applied set", () => {
  const { service } = seeded();
  service.createTask(agentTask());
  const run = service.runTask({
    taskId: "task-1",
    acceptance: acceptance(),
    provider: provider(),
    rebase: applyingRebase(),
  });
  assert.throws(
    () => service.shareCandidateSet(run.candidateSet.id),
    (error: unknown) =>
      error instanceof AgentServiceRejected &&
      error.rejection.code === "candidate_not_shareable",
  );
});

// ---------- explicit apply of a shared candidate ----------

test("applyCandidateSet applies a ready candidate against the current board", () => {
  const { port, service } = seeded();
  service.createTask(agentTask());
  const run = service.runTask({
    taskId: "task-1",
    acceptance: acceptance(),
    provider: provider(),
    rebase: conflictingRebase(),
  });
  const revision = port.candidateRevisions.get(run.candidateSet.id)![0]!;
  const result = service.applyCandidateSet({
    candidateSetId: run.candidateSet.id,
    revision,
    acceptance: acceptance(),
    rebase: applyingRebase(),
  });
  assert.equal(result.status, "applied");
  if (result.status !== "applied") return;
  assert.equal(result.candidateSet.state, "applied");
  assert.equal(port.transactions.length, 1);
});

test("applyCandidateSet conflict leaves the set ready and appends nothing", () => {
  const { port, service } = seeded();
  service.createTask(agentTask());
  const run = service.runTask({
    taskId: "task-1",
    acceptance: acceptance(),
    provider: provider(),
    rebase: conflictingRebase(),
  });
  const revision = port.candidateRevisions.get(run.candidateSet.id)![0]!;
  const result = service.applyCandidateSet({
    candidateSetId: run.candidateSet.id,
    revision,
    acceptance: acceptance(),
    rebase: conflictingRebase(),
  });
  assert.equal(result.status, "conflict");
  assert.equal(port.transactions.length, 0);
  assert.equal(port.getCandidateSet(run.candidateSet.id)?.state, "ready");
});
