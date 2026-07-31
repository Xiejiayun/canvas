import type {
  ApplyResult,
  CandidateApplyAtomicDeps,
  CandidateApplyAtomicPort,
  CandidateApplyIdempotencyKey,
  CandidateApplyIdempotencyRecord,
  CandidateApplyIdempotencyStore,
} from "@societas/candidate-apply";
import {
  applyCandidateSet,
  parseApplyCandidateSetInput,
  reject,
} from "@societas/candidate-apply";
import { BoardService } from "@societas/board-service";

import { PostgresPersistenceAdapter } from "./adapter.js";
import { PostgresCandidateArtifactMaterializer } from "./candidate-artifact-materializer.js";
import { PostgresCandidateStore } from "./candidate-adapter.js";
import {
  candidateApplyToRow,
  rowToCandidateApply,
} from "./candidate-apply-codec.js";
import {
  type CandidateApplyImmutableStateResolver,
  PostgresCandidateApplyCurrentState,
} from "./candidate-apply-current-state.js";
import { reserveCandidateForApply } from "./candidate-operations.js";
import { bindSqlClientToTransaction } from "./sql-client.js";
import type { SqlClient, SqlExecutor } from "./sql-client.js";

const APPLY_COLUMNS =
  "actor_id, candidate_set_id, idempotency_key, request_hash, result, " +
  "applied_transaction_id, created_at";

class TransactionBoundApplyIdempotencyStore implements CandidateApplyIdempotencyStore {
  readonly #tx: SqlExecutor;
  readonly #createdAt: string;

  constructor(tx: SqlExecutor, createdAt: string) {
    this.#tx = tx;
    this.#createdAt = createdAt;
  }

  async get(
    key: CandidateApplyIdempotencyKey,
  ): Promise<CandidateApplyIdempotencyRecord | undefined> {
    const result = await this.#tx.query(
      `SELECT ${APPLY_COLUMNS} FROM candidate_apply_idempotency
       WHERE actor_id = $1 AND candidate_set_id = $2 AND idempotency_key = $3`,
      [key.actorId, key.candidateSetId, key.idempotencyKey],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : rowToCandidateApply(row as never);
  }

  async save(record: CandidateApplyIdempotencyRecord): Promise<void> {
    const row = candidateApplyToRow(record);
    await this.#tx.query(
      `INSERT INTO candidate_apply_idempotency (${APPLY_COLUMNS})
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        row.actorId,
        row.candidateSetId,
        row.idempotencyKey,
        row.requestHash,
        row.result,
        row.appliedTransactionId,
        this.#createdAt,
      ],
    );
  }
}

export class PostgresCandidateApplyFacade implements CandidateApplyAtomicPort {
  readonly #client: SqlClient;
  readonly #immutableStateResolver: CandidateApplyImmutableStateResolver;

  constructor(
    client: SqlClient,
    immutableStateResolver: CandidateApplyImmutableStateResolver,
  ) {
    this.#client = client;
    this.#immutableStateResolver = immutableStateResolver;
  }

  async applyCandidateSet(
    input: unknown,
    deps: CandidateApplyAtomicDeps,
  ): Promise<ApplyResult> {
    const parsed = parseApplyCandidateSetInput(input);

    return this.#client.transaction(async (tx) => {
      const bound = bindSqlClientToTransaction(tx);
      const adapter = new PostgresPersistenceAdapter(bound);
      const candidateStore = new PostgresCandidateStore(bound);
      const boardApply = new BoardService(adapter);
      const currentState = new PostgresCandidateApplyCurrentState(
        tx,
        adapter,
        this.#immutableStateResolver,
      );
      const idempotencyStore = new TransactionBoundApplyIdempotencyStore(
        tx,
        deps.boardContext.acceptedAt,
      );
      const artifactMaterializer = new PostgresCandidateArtifactMaterializer(bound);

      const reservation = await reserveCandidateForApply(
        tx,
        parsed.candidateSetId,
        parsed.actorId,
      );

      const snapshot = await adapter.getBoardSnapshot(reservation.baseSnapshotId);
      if (snapshot === undefined || snapshot.boardId !== deps.boardId) {
        reject("candidate_base_mismatch", "candidate base snapshot does not belong to the target board", {
          path: "$.boardId",
          candidateSetId: reservation.id,
          boardId: deps.boardId,
          candidateBoardId: snapshot?.boardId,
        });
      }

      return applyCandidateSet(parsed, {
        candidateStore,
        boardApply,
        currentState,
        idempotencyStore,
        artifactMaterializer,
        boardId: deps.boardId,
        commandId: deps.commandId,
        clientTimestamp: deps.clientTimestamp,
        boardContext: deps.boardContext,
      });
    });
  }
}
