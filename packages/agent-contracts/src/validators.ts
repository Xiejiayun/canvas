// Closed runtime validators for the agent contracts. Every validator treats its
// input as untrusted JSON: it asserts the exact set of allowed keys (no smuggled
// extras), required fields present and well-typed, enums restricted to their
// declared values, and the two hard invariants (candidate carries only proposals,
// candidate set pins the base it was computed against). On any violation it throws
// a structured ContractRejected — it never silently coerces or passes.

import type {
  AgentTask,
  AgentAttempt,
  CandidateSet,
  CandidateRevision,
  SelectionProjection,
  ProposedArtifactRevision,
  Provenance,
  ValidationResult,
} from "./types.js";
import { reject } from "./errors.js";

type Rec = Record<string, unknown>;

function asObject(value: unknown, what: string): Rec {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    reject("invalid_contract_shape", `${what} must be an object`);
  }
  return value as Rec;
}

// Reject any key not in the allowlist: contracts are closed, so a client cannot
// smuggle unknown fields past validation and into stored state.
function assertNoExtraKeys(
  obj: Rec,
  allowed: readonly string[],
  what: string,
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) {
      reject("forbidden_field", `${what} has key not in contract`, {
        what,
        field: key,
      });
    }
  }
}

function requireString(obj: Rec, field: string, what: string): string {
  const v = obj[field];
  if (typeof v !== "string" || v === "") {
    reject("missing_required_field", `${what}.${field} must be a non-empty string`);
  }
  return v as string;
}

function optionalString(obj: Rec, field: string, what: string): void {
  const v = obj[field];
  if (v !== undefined && (typeof v !== "string" || v === "")) {
    reject("invalid_field_value", `${what}.${field} must be a non-empty string when present`);
  }
}

// Strict ISO-8601 date-time: reject strings that are non-empty but not real
// timestamps (e.g. "not-a-date"), so a malformed createdAt cannot enter canonical
// state. Requires the full date-time form and a parseable instant.
const ISO_DATE_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function requireIsoDateTime(obj: Rec, field: string, what: string): void {
  const v = obj[field];
  if (typeof v !== "string" || !ISO_DATE_TIME.test(v) || !Number.isFinite(Date.parse(v))) {
    reject("invalid_field_value", `${what}.${field} must be an ISO-8601 date-time`);
  }
}

function optionalIsoDateTime(obj: Rec, field: string, what: string): void {
  const v = obj[field];
  if (v === undefined) return;
  if (typeof v !== "string" || !ISO_DATE_TIME.test(v) || !Number.isFinite(Date.parse(v))) {
    reject("invalid_field_value", `${what}.${field} must be an ISO-8601 date-time when present`);
  }
}

function requireEnum<T extends string>(
  obj: Rec,
  field: string,
  allowed: readonly T[],
  what: string,
): T {
  const v = obj[field];
  if (typeof v !== "string" || !allowed.includes(v as T)) {
    reject("unsupported_enum_value", `${what}.${field} is not an allowed value`, {
      field,
      value: v,
      allowed,
    });
  }
  return v as T;
}

function requireSafeInteger(
  obj: Rec,
  field: string,
  what: string,
  minimum: number,
): number {
  const v = obj[field];
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < minimum) {
    reject("invalid_field_value", `${what}.${field} must be a safe integer >= ${minimum}`);
  }
  return v as number;
}

function requireStringArray(obj: Rec, field: string, what: string): void {
  const v = obj[field];
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string" || x === "")) {
    reject("invalid_field_value", `${what}.${field} must be an array of non-empty strings`);
  }
}

function requireArray(obj: Rec, field: string, what: string): unknown[] {
  const v = obj[field];
  if (!Array.isArray(v)) {
    reject("invalid_field_value", `${what}.${field} must be an array`);
  }
  return v as unknown[];
}

// MVP-0 canonical operation-type allowlist (board-schema §7 BoardOperation union).
// Kept as a local contract constant rather than importing the reducer's set, so
// agent-contracts depends only on board-schema. Apply re-checks the same allowlist
// canonically; here it stops a candidate from proposing an off-menu op type.
const MVP0_OPERATION_TYPES: ReadonlySet<string> = new Set([
  "createElement",
  "updateElementFields",
  "deleteElements",
  "transformElements",
  "reparentElements",
  "reorderChildren",
  "replaceArtifactRevision",
  "setBoardContext",
]);

// MVP-0 pins every proposed/allowed operation to schemaVersion 1.
const MVP0_OPERATION_SCHEMA_VERSION = 1;

