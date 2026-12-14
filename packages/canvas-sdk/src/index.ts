import { CANVAS_ARTIFACT_CAPABILITIES, libraryQuery, resourceContextQuery, type CanvasArtifactMutation, type CanvasArtifactMutationResult, type CanvasBoardHistoryMutation, type CanvasLibraryPageOptions, type CanvasResourceContext, type CanvasResourceLibraryItem, type CanvasResourceRef } from "./resource-workbench.js";
export * from "./resource-workbench.js";
import type { CanvasNativeExportRequest, CanvasNativeExportJob, CanvasNativeExportDownload } from "./native-exports.js";
export * from "./native-exports.js";

export type CanvasJsonValue =
  | null
  | boolean
  | number
  | string
  | CanvasJsonValue[]
  | CanvasJsonObject;

export interface CanvasJsonObject {
  [key: string]: CanvasJsonValue;
}

export interface CanvasWorkflowBlock {
  blockId: string;
  kind: string;
  label: string;
  position: { x: number; y: number };
  config: CanvasJsonObject;
}

export interface CanvasWorkflowEdge {
  edgeId: string;
  sourceBlockId: string;
  sourcePortId: string;
  targetBlockId: string;
  targetPortId: string;
}

export interface CanvasWorkflowGraph {
  graphId: string;
  projectId: string;
  boardId: string;
  version: number;
  blocks: CanvasWorkflowBlock[];
  edges: CanvasWorkflowEdge[];
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export type CanvasWorkflowRunStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled";

export interface CanvasWorkflowRunSnapshot {
  run: {
    runId: string;
    projectId: string;
    graphId: string;
    graphVersion: number;
    policy: { maxParallelism: number; maxAttemptsPerBlock: number };
    createdBy: string;
    createdAt: string;
    branch?: CanvasJsonObject;
  };
  status: CanvasWorkflowRunStatus;
  highWaterSequence: number;
  blocks: Array<CanvasJsonObject & { blockId: string; status: string }>;
  startedAt?: string;
  cancelRequestedAt?: string;
  finishedAt?: string;
  failureReason?: string;
}

export type CanvasWorkflowScheduleCadence =
  | { kind: "daily"; timeOfDay: string; timeZone: string }
  | { kind: "weekly"; daysOfWeek: number[]; timeOfDay: string; timeZone: string }
  | { kind: "custom"; intervalMinutes: number; startsAt: string };

export interface CanvasWorkflowSchedule {
  projectId: string;
  scheduleId: string;
  graphId: string;
  name: string;
  cadence: CanvasWorkflowScheduleCadence;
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

export interface CanvasWorkflowScheduleTrigger {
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

export interface CreateCanvasWorkflowScheduleInput {
  name: string;
  cadence: CanvasWorkflowScheduleCadence;
  policy?: { maxParallelism: number; maxAttemptsPerBlock: number };
  idempotencyKey: string;
}

export interface CanvasSelectionProjection {
  selectedElementIds: string[];
  selectedArtifactRevisionId?: string;
  selectedPageId?: string;
  selectedSemanticObjectIds?: string[];
  pinnedContextRevisionId: string;
  pinnedDesignSystemRevisionId?: string;
  allowedOperationTypes: string[];
}

export interface CreateCanvasAgentTaskInput {
  capability: string;
  structuredIntent: CanvasJsonObject;
  rawPromptRef?: string;
  selectionProjection: CanvasSelectionProjection;
  contextRevisionId: string;
  designSystemRevisionId?: string;
  baseBoardRevision: number;
  visibility: "private" | "shared";
  idempotencyKey: string;
}

export interface CanvasAgentTaskAttempt {
  task: {
    task: CanvasJsonObject & { id: string; projectId: string; boardId: string; status: string };
    version: number;
    currentAttemptNumber: number;
    queuedAt: string;
    updatedAt: string;
  };
  attempt: {
    attempt: CanvasJsonObject & { id: string; taskId: string; status: string };
    leaseVersion: number;
    queuedAt: string;
  };
}

export interface CanvasCandidateSet {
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

export interface CanvasArtifactRecord {
  artifactId: string;
  projectId: string;
  kind: "ui" | "html" | "diagram" | "blank" | "poster" | "scene";
  currentRevisionId: string;
  createdBy: string;
  createdAt: string;
  deletedAt?: string;
}

export interface CanvasArtifactRevision {
  revisionId: string;
  artifactId: string;
  projectId: string;
  revisionNumber: number;
  parentRevisionId?: string;
  restoredFromRevisionId?: string;
  status: "draft" | "kept" | "discarded";
  document: CanvasJsonObject;
  contentHash: string;
  createdBy: string;
  createdAt: string;
}

export type CanvasArtifactExportFormat = "svg" | "png" | "html" | "zip" | "pdf" | "pptx" | "docx" | "xlsx";

export type CanvasWebhookEventType =
  | "workflow.run.created.v1"
  | "workflow.run.started.v1"
  | "workflow.run.cancel_requested.v1"
  | "workflow.run.succeeded.v1"
  | "workflow.run.failed.v1"
  | "workflow.run.cancelled.v1"
  | "workflow.block.started.v1"
  | "workflow.block.succeeded.v1"
  | "workflow.block.failed.v1"
  | "agent.task.queued.v1"
  | "agent.attempt.completed.v1"
  | "agent.attempt.terminal.v1"
  | "board.transaction.accepted.v1";

export type CanvasArtifactExport =
  | {
      kind: "binary";
      format: CanvasArtifactExportFormat;
      bytes: Uint8Array;
      mediaType: string;
      filename?: string;
      contentHash?: string;
    }
  | {
      kind: "inline";
      format: CanvasArtifactExportFormat;
      value: CanvasJsonObject;
      mediaType: "application/json";
    };

export interface CanvasRequestOptions {
  signal?: AbortSignal;
}

export interface CanvasWaitForRunOptions extends CanvasRequestOptions {
  pollIntervalMs?: number;
  timeoutMs?: number;
}

export interface CanvasClientOptions {
  baseUrl: string;
  token: string;
  timeoutMs?: number;
  maxJsonBytes?: number;
  maxDownloadBytes?: number;
  fetch?: typeof fetch;
}

export class CanvasSdkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CanvasSdkError";
  }
}

export class CanvasApiError extends CanvasSdkError {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly detail?: CanvasJsonObject,
  ) {
    super(message);
    this.name = "CanvasApiError";
  }
}

export class CanvasProtocolError extends CanvasSdkError {
  constructor(message: string) {
    super(message);
    this.name = "CanvasProtocolError";
  }
}

export class CanvasTransportError extends CanvasSdkError {
  constructor(message: string) {
    super(message);
    this.name = "CanvasTransportError";
  }
}

export class CanvasWaitTimeoutError extends CanvasSdkError {
  constructor(readonly runId: string, readonly timeoutMs: number) {
    super(`Canvas Run ${runId} did not finish within ${timeoutMs} ms.`);
    this.name = "CanvasWaitTimeoutError";
  }
}

interface RequestInput extends CanvasRequestOptions {
  artifactProtocol?: boolean;
  acceptedStatusCodes?: readonly number[];
  body?: CanvasJsonObject;
  maximumBytes: number;
}

const TOKEN_PATTERN = /^canvas_pat_[A-Za-z0-9_-]{43}$/u;
const TERMINAL_RUN_STATUSES = new Set<CanvasWorkflowRunStatus>(["succeeded", "failed", "cancelled"]);
const ARTIFACT_EXPORT_FORMATS = new Set<CanvasArtifactExportFormat>(["svg", "png", "html", "zip", "pdf", "pptx", "docx", "xlsx"]);

function boundedInteger(value: number | undefined, fallback: number, name: string, minimum: number, maximum: number): number {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < minimum || result > maximum) {
    throw new TypeError(`${name} must be a safe integer from ${minimum} through ${maximum}.`);
  }
  return result;
}

function normalizedBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new TypeError("baseUrl must be an absolute HTTP or HTTPS URL.");
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:")
    || url.username !== ""
    || url.password !== ""
    || url.search !== ""
    || url.hash !== ""
  ) throw new TypeError("baseUrl must be an absolute HTTP or HTTPS URL without credentials, query, or fragment.");
  return url.toString().replace(/\/$/u, "");
}

function segment(value: string, name: string): string {
  if (value.length === 0 || value.length > 240 || value.includes("/")) {
    throw new TypeError(`${name} must be a bounded non-empty path segment.`);
  }
  return encodeURIComponent(value);
}

function artifactExportFormat(value: CanvasArtifactExportFormat): CanvasArtifactExportFormat {
  if (!ARTIFACT_EXPORT_FORMATS.has(value)) {
    throw new TypeError("format must be a supported Canvas artifact export format.");
  }
  return value;
}

function record(value: unknown, name: string): CanvasJsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new CanvasProtocolError(`${name} must be a JSON object.`);
  }
  return value as CanvasJsonObject;
}

function filenameFromDisposition(value: string | null): string | undefined {
  if (value === null) return undefined;
  const match = /(?:^|;)\s*filename=(?:"([^"]+)"|([^;]+))/iu.exec(value);
  const filename = (match?.[1] ?? match?.[2])?.trim();
  return filename !== undefined && filename.length > 0 && filename.length <= 240 && !/[\\/]/u.test(filename)
    ? filename
    : undefined;
}

