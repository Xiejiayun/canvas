import type { ID, ISODateTime } from "@societas/board-schema";

// ---------------------------------------------------------------------------
// Generation -> AgentRun[] -> Attempt[] -> CandidateSet[]  (Product Contract §5)
// ---------------------------------------------------------------------------

export type OutputMode = "explore_prototype" | "runnable_demo" | "promote_existing_prototype";

export type GenerationStatus = "planned" | "running" | "partial" | "succeeded" | "failed" | "cancelled";

/**
 * A `Generation` owns the original prompt reference, accepted IntentBrief
 * revision, scope, output mode, and base branch head (Product Contract §5).
 */
export interface Generation {
  generationId: ID;
  projectId: ID;
  branchId: ID;
  baseBranchHeadId: ID;
  promptRef: ID;
  intentBriefRevisionId: ID;
  outputMode: OutputMode;
  scope: GenerationScope;
  status: GenerationStatus;
  createdBy: ID;
  createdAt: ISODateTime;
}

/**
 * Generation scope is task-scoped agent authority: the artifacts an AgentRun may
 * propose within and the phases it is authorized to run. Providers cannot expand
 * scope or add an unauthorized phase such as Deploy (Product Contract §5).
 */
export interface GenerationScope {
  allowedArtifactKinds: ArtifactKind[];
  authorizedPhases: AgentPhase[];
}

export type ArtifactKind = "prototype" | "code_project" | "design_system" | "requirement_set";

// ---------------------------------------------------------------------------
// GenerationRecipe (provider-neutral) — Product Contract §5, §7
// ---------------------------------------------------------------------------

/**
 * Provider-neutral recipe pinning IntentBrief, ProjectContext projection,
 * schemas, DesignSystem, references, constraints, rubric, tool capabilities, and
 * budgets. Provider-specific prompt compilation is derived provenance, not this
 * canonical recipe (Product Contract §5).
 */
export interface GenerationRecipe {
  recipeId: ID;
  generationId: ID;
  intentBriefRevisionId: ID;
  projectContextRevisionId: ID;
  designSystemRevisionId: ID;
  schemaRefs: ID[];
  referenceRefs: ID[];
  constraints: string[];
  rubricRef: ID;
  toolCapabilities: ToolCapability[];
  budgets: RecipeBudgets;
}

export type ToolCapability =
  | "read_context"
  | "propose_spec"
  | "propose_code"
  | "propose_design_system"
  | "run_executor_policy"
  | "request_secret_binding";

export interface RecipeBudgets {
  maxTokens: number;
  maxWallClockMs: number;
  maxCostMicros: number;
}

// ---------------------------------------------------------------------------
// AgentRun + phase DAG — Product Contract §5
// ---------------------------------------------------------------------------

export type AgentPhase =
  | "interpret"
  | "spec"
  | "code"
  | "build"
  | "test"
  | "render"
  | "critique"
  | "repair"
  | "package";

export type AgentRole =
  | "planner"
  | "strategist"
  | "specialist"
  | "reviewer"
  | "operator";

export type AgentModelCapability =
  | "reasoning"
  | "coding"
  | "vision"
  | "research"
  | "tool_use"
  | "structured_output"
  | "long_context";

export type AgentDataClass = "public" | "project_private" | "restricted";

export type AgentRunStatus = "planned" | "running" | "partial" | "succeeded" | "failed" | "cancelled";

/**
 * An AgentRun owns one GenerationRecipe and provider execution over an authorized
 * phase DAG (Product Contract §5).
 */
export interface AgentRun {
  runId: ID;
  generationId: ID;
  recipeId: ID;
  providerId: ID;
  rootNodeId: ID;
  personas: AgentPersona[];
  modelPolicyRefs: ID[];
  maxRepairAttempts: number;
  phaseDag: AgentPhaseNode[];
  status: AgentRunStatus;
  createdAt: ISODateTime;
}

/**
 * A phase DAG node has explicit inputs, outputs, capabilities, dependencies,
 * budgets, and idempotency (Product Contract §5).
 */
