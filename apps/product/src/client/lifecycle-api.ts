import { NATIVE_ARTIFACT_HEADERS } from "./native-artifact-capabilities";

export type TaskStatus =
  | "created"
  | "planning"
  | "queued"
  | "running"
  | "ready"
  | "ready_with_partial_candidates"
  | "failed"
  | "timed_out"
  | "cancelled";

export type AttemptStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "timed_out"
  | "cancelled";

export interface SelectionProjection {
  selectedElementIds: string[];
  selectedArtifactRevisionId?: string;
  selectedPageId?: string;
  selectedSemanticObjectIds?: string[];
  pinnedContextRevisionId: string;
  pinnedDesignSystemRevisionId?: string;
  allowedOperationTypes: string[];
}

export interface AgentTask {
  id: string;
  projectId: string;
  boardId: string;
  actorId: string;
  requestedByActorId?: string;
  capability: string;
  structuredIntent: Record<string, unknown>;
  rawPromptRef?: string;
  selectionProjection: SelectionProjection;
  contextRevisionId: string;
  designSystemRevisionId?: string;
  baseBoardRevision: number;
  visibility: "private" | "shared";
  status: TaskStatus;
  createdAt: string;
}

export interface AgentAttempt {
  id: string;
  taskId: string;
  attemptNumber: number;
  providerId: string;
  modelOrAgentId: string;
  capabilityContractVersion: string;
  status: AttemptStatus;
  inputProjectionHash: string;
  outputManifestHash?: string;
  startedAt?: string;
  finishedAt?: string;
}

export interface DurableTaskAttempt {
  task: {
    task: AgentTask;
    version: number;
    currentAttemptNumber: number;
    queuedAt: string;
    updatedAt: string;
  };
  attempt: {
    attempt: AgentAttempt;
    leaseVersion: number;
    queuedAt: string;
    lease?: {
      leaseToken: string;
      leaseVersion: number;
      leaseOwner: string;
      leaseExpiresAt: string;
      heartbeatAt: string;
    };
    completingFence?: { leaseToken: string; leaseVersion: number };
    finalRequestHash?: string;
    terminalOutcome?: {
      kind: "failed" | "timed_out" | "cancelled";
      reason: string;
      detail?: Record<string, unknown>;
    };
  };
}

export interface LifecycleEvent {
  eventId: string;
  sequence: number;
  eventType: string;
  tenantId: string;
  projectId: string;
  boardId?: string;
  actorId: string;
  correlationId: string;
  causationId: string;
  payload: unknown;
  createdAt: string;
  publishedAt?: string;
}

export interface CandidateSet {
  id: string;
  taskId: string;
  baseSnapshotId: string;
  baseBoardSequence: number;
  visibility: "private" | "shared";
  completeness: "complete" | "partial";
  previewModeHint: "overlay" | "preview-branch";
  state: "draft" | "ready" | "discarded" | "applied" | "expired";
  revisionIds: string[];
}

export interface CandidateOperationSummary {
  operationId: string;
  schemaVersion: number;
  type: string;
  targetElementIds: string[];
}

export interface CandidatePrecondition {
  entityType: "element" | "artifact" | "context" | "designSystem" | "board";
  entityId: string;
  expectedRevision?: number;
  expectedRevisionId?: string;
  expectedContentHash?: string;
}

export interface CandidateRevisionView {
  id: string;
  candidateSetId: string;
  revisionNumber: number;
  parentRevisionId?: string;
  proposedOperations: CandidateOperationSummary[];
  proposedArtifactRevisions: Array<{
    proposedRevisionId: string;
    artifactId: string;
    baseArtifactRevisionId?: string;
    recipeKind: string;
    contentHash: string;
  }>;
  preconditions: CandidatePrecondition[];
  previewRefs: string[];
}

export interface CandidateDrift {
  kind: "base_sequence_drift" | "entity_absent" | "revision_drift" | "revision_id_drift" | "content_hash_drift";
  entityType: CandidatePrecondition["entityType"];
  entityId: string;
  expected: number | string;
  current: number | string | null;
}

export interface CandidatePreview {
  candidateSetId: string;
  baseBoardSequence: number;
  currentBoardSequence: number;
  verdict: "clean" | "stale";
  drifts: CandidateDrift[];
}

export interface CandidatePreviewResult {
  candidateSet: CandidateSet;
  revisions: CandidateRevisionView[];
  preview: CandidatePreview;
  artifactDiffs: CandidateArtifactDiff[];
}

export interface CandidateArtifactDiff {
  artifactId: string;
  baseRevisionId: string;
  proposedRevisionId: string;
  changedPageIds: string[];
  changes: Array<{
    objectId: string;
    pageId?: string;
    objectType: "prototype" | "page" | "node" | "edge";
    change: "added" | "removed" | "modified";
    changedFields: string[];
  }>;
}

export interface CandidateConflictReport {
  conflicts: Array<{
    kind: "base_sequence_drift" | "element_revision_drift" | "target_deleted" | "precondition_mismatch";
    operationId: string;
    elementId?: string;
    detail: Record<string, unknown>;
  }>;
}

export type CandidateApplyResult =
  | { status: "applied"; transactionId: string; appliedRevisionIds: string[] }
  | { status: "conflict"; report: CandidateConflictReport };

export interface CreateTaskInput {
  capability: string;
  structuredIntent: Record<string, unknown>;
  rawPromptRef?: string;
  selectionProjection: SelectionProjection;
  contextRevisionId: string;
  designSystemRevisionId?: string;
  baseBoardRevision: number;
  visibility: "private" | "shared";
  idempotencyKey: string;
}

export interface EventsResult {
  events: LifecycleEvent[];
  nextAfterSequence: number | null;
}

export type AgentRunStatus = "planned" | "running" | "partial" | "succeeded" | "failed" | "cancelled";
export type AgentNodeStatus = "blocked" | "queued" | "running" | "succeeded" | "failed" | "cancelled" | "skipped";
export type AgentPhase = "interpret" | "spec" | "code" | "build" | "test" | "render" | "critique" | "repair" | "package";
export type AgentToolCapability = "read_context" | "propose_spec" | "propose_code" | "propose_design_system" | "run_executor_policy" | "request_secret_binding";
export type AgentModelCapability = "reasoning" | "coding" | "vision" | "research" | "tool_use" | "structured_output" | "long_context";

export interface AgentModelRoute {
  policyId: string;
  selectedModelId: string;
  selectedProviderId: string;
  fallbackModelIds: string[];
}

export interface AgentBudgetUsage {
  inputTokens: number;
  outputTokens: number;
  costMicros: number;
  wallClockMs: number;
}

export interface AgentIntermediateArtifact {
  artifactRef: string;
  nodeId: string;
  attemptId: string;
  kind: string;
  contentHash: string;
  createdAt: string;
}

export interface AgentReviewerFinding {
  findingId: string;
  reviewerNodeId: string;
  subjectNodeId: string;
  severity: "blocker" | "major" | "minor" | "info";
  status: "open" | "resolved" | "waived";
  summary: string;
  evidenceRefs: string[];
  repairAttempt: number;
  createdAt: string;
}