function assertUniqueStrings(values: readonly string[], field: string, what: string): void {
  if (new Set(values).size !== values.length) {
    reject("invalid_field_value", `${what}.${field} must not contain duplicates`);
  }
}

// Boundary check for a proposed operation's OperationBase (board-schema §7):
// every proposed op must carry a well-formed operationId, an allowlisted MVP-0
// type, and schemaVersion pinned to 1. Full payload validation is re-run
// canonically by the reducer at apply; here we stop base-less or off-menu ops
// from being smuggled into a candidate.
function requireOperationBase(op: unknown, what: string, index: number): void {
  if (typeof op !== "object" || op === null || Array.isArray(op)) {
    reject("invalid_field_value", `${what}.proposedOperations[${index}] must be an object`);
  }
  const o = op as Rec;
  if (typeof o["operationId"] !== "string" || o["operationId"] === "") {
    reject("missing_required_field", `${what}.proposedOperations[${index}].operationId must be a non-empty string`);
  }
  if (typeof o["type"] !== "string" || !MVP0_OPERATION_TYPES.has(o["type"])) {
    reject("unsupported_enum_value", `${what}.proposedOperations[${index}].type is not an allowed MVP-0 operation type`, {
      value: o["type"],
    });
  }
  if (o["schemaVersion"] !== MVP0_OPERATION_SCHEMA_VERSION) {
    reject("invalid_field_value", `${what}.proposedOperations[${index}].schemaVersion must be ${MVP0_OPERATION_SCHEMA_VERSION}`);
  }
}

const PRECONDITION_KEYS = [
  "entityType",
  "entityId",
  "expectedRevision",
  "expectedRevisionId",
  "expectedContentHash",
] as const;

const PRECONDITION_ENTITY_TYPES = [
  "element",
  "artifact",
  "context",
  "designSystem",
  "board",
] as const;

// Preconditions are server-owned but arrive as untrusted JSON with a candidate,
// so each item is closed-validated: entityType/entityId required; element/board
// pin a numeric expectedRevision (and only that); artifact/context/designSystem
// pin at least one of expectedRevisionId/expectedContentHash. Arbitrary keys are
// rejected so a candidate cannot smuggle a bogus precondition past apply.
function requirePrecondition(pc: unknown, what: string, index: number): void {
  const label = `${what}.preconditions[${index}]`;
  if (typeof pc !== "object" || pc === null || Array.isArray(pc)) {
    reject("invalid_field_value", `${label} must be an object`);
  }
  const o = pc as Rec;
  for (const key of Object.keys(o)) {
    if (!PRECONDITION_KEYS.includes(key as (typeof PRECONDITION_KEYS)[number])) {
      reject("forbidden_field", `${label} has key not in contract`, { field: key });
    }
  }
  const entityType = requireEnum(o, "entityType", PRECONDITION_ENTITY_TYPES, label);
  requireString(o, "entityId", label);
  const hasRevision = o["expectedRevision"] !== undefined;
  const hasRevisionId = o["expectedRevisionId"] !== undefined;
  const hasContentHash = o["expectedContentHash"] !== undefined;
  if (entityType === "element" || entityType === "board") {
    if (
      typeof o["expectedRevision"] !== "number" ||
      !Number.isSafeInteger(o["expectedRevision"]) ||
      (o["expectedRevision"] as number) < 0
    ) {
      reject("invalid_field_value", `${label}.expectedRevision must be a safe integer >= 0 for ${entityType}`);
    }
    if (hasRevisionId || hasContentHash) {
      reject("forbidden_field", `${label} must pin only expectedRevision for ${entityType}`);
    }
  } else {
    if (hasRevision) {
      reject("forbidden_field", `${label}.expectedRevision is not valid for ${entityType}`);
    }
    if (!hasRevisionId && !hasContentHash) {
      reject("missing_required_field", `${label} must pin expectedRevisionId or expectedContentHash for ${entityType}`);
    }
    if (hasRevisionId && (typeof o["expectedRevisionId"] !== "string" || o["expectedRevisionId"] === "")) {
      reject("invalid_field_value", `${label}.expectedRevisionId must be a non-empty string when present`);
    }
    if (hasContentHash && (typeof o["expectedContentHash"] !== "string" || o["expectedContentHash"] === "")) {
      reject("invalid_field_value", `${label}.expectedContentHash must be a non-empty string when present`);
    }
  }
}

function requirePlainObject(obj: Rec, field: string, what: string): void {
  const v = obj[field];
  if (typeof v !== "object" || v === null || Array.isArray(v)) {
    reject("invalid_field_value", `${what}.${field} must be an object`);
  }
}

