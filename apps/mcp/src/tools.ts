import {
  CanvasApiError,
  type CanvasArtifactMutation,
  type CanvasArtifactExport,
  type CanvasArtifactExportFormat,
  type CanvasClient,
  type CreateCanvasAgentTaskInput,
  CanvasProtocolError,
  type CanvasJsonObject,
  type CanvasJsonValue,
  CanvasTransportError,
  type CanvasWorkflowBlock,
  type CanvasWorkflowEdge,
} from "@societas/canvas-sdk";

export type CanvasClientPort = Pick<CanvasClient,
  | "listResources"
  | "listResourceRevisions"
  | "getResourceRevision"
  | "mutateArtifact"
  | "listBoardHistory"
  | "mutateBoardHistory"
  | "listGraphs"
  | "getGraph"
  | "createGraph"
  | "saveGraph"
  | "startRun"
  | "getRun"
  | "listRunEvents"
  | "cancelRun"
  | "retryRun"
  | "createTask"
  | "getTask"
  | "listTaskEvents"
  | "listCandidateSets"
  | "previewCandidateSet"
  | "applyCandidateSet"
  | "listArtifactRevisions"
  | "getArtifactRevision"
  | "getArtifactExport"
>;

export interface CanvasMcpToolContext {
  client: CanvasClientPort;
  projectId: string;
  signal?: AbortSignal;
}

export interface McpToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
}

export interface McpToolResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: true;
}

export class McpInvalidParamsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpInvalidParamsError";
  }
}

const segmentSchema = { type: "string", minLength: 1, maxLength: 240 } as const;
const idempotencySchema = { type: "string", minLength: 1, maxLength: 240 } as const;
const positionSchema = {
  type: "object",
  properties: { x: { type: "number" }, y: { type: "number" } },
  required: ["x", "y"],
  additionalProperties: false,
} as const;
const blockSchema = {
  type: "object",
  properties: {
    blockId: segmentSchema,
    kind: { type: "string", minLength: 1, maxLength: 80 },
    label: { type: "string", minLength: 1, maxLength: 240 },
    position: positionSchema,
    config: { type: "object", additionalProperties: true },
  },
  required: ["blockId", "kind", "label", "position", "config"],
  additionalProperties: false,
} as const;
const edgeSchema = {
  type: "object",
  properties: {
    edgeId: segmentSchema,
    sourceBlockId: segmentSchema,
    sourcePortId: segmentSchema,
    targetBlockId: segmentSchema,
    targetPortId: segmentSchema,
  },
  required: ["edgeId", "sourceBlockId", "sourcePortId", "targetBlockId", "targetPortId"],
  additionalProperties: false,
} as const;
const graphProperties = {
  blocks: { type: "array", items: blockSchema, maxItems: 256 },
  edges: { type: "array", items: edgeSchema, maxItems: 1_024 },
  idempotencyKey: idempotencySchema,
} as const;
const readAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const createAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const mutateAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } as const;

