import { createHash } from "node:crypto";
import { validateBlobScope, type BlobCapability } from "@societas/blob-store-contracts";
import { validateCodeProjectRevision } from "@societas/code-project-contracts";
import { validateSolutionBranchHead } from "@societas/solution-branch-contracts";
import { ChangeSetValidationError, type ChangeSetValidationCode } from "./errors.js";
import type {
  AppendCandidateRevisionInput,
  ApplySealedChangeSetInput,
  ArtifactRevisionWrite,
  CandidateRevision,
  ChangeSetCapability,
  ChangeSetDelta,
  CreateDraftChangeSetInput,
  SealCandidateRevisionInput,
  TrustedChangeSetAccessContext,
} from "./contracts.js";

type Rec = Record<string, unknown>;
const HASH = /^sha256:[a-f0-9]{64}$/;
const BLOB_CAPABILITIES = new Set<BlobCapability>(["read", "write", "retain", "gc"]);
const CHANGE_SET_CAPABILITIES = new Set<ChangeSetCapability>(["draft:create", "draft:read", "draft:edit", "draft:seal", "changeset:apply"]);

function fail(code: ChangeSetValidationCode, path: string, message: string): never {
  throw new ChangeSetValidationError(code, path, message);
}

function object(value: unknown, path: string): Rec {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail("invalid_type", path, "must be an object");
  return value as Rec;
}

function closed(value: Rec, keys: readonly string[], path: string): void {
  const allowed = new Set(keys);
  for (const key of Object.keys(value)) if (!allowed.has(key)) fail("unexpected_field", `${path}.${key}`, "is not allowed");
}

function requiredString(value: Rec, key: string, path: string): string {
  const field = value[key];
  if (field === undefined) fail("missing_field", `${path}.${key}`, "is required");
  if (typeof field !== "string" || field.length === 0) fail("invalid_type", `${path}.${key}`, "must be a non-empty string");
  return field;
}

function digest(value: Rec, key: string, path: string): string {
  const field = requiredString(value, key, path);
  if (!HASH.test(field)) fail("invalid_value", `${path}.${key}`, "must be a canonical sha256 digest");
  return field;
}

function uniqueStrings(value: Rec, key: string, path: string): string[] {
  const field = value[key];
  if (!Array.isArray(field) || field.some((item) => typeof item !== "string" || item.length === 0) || new Set(field).size !== field.length) {
    fail("invalid_value", `${path}.${key}`, "must be unique non-empty strings");
  }
  return field;
}

function validateAccess(value: unknown, capability: ChangeSetCapability): TrustedChangeSetAccessContext {
  const access = object(value, "$.access");
  closed(access, ["actorId", "projectId", "capabilities", "changeSetCapabilities"], "$.access");
  const capabilities = uniqueStrings(access, "capabilities", "$.access");
  const changeSetCapabilities = uniqueStrings(access, "changeSetCapabilities", "$.access");
  capabilities.forEach((item, index) => { if (!BLOB_CAPABILITIES.has(item as BlobCapability)) fail("invalid_value", `$.access.capabilities[${index}]`, "is unsupported"); });
  changeSetCapabilities.forEach((item, index) => { if (!CHANGE_SET_CAPABILITIES.has(item as ChangeSetCapability)) fail("invalid_value", `$.access.changeSetCapabilities[${index}]`, "is unsupported"); });
  if (!changeSetCapabilities.includes(capability)) fail("capability_missing", "$.access.changeSetCapabilities", `requires ${capability}`);
  return {
    actorId: requiredString(access, "actorId", "$.access"),
    projectId: requiredString(access, "projectId", "$.access"),
    capabilities: capabilities as BlobCapability[],
    changeSetCapabilities: changeSetCapabilities as ChangeSetCapability[],
  };
}

