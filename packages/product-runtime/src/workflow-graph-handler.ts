import { createHash } from "node:crypto";

import type { ISODateTime } from "@societas/board-schema";
import {
  canonicalWorkflowValue,
  validateWorkflowGraphDocument,
  type WorkflowEdge,
  type WorkflowGraphDocument,
  type WorkflowBlock,
} from "@societas/workflow-graph";

export interface WorkflowGraphSaveRequest {
  document: WorkflowGraphDocument;
  expectedVersion: number;
  actorId: string;
  idempotencyKey: string;
}

export interface WorkflowGraphProductPort {
  getCurrentGraph(projectId: string, graphId: string): Promise<WorkflowGraphDocument | undefined>;
  getGraphRevision(
    projectId: string,
    graphId: string,
    version: number,
  ): Promise<WorkflowGraphDocument | undefined>;
  listCurrentBoardGraphs(projectId: string, boardId: string): Promise<WorkflowGraphDocument[]>;
  saveGraph(input: WorkflowGraphSaveRequest): Promise<WorkflowGraphDocument>;
}

export interface WorkflowGraphHandlerConfig {
  projectId: string;
  boardId: string;
  actorId: string;
  idempotencyScope?: string;
  authorizeProject(projectId: string): boolean;
}

export interface WorkflowGraphHandlerIdentity {
  now(): ISODateTime;
}

interface HandlerResponse {
  statusCode: number;
  body: unknown;
}

interface RequestEnvelope {
  method: string;
  path: string;
  body?: unknown;
}

interface GraphWriteBody {
  blocks: WorkflowBlock[];
  edges: WorkflowEdge[];
  idempotencyKey: string;
}

interface GraphSaveBody extends GraphWriteBody {
  expectedVersion: number;
}

const DEFAULT_IDENTITY: WorkflowGraphHandlerIdentity = {
  now: () => new Date().toISOString() as ISODateTime,
};

function rejection(
  statusCode: number,
  code: string,
  message: string,
  detail?: Record<string, unknown>,
): HandlerResponse {
  return {
    statusCode,
    body: { rejection: { code, message, ...(detail === undefined ? {} : { detail }) } },
  };
}

function object(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null
    ? value as Record<string, unknown>
    : undefined;
}

function closed(
  value: unknown,
  fields: readonly string[],
): Record<string, unknown> | undefined {
  const record = object(value);
  if (record === undefined) return undefined;
  const allowed = new Set(fields);
  return Reflect.ownKeys(record).every(
    (field) => typeof field === "string" && allowed.has(field),
  ) ? record : undefined;
}

function request(raw: unknown): RequestEnvelope | undefined {
  const value = closed(raw, ["method", "path", "body"]);
  if (value === undefined || typeof value["method"] !== "string" || typeof value["path"] !== "string") {
    return undefined;
  }
  return {
    method: value["method"],
    path: value["path"],
    ...(value["body"] === undefined ? {} : { body: value["body"] }),
  };
}

function decodeSegment(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  try {
    const decoded = decodeURIComponent(value);
    return decoded.length > 0 && !decoded.includes("/") ? decoded : undefined;
  } catch {
    return undefined;
  }
}

function idempotencyKey(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= 512
    ? value
    : undefined;
}

function graphWriteBody(value: unknown): GraphWriteBody | undefined {
  const body = closed(value, ["blocks", "edges", "idempotencyKey"]);
  const key = idempotencyKey(body?.["idempotencyKey"]);
  if (
    body === undefined
    || key === undefined
    || !Array.isArray(body["blocks"])
    || body["blocks"].length > 256
    || !Array.isArray(body["edges"])
    || body["edges"].length > 1_024
  ) {
    return undefined;
  }
  return {
    blocks: structuredClone(body["blocks"]) as WorkflowBlock[],
    edges: structuredClone(body["edges"]) as WorkflowEdge[],
    idempotencyKey: key,
  };
}

