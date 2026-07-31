import { createHash } from "node:crypto";
import { AgentLifecycleValidationError, type AgentLifecycleValidationCode } from "./errors.js";
import {
  TERMINAL_RUNTIME_ATTEMPT_STATUSES,
  type AgentPhase,
  type AgentPhaseNode,
  type AgentRun,
  type Attempt,
  type EvidenceReceipt,
  type Generation,
  type GenerationRecipe,
  type HardGateSatisfaction,
  type JsonObject,
  type JsonValue,
  type RuntimeAttemptStatus,
  type RuntimeEvent,
  type RuntimeEventProjectionOutcome,
  type ToolCapability,
} from "./contracts.js";

type Rec = Record<string, unknown>;

const HASH = /^sha256:[a-f0-9]{64}$/;

// Canonical UTC ISO-8601 date-time, matching Wave 1A: date-time with optional
// millisecond precision and a `Z` suffix only. Offsets and arbitrary fractional
// precision are rejected so timestamps are canonical and comparable.
const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;

const OUTPUT_MODES = new Set(["explore_prototype", "runnable_demo", "promote_existing_prototype"]);
const GENERATION_STATUSES = new Set(["planned", "running", "partial", "succeeded", "failed", "cancelled"]);
const RUN_STATUSES = new Set(["planned", "running", "partial", "succeeded", "failed", "cancelled"]);
const ARTIFACT_KINDS = new Set(["prototype", "code_project", "design_system", "requirement_set"]);
const PHASES = new Set<AgentPhase>(["interpret", "spec", "code", "build", "test", "render", "critique", "repair", "package"]);
const ROLES = new Set(["planner", "strategist", "specialist", "reviewer", "operator"]);
const MODEL_CAPABILITIES = new Set(["reasoning", "coding", "vision", "research", "tool_use", "structured_output", "long_context"]);
const DATA_CLASSES = new Set(["public", "project_private", "restricted"]);
const TOOL_CAPABILITIES = new Set<ToolCapability>([
  "read_context",
  "propose_spec",
  "propose_code",
  "propose_design_system",
  "run_executor_policy",
  "request_secret_binding",
]);
const RUNTIME_STATUSES = new Set<RuntimeAttemptStatus>([
  "queued",
  "preparing",
  "installing",
  "building",
  "starting",
  "ready",
  "degraded",
  "failed",
  "stopped",
  "expired",
]);
const EVIDENCE_DOMAINS = new Set(["build", "test", "runtime", "responsive", "accessibility", "security", "visual", "acceptance"]);
const EVIDENCE_RESULTS = new Set(["passed", "failed", "inconclusive"]);
const TERMINAL_STATUSES = new Set<RuntimeAttemptStatus>(TERMINAL_RUNTIME_ATTEMPT_STATUSES);

function fail(code: AgentLifecycleValidationCode, path: string, message: string): never {
  throw new AgentLifecycleValidationError(code, path, message);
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

function isoDateTime(value: Rec, key: string, path: string): string {
  const field = requiredString(value, key, path);
  if (!ISO_DATE_TIME.test(field) || !Number.isFinite(Date.parse(field))) {
    fail("invalid_value", `${path}.${key}`, "must be an ISO-8601 UTC date-time");
  }
  return field;
}

function isoDateTimeString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) fail("invalid_type", path, "must be a non-empty string");
  if (!ISO_DATE_TIME.test(value) || !Number.isFinite(Date.parse(value))) {
    fail("invalid_value", path, "must be an ISO-8601 UTC date-time");
  }
  return value;
}

/**
 * Validate that `value` is a closed JSON value: null, finite number, boolean,
 * string, or a recursive array/object of the same. Rejects undefined, functions,
 * symbols, BigInt, non-finite numbers, and cycles so canonical hashing is
 * deterministic and total.
 */
function validateJsonValue(value: unknown, path: string, seen: Set<object>): JsonValue {
  if (value === null) return null;
  const type = typeof value;
  if (type === "boolean") return value as boolean;
  if (type === "string") return value as string;
  if (type === "number") {
    if (!Number.isFinite(value)) fail("invalid_value", path, "must be a finite number");
    return value as number;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) fail("invalid_value", path, "must not contain cycles");
    seen.add(value);
    value.forEach((item, index) => validateJsonValue(item, `${path}[${index}]`, seen));
    seen.delete(value);
    return value as JsonValue[];
  }
  if (type === "object") {
    const record = value as Rec;
    const proto = Object.getPrototypeOf(record);
    if (proto !== Object.prototype && proto !== null) {
      fail("invalid_value", path, "must be a plain JSON object");
    }
    if (seen.has(record)) fail("invalid_value", path, "must not contain cycles");
    seen.add(record);
    for (const key of Object.keys(record)) validateJsonValue(record[key], `${path}.${key}`, seen);
    seen.delete(record);
    return record as JsonObject;
  }
  fail("invalid_type", path, "must be a JSON value");
}

