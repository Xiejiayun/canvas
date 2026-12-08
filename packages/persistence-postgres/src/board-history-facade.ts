import { randomUUID } from "node:crypto";
import type { BoardDocument, BoardTransaction } from "@societas/board-schema";
import { BoardService } from "@societas/board-service";
import { assertWorkspaceArtifactCompatibility, plainRecord } from "@societas/editable-artifact-contracts";
import { assertInverseEligible, CommandRejected, reduce } from "@societas/operations";
import type { BoardSnapshotRecord, JsonValue } from "@societas/persistence-ports";
import type { UndoLineageRecord, UndoLineageState } from "@societas/undo-lineage-store";
import { PostgresPersistenceAdapter } from "./adapter.js";
import { PostgresCodecError, requireStringColumn, rowToSnapshot, rowToTransaction } from "./codec.js";
import { placementContentHash, type PlacementMutationContext, type PlacementMutationOptions } from "./placement-mutation-facade.js";
import { PostgresEditableArtifactStore } from "./prototype-artifact-store.js";
import { bindSqlClientToTransaction, type SqlClient } from "./sql-client.js";
import { PostgresUndoLineageStore } from "./undo-lineage-adapter.js";

export type BoardHistoryAction = "undo" | "redo";
export interface BoardHistoryMutation {
  mutationId: string;
  originalTransactionId: string;
  /** Latest original/undo/redo transaction being inverted, never a client inverse payload. */
  expectedTransactionId: string;
}
export interface BoardHistoryMutationResult {
  boardId: string;
  originalTransactionId: string;
  action: BoardHistoryAction;
  transaction: BoardTransaction;
  replayed: boolean;
}
export interface BoardHistoryEntry {
  originalTransactionId: string;
  expectedTransactionId: string;
  nextAction: BoardHistoryAction;
  lastActionSequence: number;
  acceptedAt: string;
  operationTypes: string[];
  available: boolean;
  unavailableReason?: string;
}
export interface BoardHistoryPage {
  boardId: string;
  boardRevision: number;
  entries: BoardHistoryEntry[];
  nextBeforeSequence: number | null;
  /** Latest own action of each kind across all pages; availability may be false. */
  nextUndo: BoardHistoryEntry | null;
  nextRedo: BoardHistoryEntry | null;
}
export class BoardHistoryError extends Error {
  constructor(readonly statusCode: 400 | 403 | 404 | 409, readonly code: string, message: string) {
    super(message); this.name = "BoardHistoryError";
  }
}
function conflict(code: string, message: string): never { throw new BoardHistoryError(409, code, message); }
function missing(): never { throw new BoardHistoryError(404, "history_not_found", "Canvas history was not found."); }
// Candidate transactions retain their agent actor. The durable apply record,
// rather than client provenance, attributes an account-requested edit to its requester.
const OWN_HISTORY = `(t.payload->'actor'->>'actorId' = $2 OR (
  t.payload->>'source' = 'agent-apply' AND EXISTS (
    SELECT 1 FROM candidate_apply_idempotency ca
    JOIN candidate_set cs ON cs.candidate_set_id = ca.candidate_set_id
    JOIN agent_task task ON task.task_id = cs.task_id
    WHERE ca.applied_transaction_id = t.transaction_id AND task.board_id = t.board_id
      AND task.actor_id = t.payload->'actor'->>'actorId' AND task.payload->>'requestedByActorId' = $2)))`;

export function parseBoardHistoryMutation(raw: unknown): BoardHistoryMutation {
  let record: Record<string, unknown>;
  try { record = plainRecord(raw, "mutation"); }
  catch { throw new BoardHistoryError(400, "invalid_history_mutation", "History mutation must contain plain JSON data."); }
  const keys = ["mutationId", "originalTransactionId", "expectedTransactionId"];
  if (Object.keys(record).some(key => !keys.includes(key)) || keys.some(key => typeof record[key] !== "string" || !record[key] || (record[key] as string).trim() !== record[key] || (record[key] as string).length > 240)) {
    throw new BoardHistoryError(400, "invalid_history_mutation", "History mutation requires one mutation id, original transaction id and expected transaction id.");
  }
  return structuredClone(record) as unknown as BoardHistoryMutation;
}

