import {
  validateCandidateRevision,
  validateCandidateSet,
  type CandidateRevision,
} from "@societas/agent-contracts";
import { reject } from "./errors.js";
import type {
  AppendCandidateRevisionInput,
  CandidateRevisionDraft,
  CreateCandidateSetInput,
  ShareCandidateSetInput,
  TransitionCandidateSetInput,
} from "./types.js";

type RecordValue = Record<string, unknown>;

function asObject(value: unknown, what: string): RecordValue {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    reject("invalid_input", `${what} must be an object`);
  }
  return value as RecordValue;
}

function assertExactKeys(
  value: RecordValue,
  allowed: readonly string[],
  what: string,
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      reject("forbidden_field", `${what} contains a forbidden field`, {
        field: key,
      });
    }
  }
  for (const key of allowed) {
    if (!(key in value)) {
      reject("invalid_input", `${what}.${key} is required`, { field: key });
    }
  }
}

function requireString(value: RecordValue, field: string, what: string): string {
  const candidate = value[field];
  if (typeof candidate !== "string" || candidate.length === 0) {
    reject("invalid_input", `${what}.${field} must be a non-empty string`, {
      field,
    });
  }
  return candidate;
}

export function parseCreateCandidateSetInput(input: unknown): CreateCandidateSetInput {
  const value = asObject(input, "CreateCandidateSetInput");
  assertExactKeys(
    value,
    [
      "id",
      "taskId",
      "creatorActorId",
      "baseSnapshotId",
      "baseBoardSequence",
      "completeness",
      "previewModeHint",
      "idempotencyKey",
      "requestHash",
    ],
    "CreateCandidateSetInput",
  );
  const parsed: CreateCandidateSetInput = {
    id: requireString(value, "id", "CreateCandidateSetInput"),
    taskId: requireString(value, "taskId", "CreateCandidateSetInput"),
    creatorActorId: requireString(value, "creatorActorId", "CreateCandidateSetInput"),
    baseSnapshotId: requireString(value, "baseSnapshotId", "CreateCandidateSetInput"),
    baseBoardSequence: value["baseBoardSequence"] as number,
    completeness: value["completeness"] as CreateCandidateSetInput["completeness"],
    previewModeHint: value["previewModeHint"] as CreateCandidateSetInput["previewModeHint"],
    idempotencyKey: requireString(value, "idempotencyKey", "CreateCandidateSetInput"),
    requestHash: requireString(value, "requestHash", "CreateCandidateSetInput"),
  };
  validateCandidateSet({
    id: parsed.id,
    taskId: parsed.taskId,
    baseSnapshotId: parsed.baseSnapshotId,
    baseBoardSequence: parsed.baseBoardSequence,
    visibility: "private",
    completeness: parsed.completeness,
    previewModeHint: parsed.previewModeHint,
    state: "draft",
    revisionIds: [],
  });
  return parsed;
}

const REVISION_DRAFT_KEYS = [
  "id",
  "proposedOperations",
  "proposedArtifactRevisions",
  "preconditions",
  "previewRefs",
  "validation",
  "provenance",
] as const;

export function parseAppendCandidateRevisionInput(
  input: unknown,
): AppendCandidateRevisionInput {
  const value = asObject(input, "AppendCandidateRevisionInput");
  assertExactKeys(
    value,
    ["candidateSetId", "actorId", "idempotencyKey", "requestHash", "revision"],
    "AppendCandidateRevisionInput",
  );
  const revision = asObject(value["revision"], "CandidateRevisionDraft");
  assertExactKeys(revision, REVISION_DRAFT_KEYS, "CandidateRevisionDraft");
  const draft = revision as unknown as CandidateRevisionDraft;
  const assembled: CandidateRevision = {
    ...draft,
    candidateSetId: "validation-candidate-set",
    revisionNumber: 1,
  };
  validateCandidateRevision(assembled);
  return {
    candidateSetId: requireString(value, "candidateSetId", "AppendCandidateRevisionInput"),
    actorId: requireString(value, "actorId", "AppendCandidateRevisionInput"),
    idempotencyKey: requireString(value, "idempotencyKey", "AppendCandidateRevisionInput"),
    requestHash: requireString(value, "requestHash", "AppendCandidateRevisionInput"),
    revision: draft,
  };
}

export function parseTransitionCandidateSetInput(
  input: unknown,
): TransitionCandidateSetInput {
  const value = asObject(input, "TransitionCandidateSetInput");
  assertExactKeys(
    value,
    ["candidateSetId", "actorId", "targetState"],
    "TransitionCandidateSetInput",
  );
  const targetState = value["targetState"];
  if (
    targetState !== "ready" &&
    targetState !== "applied" &&
    targetState !== "discarded" &&
    targetState !== "expired"
  ) {
    reject("invalid_input", "TransitionCandidateSetInput.targetState is invalid");
  }
  return {
    candidateSetId: requireString(value, "candidateSetId", "TransitionCandidateSetInput"),
    actorId: requireString(value, "actorId", "TransitionCandidateSetInput"),
    targetState,
  };
}

export function parseShareCandidateSetInput(input: unknown): ShareCandidateSetInput {
  const value = asObject(input, "ShareCandidateSetInput");
  assertExactKeys(value, ["candidateSetId", "actorId"], "ShareCandidateSetInput");
  return {
    candidateSetId: requireString(value, "candidateSetId", "ShareCandidateSetInput"),
    actorId: requireString(value, "actorId", "ShareCandidateSetInput"),
  };
}