const SELECTION_KEYS = [
  "selectedElementIds",
  "selectedArtifactRevisionId",
  "selectedPageId",
  "selectedSemanticObjectIds",
  "pinnedContextRevisionId",
  "pinnedDesignSystemRevisionId",
  "allowedOperationTypes",
] as const;

export function validateSelectionProjection(
  input: unknown,
): asserts input is SelectionProjection {
  const obj = asObject(input, "SelectionProjection");
  assertNoExtraKeys(obj, SELECTION_KEYS, "SelectionProjection");
  requireStringArray(obj, "selectedElementIds", "SelectionProjection");
  assertUniqueStrings(obj["selectedElementIds"] as string[], "selectedElementIds", "SelectionProjection");
  optionalString(obj, "selectedArtifactRevisionId", "SelectionProjection");
  optionalString(obj, "selectedPageId", "SelectionProjection");
  if (obj["selectedSemanticObjectIds"] !== undefined) {
    requireStringArray(obj, "selectedSemanticObjectIds", "SelectionProjection");
    assertUniqueStrings(
      obj["selectedSemanticObjectIds"] as string[],
      "selectedSemanticObjectIds",
      "SelectionProjection",
    );
  }
  requireString(obj, "pinnedContextRevisionId", "SelectionProjection");
  optionalString(obj, "pinnedDesignSystemRevisionId", "SelectionProjection");
  requireStringArray(obj, "allowedOperationTypes", "SelectionProjection");
  const allowed = obj["allowedOperationTypes"] as string[];
  assertUniqueStrings(allowed, "allowedOperationTypes", "SelectionProjection");
  for (const t of allowed) {
    if (!MVP0_OPERATION_TYPES.has(t)) {
      reject("unsupported_enum_value", "SelectionProjection.allowedOperationTypes contains a non-MVP-0 operation type", {
        value: t,
      });
    }
  }
}

const PROVENANCE_KEYS = [
  "source",
  "taskId",
  "attemptId",
  "providerId",
  "modelOrAgentId",
] as const;

export function validateProvenance(input: unknown): asserts input is Provenance {
  const obj = asObject(input, "Provenance");
  assertNoExtraKeys(obj, PROVENANCE_KEYS, "Provenance");
  const source = requireEnum(obj, "source", ["agent-apply", "human", "system"], "Provenance");
  // agent-apply must be fully attributable: the four lineage fields are required
  // and non-empty. human/system origins keep them optional.
  if (source === "agent-apply") {
    requireString(obj, "taskId", "Provenance");
    requireString(obj, "attemptId", "Provenance");
    requireString(obj, "providerId", "Provenance");
    requireString(obj, "modelOrAgentId", "Provenance");
  } else {
    optionalString(obj, "taskId", "Provenance");
    optionalString(obj, "attemptId", "Provenance");
    optionalString(obj, "providerId", "Provenance");
    optionalString(obj, "modelOrAgentId", "Provenance");
  }
}

const VALIDATION_RESULT_KEYS = ["status", "messages"] as const;

export function validateValidationResult(
  input: unknown,
): asserts input is ValidationResult {
  const obj = asObject(input, "ValidationResult");
  assertNoExtraKeys(obj, VALIDATION_RESULT_KEYS, "ValidationResult");
  requireEnum(obj, "status", ["valid", "invalid", "needs_rebase"], "ValidationResult");
  requireStringArray(obj, "messages", "ValidationResult");
}

const PROPOSED_ARTIFACT_KEYS = [
  "proposedRevisionId",
  "artifactId",
  "baseArtifactRevisionId",
  "recipeKind",
  "contentHash",
] as const;

export function validateProposedArtifactRevision(
  input: unknown,
): asserts input is ProposedArtifactRevision {
  const obj = asObject(input, "ProposedArtifactRevision");
  assertNoExtraKeys(obj, PROPOSED_ARTIFACT_KEYS, "ProposedArtifactRevision");
  requireString(obj, "proposedRevisionId", "ProposedArtifactRevision");
  requireString(obj, "artifactId", "ProposedArtifactRevision");
  optionalString(obj, "baseArtifactRevisionId", "ProposedArtifactRevision");
  requireString(obj, "recipeKind", "ProposedArtifactRevision");
  requireString(obj, "contentHash", "ProposedArtifactRevision");
}

const AGENT_TASK_KEYS = [
  "id",
  "projectId",
  "boardId",
  "actorId",
  "requestedByActorId",
  "capability",
  "structuredIntent",
  "rawPromptRef",
  "selectionProjection",
  "contextRevisionId",
  "designSystemRevisionId",
  "baseBoardRevision",
  "visibility",
  "status",
  "createdAt",
] as const;