function validateJsonObject(value: unknown, path: string): JsonObject {
  const record = object(value, path);
  return validateJsonValue(record, path, new Set()) as JsonObject;
}

function nonNegativeInteger(value: Rec, key: string, path: string): number {
  const field = value[key];
  if (!Number.isSafeInteger(field) || Number(field) < 0) fail("invalid_value", `${path}.${key}`, "must be a non-negative safe integer");
  return field as number;
}

function positiveInteger(value: Rec, key: string, path: string): number {
  const field = value[key];
  if (!Number.isSafeInteger(field) || Number(field) <= 0) fail("invalid_value", `${path}.${key}`, "must be a positive safe integer");
  return field as number;
}

function enumValue(value: Rec, key: string, allowed: ReadonlySet<string>, path: string): string {
  const field = requiredString(value, key, path);
  if (!allowed.has(field)) fail("invalid_value", `${path}.${key}`, "is unsupported");
  return field;
}

function uniqueStrings(value: Rec, key: string, path: string): string[] {
  const field = value[key];
  if (!Array.isArray(field) || field.some((item) => typeof item !== "string" || item.length === 0) || new Set(field).size !== field.length) {
    fail("invalid_value", `${path}.${key}`, "must be unique non-empty strings");
  }
  return field;
}

function enumArray(value: Rec, key: string, allowed: ReadonlySet<string>, path: string): string[] {
  const field = uniqueStrings(value, key, path);
  field.forEach((item, index) => { if (!allowed.has(item)) fail("invalid_value", `${path}.${key}[${index}]`, "is unsupported"); });
  return field;
}

function stringArray(value: Rec, key: string, path: string): string[] {
  const field = value[key];
  if (!Array.isArray(field) || field.some((item) => typeof item !== "string" || item.length === 0)) {
    fail("invalid_value", `${path}.${key}`, "must be non-empty strings");
  }
  return field as string[];
}

function validateBudgets(value: unknown, path: string): void {
  const budgets = object(value, path);
  closed(budgets, ["maxTokens", "maxWallClockMs", "maxCostMicros"], path);
  positiveInteger(budgets, "maxTokens", path);
  positiveInteger(budgets, "maxWallClockMs", path);
  nonNegativeInteger(budgets, "maxCostMicros", path);
}

export function validateGeneration(value: unknown): asserts value is Generation {
  const generation = object(value, "$");
  closed(
    generation,
    ["generationId", "projectId", "branchId", "baseBranchHeadId", "promptRef", "intentBriefRevisionId", "outputMode", "scope", "status", "createdBy", "createdAt"],
    "$",
  );
  requiredString(generation, "generationId", "$");
  requiredString(generation, "projectId", "$");
  requiredString(generation, "branchId", "$");
  requiredString(generation, "baseBranchHeadId", "$");
  requiredString(generation, "promptRef", "$");
  requiredString(generation, "intentBriefRevisionId", "$");
  enumValue(generation, "outputMode", OUTPUT_MODES, "$");
  const scope = object(generation.scope, "$.scope");
  closed(scope, ["allowedArtifactKinds", "authorizedPhases"], "$.scope");
  enumArray(scope, "allowedArtifactKinds", ARTIFACT_KINDS, "$.scope");
  enumArray(scope, "authorizedPhases", PHASES, "$.scope");
  enumValue(generation, "status", GENERATION_STATUSES, "$");
  requiredString(generation, "createdBy", "$");
  isoDateTime(generation, "createdAt", "$");
}