function validateArtifactWrite(value: unknown, path: string): ArtifactRevisionWrite {
  const write = object(value, path);
  const kind = requiredString(write, "kind", path);
  if (kind === "code_project") {
    closed(write, ["kind", "revision"], path);
    validateCodeProjectRevision(write.revision);
    return write as unknown as ArtifactRevisionWrite;
  }
  const common = ["kind", "revisionId", "parentRevisionId", "contentHash"];
  if (kind === "prototype") {
    closed(write, [...common, "artifactId", "document"], path);
    requiredString(write, "artifactId", path);
    object(write.document, `${path}.document`);
  } else if (kind === "design_system") {
    closed(write, [...common, "artifactId", "tokens"], path);
    requiredString(write, "artifactId", path);
    object(write.tokens, `${path}.tokens`);
  } else if (kind === "requirement_set") {
    closed(write, [...common, "artifactId", "requirements"], path);
    requiredString(write, "artifactId", path);
    if (!Array.isArray(write.requirements)) fail("invalid_type", `${path}.requirements`, "must be an array");
    write.requirements.forEach((item, index) => {
      const requirement = object(item, `${path}.requirements[${index}]`);
      closed(requirement, ["id", "text"], `${path}.requirements[${index}]`);
      requiredString(requirement, "id", `${path}.requirements[${index}]`);
      requiredString(requirement, "text", `${path}.requirements[${index}]`);
    });
  } else {
    fail("invalid_value", `${path}.kind`, "is unsupported");
  }
  requiredString(write, "revisionId", path);
  if (write.parentRevisionId !== undefined) requiredString(write, "parentRevisionId", path);
  digest(write, "contentHash", path);
  return write as unknown as ArtifactRevisionWrite;
}

