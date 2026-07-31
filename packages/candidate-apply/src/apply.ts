import type {
  CandidateRevision,
  CandidateSet,
} from "@societas/agent-contracts";
import type {
  BoardCommand,
  Precondition,
} from "@societas/board-schema";
import {
  classifyConflicts,
  type ConflictReport,
  type CurrentPreconditionState,
} from "@societas/candidate-conflict";
import { reject } from "./errors.js";
import type {
  ApplyCandidateSetContext,
  ApplyCandidateSetInput,
  ApplyResult,
  CandidateApplyIdempotencyKey,
  CandidateApplyIdempotencyRecord,
} from "./types.js";
import { parseApplyCandidateSetInput } from "./validators.js";

function clone<T>(value: T): T {
  return structuredClone(value);
}

function idempotencyKeyFor(input: ApplyCandidateSetInput): CandidateApplyIdempotencyKey {
  return {
    actorId: input.actorId,
    candidateSetId: input.candidateSetId,
    idempotencyKey: input.idempotencyKey,
  };
}

function sortedRevisions(revisions: CandidateRevision[]): CandidateRevision[] {
  return [...revisions].sort(
    (left, right) =>
      left.revisionNumber - right.revisionNumber || left.id.localeCompare(right.id),
  );
}

function commandFor(
  input: ApplyCandidateSetInput,
  context: ApplyCandidateSetContext,
  revisions: CandidateRevision[],
): BoardCommand {
  const boardPrecondition: Precondition = {
    entityType: "board",
    entityId: context.boardId,
    expectedRevision: input.expectedBaseBoardSequence,
  };
  return {
    commandId: context.commandId,
    boardId: context.boardId,
    idempotencyKey: input.idempotencyKey,
    baseBoardRevision: input.expectedBaseBoardSequence,
    preconditions: [
      boardPrecondition,
      ...revisions.flatMap((revision) => clone(revision.preconditions)),
    ],
    operations: revisions.flatMap((revision) => clone(revision.proposedOperations)),
    clientTimestamp: context.clientTimestamp,
  };
}

async function saveResult(
  input: ApplyCandidateSetInput,
  context: ApplyCandidateSetContext,
  result: ApplyResult,
): Promise<ApplyResult> {
  const record: CandidateApplyIdempotencyRecord = {
    ...idempotencyKeyFor(input),
    requestHash: input.requestHash,
    result: clone(result),
  };
  await context.idempotencyStore.save(record);
  return clone(result);
}

function conflictResult(report: ConflictReport): ApplyResult {
  return { status: "conflict", report: clone(report) };
}

function proposedOperations(revisions: CandidateRevision[]) {
  return revisions.flatMap((revision) =>
    revision.proposedOperations.map((operation) => ({
      operation: clone(operation),
      preconditions: clone(revision.preconditions),
    })),
  );
}

function proposedArtifactRevisionIds(revisions: CandidateRevision[]): string[] {
  const ids = revisions.flatMap((revision) =>
    revision.proposedArtifactRevisions.map((artifact) => artifact.proposedRevisionId),
  );
  if (new Set(ids).size !== ids.length) {
    reject("invalid_candidate", "proposed artifact revision ids must be unique", {
      proposedArtifactRevisionIds: ids,
    });
  }
  return ids;
}

async function classifyCurrentState(
  candidateSet: CandidateSet,
  revisions: CandidateRevision[],
  context: ApplyCandidateSetContext,
): Promise<{
  report: ConflictReport;
  currentPreconditionStates: CurrentPreconditionState[];
}> {
  const current = await context.currentState.loadCurrentState({
    boardId: context.boardId,
    candidateSet: clone(candidateSet),
    revisions: clone(revisions),
  });
  return {
    report: classifyConflicts(
      {
        baseSnapshotId: candidateSet.baseSnapshotId,
        baseBoardSequence: candidateSet.baseBoardSequence,
        currentBoardSequence: current.currentBoardSequence,
        proposedOperations: proposedOperations(revisions),
        currentPreconditionStates: clone(current.currentPreconditionStates),
      },
      current.board,
    ),
    currentPreconditionStates: clone(current.currentPreconditionStates),
  };
}