export function validateGenerationRecipe(value: unknown): asserts value is GenerationRecipe {
  const recipe = object(value, "$");
  closed(
    recipe,
    ["recipeId", "generationId", "intentBriefRevisionId", "projectContextRevisionId", "designSystemRevisionId", "schemaRefs", "referenceRefs", "constraints", "rubricRef", "toolCapabilities", "budgets"],
    "$",
  );
  requiredString(recipe, "recipeId", "$");
  requiredString(recipe, "generationId", "$");
  requiredString(recipe, "intentBriefRevisionId", "$");
  requiredString(recipe, "projectContextRevisionId", "$");
  requiredString(recipe, "designSystemRevisionId", "$");
  uniqueStrings(recipe, "schemaRefs", "$");
  uniqueStrings(recipe, "referenceRefs", "$");
  stringArray(recipe, "constraints", "$");
  requiredString(recipe, "rubricRef", "$");
  enumArray(recipe, "toolCapabilities", TOOL_CAPABILITIES, "$");
  validateBudgets(recipe.budgets, "$.budgets");
}

function validatePhaseNode(value: unknown, path: string, authorized: ReadonlySet<AgentPhase>): AgentPhaseNode {
  const node = object(value, path);
  closed(node, ["nodeId", "parentNodeId", "phase", "role", "personaId", "objective", "dependsOn", "inputs", "outputs", "sourceRefs", "capabilities", "budgets", "modelPolicyRef", "modelRequirements", "reviewSubjectNodeIds", "idempotencyKey"], path);
  const nodeId = requiredString(node, "nodeId", path);
  if (node.parentNodeId !== undefined) requiredString(node, "parentNodeId", path);
  const phase = enumValue(node, "phase", PHASES, path) as AgentPhase;
  if (!authorized.has(phase)) fail("unauthorized_phase", `${path}.phase`, "is not authorized for this Generation");
  const role = enumValue(node, "role", ROLES, path);
  requiredString(node, "personaId", path);
  requiredString(node, "objective", path);
  uniqueStrings(node, "dependsOn", path);
  stringArray(node, "inputs", path);
  stringArray(node, "outputs", path);
  uniqueStrings(node, "sourceRefs", path);
  enumArray(node, "capabilities", TOOL_CAPABILITIES, path);
  validateBudgets(node.budgets, `${path}.budgets`);
  requiredString(node, "modelPolicyRef", path);
  const requirement = object(node.modelRequirements, `${path}.modelRequirements`);
  closed(requirement, ["capabilities", "minimumContextTokens", "dataClass"], `${path}.modelRequirements`);
  enumArray(requirement, "capabilities", MODEL_CAPABILITIES, `${path}.modelRequirements`);
  positiveInteger(requirement, "minimumContextTokens", `${path}.modelRequirements`);
  enumValue(requirement, "dataClass", DATA_CLASSES, `${path}.modelRequirements`);
  const reviewSubjects = uniqueStrings(node, "reviewSubjectNodeIds", path);
  if (role !== "reviewer" && reviewSubjects.length > 0) fail("invalid_value", `${path}.reviewSubjectNodeIds`, "must be empty for non-reviewer roles");
  requiredString(node, "idempotencyKey", path);
  void nodeId;
  return node as unknown as AgentPhaseNode;
}

/**
 * Validate an AgentRun and its phase DAG. `authorizedPhases` is the Generation
 * scope's authorized phase set; every node phase must be a member (providers
 * cannot add an unauthorized phase such as Deploy). The DAG must be acyclic and
 * every dependency must reference a declared node.
 */