function graphSaveBody(value: unknown): GraphSaveBody | undefined {
  const body = closed(value, ["blocks", "edges", "expectedVersion", "idempotencyKey"]);
  const key = idempotencyKey(body?.["idempotencyKey"]);
  const expectedVersion = body?.["expectedVersion"];
  if (
    body === undefined
    || key === undefined
    || !Array.isArray(body["blocks"])
    || body["blocks"].length > 256
    || !Array.isArray(body["edges"])
    || body["edges"].length > 1_024
    || !Number.isSafeInteger(expectedVersion)
    || (expectedVersion as number) < 1
  ) return undefined;
  return {
    blocks: structuredClone(body["blocks"]) as WorkflowBlock[],
    edges: structuredClone(body["edges"]) as WorkflowEdge[],
    expectedVersion: expectedVersion as number,
    idempotencyKey: key,
  };
}

function graphId(projectId: string, actorId: string, key: string): string {
  const digest = createHash("sha256")
    .update(`${projectId}\u0000${actorId}\u0000${key}`)
    .digest("hex")
    .slice(0, 24);
  return `workflow:${digest}`;
}

function sameContent(
  document: WorkflowGraphDocument,
  input: Pick<GraphWriteBody, "blocks" | "edges">,
): boolean {
  return canonicalWorkflowValue(document.blocks) === canonicalWorkflowValue(input.blocks)
    && canonicalWorkflowValue(document.edges) === canonicalWorkflowValue(input.edges);
}

function validateDocument(document: WorkflowGraphDocument): HandlerResponse | undefined {
  try {
    validateWorkflowGraphDocument(document);
    return undefined;
  } catch (error) {
    return rejection(
      400,
      "invalid_workflow_graph",
      "Workflow blocks and edges do not form a valid editable graph.",
      { reason: error instanceof Error ? error.message : String(error) },
    );
  }
}

function isStoreConflict(error: unknown): boolean {
  return typeof error === "object"
    && error !== null
    && (error as { name?: unknown }).name === "WorkflowGraphStoreError"
    && (error as { code?: unknown }).code === "conflicting_record";
}

function graphBody(document: WorkflowGraphDocument): Record<string, unknown> {
  return { schemaVersion: 1, graph: structuredClone(document) };
}