function objectSchema(properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> {
  return { type: "object", properties, ...(required.length === 0 ? {} : { required }), additionalProperties: false };
}

export const CANVAS_MCP_TOOLS: readonly McpToolDefinition[] = [
  { name: "list_graphs", title: "List workflow graphs", description: "List current workflow graphs in the authenticated Project.", inputSchema: objectSchema({}), annotations: readAnnotations },
  { name: "get_graph", title: "Get workflow graph", description: "Read one current workflow graph by id.", inputSchema: objectSchema({ graphId: segmentSchema }, ["graphId"]), annotations: readAnnotations },
  { name: "create_graph", title: "Create workflow graph", description: "Create an idempotent server-owned workflow graph in the authenticated Project.", inputSchema: objectSchema(graphProperties, ["blocks", "edges", "idempotencyKey"]), annotations: createAnnotations },
  { name: "save_graph", title: "Save workflow graph", description: "Advance a workflow graph only when expectedVersion still matches.", inputSchema: objectSchema({ graphId: segmentSchema, expectedVersion: { type: "integer", minimum: 1 }, ...graphProperties }, ["graphId", "expectedVersion", "blocks", "edges", "idempotencyKey"]), annotations: mutateAnnotations },
  { name: "start_run", title: "Start workflow Run", description: "Start an idempotent asynchronous Run pinned to the current graph revision.", inputSchema: objectSchema({ graphId: segmentSchema, idempotencyKey: idempotencySchema, maxParallelism: { type: "integer", minimum: 1, maximum: 1_000 }, maxAttemptsPerBlock: { type: "integer", minimum: 1, maximum: 1_000 } }, ["graphId", "idempotencyKey"]), annotations: createAnnotations },
  { name: "get_run", title: "Get workflow Run", description: "Read the durable status and block projection for one Run.", inputSchema: objectSchema({ runId: segmentSchema }, ["runId"]), annotations: readAnnotations },
  { name: "list_run_events", title: "List Run events", description: "Read durable Run events after an optional sequence cursor.", inputSchema: objectSchema({ runId: segmentSchema, afterSequence: { type: "integer", minimum: 0 } }, ["runId"]), annotations: readAnnotations },
  { name: "cancel_run", title: "Cancel workflow Run", description: "Request idempotent cancellation of one Run.", inputSchema: objectSchema({ runId: segmentSchema, idempotencyKey: idempotencySchema }, ["runId", "idempotencyKey"]), annotations: mutateAnnotations },
  { name: "retry_run", title: "Retry workflow Run", description: "Create an idempotent retry for an eligible failed or cancelled Run.", inputSchema: objectSchema({ runId: segmentSchema, idempotencyKey: idempotencySchema }, ["runId", "idempotencyKey"]), annotations: createAnnotations },
  {
    name: "create_agent_task",
    title: "Create Agent task",
    description: "Create an observable, idempotent Agent task from closed structured intent and a pinned selection projection.",
    inputSchema: objectSchema({
      boardId: segmentSchema,
      capability: { type: "string", minLength: 1, maxLength: 160 },
      structuredIntent: { type: "object", additionalProperties: true },
      rawPromptRef: { type: "string", minLength: 1, maxLength: 240 },
      selectionProjection: {
        type: "object",
        properties: {
          selectedElementIds: { type: "array", items: segmentSchema, maxItems: 100 },
          selectedArtifactRevisionId: segmentSchema,
          selectedPageId: segmentSchema,
          selectedSemanticObjectIds: { type: "array", items: segmentSchema, maxItems: 100 },
          pinnedContextRevisionId: segmentSchema,
          pinnedDesignSystemRevisionId: segmentSchema,
          allowedOperationTypes: { type: "array", items: { type: "string", minLength: 1, maxLength: 160 }, maxItems: 100 },
        },
        required: ["selectedElementIds", "pinnedContextRevisionId", "allowedOperationTypes"],
        additionalProperties: false,
      },
      contextRevisionId: segmentSchema,
      designSystemRevisionId: segmentSchema,
      baseBoardRevision: { type: "integer", minimum: 0 },
      visibility: { type: "string", enum: ["private", "shared"] },
      idempotencyKey: idempotencySchema,
    }, ["boardId", "capability", "structuredIntent", "selectionProjection", "contextRevisionId", "baseBoardRevision", "visibility", "idempotencyKey"]),
    annotations: createAnnotations,
  },
  { name: "get_agent_task", title: "Get Agent task", description: "Read one durable Agent task and current attempt.", inputSchema: objectSchema({ boardId: segmentSchema, taskId: segmentSchema }, ["boardId", "taskId"]), annotations: readAnnotations },
  { name: "list_agent_task_events", title: "List Agent task events", description: "Read observable Agent task events after an optional sequence cursor.", inputSchema: objectSchema({ boardId: segmentSchema, taskId: segmentSchema, afterSequence: { type: "integer", minimum: 0 } }, ["boardId", "taskId"]), annotations: readAnnotations },
  { name: "list_candidate_sets", title: "List candidate sets", description: "List candidate output sets created by one Agent task.", inputSchema: objectSchema({ boardId: segmentSchema, taskId: segmentSchema }, ["boardId", "taskId"]), annotations: readAnnotations },
  { name: "preview_candidate_set", title: "Preview candidate set", description: "Read a candidate set's proposed operations and conflicts before apply.", inputSchema: objectSchema({ boardId: segmentSchema, candidateSetId: segmentSchema }, ["boardId", "candidateSetId"]), annotations: readAnnotations },
  { name: "apply_candidate_set", title: "Apply candidate set", description: "Atomically apply an eligible candidate set at an explicit Board sequence or return a structured conflict report.", inputSchema: objectSchema({ boardId: segmentSchema, candidateSetId: segmentSchema, idempotencyKey: idempotencySchema, expectedBaseBoardSequence: { type: "integer", minimum: 0 } }, ["boardId", "candidateSetId", "idempotencyKey", "expectedBaseBoardSequence"]), annotations: mutateAnnotations },
  { name: "list_artifact_revisions", title: "List Artifact revisions", description: "List immutable revisions and current Artifact metadata.", inputSchema: objectSchema({ artifactId: segmentSchema }, ["artifactId"]), annotations: readAnnotations },
  { name: "get_artifact_revision", title: "Get Artifact revision", description: "Read one immutable Artifact revision and its native document.", inputSchema: objectSchema({ artifactId: segmentSchema, revisionId: segmentSchema }, ["artifactId", "revisionId"]), annotations: readAnnotations },
  { name: "get_artifact_export", title: "Get Artifact export", description: "Export one immutable Artifact revision. Binary outputs are base64 and bounded by MCP_MAX_EXPORT_BYTES.", inputSchema: objectSchema({ artifactId: segmentSchema, revisionId: segmentSchema, format: { type: "string", enum: ["svg", "png", "html", "zip", "pdf", "pptx", "docx", "xlsx"] } }, ["artifactId", "revisionId", "format"]), annotations: readAnnotations },
  { name: "list_resources", title: "List project resources", description: "Find project resources, fixed versions and placements, including resources not on the current Canvas. Unknown document kinds are read-only.", inputSchema: objectSchema({ limit: { type: "integer", minimum: 1, maximum: 100 }, cursor: { type: "string", maxLength: 4096 } }, []), annotations: readAnnotations },
  { name: "list_resource_revisions", title: "List resource versions", description: "Read a paginated immutable version history for any resource kind.", inputSchema: objectSchema({ artifactId: segmentSchema, limit: { type: "integer", minimum: 1, maximum: 100 }, cursor: { type: "string", maxLength: 4096 } }, ["artifactId"]), annotations: readAnnotations },
  { name: "get_resource_revision", title: "Read resource version", description: "Read the exact editable document envelope or preserve unknown future fields as read-only JSON.", inputSchema: objectSchema({ artifactId: segmentSchema, revisionId: segmentSchema }, ["artifactId", "revisionId"]), annotations: readAnnotations },
  { name: "mutate_artifact", title: "Change a resource placement", description: "Create, save, place, fork, pin, remove, update, or restore. Pass an explicit placement target with artifactId/revisionId/elementRevision, head CAS for save/restore, and exact resource proofs for create/save. Preserve mutationId when retrying. Historical editing requires fork. Removal preserves resource history.", inputSchema: objectSchema({ boardId: segmentSchema, mutation: { type: "object", properties: { operation: { enum: ["create", "save", "place", "fork", "pin", "remove", "update", "restore"] }, mutationId: idempotencySchema, clientTimestamp: { type: "string" } }, required: ["operation", "mutationId", "clientTimestamp"], additionalProperties: true } }, ["boardId", "mutation"]), annotations: mutateAnnotations },
  { name: "list_board_history", title: "Read Canvas history", description: "Read the caller's durable Canvas actions and undo/redo availability.", inputSchema: objectSchema({ boardId: segmentSchema, beforeSequence: { type: "integer", minimum: 1 } }, ["boardId"]), annotations: readAnnotations },
  { name: "mutate_board_history", title: "Undo or redo Canvas action", description: "Compensate an exact history transaction. Changes placements while retaining immutable resource versions.", inputSchema: objectSchema({ boardId: segmentSchema, action: { enum: ["undo", "redo"] }, mutationId: idempotencySchema, originalTransactionId: segmentSchema, expectedTransactionId: segmentSchema }, ["boardId", "action", "mutationId", "originalTransactionId", "expectedTransactionId"]), annotations: mutateAnnotations },
] as const;

function plainObject(value: unknown, label: string, allowed: readonly string[]): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new McpInvalidParamsError(`${label} must be an object.`);
  const prototype = Object.getPrototypeOf(value) as unknown;
  if (prototype !== Object.prototype && prototype !== null) throw new McpInvalidParamsError(`${label} must be a plain object.`);
  const input = value as Record<string, unknown>;
  if (Reflect.ownKeys(input).some((key) => typeof key !== "string" || !allowed.includes(key))) {
    throw new McpInvalidParamsError(`${label} contains an unsupported field.`);
  }
  return input;
}