export function validateAgentRun(value: unknown, authorizedPhases: readonly AgentPhase[]): asserts value is AgentRun {
  const authorized = new Set(authorizedPhases);
  const run = object(value, "$");
  closed(run, ["runId", "generationId", "recipeId", "providerId", "rootNodeId", "personas", "modelPolicyRefs", "maxRepairAttempts", "phaseDag", "status", "createdAt"], "$");
  requiredString(run, "runId", "$");
  requiredString(run, "generationId", "$");
  requiredString(run, "recipeId", "$");
  requiredString(run, "providerId", "$");
  const rootNodeId = requiredString(run, "rootNodeId", "$");
  const personaValues = run.personas;
  if (!Array.isArray(personaValues) || personaValues.length === 0) fail("invalid_value", "$.personas", "must be a non-empty array");
  const personaIds = new Set<string>();
  const personaRoles = new Map<string, string>();
  personaValues.forEach((value, index) => {
    const path = `$.personas[${index}]`;
    const persona = object(value, path);
    closed(persona, ["personaId", "role", "name", "description", "capabilityTags"], path);
    const personaId = requiredString(persona, "personaId", path);
    if (personaIds.has(personaId)) fail("invalid_value", `${path}.personaId`, "must be unique");
    personaIds.add(personaId);
    personaRoles.set(personaId, enumValue(persona, "role", ROLES, path));
    requiredString(persona, "name", path);
    requiredString(persona, "description", path);
    uniqueStrings(persona, "capabilityTags", path);
  });
  const modelPolicyRefs = uniqueStrings(run, "modelPolicyRefs", "$");
  if (modelPolicyRefs.length === 0) fail("invalid_value", "$.modelPolicyRefs", "must not be empty");
  const maxRepairAttempts = nonNegativeInteger(run, "maxRepairAttempts", "$");
  const dag = run.phaseDag;
  if (!Array.isArray(dag) || dag.length === 0) fail("invalid_value", "$.phaseDag", "must be a non-empty array");
  const ids = new Set<string>();
  const nodes = dag.map((item, index) => {
    const node = validatePhaseNode(item, `$.phaseDag[${index}]`, authorized);
    if (ids.has(node.nodeId)) fail("invalid_value", `$.phaseDag[${index}].nodeId`, "must be unique");
    ids.add(node.nodeId);
    return node;
  });
  nodes.forEach((node, index) => {
    if (!personaIds.has(node.personaId)) fail("invalid_value", `$.phaseDag[${index}].personaId`, "references an unknown persona");
    if (personaRoles.get(node.personaId) !== node.role) fail("invalid_value", `$.phaseDag[${index}].personaId`, "role does not match the referenced persona");
    if (!modelPolicyRefs.includes(node.modelPolicyRef)) fail("invalid_value", `$.phaseDag[${index}].modelPolicyRef`, "references an unknown model policy");
    if (node.parentNodeId !== undefined) {
      if (node.parentNodeId === node.nodeId) fail("invalid_value", `$.phaseDag[${index}].parentNodeId`, "must not reference itself");
      if (!ids.has(node.parentNodeId)) fail("invalid_value", `$.phaseDag[${index}].parentNodeId`, "references an unknown node");
    }
    for (const dep of node.dependsOn) {
      if (dep === node.nodeId) fail("invalid_value", `$.phaseDag[${index}].dependsOn`, "must not depend on itself");
      if (!ids.has(dep)) fail("invalid_value", `$.phaseDag[${index}].dependsOn`, "references an unknown node");
    }
    for (const subject of node.reviewSubjectNodeIds) {
      if (subject === node.nodeId) fail("invalid_value", `$.phaseDag[${index}].reviewSubjectNodeIds`, "must not review itself");
      if (!ids.has(subject)) fail("invalid_value", `$.phaseDag[${index}].reviewSubjectNodeIds`, "references an unknown node");
      if (!node.dependsOn.includes(subject)) fail("invalid_value", `$.phaseDag[${index}].reviewSubjectNodeIds`, "must be a direct dependency of the reviewer");
    }
    if (node.role === "reviewer" && node.phase !== "critique") {
      fail("invalid_value", `$.phaseDag[${index}].phase`, "a reviewer node must use the critique phase");
    }
    if (node.phase === "repair") {
      if (node.role !== "specialist" && node.role !== "operator") fail("invalid_value", `$.phaseDag[${index}].role`, "a repair node requires a specialist or operator");
      if (!node.dependsOn.some((dependency) => nodes.find((candidate) => candidate.nodeId === dependency)?.role === "reviewer")) {
        fail("invalid_value", `$.phaseDag[${index}].dependsOn`, "a repair node must depend on a reviewer");
      }
    }
  });
  const root = nodes.find((node) => node.nodeId === rootNodeId);
  if (root === undefined) fail("invalid_value", "$.rootNodeId", "references an unknown node");
  if (root.parentNodeId !== undefined) fail("invalid_value", "$.rootNodeId", "must reference the parentless root node");
  if (root.role !== "planner") fail("invalid_value", "$.rootNodeId", "must reference the planner node");
  if (nodes.filter((node) => node.phase === "repair").length > maxRepairAttempts) {
    fail("invalid_value", "$.phaseDag", "contains more repair nodes than maxRepairAttempts");
  }
  assertAcyclic(nodes);
  assertParentTree(nodes, rootNodeId);
  enumValue(run, "status", RUN_STATUSES, "$");
  isoDateTime(run, "createdAt", "$");
}