export interface AgentPhaseNode {
  nodeId: ID;
  parentNodeId?: ID;
  phase: AgentPhase;
  role: AgentRole;
  personaId: ID;
  objective: string;
  dependsOn: ID[];
  inputs: string[];
  outputs: string[];
  sourceRefs: ID[];
  capabilities: ToolCapability[];
  budgets: RecipeBudgets;
  modelPolicyRef: ID;
  modelRequirements: AgentModelRequirement;
  reviewSubjectNodeIds: ID[];
  idempotencyKey: ID;
}

export interface AgentModelRequirement {
  capabilities: AgentModelCapability[];
  minimumContextTokens: number;
  dataClass: AgentDataClass;
}

export interface AgentPersona {
  personaId: ID;
  role: AgentRole;
  name: string;
  description: string;
  capabilityTags: string[];
}

export interface CuratedModel {
  modelId: ID;
  providerId: ID;
  displayName: string;
  capabilities: AgentModelCapability[];
  contextTokens: number;
  allowedDataClasses: AgentDataClass[];
  enabled: boolean;
}

export interface AgentModelPolicy {
  policyId: ID;
  allowedModelIds: ID[];
  preferredModelIds: ID[];
  fallbackModelIds: ID[];
  allowCrossProviderFallback: boolean;
}

export interface AgentModelRoute {
  policyId: ID;
  selectedModelId: ID;
  selectedProviderId: ID;
  fallbackModelIds: ID[];
}

export type AgentWorkStatus =
  | "blocked"
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "skipped";

export interface AgentBudgetUsage {
  inputTokens: number;
  outputTokens: number;
  costMicros: number;
  wallClockMs: number;
}

export interface AgentWorkProgress {
  completed: number;
  total: number;
  unit: string;
  message: string;
}

export interface AgentNodeObservation {
  nodeId: ID;
  status: AgentWorkStatus;
  attemptIds: ID[];
  attemptRoutes: AgentModelRoute[];
  progress: AgentWorkProgress;
  usage: AgentBudgetUsage;
  outputRefs: ID[];
  updatedAt: ISODateTime;
}

export interface AgentSourceReference {
  sourceRef: ID;
  nodeId: ID;
  uri: string;
  title: string;
  contentHash: string;
}

export interface AgentIntermediateArtifact {
  artifactRef: ID;
  nodeId: ID;
  attemptId: ID;
  kind: string;
  contentHash: string;
  createdAt: ISODateTime;
}

export interface AgentHandoff {
  handoffId: ID;
  fromNodeId: ID;
  toNodeId: ID;
  summary: string;
  sourceRefs: ID[];
  artifactRefs: ID[];
  createdAt: ISODateTime;
}

export type ReviewerFindingSeverity = "blocker" | "major" | "minor" | "info";
export type ReviewerFindingStatus = "open" | "resolved" | "waived";

export interface ReviewerFinding {
  findingId: ID;
  reviewerNodeId: ID;
  subjectNodeId: ID;
  severity: ReviewerFindingSeverity;
  status: ReviewerFindingStatus;
  summary: string;
  evidenceRefs: ID[];
  repairAttempt: number;
  createdAt: ISODateTime;
}

export interface AgentRunObservation {
  runId: ID;
  status: AgentRunStatus;
  nodeObservations: AgentNodeObservation[];
  sources: AgentSourceReference[];
  intermediateArtifacts: AgentIntermediateArtifact[];
  handoffs: AgentHandoff[];
  findings: ReviewerFinding[];
  updatedAt: ISODateTime;
}

export type AgentCandidateReadiness =
  | { ready: true }
  | {
      ready: false;
      runStatus: AgentRunStatus;
      blockingNodeIds: ID[];
      blockingFindingIds: ID[];
      budgetExceededNodeIds: ID[];
    };

// ---------------------------------------------------------------------------
// Attempt + RuntimeAttempt truth — Product Contract §6.1
// ---------------------------------------------------------------------------

/**
 * Server-owned, event-reconstructable RuntimeAttempt truth. Retry creates a new
 * Attempt and late events cannot overwrite it (Product Contract §6.1).
 */
export type RuntimeAttemptStatus =
  | "queued"
  | "preparing"
  | "installing"
  | "building"
  | "starting"
  | "ready"
  | "degraded"
  | "failed"
  | "stopped"
  | "expired";

export const TERMINAL_RUNTIME_ATTEMPT_STATUSES = ["failed", "stopped", "expired"] as const;