async function requireReadyCandidate(
  input: ApplyCandidateSetInput,
  context: ApplyCandidateSetContext,
): Promise<CandidateSet> {
  const candidateSet = await context.candidateStore.getCandidateSet(
    input.candidateSetId,
    input.actorId,
  );
  if (candidateSet === undefined) {
    reject("candidate_set_not_found", "candidate set does not exist", {
      path: "$.candidateSetId",
      candidateSetId: input.candidateSetId,
    });
  }
  if (candidateSet.state !== "ready") {
    reject("candidate_set_not_ready", "candidate set must be ready before apply", {
      path: "$.candidateSetId",
      candidateSetId: candidateSet.id,
      state: candidateSet.state,
    });
  }
  if (candidateSet.baseBoardSequence !== input.expectedBaseBoardSequence) {
    reject("candidate_base_mismatch", "expected base board sequence does not match candidate", {
      path: "$.expectedBaseBoardSequence",
      expected: candidateSet.baseBoardSequence,
      received: input.expectedBaseBoardSequence,
    });
  }
  return candidateSet;
}

function requireAgentContext(
  input: ApplyCandidateSetInput,
  context: ApplyCandidateSetContext,
): void {
  if (
    context.boardContext.actor.actorId !== input.actorId ||
    context.boardContext.actor.actorType !== "agent"
  ) {
    reject("invalid_apply_context", "board apply context must identify the applying agent", {
      actorId: context.boardContext.actor.actorId,
      actorType: context.boardContext.actor.actorType,
      expectedActorId: input.actorId,
    });
  }
}

export async function applyCandidateSet(
  rawInput: unknown,
  context: ApplyCandidateSetContext,
): Promise<ApplyResult> {
  const input = parseApplyCandidateSetInput(rawInput);
  requireAgentContext(input, context);
  const idempotencyKey = idempotencyKeyFor(input);
  const replay = await context.idempotencyStore.get(idempotencyKey);
  if (replay !== undefined) {
    if (replay.requestHash !== input.requestHash) {
      reject("idempotency_key_reused", "idempotency key was reused with a different request", {
        path: "$.idempotencyKey",
        actorId: input.actorId,
        candidateSetId: input.candidateSetId,
      });
    }
    return clone(replay.result);
  }

  const candidateSet = await requireReadyCandidate(input, context);
  const revisions = sortedRevisions(
    await context.candidateStore.listCandidateRevisions(candidateSet.id, input.actorId),
  );
  const preflight = await classifyCurrentState(candidateSet, revisions, context);
  if (preflight.report.conflicts.length > 0) {
    return saveResult(input, context, conflictResult(preflight.report));
  }

  const artifactRevisionIds = proposedArtifactRevisionIds(revisions);
  if (artifactRevisionIds.length > 0 && context.artifactMaterializer === undefined) {
    reject("artifact_materializer_unavailable", "candidate proposes artifact revisions but no materializer is configured", {
      candidateSetId: candidateSet.id,
    });
  }

  const boardResult = await context.boardApply.applyCommand(
    commandFor(input, context, revisions),
    {
      ...context.boardContext,
      source: "agent-apply",
      currentPreconditionStates: preflight.currentPreconditionStates,
      createdArtifactRevisionIds: artifactRevisionIds,
    },
  );
  if (boardResult.status === "conflict") {
    const classified = await classifyCurrentState(candidateSet, revisions, context);
    if (classified.report.conflicts.length > 0) {
      return saveResult(input, context, conflictResult(classified.report));
    }
    reject("unclassified_board_conflict", "board apply returned a conflict without a classifier report", {
      rejection: boardResult.rejection,
    });
  }

  if (context.artifactMaterializer !== undefined && artifactRevisionIds.length > 0) {
    const materializedIds = await context.artifactMaterializer.materializeProposedArtifactRevisions({
      candidateSet: clone(candidateSet),
      revisions: clone(revisions),
      actorId: input.actorId,
      createdAt: context.boardContext.acceptedAt,
    });
    if (
      materializedIds.length !== artifactRevisionIds.length
      || materializedIds.some((id, index) => id !== artifactRevisionIds[index])
    ) {
      reject("artifact_materialization_mismatch", "artifact materializer returned unexpected revision ids", {
        expected: artifactRevisionIds,
        actual: materializedIds,
      });
    }
  }

  await context.candidateStore.transitionCandidateSet({
    candidateSetId: candidateSet.id,
    actorId: input.actorId,
    targetState: "applied",
  });
  return saveResult(input, context, {
    status: "applied",
    transactionId: boardResult.transaction.transactionId,
    appliedRevisionIds: revisions.map((revision) => revision.id),
  });
}