function assertParentTree(nodes: AgentPhaseNode[], rootNodeId: string): void {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  for (const node of nodes) {
    const visited = new Set<string>([node.nodeId]);
    let parentId = node.parentNodeId;
    while (parentId !== undefined) {
      if (visited.has(parentId)) fail("invalid_value", "$.phaseDag", "parent hierarchy must be acyclic");
      visited.add(parentId);
      parentId = byId.get(parentId)?.parentNodeId;
    }
    if (node.nodeId !== rootNodeId && !visited.has(rootNodeId)) {
      fail("invalid_value", "$.phaseDag", "every node must descend from rootNodeId");
    }
  }
}

function assertAcyclic(nodes: AgentPhaseNode[]): void {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const state = new Map<string, 0 | 1 | 2>();
  const visit = (id: string): void => {
    const mark = state.get(id);
    if (mark === 2) return;
    if (mark === 1) fail("invalid_value", "$.phaseDag", "must be acyclic");
    state.set(id, 1);
    for (const dep of byId.get(id)!.dependsOn) visit(dep);
    state.set(id, 2);
  };
  for (const node of nodes) visit(node.nodeId);
}

export function validateAttempt(value: unknown): asserts value is Attempt {
  const attempt = object(value, "$");
  closed(attempt, ["attemptId", "runId", "attemptNumber", "fencingToken", "status", "highWaterSequence", "createdAt"], "$");
  requiredString(attempt, "attemptId", "$");
  requiredString(attempt, "runId", "$");
  positiveInteger(attempt, "attemptNumber", "$");
  positiveInteger(attempt, "fencingToken", "$");
  enumValue(attempt, "status", RUNTIME_STATUSES, "$");
  nonNegativeInteger(attempt, "highWaterSequence", "$");
  isoDateTime(attempt, "createdAt", "$");
}

export function validateRuntimeEvent(value: unknown): asserts value is RuntimeEvent {
  const event = object(value, "$");
  closed(event, ["attemptId", "fencingToken", "sequence", "phase", "status", "observedAt", "payload", "eventHash"], "$");
  requiredString(event, "attemptId", "$");
  positiveInteger(event, "fencingToken", "$");
  positiveInteger(event, "sequence", "$");
  enumValue(event, "phase", PHASES, "$");
  enumValue(event, "status", RUNTIME_STATUSES, "$");
  isoDateTime(event, "observedAt", "$");
  validateJsonObject(event.payload, "$.payload");
  const eventHash = digest(event, "eventHash", "$");
  if (eventHash !== computeRuntimeEventHash(event as unknown as RuntimeEvent)) {
    fail("invalid_value", "$.eventHash", "does not match the canonical event hash");
  }
}

export function validateEvidenceReceipt(value: unknown): asserts value is EvidenceReceipt {
  const receipt = object(value, "$");
  closed(
    receipt,
    ["receiptId", "domain", "subjectRevisionId", "attemptId", "policyDigest", "evaluatorDigest", "toolDigest", "inputHash", "outputHash", "result", "issuerId", "issuedAt", "expiresAt"],
    "$",
  );
  requiredString(receipt, "receiptId", "$");
  enumValue(receipt, "domain", EVIDENCE_DOMAINS, "$");
  requiredString(receipt, "subjectRevisionId", "$");
  requiredString(receipt, "attemptId", "$");
  digest(receipt, "policyDigest", "$");
  digest(receipt, "evaluatorDigest", "$");
  digest(receipt, "toolDigest", "$");
  digest(receipt, "inputHash", "$");
  digest(receipt, "outputHash", "$");
  enumValue(receipt, "result", EVIDENCE_RESULTS, "$");
  requiredString(receipt, "issuerId", "$");
  const issuedAt = isoDateTime(receipt, "issuedAt", "$");
  const expiresAt = isoDateTime(receipt, "expiresAt", "$");
  if (Date.parse(expiresAt) <= Date.parse(issuedAt)) fail("invalid_value", "$.expiresAt", "must be after issuedAt");
}

/**
 * Whether a receipt satisfies a hard gate at `verifiedAt`. This is a public
 * boundary: it validates the `receipt`, the `gate` (supported domain and a
 * non-empty, unique trusted issuer list), and canonical UTC `verifiedAt` before
 * evaluating, so a structurally invalid receipt or a NaN/malformed `verifiedAt`
 * cannot let an expired or ill-formed receipt slip through. Hardness is a gate
 * policy, not a receipt field: the gate names the required domain and the issuer
 * IDs trusted to satisfy it. A gate is satisfied only by a receipt whose domain
 * matches, whose issuer is trusted, whose result is `passed`, and which is
 * unexpired at `verifiedAt` (Product Contract §4.1). A failed or inconclusive
 * receipt is valid but does not satisfy a hard gate.
 */