function redact(value: CanvasJsonValue, token: string): CanvasJsonValue {
  if (typeof value === "string") return value.replaceAll(token, "[REDACTED]");
  if (Array.isArray(value)) return value.map((item) => redact(item, token));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key.replaceAll(token, "[REDACTED]"), redact(item, token)]));
  }
  return value;
}

function rejection(value: unknown, token: string): { code: string; message: string; detail?: CanvasJsonObject } | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const body = value as Record<string, unknown>;
  const candidate = body["rejection"] ?? body["error"];
  if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) return undefined;
  const error = candidate as Record<string, unknown>;
  if (typeof error["code"] !== "string" || typeof error["message"] !== "string") return undefined;
  const detail = error["detail"];
  return {
    code: error["code"].replaceAll(token, "[REDACTED]"),
    message: error["message"].replaceAll(token, "[REDACTED]"),
    ...(typeof detail === "object" && detail !== null && !Array.isArray(detail)
      ? { detail: redact(detail as CanvasJsonObject, token) as CanvasJsonObject }
      : {}),
  };
}

async function boundedBytes(response: Response, maximumBytes: number): Promise<Uint8Array> {
  const declared = response.headers.get("content-length");
  if (declared !== null && (!/^\d+$/u.test(declared) || Number(declared) > maximumBytes)) {
    throw new CanvasProtocolError(`Canvas API response exceeds the ${maximumBytes}-byte limit.`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > maximumBytes) {
    throw new CanvasProtocolError(`Canvas API response exceeds the ${maximumBytes}-byte limit.`);
  }
  return bytes;
}

function jsonFromBytes(bytes: Uint8Array): CanvasJsonObject {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  } catch {
    throw new CanvasProtocolError("Canvas API returned invalid UTF-8 JSON.");
  }
  return record(value, "Canvas API response");
}

function delay(milliseconds: number, signal: AbortSignal | undefined): Promise<void> {
  if (signal?.aborted === true) return Promise.reject(new CanvasTransportError("Canvas API wait was cancelled."));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", cancelled);
      resolve();
    }, milliseconds);
    const cancelled = () => {
      clearTimeout(timer);
      reject(new CanvasTransportError("Canvas API wait was cancelled."));
    };
    signal?.addEventListener("abort", cancelled, { once: true });
  });
}

export class CanvasClient {
  readonly #baseUrl: string;
  readonly #token: string;
  readonly #timeoutMs: number;
  readonly #maxJsonBytes: number;
  readonly #maxDownloadBytes: number;
  readonly #fetch: typeof fetch;

  constructor(options: CanvasClientOptions) {
    this.#baseUrl = normalizedBaseUrl(options.baseUrl);
    if (!TOKEN_PATTERN.test(options.token)) throw new TypeError("token must be a canonical Canvas Project API token.");
    this.#token = options.token;
    this.#timeoutMs = boundedInteger(options.timeoutMs, 30_000, "timeoutMs", 1, 300_000);
    this.#maxJsonBytes = boundedInteger(options.maxJsonBytes, 8 * 1_024 * 1_024, "maxJsonBytes", 1_024, 64 * 1_024 * 1_024);
    this.#maxDownloadBytes = boundedInteger(options.maxDownloadBytes, 128 * 1_024 * 1_024, "maxDownloadBytes", 1_024, 512 * 1_024 * 1_024);
    this.#fetch = options.fetch ?? fetch;
  }

  async #request(method: "GET" | "POST" | "DELETE", path: string, input: RequestInput): Promise<{ response: Response; bytes: Uint8Array }> {
    const controller = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.#timeoutMs);
    const cancelled = () => controller.abort();
    if (input.signal?.aborted === true) cancelled();
    else input.signal?.addEventListener("abort", cancelled, { once: true });
    try {
      const response = await this.#fetch(`${this.#baseUrl}${path}`, {
        method,
        redirect: "error",
        headers: {
          accept: "application/json, application/octet-stream;q=0.9, */*;q=0.8",
          authorization: `Bearer ${this.#token}`,
          ...(input.artifactProtocol === true ? { "x-canvas-artifact-capabilities": JSON.stringify(CANVAS_ARTIFACT_CAPABILITIES) } : {}),
          ...(input.body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
        signal: controller.signal,
      });
      if (response.status >= 300 && response.status < 400) {
        throw new CanvasProtocolError("Canvas API redirects are not allowed.");
      }
      const version = response.headers.get("x-canvas-api-version");
      if (version !== "1") throw new CanvasProtocolError("Canvas API response did not declare version 1.");
      const bytes = await boundedBytes(response, input.maximumBytes);
      if (!response.ok && input.acceptedStatusCodes?.includes(response.status) !== true) {
        let body: CanvasJsonObject | undefined;
        try {
          body = jsonFromBytes(bytes);
        } catch {
          body = undefined;
        }
        const failure = rejection(body, this.#token);
        throw new CanvasApiError(
          response.status,
          failure?.code ?? "http_error",
          failure?.message ?? `Canvas API request failed with HTTP ${response.status}.`,
          failure?.detail,
        );
      }
      return { response, bytes };
    } catch (error) {
      if (error instanceof CanvasSdkError) throw error;
      throw new CanvasTransportError(timedOut
        ? "Canvas API request timed out."
        : input.signal?.aborted === true
          ? "Canvas API request was cancelled."
          : "Canvas API request failed before a response was received.");
    } finally {
      clearTimeout(timeout);
      input.signal?.removeEventListener("abort", cancelled);
    }
  }