function text(value: unknown, label: string, maximum = 240): string {
  if (typeof value !== "string" || value.length === 0 || value.length > maximum) {
    throw new McpInvalidParamsError(`${label} must be a bounded non-empty string.`);
  }
  return value;
}

function segment(value: unknown, label: string): string {
  const result = text(value, label);
  if (result.includes("/")) throw new McpInvalidParamsError(`${label} must be one path segment.`);
  return result;
}

function integer(value: unknown, label: string, minimum: number, maximum = Number.MAX_SAFE_INTEGER): number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum || (value as number) > maximum) {
    throw new McpInvalidParamsError(`${label} must be an integer from ${minimum} through ${maximum}.`);
  }
  return value as number;
}

function optionalInteger(value: unknown, label: string, minimum: number, maximum = Number.MAX_SAFE_INTEGER): number | undefined {
  return value === undefined ? undefined : integer(value, label, minimum, maximum);
}

function stringArray(value: unknown, label: string, maximum: number, segmentValues = true): string[] {
  if (!Array.isArray(value) || value.length > maximum) throw new McpInvalidParamsError(`${label} must be an array with at most ${maximum} entries.`);
  return value.map((item, index) => segmentValues ? segment(item, `${label}[${index}]`) : text(item, `${label}[${index}]`, 160));
}

