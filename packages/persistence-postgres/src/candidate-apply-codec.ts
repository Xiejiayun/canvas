import type { ID } from "@societas/board-schema";
import type {
  ApplyResult,
  CandidateApplyIdempotencyKey,
  CandidateApplyIdempotencyRecord,
} from "@societas/candidate-apply";
import type {
  Conflict,
  ConflictKind,
  ConflictReport,
} from "@societas/candidate-conflict";

import {
  assertJsonCompatible,
  PostgresCodecError,
  requireStringColumn,
  toCanonicalUtc,
  validateStoredJson,
} from "./codec.js";

function codecFail(field: string, reason: string): never {
  throw new PostgresCodecError(`${field} ${reason}`, field);
}

function appliedTransactionId(result: ApplyResult): ID | null {
  return result.status === "applied" ? result.transactionId : null;
}

export function candidateApplyToRow(record: CandidateApplyIdempotencyRecord): {
  actorId: ID;
  candidateSetId: ID;
  idempotencyKey: string;
  requestHash: string;
  result: unknown;
  appliedTransactionId: ID | null;
} {
  return {
    actorId: record.actorId,
    candidateSetId: record.candidateSetId,
    idempotencyKey: record.idempotencyKey,
    requestHash: record.requestHash,
    result: assertJsonCompatible(record.result, "candidateApply.result"),
    appliedTransactionId: appliedTransactionId(record.result),
  };
}

function requireExactKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  optional: readonly string[],
  field: string,
): void {
  const allowedSet = new Set([...allowed, ...optional]);
  for (const key of Object.keys(record)) {
    if (!allowedSet.has(key)) {
      codecFail(`${field}.${key}`, "is not an allowed key");
    }
  }
  for (const key of allowed) {
    if (!(key in record)) {
      codecFail(`${field}.${key}`, "is required");
    }
  }
}

const CONFLICT_KINDS: readonly ConflictKind[] = [
  "base_sequence_drift",
  "element_revision_drift",
  "target_deleted",
  "precondition_mismatch",
];

function parseConflict(value: unknown, field: string): Conflict {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    codecFail(field, "must be a JSON object");
  }
  const record = value as Record<string, unknown>;
  requireExactKeys(record, ["kind", "operationId", "detail"], ["elementId"], field);
  const kind = record["kind"];
  if (typeof kind !== "string" || !CONFLICT_KINDS.includes(kind as ConflictKind)) {
    codecFail(`${field}.kind`, "is not a known conflict kind");
  }
  const operationId = requireStringColumn(record["operationId"], `${field}.operationId`);
  const detail = record["detail"];
  if (typeof detail !== "object" || detail === null || Array.isArray(detail)) {
    codecFail(`${field}.detail`, "must be a JSON object");
  }
  const conflict: Conflict = {
    kind: kind as ConflictKind,
    operationId,
    detail: detail as Record<string, unknown>,
  };
  if ("elementId" in record) {
    return {
      ...conflict,
      elementId: requireStringColumn(record["elementId"], `${field}.elementId`),
    };
  }
  return conflict;
}

function parseConflictReport(value: unknown, field: string): ConflictReport {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    codecFail(field, "must be a JSON object");
  }
  const record = value as Record<string, unknown>;
  requireExactKeys(record, ["conflicts"], [], field);
  const rawConflicts = record["conflicts"];
  if (!Array.isArray(rawConflicts)) {
    codecFail(`${field}.conflicts`, "must be an array");
  }
  const conflicts = rawConflicts.map((entry, index) =>
    parseConflict(entry, `${field}.conflicts[${index}]`),
  );
  return { conflicts };
}

function parseResult(value: unknown): ApplyResult {
  const json = validateStoredJson(value, "candidateApply.result");
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    codecFail("candidateApply.result", "must be a JSON object");
  }
  const record = json as Record<string, unknown>;
  const status = record["status"];
  if (status === "applied") {
    requireExactKeys(
      record,
      ["status", "transactionId", "appliedRevisionIds"],
      [],
      "candidateApply.result",
    );
    const transactionId = requireStringColumn(
      record["transactionId"],
      "candidateApply.result.transactionId",
    );
    const rawRevisionIds = record["appliedRevisionIds"];
    if (!Array.isArray(rawRevisionIds)) {
      codecFail("candidateApply.result.appliedRevisionIds", "must be an array");
    }
    const appliedRevisionIds = rawRevisionIds.map((value, index) =>
      requireStringColumn(value, `candidateApply.result.appliedRevisionIds[${index}]`),
    );
    return { status: "applied", transactionId, appliedRevisionIds };
  }
  if (status === "conflict") {
    requireExactKeys(record, ["status", "report"], [], "candidateApply.result");
    const report = parseConflictReport(record["report"], "candidateApply.result.report");
    return { status: "conflict", report };
  }
  return codecFail("candidateApply.result.status", "is not a known apply result status");
}

export function rowToCandidateApply(row: {
  actor_id: unknown;
  candidate_set_id: unknown;
  idempotency_key: unknown;
  request_hash: unknown;
  result: unknown;
  applied_transaction_id: unknown;
  created_at: unknown;
}): CandidateApplyIdempotencyRecord {
  const result = parseResult(row.result);
  const storedTransactionId =
    row.applied_transaction_id === null || row.applied_transaction_id === undefined
      ? null
      : requireStringColumn(row.applied_transaction_id, "candidateApply.appliedTransactionId");
  if (appliedTransactionId(result) !== storedTransactionId) {
    codecFail("candidateApply.appliedTransactionId", "does not match the stored result");
  }
  toCanonicalUtc(row.created_at, "candidateApply.createdAt");
  return {
    actorId: requireStringColumn(row.actor_id, "candidateApply.actorId"),
    candidateSetId: requireStringColumn(row.candidate_set_id, "candidateApply.candidateSetId"),
    idempotencyKey: requireStringColumn(row.idempotency_key, "candidateApply.idempotencyKey"),
    requestHash: requireStringColumn(row.request_hash, "candidateApply.requestHash"),
    result,
  };
}

export type { CandidateApplyIdempotencyKey };