  async #json<T extends CanvasJsonObject>(method: "GET" | "POST" | "DELETE", path: string, body: CanvasJsonObject | undefined, options: CanvasRequestOptions, acceptedStatusCodes?: readonly number[], artifactProtocol = false): Promise<T> {
    const result = await this.#request(method, path, {
      ...(body === undefined ? {} : { body }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...(acceptedStatusCodes === undefined ? {} : { acceptedStatusCodes }),
      maximumBytes: this.#maxJsonBytes,
      artifactProtocol,
    });
    const mediaType = result.response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    if (mediaType !== "application/json") throw new CanvasProtocolError("Canvas API JSON route returned an unsupported media type.");
    return jsonFromBytes(result.bytes) as T;
  }

  listCanvases(projectId: string, options: CanvasRequestOptions = {}): Promise<{ canvases: CanvasJsonObject[] } & CanvasJsonObject> {
    return this.#json("GET", `/api/v1/projects/${segment(projectId, "projectId")}/canvases`, undefined, options);
  }

  createCanvas(projectId: string, input: { canvasId: string; title: string; intent: string }, options: CanvasRequestOptions = {}): Promise<CanvasJsonObject> {
    return this.#json("POST", `/api/v1/projects/${segment(projectId, "projectId")}/canvases`, input, options);
  }

  deleteCanvas(projectId: string, canvasId: string, options: CanvasRequestOptions = {}): Promise<CanvasJsonObject> {
    return this.#json("DELETE", `/api/v1/projects/${segment(projectId, "projectId")}/canvases/${segment(canvasId, "canvasId")}`, undefined, options);
  }

  getCanvas(projectId: string, boardId: string, options: CanvasRequestOptions = {}): Promise<CanvasJsonObject> {
    return this.#json("GET", `/api/v1/projects/${segment(projectId, "projectId")}/canvas-board?boardId=${segment(boardId, "boardId")}`, undefined, options, undefined, true);
  }

  organizeCanvas(projectId: string, boardId: string, input: CanvasJsonObject, options: CanvasRequestOptions = {}): Promise<CanvasJsonObject> {
    return this.#json("POST", `/api/v1/projects/${segment(projectId, "projectId")}/canvas-organization?boardId=${segment(boardId, "boardId")}`, input, options, undefined, true);
  }

  listResources(projectId: string, page: CanvasLibraryPageOptions = {}, options: CanvasRequestOptions = {}): Promise<{ schemaVersion: 1; items: CanvasResourceLibraryItem[]; nextCursor?: string } & CanvasJsonObject> {
    return this.#json("GET", `/api/v1/projects/${segment(projectId, "projectId")}/artifact-library${libraryQuery(page)}`, undefined, options, undefined, true);
  }

  listResourceRevisions(projectId: string, artifactId: string, page: CanvasLibraryPageOptions = {}, options: CanvasRequestOptions = {}): Promise<CanvasJsonObject> {
    return this.#json("GET", `/api/v1/projects/${segment(projectId, "projectId")}/artifact-library/${segment(artifactId, "artifactId")}/revisions${libraryQuery(page)}`, undefined, options, undefined, true);
  }

  getResourceRevision(projectId: string, artifactId: string, revisionId: string, options: CanvasRequestOptions = {}): Promise<CanvasJsonObject> {
    return this.#json("GET", `/api/v1/projects/${segment(projectId, "projectId")}/artifact-library/${segment(artifactId, "artifactId")}/revisions/${segment(revisionId, "revisionId")}`, undefined, options, undefined, true);
  }

  mutateArtifact(projectId: string, boardId: string, mutation: CanvasArtifactMutation, options: CanvasRequestOptions = {}): Promise<CanvasArtifactMutationResult & CanvasJsonObject> {
    return this.#json("POST", `/api/v1/projects/${segment(projectId, "projectId")}/artifact-mutations?boardId=${segment(boardId, "boardId")}`, mutation as unknown as CanvasJsonObject, options, undefined, true);
  }

  uploadArtifactResource(projectId: string, input: { schemaVersion: 1; uploadId: string; resource: CanvasResourceRef; dataBase64: string }, options: CanvasRequestOptions = {}): Promise<CanvasJsonObject> {
    return this.#json("POST", `/api/v1/projects/${segment(projectId, "projectId")}/artifact-resource-uploads`, input as unknown as CanvasJsonObject, options, undefined, true);
  }

  async readArtifactResource(projectId: string, hash: string, source: CanvasResourceContext, options: CanvasRequestOptions = {}): Promise<{ bytes: Uint8Array; mediaType: string }> {
    if (!/^sha256:[a-f0-9]{64}$/u.test(hash)) throw new TypeError("A SHA-256 resource identity is required.");
    const result = await this.#request("GET", `/api/v1/projects/${segment(projectId, "projectId")}/artifact-resources/${encodeURIComponent(hash)}?${resourceContextQuery(source)}`, { ...options, maximumBytes: Math.min(this.#maxDownloadBytes, 8 * 1024 * 1024), artifactProtocol: true });
    return { bytes: result.bytes, mediaType: result.response.headers.get("content-type")?.split(";", 1)[0]?.trim() ?? "application/octet-stream" };
  }

  createNativeExport(projectId: string, artifactId: string, revisionId: string, request: CanvasNativeExportRequest, options: CanvasRequestOptions = {}): Promise<CanvasNativeExportJob & CanvasJsonObject> {
    return this.#json("POST", `/api/v1/projects/${segment(projectId, "projectId")}/artifacts/${segment(artifactId, "artifactId")}/revisions/${segment(revisionId, "revisionId")}/exports`, request as unknown as CanvasJsonObject, options, undefined, true);
  }

  getNativeExport(projectId: string, exportId: string, options: CanvasRequestOptions = {}): Promise<CanvasNativeExportJob & CanvasJsonObject> {
    return this.#json("GET", `/api/v1/projects/${segment(projectId, "projectId")}/artifact-exports/${segment(exportId, "exportId")}`, undefined, options, undefined, true);
  }

  cancelNativeExport(projectId: string, exportId: string, options: CanvasRequestOptions = {}): Promise<CanvasNativeExportJob & CanvasJsonObject> {
    return this.#json("POST", `/api/v1/projects/${segment(projectId, "projectId")}/artifact-exports/${segment(exportId, "exportId")}/cancel`, { schemaVersion: 1 }, options, undefined, true);
  }

  retryNativeExport(projectId: string, exportId: string, options: CanvasRequestOptions = {}): Promise<CanvasNativeExportJob & CanvasJsonObject> {
    return this.#json("POST", `/api/v1/projects/${segment(projectId, "projectId")}/artifact-exports/${segment(exportId, "exportId")}/retry`, { schemaVersion: 1 }, options, undefined, true);
  }

  async downloadNativeExport(projectId: string, exportId: string, options: CanvasRequestOptions = {}): Promise<CanvasNativeExportDownload> {
    // Reconstruct the authenticated same-origin path instead of following a returned URL.
    const result = await this.#request("GET", `/api/v1/projects/${segment(projectId, "projectId")}/artifact-exports/${segment(exportId, "exportId")}/download`, { ...options, maximumBytes: Math.min(this.#maxDownloadBytes, 16 * 1024 * 1024), artifactProtocol: true });
    const filename = filenameFromDisposition(result.response.headers.get("content-disposition"));
    const contentHash = result.response.headers.get("x-canvas-content-hash") ?? undefined;
    return { bytes: result.bytes, mediaType: result.response.headers.get("content-type")?.split(";", 1)[0]?.trim() ?? "application/octet-stream",
      ...(filename === undefined ? {} : { filename }), ...(contentHash === undefined ? {} : { contentHash }) };
  }

  listBoardHistory(projectId: string, boardId: string, beforeSequence?: number, options: CanvasRequestOptions = {}): Promise<CanvasJsonObject> {
    const cursor = beforeSequence === undefined ? "" : `&beforeSequence=${boundedInteger(beforeSequence, 1, "beforeSequence", 1, Number.MAX_SAFE_INTEGER)}`;
    return this.#json("GET", `/api/v1/projects/${segment(projectId, "projectId")}/board-history?boardId=${segment(boardId, "boardId")}${cursor}`, undefined, options, undefined, true);
  }

  mutateBoardHistory(projectId: string, boardId: string, action: "undo" | "redo", mutation: CanvasBoardHistoryMutation, options: CanvasRequestOptions = {}): Promise<CanvasJsonObject> {
    if (action !== "undo" && action !== "redo") throw new TypeError("History action must be undo or redo.");
    return this.#json("POST", `/api/v1/projects/${segment(projectId, "projectId")}/board-history/${action}?boardId=${segment(boardId, "boardId")}`, mutation as unknown as CanvasJsonObject, options, undefined, true);
  }

  listWebhooks(projectId: string, options: CanvasRequestOptions = {}): Promise<CanvasJsonObject> {
    return this.#json("GET", `/api/v1/projects/${segment(projectId, "projectId")}/webhooks`, undefined, options);
  }

  createWebhook(projectId: string, input: { name: string; endpointUrl: string; eventTypes: CanvasWebhookEventType[]; idempotencyKey: string }, options: CanvasRequestOptions = {}): Promise<CanvasJsonObject> {
    return this.#json("POST", `/api/v1/projects/${segment(projectId, "projectId")}/webhooks`, input as unknown as CanvasJsonObject, options);
  }

  disableWebhook(projectId: string, subscriptionId: string, options: CanvasRequestOptions = {}): Promise<CanvasJsonObject> {
    return this.#json("POST", `/api/v1/projects/${segment(projectId, "projectId")}/webhooks/${segment(subscriptionId, "subscriptionId")}/disable`, { expectedStatus: "active" }, options);
  }

  listWebhookDeliveries(projectId: string, subscriptionId?: string, options: CanvasRequestOptions = {}): Promise<CanvasJsonObject> {
    const target = subscriptionId === undefined
      ? `/api/v1/projects/${segment(projectId, "projectId")}/webhook-deliveries`
      : `/api/v1/projects/${segment(projectId, "projectId")}/webhooks/${segment(subscriptionId, "subscriptionId")}/deliveries`;
    return this.#json("GET", target, undefined, options);
  }

  listGraphs(projectId: string, options: CanvasRequestOptions = {}): Promise<{ schemaVersion: 1; projectId: string; boardId: string; graphs: CanvasWorkflowGraph[] } & CanvasJsonObject> {
    return this.#json("GET", `/api/v1/projects/${segment(projectId, "projectId")}/graphs`, undefined, options);
  }

  getGraph(projectId: string, graphId: string, options: CanvasRequestOptions = {}): Promise<{ schemaVersion: 1; graph: CanvasWorkflowGraph } & CanvasJsonObject> {
    return this.#json("GET", `/api/v1/projects/${segment(projectId, "projectId")}/graphs/${segment(graphId, "graphId")}`, undefined, options);
  }

  createGraph(projectId: string, input: { blocks: CanvasWorkflowBlock[]; edges: CanvasWorkflowEdge[]; idempotencyKey: string }, options: CanvasRequestOptions = {}): Promise<{ schemaVersion: 1; graph: CanvasWorkflowGraph } & CanvasJsonObject> {
    return this.#json("POST", `/api/v1/projects/${segment(projectId, "projectId")}/graphs`, input as unknown as CanvasJsonObject, options);
  }

  saveGraph(projectId: string, graphId: string, input: { expectedVersion: number; blocks: CanvasWorkflowBlock[]; edges: CanvasWorkflowEdge[]; idempotencyKey: string }, options: CanvasRequestOptions = {}): Promise<{ schemaVersion: 1; graph: CanvasWorkflowGraph } & CanvasJsonObject> {
    return this.#json("POST", `/api/v1/projects/${segment(projectId, "projectId")}/graphs/${segment(graphId, "graphId")}/save`, input as unknown as CanvasJsonObject, options);
  }

  startRun(projectId: string, graphId: string, input: { idempotencyKey: string; maxParallelism?: number; maxAttemptsPerBlock?: number }, options: CanvasRequestOptions = {}): Promise<{ schemaVersion: 1; snapshot: CanvasWorkflowRunSnapshot } & CanvasJsonObject> {
    return this.#json("POST", `/api/v1/projects/${segment(projectId, "projectId")}/graphs/${segment(graphId, "graphId")}/runs`, input as unknown as CanvasJsonObject, options);
  }

  listSchedules(projectId: string, graphId?: string, options: CanvasRequestOptions = {}): Promise<{ schemaVersion: 1; schedules: CanvasWorkflowSchedule[] } & CanvasJsonObject> {
    const query = graphId === undefined ? "" : `?graphId=${segment(graphId, "graphId")}`;
    return this.#json("GET", `/api/v1/projects/${segment(projectId, "projectId")}/schedules${query}`, undefined, options);
  }

  getSchedule(projectId: string, scheduleId: string, options: CanvasRequestOptions = {}): Promise<{ schemaVersion: 1; schedule: CanvasWorkflowSchedule } & CanvasJsonObject> {
    return this.#json("GET", `/api/v1/projects/${segment(projectId, "projectId")}/schedules/${segment(scheduleId, "scheduleId")}`, undefined, options);
  }

  createSchedule(projectId: string, graphId: string, input: CreateCanvasWorkflowScheduleInput, options: CanvasRequestOptions = {}): Promise<{ schemaVersion: 1; schedule: CanvasWorkflowSchedule } & CanvasJsonObject> {
    return this.#json("POST", `/api/v1/projects/${segment(projectId, "projectId")}/graphs/${segment(graphId, "graphId")}/schedules`, input as unknown as CanvasJsonObject, options);
  }

  pauseSchedule(projectId: string, scheduleId: string, options: CanvasRequestOptions = {}): Promise<{ schemaVersion: 1; schedule: CanvasWorkflowSchedule } & CanvasJsonObject> {
    return this.#json("POST", `/api/v1/projects/${segment(projectId, "projectId")}/schedules/${segment(scheduleId, "scheduleId")}/pause`, {}, options);
  }

  resumeSchedule(projectId: string, scheduleId: string, options: CanvasRequestOptions = {}): Promise<{ schemaVersion: 1; schedule: CanvasWorkflowSchedule } & CanvasJsonObject> {
    return this.#json("POST", `/api/v1/projects/${segment(projectId, "projectId")}/schedules/${segment(scheduleId, "scheduleId")}/resume`, {}, options);
  }

  listScheduleTriggers(projectId: string, scheduleId: string, options: CanvasRequestOptions = {}): Promise<{ schemaVersion: 1; schedule: CanvasWorkflowSchedule; triggers: CanvasWorkflowScheduleTrigger[] } & CanvasJsonObject> {
    return this.#json("GET", `/api/v1/projects/${segment(projectId, "projectId")}/schedules/${segment(scheduleId, "scheduleId")}/triggers`, undefined, options);
  }

  getRun(projectId: string, runId: string, options: CanvasRequestOptions = {}): Promise<{ schemaVersion: 1; snapshot: CanvasWorkflowRunSnapshot } & CanvasJsonObject> {
    return this.#json("GET", `/api/v1/projects/${segment(projectId, "projectId")}/runs/${segment(runId, "runId")}`, undefined, options);
  }

  listRunEvents(projectId: string, runId: string, afterSequence?: number, options: CanvasRequestOptions = {}): Promise<{ schemaVersion: 1; projectId: string; runId: string; events: CanvasJsonObject[] } & CanvasJsonObject> {
    const cursor = afterSequence === undefined ? "" : `?afterSequence=${boundedInteger(afterSequence, 0, "afterSequence", 0, Number.MAX_SAFE_INTEGER)}`;
    return this.#json("GET", `/api/v1/projects/${segment(projectId, "projectId")}/runs/${segment(runId, "runId")}/events${cursor}`, undefined, options);
  }

  cancelRun(projectId: string, runId: string, idempotencyKey: string, options: CanvasRequestOptions = {}): Promise<{ schemaVersion: 1; snapshot: CanvasWorkflowRunSnapshot } & CanvasJsonObject> {
    return this.#json("POST", `/api/v1/projects/${segment(projectId, "projectId")}/runs/${segment(runId, "runId")}/cancel`, { idempotencyKey }, options);
  }

  retryRun(projectId: string, runId: string, idempotencyKey: string, options: CanvasRequestOptions = {}): Promise<{ schemaVersion: 1; snapshot: CanvasWorkflowRunSnapshot } & CanvasJsonObject> {
    return this.#json("POST", `/api/v1/projects/${segment(projectId, "projectId")}/runs/${segment(runId, "runId")}/retry`, { idempotencyKey }, options);
  }

  async waitForRun(projectId: string, runId: string, options: CanvasWaitForRunOptions = {}): Promise<CanvasWorkflowRunSnapshot> {
    const pollIntervalMs = boundedInteger(options.pollIntervalMs, 1_000, "pollIntervalMs", 50, 60_000);
    const timeoutMs = boundedInteger(options.timeoutMs, 300_000, "timeoutMs", 1, 24 * 60 * 60 * 1_000);
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const { snapshot } = await this.getRun(projectId, runId, options.signal === undefined ? {} : { signal: options.signal });
      if (TERMINAL_RUN_STATUSES.has(snapshot.status)) return snapshot;
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new CanvasWaitTimeoutError(runId, timeoutMs);
      await delay(Math.min(pollIntervalMs, remaining), options.signal);
    }
  }

  createTask(boardId: string, input: CreateCanvasAgentTaskInput, options: CanvasRequestOptions = {}): Promise<{ taskAttempt: CanvasAgentTaskAttempt } & CanvasJsonObject> {
    return this.#json("POST", `/api/v1/boards/${segment(boardId, "boardId")}/tasks`, input as unknown as CanvasJsonObject, options);
  }

  getTask(boardId: string, taskId: string, options: CanvasRequestOptions = {}): Promise<{ taskAttempt: CanvasAgentTaskAttempt } & CanvasJsonObject> {
    return this.#json("GET", `/api/v1/boards/${segment(boardId, "boardId")}/tasks/${segment(taskId, "taskId")}`, undefined, options);
  }

  listTaskEvents(boardId: string, taskId: string, afterSequence?: number, options: CanvasRequestOptions = {}): Promise<{ events: CanvasJsonObject[]; nextAfterSequence: number | null } & CanvasJsonObject> {
    const cursor = afterSequence === undefined ? "" : `?afterSequence=${boundedInteger(afterSequence, 0, "afterSequence", 0, Number.MAX_SAFE_INTEGER)}`;
    return this.#json("GET", `/api/v1/boards/${segment(boardId, "boardId")}/tasks/${segment(taskId, "taskId")}/events${cursor}`, undefined, options);
  }

  listCandidateSets(boardId: string, taskId: string, options: CanvasRequestOptions = {}): Promise<{ candidateSets: CanvasCandidateSet[] } & CanvasJsonObject> {
    return this.#json("GET", `/api/v1/boards/${segment(boardId, "boardId")}/tasks/${segment(taskId, "taskId")}/candidate-sets`, undefined, options);
  }

  previewCandidateSet(boardId: string, candidateSetId: string, options: CanvasRequestOptions = {}): Promise<CanvasJsonObject> {
    return this.#json("GET", `/api/v1/boards/${segment(boardId, "boardId")}/candidate-sets/${segment(candidateSetId, "candidateSetId")}/preview`, undefined, options);
  }

  applyCandidateSet(boardId: string, candidateSetId: string, input: { idempotencyKey: string; expectedBaseBoardSequence: number }, options: CanvasRequestOptions = {}): Promise<({ result: CanvasJsonObject } | { report: CanvasJsonObject }) & CanvasJsonObject> {
    return this.#json("POST", `/api/v1/boards/${segment(boardId, "boardId")}/candidate-sets/${segment(candidateSetId, "candidateSetId")}/apply`, input as unknown as CanvasJsonObject, options, [409]);
  }

  listArtifactRevisions(projectId: string, artifactId: string, options: CanvasRequestOptions = {}): Promise<{ schemaVersion: 1; artifact: CanvasArtifactRecord; revisions: CanvasArtifactRevision[] } & CanvasJsonObject> {
    return this.#json("GET", `/api/v1/projects/${segment(projectId, "projectId")}/artifacts/${segment(artifactId, "artifactId")}/revisions`, undefined, options);
  }

  getArtifactRevision(projectId: string, artifactId: string, revisionId: string, options: CanvasRequestOptions = {}): Promise<{ schemaVersion: 1; artifact: CanvasArtifactRecord; revision: CanvasArtifactRevision } & CanvasJsonObject> {
    return this.#json("GET", `/api/v1/projects/${segment(projectId, "projectId")}/artifacts/${segment(artifactId, "artifactId")}/revisions/${segment(revisionId, "revisionId")}`, undefined, options);
  }

  async getArtifactExport(projectId: string, artifactId: string, revisionId: string, format: CanvasArtifactExportFormat, options: CanvasRequestOptions = {}): Promise<CanvasArtifactExport> {
    const exportFormat = artifactExportFormat(format);
    const result = await this.#request("GET", `/api/v1/projects/${segment(projectId, "projectId")}/artifacts/${segment(artifactId, "artifactId")}/revisions/${segment(revisionId, "revisionId")}/exports/${exportFormat}`, {
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      maximumBytes: this.#maxDownloadBytes,
    });
    const mediaType = result.response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() ?? "application/octet-stream";
    if (mediaType === "application/json") {
      return { kind: "inline", format: exportFormat, value: jsonFromBytes(result.bytes), mediaType };
    }
    const filename = filenameFromDisposition(result.response.headers.get("content-disposition"));
    const contentHash = result.response.headers.get("x-canvas-content-hash") ?? undefined;
    return {
      kind: "binary",
      format: exportFormat,
      bytes: result.bytes,
      mediaType,
      ...(filename === undefined ? {} : { filename }),
      ...(contentHash === undefined ? {} : { contentHash }),
    };
  }
}
