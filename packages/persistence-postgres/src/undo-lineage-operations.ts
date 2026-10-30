import type { ID } from "@societas/board-schema";
import {
  reject,
  parseRecordRedoInput,
  parseRecordUndoInput,
  parseRegisterOriginalInput,
  parseTransactionId,
  type UndoLineageRecord,
  type UndoLineageState,
} from "@societas/undo-lineage-store";

import { PostgresCodecError, requireStringColumn } from "./codec.js";
import type { SqlExecutor } from "./sql-client.js";

type LineageRole = "original" | "undo" | "redo";

interface LineageRow {
  original_transaction_id: unknown;
  state: unknown;
  undo_transaction_id: unknown;
  redo_transaction_id: unknown;
}

function rowToRecord(row: LineageRow): UndoLineageRecord {
  const originalTransactionId = requireStringColumn(
    row.original_transaction_id,
    "undoLineage.originalTransactionId",
  );
  const state = requireStringColumn(row.state, "undoLineage.state");
  if (state !== "active" && state !== "undone" && state !== "redone") {
    throw new PostgresCodecError("stored lineage state is invalid", "undoLineage.state");
  }
  const undoTransactionId =
    row.undo_transaction_id === null || row.undo_transaction_id === undefined
      ? undefined
      : requireStringColumn(row.undo_transaction_id, "undoLineage.undoTransactionId");
  const redoTransactionId =
    row.redo_transaction_id === null || row.redo_transaction_id === undefined
      ? undefined
      : requireStringColumn(row.redo_transaction_id, "undoLineage.redoTransactionId");
  return {
    originalTransactionId,
    state: state as UndoLineageState,
    ...(undoTransactionId === undefined ? {} : { undoTransactionId }),
    ...(redoTransactionId === undefined ? {} : { redoTransactionId }),
  };
}

async function loadLineage(
  tx: SqlExecutor,
  originalTransactionId: ID,
  forUpdate: boolean,
): Promise<UndoLineageRecord | undefined> {
  const result = await tx.query(
    `SELECT original_transaction_id, state, undo_transaction_id, redo_transaction_id
     FROM undo_lineage
     WHERE original_transaction_id = $1${forUpdate ? " FOR UPDATE" : ""}`,
    [originalTransactionId],
  );
  const row = result.rows[0];
  return row === undefined ? undefined : rowToRecord(row as unknown as LineageRow);
}

function requireLineage(
  record: UndoLineageRecord | undefined,
  originalTransactionId: ID,
): UndoLineageRecord {
  if (record === undefined) {
    reject("lineage_target_unknown", "original transaction is not registered", {
      path: "$.originalTransactionId",
      originalTransactionId,
    });
  }
  return record;
}

async function assertTransactionAvailable(
  tx: SqlExecutor,
  transactionId: ID,
  originalTransactionId: ID,
  kind: "undo" | "redo",
): Promise<void> {
  if (transactionId === originalTransactionId) {
    reject("lineage_conflict", "a compensation transaction cannot be its own target", {
      transactionId,
    });
  }
  const result = await tx.query(
    `SELECT original_transaction_id, role FROM undo_transaction_role
     WHERE transaction_id = $1`,
    [transactionId],
  );
  const row = result.rows[0] as
    | { original_transaction_id: unknown; role: unknown }
    | undefined;
  if (row !== undefined) {
    reject("lineage_conflict", "transaction is already used by another lineage role", {
      transactionId,
      requestedRole: kind,
      existingRole: requireStringColumn(row.role, "undoTransactionRole.role"),
      existingOriginalTransactionId: requireStringColumn(
        row.original_transaction_id,
        "undoTransactionRole.originalTransactionId",
      ),
    });
  }
}

async function insertRole(
  tx: SqlExecutor,
  transactionId: ID,
  originalTransactionId: ID,
  role: LineageRole,
): Promise<void> {
  const result = await tx.query(
    `INSERT INTO undo_transaction_role (transaction_id, original_transaction_id, role)
     VALUES ($1, $2, $3)
     ON CONFLICT (transaction_id) DO NOTHING`,
    [transactionId, originalTransactionId, role],
  );
  if (result.rowCount === 0) {
    reject("lineage_conflict", "transaction is already used by another lineage role", {
      transactionId,
      requestedRole: role,
    });
  }
}