/** Durable compensation changes placement state only. Resource revisions and heads remain immutable history. */
export class PostgresBoardHistoryFacade {
  constructor(private readonly client: SqlClient, private readonly options: PlacementMutationOptions) {}

  async list(context: PlacementMutationContext, beforeSequence?: number): Promise<BoardHistoryPage> {
    if (beforeSequence !== undefined && (!Number.isSafeInteger(beforeSequence) || beforeSequence < 1)) throw new BoardHistoryError(400, "invalid_history_cursor", "History cursor must be a positive safe integer.");
    return this.client.transaction(async tx => {
      const canvas = (await tx.query("SELECT tenant_id, project_id, deleted_at FROM canvas WHERE canvas_id = $1", [context.boardId])).rows[0];
      if (canvas !== undefined && (canvas["tenant_id"] !== context.tenantId || canvas["project_id"] !== context.projectId || canvas["deleted_at"] !== null)) missing();
      await this.options.authorize(tx, context);
      const bound = bindSqlClientToTransaction(tx);
      const adapter = new PostgresPersistenceAdapter(bound);
      const current = await adapter.getLatestBoardSnapshot(context.boardId);
      if (current === undefined || current.document.projectId !== context.projectId) missing();
      const rows = await tx.query(`SELECT t.transaction_id, t.board_sequence FROM board_transaction t
        LEFT JOIN undo_transaction_role r ON r.transaction_id = t.transaction_id
        WHERE t.board_id = $1 AND ${OWN_HISTORY}
          AND t.payload->>'source' IN ('human', 'agent-apply')
          AND (r.role IS NULL OR r.role = 'original') AND ($3::bigint IS NULL OR t.board_sequence < $3)
        ORDER BY t.board_sequence DESC LIMIT 51`, [context.boardId, context.actorId, beforeSequence ?? null]);
      const pageRows = rows.rows.slice(0, 50);
      const pageTransactionIds = pageRows.map(row => String(row["transaction_id"]));
      const lastSequence = pageRows.length > 0 ? Number(pageRows.at(-1)!["board_sequence"]) : null;

      // Pagination is by original sequence; toolbar targets must include old
      // transactions that were just undone/redone on another history page.
      const latest = await tx.query(`SELECT DISTINCT ON (next_action) transaction_id, next_action FROM (
        SELECT t.transaction_id, CASE WHEN l.state = 'undone' THEN 'redo' ELSE 'undo' END AS next_action,
          COALESCE(a.board_sequence, t.board_sequence) AS action_sequence
        FROM board_transaction t
        LEFT JOIN undo_transaction_role r ON r.transaction_id = t.transaction_id
        LEFT JOIN undo_lineage l ON l.original_transaction_id = t.transaction_id
        LEFT JOIN board_transaction a ON a.transaction_id = CASE WHEN l.state = 'undone' THEN l.undo_transaction_id WHEN l.state = 'redone' THEN l.redo_transaction_id ELSE t.transaction_id END
        WHERE t.board_id = $1 AND ${OWN_HISTORY}
          AND t.payload->>'source' IN ('human', 'agent-apply') AND (r.role IS NULL OR r.role = 'original')
        ) actions ORDER BY next_action, action_sequence DESC`, [context.boardId, context.actorId]);

      const neededOriginalIds = [
        ...new Set([
          ...pageTransactionIds,
          ...latest.rows.map(row => String(row["transaction_id"])),
        ]),
      ];

      const lineageByOriginal = new Map<string, UndoLineageRecord>();
      const transactionsById = new Map<string, BoardTransaction>();
      const beforeSnapshotsBySeq = new Map<number, BoardSnapshotRecord>();

      if (neededOriginalIds.length > 0) {
        const lineageRows = await tx.query(
          `SELECT original_transaction_id, state, undo_transaction_id, redo_transaction_id
           FROM undo_lineage
           WHERE original_transaction_id = ANY($1::text[])`,
          [neededOriginalIds],
        );
        for (const row of lineageRows.rows) {
          const originalTransactionId = requireStringColumn(row["original_transaction_id"], "undoLineage.originalTransactionId");
          const state = requireStringColumn(row["state"], "undoLineage.state");
          if (state !== "active" && state !== "undone" && state !== "redone") {
            throw new PostgresCodecError("stored lineage state is invalid", "undoLineage.state");
          }
          const undoTransactionId = row["undo_transaction_id"] == null
            ? undefined
            : requireStringColumn(row["undo_transaction_id"], "undoLineage.undoTransactionId");
          const redoTransactionId = row["redo_transaction_id"] == null
            ? undefined
            : requireStringColumn(row["redo_transaction_id"], "undoLineage.redoTransactionId");
          lineageByOriginal.set(originalTransactionId, {
            originalTransactionId,
            state: state as UndoLineageState,
            ...(undoTransactionId === undefined ? {} : { undoTransactionId }),
            ...(redoTransactionId === undefined ? {} : { redoTransactionId }),
          });
        }

        const neededTxIds = new Set<string>(neededOriginalIds);
        for (const originalId of neededOriginalIds) {
          const state = lineageByOriginal.get(originalId);
          const targetId = state?.state === "undone"
            ? state.undoTransactionId
            : state?.state === "redone"
              ? state.redoTransactionId
              : originalId;
          if (targetId !== undefined) neededTxIds.add(targetId);
        }

        const txRows = await tx.query(
          `SELECT transaction_id, board_id, board_sequence, payload
           FROM board_transaction
           WHERE transaction_id = ANY($1::text[])`,
          [[...neededTxIds]],
        );
        for (const row of txRows.rows) {
          const transaction = rowToTransaction(row as never);
          transactionsById.set(transaction.transactionId, transaction);
        }

        const neededBeforeSeqs = new Set<number>();
        for (const originalId of neededOriginalIds) {
          const original = transactionsById.get(originalId);
          if (original === undefined) continue;
          const state = lineageByOriginal.get(originalId);
          const targetId = state?.state === "undone"
            ? state.undoTransactionId
            : state?.state === "redone"
              ? state.redoTransactionId
              : original.transactionId;
          const target = targetId === undefined ? undefined : transactionsById.get(targetId);
          if (
            target !== undefined
            && target.boardId === context.boardId
            && (target.transactionId === original.transactionId || target.actor.actorId === context.actorId)
          ) {
            neededBeforeSeqs.add(target.beforeBoardRevision);
          }
        }

        if (neededBeforeSeqs.size > 0) {
          const snapshotRows = await tx.query(
            `SELECT snapshot_id, board_id, board_sequence, document, content_hash, created_at
             FROM board_snapshot
             WHERE board_id = $1 AND board_sequence = ANY($2::bigint[])`,
            [context.boardId, [...neededBeforeSeqs]],
          );
          for (const row of snapshotRows.rows) {
            const snap = rowToSnapshot(row as never);
            beforeSnapshotsBySeq.set(snap.boardSequence, snap);
          }
        }
      }

      const buildEntry = (transactionId: string): BoardHistoryEntry => {
        const original = transactionsById.get(transactionId);
        if (original === undefined) missing();
        const state = lineageByOriginal.get(original.transactionId);
        const nextAction: BoardHistoryAction = state?.state === "undone" ? "redo" : "undo";
        const targetId = state?.state === "undone"
          ? state.undoTransactionId
          : state?.state === "redone"
            ? state.redoTransactionId
            : original.transactionId;
        const target = targetId === undefined ? undefined : transactionsById.get(targetId);
        const entry: BoardHistoryEntry = {
          originalTransactionId: original.transactionId,
          expectedTransactionId: targetId ?? original.transactionId,
          nextAction,
          lastActionSequence: target?.boardSequence ?? original.boardSequence,
          acceptedAt: original.acceptedAt,
          operationTypes: [...new Set(original.operations.map(operation => operation.type))],
          available: false,
        };
        if (target === undefined || target.boardId !== context.boardId || (target.transactionId !== original.transactionId && target.actor.actorId !== context.actorId)) {
          entry.unavailableReason = "history_target_unavailable";
        } else {
          const before = beforeSnapshotsBySeq.get(target.beforeBoardRevision);
          if (before === undefined) entry.unavailableReason = "history_base_unavailable";
          else try { assertInverseEligible(before.document, target, current.document); entry.available = true; }
          catch (error) {
            if (!(error instanceof CommandRejected)) throw error;
            entry.unavailableReason = error.rejection.code;
          }
        }
        return entry;
      };

      const entries: BoardHistoryEntry[] = [];
      const entriesByOriginal = new Map<string, BoardHistoryEntry>();
      for (const transactionId of pageTransactionIds) {
        const entry = buildEntry(transactionId);
        entries.push(entry);
        entriesByOriginal.set(transactionId, entry);
      }

      let nextUndo: BoardHistoryEntry | null = null, nextRedo: BoardHistoryEntry | null = null;
      for (const row of latest.rows) {
        const transactionId = String(row["transaction_id"]);
        const entry = entriesByOriginal.get(transactionId) ?? buildEntry(transactionId);
        if (row["next_action"] === "undo") nextUndo = entry; else nextRedo = entry;
      }
      // Availability describes placement conflicts at this snapshot. Mutation
      // repeats authorization, compatibility and resource validation before commit.
      return { boardId: context.boardId, boardRevision: current.boardSequence, entries, nextBeforeSequence: rows.rows.length > 50 ? lastSequence : null, nextUndo, nextRedo };
    });
  }