export function validateChangeSetDelta(value: unknown): asserts value is ChangeSetDelta {
  const delta = object(value, "$" );
  closed(delta, ["schemaVersion", "readSet", "writeSet", "selectedEntities", "requirementRefs", "artifactRevisions", "sourceBlobs", "fileOperations", "declaredWrites", "actualWrites", "allowedSideEffects", "evidenceGates", "placementTransaction", "approvalRefs", "evidenceReceiptRefs", "risk", "knownLimitations", "explanation", "recoveryPath"], "$" );
  if (delta.schemaVersion !== 1) fail("invalid_value", "$.schemaVersion", "must be 1");
  const objectArray = (key: string, keys: readonly string[], unique: (item: Rec) => string) => {
    const field = delta[key];
    if (!Array.isArray(field)) fail("missing_field", `$.${key}`, "must be an array");
    const seen = new Set<string>();
    field.forEach((item, index) => {
      const record = object(item, `$.${key}[${index}]`);
      closed(record, keys, `$.${key}[${index}]`);
      const identity = unique(record);
      if (seen.has(identity)) fail("invalid_value", `$.${key}[${index}]`, "must be unique");
      seen.add(identity);
    });
    return field as Rec[];
  };
  for (const key of ["readSet", "writeSet"] as const) objectArray(key, ["kind", "artifactId", "revisionId"], (item) => {
    const kind = requiredString(item, "kind", `$.${key}`);
    if (!["prototype", "code_project", "design_system", "requirement_set"].includes(kind)) fail("invalid_value", `$.${key}.kind`, "is unsupported");
    return `${kind}:${requiredString(item, "artifactId", `$.${key}`)}:${requiredString(item, "revisionId", `$.${key}`)}`;
  });
  objectArray("selectedEntities", ["entityType", "entityId"], (item) => `${requiredString(item, "entityType", "$.selectedEntities")}:${requiredString(item, "entityId", "$.selectedEntities")}`);
  objectArray("requirementRefs", ["requirementId", "revisionId"], (item) => `${requiredString(item, "requirementId", "$.requirementRefs")}:${requiredString(item, "revisionId", "$.requirementRefs")}`);
  if (!Array.isArray(delta.artifactRevisions)) fail("invalid_type", "$.artifactRevisions", "must be an array");
  delta.artifactRevisions.forEach((item, index) => validateArtifactWrite(item, `$.artifactRevisions[${index}]`));
  if (!Array.isArray(delta.sourceBlobs)) fail("invalid_type", "$.sourceBlobs", "must be an array");
  delta.sourceBlobs.forEach((item, index) => {
    const blob = object(item, `$.sourceBlobs[${index}]`);
    closed(blob, ["hash", "scope", "mediaType", "sizeBytes"], `$.sourceBlobs[${index}]`);
    digest(blob, "hash", `$.sourceBlobs[${index}]`);
    validateBlobScope(blob.scope);
    if ((blob.scope as { class: string }).class !== "source") fail("invalid_value", `$.sourceBlobs[${index}].scope.class`, "must be source");
    requiredString(blob, "mediaType", `$.sourceBlobs[${index}]`);
    if (!Number.isSafeInteger(blob.sizeBytes) || Number(blob.sizeBytes) < 0) fail("invalid_value", `$.sourceBlobs[${index}].sizeBytes`, "must be a non-negative safe integer");
  });
  objectArray("fileOperations", ["path", "operation", "expectedHash", "resultHash"], (item) => {
    const path = requiredString(item, "path", "$.fileOperations");
    const operation = requiredString(item, "operation", "$.fileOperations");
    if (!["create", "update", "delete"].includes(operation)) fail("invalid_value", "$.fileOperations.operation", "is unsupported");
    if (item.expectedHash !== undefined) digest(item, "expectedHash", "$.fileOperations");
    if (item.resultHash !== undefined) digest(item, "resultHash", "$.fileOperations");
    if (operation === "create" && item.resultHash === undefined) fail("missing_field", "$.fileOperations.resultHash", "create requires a result hash");
    if (operation === "update" && (item.expectedHash === undefined || item.resultHash === undefined)) fail("missing_field", "$.fileOperations", "update requires expected and result hashes");
    if (operation === "delete" && item.expectedHash === undefined) fail("missing_field", "$.fileOperations.expectedHash", "delete requires an expected hash");
    return path;
  });
  const effectIdentity = (item: Rec, path: string) => {
    const kind = requiredString(item, "kind", path);
    if (!["artifact", "placement", "blob", "outbox"].includes(kind)) fail("invalid_value", `${path}.kind`, "is unsupported");
    return `${kind}:${requiredString(item, "targetId", path)}`;
  };
  const declared = new Set(objectArray("declaredWrites", ["kind", "targetId"], (item) => effectIdentity(item, "$.declaredWrites")).map((item) => effectIdentity(item, "$.declaredWrites")));
  const allowed = new Set(objectArray("allowedSideEffects", ["kind", "targetId"], (item) => effectIdentity(item, "$.allowedSideEffects")).map((item) => effectIdentity(item, "$.allowedSideEffects")));
  objectArray("actualWrites", ["kind", "targetId"], (item) => effectIdentity(item, "$.actualWrites")).forEach((item) => {
    const identity = effectIdentity(item, "$.actualWrites");
    if (!declared.has(identity) && !allowed.has(identity)) fail("invalid_value", "$.actualWrites", "contains an unexpected write");
  });
  objectArray("evidenceGates", ["domain", "hard", "status", "receiptId"], (item) => {
    const domain = requiredString(item, "domain", "$.evidenceGates");
    if (!["build", "test", "runtime", "responsive", "accessibility", "security", "visual", "acceptance"].includes(domain)) fail("invalid_value", "$.evidenceGates.domain", "is unsupported");
    if (typeof item.hard !== "boolean") fail("invalid_type", "$.evidenceGates.hard", "must be boolean");
    const status = requiredString(item, "status", "$.evidenceGates");
    if (!["passed", "failed", "not_run"].includes(status)) fail("invalid_value", "$.evidenceGates.status", "is unsupported");
    if (item.receiptId !== undefined) requiredString(item, "receiptId", "$.evidenceGates");
    if (item.hard && (status !== "passed" || item.receiptId === undefined)) fail("invalid_value", "$.evidenceGates", "hard gates require a passed receipt");
    return domain;
  });
  if (delta.placementTransaction !== undefined) {
    const placement = object(delta.placementTransaction, "$.placementTransaction");
    closed(placement, ["transactionId", "boardId", "operationsHash", "payload"], "$.placementTransaction");
    requiredString(placement, "transactionId", "$.placementTransaction");
    requiredString(placement, "boardId", "$.placementTransaction");
    digest(placement, "operationsHash", "$.placementTransaction");
    object(placement.payload, "$.placementTransaction.payload");
  }
  objectArray("approvalRefs", ["approvalId", "requiredRole", "scope", "conditionsHash"], (item) => {
    const role = requiredString(item, "requiredRole", "$.approvalRefs");
    const scope = requiredString(item, "scope", "$.approvalRefs");
    if (!["owner", "reviewer", "admin"].includes(role) || !["candidate", "project"].includes(scope)) fail("invalid_value", "$.approvalRefs", "contains unsupported authority");
    digest(item, "conditionsHash", "$.approvalRefs");
    return requiredString(item, "approvalId", "$.approvalRefs");
  });
  objectArray("evidenceReceiptRefs", ["receiptId", "domain", "hard"], (item) => {
    const domain = requiredString(item, "domain", "$.evidenceReceiptRefs");
    if (!["build", "test", "runtime", "responsive", "accessibility", "security", "visual", "acceptance"].includes(domain)) fail("invalid_value", "$.evidenceReceiptRefs.domain", "is unsupported");
    if (typeof item.hard !== "boolean") fail("invalid_type", "$.evidenceReceiptRefs.hard", "must be boolean");
    return requiredString(item, "receiptId", "$.evidenceReceiptRefs");
  });
  const risk = requiredString(delta, "risk", "$" );
  if (!["low", "medium", "high"].includes(risk)) fail("invalid_value", "$.risk", "is unsupported");
  uniqueStrings(delta, "knownLimitations", "$" );
  requiredString(delta, "explanation", "$" );
  requiredString(delta, "recoveryPath", "$" );
}

