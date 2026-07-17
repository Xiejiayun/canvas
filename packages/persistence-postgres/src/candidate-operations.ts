import type { CandidateRevision, CandidateSet } from "@societas/agent-contracts";
import type { ID } from "@societas/board-schema";
import {
  reject,
  type CandidateStoreRejectionCode,
  type AppendCandidateRevisionInput,
  type CreateCandidateSetInput,
  type ShareCandidateSetInput,
  type TransitionCandidateSetInput,
} from "@societas/candidate-store";

import {
  candidateRevisionToRow,
  candidateSetToRow,
  rowToCandidateRevision,
  rowToCandidateSet,
} from "./candidate-codec.js";
import {
  int8ToSafeNumber,
  PostgresCodecError,
  requireStringColumn,
} from "./codec.js";
import type { SqlExecutor } from "./sql-client.js";

const SET_COLUMNS =
  "candidate_set_id, task_id, creator_actor_id, base_snapshot_id, base_board_sequence, " +
  "visibility, completeness, preview_mode_hint, state";
const REVISION_COLUMNS =
  "candidate_revision_id, candidate_set_id, revision_number, parent_revision_id, payload";

const VALID_TRANSITIONS: Readonly<
  Record<CandidateSet["state"], readonly CandidateSet["state"][]>
> = {
  draft: ["ready"],
  ready: ["applied", "discarded", "expired"],
  applied: [],
  discarded: [],
  expired: [],
};

interface StoredSet {
  candidateSet: CandidateSet;
  creatorActorId: ID;
}

function advisoryKeys(scope: string): [number, number] {
  let hash = 0;
  for (let index = 0; index < scope.length; index += 1) {
    hash = (Math.imul(hash, 31) + scope.charCodeAt(index)) | 0;
  }
  return [0x43_41_4e_44, hash];
}

async function lockScope(tx: SqlExecutor, scope: string): Promise<void> {
  const [namespace, key] = advisoryKeys(scope);
  await tx.query("SELECT pg_advisory_xact_lock($1, $2)", [namespace, key]);
}

async function readRevisionIds(tx: SqlExecutor, candidateSetId: ID): Promise<ID[]> {
  const result = await tx.query(
    `SELECT candidate_revision_id, revision_number, parent_revision_id
     FROM candidate_revision
     WHERE candidate_set_id = $1
     ORDER BY revision_number ASC`,
    [candidateSetId],
  );
  const revisionIds: ID[] = [];
  for (const [index, row] of result.rows.entries()) {
    const value = row as {
      candidate_revision_id: unknown;
      revision_number: unknown;
      parent_revision_id: unknown;
    };
    const revisionId = requireStringColumn(
      value.candidate_revision_id,
      "candidateRevision.id",
    );
    const revisionNumber = int8ToSafeNumber(
      value.revision_number,
      "candidateRevision.revisionNumber",
    );
    const expectedNumber = index + 1;
    const expectedParent = revisionIds.at(-1);
    const parentRevisionId =
      value.parent_revision_id === null || value.parent_revision_id === undefined
        ? undefined
        : requireStringColumn(
            value.parent_revision_id,
            "candidateRevision.parentRevisionId",
          );
    if (revisionNumber !== expectedNumber || parentRevisionId !== expectedParent) {
      throw new PostgresCodecError(
        "candidate revision lineage is not contiguous",
        "candidateRevision.lineage",
      );
    }
    revisionIds.push(revisionId);
  }
  return revisionIds;
}

async function loadSet(tx: SqlExecutor, candidateSetId: ID): Promise<StoredSet | undefined> {
  const result = await tx.query(
    `SELECT ${SET_COLUMNS} FROM candidate_set WHERE candidate_set_id = $1`,
    [candidateSetId],
  );
  const row = result.rows[0];
  if (row === undefined) return undefined;
  const revisionIds = await readRevisionIds(tx, candidateSetId);
  return rowToCandidateSet(row as never, revisionIds);
}

async function loadSetForUpdate(
  tx: SqlExecutor,
  candidateSetId: ID,
): Promise<StoredSet | undefined> {
  const locked = await tx.query(
    "SELECT candidate_set_id FROM candidate_set WHERE candidate_set_id = $1 FOR UPDATE",
    [candidateSetId],
  );
  if (locked.rows[0] === undefined) return undefined;
  return loadSet(tx, candidateSetId);
}

function requireSet(stored: StoredSet | undefined, candidateSetId: ID): StoredSet {
  if (stored === undefined) {
    reject("candidate_set_not_found", "candidate set does not exist", { candidateSetId });
  }
  return stored;
}

