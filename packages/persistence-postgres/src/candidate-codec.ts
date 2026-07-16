import {
  validateCandidateRevision,
  validateCandidateSet,
  type CandidateRevision,
  type CandidateSet,
} from "@societas/agent-contracts";
import type { ID } from "@societas/board-schema";

import {
  assertJsonCompatible,
  int8ToSafeNumber,
  PostgresCodecError,
  requireStringColumn,
  validateStoredJson,
} from "./codec.js";

function clone<T>(value: T): T {
  return structuredClone(value);
}

function codecFail(field: string, reason: string): never {
  throw new PostgresCodecError(`${field} ${reason}`, field);
}

export function candidateSetToRow(candidateSet: CandidateSet, creatorActorId: ID): {
  candidateSetId: ID;
  taskId: ID;
  creatorActorId: ID;
  baseSnapshotId: ID;
  baseBoardSequence: number;
  visibility: CandidateSet["visibility"];
  completeness: CandidateSet["completeness"];
  previewModeHint: CandidateSet["previewModeHint"];
  state: CandidateSet["state"];
} {
  return {
    candidateSetId: candidateSet.id,
    taskId: candidateSet.taskId,
    creatorActorId,
    baseSnapshotId: candidateSet.baseSnapshotId,
    baseBoardSequence: candidateSet.baseBoardSequence,
    visibility: candidateSet.visibility,
    completeness: candidateSet.completeness,
    previewModeHint: candidateSet.previewModeHint,
    state: candidateSet.state,
  };
}

export function rowToCandidateSet(
  row: {
    candidate_set_id: unknown;
    task_id: unknown;
    creator_actor_id: unknown;
    base_snapshot_id: unknown;
    base_board_sequence: unknown;
    visibility: unknown;
    completeness: unknown;
    preview_mode_hint: unknown;
    state: unknown;
  },
  revisionIds: readonly ID[],
): { candidateSet: CandidateSet; creatorActorId: ID } {
  const candidateSet: CandidateSet = {
    id: requireStringColumn(row.candidate_set_id, "candidateSet.id"),
    taskId: requireStringColumn(row.task_id, "candidateSet.taskId"),
    baseSnapshotId: requireStringColumn(row.base_snapshot_id, "candidateSet.baseSnapshotId"),
    baseBoardSequence: int8ToSafeNumber(row.base_board_sequence, "candidateSet.baseBoardSequence"),
    visibility: requireStringColumn(
      row.visibility,
      "candidateSet.visibility",
    ) as CandidateSet["visibility"],
    completeness: requireStringColumn(
      row.completeness,
      "candidateSet.completeness",
    ) as CandidateSet["completeness"],
    previewModeHint: requireStringColumn(
      row.preview_mode_hint,
      "candidateSet.previewModeHint",
    ) as CandidateSet["previewModeHint"],
    state: requireStringColumn(row.state, "candidateSet.state") as CandidateSet["state"],
    revisionIds: revisionIds.map((revisionId) =>
      requireStringColumn(revisionId, "candidateSet.revisionIds"),
    ),
  };
  try {
    validateCandidateSet(candidateSet);
  } catch (error) {
    codecFail("candidateSet", `failed contract validation on read (${String(error)})`);
  }
  return {
    candidateSet,
    creatorActorId: requireStringColumn(row.creator_actor_id, "candidateSet.creatorActorId"),
  };
}

export function candidateRevisionToRow(revision: CandidateRevision): {
  candidateRevisionId: ID;
  candidateSetId: ID;
  revisionNumber: number;
  parentRevisionId: ID | null;
  payload: unknown;
} {
  return {
    candidateRevisionId: revision.id,
    candidateSetId: revision.candidateSetId,
    revisionNumber: revision.revisionNumber,
    parentRevisionId: revision.parentRevisionId ?? null,
    payload: assertJsonCompatible(revision, "candidateRevision"),
  };
}

export function rowToCandidateRevision(row: {
  candidate_revision_id: unknown;
  candidate_set_id: unknown;
  revision_number: unknown;
  parent_revision_id: unknown;
  payload: unknown;
}): CandidateRevision {
  const payload = clone(row.payload);
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    codecFail("candidateRevision.payload", "must be a JSON object");
  }
  validateStoredJson(payload, "candidateRevision.payload");
  const revision = payload as CandidateRevision;
  const candidateRevisionId = requireStringColumn(
    row.candidate_revision_id,
    "candidateRevision.id",
  );
  const candidateSetId = requireStringColumn(row.candidate_set_id, "candidateRevision.candidateSetId");
  const revisionNumber = int8ToSafeNumber(row.revision_number, "candidateRevision.revisionNumber");
  const parentRevisionId =
    row.parent_revision_id === null || row.parent_revision_id === undefined
      ? undefined
      : requireStringColumn(row.parent_revision_id, "candidateRevision.parentRevisionId");
  if (
    revision.id !== candidateRevisionId ||
    revision.candidateSetId !== candidateSetId ||
    revision.revisionNumber !== revisionNumber ||
    (revision.parentRevisionId ?? undefined) !== parentRevisionId
  ) {
    codecFail("candidateRevision.payload", "does not match stored columns");
  }
  try {
    validateCandidateRevision(revision);
  } catch (error) {
    codecFail("candidateRevision", `failed contract validation on read (${String(error)})`);
  }
  return revision;
}