/**
 * An Attempt owns one concrete infrastructure execution/retry (Product Contract
 * §5). Its runtime truth is reconstructed from fenced RuntimeEvents.
 */
export interface Attempt {
  attemptId: ID;
  runId: ID;
  attemptNumber: number;
  fencingToken: number;
  status: RuntimeAttemptStatus;
  highWaterSequence: number;
  createdAt: ISODateTime;
}

// ---------------------------------------------------------------------------
// RuntimeEvent + fencing — Product Contract §6.1
// ---------------------------------------------------------------------------

/**
 * Closed JSON value: only finite numbers, booleans, strings, null, and
 * recursive arrays/objects thereof. Excludes undefined, functions, symbols,
 * BigInt, non-finite numbers, and cycles so canonical hashing is deterministic
 * and total.
 */
export type JsonValue = null | boolean | number | string | JsonValue[] | JsonObject;
export interface JsonObject {
  [key: string]: JsonValue;
}

/**
 * Every RuntimeEvent carries Attempt ID, executor fencing token, monotonic
 * per-Attempt sequence, phase, observedAt, and a deterministic event/payload
 * hash (Product Contract §6.1).
 */
export interface RuntimeEvent {
  attemptId: ID;
  fencingToken: number;
  sequence: number;
  phase: AgentPhase;
  status: RuntimeAttemptStatus;
  observedAt: ISODateTime;
  payload: JsonObject;
  eventHash: string;
}

/**
 * A projection accepts only the current fencing token and exact next sequence,
 * or an idempotent duplicate with the same hash. Stale-token events, regressions,
 * gaps, reordered events, and conflicting duplicate payloads are rejected or
 * quarantined and cannot change the current projection (Product Contract §6.1).
 */
export type RuntimeEventProjectionOutcome =
  | { decision: "accepted"; nextSequence: number; status: RuntimeAttemptStatus }
  | { decision: "duplicate" }
  | { decision: "quarantined"; reason: RuntimeEventQuarantineReason };

export type RuntimeEventQuarantineReason =
  | "stale_fencing_token"
  | "sequence_gap"
  | "sequence_regression"
  | "conflicting_duplicate"
  | "terminal_attempt";

// ---------------------------------------------------------------------------
// EvidenceReceipt — Product Contract §4.1
// ---------------------------------------------------------------------------

export type EvidenceDomain =
  | "build"
  | "test"
  | "runtime"
  | "responsive"
  | "accessibility"
  | "security"
  | "visual"
  | "acceptance";

export type EvidenceResult = "passed" | "failed" | "inconclusive";

/**
 * A server-issued EvidenceReceipt from a registered trusted executor or evaluator.
 * It pins subject revision, Attempt, policy/evaluator/tool digest, input/output
 * hashes, result, issuer, issued time, and expiry. The receipt records what was
 * evaluated and its outcome — including failed/inconclusive results; whether a
 * receipt satisfies a *hard gate* is a separate policy decision (see
 * `HardGateReference` / `evaluateHardGate`), not a field of the receipt
 * (Product Contract §4.1).
 */
export interface EvidenceReceipt {
  receiptId: ID;
  domain: EvidenceDomain;
  subjectRevisionId: ID;
  attemptId: ID;
  policyDigest: string;
  evaluatorDigest: string;
  toolDigest: string;
  inputHash: string;
  outputHash: string;
  result: EvidenceResult;
  issuerId: ID;
  issuedAt: ISODateTime;
  expiresAt: ISODateTime;
}

/**
 * A hard gate binds a required evidence domain to the set of issuer IDs trusted
 * to satisfy it. Hardness lives on the gate/policy, not on the receipt
 * (Product Contract §4.1).
 */
export interface HardGateReference {
  domain: EvidenceDomain;
  trustedIssuerIds: ID[];
}

/**
 * Outcome of checking a receipt against a hard gate at `verifiedAt`. A gate is
 * satisfied only by a valid receipt whose domain matches, whose issuer is
 * trusted, whose result is `passed`, and which is unexpired at `verifiedAt`.
 */
export type HardGateSatisfaction =
  | { satisfied: true; receiptId: ID }
  | { satisfied: false; reason: HardGateRejectionReason };

export type HardGateRejectionReason =
  | "domain_mismatch"
  | "untrusted_issuer"
  | "result_not_passed"
  | "receipt_expired";