  async mutate(action: BoardHistoryAction, raw: unknown, context: PlacementMutationContext): Promise<BoardHistoryMutationResult> {
    if (action !== "undo" && action !== "redo") throw new BoardHistoryError(400, "invalid_history_action", "History action must be undo or redo.");
    const mutation = parseBoardHistoryMutation(raw);
    const requestHash = placementContentHash({ projectId: context.projectId, action, mutation });
    const scope = { tenantId: context.tenantId, actorId: context.actorId, operation: "board-history-v1", boardId: context.boardId };
    return this.client.transaction(async tx => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`board-history:${JSON.stringify([scope.tenantId, scope.actorId, scope.boardId, mutation.mutationId])}`]);
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`canvas-lifecycle:${JSON.stringify([context.tenantId, context.projectId, context.boardId])}`]);
      const canvas = (await tx.query("SELECT tenant_id, project_id, deleted_at FROM canvas WHERE canvas_id = $1 FOR SHARE", [context.boardId])).rows[0];
      if (canvas !== undefined && (canvas["tenant_id"] !== context.tenantId || canvas["project_id"] !== context.projectId || canvas["deleted_at"] !== null)) missing();
      await tx.query("SELECT current_sequence FROM board_head WHERE board_id = $1 FOR UPDATE", [context.boardId]);
      await this.options.authorize(tx, context);
      const bound = bindSqlClientToTransaction(tx);
      const adapter = new PostgresPersistenceAdapter(bound);
      const snapshot = await adapter.getLatestBoardSnapshot(context.boardId);
      if (snapshot === undefined || snapshot.document.projectId !== context.projectId) missing();
      const previous = await adapter.getIdempotencyRecord(scope, mutation.mutationId);
      if (previous !== undefined) {
        if (previous.requestHash !== requestHash) conflict("idempotency_key_reused", "History mutation id was already used for a different request.");
        return { ...(previous.result as unknown as BoardHistoryMutationResult), replayed: true };
      }
      const original = await adapter.getBoardTransaction(mutation.originalTransactionId);
      if (original === undefined || original.boardId !== context.boardId) missing();
      const owned = await tx.query(`SELECT t.transaction_id FROM board_transaction t WHERE t.board_id=$1 AND ${OWN_HISTORY} AND t.transaction_id=$3`, [context.boardId, context.actorId, original.transactionId]);
      if (owned.rowCount !== 1) missing();
      if (original.source !== "human" && original.source !== "agent-apply") conflict("history_target_invalid", "Only an original editing transaction can start a history lineage.");
      const lineageStore = new PostgresUndoLineageStore(bound);
      // Old accepted edits may predate projection. Registration and compensation
      // share this transaction; rejected requests leave no new lineage behind.
      const lineage = await lineageStore.registerOriginal({ originalTransactionId: original.transactionId });
      if ((action === "undo" && lineage.state === "undone") || (action === "redo" && lineage.state !== "undone")) conflict("history_state_changed", "History state changed; reload before applying this action.");
      const targetId = action === "redo" ? lineage.undoTransactionId : lineage.state === "redone" ? lineage.redoTransactionId : original.transactionId;
      if (targetId === undefined || targetId !== mutation.expectedTransactionId) conflict("history_state_changed", "The expected history transaction is no longer current.");
      const target = await adapter.getBoardTransaction(targetId);
      if (target === undefined || target.boardId !== context.boardId || (target.transactionId !== original.transactionId && target.actor.actorId !== context.actorId)) missing();
      const beforeId = (await tx.query("SELECT snapshot_id FROM board_snapshot WHERE board_id = $1 AND board_sequence = $2", [context.boardId, target.beforeBoardRevision])).rows[0]?.["snapshot_id"];
      const before = typeof beforeId === "string" ? await adapter.getBoardSnapshot(beforeId) : undefined;
      if (before === undefined) conflict("history_base_unavailable", "The original Board snapshot is unavailable.");
      let operations;
      try { operations = assertInverseEligible(before.document, target, snapshot.document); }
      catch (error) {
        if (error instanceof CommandRejected) conflict(error.rejection.code, error.rejection.message);
        throw error;
      }
      const now = (this.options.now ?? (() => new Date().toISOString()))();
      const id = () => (this.options.newId ?? randomUUID)();
      operations = operations.map(operation => ({ ...operation, operationId: id() }));
      const next = reduce(snapshot.document, operations, { actorId: context.actorId, acceptedBoardSequence: snapshot.boardSequence + 1, acceptedAt: now, allowElementRestore: true }).board;
      const store = new PostgresEditableArtifactStore(bound);
      const referenced = new Set<string>();
      for (const board of [snapshot.document, next]) for (const element of Object.values(board.elements)) {
        if (element.type === "ui" || element.type === "diagram" || element.type === "poster" || element.type === "model3d") referenced.add(element.artifactId);
      }
      const referencedList = [...referenced].sort();
      await tx.query("SELECT artifact_id FROM prototype_artifact WHERE artifact_id = ANY($1::text[]) ORDER BY artifact_id FOR UPDATE", [referencedList]);
      const validate = async (board: BoardDocument) => assertWorkspaceArtifactCompatibility(store, board, context.projectId, context.artifactCapabilities);
      await validate(snapshot.document);
      await validate(next);
      const loadedArtifacts = await store.getArtifactsBatch(referencedList);
      for (const artifactId of referencedList) {
        const artifact = loadedArtifacts.get(artifactId);
        if (artifact === undefined || artifact.projectId !== context.projectId || artifact.deletedAt !== undefined) conflict("history_resource_unavailable", "A resource referenced by this history action is unavailable.");
      }
      const result = await new BoardService(adapter).applyCommand({
        commandId: id(), boardId: context.boardId,
        idempotencyKey: `board-history:${context.actorId}:${mutation.mutationId}`,
        requestedIntent: `${action}:${original.transactionId}`, preconditions: [], operations, clientTimestamp: now,
      }, {
        tenantId: context.tenantId, actor: { actorId: context.actorId, actorType: context.actorType },
        source: action, transactionId: id(), acceptedAt: now, snapshotId: id(), outboxEventId: id(), correlationId: mutation.mutationId,
      });
      if (result.status !== "accepted") conflict(result.rejection.code, result.rejection.message);
      if (action === "undo") await lineageStore.recordUndo({ originalTransactionId: original.transactionId, undoTransactionId: result.transaction.transactionId });
      else await lineageStore.recordRedo({ originalTransactionId: original.transactionId, redoTransactionId: result.transaction.transactionId });
      const response: BoardHistoryMutationResult = { boardId: context.boardId, originalTransactionId: original.transactionId, action, transaction: result.transaction, replayed: false };
      await adapter.saveIdempotencyRecord({ scope, idempotencyKey: mutation.mutationId, requestHash, result: response as unknown as JsonValue, createdAt: now });
      return response;
    });
  }
}
