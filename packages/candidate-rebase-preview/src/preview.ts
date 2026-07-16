// Candidate rebase-preview (DESIGN.md §9.3 / Phase A exit item 5).
//
// A ready CandidateSet pins the base it was computed against (baseSnapshotId +
// baseBoardSequence) and carries server-owned preconditions. Before an apply is
// attempted, we want a read-only answer to: "does this candidate still rebase
// cleanly onto the current board, or has the board drifted underneath it?" —
// without mutating anything and without running the reducer.
//
// This builder is a pure function. It takes the candidate's base pins plus its
// preconditions and an injected read-only view of the current board's revisions,
// and reports a `clean` or `stale` verdict with per-precondition drift entries.
// It deliberately does NOT classify operation-level conflicts (that is the
// candidate-conflict package): preview answers staleness at the precondition
// grain, which is what a UI needs to decide whether to prompt a rebase.

import type { Precondition } from "@societas/board-schema";

import { reject } from "./errors.js";

// Read-only projection of the current board's entity revisions. The caller owns
// how this is sourced; the builder never fetches or mutates board state. A
// return of `undefined` means the entity is absent from the current board.
export interface BoardRevisionView {
  boardSequence: number;
  entityRevision(entityType: Precondition["entityType"], entityId: string): number | undefined;
  entityRevisionId(entityType: Precondition["entityType"], entityId: string): string | undefined;
  entityContentHash(entityType: Precondition["entityType"], entityId: string): string | undefined;
}

export type DriftKind =
  | "base_sequence_drift"
  | "entity_absent"
  | "revision_drift"
  | "revision_id_drift"
  | "content_hash_drift";

export interface PreconditionDrift {
  kind: DriftKind;
  entityType: Precondition["entityType"];
  entityId: string;
  expected: number | string;
  current: number | string | null;
}

export interface RebasePreview {
  candidateSetId: string;
  baseBoardSequence: number;
  currentBoardSequence: number;
  verdict: "clean" | "stale";
  drifts: readonly PreconditionDrift[];
}

export interface RebasePreviewInput {
  candidateSetId: string;
  baseBoardSequence: number;
  preconditions: readonly Precondition[];
}

function requireNonEmptyString(value: unknown, path: string): string {
  if (typeof value !== "string") {
    reject("invalid_type", "must be a string", path);
  }
  if (value === "") {
    reject("invalid_value", "must be non-empty", path);
  }
  return value;
}

function requireSafeSequence(value: unknown, path: string): number {
  if (typeof value !== "number") {
    reject("invalid_type", "must be a number", path);
  }
  if (!Number.isSafeInteger(value) || value < 0) {
    reject("invalid_value", "must be a safe integer >= 0", path);
  }
  return value;
}

const PRECONDITION_KEYS = new Set<string>([
  "entityType",
  "entityId",
  "expectedRevision",
  "expectedRevisionId",
  "expectedContentHash",
]);

const ENTITY_TYPES = new Set<Precondition["entityType"]>([
  "element",
  "artifact",
  "context",
  "designSystem",
  "board",
]);

function validatePrecondition(raw: unknown, path: string): Precondition {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    reject("invalid_type", "must be an object", path);
  }
  const value = raw as Record<string, unknown>;
  for (const key of Object.keys(value)) {
    if (!PRECONDITION_KEYS.has(key)) {
      reject("forbidden_field", "field is not part of the precondition contract", `${path}.${key}`);
    }
  }
  const entityType = value["entityType"];
  if (typeof entityType !== "string" || !ENTITY_TYPES.has(entityType as Precondition["entityType"])) {
    reject("invalid_value", "entityType is not a supported entity", `${path}.entityType`);
  }
  const entityId = requireNonEmptyString(value["entityId"], `${path}.entityId`);
  const precondition: Precondition = {
    entityType: entityType as Precondition["entityType"],
    entityId,
  };
  if ("expectedRevision" in value && value["expectedRevision"] !== undefined) {
    precondition.expectedRevision = requireSafeSequence(
      value["expectedRevision"],
      `${path}.expectedRevision`,
    );
  }
  if ("expectedRevisionId" in value && value["expectedRevisionId"] !== undefined) {
    precondition.expectedRevisionId = requireNonEmptyString(
      value["expectedRevisionId"],
      `${path}.expectedRevisionId`,
    );
  }
  if ("expectedContentHash" in value && value["expectedContentHash"] !== undefined) {
    precondition.expectedContentHash = requireNonEmptyString(
      value["expectedContentHash"],
      `${path}.expectedContentHash`,
    );
  }
  return precondition;
}

