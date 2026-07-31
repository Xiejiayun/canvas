import type { CandidateRevision, CandidateSet } from "@societas/agent-contracts";
import { buildBoardReadModel } from "@societas/board-read-model";
import {
  buildRebasePreview,
  type RebasePreview,
} from "@societas/candidate-rebase-preview";

import { PostgresPersistenceAdapter } from "./adapter.js";
import {
  loadCandidateArtifactDiffs,
  type CandidateArtifactDiff,
} from "./candidate-artifact-diff.js";
import { loadCandidateArtifactStates } from "./candidate-artifact-state.js";
import * as candidateOps from "./candidate-operations.js";
import { int8ToSafeNumber, PostgresCodecError } from "./codec.js";
import { bindSqlClientToTransaction, type SqlClient } from "./sql-client.js";

export interface CandidatePreviewResult {
  candidateSet: CandidateSet;
  revisions: CandidateRevision[];
  preview: RebasePreview;
  artifactDiffs: CandidateArtifactDiff[];
}

export interface CandidatePreviewFacadeRejection {
  code: "candidate_set_not_found" | "candidate_base_mismatch" | "board_not_found";
  message: string;
  path?: string;
  detail?: Record<string, unknown>;
}

export class CandidatePreviewFacadeRejected extends Error {
  readonly rejection: CandidatePreviewFacadeRejection;

  constructor(rejection: CandidatePreviewFacadeRejection) {
    super(`${rejection.code}: ${rejection.message}`);
    this.name = "CandidatePreviewFacadeRejected";
    this.rejection = rejection;
  }
}

function reject(
  code: CandidatePreviewFacadeRejection["code"],
  message: string,
  path?: string,
  detail?: Record<string, unknown>,
): never {
  throw new CandidatePreviewFacadeRejected({
    code,
    message,
    ...(path === undefined ? {} : { path }),
    ...(detail === undefined ? {} : { detail }),
  });
}

export class PostgresCandidatePreviewFacade {
  readonly #client: SqlClient;

  constructor(client: SqlClient) {
    this.#client = client;
  }

  async previewCandidateSet(
    boardId: string,
    candidateSetId: string,
    requesterActorId: string,
  ): Promise<CandidatePreviewResult> {
    return this.#client.transaction(async (tx) => {
      const candidateSet = await candidateOps.getCandidateSet(
        tx,
        candidateSetId,
        requesterActorId,
      );
      if (candidateSet === undefined) {
        reject("candidate_set_not_found", "candidate set does not exist", "$.candidateSetId", {
          candidateSetId,
        });
      }
      const revisions = await candidateOps.listCandidateRevisions(
        tx,
        candidateSetId,
        requesterActorId,
      );
      const bound = bindSqlClientToTransaction(tx);
      const adapter = new PostgresPersistenceAdapter(bound);
      const baseSnapshot = await adapter.getBoardSnapshot(candidateSet.baseSnapshotId);
      if (
        baseSnapshot === undefined ||
        baseSnapshot.boardId !== boardId ||
        baseSnapshot.boardSequence !== candidateSet.baseBoardSequence
      ) {
        reject("candidate_base_mismatch", "candidate base snapshot does not belong to the route board", "$.boardId", {
          boardId,
          candidateSetId,
          candidateBoardId: baseSnapshot?.boardId,
          candidateBaseBoardSequence: candidateSet.baseBoardSequence,
          snapshotBoardSequence: baseSnapshot?.boardSequence,
        });
      }
      const head = await tx.query(
        "SELECT current_sequence FROM board_head WHERE board_id = $1",
        [boardId],
      );
      const headRow = head.rows[0];
      if (headRow === undefined) {
        reject("board_not_found", "board head does not exist", "$.boardId", { boardId });
      }
      const currentSequence = int8ToSafeNumber(
        headRow["current_sequence"],
        "boardHead.currentSequence",
      );
      const currentSnapshot = await adapter.getLatestBoardSnapshot(boardId);
      if (currentSnapshot === undefined) {
        throw new PostgresCodecError("board head references a board with no snapshot", "boardHead.currentSequence");
      }
      if (currentSnapshot.boardSequence !== currentSequence) {
        throw new PostgresCodecError(
          "board head is inconsistent with the latest persisted snapshot",
          "boardHead.currentSequence",
        );
      }
      const preconditions = revisions.flatMap((revision) =>
        structuredClone(revision.preconditions),
      );
      const entityStates = await loadCandidateArtifactStates(tx, preconditions, false);
      const board = buildBoardReadModel([], {
        baseDocument: currentSnapshot.document,
        entityStates,
      });
      const preview = buildRebasePreview(
        {
          candidateSetId: candidateSet.id,
          baseBoardSequence: candidateSet.baseBoardSequence,
          preconditions,
        },
        board,
      );
      const artifactDiffs = await loadCandidateArtifactDiffs(
        bound,
        revisions,
        requesterActorId,
        new Date().toISOString(),
      );
      return structuredClone({ candidateSet, revisions, preview, artifactDiffs });
    });
  }
}