function jsonValue(value: unknown, label: string, depth = 0, budget = { remaining: 10_000 }): CanvasJsonValue {
  budget.remaining -= 1;
  if (budget.remaining < 0 || depth > 32) throw new McpInvalidParamsError(`${label} exceeds the JSON complexity limit.`);
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new McpInvalidParamsError(`${label} contains a non-finite number.`);
    return value;
  }
  if (Array.isArray(value)) return value.map((item, index) => jsonValue(item, `${label}[${index}]`, depth + 1, budget));
  if (typeof value !== "object") throw new McpInvalidParamsError(`${label} must contain only JSON values.`);
  const input = value as Record<string, unknown>;
  const prototype = Object.getPrototypeOf(input) as unknown;
  if ((prototype !== Object.prototype && prototype !== null) || Reflect.ownKeys(input).some((key) => typeof key !== "string" || key.length > 240)) {
    throw new McpInvalidParamsError(`${label} must contain only bounded plain JSON objects.`);
  }
  return Object.fromEntries(Object.entries(input).map(([key, item]) => [key, jsonValue(item, `${label}.${key}`, depth + 1, budget)]));
}

function jsonObject(value: unknown, label: string): CanvasJsonObject {
  const result = jsonValue(value, label);
  if (typeof result !== "object" || result === null || Array.isArray(result)) throw new McpInvalidParamsError(`${label} must be a JSON object.`);
  return result;
}

