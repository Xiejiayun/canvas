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
import { assertWorkspaceArtifactCompatibility } from "@societas/editable-artifact-contracts";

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
import { PostgresEditableArtifactStore } from "./prototype-artifact-store.js";
import type { NativeCandidateMaterializationOptions } from "./native-candidate-materializer.js";

export interface CandidateApplyNativeOptions extends NativeCandidateMaterializationOptions {
  artifactCapabilities?: unknown;
  authorize(tx: SqlExecutor, boardId: string): Promise<void>;
  /** Locks an enclosing execution authority before Canvas/Board locks and rechecks before commit. */
  beforeApply?(tx: SqlExecutor): Promise<void>;
}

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
    private readonly native?: CandidateApplyNativeOptions,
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
      await this.native?.beforeApply?.(tx);
      if (this.native !== undefined) {
        await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`canvas-lifecycle:${JSON.stringify([this.native.tenantId, this.native.projectId, deps.boardId])}`]);
        await this.native.authorize(tx, deps.boardId);
      }
      const bound = bindSqlClientToTransaction(tx);
      const adapter = new PostgresPersistenceAdapter(bound);
      const candidateStore = new PostgresCandidateStore(bound);
      const boardApply = new BoardService(adapter);
      const currentState = new PostgresCandidateApplyCurrentState(
        tx,
        adapter,
        this.#immutableStateResolver,
        this.native === undefined ? undefined : async (document) => {
          await this.native!.authorize(tx, deps.boardId);
          if (document.projectId !== this.native!.projectId) reject("candidate_base_mismatch", "Candidate Board does not belong to this Project.");
          await assertWorkspaceArtifactCompatibility(new PostgresEditableArtifactStore(bound), document, this.native!.projectId, this.native!.artifactCapabilities);
        },
      );
      const idempotencyStore = new TransactionBoundApplyIdempotencyStore(
        tx,
        deps.boardContext.acceptedAt,
      );
      const artifactMaterializer = new PostgresCandidateArtifactMaterializer(bound, this.native);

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

      const result = await applyCandidateSet(parsed, {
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
      await this.native?.beforeApply?.(tx);
      return result;
    });
  }
}