function requireCreator(stored: StoredSet, actorId: ID): void {
  if (stored.creatorActorId !== actorId) {
    reject("candidate_mutation_forbidden", "only the candidate creator may mutate it", {
      candidateSetId: stored.candidateSet.id,
      actorId,
    });
  }
}

function isVisible(stored: StoredSet, requesterActorId: ID): boolean {
  return (
    stored.creatorActorId === requesterActorId ||
    stored.candidateSet.visibility === "shared"
  );
}

function requireVisible(stored: StoredSet, requesterActorId: ID): void {
  if (!isVisible(stored, requesterActorId)) {
    reject("candidate_not_visible", "candidate is private to its creator", {
      candidateSetId: stored.candidateSet.id,
      requesterActorId,
    });
  }
}

function assertSameRequest(
  storedHash: string,
  requestHash: string,
  code: CandidateStoreRejectionCode,
  scope: string,
): void {
  if (storedHash !== requestHash) {
    reject(code, "idempotency key was reused with a different request", { scope });
  }
}

async function insertSet(
  tx: SqlExecutor,
  candidateSet: CandidateSet,
  creatorActorId: ID,
): Promise<boolean> {
  const row = candidateSetToRow(candidateSet, creatorActorId);
  const inserted = await tx.query(
    `INSERT INTO candidate_set (${SET_COLUMNS})
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT DO NOTHING
     RETURNING candidate_set_id`,
    [
      row.candidateSetId,
      row.taskId,
      row.creatorActorId,
      row.baseSnapshotId,
      row.baseBoardSequence,
      row.visibility,
      row.completeness,
      row.previewModeHint,
      row.state,
    ],
  );
  return inserted.rowCount === 1;
}

async function updateSetState(
  tx: SqlExecutor,
  candidateSetId: ID,
  state: CandidateSet["state"],
): Promise<void> {
  await tx.query("UPDATE candidate_set SET state = $2 WHERE candidate_set_id = $1", [
    candidateSetId,
    state,
  ]);
}

async function updateSetVisibility(
  tx: SqlExecutor,
  candidateSetId: ID,
  visibility: CandidateSet["visibility"],
): Promise<void> {
  await tx.query("UPDATE candidate_set SET visibility = $2 WHERE candidate_set_id = $1", [
    candidateSetId,
    visibility,
  ]);
}

async function loadRevision(
  tx: SqlExecutor,
  revisionId: ID,
): Promise<CandidateRevision | undefined> {
  const result = await tx.query(
    `SELECT ${REVISION_COLUMNS} FROM candidate_revision WHERE candidate_revision_id = $1`,
    [revisionId],
  );
  const row = result.rows[0];
  return row === undefined ? undefined : rowToCandidateRevision(row as never);
}

async function requireRevision(tx: SqlExecutor, revisionId: ID): Promise<CandidateRevision> {
  const revision = await loadRevision(tx, revisionId);
  if (revision === undefined) {
    throw new PostgresCodecError(
      "stored candidate reference points to a missing revision",
      "candidateRevision.id",
    );
  }
  return revision;
}

export async function reserveCandidateForApply(
  tx: SqlExecutor,
  candidateSetId: ID,
  actorId: ID,
): Promise<CandidateSet> {
  await lockScope(tx, `candidate-apply:${candidateSetId}`);
  const stored = requireSet(await loadSetForUpdate(tx, candidateSetId), candidateSetId);
  requireCreator(stored, actorId);
  return stored.candidateSet;
}

