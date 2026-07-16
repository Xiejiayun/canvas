import assert from "node:assert/strict";
import { test } from "node:test";

import type { AgentTask, CandidateRevision, CandidateSet } from "@societas/agent-contracts";
import type { ProviderFn } from "@societas/agent-pipeline";
import {
  InMemoryCandidateStore,
  type CandidateStore,
} from "@societas/candidate-store";
import type { ID } from "@societas/board-schema";

import {
  AgentServiceRejected,
  AgentTaskService,
  type AgentTaskStore,
  type BoardBase,
  type BoardBaseReader,
  type CreateAgentTaskResult,
} from "../src/index.js";

function clone<T>(value: T): T {
  return structuredClone(value);
}

class InMemoryTaskStore implements AgentTaskStore {
  readonly tasks = new Map<ID, AgentTask>();

  async createTask(task: AgentTask): Promise<CreateAgentTaskResult> {
    if (this.tasks.has(task.id)) return { status: "already_exists" };
    const stored = clone(task);
    this.tasks.set(task.id, stored);
    return { status: "created", task: clone(stored) };
  }

  async getTask(taskId: ID): Promise<AgentTask | undefined> {
    const task = this.tasks.get(taskId);
    return task === undefined ? undefined : clone(task);
  }
}

class InMemoryBoardBaseReader implements BoardBaseReader {
  readonly boards = new Map<ID, BoardBase>();
  reads = 0;
  lastRequestedSequence: number | undefined;

  async getBoardBase(boardId: ID, boardSequence: number): Promise<BoardBase | undefined> {
    this.reads += 1;
    this.lastRequestedSequence = boardSequence;
    const board = this.boards.get(boardId);
    return board === undefined ? undefined : clone(board);
  }
}

class RecordingCandidateStore implements CandidateStore {
  readonly delegate = new InMemoryCandidateStore();
  readonly calls: string[] = [];
  transitionGate?: Promise<void>;
  onTransition?: () => void;
  shareGate?: Promise<void>;
  onShare?: () => void;

  async createCandidateSet(input: unknown): Promise<CandidateSet> {
    this.calls.push("create");
    return await this.delegate.createCandidateSet(input);
  }

  async appendCandidateRevision(input: unknown): Promise<CandidateRevision> {
    this.calls.push("append");
    return await this.delegate.appendCandidateRevision(input);
  }

  async transitionCandidateSet(input: unknown): Promise<CandidateSet> {
    this.calls.push("transition");
    this.onTransition?.();
    await this.transitionGate;
    return await this.delegate.transitionCandidateSet(input);
  }

  async shareCandidateSet(input: unknown): Promise<CandidateSet> {
    this.calls.push("share");
    this.onShare?.();
    await this.shareGate;
    return await this.delegate.shareCandidateSet(input);
  }

  async getCandidateSet(candidateSetId: ID, requesterActorId: ID): Promise<CandidateSet | undefined> {
    return await this.delegate.getCandidateSet(candidateSetId, requesterActorId);
  }

  async getCandidateRevision(
    revisionId: ID,
    requesterActorId: ID,
  ): Promise<CandidateRevision | undefined> {
    return await this.delegate.getCandidateRevision(revisionId, requesterActorId);
  }

  async listCandidateSetsForTask(taskId: ID, requesterActorId: ID): Promise<CandidateSet[]> {
    return await this.delegate.listCandidateSetsForTask(taskId, requesterActorId);
  }

  async listCandidateRevisions(candidateSetId: ID, requesterActorId: ID): Promise<CandidateRevision[]> {
    return await this.delegate.listCandidateRevisions(candidateSetId, requesterActorId);
  }
}

