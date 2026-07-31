import { createHash } from "node:crypto";

import type { ISODateTime } from "@societas/board-schema";
import {
  assertWorkflowGraphRunnable,
  type CreateWorkflowRunInput,
  type WorkflowGraphDocument,
  type WorkflowGraphReader,
  type WorkflowRun,
  type WorkflowRunEvent,
  type WorkflowRunSnapshot,
  type WorkflowRunStore,
} from "@societas/workflow-graph";
import { WorkflowRunEngine } from "@societas/workflow-graph";

export interface WorkflowRunHandlerConfig {
  projectId: string;
  actorId: string;
  authorizeProject(projectId: string): boolean;
}

export interface WorkflowRunHandlerIdentity {
  now(): ISODateTime;
}

export interface WorkflowRunProductPort {
  graphReader: WorkflowGraphReader & {
    getCurrentGraph(projectId: string, graphId: string): Promise<WorkflowGraphDocument | undefined>;
  };
  runStore: WorkflowRunStore;
  engine: WorkflowRunEngine;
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

interface StartBody {
  idempotencyKey: string;
  maxParallelism: number;
  maxAttemptsPerBlock: number;
}

const DEFAULT_IDENTITY: WorkflowRunHandlerIdentity = {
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

function closed(value: unknown, fields: readonly string[]): Record<string, unknown> | undefined {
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

function key(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= 512
    ? value
    : undefined;
}

function startBody(value: unknown): StartBody | undefined {
  const body = closed(value, ["idempotencyKey", "maxParallelism", "maxAttemptsPerBlock"]);
  const idempotencyKey = key(body?.["idempotencyKey"]);
  const maxParallelism = body?.["maxParallelism"] ?? 4;
  const maxAttemptsPerBlock = body?.["maxAttemptsPerBlock"] ?? 2;
  if (
    body === undefined
    || idempotencyKey === undefined
    || !Number.isSafeInteger(maxParallelism)
    || (maxParallelism as number) < 1
    || (maxParallelism as number) > 32
    || !Number.isSafeInteger(maxAttemptsPerBlock)
    || (maxAttemptsPerBlock as number) < 1
    || (maxAttemptsPerBlock as number) > 5
  ) return undefined;
  return {
    idempotencyKey,
    maxParallelism: maxParallelism as number,
    maxAttemptsPerBlock: maxAttemptsPerBlock as number,
  };
}

function actionBody(value: unknown): { idempotencyKey: string } | undefined {
  const body = closed(value, ["idempotencyKey"]);
  const idempotencyKey = key(body?.["idempotencyKey"]);
  return body === undefined || idempotencyKey === undefined ? undefined : { idempotencyKey };
}

function afterSequence(query: string | undefined): number | undefined | "invalid" {
  if (query === undefined) return undefined;
  const match = /^afterSequence=(\d+)$/u.exec(query);
  if (match === null) return "invalid";
  const value = Number(match[1]);
  return Number.isSafeInteger(value) ? value : "invalid";
}

function stableId(prefix: string, projectId: string, actorId: string, idempotencyKey: string): string {
  const digest = createHash("sha256")
    .update(`${prefix}\u0000${projectId}\u0000${actorId}\u0000${idempotencyKey}`)
    .digest("hex")
    .slice(0, 24);
  return `${prefix}:${digest}`;
}

function sameRun(snapshot: WorkflowRunSnapshot, run: WorkflowRun): boolean {
  return snapshot.run.projectId === run.projectId
    && snapshot.run.runId === run.runId
    && snapshot.run.graphId === run.graphId
    && snapshot.run.graphVersion === run.graphVersion
    && snapshot.run.createdBy === run.createdBy
    && snapshot.run.policy.maxParallelism === run.policy.maxParallelism
    && snapshot.run.policy.maxAttemptsPerBlock === run.policy.maxAttemptsPerBlock;
}

function isConflict(error: unknown): boolean {
  return typeof error === "object"
    && error !== null
    && (error as { name?: unknown }).name === "WorkflowRunStoreError"
    && (error as { code?: unknown }).code === "conflicting_record";
}

function runBody(snapshot: WorkflowRunSnapshot): Record<string, unknown> {
  return { schemaVersion: 1, snapshot: structuredClone(snapshot) };
}

async function createRun(
  store: WorkflowRunStore,
  input: CreateWorkflowRunInput,
): Promise<{ created: boolean; snapshot: WorkflowRunSnapshot } | undefined> {
  const existing = await store.getRunSnapshot(input.run.projectId, input.run.runId);
  if (existing !== undefined) {
    return sameRun(existing, input.run) ? { created: false, snapshot: existing } : undefined;
  }
  try {
    return { created: true, snapshot: await store.createRun(input) };
  } catch (error) {
    if (!isConflict(error)) throw error;
    const winner = await store.getRunSnapshot(input.run.projectId, input.run.runId);
    return winner !== undefined && sameRun(winner, input.run)
      ? { created: false, snapshot: winner }
      : undefined;
  }
}

function runFromGraph(
  graph: WorkflowGraphDocument,
  config: WorkflowRunHandlerConfig,
  input: StartBody,
  identity: WorkflowRunHandlerIdentity,
): WorkflowRun {
  return {
    runId: stableId("workflow-run", graph.projectId, config.actorId, input.idempotencyKey),
    projectId: graph.projectId,
    graphId: graph.graphId,
    graphVersion: graph.version,
    policy: {
      maxParallelism: input.maxParallelism,
      maxAttemptsPerBlock: input.maxAttemptsPerBlock,
    },
    createdBy: config.actorId,
    createdAt: identity.now(),
  };
}

export function createWorkflowRunHandler(
  port: WorkflowRunProductPort,
  config: WorkflowRunHandlerConfig,
  identity: WorkflowRunHandlerIdentity = DEFAULT_IDENTITY,
) {
  return async (raw: unknown): Promise<HandlerResponse> => {
    const envelope = request(raw);
    if (envelope === undefined || envelope.path.split("?").length > 2) {
      return rejection(400, "invalid_workflow_run_request", "Workflow Run request is malformed.");
    }
    const [pathname, query] = envelope.path.split("?");
    const startRoute = /^\/api\/projects\/([^/]+)\/workflows\/([^/]+)\/runs$/.exec(pathname!);
    const runRoute = /^\/api\/projects\/([^/]+)\/workflow-runs\/([^/]+)(\/events|\/cancel|\/retry)?$/.exec(pathname!);
    const rawProjectId = startRoute?.[1] ?? runRoute?.[1];
    const rawIdentity = startRoute?.[2] ?? runRoute?.[2];
    const projectId = decodeSegment(rawProjectId);
    const identityValue = decodeSegment(rawIdentity);
    if (
      (startRoute === null && runRoute === null)
      || projectId === undefined
      || identityValue === undefined
    ) return rejection(404, "workflow_run_route_not_found", "Workflow Run route was not found.");
    if (projectId !== config.projectId || !config.authorizeProject(projectId)) {
      return rejection(404, "workflow_project_not_found", "Project was not found.");
    }

    if (startRoute !== null && envelope.method === "POST") {
      const input = startBody(envelope.body);
      if (input === undefined) {
        return rejection(400, "invalid_workflow_run", "Run input contains invalid policy or idempotency fields.");
      }
      const graph = await port.graphReader.getCurrentGraph(projectId, identityValue);
      if (graph === undefined) return rejection(404, "workflow_graph_not_found", "Workflow graph was not found.");
      try {
        assertWorkflowGraphRunnable(graph);
      } catch (error) {
        return rejection(422, "workflow_graph_not_runnable", "Workflow graph is incomplete or invalid.", {
          reason: error instanceof Error ? error.message : String(error),
        });
      }
      const run = runFromGraph(graph, config, input, identity);
      const result = await createRun(port.runStore, { run, idempotencyKey: input.idempotencyKey });
      return result === undefined
        ? rejection(409, "workflow_run_idempotency_conflict", "Run key was reused with different semantics.")
        : { statusCode: result.created ? 202 : 200, body: runBody(result.snapshot) };
    }

    if (runRoute === null) {
      return rejection(404, "workflow_run_route_not_found", "Workflow Run route was not found.");
    }
    const runId = identityValue;
    const action = runRoute[3];
    if (query !== undefined && !(envelope.method === "GET" && action === "/events")) {
      return rejection(400, "invalid_workflow_run_request", "Only the events route accepts a query.");
    }
    const snapshot = await port.runStore.getRunSnapshot(projectId, runId);
    if (snapshot === undefined) return rejection(404, "workflow_run_not_found", "Workflow Run was not found.");

    if (envelope.method === "GET" && action === undefined) {
      return { statusCode: 200, body: runBody(snapshot) };
    }
    if (envelope.method === "GET" && action === "/events") {
      const cursor = afterSequence(query);
      if (cursor === "invalid") {
        return rejection(400, "invalid_workflow_event_cursor", "afterSequence must be a non-negative safe integer.");
      }
      const events: WorkflowRunEvent[] = await port.runStore.listRunEvents(projectId, runId, cursor);
      return { statusCode: 200, body: { schemaVersion: 1, projectId, runId, events } };
    }
    if (envelope.method === "POST" && action === "/cancel") {
      const input = actionBody(envelope.body);
      if (input === undefined) return rejection(400, "invalid_workflow_cancel", "Cancel input requires idempotencyKey.");
      try {
        const cancelled = await port.engine.requestCancellation({
          projectId,
          runId,
          requestedBy: config.actorId,
          requestId: stableId("workflow-cancel", projectId, config.actorId, input.idempotencyKey),
          requestedAt: identity.now(),
        });
        return { statusCode: 200, body: runBody(cancelled) };
      } catch (error) {
        if (!isConflict(error)) throw error;
        const current = await port.runStore.getRunSnapshot(projectId, runId);
        return current?.cancelRequestedAt !== undefined || current?.status === "cancelled"
          ? { statusCode: 200, body: runBody(current) }
          : rejection(409, "workflow_cancel_conflict", "Run changed before cancellation.");
      }
    }
    if (envelope.method === "POST" && action === "/retry") {
      const retry = actionBody(envelope.body);
      if (retry === undefined) return rejection(400, "invalid_workflow_retry", "Retry input requires idempotencyKey.");
      if (snapshot.status !== "failed" && snapshot.status !== "cancelled") {
        return rejection(409, "workflow_run_not_retryable", "Only failed or cancelled Runs may be retried.");
      }
      const graph = await port.graphReader.getGraphRevision(
        projectId,
        snapshot.run.graphId,
        snapshot.run.graphVersion,
      );
      if (graph === undefined) return rejection(404, "workflow_graph_not_found", "Pinned workflow graph was not found.");
      const run = runFromGraph(graph, config, {
        idempotencyKey: retry.idempotencyKey,
        ...snapshot.run.policy,
      }, identity);
      const result = await createRun(port.runStore, { run, idempotencyKey: retry.idempotencyKey });
      return result === undefined
        ? rejection(409, "workflow_run_idempotency_conflict", "Retry key was reused with different semantics.")
        : { statusCode: result.created ? 202 : 200, body: runBody(result.snapshot) };
    }
    return rejection(404, "workflow_run_route_not_found", "Workflow Run route was not found.");
  };
}
