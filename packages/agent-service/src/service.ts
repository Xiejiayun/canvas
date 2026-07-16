import type { AgentTask, CandidateRevision, CandidateSet } from "@societas/agent-contracts";
import {
  generateCandidate,
  type ProviderFn,
} from "@societas/agent-pipeline";
import type {
  CandidateRevisionDraft,
  CandidateStore,
} from "@societas/candidate-store";
import { CandidateStoreRejected } from "@societas/candidate-store";
import type { ID } from "@societas/board-schema";

import { reject } from "./errors.js";
import type { AgentTaskStore, BoardBaseReader } from "./ports.js";

const TERMINAL_TASK_STATUSES: ReadonlySet<AgentTask["status"]> = new Set([
  "ready",
  "ready_with_partial_candidates",
  "failed",
  "timed_out",
  "cancelled",
]);

export interface AgentTaskServiceDependencies {
  taskStore: AgentTaskStore;
  boardBaseReader: BoardBaseReader;
  candidateStore: CandidateStore;
}

export interface IdempotentCandidateWrite {
  idempotencyKey: string;
  requestHash: string;
}

export interface GenerateCandidateSetInput {
  taskId: ID;
  provider: ProviderFn;
  create: IdempotentCandidateWrite;
  revision: IdempotentCandidateWrite;
}

export interface GenerateCandidateSetResult {
  task: AgentTask;
  candidateSet: CandidateSet;
  revision: CandidateRevision;
}

export interface ShareCandidateSetInput {
  candidateSetId: ID;
  actorId: ID;
}

function revisionDraft(revision: CandidateRevision): CandidateRevisionDraft {
  return {
    id: revision.id,
    proposedOperations: structuredClone(revision.proposedOperations),
    proposedArtifactRevisions: structuredClone(revision.proposedArtifactRevisions),
    preconditions: structuredClone(revision.preconditions),
    previewRefs: structuredClone(revision.previewRefs),
    validation: structuredClone(revision.validation),
    provenance: structuredClone(revision.provenance),
  };
}

export class AgentTaskService {
  readonly #taskStore: AgentTaskStore;
  readonly #boardBaseReader: BoardBaseReader;
  readonly #candidateStore: CandidateStore;

  constructor(dependencies: AgentTaskServiceDependencies) {
    this.#taskStore = dependencies.taskStore;
    this.#boardBaseReader = dependencies.boardBaseReader;
    this.#candidateStore = dependencies.candidateStore;
  }

  async createTask(task: AgentTask): Promise<AgentTask> {
    const result = await this.#taskStore.createTask(task);
    if (result.status === "already_exists") {
      reject("task_already_exists", "task with this id already exists", {
        taskId: task.id,
      });
    }
    return result.task;
  }

  async generateCandidateSet(
    input: GenerateCandidateSetInput,
  ): Promise<GenerateCandidateSetResult> {
    const task = await this.#taskStore.getTask(input.taskId);
    if (task === undefined) {
      reject("task_not_found", "unknown task", { taskId: input.taskId });
    }
    if (TERMINAL_TASK_STATUSES.has(task.status)) {
      reject("task_already_terminal", "task is not runnable in its current state", {
        taskId: input.taskId,
        status: task.status,
      });
    }

    const boardBase = await this.#boardBaseReader.getBoardBase(
      task.boardId,
      task.baseBoardRevision,
    );
    if (boardBase === undefined) {
      reject("board_not_found", "task references an unavailable board base", {
        taskId: input.taskId,
        boardId: task.boardId,
        boardSequence: task.baseBoardRevision,
      });
    }
    if (boardBase.boardSequence !== task.baseBoardRevision) {
      throw new Error("board base reader returned a mismatched board sequence");
    }

    const generated = await generateCandidate({
      task,
      base: boardBase,
      provider: input.provider,
    });
    await this.#candidateStore.createCandidateSet({
      id: generated.candidateSet.id,
      taskId: generated.candidateSet.taskId,
      creatorActorId: task.actorId,
      baseSnapshotId: generated.candidateSet.baseSnapshotId,
      baseBoardSequence: generated.candidateSet.baseBoardSequence,
      completeness: generated.candidateSet.completeness,
      previewModeHint: generated.candidateSet.previewModeHint,
      idempotencyKey: input.create.idempotencyKey,
      requestHash: input.create.requestHash,
    });
    const storedRevision = await this.#candidateStore.appendCandidateRevision({
      candidateSetId: generated.candidateSet.id,
      actorId: task.actorId,
      idempotencyKey: input.revision.idempotencyKey,
      requestHash: input.revision.requestHash,
      revision: revisionDraft(generated.revision),
    });
    const readyCandidateSet = await this.#finishGeneration(
      generated.candidateSet.id,
      task.actorId,
    );

    return {
      task,
      candidateSet: readyCandidateSet,
      revision: storedRevision,
    };
  }

  async shareCandidateSet(input: ShareCandidateSetInput): Promise<CandidateSet> {
    return await this.#candidateStore.shareCandidateSet(input);
  }

  async #finishGeneration(
    candidateSetId: ID,
    actorId: ID,
  ): Promise<CandidateSet> {
    const current = await this.#candidateStore.getCandidateSet(candidateSetId, actorId);
    if (current === undefined) {
      throw new Error("candidate store lost a set returned by createCandidateSet");
    }
    if (current.state !== "draft") return current;

    try {
      return await this.#candidateStore.transitionCandidateSet({
        candidateSetId,
        actorId,
        targetState: "ready",
      });
    } catch (error) {
      if (
        error instanceof CandidateStoreRejected &&
        error.rejection.code === "invalid_state_transition"
      ) {
        const refreshed = await this.#candidateStore.getCandidateSet(candidateSetId, actorId);
        if (refreshed !== undefined && refreshed.state !== "draft") return refreshed;
      }
      throw error;
    }
  }
}