export function createWorkflowGraphHandler(
  port: WorkflowGraphProductPort,
  config: WorkflowGraphHandlerConfig,
  identity: WorkflowGraphHandlerIdentity = DEFAULT_IDENTITY,
) {
  return async (raw: unknown): Promise<HandlerResponse> => {
    const envelope = request(raw);
    if (envelope === undefined || envelope.path.includes("?")) {
      return rejection(400, "invalid_workflow_request", "Workflow request is malformed.");
    }
    const route = /^\/api\/projects\/([^/]+)\/workflows(?:\/([^/]+)(\/save)?)?$/.exec(envelope.path);
    const projectId = decodeSegment(route?.[1]);
    const rawGraphId = route?.[2];
    const requestedGraphId = decodeSegment(rawGraphId);
    const save = route?.[3] === "/save";
    if (route === null || projectId === undefined || (rawGraphId !== undefined && requestedGraphId === undefined)) {
      return rejection(404, "workflow_route_not_found", "Workflow route was not found.");
    }
    if (projectId !== config.projectId || !config.authorizeProject(projectId)) {
      return rejection(404, "workflow_project_not_found", "Project was not found.");
    }

    if (envelope.method === "GET" && requestedGraphId === undefined) {
      const graphs = await port.listCurrentBoardGraphs(projectId, config.boardId);
      return {
        statusCode: 200,
        body: { schemaVersion: 1, projectId, boardId: config.boardId, graphs },
      };
    }
    if (envelope.method === "GET" && requestedGraphId !== undefined && !save) {
      const document = await port.getCurrentGraph(projectId, requestedGraphId);
      return document === undefined || document.boardId !== config.boardId
        ? rejection(404, "workflow_graph_not_found", "Workflow graph was not found.")
        : { statusCode: 200, body: graphBody(document) };
    }

    if (envelope.method === "POST" && requestedGraphId === undefined) {
      const input = graphWriteBody(envelope.body);
      if (input === undefined) {
        return rejection(400, "invalid_workflow_graph", "Create input must contain blocks, edges, and idempotencyKey.");
      }
      const id = graphId(projectId, config.actorId, config.idempotencyScope === undefined ? input.idempotencyKey : `${config.idempotencyScope}\0${input.idempotencyKey}`);
      const existing = await port.getGraphRevision(projectId, id, 1);
      if (existing !== undefined) {
        const candidate = { ...structuredClone(existing), blocks: input.blocks, edges: input.edges };
        const invalid = validateDocument(candidate);
        if (invalid !== undefined) return invalid;
        return sameContent(existing, input)
          ? { statusCode: 200, body: graphBody(existing) }
          : rejection(409, "workflow_idempotency_conflict", "Workflow create key was reused with different content.");
      }
      const createdAt = identity.now();
      const document: WorkflowGraphDocument = {
        graphId: id,
        projectId,
        boardId: config.boardId,
        version: 1,
        blocks: input.blocks,
        edges: input.edges,
        createdBy: config.actorId,
        updatedBy: config.actorId,
        createdAt,
        updatedAt: createdAt,
      };
      const invalid = validateDocument(document);
      if (invalid !== undefined) return invalid;
      try {
        const stored = await port.saveGraph({
          document,
          expectedVersion: 0,
          actorId: config.actorId,
          idempotencyKey: input.idempotencyKey,
        });
        return { statusCode: 201, body: graphBody(stored) };
      } catch (error) {
        if (!isStoreConflict(error)) throw error;
        const winner = await port.getGraphRevision(projectId, id, 1);
        return winner !== undefined && sameContent(winner, input)
          ? { statusCode: 200, body: graphBody(winner) }
          : rejection(409, "workflow_create_conflict", "Workflow graph could not be created atomically.");
      }
    }

    if (envelope.method === "POST" && requestedGraphId !== undefined && save) {
      const input = graphSaveBody(envelope.body);
      if (input === undefined) {
        return rejection(400, "invalid_workflow_graph", "Save input must contain expectedVersion, blocks, edges, and idempotencyKey.");
      }
      const base = await port.getGraphRevision(projectId, requestedGraphId, input.expectedVersion);
      if (base === undefined || base.boardId !== config.boardId) {
        return rejection(404, "workflow_graph_not_found", "Expected workflow graph revision was not found.");
      }
      const targetVersion = input.expectedVersion + 1;
      const document: WorkflowGraphDocument = {
        ...structuredClone(base),
        version: targetVersion,
        blocks: input.blocks,
        edges: input.edges,
        updatedBy: config.actorId,
        updatedAt: identity.now(),
      };
      const invalid = validateDocument(document);
      if (invalid !== undefined) return invalid;
      const target = await port.getGraphRevision(projectId, requestedGraphId, targetVersion);
      if (target !== undefined) {
        return sameContent(target, input)
          ? { statusCode: 200, body: graphBody(target) }
          : rejection(409, "workflow_save_conflict", "Workflow graph already advanced with different content.", {
              currentVersion: (await port.getCurrentGraph(projectId, requestedGraphId))?.version,
            });
      }
      const current = await port.getCurrentGraph(projectId, requestedGraphId);
      if (current?.version !== input.expectedVersion) {
        return rejection(409, "workflow_save_conflict", "Workflow graph changed before this save.", {
          expectedVersion: input.expectedVersion,
          currentVersion: current?.version,
        });
      }
      try {
        const stored = await port.saveGraph({
          document,
          expectedVersion: input.expectedVersion,
          actorId: config.actorId,
          idempotencyKey: input.idempotencyKey,
        });
        return { statusCode: 200, body: graphBody(stored) };
      } catch (error) {
        if (!isStoreConflict(error)) throw error;
        const winner = await port.getGraphRevision(projectId, requestedGraphId, targetVersion);
        return winner !== undefined && sameContent(winner, input)
          ? { statusCode: 200, body: graphBody(winner) }
          : rejection(409, "workflow_save_conflict", "Workflow graph changed before this save.");
      }
    }

    return rejection(404, "workflow_route_not_found", "Workflow route was not found.");
  };
}