export async function registerOriginal(
  tx: SqlExecutor,
  rawInput: unknown,
): Promise<UndoLineageRecord> {
  const input = parseRegisterOriginalInput(rawInput);
  const existing = await loadLineage(tx, input.originalTransactionId, true);
  if (existing !== undefined) return existing;

  const roleResult = await tx.query(
    "SELECT role FROM undo_transaction_role WHERE transaction_id = $1",
    [input.originalTransactionId],
  );
  const roleRow = roleResult.rows[0] as { role: unknown } | undefined;
  if (roleRow !== undefined) {
    const existingRole = requireStringColumn(roleRow.role, "undoTransactionRole.role");
    if (existingRole === "original") {
      // READ COMMITTED may see another registration's role after the first
      // missing-row read. Its lineage committed atomically with that role;
      // reload and lock the actual state instead of rejecting an exact replay.
      const committed = await loadLineage(tx, input.originalTransactionId, true);
      if (committed !== undefined) return committed;
    }
    reject("lineage_conflict", "transaction is already used by another lineage role", {
      transactionId: input.originalTransactionId,
      existingRole,
    });
  }

  const lineageInsert = await tx.query(
    `INSERT INTO undo_lineage (original_transaction_id, state)
     VALUES ($1, 'active')
     ON CONFLICT (original_transaction_id) DO NOTHING`,
    [input.originalTransactionId],
  );
  if (lineageInsert.rowCount === 0) {
    // A concurrent register committed first. Return its actual durable record
    // (which may already have advanced to undone/redone) rather than a stale
    // hard-coded 'active', so we converge with the in-memory exact replay.
    const committed = await loadLineage(tx, input.originalTransactionId, true);
    return requireLineage(committed, input.originalTransactionId);
  }
  await insertRole(
    tx,
    input.originalTransactionId,
    input.originalTransactionId,
    "original",
  );
  return { originalTransactionId: input.originalTransactionId, state: "active" };
}

export async function recordUndo(
  tx: SqlExecutor,
  rawInput: unknown,
): Promise<UndoLineageRecord> {
  const input = parseRecordUndoInput(rawInput);
  const existing = requireLineage(
    await loadLineage(tx, input.originalTransactionId, true),
    input.originalTransactionId,
  );
  if (await isRecordedRole(tx, input.undoTransactionId, input.originalTransactionId, "undo")) {
    return existing;
  }
  await assertTransactionAvailable(
    tx,
    input.undoTransactionId,
    input.originalTransactionId,
    "undo",
  );
  if (existing.state !== "active" && existing.state !== "redone") {
    reject("lineage_conflict", "undo requires an active or redone transaction", {
      originalTransactionId: input.originalTransactionId,
      currentState: existing.state,
    });
  }
  await tx.query(
    `UPDATE undo_lineage
     SET state = 'undone', undo_transaction_id = $2, redo_transaction_id = NULL
     WHERE original_transaction_id = $1`,
    [input.originalTransactionId, input.undoTransactionId],
  );
  await insertRole(tx, input.undoTransactionId, input.originalTransactionId, "undo");
  return {
    originalTransactionId: existing.originalTransactionId,
    state: "undone",
    undoTransactionId: input.undoTransactionId,
  };
}

export async function recordRedo(
  tx: SqlExecutor,
  rawInput: unknown,
): Promise<UndoLineageRecord> {
  const input = parseRecordRedoInput(rawInput);
  const existing = requireLineage(
    await loadLineage(tx, input.originalTransactionId, true),
    input.originalTransactionId,
  );
  if (await isRecordedRole(tx, input.redoTransactionId, input.originalTransactionId, "redo")) {
    return existing;
  }
  await assertTransactionAvailable(
    tx,
    input.redoTransactionId,
    input.originalTransactionId,
    "redo",
  );
  if (existing.state !== "undone") {
    reject("lineage_conflict", "redo requires an undone original transaction", {
      originalTransactionId: input.originalTransactionId,
      currentState: existing.state,
    });
  }
  const undoTransactionId = existing.undoTransactionId;
  if (undoTransactionId === undefined) {
    reject("lineage_conflict", "undone lineage is missing its undo transaction", {
      originalTransactionId: input.originalTransactionId,
    });
  }
  await tx.query(
    `UPDATE undo_lineage
     SET state = 'redone', redo_transaction_id = $2
     WHERE original_transaction_id = $1`,
    [input.originalTransactionId, input.redoTransactionId],
  );
  await insertRole(tx, input.redoTransactionId, input.originalTransactionId, "redo");
  return {
    originalTransactionId: existing.originalTransactionId,
    state: "redone",
    undoTransactionId,
    redoTransactionId: input.redoTransactionId,
  };
}

export async function getLineage(
  tx: SqlExecutor,
  originalTransactionId: ID,
): Promise<UndoLineageRecord | undefined> {
  return loadLineage(tx, parseTransactionId(originalTransactionId), false);
}

/** Old deliveries remain idempotent after a later undo/redo cycle. */
async function isRecordedRole(tx: SqlExecutor, transactionId: ID, originalTransactionId: ID, role: "undo" | "redo"): Promise<boolean> {
  const result = await tx.query(
    "SELECT original_transaction_id, role FROM undo_transaction_role WHERE transaction_id = $1",
    [transactionId],
  );
  return result.rows[0]?.["original_transaction_id"] === originalTransactionId && result.rows[0]?.["role"] === role;
}