export async function createCandidateSet(
  tx: SqlExecutor,
  input: CreateCandidateSetInput,
): Promise<CandidateSet> {
  const scope = `${input.creatorActorId}:${input.idempotencyKey}`;
  await lockScope(tx, scope);
  const replay = await tx.query(
    `SELECT request_hash, candidate_set_id FROM candidate_create_idempotency
     WHERE creator_actor_id = $1 AND idempotency_key = $2`,
    [input.creatorActorId, input.idempotencyKey],
  );
  const replayRow = replay.rows[0] as
    | { request_hash: string; candidate_set_id: string }
    | undefined;
  if (replayRow !== undefined) {
    const requestHash = requireStringColumn(
      replayRow.request_hash,
      "candidateCreateIdempotency.requestHash",
    );
    const candidateSetId = requireStringColumn(
      replayRow.candidate_set_id,
      "candidateCreateIdempotency.candidateSetId",
    );
    assertSameRequest(requestHash, input.requestHash, "idempotency_key_reused", scope);
    const stored = await loadSet(tx, candidateSetId);
    if (stored === undefined) {
      throw new PostgresCodecError(
        "candidate create idempotency references a missing set",
        "candidateCreateIdempotency.candidateSetId",
      );
    }
    return stored.candidateSet;
  }
  if ((await loadSet(tx, input.id)) !== undefined) {
    reject("candidate_set_exists", "candidate set id already exists", {
      candidateSetId: input.id,
    });
  }
  const candidateSet: CandidateSet = {
    id: input.id,
    taskId: input.taskId,
    baseSnapshotId: input.baseSnapshotId,
    baseBoardSequence: input.baseBoardSequence,
    visibility: "private",
    completeness: input.completeness,
    previewModeHint: input.previewModeHint,
    state: "draft",
    revisionIds: [],
  };
  if (!(await insertSet(tx, candidateSet, input.creatorActorId))) {
    reject("candidate_set_exists", "candidate set id already exists", {
      candidateSetId: input.id,
    });
  }
  await tx.query(
    `INSERT INTO candidate_create_idempotency
       (creator_actor_id, idempotency_key, request_hash, candidate_set_id)
     VALUES ($1, $2, $3, $4)`,
    [input.creatorActorId, input.idempotencyKey, input.requestHash, input.id],
  );
  return candidateSet;
}

export async function appendCandidateRevision(
  tx: SqlExecutor,
  input: AppendCandidateRevisionInput,
): Promise<CandidateRevision> {
  const scope = `${input.actorId}:${input.candidateSetId}:${input.idempotencyKey}`;

  const preReplay = await tx.query(
    `SELECT request_hash, candidate_revision_id FROM candidate_append_idempotency
     WHERE actor_id = $1 AND candidate_set_id = $2 AND idempotency_key = $3`,
    [input.actorId, input.candidateSetId, input.idempotencyKey],
  );
  const preReplayRow = preReplay.rows[0] as
    | { request_hash: string; candidate_revision_id: string }
    | undefined;
  if (preReplayRow !== undefined) {
    const requestHash = requireStringColumn(
      preReplayRow.request_hash,
      "candidateAppendIdempotency.requestHash",
    );
    const revisionId = requireStringColumn(
      preReplayRow.candidate_revision_id,
      "candidateAppendIdempotency.candidateRevisionId",
    );
    assertSameRequest(requestHash, input.requestHash, "idempotency_key_reused", scope);
    return requireRevision(tx, revisionId);
  }

  const stored = requireSet(
    await loadSetForUpdate(tx, input.candidateSetId),
    input.candidateSetId,
  );

  const postReplay = await tx.query(
    `SELECT request_hash, candidate_revision_id FROM candidate_append_idempotency
     WHERE actor_id = $1 AND candidate_set_id = $2 AND idempotency_key = $3`,
    [input.actorId, input.candidateSetId, input.idempotencyKey],
  );
  const postReplayRow = postReplay.rows[0] as
    | { request_hash: string; candidate_revision_id: string }
    | undefined;
  if (postReplayRow !== undefined) {
    const requestHash = requireStringColumn(
      postReplayRow.request_hash,
      "candidateAppendIdempotency.requestHash",
    );
    const revisionId = requireStringColumn(
      postReplayRow.candidate_revision_id,
      "candidateAppendIdempotency.candidateRevisionId",
    );
    assertSameRequest(requestHash, input.requestHash, "idempotency_key_reused", scope);
    return requireRevision(tx, revisionId);
  }

  requireCreator(stored, input.actorId);
  if (stored.candidateSet.state !== "draft" && stored.candidateSet.state !== "ready") {
    reject("candidate_set_terminal", "candidate revisions cannot be appended to a terminal set", {
      candidateSetId: input.candidateSetId,
      state: stored.candidateSet.state,
    });
  }
  if ((await loadRevision(tx, input.revision.id)) !== undefined) {
    reject("candidate_revision_exists", "candidate revision id already exists", {
      candidateRevisionId: input.revision.id,
    });
  }
  const previousId = stored.candidateSet.revisionIds.at(-1);
  const revision: CandidateRevision = {
    ...structuredClone(input.revision),
    candidateSetId: input.candidateSetId,
    revisionNumber: stored.candidateSet.revisionIds.length + 1,
    ...(previousId === undefined ? {} : { parentRevisionId: previousId }),
  };
  const row = candidateRevisionToRow(revision);
  const inserted = await tx.query(
    `INSERT INTO candidate_revision (${REVISION_COLUMNS})
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT DO NOTHING
     RETURNING candidate_revision_id`,
    [
      row.candidateRevisionId,
      row.candidateSetId,
      row.revisionNumber,
      row.parentRevisionId,
      row.payload,
    ],
  );
  if (inserted.rowCount !== 1) {
    reject("candidate_revision_exists", "candidate revision id already exists", {
      candidateRevisionId: input.revision.id,
    });
  }
  await tx.query(
    `INSERT INTO candidate_append_idempotency
       (actor_id, candidate_set_id, idempotency_key, request_hash, candidate_revision_id)
     VALUES ($1, $2, $3, $4, $5)`,
    [input.actorId, input.candidateSetId, input.idempotencyKey, input.requestHash, revision.id],
  );
  return revision;
}