export interface AgentPhaseNode {
  nodeId: string;
  parentNodeId?: string;
  phase: AgentPhase;
  role: "planner" | "strategist" | "specialist" | "reviewer" | "operator";
  personaId: string;
  objective: string;
  dependsOn: string[];
  inputs: string[];
  outputs: string[];
  sourceRefs: string[];
  capabilities: AgentToolCapability[];
  budgets: { maxTokens: number; maxWallClockMs: number; maxCostMicros: number };
  modelPolicyRef: string;
  modelRequirements: {
    capabilities: AgentModelCapability[];
    minimumContextTokens: number;
    dataClass: "public" | "project_private" | "restricted";
  };
  reviewSubjectNodeIds: string[];
  idempotencyKey: string;
}

export interface AgentOrchestrationRun {
  projectId: string;
  boardId: string;
  taskId: string;
  authorizedPhases: AgentPhase[];
  run: {
    runId: string;
    generationId: string;
    recipeId: string;
    providerId: string;
    rootNodeId: string;
    personas: Array<{
      personaId: string;
      role: AgentPhaseNode["role"];
      name: string;
      description: string;
      capabilityTags: string[];
    }>;
    modelPolicyRefs: string[];
    maxRepairAttempts: number;
    phaseDag: AgentPhaseNode[];
    status: AgentRunStatus;
    createdAt: string;
  };
  observationVersion: number;
  observation: {
    runId: string;
    status: AgentRunStatus;
    nodeObservations: Array<{
      nodeId: string;
      status: AgentNodeStatus;
      attemptIds: string[];
      attemptRoutes: AgentModelRoute[];
      progress: { completed: number; total: number; unit: string; message: string };
      usage: AgentBudgetUsage;
      outputRefs: string[];
      updatedAt: string;
    }>;
    sources: Array<{ sourceRef: string; nodeId: string; uri: string; title: string; contentHash: string }>;
    intermediateArtifacts: AgentIntermediateArtifact[];
    handoffs: Array<{
      handoffId: string;
      fromNodeId: string;
      toNodeId: string;
      summary: string;
      sourceRefs: string[];
      artifactRefs: string[];
      createdAt: string;
    }>;
    findings: AgentReviewerFinding[];
    updatedAt: string;
  };
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
}

export interface AgentArtifactResult {
  artifact: AgentIntermediateArtifact;
  payload: {
    schemaVersion: number;
    runId: string;
    nodeId: string;
    attemptId: string;
    personaId: string;
    route: AgentModelRoute;
    dependencyOutputRefs: string[];
    summary: string;
    findings: AgentReviewerFinding[];
    resolvedFindingIds: string[];
  };
}

export interface LifecycleApi {
  createTask(boardId: string, input: CreateTaskInput): Promise<DurableTaskAttempt>;
  getTask(boardId: string, taskId: string, signal?: AbortSignal): Promise<DurableTaskAttempt>;
  listEvents(boardId: string, taskId: string, afterSequence?: number, signal?: AbortSignal): Promise<EventsResult>;
  listCandidateSets(boardId: string, taskId: string, signal?: AbortSignal): Promise<CandidateSet[]>;
  listOrchestrationRuns(boardId: string, taskId: string, signal?: AbortSignal): Promise<AgentOrchestrationRun[]>;
  getOrchestrationRun(boardId: string, taskId: string, runId: string): Promise<AgentOrchestrationRun>;
  readOrchestrationArtifact(boardId: string, taskId: string, runId: string, artifactRef: string): Promise<AgentArtifactResult>;
  previewCandidate(boardId: string, candidateSetId: string): Promise<CandidatePreviewResult>;
  applyCandidate(boardId: string, candidateSetId: string, input: {
    idempotencyKey: string;
    expectedBaseBoardSequence: number;
  }): Promise<CandidateApplyResult>;
  retryTask(boardId: string, taskId: string, expectedVersion: number): Promise<DurableTaskAttempt>;
  cancelTask(boardId: string, taskId: string, expectedVersion: number): Promise<DurableTaskAttempt>;
}