function evaluatePrecondition(
  precondition: Precondition,
  board: BoardRevisionView,
): PreconditionDrift | undefined {
  const { entityType, entityId } = precondition;

  if (precondition.expectedRevision !== undefined) {
    const current = board.entityRevision(entityType, entityId);
    if (current === undefined) {
      return {
        kind: "entity_absent",
        entityType,
        entityId,
        expected: precondition.expectedRevision,
        current: null,
      };
    }
    if (current !== precondition.expectedRevision) {
      return {
        kind: "revision_drift",
        entityType,
        entityId,
        expected: precondition.expectedRevision,
        current,
      };
    }
  }

  if (precondition.expectedRevisionId !== undefined) {
    const current = board.entityRevisionId(entityType, entityId);
    if (current === undefined) {
      return {
        kind: "entity_absent",
        entityType,
        entityId,
        expected: precondition.expectedRevisionId,
        current: null,
      };
    }
    if (current !== precondition.expectedRevisionId) {
      return {
        kind: "revision_id_drift",
        entityType,
        entityId,
        expected: precondition.expectedRevisionId,
        current,
      };
    }
  }

  if (precondition.expectedContentHash !== undefined) {
    const current = board.entityContentHash(entityType, entityId);
    if (current === undefined) {
      return {
        kind: "entity_absent",
        entityType,
        entityId,
        expected: precondition.expectedContentHash,
        current: null,
      };
    }
    if (current !== precondition.expectedContentHash) {
      return {
        kind: "content_hash_drift",
        entityType,
        entityId,
        expected: precondition.expectedContentHash,
        current,
      };
    }
  }

  return undefined;
}

export function buildRebasePreview(
  input: RebasePreviewInput,
  board: BoardRevisionView,
): RebasePreview {
  const candidateSetId = requireNonEmptyString(input.candidateSetId, "$.candidateSetId");
  const baseBoardSequence = requireSafeSequence(input.baseBoardSequence, "$.baseBoardSequence");
  if (!Array.isArray(input.preconditions)) {
    reject("invalid_type", "must be an array", "$.preconditions");
  }

  const drifts: PreconditionDrift[] = [];

  if (board.boardSequence < baseBoardSequence) {
    reject(
      "invalid_value",
      "current board sequence precedes the candidate base sequence",
      "$.baseBoardSequence",
      { baseBoardSequence, currentBoardSequence: board.boardSequence },
    );
  }
  if (board.boardSequence > baseBoardSequence) {
    drifts.push({
      kind: "base_sequence_drift",
      entityType: "board",
      entityId: candidateSetId,
      expected: baseBoardSequence,
      current: board.boardSequence,
    });
  }

  input.preconditions.forEach((raw, index) => {
    const precondition = validatePrecondition(raw, `$.preconditions[${index}]`);
    const drift = evaluatePrecondition(precondition, board);
    if (drift !== undefined) drifts.push(drift);
  });

  drifts.sort((left, right) => {
    if (left.entityId !== right.entityId) {
      return left.entityId < right.entityId ? -1 : 1;
    }
    return left.kind < right.kind ? -1 : left.kind > right.kind ? 1 : 0;
  });

  return {
    candidateSetId,
    baseBoardSequence,
    currentBoardSequence: board.boardSequence,
    verdict: drifts.length === 0 ? "clean" : "stale",
    drifts,
  };
}
