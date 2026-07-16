// Agent-task application service (DESIGN.md §9.1 lifecycle).
//
//   createTask   → persist an AgentTask in its initial state
//   runTask      → load the current board + base, run the candidate→apply pipeline
//                  with an injected provider and rebase gate, persist the candidate set
//   shareCandidateSet → private → shared visibility transition
//   applyCandidateSet → re-run the apply gate against the *current* board and, on a
//                       satisfied precondition check, append the canonical transaction
//
// The service composes packages/agent-pipeline (runCandidateApply) over the injected
// persistence port. It grants the Agent NO canonical write authority: canonical state
// only changes through the rebase/apply gate result, and only the server-owned
// AcceptanceContext supplied here can produce a transaction.

import type { AgentTask, CandidateRevision, CandidateSet } from "@societas/agent-contracts";
import {
  runCandidateApply,
  type AcceptanceContext,
  type ProviderFn,
  type RebaseFn,
} from "@societas/agent-pipeline";
import type { BoardTransaction, ID } from "@societas/board-schema";

import { reject } from "./errors.js";
import type { AgentPersistencePort } from "./ports.js";

const TERMINAL_TASK_STATUSES: ReadonlySet<AgentTask["status"]> = new Set([
  "ready",
  "ready_with_partial_candidates",
  "failed",
  "timed_out",
  "cancelled",
]);

export interface RunTaskInput {
  taskId: ID;
  acceptance: AcceptanceContext;
  provider: ProviderFn;
  rebase: RebaseFn;
}

export type RunTaskResult =
  | {
      status: "applied";
      task: AgentTask;
      candidateSet: CandidateSet;
      revision: CandidateRevision;
      transaction: BoardTransaction;
    }
  | {
      status: "conflict";
      task: AgentTask;
      candidateSet: CandidateSet;
      revision: CandidateRevision;
      reason: string;
      detail?: Record<string, unknown>;
    };

export interface ApplyCandidateSetInput {
  candidateSetId: ID;
  revision: CandidateRevision;
  acceptance: AcceptanceContext;
  rebase: RebaseFn;
}

export type ApplyCandidateSetResult =
  | { status: "applied"; candidateSet: CandidateSet; transaction: BoardTransaction }
  | {
      status: "conflict";
      candidateSet: CandidateSet;
      reason: string;
      detail?: Record<string, unknown>;
    };

export class AgentTaskService {
  readonly #port: AgentPersistencePort;

  constructor(port: AgentPersistencePort) {
    this.#port = port;
  }

  createTask(task: AgentTask): AgentTask {
    if (this.#port.getTask(task.id) !== undefined) {
      reject("task_already_terminal", "task with this id already exists", {
        taskId: task.id,
      });
    }
    this.#port.saveTask(task);
    return task;
  }

  runTask(input: RunTaskInput): RunTaskResult {
    const { taskId, acceptance, provider, rebase } = input;
    const task = this.#port.getTask(taskId);
    if (task === undefined) {
      reject("task_not_found", "unknown task", { taskId });
    }
    if (TERMINAL_TASK_STATUSES.has(task.status)) {
      reject("task_already_terminal", "task is not runnable in its current state", {
        taskId,
        status: task.status,
      });
    }

    const boardBase = this.#port.loadBoardBase(task.boardId);
    if (boardBase === undefined) {
      reject("board_not_found", "task references an unknown board", {
        taskId,
        boardId: task.boardId,
      });
    }

    const pipeline = runCandidateApply({
      task,
      base: { snapshotId: boardBase.snapshotId, boardSequence: boardBase.boardSequence },
      acceptance,
      currentBoard: boardBase.document,
      provider,
      rebase,
    });

    this.#port.saveCandidateSet(pipeline.candidateSet, [pipeline.revision]);

    if (pipeline.status === "conflict") {
      return {
        status: "conflict",
        task,
        candidateSet: pipeline.candidateSet,
        revision: pipeline.revision,
        reason: pipeline.reason,
        ...(pipeline.detail === undefined ? {} : { detail: pipeline.detail }),
      };
    }

    this.#port.appendTransaction(pipeline.transaction);
    return {
      status: "applied",
      task,
      candidateSet: pipeline.candidateSet,
      revision: pipeline.revision,
      transaction: pipeline.transaction,
    };
  }

  shareCandidateSet(candidateSetId: ID): CandidateSet {
    const candidateSet = this.#port.getCandidateSet(candidateSetId);
    if (candidateSet === undefined) {
      reject("candidate_set_not_found", "unknown candidate set", { candidateSetId });
    }
    if (candidateSet.state !== "ready") {
      reject("candidate_not_shareable", "only a ready candidate set can be shared", {
        candidateSetId,
        state: candidateSet.state,
      });
    }
    const shared: CandidateSet = { ...candidateSet, visibility: "shared" };
    this.#port.updateCandidateSet(shared);
    return shared;
  }

  applyCandidateSet(input: ApplyCandidateSetInput): ApplyCandidateSetResult {
    const { candidateSetId, revision, acceptance, rebase } = input;
    const candidateSet = this.#port.getCandidateSet(candidateSetId);
    if (candidateSet === undefined) {
      reject("candidate_set_not_found", "unknown candidate set", { candidateSetId });
    }
    if (candidateSet.state !== "ready") {
      reject("task_already_terminal", "candidate set is not in an appliable state", {
        candidateSetId,
        state: candidateSet.state,
      });
    }

    const task = this.#port.getTask(candidateSet.taskId);
    if (task === undefined) {
      reject("task_not_found", "candidate set references an unknown task", {
        candidateSetId,
        taskId: candidateSet.taskId,
      });
    }
    // apply re-checks against the *current* board, loaded via the task's board id.
    const current = this.#port.loadBoardBase(task.boardId);
    if (current === undefined) {
      reject("board_not_found", "candidate set references an unknown board", {
        candidateSetId,
        boardId: task.boardId,
      });
    }

    const outcome = rebase(current.document, revision, {
      baseBoardSequence: candidateSet.baseBoardSequence,
      acceptance,
    });

    if (outcome.status === "conflict") {
      return {
        status: "conflict",
        candidateSet,
        reason: outcome.reason,
        ...(outcome.detail === undefined ? {} : { detail: outcome.detail }),
      };
    }

    const applied: CandidateSet = { ...candidateSet, state: "applied" };
    this.#port.updateCandidateSet(applied);
    this.#port.appendTransaction(outcome.transaction);
    return { status: "applied", candidateSet: applied, transaction: outcome.transaction };
  }
}