function workflowBlocks(value: unknown): CanvasWorkflowBlock[] {
  if (!Array.isArray(value) || value.length > 256) throw new McpInvalidParamsError("blocks must contain at most 256 entries.");
  return value.map((raw, index) => {
    const input = plainObject(raw, `blocks[${index}]`, ["blockId", "kind", "label", "position", "config"]);
    const position = plainObject(input["position"], `blocks[${index}].position`, ["x", "y"]);
    const x = position["x"];
    const y = position["y"];
    if (typeof x !== "number" || !Number.isFinite(x) || typeof y !== "number" || !Number.isFinite(y)) {
      throw new McpInvalidParamsError(`blocks[${index}].position must contain finite x and y.`);
    }
    return {
      blockId: segment(input["blockId"], `blocks[${index}].blockId`),
      kind: text(input["kind"], `blocks[${index}].kind`, 80),
      label: text(input["label"], `blocks[${index}].label`),
      position: { x, y },
      config: jsonObject(input["config"], `blocks[${index}].config`),
    };
  });
}

function workflowEdges(value: unknown): CanvasWorkflowEdge[] {
  if (!Array.isArray(value) || value.length > 1_024) throw new McpInvalidParamsError("edges must contain at most 1024 entries.");
  return value.map((raw, index) => {
    const input = plainObject(raw, `edges[${index}]`, ["edgeId", "sourceBlockId", "sourcePortId", "targetBlockId", "targetPortId"]);
    return {
      edgeId: segment(input["edgeId"], `edges[${index}].edgeId`),
      sourceBlockId: segment(input["sourceBlockId"], `edges[${index}].sourceBlockId`),
      sourcePortId: segment(input["sourcePortId"], `edges[${index}].sourcePortId`),
      targetBlockId: segment(input["targetBlockId"], `edges[${index}].targetBlockId`),
      targetPortId: segment(input["targetPortId"], `edges[${index}].targetPortId`),
    };
  });
}

function taskInput(raw: Record<string, unknown>): CreateCanvasAgentTaskInput {
  const projection = plainObject(raw["selectionProjection"], "selectionProjection", [
    "selectedElementIds", "selectedArtifactRevisionId", "selectedPageId", "selectedSemanticObjectIds",
    "pinnedContextRevisionId", "pinnedDesignSystemRevisionId", "allowedOperationTypes",
  ]);
  const visibility = raw["visibility"];
  if (visibility !== "private" && visibility !== "shared") throw new McpInvalidParamsError("visibility must be private or shared.");
  return {
    capability: text(raw["capability"], "capability", 160),
    structuredIntent: jsonObject(raw["structuredIntent"], "structuredIntent"),
    ...(raw["rawPromptRef"] === undefined ? {} : { rawPromptRef: segment(raw["rawPromptRef"], "rawPromptRef") }),
    selectionProjection: {
      selectedElementIds: stringArray(projection["selectedElementIds"], "selectionProjection.selectedElementIds", 100),
      ...(projection["selectedArtifactRevisionId"] === undefined ? {} : { selectedArtifactRevisionId: segment(projection["selectedArtifactRevisionId"], "selectionProjection.selectedArtifactRevisionId") }),
      ...(projection["selectedPageId"] === undefined ? {} : { selectedPageId: segment(projection["selectedPageId"], "selectionProjection.selectedPageId") }),
      ...(projection["selectedSemanticObjectIds"] === undefined ? {} : { selectedSemanticObjectIds: stringArray(projection["selectedSemanticObjectIds"], "selectionProjection.selectedSemanticObjectIds", 100) }),
      pinnedContextRevisionId: segment(projection["pinnedContextRevisionId"], "selectionProjection.pinnedContextRevisionId"),
      ...(projection["pinnedDesignSystemRevisionId"] === undefined ? {} : { pinnedDesignSystemRevisionId: segment(projection["pinnedDesignSystemRevisionId"], "selectionProjection.pinnedDesignSystemRevisionId") }),
      allowedOperationTypes: stringArray(projection["allowedOperationTypes"], "selectionProjection.allowedOperationTypes", 100, false),
    },
    contextRevisionId: segment(raw["contextRevisionId"], "contextRevisionId"),
    ...(raw["designSystemRevisionId"] === undefined ? {} : { designSystemRevisionId: segment(raw["designSystemRevisionId"], "designSystemRevisionId") }),
    baseBoardRevision: integer(raw["baseBoardRevision"], "baseBoardRevision", 0),
    visibility,
    idempotencyKey: text(raw["idempotencyKey"], "idempotencyKey"),
  };
}