const AGENT_TASK_STATUS = [
  "created",
  "planning",
  "queued",
  "running",
  "ready",
  "ready_with_partial_candidates",
  "failed",
  "timed_out",
  "cancelled",
] as const;

export function validateAgentTask(input: unknown): asserts input is AgentTask {
  const obj = asObject(input, "AgentTask");
  assertNoExtraKeys(obj, AGENT_TASK_KEYS, "AgentTask");
  requireString(obj, "id", "AgentTask");
  requireString(obj, "projectId", "AgentTask");
  requireString(obj, "boardId", "AgentTask");
  requireString(obj, "actorId", "AgentTask");
  optionalString(obj, "requestedByActorId", "AgentTask");
  requireString(obj, "capability", "AgentTask");
  requirePlainObject(obj, "structuredIntent", "AgentTask");
  optionalString(obj, "rawPromptRef", "AgentTask");
  validateSelectionProjection(obj["selectionProjection"]);
  requireString(obj, "contextRevisionId", "AgentTask");
  optionalString(obj, "designSystemRevisionId", "AgentTask");
  requireSafeInteger(obj, "baseBoardRevision", "AgentTask", 0);
  requireEnum(obj, "visibility", ["private", "shared"], "AgentTask");
  requireEnum(obj, "status", AGENT_TASK_STATUS, "AgentTask");
  requireIsoDateTime(obj, "createdAt", "AgentTask");
}

const AGENT_ATTEMPT_KEYS = [
  "id",
  "taskId",
  "attemptNumber",
  "providerId",
  "modelOrAgentId",
  "capabilityContractVersion",
  "status",
  "inputProjectionHash",
  "outputManifestHash",
  "startedAt",
  "finishedAt",
] as const;

const AGENT_ATTEMPT_STATUS = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "timed_out",
  "cancelled",
] as const;

export function validateAgentAttempt(
  input: unknown,
): asserts input is AgentAttempt {
  const obj = asObject(input, "AgentAttempt");
  assertNoExtraKeys(obj, AGENT_ATTEMPT_KEYS, "AgentAttempt");
  requireString(obj, "id", "AgentAttempt");
  requireString(obj, "taskId", "AgentAttempt");
  requireSafeInteger(obj, "attemptNumber", "AgentAttempt", 1);
  requireString(obj, "providerId", "AgentAttempt");
  requireString(obj, "modelOrAgentId", "AgentAttempt");
  requireString(obj, "capabilityContractVersion", "AgentAttempt");
  const status = requireEnum(obj, "status", AGENT_ATTEMPT_STATUS, "AgentAttempt");
  requireString(obj, "inputProjectionHash", "AgentAttempt");
  optionalString(obj, "outputManifestHash", "AgentAttempt");
  optionalIsoDateTime(obj, "startedAt", "AgentAttempt");
  optionalIsoDateTime(obj, "finishedAt", "AgentAttempt");
  const startedAt = obj["startedAt"] as string | undefined;
  const finishedAt = obj["finishedAt"] as string | undefined;
  // Temporal + lifecycle coherence: a finished attempt cannot predate its start;
  // terminal states must record when they ended; a running attempt must record
  // when it began.
  if (
    startedAt !== undefined &&
    finishedAt !== undefined &&
    Date.parse(finishedAt) < Date.parse(startedAt)
  ) {
    reject("invalid_field_value", "AgentAttempt.finishedAt must not be earlier than startedAt");
  }
  const terminal = status === "succeeded" || status === "failed" || status === "timed_out" || status === "cancelled";
  if (terminal && finishedAt === undefined) {
    reject("missing_required_field", `AgentAttempt with terminal status ${status} must have finishedAt`);
  }
  if (status === "running" && startedAt === undefined) {
    reject("missing_required_field", "AgentAttempt with status running must have startedAt");
  }
}

const CANDIDATE_REVISION_KEYS = [
  "id",
  "candidateSetId",
  "revisionNumber",
  "parentRevisionId",
  "proposedOperations",
  "proposedArtifactRevisions",
  "preconditions",
  "previewRefs",
  "validation",
  "provenance",
] as const;

