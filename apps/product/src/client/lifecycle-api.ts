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
  pinnedContextRevisionId: string;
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
  exact(parsed, ["selectedElementIds", "pinnedContextRevisionId", "allowedOperationTypes"], "selectionProjection");
  return {
    selectedElementIds: stringArray(parsed["selectedElementIds"], "selectionProjection.selectedElementIds"),
    pinnedContextRevisionId: string(parsed["pinnedContextRevisionId"], "selectionProjection.pinnedContextRevisionId"),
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

function rejection(value: unknown, status: number): LifecycleApiError {
  const body = record(value, "errorBody");
  exact(body, ["rejection"], "errorBody");
  const parsed = record(body["rejection"], "rejection");
  exact(parsed, ["code", "message", "detail"], "rejection");
  return new LifecycleApiError(
    status,
    string(parsed["code"], "rejection.code"),
    string(parsed["message"], "rejection.message"),
    parsed["detail"] === undefined ? undefined : jsonObject(parsed["detail"], "rejection.detail"),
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