function exportFormat(value: unknown): CanvasArtifactExportFormat {
  if (value !== "svg" && value !== "png" && value !== "html" && value !== "zip" && value !== "pdf" && value !== "pptx" && value !== "docx" && value !== "xlsx") {
    throw new McpInvalidParamsError("format must be svg, png, html, zip, pdf, pptx, docx, or xlsx.");
  }
  return value;
}

function exportResult(value: CanvasArtifactExport): CanvasJsonObject {
  if (value.kind === "inline") return { kind: value.kind, format: value.format, mediaType: value.mediaType, value: value.value };
  return {
    kind: value.kind,
    format: value.format,
    mediaType: value.mediaType,
    sizeBytes: value.bytes.byteLength,
    base64: Buffer.from(value.bytes).toString("base64"),
    ...(value.filename === undefined ? {} : { filename: value.filename }),
    ...(value.contentHash === undefined ? {} : { contentHash: value.contentHash }),
  };
}

function result(value: CanvasJsonObject): McpToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

function errorResult(error: unknown): McpToolResult {
  let payload: CanvasJsonObject;
  if (error instanceof CanvasApiError) {
    payload = {
      error: {
        kind: "api",
        statusCode: error.statusCode,
        code: error.code,
        message: error.message,
        ...(error.detail === undefined ? {} : { detail: error.detail }),
      },
    };
  } else if (error instanceof CanvasProtocolError) {
    payload = { error: { kind: "protocol", code: "canvas_protocol_error", message: error.message } };
  } else if (error instanceof CanvasTransportError) {
    payload = { error: { kind: "transport", code: "canvas_unavailable", message: error.message } };
  } else {
    payload = { error: { kind: "system", code: "mcp_tool_failed", message: "The Canvas MCP tool failed safely." } };
  }
  return { content: [{ type: "text", text: JSON.stringify(payload) }], isError: true };
}