export function evaluateHardGate(gate: unknown, receipt: unknown, verifiedAt: unknown): HardGateSatisfaction {
  validateEvidenceReceipt(receipt);
  const gateRec = object(gate, "$.gate");
  closed(gateRec, ["domain", "trustedIssuerIds"], "$.gate");
  const domain = enumValue(gateRec, "domain", EVIDENCE_DOMAINS, "$.gate");
  const trustedIssuerIds = uniqueStrings(gateRec, "trustedIssuerIds", "$.gate");
  if (trustedIssuerIds.length === 0) fail("invalid_value", "$.gate.trustedIssuerIds", "must be a non-empty unique list");
  const at = isoDateTimeString(verifiedAt, "$.verifiedAt");
  if (receipt.domain !== domain) return { satisfied: false, reason: "domain_mismatch" };
  if (!trustedIssuerIds.includes(receipt.issuerId)) return { satisfied: false, reason: "untrusted_issuer" };
  if (receipt.result !== "passed") return { satisfied: false, reason: "result_not_passed" };
  if (Date.parse(receipt.expiresAt) <= Date.parse(at)) return { satisfied: false, reason: "receipt_expired" };
  return { satisfied: true, receiptId: receipt.receiptId };
}

// ---------------------------------------------------------------------------
// Canonical event hash + fencing projection
// ---------------------------------------------------------------------------

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const record = value as Rec;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * Deterministic event/payload hash over the fenced RuntimeEvent identity
 * (excluding `eventHash` itself). Two events with identical content hash equal;
 * a divergent payload under the same (token, sequence) produces a different hash
 * and is a conflicting duplicate.
 */
export function computeRuntimeEventHash(event: Omit<RuntimeEvent, "eventHash">): string {
  const canonical = canonicalJson({
    attemptId: event.attemptId,
    fencingToken: event.fencingToken,
    sequence: event.sequence,
    phase: event.phase,
    status: event.status,
    observedAt: event.observedAt,
    payload: event.payload,
  });
  return `sha256:${createHash("sha256").update(canonical).digest("hex")}`;
}

/**
 * Current fenced projection state for one Attempt.
 * `lastSequence` is the highest accepted sequence (0 before any event);
 * `lastEventHash` is that event's hash for idempotent-duplicate detection.
 */
export interface AttemptProjectionState {
  fencingToken: number;
  lastSequence: number;
  status: RuntimeAttemptStatus;
  lastEventHash?: string;
}

/**
 * Fenced projection decision for a single RuntimeEvent against current state.
 * Accepts only the current fencing token and exact next sequence, or an
 * idempotent duplicate with the same hash. Everything else is quarantined and
 * cannot change the current projection (Product Contract §6.1).
 */
export function projectRuntimeEvent(state: AttemptProjectionState, event: RuntimeEvent): RuntimeEventProjectionOutcome {
  // Validate and recompute the event hash before any classification: a caller
  // must not be able to smuggle a tampered payload/status past the fence by
  // supplying an arbitrary eventHash, nor have a divergent same-sequence event
  // misclassified as an idempotent duplicate.
  validateRuntimeEvent(event);
  if (event.fencingToken < state.fencingToken) return { decision: "quarantined", reason: "stale_fencing_token" };
  if (event.fencingToken > state.fencingToken) return { decision: "quarantined", reason: "stale_fencing_token" };
  if (event.sequence <= state.lastSequence) {
    if (event.sequence === state.lastSequence && state.lastEventHash !== undefined) {
      return event.eventHash === state.lastEventHash
        ? { decision: "duplicate" }
        : { decision: "quarantined", reason: "conflicting_duplicate" };
    }
    return { decision: "quarantined", reason: "sequence_regression" };
  }
  if (TERMINAL_STATUSES.has(state.status)) return { decision: "quarantined", reason: "terminal_attempt" };
  if (event.sequence !== state.lastSequence + 1) return { decision: "quarantined", reason: "sequence_gap" };
  return { decision: "accepted", nextSequence: event.sequence, status: event.status };
}
