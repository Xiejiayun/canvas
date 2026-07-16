import type { CandidateRevision } from "../../agent-contracts/src/index.js";
import type {
  ActorRef,
  BoardDocument,
  BoardTransaction,
  ID,
  ISODateTime,
} from "@societas/board-schema";
import { CommandRejected, reject } from "./errors.js";
import { evaluateBoardPreconditions } from "./preconditions.js";
import { reduce } from "./reducer.js";

export interface CandidateAcceptance {
  transactionId: ID;
  actor: ActorRef;
  idempotencyKey: string;
  acceptedAt: ISODateTime;
  createdArtifactRevisionIds?: ID[];
}

export interface RebaseCandidateContext {
  baseBoardSequence: number;
  acceptance: CandidateAcceptance;
}

export type RebaseCandidateResult =
  | { status: "apply"; transaction: BoardTransaction }
  | {
      status: "conflict";
      reason: string;
      detail?: Record<string, unknown>;
    };

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function conflictDetail(
  currentBoard: BoardDocument,
  revision: CandidateRevision,
  context: RebaseCandidateContext,
  detail?: Record<string, unknown>,
): Record<string, unknown> {
  return {
    candidateRevisionId: revision.id,
    candidateSetId: revision.candidateSetId,
    baseBoardSequence: context.baseBoardSequence,
    currentBoardRevision: currentBoard.boardRevision,
    ...(detail ?? {}),
  };
}

export function rebaseCandidate(
  currentBoard: BoardDocument,
  revision: CandidateRevision,
  context: RebaseCandidateContext,
): RebaseCandidateResult {
  if (
    !Number.isSafeInteger(context.baseBoardSequence) ||
    context.baseBoardSequence < 0
  ) {
    reject(
      "invalid_field_value",
      "baseBoardSequence must be a safe integer >= 0",
      { baseBoardSequence: context.baseBoardSequence },
    );
  }
  if (revision.proposedOperations.length === 0) {
    reject("invalid_field_value", "candidate must propose at least one operation", {
      candidateRevisionId: revision.id,
    });
  }
  if (context.baseBoardSequence > currentBoard.boardRevision) {
    return {
      status: "conflict",
      reason: "candidate_base_is_ahead_of_current_board",
      detail: conflictDetail(currentBoard, revision, context),
    };
  }

  try {
    evaluateBoardPreconditions(currentBoard, revision.preconditions);
  } catch (error: unknown) {
    if (
      error instanceof CommandRejected &&
      error.rejection.code === "precondition_failed"
    ) {
      return {
        status: "conflict",
        reason: "candidate_preconditions_stale",
        detail: conflictDetail(currentBoard, revision, context, {
          rejection: error.rejection,
        }),
      };
    }
    throw error;
  }

  const boardSequence = currentBoard.boardRevision + 1;
  const reduced = reduce(currentBoard, revision.proposedOperations, {
    actorId: context.acceptance.actor.actorId,
    acceptedBoardSequence: boardSequence,
    acceptedAt: context.acceptance.acceptedAt,
  });
  const transaction: BoardTransaction = {
    transactionId: context.acceptance.transactionId,
    boardId: currentBoard.id,
    actor: { ...context.acceptance.actor },
    source: "agent-apply",
    idempotencyKey: context.acceptance.idempotencyKey,
    preconditions: cloneJson(revision.preconditions),
    operations: cloneJson(revision.proposedOperations),
    beforeBoardRevision: currentBoard.boardRevision,
    afterBoardRevision: reduced.board.boardRevision,
    createdArtifactRevisionIds: [
      ...(context.acceptance.createdArtifactRevisionIds ?? []),
    ],
    acceptedAt: context.acceptance.acceptedAt,
    boardSequence,
  };
  return { status: "apply", transaction };
}