export async function callCanvasMcpTool(name: string, rawArguments: unknown, context: CanvasMcpToolContext): Promise<McpToolResult> {
  const args = rawArguments === undefined ? {} : rawArguments;
  const reqOpts = context.signal === undefined ? undefined : { signal: context.signal };
  const trailingOpts: [] | [{ signal: AbortSignal }] = reqOpts === undefined ? [] : [reqOpts];
  try {
    switch (name) {
      case "list_resources":
      case "list_resource_revisions": {
        const input = plainObject(args, "arguments", name === "list_resources" ? ["limit", "cursor"] : ["artifactId", "limit", "cursor"]);
        const page = { ...(input["limit"] === undefined ? {} : { limit: integer(input["limit"], "limit", 1, 100) }), ...(input["cursor"] === undefined ? {} : { cursor: text(input["cursor"], "cursor", 4096) }) };
        return result(name === "list_resources" ? await context.client.listResources(context.projectId, page, ...trailingOpts) : await context.client.listResourceRevisions(context.projectId, segment(input["artifactId"], "artifactId"), page, ...trailingOpts));
      }
      case "get_resource_revision": {
        const input = plainObject(args, "arguments", ["artifactId", "revisionId"]);
        return result(await context.client.getResourceRevision(context.projectId, segment(input["artifactId"], "artifactId"), segment(input["revisionId"], "revisionId"), ...trailingOpts));
      }
      case "mutate_artifact": {
        const input = plainObject(args, "arguments", ["boardId", "mutation"]), mutation = jsonObject(input["mutation"], "mutation");
        if (!["create", "save", "place", "fork", "pin", "remove", "update", "restore"].includes(String(mutation["operation"]))) throw new McpInvalidParamsError("Unknown artifact mutation operation.");
        text(mutation["mutationId"], "mutation.mutationId"); text(mutation["clientTimestamp"], "mutation.clientTimestamp");
        return result(await context.client.mutateArtifact(context.projectId, segment(input["boardId"], "boardId"), mutation as unknown as CanvasArtifactMutation, ...trailingOpts));
      }
      case "list_board_history": {
        const input = plainObject(args, "arguments", ["boardId", "beforeSequence"]);
        return result(await context.client.listBoardHistory(context.projectId, segment(input["boardId"], "boardId"), optionalInteger(input["beforeSequence"], "beforeSequence", 1), ...trailingOpts));
      }
      case "mutate_board_history": {
        const input = plainObject(args, "arguments", ["boardId", "action", "mutationId", "originalTransactionId", "expectedTransactionId"]);
        const action = input["action"]; if (action !== "undo" && action !== "redo") throw new McpInvalidParamsError("History action must be undo or redo.");
        return result(await context.client.mutateBoardHistory(context.projectId, segment(input["boardId"], "boardId"), action, { mutationId: text(input["mutationId"], "mutationId"), originalTransactionId: segment(input["originalTransactionId"], "originalTransactionId"), expectedTransactionId: segment(input["expectedTransactionId"], "expectedTransactionId") }, ...trailingOpts));
      }
      case "list_graphs": {
        plainObject(args, "arguments", []);
        return result(await context.client.listGraphs(context.projectId, ...trailingOpts));
      }
      case "get_graph": {
        const input = plainObject(args, "arguments", ["graphId"]);
        return result(await context.client.getGraph(context.projectId, segment(input["graphId"], "graphId"), ...trailingOpts));
      }
      case "create_graph": {
        const input = plainObject(args, "arguments", ["blocks", "edges", "idempotencyKey"]);
        return result(await context.client.createGraph(context.projectId, { blocks: workflowBlocks(input["blocks"]), edges: workflowEdges(input["edges"]), idempotencyKey: text(input["idempotencyKey"], "idempotencyKey") }, ...trailingOpts));
      }
      case "save_graph": {
        const input = plainObject(args, "arguments", ["graphId", "expectedVersion", "blocks", "edges", "idempotencyKey"]);
        return result(await context.client.saveGraph(context.projectId, segment(input["graphId"], "graphId"), { expectedVersion: integer(input["expectedVersion"], "expectedVersion", 1), blocks: workflowBlocks(input["blocks"]), edges: workflowEdges(input["edges"]), idempotencyKey: text(input["idempotencyKey"], "idempotencyKey") }, ...trailingOpts));
      }
      case "start_run": {
        const input = plainObject(args, "arguments", ["graphId", "idempotencyKey", "maxParallelism", "maxAttemptsPerBlock"]);
        const maxParallelism = optionalInteger(input["maxParallelism"], "maxParallelism", 1, 1_000);
        const maxAttemptsPerBlock = optionalInteger(input["maxAttemptsPerBlock"], "maxAttemptsPerBlock", 1, 1_000);
        return result(await context.client.startRun(context.projectId, segment(input["graphId"], "graphId"), {
          idempotencyKey: text(input["idempotencyKey"], "idempotencyKey"),
          ...(maxParallelism === undefined ? {} : { maxParallelism }),
          ...(maxAttemptsPerBlock === undefined ? {} : { maxAttemptsPerBlock }),
        }, ...trailingOpts));
      }
      case "get_run": {
        const input = plainObject(args, "arguments", ["runId"]);
        return result(await context.client.getRun(context.projectId, segment(input["runId"], "runId"), ...trailingOpts));
      }
      case "list_run_events": {
        const input = plainObject(args, "arguments", ["runId", "afterSequence"]);
        return result(await context.client.listRunEvents(context.projectId, segment(input["runId"], "runId"), optionalInteger(input["afterSequence"], "afterSequence", 0), ...trailingOpts));
      }
      case "cancel_run":
      case "retry_run": {
        const input = plainObject(args, "arguments", ["runId", "idempotencyKey"]);
        const runId = segment(input["runId"], "runId");
        const idempotencyKey = text(input["idempotencyKey"], "idempotencyKey");
        return result(name === "cancel_run"
          ? await context.client.cancelRun(context.projectId, runId, idempotencyKey, ...trailingOpts)
          : await context.client.retryRun(context.projectId, runId, idempotencyKey, ...trailingOpts));
      }
      case "create_agent_task": {
        const input = plainObject(args, "arguments", ["boardId", "capability", "structuredIntent", "rawPromptRef", "selectionProjection", "contextRevisionId", "designSystemRevisionId", "baseBoardRevision", "visibility", "idempotencyKey"]);
        return result(await context.client.createTask(segment(input["boardId"], "boardId"), taskInput(input), ...trailingOpts));
      }
      case "get_agent_task":
      case "list_agent_task_events":
      case "list_candidate_sets": {
        const allowed = name === "list_agent_task_events" ? ["boardId", "taskId", "afterSequence"] : ["boardId", "taskId"];
        const input = plainObject(args, "arguments", allowed);
        const boardId = segment(input["boardId"], "boardId");
        const taskId = segment(input["taskId"], "taskId");
        if (name === "get_agent_task") return result(await context.client.getTask(boardId, taskId, ...trailingOpts));
        if (name === "list_candidate_sets") return result(await context.client.listCandidateSets(boardId, taskId, ...trailingOpts));
        return result(await context.client.listTaskEvents(boardId, taskId, optionalInteger(input["afterSequence"], "afterSequence", 0), ...trailingOpts));
      }
      case "preview_candidate_set": {
        const input = plainObject(args, "arguments", ["boardId", "candidateSetId"]);
        return result(await context.client.previewCandidateSet(segment(input["boardId"], "boardId"), segment(input["candidateSetId"], "candidateSetId"), ...trailingOpts));
      }
      case "apply_candidate_set": {
        const input = plainObject(args, "arguments", ["boardId", "candidateSetId", "idempotencyKey", "expectedBaseBoardSequence"]);
        return result(await context.client.applyCandidateSet(
          segment(input["boardId"], "boardId"),
          segment(input["candidateSetId"], "candidateSetId"),
          {
            idempotencyKey: text(input["idempotencyKey"], "idempotencyKey"),
            expectedBaseBoardSequence: integer(input["expectedBaseBoardSequence"], "expectedBaseBoardSequence", 0),
          },
          ...trailingOpts,
        ));
      }
      case "list_artifact_revisions": {
        const input = plainObject(args, "arguments", ["artifactId"]);
        return result(await context.client.listArtifactRevisions(context.projectId, segment(input["artifactId"], "artifactId"), ...trailingOpts));
      }
      case "get_artifact_revision": {
        const input = plainObject(args, "arguments", ["artifactId", "revisionId"]);
        return result(await context.client.getArtifactRevision(context.projectId, segment(input["artifactId"], "artifactId"), segment(input["revisionId"], "revisionId"), ...trailingOpts));
      }
      case "get_artifact_export": {
        const input = plainObject(args, "arguments", ["artifactId", "revisionId", "format"]);
        return result(exportResult(await context.client.getArtifactExport(context.projectId, segment(input["artifactId"], "artifactId"), segment(input["revisionId"], "revisionId"), exportFormat(input["format"]), ...trailingOpts)));
      }
      default:
        throw new McpInvalidParamsError(`Unknown Canvas MCP tool: ${name}.`);
    }
  } catch (error) {
    if (error instanceof McpInvalidParamsError) throw error;
    return errorResult(error);
  }
}
