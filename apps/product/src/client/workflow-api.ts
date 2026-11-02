import {
  WORKFLOW_CONTEXT_KINDS,
  validateWorkflowGraphDocument,
  type WorkflowBlockAttemptSnapshot,
  type WorkflowBlockRunSnapshot,
  type WorkflowGraphDocument,
  type WorkflowBranchDecision,
  type WorkflowModelRoute,
  type WorkflowRunEvent,
  type WorkflowRunSnapshot,
} from "@societas/workflow-graph/client";

export class WorkflowApiError extends Error {
  constructor(readonly code: string, message: string, readonly status: number) {
    super(message);
    this.name = "WorkflowApiError";
  }
}

export interface WorkflowApi {
  listGraphs(projectId: string): Promise<WorkflowGraphDocument[]>;
  createGraph(
    projectId: string,
    input: Pick<WorkflowGraphDocument, "blocks" | "edges"> & { idempotencyKey: string },
  ): Promise<WorkflowGraphDocument>;
  saveGraph(
    projectId: string,
    graph: WorkflowGraphDocument,
    idempotencyKey: string,
  ): Promise<WorkflowGraphDocument>;
  startRun(projectId: string, graphId: string, idempotencyKey: string): Promise<WorkflowRunSnapshot>;
  listSchedules(projectId: string, graphId?: string): Promise<WorkflowSchedule[]>;
  getSchedule(projectId: string, scheduleId: string): Promise<WorkflowSchedule>;
  createSchedule(projectId: string, graphId: string, input: CreateWorkflowScheduleInput): Promise<WorkflowSchedule>;
  pauseSchedule(projectId: string, scheduleId: string): Promise<WorkflowSchedule>;
  resumeSchedule(projectId: string, scheduleId: string): Promise<WorkflowSchedule>;
  listScheduleTriggers(projectId: string, scheduleId: string): Promise<{ schedule: WorkflowSchedule; triggers: WorkflowScheduleTrigger[] }>;
  getRun(projectId: string, runId: string): Promise<WorkflowRunSnapshot>;
  listRunEvents(projectId: string, runId: string, afterSequence?: number): Promise<WorkflowRunEvent[]>;
  listBranchRuns(projectId: string, baseRunId: string): Promise<WorkflowRunSnapshot[]>;
  cancelRun(projectId: string, runId: string, idempotencyKey: string): Promise<WorkflowRunSnapshot>;
  retryRun(projectId: string, runId: string, idempotencyKey: string): Promise<WorkflowRunSnapshot>;
  listModels(projectId: string): Promise<WorkflowRuntimeConfiguration>;
  uploadImage(
    projectId: string,
    file: Pick<File, "name" | "type" | "arrayBuffer">,
    idempotencyKey: string,
  ): Promise<WorkflowImageAsset>;
  listResearchSources(projectId: string): Promise<WorkflowResearchSourceOption[]>;
  rerun(
    projectId: string,
    runId: string,
    input: { idempotencyKey: string; rootBlockId: string; rerunMode: "local" | "downstream"; modelId?: string },
  ): Promise<WorkflowRunSnapshot>;
  compareRun(projectId: string, runId: string): Promise<WorkflowBranchComparison>;
  decideBranch(projectId: string, runId: string, decision: "promote" | "discard", idempotencyKey: string): Promise<WorkflowBranchDecision>;
}

export interface WorkflowResearchSourceOption {
  sourceId: string;
  revisionId: string;
  kind: "note" | "file" | "web_page" | "youtube_transcript" | "folder_synthesis";
  title: string;
}

export type WorkflowScheduleCadence =
  | { kind: "daily"; timeOfDay: string; timeZone: string }
  | { kind: "weekly"; daysOfWeek: number[]; timeOfDay: string; timeZone: string }
  | { kind: "custom"; intervalMinutes: number; startsAt: string };

export interface CreateWorkflowScheduleInput {
  name: string;
  cadence: WorkflowScheduleCadence;
  policy?: { maxParallelism: number; maxAttemptsPerBlock: number };
  idempotencyKey: string;
}

export interface WorkflowSchedule {
  projectId: string;
  scheduleId: string;
  graphId: string;
  name: string;
  cadence: WorkflowScheduleCadence;
  policy: { maxParallelism: number; maxAttemptsPerBlock: number };
  status: "active" | "paused";
  nextRunAt: string;
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
  lastTriggeredAt?: string;
  lastRunId?: string;
  pausedBy?: string;
  pausedAt?: string;
}

export interface WorkflowScheduleTrigger {
  projectId: string;
  scheduleId: string;
  triggerId: string;
  scheduledFor: string;
  triggeredAt: string;
  status: "run_created" | "failed";
  graphVersion?: number;
  runId?: string;
  errorCode?: string;
}