function agentTask(overrides: Partial<AgentTask> = {}): AgentTask {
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
    ...overrides,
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

function generationInput(providerOverride: ProviderFn = provider()) {
  return {
    taskId: "task-1",
    provider: providerOverride,
    create: { idempotencyKey: "create-key", requestHash: "create-hash" },
    revision: { idempotencyKey: "revision-key", requestHash: "revision-hash" },
  };
}

function seeded(): {
  taskStore: InMemoryTaskStore;
  boardBaseReader: InMemoryBoardBaseReader;
  candidateStore: RecordingCandidateStore;
  service: AgentTaskService;
} {
  const taskStore = new InMemoryTaskStore();
  const boardBaseReader = new InMemoryBoardBaseReader();
  boardBaseReader.boards.set("board-1", { snapshotId: "snap-1", boardSequence: 3 });
  const candidateStore = new RecordingCandidateStore();
  const service = new AgentTaskService({ taskStore, boardBaseReader, candidateStore });
  return { taskStore, boardBaseReader, candidateStore, service };
}

test("createTask awaits atomic creation and classifies duplicate ids", async () => {
  const { taskStore, service } = seeded();
  const created = await service.createTask(agentTask());
  assert.equal(created.id, "task-1");
  assert.equal((await taskStore.getTask("task-1"))?.id, "task-1");
  await assert.rejects(
    service.createTask(agentTask()),
    (error: unknown) =>
      error instanceof AgentServiceRejected &&
      error.rejection.code === "task_already_exists",
  );
});

test("generateCandidateSet stages create, revision, and ready through CandidateStore", async () => {
  const { boardBaseReader, candidateStore, service } = seeded();
  await service.createTask(agentTask());
  const result = await service.generateCandidateSet(generationInput());

  assert.equal(boardBaseReader.lastRequestedSequence, 3);
  assert.deepEqual(candidateStore.calls, ["create", "append", "transition"]);
  assert.equal(result.task.id, "task-1");
  assert.equal(result.candidateSet.state, "ready");
  assert.equal(result.candidateSet.visibility, "private");
  assert.deepEqual(result.candidateSet.revisionIds, ["rev-1"]);
  assert.equal(result.revision.candidateSetId, "task-1:candidate-set");
  assert.equal("transaction" in result, false);
});

test("generateCandidateSet rejects an unknown task before any other effect", async () => {
  const { boardBaseReader, candidateStore, service } = seeded();
  let providerCalls = 0;
  await assert.rejects(
    service.generateCandidateSet(generationInput(() => {
      providerCalls += 1;
      return provider()(agentTask());
    })),
    (error: unknown) =>
      error instanceof AgentServiceRejected && error.rejection.code === "task_not_found",
  );
  assert.equal(boardBaseReader.reads, 0);
  assert.equal(providerCalls, 0);
  assert.deepEqual(candidateStore.calls, []);
});

test("generateCandidateSet rejects a terminal task before board, provider, or candidate effects", async () => {
  const { taskStore, boardBaseReader, candidateStore, service } = seeded();
  await taskStore.createTask(agentTask({ status: "ready" }));
  let providerCalls = 0;
  await assert.rejects(
    service.generateCandidateSet(generationInput(() => {
      providerCalls += 1;
      return provider()(agentTask());
    })),
    (error: unknown) =>
      error instanceof AgentServiceRejected &&
      error.rejection.code === "task_already_terminal",
  );
  assert.equal(boardBaseReader.reads, 0);
  assert.equal(providerCalls, 0);
  assert.deepEqual(candidateStore.calls, []);
});

test("generateCandidateSet rejects a missing board before provider or candidate writes", async () => {
  const { boardBaseReader, candidateStore, service } = seeded();
  boardBaseReader.boards.clear();
  await service.createTask(agentTask());
  let providerCalls = 0;
  await assert.rejects(
    service.generateCandidateSet(generationInput(() => {
      providerCalls += 1;
      return provider()(agentTask());
    })),
    (error: unknown) =>
      error instanceof AgentServiceRejected && error.rejection.code === "board_not_found",
  );
  assert.equal(providerCalls, 0);
  assert.deepEqual(candidateStore.calls, []);
});

test("generateCandidateSet fails operationally when the board reader violates the requested pin", async () => {
  const { boardBaseReader, candidateStore, service } = seeded();
  boardBaseReader.boards.set("board-1", { snapshotId: "snap-2", boardSequence: 4 });
  await service.createTask(agentTask());
  await assert.rejects(
    service.generateCandidateSet(generationInput()),
    /mismatched board sequence/,
  );
  assert.deepEqual(candidateStore.calls, []);
});

test("provider failure performs no candidate write", async () => {
  const { candidateStore, service } = seeded();
  await service.createTask(agentTask());
  const providerError = new Error("provider unavailable");
  await assert.rejects(
    service.generateCandidateSet(generationInput(async () => {
      throw providerError;
    })),
    providerError,
  );
  assert.deepEqual(candidateStore.calls, []);
});

test("generateCandidateSet awaits the ready transition", async () => {
  const { candidateStore, service } = seeded();
  await service.createTask(agentTask());
  let releaseTransition: (() => void) | undefined;
  candidateStore.transitionGate = new Promise<void>((resolve) => {
    releaseTransition = resolve;
  });
  const started = new Promise<void>((resolve) => {
    candidateStore.onTransition = resolve;
  });
  let settled = false;
  const generated = service.generateCandidateSet(generationInput()).then((result) => {
    settled = true;
    return result;
  });

  await started;
  assert.equal(settled, false);
  releaseTransition?.();
  const result = await generated;
  assert.equal(result.candidateSet.state, "ready");
});

test("shareCandidateSet directly delegates canonical actor semantics and awaits completion", async () => {
  const { candidateStore, service } = seeded();
  await candidateStore.createCandidateSet({
    id: "candidate-1",
    taskId: "task-1",
    creatorActorId: "actor-1",
    baseSnapshotId: "snap-1",
    baseBoardSequence: 3,
    completeness: "complete",
    previewModeHint: "overlay",
    idempotencyKey: "setup-key",
    requestHash: "setup-hash",
  });
  candidateStore.calls.length = 0;
  let releaseShare: (() => void) | undefined;
  candidateStore.shareGate = new Promise<void>((resolve) => {
    releaseShare = resolve;
  });
  const started = new Promise<void>((resolve) => {
    candidateStore.onShare = resolve;
  });
  let settled = false;
  const sharedResult = service.shareCandidateSet({
    candidateSetId: "candidate-1",
    actorId: "actor-1",
  }).then((result) => {
    settled = true;
    return result;
  });

  await started;
  assert.equal(settled, false);
  releaseShare?.();
  const shared = await sharedResult;
  assert.deepEqual(candidateStore.calls, ["share"]);
  assert.equal(shared.visibility, "shared");
});

test("completed generation retries remain idempotent and do not re-transition", async () => {
  const { candidateStore, service } = seeded();
  await service.createTask(agentTask());
  const first = await service.generateCandidateSet(generationInput());
  candidateStore.calls.length = 0;
  const second = await service.generateCandidateSet(generationInput());

  assert.deepEqual(candidateStore.calls, ["create", "append"]);
  assert.deepEqual(second, first);
  assert.equal("transaction" in second, false);
});

test("generation retry after explicit apply returns the terminal set without re-transition", async () => {
  const { candidateStore, service } = seeded();
  await service.createTask(agentTask());
  await service.generateCandidateSet(generationInput());
  await candidateStore.transitionCandidateSet({
    candidateSetId: "task-1:candidate-set",
    actorId: "actor-1",
    targetState: "applied",
  });
  candidateStore.calls.length = 0;

  const replay = await service.generateCandidateSet(generationInput());

  assert.deepEqual(candidateStore.calls, ["create", "append"]);
  assert.equal(replay.candidateSet.state, "applied");
});

test("concurrent generation retries converge on one ready transition", async () => {
  const { candidateStore, service } = seeded();
  await service.createTask(agentTask());
  let releaseTransition: (() => void) | undefined;
  candidateStore.transitionGate = new Promise<void>((resolve) => {
    releaseTransition = resolve;
  });
  let transitionCalls = 0;
  const bothStarted = new Promise<void>((resolve) => {
    candidateStore.onTransition = () => {
      transitionCalls += 1;
      if (transitionCalls === 2) resolve();
    };
  });

  const first = service.generateCandidateSet(generationInput());
  const second = service.generateCandidateSet(generationInput());
  await bothStarted;
  releaseTransition?.();

  const results = await Promise.all([first, second]);
  assert.equal(results[0].candidateSet.state, "ready");
  assert.equal(results[1].candidateSet.state, "ready");
});