// A CandidateRevision is a proposal, not a transaction: it carries only PROPOSED
// operations/artifact revisions plus server-owned preconditions. It has no actor
// acceptance context, no boardSequence, and cannot be reduced directly — that is
// the structural expression of "an Agent has no canonical write authority". The
// preconditions array must exist (server-generated); apply re-checks it.
export function validateCandidateRevision(
  input: unknown,
): asserts input is CandidateRevision {
  const obj = asObject(input, "CandidateRevision");
  assertNoExtraKeys(obj, CANDIDATE_REVISION_KEYS, "CandidateRevision");
  const id = requireString(obj, "id", "CandidateRevision");
  requireString(obj, "candidateSetId", "CandidateRevision");
  const revisionNumber = requireSafeInteger(
    obj,
    "revisionNumber",
    "CandidateRevision",
    1,
  );
  optionalString(obj, "parentRevisionId", "CandidateRevision");
  // Immutable revision chain: revision 1 is the initial revision (no parent);
  // any later revision must reference a non-empty parent. Branch targets are not
  // resolved here (existence is the server's job) — this only closes the
  // initial/successor lineage so a dangling chain cannot enter a candidate.
  const parentRevisionId = obj["parentRevisionId"];
  if (revisionNumber === 1 && parentRevisionId !== undefined) {
    reject("invalid_field_value", "CandidateRevision revision 1 must not have a parentRevisionId");
  }
  if (revisionNumber > 1 && parentRevisionId === undefined) {
    reject("missing_required_field", "CandidateRevision revision >1 must have a parentRevisionId");
  }
  if (parentRevisionId === id) {
    reject("invalid_field_value", "CandidateRevision cannot parent itself");
  }
  // proposedOperations shape is owned by the board-schema/operations contracts;
  // here we assert each entry carries a well-formed OperationBase (operationId /
  // type / schemaVersion). Full payload + type-allowlist validation is re-run
  // canonically by the reducer at apply — this only blocks a base-less op from
  // being smuggled into a candidate.
  const ops = requireArray(obj, "proposedOperations", "CandidateRevision");
  ops.forEach((op, i) => requireOperationBase(op, "CandidateRevision", i));
  const artifacts = requireArray(
    obj,
    "proposedArtifactRevisions",
    "CandidateRevision",
  );
  for (const a of artifacts) validateProposedArtifactRevision(a);
  const preconditions = requireArray(obj, "preconditions", "CandidateRevision");
  preconditions.forEach((pc, i) => requirePrecondition(pc, "CandidateRevision", i));
  requireStringArray(obj, "previewRefs", "CandidateRevision");
  validateValidationResult(obj["validation"]);
  validateProvenance(obj["provenance"]);
}

const CANDIDATE_SET_KEYS = [
  "id",
  "taskId",
  "baseSnapshotId",
  "baseBoardSequence",
  "visibility",
  "completeness",
  "previewModeHint",
  "state",
  "revisionIds",
] as const;

const CANDIDATE_SET_STATE = [
  "draft",
  "ready",
  "discarded",
  "applied",
  "expired",
] as const;

// A CandidateSet must pin the base it was computed against: baseSnapshotId +
// baseBoardSequence. Without both, apply could not re-check preconditions against
// the current board, so a set missing either is rejected as missing_base_reference.
export function validateCandidateSet(
  input: unknown,
): asserts input is CandidateSet {
  const obj = asObject(input, "CandidateSet");
  assertNoExtraKeys(obj, CANDIDATE_SET_KEYS, "CandidateSet");
  requireString(obj, "id", "CandidateSet");
  requireString(obj, "taskId", "CandidateSet");
  if (typeof obj["baseSnapshotId"] !== "string" || obj["baseSnapshotId"] === "") {
    reject("missing_base_reference", "CandidateSet.baseSnapshotId is required");
  }
  if (
    typeof obj["baseBoardSequence"] !== "number" ||
    !Number.isSafeInteger(obj["baseBoardSequence"]) ||
    (obj["baseBoardSequence"] as number) < 0
  ) {
    reject(
      "missing_base_reference",
      "CandidateSet.baseBoardSequence must be a safe integer >= 0",
    );
  }
  requireEnum(obj, "visibility", ["private", "shared"], "CandidateSet");
  requireEnum(obj, "completeness", ["complete", "partial"], "CandidateSet");
  requireEnum(
    obj,
    "previewModeHint",
    ["overlay", "preview-branch"],
    "CandidateSet",
  );
  const state = requireEnum(obj, "state", CANDIDATE_SET_STATE, "CandidateSet");
  requireStringArray(obj, "revisionIds", "CandidateSet");
  const revisionIds = obj["revisionIds"] as string[];
  if (new Set(revisionIds).size !== revisionIds.length) {
    reject("invalid_field_value", "CandidateSet.revisionIds must not contain duplicates");
  }
  // A set that has reached ready/applied must reference at least one revision —
  // otherwise there is nothing to preview or apply.
  if ((state === "ready" || state === "applied") && revisionIds.length === 0) {
    reject(
      "invalid_field_value",
      `CandidateSet.revisionIds must be non-empty when state is ${state}`,
    );
  }
}
