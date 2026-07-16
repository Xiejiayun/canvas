// candidate→apply orchestration (DESIGN.md §9).
//
// This module wires the non-canonical Agent flow end to end WITHOUT granting the
// Agent any canonical write authority:
//
//   AgentTask
//     → provider proposes a CandidateRevision   (injected, side-effect free here)
//     → the proposal is contract-validated       (untrusted provider output)
//     → a CandidateSet is assembled, pinning the base it was computed against
//     → apply re-checks preconditions via rebase  (injected)
//        · satisfied → a canonical BoardTransaction is produced
//        · stale     → a structured conflict is returned to the candidate,
//                      never a forced apply.
//
// The provider and rebase steps are injected as pure function parameters so this
// package has no direct coupling to a concrete provider or persistence layer, and
// can be exercised deterministically in tests.

import type {
  AgentTask,
  CandidateRevision,
  CandidateSet,
} from "@societas/agent-contracts";
import { validateCandidateRevision, validateCandidateSet } from "@societas/agent-contracts";
import type {
  ActorRef,
  BoardDocument,
  BoardTransaction,
  ID,
  ISODateTime,
} from "@societas/board-schema";

import { PipelineRejected, reject } from "./errors.js";

// The revision the provider proposes, before it is placed into a CandidateSet. The
// provider does not know the set id or base pin yet — the pipeline owns those — so
// it returns everything except candidateSetId.
export type ProposedRevision = Omit<CandidateRevision, "candidateSetId">;

export interface ProviderResult {
  revision: ProposedRevision;
}

// The base the candidate was computed against and apply must re-check against.
export interface BasePin {
  snapshotId: ID;
  boardSequence: number;
}

// Server-owned acceptance identity injected by the apply caller (NOT the Agent).
// Keeping these off the CandidateRevision is how "the Agent has no canonical write
// authority" is enforced structurally: the proposal cannot forge a transaction id,
// actor, idempotency key or accepted time — only the apply gate supplies them.
export interface AcceptanceContext {
  transactionId: ID;
  actor: ActorRef;
  idempotencyKey: string;
  acceptedAt: ISODateTime;
  createdArtifactRevisionIds?: ID[];
}

// Injected rebase/apply gate (task #21, packages/operations). Given the current
// board, a candidate revision, and the server-owned acceptance context, it either
// yields a canonical transaction or a structured conflict. The pipeline treats
// "conflict" as a normal result, never a crash.
export type RebaseOutcome =
  | { status: "apply"; transaction: BoardTransaction }
  | { status: "conflict"; reason: string; detail?: Record<string, unknown> };

export interface RebaseContext {
  baseBoardSequence: number;
  acceptance: AcceptanceContext;
}

export type RebaseFn = (
  currentBoard: BoardDocument,
  revision: CandidateRevision,
  ctx: RebaseContext,
) => RebaseOutcome;

// Injected provider: pure, deterministic proposal for a task. Concrete providers
// (fake or real) live in other packages; this signature is all the pipeline needs.
export type ProviderFn = (task: AgentTask) => ProviderResult;

export interface RunPipelineInput {
  task: AgentTask;
  base: BasePin;
  acceptance: AcceptanceContext;
  currentBoard: BoardDocument;
  provider: ProviderFn;
  rebase: RebaseFn;
}

export type PipelineResult =
  | {
      status: "applied";
      candidateSet: CandidateSet;
      revision: CandidateRevision;
      transaction: BoardTransaction;
    }
  | {
      status: "conflict";
      candidateSet: CandidateSet;
      revision: CandidateRevision;
      reason: string;
      detail?: Record<string, unknown>;
    };

const CANDIDATE_SET_ID_SUFFIX = "candidate-set";

// Deterministic id derivation: same task id → same set id. No clock/random so the
// pipeline is reproducible and testable.
function candidateSetId(task: AgentTask): ID {
  return `${task.id}:${CANDIDATE_SET_ID_SUFFIX}`;
}

function assembleCandidateSet(
  task: AgentTask,
  base: BasePin,
  revisionId: ID,
): CandidateSet {
  return {
    id: candidateSetId(task),
    taskId: task.id,
    baseSnapshotId: base.snapshotId,
    baseBoardSequence: base.boardSequence,
    visibility: task.visibility,
    completeness: "complete",
    previewModeHint: "overlay",
    state: "ready",
    revisionIds: [revisionId],
  };
}

export function runCandidateApply(input: RunPipelineInput): PipelineResult {
  const { task, base, acceptance, currentBoard, provider, rebase } = input;

  const setId = candidateSetId(task);
  const proposal = provider(task);

  // The provider is untrusted output: bind it into the owned set id and run the
  // closed contract validator before it is allowed anywhere near apply.
  const revision: CandidateRevision = {
    ...proposal.revision,
    candidateSetId: setId,
  };
  try {
    validateCandidateRevision(revision);
  } catch (error) {
    if (error instanceof PipelineRejected) throw error;
    reject("invalid_provider_output", "provider proposed an invalid candidate revision", {
      taskId: task.id,
      cause: error instanceof Error ? error.message : String(error),
    });
  }

  if (revision.proposedOperations.length === 0) {
    reject("empty_candidate_set", "candidate revision proposes no operations", {
      taskId: task.id,
    });
  }

  const candidateSet = assembleCandidateSet(task, base, revision.id);
  validateCandidateSet(candidateSet);

  // Apply re-checks server-owned preconditions against the *current* board. The
  // Agent never writes canonical state directly — only this gate can, and only it
  // supplies the acceptance identity.
  const outcome = rebase(currentBoard, revision, {
    baseBoardSequence: base.boardSequence,
    acceptance,
  });
  if (outcome.status === "conflict") {
    return {
      status: "conflict",
      candidateSet: { ...candidateSet, state: "ready" },
      revision,
      reason: outcome.reason,
      ...(outcome.detail === undefined ? {} : { detail: outcome.detail }),
    };
  }

  return {
    status: "applied",
    candidateSet: { ...candidateSet, state: "applied" },
    revision,
    transaction: outcome.transaction,
  };
}
