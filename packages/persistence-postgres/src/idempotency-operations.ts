import { rejectPersistence } from "@societas/persistence-ports";
import type { IdempotencyRecord, IdempotencyScope } from "@societas/persistence-ports";

import {
  boardScopeOf,
  canonicalizeIdempotencyInput,
  idempotencyToRow,
  rowToIdempotency,
} from "./codec.js";
import type { SqlExecutor } from "./sql-client.js";

const IDEMPOTENCY_COLUMNS =
  "tenant_id, actor_id, operation, board_id, idempotency_key, request_hash, result, created_at";

function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
      return false;
    }
    return left.every((value, index) => deepEqual(value, right[index]));
  }
  if (
    typeof left !== "object" ||
    left === null ||
    typeof right !== "object" ||
    right === null
  ) {
    return false;
  }
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord).sort();
  const rightKeys = Object.keys(rightRecord).sort();
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key, index) =>
        key === rightKeys[index] && deepEqual(leftRecord[key], rightRecord[key]),
    )
  );
}

export async function getIdempotencyRecord(
  tx: SqlExecutor,
  scope: IdempotencyScope,
  idempotencyKey: string,
): Promise<IdempotencyRecord | undefined> {
  const result = await tx.query(
    `SELECT ${IDEMPOTENCY_COLUMNS} FROM idempotency_record
     WHERE tenant_id = $1 AND actor_id = $2 AND operation = $3
       AND board_scope = $4 AND idempotency_key = $5`,
    [scope.tenantId, scope.actorId, scope.operation, boardScopeOf(scope), idempotencyKey],
  );
  const row = result.rows[0];
  return row === undefined ? undefined : rowToIdempotency(row as never);
}

export async function insertIdempotencyRecord(
  tx: SqlExecutor,
  record: IdempotencyRecord,
): Promise<boolean> {
  const row = idempotencyToRow(record);
  const inserted = await tx.query(
    `INSERT INTO idempotency_record
       (tenant_id, actor_id, operation, board_scope, idempotency_key,
        board_id, request_hash, result, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT DO NOTHING
     RETURNING idempotency_key`,
    [
      row.tenantId,
      row.actorId,
      row.operation,
      row.boardScope,
      row.idempotencyKey,
      row.boardId,
      row.requestHash,
      row.result,
      row.createdAt,
    ],
  );
  if (inserted.rowCount === 1) return true;

  const existing = await getIdempotencyRecord(tx, record.scope, record.idempotencyKey);
  if (existing !== undefined && deepEqual(existing, canonicalizeIdempotencyInput(record))) {
    return false;
  }
  rejectPersistence(
    "idempotency_key_reused",
    "idempotency key was reused with different data",
    { idempotencyKey: record.idempotencyKey },
  );
}