export function validateDraftReadAccess(value: unknown): TrustedChangeSetAccessContext {
  return validateAccess(value, "draft:read");
}

export function validateCreateDraftChangeSetInput(value: unknown): asserts value is CreateDraftChangeSetInput {
  const input = object(value, "$" );
  closed(input, ["access", "draftChangeSetId", "branchId", "intentRevisionId"], "$" );
  validateAccess(input.access, "draft:create");
  requiredString(input, "draftChangeSetId", "$" );
  requiredString(input, "branchId", "$" );
  requiredString(input, "intentRevisionId", "$" );
}

export function validateAppendCandidateRevisionInput(value: unknown): asserts value is AppendCandidateRevisionInput {
  const input = object(value, "$" );
  closed(input, ["access", "draftChangeSetId", "candidateRevisionId", "delta", "policyHash", "evidenceDigest"], "$" );
  validateAccess(input.access, "draft:edit");
  requiredString(input, "draftChangeSetId", "$" );
  requiredString(input, "candidateRevisionId", "$" );
  validateChangeSetDelta(input.delta);
  digest(input, "policyHash", "$" );
  digest(input, "evidenceDigest", "$" );
}

export function validateSealCandidateRevisionInput(value: unknown): asserts value is SealCandidateRevisionInput {
  const input = object(value, "$" );
  closed(input, ["access", "draftChangeSetId", "candidateRevisionId"], "$" );
  validateAccess(input.access, "draft:seal");
  requiredString(input, "draftChangeSetId", "$" );
  requiredString(input, "candidateRevisionId", "$" );
}

export function validateApplySealedChangeSetInput(value: unknown): asserts value is ApplySealedChangeSetInput {
  const input = object(value, "$" );
  closed(input, ["access", "idempotencyKey", "requestHash", "draftChangeSetId", "candidateRevisionId", "nextHead", "outboxEventId"], "$" );
  const access = validateAccess(input.access, "changeset:apply");
  if (!access.capabilities.includes("read")) fail("capability_missing", "$.access.capabilities", "requires read");
  if (!access.capabilities.includes("retain")) fail("capability_missing", "$.access.capabilities", "requires retain");
  requiredString(input, "idempotencyKey", "$" );
  digest(input, "requestHash", "$" );
  requiredString(input, "draftChangeSetId", "$" );
  requiredString(input, "candidateRevisionId", "$" );
  const nextHead = object(input.nextHead, "$.nextHead");
  closed(nextHead, ["headId", "specRevisionId", "codeRevisionId", "designSystemRevisionId", "requirementSetRevisionId"], "$.nextHead");
  for (const key of ["headId", "specRevisionId", "codeRevisionId", "designSystemRevisionId", "requirementSetRevisionId"] as const) requiredString(nextHead, key, "$.nextHead");
  requiredString(input, "outboxEventId", "$" );
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function computePayloadHash(delta: ChangeSetDelta): string {
  return `sha256:${createHash("sha256").update(canonicalJson(delta)).digest("hex")}`;
}

export function computeSealedDigest(revision: Pick<CandidateRevision, "payloadHash" | "policyHash" | "evidenceDigest">): string {
  return `sha256:${createHash("sha256").update(revision.payloadHash).update("\n").update(revision.policyHash).update("\n").update(revision.evidenceDigest).digest("hex")}`;
}