export async function transitionCandidateSet(
  tx: SqlExecutor,
  input: TransitionCandidateSetInput,
): Promise<CandidateSet> {
  const stored = requireSet(
    await loadSetForUpdate(tx, input.candidateSetId),
    input.candidateSetId,
  );
  requireCreator(stored, input.actorId);
  const currentState = stored.candidateSet.state;
  if (!VALID_TRANSITIONS[currentState].includes(input.targetState)) {
    reject("invalid_state_transition", "candidate set state transition is not allowed", {
      candidateSetId: input.candidateSetId,
      currentState,
      targetState: input.targetState,
    });
  }
  if (input.targetState === "ready" && stored.candidateSet.revisionIds.length === 0) {
    reject("invalid_state_transition", "a candidate set must contain a revision before ready", {
      candidateSetId: input.candidateSetId,
      currentState,
      targetState: input.targetState,
    });
  }
  await updateSetState(tx, input.candidateSetId, input.targetState);
  return { ...stored.candidateSet, state: input.targetState };
}

export async function shareCandidateSet(
  tx: SqlExecutor,
  input: ShareCandidateSetInput,
): Promise<CandidateSet> {
  const stored = requireSet(
    await loadSetForUpdate(tx, input.candidateSetId),
    input.candidateSetId,
  );
  requireCreator(stored, input.actorId);
  if (stored.candidateSet.visibility === "shared") {
    return stored.candidateSet;
  }
  await updateSetVisibility(tx, input.candidateSetId, "shared");
  return { ...stored.candidateSet, visibility: "shared" };
}

export async function getCandidateSet(
  tx: SqlExecutor,
  candidateSetId: ID,
  requesterActorId: ID,
): Promise<CandidateSet | undefined> {
  const stored = await loadSet(tx, candidateSetId);
  if (stored === undefined) return undefined;
  requireVisible(stored, requesterActorId);
  return stored.candidateSet;
}

export async function getCandidateRevision(
  tx: SqlExecutor,
  revisionId: ID,
  requesterActorId: ID,
): Promise<CandidateRevision | undefined> {
  const revision = await loadRevision(tx, revisionId);
  if (revision === undefined) return undefined;
  const stored = await loadSet(tx, revision.candidateSetId);
  if (stored === undefined) {
    throw new PostgresCodecError(
      "candidate revision references a missing set",
      "candidateRevision.candidateSetId",
    );
  }
  requireVisible(stored, requesterActorId);
  return revision;
}

export async function listCandidateSetsForTask(
  tx: SqlExecutor,
  taskId: ID,
  requesterActorId: ID,
): Promise<CandidateSet[]> {
  const result = await tx.query(
    `SELECT candidate_set_id FROM candidate_set
     WHERE task_id = $1
     ORDER BY candidate_set_id ASC`,
    [taskId],
  );
  const out: CandidateSet[] = [];
  for (const row of result.rows) {
    const candidateSetId = requireStringColumn(
      (row as { candidate_set_id: unknown }).candidate_set_id,
      "candidateSet.id",
    );
    const stored = requireSet(await loadSet(tx, candidateSetId), candidateSetId);
    if (isVisible(stored, requesterActorId)) {
      out.push(stored.candidateSet);
    }
  }
  return out;
}

export async function listCandidateRevisions(
  tx: SqlExecutor,
  candidateSetId: ID,
  requesterActorId: ID,
): Promise<CandidateRevision[]> {
  const stored = requireSet(await loadSet(tx, candidateSetId), candidateSetId);
  requireVisible(stored, requesterActorId);
  const out: CandidateRevision[] = [];
  for (const revisionId of stored.candidateSet.revisionIds) {
    out.push(await requireRevision(tx, revisionId));
  }
  return out;
}
