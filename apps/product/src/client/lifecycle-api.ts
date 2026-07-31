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

export interface LifecycleApi {
  createTask(boardId: string, input: CreateTaskInput): Promise<DurableTaskAttempt>;
  getTask(boardId: string, taskId: string): Promise<DurableTaskAttempt>;
  listEvents(boardId: string, taskId: string, afterSequence?: number): Promise<EventsResult>;
  listCandidateSets(boardId: string, taskId: string): Promise<CandidateSet[]>;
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
    "id", "projectId", "boardId", "actorId", "capability", "structuredIntent", "rawPromptRef",
    "selectionProjection", "contextRevisionId", "designSystemRevisionId", "baseBoardRevision",
    "visibility", "status", "createdAt",
  ], "task");
  return {
    id: string(parsed["id"], "task.id"),
    projectId: string(parsed["projectId"], "task.projectId"),
    boardId: string(parsed["boardId"], "task.boardId"),
    actorId: string(parsed["actorId"], "task.actorId"),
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
    async getTask(boardId, taskId) {
      return taskResponse(await request(`/api/boards/${pathSegment(boardId)}/agent-tasks/${pathSegment(taskId)}`));
    },
    async listEvents(boardId, taskId, afterSequence) {
      const suffix = afterSequence === undefined ? "" : `?afterSequence=${safeInteger(afterSequence, "afterSequence")}`;
      const body = record(await request(`/api/boards/${pathSegment(boardId)}/agent-tasks/${pathSegment(taskId)}/events${suffix}`), "response");
      exact(body, ["events", "nextAfterSequence"], "response");
      if (!Array.isArray(body["events"])) throw new Error("response.events must be an array");
      const next = body["nextAfterSequence"];
      if (next !== null && !Number.isSafeInteger(next)) throw new Error("response.nextAfterSequence is invalid");
      return { events: body["events"].map(lifecycleEvent), nextAfterSequence: next as number | null };
    },
    async listCandidateSets(boardId, taskId) {
      const body = record(await request(`/api/boards/${pathSegment(boardId)}/agent-tasks/${pathSegment(taskId)}/candidate-sets`), "response");
      exact(body, ["candidateSets"], "response");
      if (!Array.isArray(body["candidateSets"])) throw new Error("response.candidateSets must be an array");
      return body["candidateSets"].map(candidateSet);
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
        headers: { "content-type": "application/json" },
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