export interface WorkflowRuntimeConfiguration {
  models: WorkflowModelRoute[];
  capabilities: {
    imageGeneration: { enabled: boolean; modelId?: string };
  };
}

export interface WorkflowImageAsset {
  artifactId: string;
  revisionId: string;
  revisionNumber: number;
  contentUrl: string;
  mediaType: "image/png" | "image/jpeg" | "image/webp" | "image/svg+xml";
  width: number;
  height: number;
  sizeBytes: number;
  contentHash: string;
}

export interface WorkflowBranchBlockComparison {
  blockId: string;
  outcome: "reused" | "incomplete" | "unchanged" | "changed";
  baseOutputs?: unknown[];
  branchOutputs?: unknown[];
}

export interface WorkflowBranchComparison {
  branchId: string;
  baseRunId: string;
  branchRunId: string;
  rootBlockId: string;
  rerunMode: "local" | "downstream";
  modelRoute?: WorkflowModelRoute;
  decision?: WorkflowBranchDecision;
  blocks: WorkflowBranchBlockComparison[];
}

type Fetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
type JsonRecord = Record<string, unknown>;

function record(value: unknown, path: string): JsonRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${path} must be an object`);
  }
  return value as JsonRecord;
}

function exact(value: JsonRecord, fields: readonly string[], path: string): void {
  const allowed = new Set(fields);
  const unexpected = Reflect.ownKeys(value).find(
    (field) => typeof field !== "string" || !allowed.has(field),
  );
  if (unexpected !== undefined) throw new Error(`${path} contains an unsupported field`);
}

function string(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) throw new Error(`${path} must be a non-empty string`);
  return value;
}

function safeInteger(value: unknown, path: string, minimum = 0): number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum) {
    throw new Error(`${path} must be a safe integer >= ${minimum}`);
  }
  return value as number;
}

function enumValue<const T extends readonly string[]>(value: unknown, values: T, path: string): T[number] {
  const item = string(value, path);
  if (!values.includes(item)) throw new Error(`${path} is unsupported`);
  return item as T[number];
}

function timestamp(value: unknown, path: string): string {
  const item = string(value, path);
  if (Number.isNaN(Date.parse(item))) throw new Error(`${path} must be an ISO timestamp`);
  return item;
}

function optionalTimestamp(value: unknown, path: string): string | undefined {
  return value === undefined ? undefined : timestamp(value, path);
}

function jsonValue(value: unknown, path: string): void {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number" && Number.isFinite(value)) return;
  if (Array.isArray(value)) {
    value.forEach((item, index) => jsonValue(item, `${path}[${index}]`));
    return;
  }
  const item = record(value, path);
  for (const [key, nested] of Object.entries(item)) jsonValue(nested, `${path}.${key}`);
}

function outputs(value: unknown, path: string): void {
  if (!Array.isArray(value)) throw new Error(`${path} must be an array`);
  value.forEach((candidate, index) => {
    const output = record(candidate, `${path}[${index}]`);
    exact(output, ["portId", "context"], `${path}[${index}]`);
    string(output["portId"], `${path}[${index}].portId`);
    const context = record(output["context"], `${path}[${index}].context`);
    exact(context, ["kind", "value"], `${path}[${index}].context`);
    enumValue(context["kind"], WORKFLOW_CONTEXT_KINDS, `${path}[${index}].context.kind`);
    jsonValue(context["value"], `${path}[${index}].context.value`);
  });
}

function imageAsset(value: unknown, path: string): WorkflowImageAsset {
  const item = record(value, path);
  const allowed = ["schemaVersion", "artifactId", "revisionId", "revisionNumber", "contentUrl", "mediaType", "width", "height", "sizeBytes", "contentHash", "recipe", "provenance", "createdAt"];
  exact(item, allowed, path);
  if (item["schemaVersion"] !== 1) throw new Error(`${path}.schemaVersion is unsupported`);
  const mediaType = enumValue(item["mediaType"], ["image/png", "image/jpeg", "image/webp", "image/svg+xml"] as const, `${path}.mediaType`);
  const contentUrl = string(item["contentUrl"], `${path}.contentUrl`);
  if (!contentUrl.startsWith("/api/projects/")) throw new Error(`${path}.contentUrl is invalid`);
  const contentHash = string(item["contentHash"], `${path}.contentHash`);
  if (!/^sha256:[a-f0-9]{64}$/u.test(contentHash)) throw new Error(`${path}.contentHash is invalid`);
  jsonValue(item["recipe"], `${path}.recipe`);
  jsonValue(item["provenance"], `${path}.provenance`);
  timestamp(item["createdAt"], `${path}.createdAt`);
  return {
    artifactId: string(item["artifactId"], `${path}.artifactId`),
    revisionId: string(item["revisionId"], `${path}.revisionId`),
    revisionNumber: safeInteger(item["revisionNumber"], `${path}.revisionNumber`, 1),
    contentUrl,
    mediaType,
    width: safeInteger(item["width"], `${path}.width`, 1),
    height: safeInteger(item["height"], `${path}.height`, 1),
    sizeBytes: safeInteger(item["sizeBytes"], `${path}.sizeBytes`, 1),
    contentHash,
  };
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 32_768) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(bytes.length, offset + 32_768)));
  }
  return btoa(binary);
}

function runError(value: unknown, path: string): void {
  const error = record(value, path);
  exact(error, ["code", "message", "retryable"], path);
  string(error["code"], `${path}.code`);
  string(error["message"], `${path}.message`);
  if (typeof error["retryable"] !== "boolean") throw new Error(`${path}.retryable must be boolean`);
}

function attempt(value: unknown, path: string): WorkflowBlockAttemptSnapshot {
  const item = record(value, path);
  exact(item, ["attemptNumber", "status", "startedAt", "finishedAt", "outputs", "error"], path);
  safeInteger(item["attemptNumber"], `${path}.attemptNumber`, 1);
  enumValue(item["status"], ["running", "succeeded", "failed", "cancelled"] as const, `${path}.status`);
  timestamp(item["startedAt"], `${path}.startedAt`);
  optionalTimestamp(item["finishedAt"], `${path}.finishedAt`);
  if (item["outputs"] !== undefined) outputs(item["outputs"], `${path}.outputs`);
  if (item["error"] !== undefined) runError(item["error"], `${path}.error`);
  return structuredClone(item) as unknown as WorkflowBlockAttemptSnapshot;
}

function blockRun(value: unknown, path: string): WorkflowBlockRunSnapshot {
  const item = record(value, path);
  exact(item, ["blockId", "status", "attempts", "reusedFrom"], path);
  string(item["blockId"], `${path}.blockId`);
  enumValue(item["status"], ["pending", "running", "succeeded", "failed", "cancelled"] as const, `${path}.status`);
  if (!Array.isArray(item["attempts"])) throw new Error(`${path}.attempts must be an array`);
  item["attempts"].forEach((candidate, index) => attempt(candidate, `${path}.attempts[${index}]`));
  if (item["reusedFrom"] !== undefined) {
    const reused = record(item["reusedFrom"], `${path}.reusedFrom`);
    exact(reused, ["sourceRunId", "sourceAttemptNumber", "outputs"], `${path}.reusedFrom`);
    string(reused["sourceRunId"], `${path}.reusedFrom.sourceRunId`);
    if (reused["sourceAttemptNumber"] !== undefined) safeInteger(reused["sourceAttemptNumber"], `${path}.reusedFrom.sourceAttemptNumber`, 1);
    outputs(reused["outputs"], `${path}.reusedFrom.outputs`);
  }
  return structuredClone(item) as unknown as WorkflowBlockRunSnapshot;
}

function modelRoute(value: unknown, path: string): WorkflowModelRoute {
  const item = record(value, path);
  exact(item, ["providerId", "modelId", "displayName"], path);
  string(item["providerId"], `${path}.providerId`);
  string(item["modelId"], `${path}.modelId`);
  string(item["displayName"], `${path}.displayName`);
  return structuredClone(item) as unknown as WorkflowModelRoute;
}

function branchDecision(value: unknown, path: string): WorkflowBranchDecision {
  const item = record(value, path);
  exact(item, ["decisionId", "projectId", "branchId", "runId", "decision", "decidedBy", "decidedAt"], path);
  string(item["decisionId"], `${path}.decisionId`);
  string(item["projectId"], `${path}.projectId`);
  string(item["branchId"], `${path}.branchId`);
  string(item["runId"], `${path}.runId`);
  enumValue(item["decision"], ["promoted", "discarded"] as const, `${path}.decision`);
  string(item["decidedBy"], `${path}.decidedBy`);
  timestamp(item["decidedAt"], `${path}.decidedAt`);
  return structuredClone(item) as unknown as WorkflowBranchDecision;
}

function runRecord(value: unknown, path: string): void {
  const item = record(value, path);
  exact(item, [
    "runId", "projectId", "graphId", "graphVersion", "policy", "branch", "createdBy", "createdAt",
  ], path);
  string(item["runId"], `${path}.runId`);
  string(item["projectId"], `${path}.projectId`);
  string(item["graphId"], `${path}.graphId`);
  safeInteger(item["graphVersion"], `${path}.graphVersion`, 1);
  const policy = record(item["policy"], `${path}.policy`);
  exact(policy, ["maxParallelism", "maxAttemptsPerBlock"], `${path}.policy`);
  safeInteger(policy["maxParallelism"], `${path}.policy.maxParallelism`, 1);
  safeInteger(policy["maxAttemptsPerBlock"], `${path}.policy.maxAttemptsPerBlock`, 1);
  if (item["branch"] !== undefined) {
    const branch = record(item["branch"], `${path}.branch`);
    exact(branch, ["branchId", "baseRunId", "rootBlockId", "rerunMode", "reusedBlocks", "modelRoute"], `${path}.branch`);
    string(branch["branchId"], `${path}.branch.branchId`);
    string(branch["baseRunId"], `${path}.branch.baseRunId`);
    string(branch["rootBlockId"], `${path}.branch.rootBlockId`);
    enumValue(branch["rerunMode"], ["local", "downstream"] as const, `${path}.branch.rerunMode`);
    if (!Array.isArray(branch["reusedBlocks"])) throw new Error(`${path}.branch.reusedBlocks must be an array`);
    branch["reusedBlocks"].forEach((candidate, index) => {
      const reused = record(candidate, `${path}.branch.reusedBlocks[${index}]`);
      exact(reused, ["blockId", "sourceRunId", "sourceAttemptNumber", "outputs"], `${path}.branch.reusedBlocks[${index}]`);
      string(reused["blockId"], `${path}.branch.reusedBlocks[${index}].blockId`);
      string(reused["sourceRunId"], `${path}.branch.reusedBlocks[${index}].sourceRunId`);
      if (reused["sourceAttemptNumber"] !== undefined) safeInteger(reused["sourceAttemptNumber"], `${path}.branch.reusedBlocks[${index}].sourceAttemptNumber`, 1);
      outputs(reused["outputs"], `${path}.branch.reusedBlocks[${index}].outputs`);
    });
    if (branch["modelRoute"] !== undefined) modelRoute(branch["modelRoute"], `${path}.branch.modelRoute`);
  }
  string(item["createdBy"], `${path}.createdBy`);
  timestamp(item["createdAt"], `${path}.createdAt`);
}

function snapshot(value: unknown): WorkflowRunSnapshot {
  const item = record(value, "response.snapshot");
  exact(item, [
    "run", "status", "highWaterSequence", "blocks", "startedAt", "cancelRequestedAt",
    "finishedAt", "failureReason",
  ], "response.snapshot");
  runRecord(item["run"], "response.snapshot.run");
  enumValue(item["status"], ["queued", "running", "succeeded", "failed", "cancelled"] as const, "response.snapshot.status");
  safeInteger(item["highWaterSequence"], "response.snapshot.highWaterSequence");
  if (!Array.isArray(item["blocks"])) throw new Error("response.snapshot.blocks must be an array");
  item["blocks"].forEach((candidate, index) => blockRun(candidate, `response.snapshot.blocks[${index}]`));
  optionalTimestamp(item["startedAt"], "response.snapshot.startedAt");
  optionalTimestamp(item["cancelRequestedAt"], "response.snapshot.cancelRequestedAt");
  optionalTimestamp(item["finishedAt"], "response.snapshot.finishedAt");
  if (item["failureReason"] !== undefined) string(item["failureReason"], "response.snapshot.failureReason");
  return structuredClone(item) as unknown as WorkflowRunSnapshot;
}

function scheduleCadence(value: unknown, path: string): WorkflowScheduleCadence {
  const item = record(value, path);
  const kind = enumValue(item["kind"], ["daily", "weekly", "custom"] as const, `${path}.kind`);
  if (kind === "daily") {
    exact(item, ["kind", "timeOfDay", "timeZone"], path);
    return { kind, timeOfDay: string(item["timeOfDay"], `${path}.timeOfDay`), timeZone: string(item["timeZone"], `${path}.timeZone`) };
  }
  if (kind === "weekly") {
    exact(item, ["kind", "daysOfWeek", "timeOfDay", "timeZone"], path);
    if (!Array.isArray(item["daysOfWeek"]) || item["daysOfWeek"].length === 0) throw new Error(`${path}.daysOfWeek must be a non-empty array`);
    return {
      kind,
      daysOfWeek: item["daysOfWeek"].map((day, index) => safeInteger(day, `${path}.daysOfWeek[${index}]`, 1)),
      timeOfDay: string(item["timeOfDay"], `${path}.timeOfDay`),
      timeZone: string(item["timeZone"], `${path}.timeZone`),
    };
  }
  exact(item, ["kind", "intervalMinutes", "startsAt"], path);
  return {
    kind,
    intervalMinutes: safeInteger(item["intervalMinutes"], `${path}.intervalMinutes`, 60),
    startsAt: timestamp(item["startsAt"], `${path}.startsAt`),
  };
}

function schedule(value: unknown, path: string): WorkflowSchedule {
  const item = record(value, path);
  exact(item, [
    "projectId", "scheduleId", "graphId", "name", "cadence", "policy", "status",
    "nextRunAt", "lastTriggeredAt", "lastRunId", "createdBy", "createdAt", "updatedBy",
    "updatedAt", "pausedBy", "pausedAt",
  ], path);
  const policy = record(item["policy"], `${path}.policy`);
  exact(policy, ["maxParallelism", "maxAttemptsPerBlock"], `${path}.policy`);
  const status = enumValue(item["status"], ["active", "paused"] as const, `${path}.status`);
  const pausedBy = item["pausedBy"] === undefined ? undefined : string(item["pausedBy"], `${path}.pausedBy`);
  const pausedAt = optionalTimestamp(item["pausedAt"], `${path}.pausedAt`);
  if ((status === "active" && (pausedBy !== undefined || pausedAt !== undefined))
    || (status === "paused" && (pausedBy === undefined || pausedAt === undefined))) {
    throw new Error(`${path} has incoherent pause state`);
  }
  return {
    projectId: string(item["projectId"], `${path}.projectId`),
    scheduleId: string(item["scheduleId"], `${path}.scheduleId`),
    graphId: string(item["graphId"], `${path}.graphId`),
    name: string(item["name"], `${path}.name`),
    cadence: scheduleCadence(item["cadence"], `${path}.cadence`),
    policy: {
      maxParallelism: safeInteger(policy["maxParallelism"], `${path}.policy.maxParallelism`, 1),
      maxAttemptsPerBlock: safeInteger(policy["maxAttemptsPerBlock"], `${path}.policy.maxAttemptsPerBlock`, 1),
    },
    status,
    nextRunAt: timestamp(item["nextRunAt"], `${path}.nextRunAt`),
    createdBy: string(item["createdBy"], `${path}.createdBy`),
    createdAt: timestamp(item["createdAt"], `${path}.createdAt`),
    updatedBy: string(item["updatedBy"], `${path}.updatedBy`),
    updatedAt: timestamp(item["updatedAt"], `${path}.updatedAt`),
    ...(item["lastTriggeredAt"] === undefined ? {} : { lastTriggeredAt: timestamp(item["lastTriggeredAt"], `${path}.lastTriggeredAt`) }),
    ...(item["lastRunId"] === undefined ? {} : { lastRunId: string(item["lastRunId"], `${path}.lastRunId`) }),
    ...(pausedBy === undefined || pausedAt === undefined ? {} : { pausedBy, pausedAt }),
  };
}

function scheduleTrigger(value: unknown, path: string): WorkflowScheduleTrigger {
  const item = record(value, path);
  exact(item, ["projectId", "scheduleId", "triggerId", "scheduledFor", "triggeredAt", "status", "graphVersion", "runId", "errorCode"], path);
  const status = enumValue(item["status"], ["run_created", "failed"] as const, `${path}.status`);
  const graphVersion = item["graphVersion"] === undefined ? undefined : safeInteger(item["graphVersion"], `${path}.graphVersion`, 1);
  const runId = item["runId"] === undefined ? undefined : string(item["runId"], `${path}.runId`);
  const errorCode = item["errorCode"] === undefined ? undefined : string(item["errorCode"], `${path}.errorCode`);
  if ((status === "run_created" && (graphVersion === undefined || runId === undefined || errorCode !== undefined))
    || (status === "failed" && (runId !== undefined || errorCode === undefined))) {
    throw new Error(`${path} has an incoherent result`);
  }
  return {
    projectId: string(item["projectId"], `${path}.projectId`),
    scheduleId: string(item["scheduleId"], `${path}.scheduleId`),
    triggerId: string(item["triggerId"], `${path}.triggerId`),
    scheduledFor: timestamp(item["scheduledFor"], `${path}.scheduledFor`),
    triggeredAt: timestamp(item["triggeredAt"], `${path}.triggeredAt`),
    status,
    ...(graphVersion === undefined ? {} : { graphVersion }),
    ...(runId === undefined ? {} : { runId }),
    ...(errorCode === undefined ? {} : { errorCode }),
  };
}

const EVENT_TYPES = [
  "run_started", "block_started", "block_succeeded", "block_failed",
  "run_cancel_requested", "run_cancelled", "run_succeeded", "run_failed",
] as const;

function workflowEvent(value: unknown, path: string): WorkflowRunEvent {
  const item = record(value, path);
  const type = enumValue(item["type"], EVENT_TYPES, `${path}.type`);
  const specific = type === "block_started" || type === "block_succeeded" || type === "block_failed"
    ? ["blockId", "attemptNumber"]
    : type === "run_cancel_requested"
      ? ["requestedBy"]
      : type === "run_failed"
        ? ["reason"]
        : [];
  exact(item, [
    "eventId", "runId", "sequence", "type", "observedAt", "eventHash", ...specific,
    ...(type === "block_succeeded" ? ["outputs"] : []),
    ...(type === "block_failed" ? ["error"] : []),
  ], path);
  string(item["eventId"], `${path}.eventId`);
  string(item["runId"], `${path}.runId`);
  safeInteger(item["sequence"], `${path}.sequence`, 1);
  timestamp(item["observedAt"], `${path}.observedAt`);
  if (!/^sha256:[a-f0-9]{64}$/u.test(string(item["eventHash"], `${path}.eventHash`))) {
    throw new Error(`${path}.eventHash must be a sha256 digest`);
  }
  if (specific.includes("blockId")) {
    string(item["blockId"], `${path}.blockId`);
    safeInteger(item["attemptNumber"], `${path}.attemptNumber`, 1);
  }
  if (type === "block_succeeded") outputs(item["outputs"], `${path}.outputs`);
  if (type === "block_failed") runError(item["error"], `${path}.error`);
  if (type === "run_cancel_requested") string(item["requestedBy"], `${path}.requestedBy`);
  if (type === "run_failed") string(item["reason"], `${path}.reason`);
  return structuredClone(item) as unknown as WorkflowRunEvent;
}

function graphBody(value: unknown): WorkflowGraphDocument {
  const body = record(value, "response");
  exact(body, ["schemaVersion", "graph"], "response");
  if (body["schemaVersion"] !== 1) throw new Error("response.schemaVersion is unsupported");
  validateWorkflowGraphDocument(body["graph"]);
  return structuredClone(body["graph"]);
}

async function rejection(response: Response): Promise<WorkflowApiError> {
  const body = await response.json().catch(() => undefined) as unknown;
  try {
    const root = record(body, "response");
    const error = record(root["rejection"], "response.rejection");
    return new WorkflowApiError(
      string(error["code"], "response.rejection.code"),
      string(error["message"], "response.rejection.message"),
      response.status,
    );
  } catch {
    return new WorkflowApiError("workflow_request_failed", `Workflow request failed with HTTP ${response.status}.`, response.status);
  }
}

export function createWorkflowApi(fetcher: Fetcher = fetch): WorkflowApi {
  const request = async (path: string, init?: RequestInit): Promise<unknown> => {
    const response = await fetcher(path, init);
    if (!response.ok) throw await rejection(response);
    return response.json() as Promise<unknown>;
  };
  const projectPath = (projectId: string) => `/api/projects/${encodeURIComponent(projectId)}`;
  const post = (body: unknown): RequestInit => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const runBody = (value: unknown): WorkflowRunSnapshot => {
    const body = record(value, "response");
    exact(body, ["schemaVersion", "snapshot"], "response");
    if (body["schemaVersion"] !== 1) throw new Error("response.schemaVersion is unsupported");
    return snapshot(body["snapshot"]);
  };
  return {
    async listGraphs(projectId) {
      const body = record(await request(`${projectPath(projectId)}/workflows`), "response");
      exact(body, ["schemaVersion", "projectId", "boardId", "graphs"], "response");
      if (body["schemaVersion"] !== 1 || !Array.isArray(body["graphs"])) {
        throw new Error("response.graphs is invalid");
      }
      return body["graphs"].map((value) => {
        validateWorkflowGraphDocument(value);
        return structuredClone(value);
      });
    },
    async createGraph(projectId, input) {
      return graphBody(await request(`${projectPath(projectId)}/workflows`, post(input)));
    },
    async saveGraph(projectId, graph, idempotencyKey) {
      return graphBody(await request(
        `${projectPath(projectId)}/workflows/${encodeURIComponent(graph.graphId)}/save`,
        post({ expectedVersion: graph.version, blocks: graph.blocks, edges: graph.edges, idempotencyKey }),
      ));
    },
    async startRun(projectId, graphId, idempotencyKey) {
      return runBody(await request(
        `${projectPath(projectId)}/workflows/${encodeURIComponent(graphId)}/runs`,
        post({ idempotencyKey, maxParallelism: 4, maxAttemptsPerBlock: 2 }),
      ));
    },
    async listSchedules(projectId, graphId) {
      const query = graphId === undefined ? "" : `?graphId=${encodeURIComponent(graphId)}`;
      const body = record(await request(`${projectPath(projectId)}/workflow-schedules${query}`), "response");
      exact(body, ["schemaVersion", "schedules"], "response");
      if (body["schemaVersion"] !== 1 || !Array.isArray(body["schedules"])) throw new Error("response.schedules is invalid");
      return body["schedules"].map((value, index) => schedule(value, `response.schedules[${index}]`));
    },
    async getSchedule(projectId, scheduleId) {
      const body = record(await request(`${projectPath(projectId)}/workflow-schedules/${encodeURIComponent(scheduleId)}`), "response");
      exact(body, ["schemaVersion", "schedule"], "response");
      if (body["schemaVersion"] !== 1) throw new Error("response.schemaVersion is unsupported");
      return schedule(body["schedule"], "response.schedule");
    },
    async createSchedule(projectId, graphId, input) {
      const body = record(await request(`${projectPath(projectId)}/workflows/${encodeURIComponent(graphId)}/schedules`, post(input)), "response");
      exact(body, ["schemaVersion", "schedule"], "response");
      if (body["schemaVersion"] !== 1) throw new Error("response.schemaVersion is unsupported");
      return schedule(body["schedule"], "response.schedule");
    },
    async pauseSchedule(projectId, scheduleId) {
      const body = record(await request(`${projectPath(projectId)}/workflow-schedules/${encodeURIComponent(scheduleId)}/pause`, post({})), "response");
      exact(body, ["schemaVersion", "schedule"], "response");
      if (body["schemaVersion"] !== 1) throw new Error("response.schemaVersion is unsupported");
      return schedule(body["schedule"], "response.schedule");
    },
    async resumeSchedule(projectId, scheduleId) {
      const body = record(await request(`${projectPath(projectId)}/workflow-schedules/${encodeURIComponent(scheduleId)}/resume`, post({})), "response");
      exact(body, ["schemaVersion", "schedule"], "response");
      if (body["schemaVersion"] !== 1) throw new Error("response.schemaVersion is unsupported");
      return schedule(body["schedule"], "response.schedule");
    },
    async listScheduleTriggers(projectId, scheduleId) {
      const body = record(await request(`${projectPath(projectId)}/workflow-schedules/${encodeURIComponent(scheduleId)}/triggers`), "response");
      exact(body, ["schemaVersion", "schedule", "triggers"], "response");
      if (body["schemaVersion"] !== 1 || !Array.isArray(body["triggers"])) throw new Error("response.triggers is invalid");
      return {
        schedule: schedule(body["schedule"], "response.schedule"),
        triggers: body["triggers"].map((value, index) => scheduleTrigger(value, `response.triggers[${index}]`)),
      };
    },
    async getRun(projectId, runId) {
      return runBody(await request(`${projectPath(projectId)}/workflow-runs/${encodeURIComponent(runId)}`));
    },
    async listRunEvents(projectId, runId, afterSequence) {
      if (afterSequence !== undefined && (!Number.isSafeInteger(afterSequence) || afterSequence < 0)) {
        throw new Error("afterSequence must be a non-negative safe integer");
      }
      const query = afterSequence === undefined ? "" : `?afterSequence=${afterSequence}`;
      const body = record(
        await request(`${projectPath(projectId)}/workflow-runs/${encodeURIComponent(runId)}/events${query}`),
        "response",
      );
      exact(body, ["schemaVersion", "projectId", "runId", "events"], "response");
      if (body["schemaVersion"] !== 1 || !Array.isArray(body["events"])) {
        throw new Error("response.events is invalid");
      }
      return body["events"].map((value, index) => workflowEvent(value, `response.events[${index}]`));
    },
    async listBranchRuns(projectId, baseRunId) {
      const body = record(await request(
        `${projectPath(projectId)}/workflow-runs/${encodeURIComponent(baseRunId)}/branches`,
      ), "response");
      exact(body, ["schemaVersion", "projectId", "baseRunId", "branches"], "response");
      if (body["schemaVersion"] !== 1 || !Array.isArray(body["branches"])) {
        throw new Error("response.branches is invalid");
      }
      string(body["projectId"], "response.projectId");
      string(body["baseRunId"], "response.baseRunId");
      return body["branches"].map((value) => snapshot(value));
    },
    async cancelRun(projectId, runId, idempotencyKey) {
      return runBody(await request(
        `${projectPath(projectId)}/workflow-runs/${encodeURIComponent(runId)}/cancel`,
        post({ idempotencyKey }),
      ));
    },
    async retryRun(projectId, runId, idempotencyKey) {
      return runBody(await request(
        `${projectPath(projectId)}/workflow-runs/${encodeURIComponent(runId)}/retry`,
        post({ idempotencyKey }),
      ));
    },
    async listModels(projectId) {
      const body = record(await request(`${projectPath(projectId)}/workflow-models`), "response");
      exact(body, ["schemaVersion", "projectId", "models", "capabilities"], "response");
      if (body["schemaVersion"] !== 2 || !Array.isArray(body["models"])) throw new Error("response.models is invalid");
      const capabilities = record(body["capabilities"], "response.capabilities");
      exact(capabilities, ["imageGeneration"], "response.capabilities");
      const imageGeneration = record(capabilities["imageGeneration"], "response.capabilities.imageGeneration");
      exact(imageGeneration, ["enabled", "modelId"], "response.capabilities.imageGeneration");
      if (typeof imageGeneration["enabled"] !== "boolean") throw new Error("response.capabilities.imageGeneration.enabled is invalid");
      const modelId = imageGeneration["modelId"] === undefined ? undefined : string(imageGeneration["modelId"], "response.capabilities.imageGeneration.modelId");
      return {
        models: body["models"].map((value, index) => modelRoute(value, `response.models[${index}]`)),
        capabilities: { imageGeneration: { enabled: imageGeneration["enabled"], ...(modelId === undefined ? {} : { modelId }) } },
      };
    },
    async uploadImage(projectId, file, idempotencyKey) {
      if (file.name.length < 1 || file.name.length > 240 || !["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
        throw new Error("Only named PNG, JPEG, and WebP files can be uploaded");
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes.length < 1 || bytes.length > 20_000_000) throw new Error("Image upload must be between 1 byte and 20 MB");
      const path = `${projectPath(projectId)}/image-assets/uploads`;
      const init = post({
        idempotencyKey,
        fileName: file.name,
        mediaType: file.type,
        bytesBase64: base64(bytes),
      });
      let result: unknown;
      try {
        result = await request(path, init);
      } catch (error) {
        // A lost connection can hide a committed upload. Retry once with the
        // same bytes and key; server rejections and invalid responses stay errors.
        if (!(error instanceof TypeError)) throw error;
        try {
          result = await request(path, init);
        } catch (retryError) {
          if (!(retryError instanceof TypeError)) throw retryError;
          throw new WorkflowApiError("image_upload_unconfirmed", retryError.message, 0);
        }
      }
      return imageAsset(result, "response");
    },
    async listResearchSources(projectId) {
      const body = record(await request(`${projectPath(projectId)}/research-sources?limit=100`), "response");
      exact(body, ["sources"], "response");
      if (!Array.isArray(body["sources"]) || body["sources"].length > 100) {
        throw new Error("response.sources is invalid");
      }
      const ids = new Set<string>();
      return body["sources"].map((value, index): WorkflowResearchSourceOption => {
        const item = record(value, `response.sources[${index}]`);
        const source = record(item["source"], `response.sources[${index}].source`);
        const revision = record(item["revision"], `response.sources[${index}].revision`);
        const sourceId = string(source["id"], `response.sources[${index}].source.id`);
        const revisionId = string(revision["id"], `response.sources[${index}].revision.id`);
        const kind = enumValue(
          source["kind"],
          ["note", "file", "web_page", "youtube_transcript", "folder_synthesis"] as const,
          `response.sources[${index}].source.kind`,
        );
        const title = string(source["title"], `response.sources[${index}].source.title`);
        if (
          ids.has(sourceId)
          || source["currentRevisionId"] !== revisionId
          || revision["sourceId"] !== sourceId
          || revision["kind"] !== kind
        ) throw new Error(`response.sources[${index}] has inconsistent provenance`);
        ids.add(sourceId);
        return { sourceId, revisionId, kind, title };
      });
    },
    async rerun(projectId, runId, input) {
      return runBody(await request(
        `${projectPath(projectId)}/workflow-runs/${encodeURIComponent(runId)}/rerun`,
        post(input),
      ));
    },
    async compareRun(projectId, runId) {
      const body = record(await request(`${projectPath(projectId)}/workflow-runs/${encodeURIComponent(runId)}/compare`), "response");
      exact(body, ["schemaVersion", "branchId", "baseRunId", "branchRunId", "rootBlockId", "rerunMode", "modelRoute", "decision", "blocks"], "response");
      if (body["schemaVersion"] !== 1 || !Array.isArray(body["blocks"])) throw new Error("response comparison is invalid");
      string(body["branchId"], "response.branchId");
      string(body["baseRunId"], "response.baseRunId");
      string(body["branchRunId"], "response.branchRunId");
      string(body["rootBlockId"], "response.rootBlockId");
      enumValue(body["rerunMode"], ["local", "downstream"] as const, "response.rerunMode");
      if (body["modelRoute"] !== undefined) modelRoute(body["modelRoute"], "response.modelRoute");
      if (body["decision"] !== undefined) branchDecision(body["decision"], "response.decision");
      body["blocks"].forEach((candidate, index) => {
        const block = record(candidate, `response.blocks[${index}]`);
        exact(block, ["blockId", "outcome", "baseOutputs", "branchOutputs"], `response.blocks[${index}]`);
        string(block["blockId"], `response.blocks[${index}].blockId`);
        enumValue(block["outcome"], ["reused", "incomplete", "unchanged", "changed"] as const, `response.blocks[${index}].outcome`);
      });
      return structuredClone(body) as unknown as WorkflowBranchComparison;
    },
    async decideBranch(projectId, runId, decision, idempotencyKey) {
      const body = record(await request(
        `${projectPath(projectId)}/workflow-runs/${encodeURIComponent(runId)}/${decision}`,
        post({ idempotencyKey }),
      ), "response");
      exact(body, ["schemaVersion", "decision"], "response");
      if (body["schemaVersion"] !== 1) throw new Error("response decision is invalid");
      return branchDecision(body["decision"], "response.decision");
    },
  };
}