export class LifecycleApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly detail?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, detail?: Record<string, unknown>) {
    super(message);
    this.name = "LifecycleApiError";
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Pick<Response, "ok" | "status" | "json">>;

function record(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${path} must be an object`);
  }
  return value as Record<string, unknown>;
}

function exact(value: Record<string, unknown>, allowed: readonly string[], path: string): void {
  const extras = Object.keys(value).filter((key) => !allowed.includes(key));
  if (extras.length > 0) throw new Error(`${path} has unexpected field '${extras[0]}'`);
}

function string(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) throw new Error(`${path} must be non-empty`);
  return value;
}

function optionalString(value: unknown, path: string): string | undefined {
  return value === undefined ? undefined : string(value, path);
}

function safeInteger(value: unknown, path: string, minimum = 0): number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum) {
    throw new Error(`${path} must be a safe integer >= ${minimum}`);
  }
  return value as number;
}

function enumValue<const T extends readonly string[]>(
  value: unknown,
  values: T,
  path: string,
): T[number] {
  if (typeof value !== "string" || !values.includes(value)) {
    throw new Error(`${path} has an unsupported value`);
  }
  return value as T[number];
}

function stringArray(value: unknown, path: string): string[] {
  if (!Array.isArray(value)) throw new Error(`${path} must be an array`);
  return value.map((item, index) => string(item, `${path}[${index}]`));
}

function enumArray<const T extends readonly string[]>(value: unknown, values: T, path: string): T[number][] {
  if (!Array.isArray(value)) throw new Error(`${path} must be an array`);
  return value.map((item, index) => enumValue(item, values, `${path}[${index}]`));
}

function jsonObject(value: unknown, path: string): Record<string, unknown> {
  const parsed = record(value, path);
  for (const [key, child] of Object.entries(parsed)) jsonValue(child, `${path}.${key}`);
  return structuredClone(parsed);
}

function jsonValue(value: unknown, path: string): void {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number" && Number.isFinite(value)) return;
  if (Array.isArray(value)) {
    value.forEach((child, index) => jsonValue(child, `${path}[${index}]`));
    return;
  }
  if (typeof value === "object") {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      jsonValue(child, `${path}.${key}`);
    }
    return;
  }
  throw new Error(`${path} must be JSON-compatible`);
}

function selection(value: unknown): SelectionProjection {
  const parsed = record(value, "selectionProjection");
  exact(parsed, [
    "selectedElementIds", "selectedArtifactRevisionId", "selectedPageId", "selectedSemanticObjectIds",
    "pinnedContextRevisionId", "pinnedDesignSystemRevisionId", "allowedOperationTypes",
  ], "selectionProjection");
  const selectedArtifactRevisionId = optionalString(parsed["selectedArtifactRevisionId"], "selectionProjection.selectedArtifactRevisionId");
  const selectedPageId = optionalString(parsed["selectedPageId"], "selectionProjection.selectedPageId");
  const pinnedDesignSystemRevisionId = optionalString(parsed["pinnedDesignSystemRevisionId"], "selectionProjection.pinnedDesignSystemRevisionId");
  return {
    selectedElementIds: stringArray(parsed["selectedElementIds"], "selectionProjection.selectedElementIds"),
    ...(selectedArtifactRevisionId === undefined ? {} : { selectedArtifactRevisionId }),
    ...(selectedPageId === undefined ? {} : { selectedPageId }),
    ...(parsed["selectedSemanticObjectIds"] === undefined ? {} : {
      selectedSemanticObjectIds: stringArray(parsed["selectedSemanticObjectIds"], "selectionProjection.selectedSemanticObjectIds"),
    }),
    pinnedContextRevisionId: string(parsed["pinnedContextRevisionId"], "selectionProjection.pinnedContextRevisionId"),
    ...(pinnedDesignSystemRevisionId === undefined ? {} : { pinnedDesignSystemRevisionId }),
    allowedOperationTypes: stringArray(parsed["allowedOperationTypes"], "selectionProjection.allowedOperationTypes"),
  };
}

function task(value: unknown): AgentTask {
  const parsed = record(value, "task");
  exact(parsed, [
    "id", "projectId", "boardId", "actorId", "requestedByActorId", "capability", "structuredIntent", "rawPromptRef",
    "selectionProjection", "contextRevisionId", "designSystemRevisionId", "baseBoardRevision",
    "visibility", "status", "createdAt",
  ], "task");
  return {
    id: string(parsed["id"], "task.id"),
    projectId: string(parsed["projectId"], "task.projectId"),
    boardId: string(parsed["boardId"], "task.boardId"),
    actorId: string(parsed["actorId"], "task.actorId"),
    ...(parsed["requestedByActorId"] === undefined ? {} : { requestedByActorId: string(parsed["requestedByActorId"], "task.requestedByActorId") }),
    capability: string(parsed["capability"], "task.capability"),
    structuredIntent: jsonObject(parsed["structuredIntent"], "task.structuredIntent"),
    ...(optionalString(parsed["rawPromptRef"], "task.rawPromptRef") !== undefined
      ? { rawPromptRef: optionalString(parsed["rawPromptRef"], "task.rawPromptRef") }
      : {}),
    selectionProjection: selection(parsed["selectionProjection"]),
    contextRevisionId: string(parsed["contextRevisionId"], "task.contextRevisionId"),
    ...(optionalString(parsed["designSystemRevisionId"], "task.designSystemRevisionId") !== undefined
      ? { designSystemRevisionId: optionalString(parsed["designSystemRevisionId"], "task.designSystemRevisionId") }
      : {}),
    baseBoardRevision: safeInteger(parsed["baseBoardRevision"], "task.baseBoardRevision"),
    visibility: enumValue(parsed["visibility"], ["private", "shared"] as const, "task.visibility"),
    status: enumValue(parsed["status"], [
      "created", "planning", "queued", "running", "ready", "ready_with_partial_candidates",
      "failed", "timed_out", "cancelled",
    ] as const, "task.status"),
    createdAt: string(parsed["createdAt"], "task.createdAt"),
  };
}

function attempt(value: unknown): AgentAttempt {
  const parsed = record(value, "attempt");
  exact(parsed, [
    "id", "taskId", "attemptNumber", "providerId", "modelOrAgentId", "capabilityContractVersion",
    "status", "inputProjectionHash", "outputManifestHash", "startedAt", "finishedAt",
  ], "attempt");
  const outputManifestHash = optionalString(parsed["outputManifestHash"], "attempt.outputManifestHash");
  const startedAt = optionalString(parsed["startedAt"], "attempt.startedAt");
  const finishedAt = optionalString(parsed["finishedAt"], "attempt.finishedAt");
  return {
    id: string(parsed["id"], "attempt.id"),
    taskId: string(parsed["taskId"], "attempt.taskId"),
    attemptNumber: safeInteger(parsed["attemptNumber"], "attempt.attemptNumber", 1),
    providerId: string(parsed["providerId"], "attempt.providerId"),
    modelOrAgentId: string(parsed["modelOrAgentId"], "attempt.modelOrAgentId"),
    capabilityContractVersion: string(parsed["capabilityContractVersion"], "attempt.capabilityContractVersion"),
    status: enumValue(parsed["status"], ["queued", "running", "succeeded", "failed", "timed_out", "cancelled"] as const, "attempt.status"),
    inputProjectionHash: string(parsed["inputProjectionHash"], "attempt.inputProjectionHash"),
    ...(outputManifestHash === undefined ? {} : { outputManifestHash }),
    ...(startedAt === undefined ? {} : { startedAt }),
    ...(finishedAt === undefined ? {} : { finishedAt }),
  };
}

function durableTaskAttempt(value: unknown): DurableTaskAttempt {
  const outer = record(value, "taskAttempt");
  exact(outer, ["task", "attempt"], "taskAttempt");
  const taskWrapper = record(outer["task"], "taskAttempt.task");
  exact(taskWrapper, ["task", "version", "currentAttemptNumber", "queuedAt", "updatedAt"], "taskAttempt.task");
  const attemptWrapper = record(outer["attempt"], "taskAttempt.attempt");
  exact(attemptWrapper, [
    "attempt", "leaseVersion", "queuedAt", "lease", "completingFence", "finalRequestHash", "terminalOutcome",
  ], "taskAttempt.attempt");
  const lease = attemptWrapper["lease"] === undefined ? undefined : leaseValue(attemptWrapper["lease"]);
  const completingFence = attemptWrapper["completingFence"] === undefined
    ? undefined
    : completingFenceValue(attemptWrapper["completingFence"]);
  const finalRequestHash = optionalString(attemptWrapper["finalRequestHash"], "taskAttempt.attempt.finalRequestHash");
  const terminalOutcome = attemptWrapper["terminalOutcome"] === undefined
    ? undefined
    : terminalValue(attemptWrapper["terminalOutcome"]);
  return {
    task: {
      task: task(taskWrapper["task"]),
      version: safeInteger(taskWrapper["version"], "taskAttempt.task.version", 1),
      currentAttemptNumber: safeInteger(taskWrapper["currentAttemptNumber"], "taskAttempt.task.currentAttemptNumber", 1),
      queuedAt: string(taskWrapper["queuedAt"], "taskAttempt.task.queuedAt"),
      updatedAt: string(taskWrapper["updatedAt"], "taskAttempt.task.updatedAt"),
    },
    attempt: {
      attempt: attempt(attemptWrapper["attempt"]),
      leaseVersion: safeInteger(attemptWrapper["leaseVersion"], "taskAttempt.attempt.leaseVersion"),
      queuedAt: string(attemptWrapper["queuedAt"], "taskAttempt.attempt.queuedAt"),
      ...(lease === undefined ? {} : { lease }),
      ...(completingFence === undefined ? {} : { completingFence }),
      ...(finalRequestHash === undefined ? {} : { finalRequestHash }),
      ...(terminalOutcome === undefined ? {} : { terminalOutcome }),
    },
  };
}

function leaseValue(value: unknown) {
  const parsed = record(value, "lease");
  exact(parsed, ["leaseToken", "leaseVersion", "leaseOwner", "leaseExpiresAt", "heartbeatAt"], "lease");
  return {
    leaseToken: string(parsed["leaseToken"], "lease.leaseToken"),
    leaseVersion: safeInteger(parsed["leaseVersion"], "lease.leaseVersion", 1),
    leaseOwner: string(parsed["leaseOwner"], "lease.leaseOwner"),
    leaseExpiresAt: string(parsed["leaseExpiresAt"], "lease.leaseExpiresAt"),
    heartbeatAt: string(parsed["heartbeatAt"], "lease.heartbeatAt"),
  };
}

function completingFenceValue(value: unknown) {
  const parsed = record(value, "completingFence");
  exact(parsed, ["leaseToken", "leaseVersion"], "completingFence");
  return {
    leaseToken: string(parsed["leaseToken"], "completingFence.leaseToken"),
    leaseVersion: safeInteger(parsed["leaseVersion"], "completingFence.leaseVersion", 1),
  };
}

function terminalValue(value: unknown) {
  const parsed = record(value, "terminalOutcome");
  exact(parsed, ["kind", "reason", "detail"], "terminalOutcome");
  return {
    kind: enumValue(parsed["kind"], ["failed", "timed_out", "cancelled"] as const, "terminalOutcome.kind"),
    reason: string(parsed["reason"], "terminalOutcome.reason"),
    ...(parsed["detail"] === undefined ? {} : { detail: jsonObject(parsed["detail"], "terminalOutcome.detail") }),
  };
}

function lifecycleEvent(value: unknown): LifecycleEvent {
  const parsed = record(value, "event");
  exact(parsed, [
    "eventId", "sequence", "eventType", "tenantId", "projectId", "boardId", "actorId",
    "correlationId", "causationId", "payload", "createdAt", "publishedAt",
  ], "event");
  jsonValue(parsed["payload"], "event.payload");
  const boardId = optionalString(parsed["boardId"], "event.boardId");
  const publishedAt = optionalString(parsed["publishedAt"], "event.publishedAt");
  return {
    eventId: string(parsed["eventId"], "event.eventId"),
    sequence: safeInteger(parsed["sequence"], "event.sequence"),
    eventType: string(parsed["eventType"], "event.eventType"),
    tenantId: string(parsed["tenantId"], "event.tenantId"),
    projectId: string(parsed["projectId"], "event.projectId"),
    ...(boardId === undefined ? {} : { boardId }),
    actorId: string(parsed["actorId"], "event.actorId"),
    correlationId: string(parsed["correlationId"], "event.correlationId"),
    causationId: string(parsed["causationId"], "event.causationId"),
    payload: structuredClone(parsed["payload"]),
    createdAt: string(parsed["createdAt"], "event.createdAt"),
    ...(publishedAt === undefined ? {} : { publishedAt }),
  };
}

function agentModelRoute(value: unknown, path: string): AgentModelRoute {
  const parsed = record(value, path);
  exact(parsed, ["policyId", "selectedModelId", "selectedProviderId", "fallbackModelIds"], path);
  return {
    policyId: string(parsed["policyId"], `${path}.policyId`),
    selectedModelId: string(parsed["selectedModelId"], `${path}.selectedModelId`),
    selectedProviderId: string(parsed["selectedProviderId"], `${path}.selectedProviderId`),
    fallbackModelIds: stringArray(parsed["fallbackModelIds"], `${path}.fallbackModelIds`),
  };
}

function agentUsage(value: unknown, path: string): AgentBudgetUsage {
  const parsed = record(value, path);
  exact(parsed, ["inputTokens", "outputTokens", "costMicros", "wallClockMs"], path);
  return {
    inputTokens: safeInteger(parsed["inputTokens"], `${path}.inputTokens`),
    outputTokens: safeInteger(parsed["outputTokens"], `${path}.outputTokens`),
    costMicros: safeInteger(parsed["costMicros"], `${path}.costMicros`),
    wallClockMs: safeInteger(parsed["wallClockMs"], `${path}.wallClockMs`),
  };
}

function agentArtifact(value: unknown, path: string): AgentIntermediateArtifact {
  const parsed = record(value, path);
  exact(parsed, ["artifactRef", "nodeId", "attemptId", "kind", "contentHash", "createdAt"], path);
  return {
    artifactRef: string(parsed["artifactRef"], `${path}.artifactRef`),
    nodeId: string(parsed["nodeId"], `${path}.nodeId`),
    attemptId: string(parsed["attemptId"], `${path}.attemptId`),
    kind: string(parsed["kind"], `${path}.kind`),
    contentHash: string(parsed["contentHash"], `${path}.contentHash`),
    createdAt: string(parsed["createdAt"], `${path}.createdAt`),
  };
}

function agentFinding(value: unknown, path: string): AgentReviewerFinding {
  const parsed = record(value, path);
  exact(parsed, [
    "findingId", "reviewerNodeId", "subjectNodeId", "severity", "status", "summary",
    "evidenceRefs", "repairAttempt", "createdAt",
  ], path);
  return {
    findingId: string(parsed["findingId"], `${path}.findingId`),
    reviewerNodeId: string(parsed["reviewerNodeId"], `${path}.reviewerNodeId`),
    subjectNodeId: string(parsed["subjectNodeId"], `${path}.subjectNodeId`),
    severity: enumValue(parsed["severity"], ["blocker", "major", "minor", "info"] as const, `${path}.severity`),
    status: enumValue(parsed["status"], ["open", "resolved", "waived"] as const, `${path}.status`),
    summary: string(parsed["summary"], `${path}.summary`),
    evidenceRefs: stringArray(parsed["evidenceRefs"], `${path}.evidenceRefs`),
    repairAttempt: safeInteger(parsed["repairAttempt"], `${path}.repairAttempt`),
    createdAt: string(parsed["createdAt"], `${path}.createdAt`),
  };
}

function agentPhaseNode(value: unknown, path: string): AgentPhaseNode {
  const parsed = record(value, path);
  exact(parsed, [
    "nodeId", "parentNodeId", "phase", "role", "personaId", "objective", "dependsOn", "inputs",
    "outputs", "sourceRefs", "capabilities", "budgets", "modelPolicyRef", "modelRequirements",
    "reviewSubjectNodeIds", "idempotencyKey",
  ], path);
  const parentNodeId = optionalString(parsed["parentNodeId"], `${path}.parentNodeId`);
  const budgets = record(parsed["budgets"], `${path}.budgets`);
  exact(budgets, ["maxTokens", "maxWallClockMs", "maxCostMicros"], `${path}.budgets`);
  const requirements = record(parsed["modelRequirements"], `${path}.modelRequirements`);
  exact(requirements, ["capabilities", "minimumContextTokens", "dataClass"], `${path}.modelRequirements`);
  return {
    nodeId: string(parsed["nodeId"], `${path}.nodeId`),
    ...(parentNodeId === undefined ? {} : { parentNodeId }),
    phase: enumValue(parsed["phase"], ["interpret", "spec", "code", "build", "test", "render", "critique", "repair", "package"] as const, `${path}.phase`),
    role: enumValue(parsed["role"], ["planner", "strategist", "specialist", "reviewer", "operator"] as const, `${path}.role`),
    personaId: string(parsed["personaId"], `${path}.personaId`),
    objective: string(parsed["objective"], `${path}.objective`),
    dependsOn: stringArray(parsed["dependsOn"], `${path}.dependsOn`),
    inputs: stringArray(parsed["inputs"], `${path}.inputs`),
    outputs: stringArray(parsed["outputs"], `${path}.outputs`),
    sourceRefs: stringArray(parsed["sourceRefs"], `${path}.sourceRefs`),
    capabilities: enumArray(parsed["capabilities"], ["read_context", "propose_spec", "propose_code", "propose_design_system", "run_executor_policy", "request_secret_binding"] as const, `${path}.capabilities`),
    budgets: {
      maxTokens: safeInteger(budgets["maxTokens"], `${path}.budgets.maxTokens`, 1),
      maxWallClockMs: safeInteger(budgets["maxWallClockMs"], `${path}.budgets.maxWallClockMs`, 1),
      maxCostMicros: safeInteger(budgets["maxCostMicros"], `${path}.budgets.maxCostMicros`),
    },
    modelPolicyRef: string(parsed["modelPolicyRef"], `${path}.modelPolicyRef`),
    modelRequirements: {
      capabilities: enumArray(requirements["capabilities"], ["reasoning", "coding", "vision", "research", "tool_use", "structured_output", "long_context"] as const, `${path}.modelRequirements.capabilities`),
      minimumContextTokens: safeInteger(requirements["minimumContextTokens"], `${path}.modelRequirements.minimumContextTokens`, 1),
      dataClass: enumValue(requirements["dataClass"], ["public", "project_private", "restricted"] as const, `${path}.modelRequirements.dataClass`),
    },
    reviewSubjectNodeIds: stringArray(parsed["reviewSubjectNodeIds"], `${path}.reviewSubjectNodeIds`),
    idempotencyKey: string(parsed["idempotencyKey"], `${path}.idempotencyKey`),
  };
}

function agentOrchestrationRun(value: unknown, path: string): AgentOrchestrationRun {
  const parsed = record(value, path);
  exact(parsed, [
    "projectId", "boardId", "taskId", "authorizedPhases", "run", "observationVersion",
    "observation", "createdBy", "createdAt", "updatedBy", "updatedAt",
  ], path);
  const run = record(parsed["run"], `${path}.run`);
  exact(run, [
    "runId", "generationId", "recipeId", "providerId", "rootNodeId", "personas", "modelPolicyRefs",
    "maxRepairAttempts", "phaseDag", "status", "createdAt",
  ], `${path}.run`);
  if (!Array.isArray(run["personas"])) throw new Error(`${path}.run.personas must be an array`);
  if (!Array.isArray(run["phaseDag"])) throw new Error(`${path}.run.phaseDag must be an array`);
  const personas = run["personas"].map((value, index) => {
    const personaPath = `${path}.run.personas[${index}]`;
    const persona = record(value, personaPath);
    exact(persona, ["personaId", "role", "name", "description", "capabilityTags"], personaPath);
    return {
      personaId: string(persona["personaId"], `${personaPath}.personaId`),
      role: enumValue(persona["role"], ["planner", "strategist", "specialist", "reviewer", "operator"] as const, `${personaPath}.role`),
      name: string(persona["name"], `${personaPath}.name`),
      description: string(persona["description"], `${personaPath}.description`),
      capabilityTags: stringArray(persona["capabilityTags"], `${personaPath}.capabilityTags`),
    };
  });
  const observation = record(parsed["observation"], `${path}.observation`);
  exact(observation, [
    "runId", "status", "nodeObservations", "sources", "intermediateArtifacts", "handoffs", "findings", "updatedAt",
  ], `${path}.observation`);
  if (!Array.isArray(observation["nodeObservations"])) throw new Error(`${path}.observation.nodeObservations must be an array`);
  if (!Array.isArray(observation["sources"])) throw new Error(`${path}.observation.sources must be an array`);
  if (!Array.isArray(observation["intermediateArtifacts"])) throw new Error(`${path}.observation.intermediateArtifacts must be an array`);
  if (!Array.isArray(observation["handoffs"])) throw new Error(`${path}.observation.handoffs must be an array`);
  if (!Array.isArray(observation["findings"])) throw new Error(`${path}.observation.findings must be an array`);
  const nodeObservations = observation["nodeObservations"].map((value, index) => {
    const nodePath = `${path}.observation.nodeObservations[${index}]`;
    const node = record(value, nodePath);
    exact(node, ["nodeId", "status", "attemptIds", "attemptRoutes", "progress", "usage", "outputRefs", "updatedAt"], nodePath);
    if (!Array.isArray(node["attemptRoutes"])) throw new Error(`${nodePath}.attemptRoutes must be an array`);
    const progress = record(node["progress"], `${nodePath}.progress`);
    exact(progress, ["completed", "total", "unit", "message"], `${nodePath}.progress`);
    return {
      nodeId: string(node["nodeId"], `${nodePath}.nodeId`),
      status: enumValue(node["status"], ["blocked", "queued", "running", "succeeded", "failed", "cancelled", "skipped"] as const, `${nodePath}.status`),
      attemptIds: stringArray(node["attemptIds"], `${nodePath}.attemptIds`),
      attemptRoutes: node["attemptRoutes"].map((route, routeIndex) => agentModelRoute(route, `${nodePath}.attemptRoutes[${routeIndex}]`)),
      progress: {
        completed: safeInteger(progress["completed"], `${nodePath}.progress.completed`),
        total: safeInteger(progress["total"], `${nodePath}.progress.total`, 1),
        unit: string(progress["unit"], `${nodePath}.progress.unit`),
        message: string(progress["message"], `${nodePath}.progress.message`),
      },
      usage: agentUsage(node["usage"], `${nodePath}.usage`),
      outputRefs: stringArray(node["outputRefs"], `${nodePath}.outputRefs`),
      updatedAt: string(node["updatedAt"], `${nodePath}.updatedAt`),
    };
  });
  const sources = observation["sources"].map((value, index) => {
    const sourcePath = `${path}.observation.sources[${index}]`;
    const source = record(value, sourcePath);
    exact(source, ["sourceRef", "nodeId", "uri", "title", "contentHash"], sourcePath);
    return {
      sourceRef: string(source["sourceRef"], `${sourcePath}.sourceRef`),
      nodeId: string(source["nodeId"], `${sourcePath}.nodeId`),
      uri: string(source["uri"], `${sourcePath}.uri`),
      title: string(source["title"], `${sourcePath}.title`),
      contentHash: string(source["contentHash"], `${sourcePath}.contentHash`),
    };
  });
  const handoffs = observation["handoffs"].map((value, index) => {
    const handoffPath = `${path}.observation.handoffs[${index}]`;
    const handoff = record(value, handoffPath);
    exact(handoff, ["handoffId", "fromNodeId", "toNodeId", "summary", "sourceRefs", "artifactRefs", "createdAt"], handoffPath);
    return {
      handoffId: string(handoff["handoffId"], `${handoffPath}.handoffId`),
      fromNodeId: string(handoff["fromNodeId"], `${handoffPath}.fromNodeId`),
      toNodeId: string(handoff["toNodeId"], `${handoffPath}.toNodeId`),
      summary: string(handoff["summary"], `${handoffPath}.summary`),
      sourceRefs: stringArray(handoff["sourceRefs"], `${handoffPath}.sourceRefs`),
      artifactRefs: stringArray(handoff["artifactRefs"], `${handoffPath}.artifactRefs`),
      createdAt: string(handoff["createdAt"], `${handoffPath}.createdAt`),
    };
  });
  return {
    projectId: string(parsed["projectId"], `${path}.projectId`),
    boardId: string(parsed["boardId"], `${path}.boardId`),
    taskId: string(parsed["taskId"], `${path}.taskId`),
    authorizedPhases: enumArray(parsed["authorizedPhases"], ["interpret", "spec", "code", "build", "test", "render", "critique", "repair", "package"] as const, `${path}.authorizedPhases`),
    run: {
      runId: string(run["runId"], `${path}.run.runId`),
      generationId: string(run["generationId"], `${path}.run.generationId`),
      recipeId: string(run["recipeId"], `${path}.run.recipeId`),
      providerId: string(run["providerId"], `${path}.run.providerId`),
      rootNodeId: string(run["rootNodeId"], `${path}.run.rootNodeId`),
      personas,
      modelPolicyRefs: stringArray(run["modelPolicyRefs"], `${path}.run.modelPolicyRefs`),
      maxRepairAttempts: safeInteger(run["maxRepairAttempts"], `${path}.run.maxRepairAttempts`),
      phaseDag: run["phaseDag"].map((node, index) => agentPhaseNode(node, `${path}.run.phaseDag[${index}]`)),
      status: enumValue(run["status"], ["planned", "running", "partial", "succeeded", "failed", "cancelled"] as const, `${path}.run.status`),
      createdAt: string(run["createdAt"], `${path}.run.createdAt`),
    },
    observationVersion: safeInteger(parsed["observationVersion"], `${path}.observationVersion`, 1),
    observation: {
      runId: string(observation["runId"], `${path}.observation.runId`),
      status: enumValue(observation["status"], ["planned", "running", "partial", "succeeded", "failed", "cancelled"] as const, `${path}.observation.status`),
      nodeObservations,
      sources,
      intermediateArtifacts: observation["intermediateArtifacts"].map((artifact, index) => agentArtifact(artifact, `${path}.observation.intermediateArtifacts[${index}]`)),
      handoffs,
      findings: observation["findings"].map((finding, index) => agentFinding(finding, `${path}.observation.findings[${index}]`)),
      updatedAt: string(observation["updatedAt"], `${path}.observation.updatedAt`),
    },
    createdBy: string(parsed["createdBy"], `${path}.createdBy`),
    createdAt: string(parsed["createdAt"], `${path}.createdAt`),
    updatedBy: string(parsed["updatedBy"], `${path}.updatedBy`),
    updatedAt: string(parsed["updatedAt"], `${path}.updatedAt`),
  };
}

function agentArtifactResult(value: unknown): AgentArtifactResult {
  const body = record(value, "response");
  exact(body, ["artifact", "payload"], "response");
  const payload = record(body["payload"], "response.payload");
  exact(payload, [
    "schemaVersion", "runId", "nodeId", "attemptId", "personaId", "route", "dependencyOutputRefs",
    "summary", "findings", "resolvedFindingIds",
  ], "response.payload");
  if (!Array.isArray(payload["findings"])) throw new Error("response.payload.findings must be an array");
  return {
    artifact: agentArtifact(body["artifact"], "response.artifact"),
    payload: {
      schemaVersion: safeInteger(payload["schemaVersion"], "response.payload.schemaVersion", 1),
      runId: string(payload["runId"], "response.payload.runId"),
      nodeId: string(payload["nodeId"], "response.payload.nodeId"),
      attemptId: string(payload["attemptId"], "response.payload.attemptId"),
      personaId: string(payload["personaId"], "response.payload.personaId"),
      route: agentModelRoute(payload["route"], "response.payload.route"),
      dependencyOutputRefs: stringArray(payload["dependencyOutputRefs"], "response.payload.dependencyOutputRefs"),
      summary: string(payload["summary"], "response.payload.summary"),
      findings: payload["findings"].map((finding, index) => agentFinding(finding, `response.payload.findings[${index}]`)),
      resolvedFindingIds: stringArray(payload["resolvedFindingIds"], "response.payload.resolvedFindingIds"),
    },
  };
}

function candidateSet(value: unknown): CandidateSet {
  const parsed = record(value, "candidateSet");
  exact(parsed, [
    "id", "taskId", "baseSnapshotId", "baseBoardSequence", "visibility", "completeness",
    "previewModeHint", "state", "revisionIds",
  ], "candidateSet");
  return {
    id: string(parsed["id"], "candidateSet.id"),
    taskId: string(parsed["taskId"], "candidateSet.taskId"),
    baseSnapshotId: string(parsed["baseSnapshotId"], "candidateSet.baseSnapshotId"),
    baseBoardSequence: safeInteger(parsed["baseBoardSequence"], "candidateSet.baseBoardSequence"),
    visibility: enumValue(parsed["visibility"], ["private", "shared"] as const, "candidateSet.visibility"),
    completeness: enumValue(parsed["completeness"], ["complete", "partial"] as const, "candidateSet.completeness"),
    previewModeHint: enumValue(parsed["previewModeHint"], ["overlay", "preview-branch"] as const, "candidateSet.previewModeHint"),
    state: enumValue(parsed["state"], ["draft", "ready", "discarded", "applied", "expired"] as const, "candidateSet.state"),
    revisionIds: stringArray(parsed["revisionIds"], "candidateSet.revisionIds"),
  };
}

function candidatePrecondition(value: unknown, path: string): CandidatePrecondition {
  const parsed = record(value, path);
  exact(parsed, ["entityType", "entityId", "expectedRevision", "expectedRevisionId", "expectedContentHash"], path);
  const expectedRevision = parsed["expectedRevision"] === undefined
    ? undefined
    : safeInteger(parsed["expectedRevision"], `${path}.expectedRevision`);
  const expectedRevisionId = optionalString(parsed["expectedRevisionId"], `${path}.expectedRevisionId`);
  const expectedContentHash = optionalString(parsed["expectedContentHash"], `${path}.expectedContentHash`);
  return {
    entityType: enumValue(parsed["entityType"], ["element", "artifact", "context", "designSystem", "board"] as const, `${path}.entityType`),
    entityId: string(parsed["entityId"], `${path}.entityId`),
    ...(expectedRevision === undefined ? {} : { expectedRevision }),
    ...(expectedRevisionId === undefined ? {} : { expectedRevisionId }),
    ...(expectedContentHash === undefined ? {} : { expectedContentHash }),
  };
}

function candidateOperation(value: unknown, path: string): CandidateOperationSummary {
  const parsed = record(value, path);
  jsonValue(parsed, path);
  const directElementId = typeof parsed["elementId"] === "string" ? [parsed["elementId"]] : [];
  const createdElementId = typeof parsed["element"] === "object" && parsed["element"] !== null
    && typeof record(parsed["element"], `${path}.element`)["id"] === "string"
    ? [record(parsed["element"], `${path}.element`)["id"] as string]
    : [];
  const transformElementIds = Array.isArray(parsed["transforms"])
    ? parsed["transforms"].flatMap((transform, index) => {
        const item = record(transform, `${path}.transforms[${index}]`);
        return typeof item["elementId"] === "string" ? [item["elementId"]] : [];
      })
    : [];
  const deletedElementIds = Array.isArray(parsed["elementIds"])
    ? parsed["elementIds"].flatMap((elementId) => typeof elementId === "string" ? [elementId] : [])
    : [];
  return {
    operationId: string(parsed["operationId"], `${path}.operationId`),
    schemaVersion: safeInteger(parsed["schemaVersion"], `${path}.schemaVersion`, 1),
    type: string(parsed["type"], `${path}.type`),
    targetElementIds: [...new Set([...directElementId, ...createdElementId, ...transformElementIds, ...deletedElementIds])],
  };
}

function candidateRevision(value: unknown, path: string): CandidateRevisionView {
  const parsed = record(value, path);
  exact(parsed, [
    "id", "candidateSetId", "revisionNumber", "parentRevisionId", "proposedOperations",
    "proposedArtifactRevisions", "preconditions", "previewRefs", "validation", "provenance",
  ], path);
  if (!Array.isArray(parsed["proposedOperations"])) throw new Error(`${path}.proposedOperations must be an array`);
  if (!Array.isArray(parsed["preconditions"])) throw new Error(`${path}.preconditions must be an array`);
  if (!Array.isArray(parsed["proposedArtifactRevisions"])) throw new Error(`${path}.proposedArtifactRevisions must be an array`);
  const proposedArtifactRevisions = parsed["proposedArtifactRevisions"].map((item, index) => {
    const artifactPath = `${path}.proposedArtifactRevisions[${index}]`;
    const artifact = record(item, artifactPath);
    exact(artifact, ["proposedRevisionId", "artifactId", "baseArtifactRevisionId", "recipeKind", "contentHash"], artifactPath);
    const baseArtifactRevisionId = optionalString(artifact["baseArtifactRevisionId"], `${artifactPath}.baseArtifactRevisionId`);
    return {
      proposedRevisionId: string(artifact["proposedRevisionId"], `${artifactPath}.proposedRevisionId`),
      artifactId: string(artifact["artifactId"], `${artifactPath}.artifactId`),
      ...(baseArtifactRevisionId === undefined ? {} : { baseArtifactRevisionId }),
      recipeKind: string(artifact["recipeKind"], `${artifactPath}.recipeKind`),
      contentHash: string(artifact["contentHash"], `${artifactPath}.contentHash`),
    };
  });
  const previewRefs = stringArray(parsed["previewRefs"], `${path}.previewRefs`);
  jsonObject(parsed["validation"], `${path}.validation`);
  jsonObject(parsed["provenance"], `${path}.provenance`);
  const parentRevisionId = optionalString(parsed["parentRevisionId"], `${path}.parentRevisionId`);
  return {
    id: string(parsed["id"], `${path}.id`),
    candidateSetId: string(parsed["candidateSetId"], `${path}.candidateSetId`),
    revisionNumber: safeInteger(parsed["revisionNumber"], `${path}.revisionNumber`, 1),
    ...(parentRevisionId === undefined ? {} : { parentRevisionId }),
    proposedOperations: parsed["proposedOperations"].map((item, index) => candidateOperation(item, `${path}.proposedOperations[${index}]`)),
    proposedArtifactRevisions,
    preconditions: parsed["preconditions"].map((item, index) => candidatePrecondition(item, `${path}.preconditions[${index}]`)),
    previewRefs,
  };
}

function candidatePreview(value: unknown): CandidatePreview {
  const parsed = record(value, "preview");
  exact(parsed, ["candidateSetId", "baseBoardSequence", "currentBoardSequence", "verdict", "drifts"], "preview");
  if (!Array.isArray(parsed["drifts"])) throw new Error("preview.drifts must be an array");
  return {
    candidateSetId: string(parsed["candidateSetId"], "preview.candidateSetId"),
    baseBoardSequence: safeInteger(parsed["baseBoardSequence"], "preview.baseBoardSequence"),
    currentBoardSequence: safeInteger(parsed["currentBoardSequence"], "preview.currentBoardSequence"),
    verdict: enumValue(parsed["verdict"], ["clean", "stale"] as const, "preview.verdict"),
    drifts: parsed["drifts"].map((item, index) => {
      const path = `preview.drifts[${index}]`;
      const drift = record(item, path);
      exact(drift, ["kind", "entityType", "entityId", "expected", "current"], path);
      const expected = drift["expected"];
      const current = drift["current"];
      if (typeof expected !== "string" && !Number.isSafeInteger(expected)) throw new Error(`${path}.expected is invalid`);
      if (current !== null && typeof current !== "string" && !Number.isSafeInteger(current)) throw new Error(`${path}.current is invalid`);
      return {
        kind: enumValue(drift["kind"], ["base_sequence_drift", "entity_absent", "revision_drift", "revision_id_drift", "content_hash_drift"] as const, `${path}.kind`),
        entityType: enumValue(drift["entityType"], ["element", "artifact", "context", "designSystem", "board"] as const, `${path}.entityType`),
        entityId: string(drift["entityId"], `${path}.entityId`),
        expected: expected as number | string,
        current: current as number | string | null,
      };
    }),
  };
}

function candidateArtifactDiff(value: unknown, path: string): CandidateArtifactDiff {
  const parsed = record(value, path);
  exact(parsed, ["artifactId", "baseRevisionId", "proposedRevisionId", "changedPageIds", "changes"], path);
  if (!Array.isArray(parsed["changes"])) throw new Error(`${path}.changes must be an array`);
  return {
    artifactId: string(parsed["artifactId"], `${path}.artifactId`),
    baseRevisionId: string(parsed["baseRevisionId"], `${path}.baseRevisionId`),
    proposedRevisionId: string(parsed["proposedRevisionId"], `${path}.proposedRevisionId`),
    changedPageIds: stringArray(parsed["changedPageIds"], `${path}.changedPageIds`),
    changes: parsed["changes"].map((item, index) => {
      const changePath = `${path}.changes[${index}]`;
      const change = record(item, changePath);
      exact(change, ["objectId", "pageId", "objectType", "change", "changedFields"], changePath);
      const pageId = optionalString(change["pageId"], `${changePath}.pageId`);
      return {
        objectId: string(change["objectId"], `${changePath}.objectId`),
        ...(pageId === undefined ? {} : { pageId }),
        objectType: enumValue(change["objectType"], ["prototype", "page", "node", "edge"] as const, `${changePath}.objectType`),
        change: enumValue(change["change"], ["added", "removed", "modified"] as const, `${changePath}.change`),
        changedFields: stringArray(change["changedFields"], `${changePath}.changedFields`),
      };
    }),
  };
}

function conflictReport(value: unknown): CandidateConflictReport {
  const parsed = record(value, "report");
  exact(parsed, ["conflicts"], "report");
  if (!Array.isArray(parsed["conflicts"])) throw new Error("report.conflicts must be an array");
  return {
    conflicts: parsed["conflicts"].map((item, index) => {
      const path = `report.conflicts[${index}]`;
      const conflict = record(item, path);
      exact(conflict, ["kind", "operationId", "elementId", "detail"], path);
      const elementId = optionalString(conflict["elementId"], `${path}.elementId`);
      return {
        kind: enumValue(conflict["kind"], ["base_sequence_drift", "element_revision_drift", "target_deleted", "precondition_mismatch"] as const, `${path}.kind`),
        operationId: string(conflict["operationId"], `${path}.operationId`),
        ...(elementId === undefined ? {} : { elementId }),
        detail: jsonObject(conflict["detail"], `${path}.detail`),
      };
    }),
  };
}

function rejection(value: unknown, status: number): LifecycleApiError {
  const body = record(value, "errorBody");
  if (body["error"] !== undefined) {
    exact(body, ["error"], "errorBody");
    if (status === 401 && body["error"] === "authentication_required") return new LifecycleApiError(status, "authentication_required", "Sign in to continue.");
    if (status === 404 && body["error"] === "not_found") return new LifecycleApiError(status, "not_found", "The requested item was not found.");
    const error = record(body["error"], "error");
    exact(error, ["code", "message"], "error");
    return new LifecycleApiError(status, string(error["code"], "error.code"), string(error["message"], "error.message"));
  }
  exact(body, ["rejection"], "errorBody");
  const parsed = record(body["rejection"], "rejection");
  exact(parsed, ["code", "message", "path", "detail"], "rejection");
  const path = optionalString(parsed["path"], "rejection.path");
  const detail = parsed["detail"] === undefined ? undefined : jsonObject(parsed["detail"], "rejection.detail");
  return new LifecycleApiError(
    status,
    string(parsed["code"], "rejection.code"),
    string(parsed["message"], "rejection.message"),
    path === undefined ? detail : { ...(detail ?? {}), path },
  );
}

async function json(response: Pick<Response, "json">): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new LifecycleApiError(500, "invalid_response", "The server returned invalid JSON.");
  }
}

function pathSegment(value: string): string {
  if (value.trim().length === 0) throw new Error("Route identifiers must be non-empty");
  return encodeURIComponent(value.trim());
}

export function createLifecycleApi(fetcher: FetchLike = fetch): LifecycleApi {
  const request = async (path: string, init?: RequestInit): Promise<unknown> => {
    const response = await fetcher(path, {
      ...init,
      headers: init?.body === undefined ? init?.headers : { "content-type": "application/json", ...init.headers },
    });
    const body = await json(response);
    if (!response.ok) throw rejection(body, response.status);
    return body;
  };
  const taskResponse = (value: unknown): DurableTaskAttempt => {
    const body = record(value, "response");
    exact(body, ["taskAttempt"], "response");
    return durableTaskAttempt(body["taskAttempt"]);
  };
  return {
    async createTask(boardId, input) {
      return taskResponse(await request(`/api/boards/${pathSegment(boardId)}/agent-tasks`, {
        method: "POST",
        body: JSON.stringify(input),
      }));
    },
    async getTask(boardId, taskId, signal) {
      return taskResponse(await request(`/api/boards/${pathSegment(boardId)}/agent-tasks/${pathSegment(taskId)}`, signal === undefined ? undefined : { signal }));
    },
    async listEvents(boardId, taskId, afterSequence, signal) {
      const suffix = afterSequence === undefined ? "" : `?afterSequence=${safeInteger(afterSequence, "afterSequence")}`;
      const body = record(await request(`/api/boards/${pathSegment(boardId)}/agent-tasks/${pathSegment(taskId)}/events${suffix}`, signal === undefined ? undefined : { signal }), "response");
      exact(body, ["events", "nextAfterSequence"], "response");
      if (!Array.isArray(body["events"])) throw new Error("response.events must be an array");
      const next = body["nextAfterSequence"];
      if (next !== null && !Number.isSafeInteger(next)) throw new Error("response.nextAfterSequence is invalid");
      return { events: body["events"].map(lifecycleEvent), nextAfterSequence: next as number | null };
    },
    async listCandidateSets(boardId, taskId, signal) {
      const body = record(await request(`/api/boards/${pathSegment(boardId)}/agent-tasks/${pathSegment(taskId)}/candidate-sets`, signal === undefined ? undefined : { signal }), "response");
      exact(body, ["candidateSets"], "response");
      if (!Array.isArray(body["candidateSets"])) throw new Error("response.candidateSets must be an array");
      return body["candidateSets"].map(candidateSet);
    },
    async listOrchestrationRuns(boardId, taskId, signal) {
      const body = record(await request(`/api/boards/${pathSegment(boardId)}/agent-tasks/${pathSegment(taskId)}/orchestration-runs`, signal === undefined ? undefined : { signal }), "response");
      exact(body, ["runs"], "response");
      if (!Array.isArray(body["runs"])) throw new Error("response.runs must be an array");
      return body["runs"].map((run, index) => agentOrchestrationRun(run, `response.runs[${index}]`));
    },
    async getOrchestrationRun(boardId, taskId, runId) {
      const body = record(await request(`/api/boards/${pathSegment(boardId)}/agent-tasks/${pathSegment(taskId)}/orchestration-runs/${pathSegment(runId)}`), "response");
      exact(body, ["run"], "response");
      return agentOrchestrationRun(body["run"], "response.run");
    },
    async readOrchestrationArtifact(boardId, taskId, runId, artifactRef) {
      return agentArtifactResult(await request(`/api/boards/${pathSegment(boardId)}/agent-tasks/${pathSegment(taskId)}/orchestration-runs/${pathSegment(runId)}/artifacts/${pathSegment(artifactRef)}`));
    },
    async previewCandidate(boardId, candidateSetId) {
      const body = record(await request(`/api/boards/${pathSegment(boardId)}/candidate-sets/${pathSegment(candidateSetId)}/preview`), "response");
      exact(body, ["candidateSet", "revisions", "preview", "artifactDiffs"], "response");
      if (!Array.isArray(body["revisions"])) throw new Error("response.revisions must be an array");
      if (!Array.isArray(body["artifactDiffs"])) throw new Error("response.artifactDiffs must be an array");
      return {
        candidateSet: candidateSet(body["candidateSet"]),
        revisions: body["revisions"].map((item, index) => candidateRevision(item, `response.revisions[${index}]`)),
        preview: candidatePreview(body["preview"]),
        artifactDiffs: body["artifactDiffs"].map((item, index) => candidateArtifactDiff(item, `response.artifactDiffs[${index}]`)),
      };
    },
    async applyCandidate(boardId, candidateSetId, input) {
      const response = await fetcher(`/api/boards/${pathSegment(boardId)}/candidate-sets/${pathSegment(candidateSetId)}/apply`, {
        method: "POST",
        headers: { "content-type": "application/json", ...NATIVE_ARTIFACT_HEADERS },
        body: JSON.stringify({
          idempotencyKey: string(input.idempotencyKey, "idempotencyKey"),
          expectedBaseBoardSequence: safeInteger(input.expectedBaseBoardSequence, "expectedBaseBoardSequence"),
        }),
      });
      const body = record(await json(response), "response");
      if (!response.ok && response.status !== 409) throw rejection(body, response.status);
      if (response.status === 409) {
        exact(body, ["report"], "response");
        return { status: "conflict", report: conflictReport(body["report"]) };
      }
      exact(body, ["result"], "response");
      const result = record(body["result"], "result");
      exact(result, ["status", "transactionId", "appliedRevisionIds"], "result");
      if (result["status"] !== "applied") throw new Error("result.status must be applied");
      return {
        status: "applied",
        transactionId: string(result["transactionId"], "result.transactionId"),
        appliedRevisionIds: stringArray(result["appliedRevisionIds"], "result.appliedRevisionIds"),
      };
    },
    async retryTask(boardId, taskId, expectedVersion) {
      return taskResponse(await request(`/api/boards/${pathSegment(boardId)}/agent-tasks/${pathSegment(taskId)}/retry`, {
        method: "POST",
        body: JSON.stringify({ expectedVersion: safeInteger(expectedVersion, "expectedVersion", 1) }),
      }));
    },
    async cancelTask(boardId, taskId, expectedVersion) {
      return taskResponse(await request(`/api/boards/${pathSegment(boardId)}/agent-tasks/${pathSegment(taskId)}/cancel`, {
        method: "POST",
        body: JSON.stringify({ expectedVersion: safeInteger(expectedVersion, "expectedVersion", 1) }),
      }));
    },
  };
}
