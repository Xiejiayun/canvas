import { createHash } from "node:crypto";

import type { ISODateTime } from "@societas/board-schema";
import {
  assertWorkflowGraphRunnable,
  canonicalWorkflowValue,
  type CreateWorkflowRunInput,
  type WorkflowBranchDecision,
  type WorkflowBranchDecisionStore,
  type WorkflowBlockRunSnapshot,
  type WorkflowGraphDocument,
  type WorkflowGraphReader,
  type WorkflowModelRoute,
  type WorkflowPortOutput,
  type WorkflowRerunMode,
  type WorkflowRun,
  type WorkflowRunEvent,
  type WorkflowRunSnapshot,
  type WorkflowRunStore,
} from "@societas/workflow-graph";
import { WorkflowRunEngine } from "@societas/workflow-graph";

export interface WorkflowRunHandlerConfig {
  projectId: string;
  boardId?: string;
  actorId: string;
  authorizeProject(projectId: string): boolean;
  modelRoutes?: WorkflowModelRoute[];
  resolveModelRoutes?(): Promise<WorkflowModelRoute[]>;
  capabilities?: {
    imageGeneration: { enabled: boolean; modelId?: string };
  };
}

export interface WorkflowRunHandlerIdentity {
  now(): ISODateTime;
}

export interface WorkflowRunProductPort {
  graphReader: WorkflowGraphReader & {
    getCurrentGraph(projectId: string, graphId: string): Promise<WorkflowGraphDocument | undefined>;
  };
  runStore: WorkflowRunStore;
  branchDecisions: WorkflowBranchDecisionStore;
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

interface RerunBody {
  idempotencyKey: string;
  rootBlockId: string;
  rerunMode: WorkflowRerunMode;
  modelId?: string;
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

function rerunBody(value: unknown): RerunBody | undefined {
  const body = closed(value, ["idempotencyKey", "rootBlockId", "rerunMode", "modelId"]);
  const idempotencyKey = key(body?.["idempotencyKey"]);
  const rootBlockId = key(body?.["rootBlockId"]);
  const rerunMode = body?.["rerunMode"];
  const modelId = body?.["modelId"] === undefined ? undefined : key(body["modelId"]);
  if (
    body === undefined
    || idempotencyKey === undefined
    || rootBlockId === undefined
    || (rerunMode !== "local" && rerunMode !== "downstream")
    || (body["modelId"] !== undefined && modelId === undefined)
  ) return undefined;
  return { idempotencyKey, rootBlockId, rerunMode, ...(modelId === undefined ? {} : { modelId }) };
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
  const { createdAt: _leftCreatedAt, ...left } = snapshot.run;
  const { createdAt: _rightCreatedAt, ...right } = run;
  // Retries compare the request content independently of server timestamps.
  void _leftCreatedAt;
  void _rightCreatedAt;
  return canonicalWorkflowValue(left) === canonicalWorkflowValue(right);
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

function descendants(graph: WorkflowGraphDocument, rootBlockId: string): Set<string> {
  const selected = new Set([rootBlockId]);
  let advanced = true;
  while (advanced) {
    advanced = false;
    for (const edge of graph.edges) {
      if (selected.has(edge.sourceBlockId) && !selected.has(edge.targetBlockId)) {
        selected.add(edge.targetBlockId);
        advanced = true;
      }
    }
  }
  return selected;
}

function blockOutputs(block: WorkflowBlockRunSnapshot): WorkflowPortOutput[] | undefined {
  return structuredClone(block.reusedFrom?.outputs ?? block.attempts.at(-1)?.outputs);
}

function branchComparison(base: WorkflowRunSnapshot, branch: WorkflowRunSnapshot) {
  return base.blocks.map((baseBlock) => {
    const next = branch.blocks.find((candidate) => candidate.blockId === baseBlock.blockId);
    const baseOutputs = blockOutputs(baseBlock);
    const branchOutputs = next === undefined ? undefined : blockOutputs(next);
    const outcome = next?.reusedFrom !== undefined
      ? "reused"
      : baseOutputs === undefined || branchOutputs === undefined
        ? "incomplete"
        : canonicalWorkflowValue(baseOutputs) === canonicalWorkflowValue(branchOutputs)
          ? "unchanged"
          : "changed";
    return {
      blockId: baseBlock.blockId,
      outcome,
      ...(baseOutputs === undefined ? {} : { baseOutputs }),
      ...(branchOutputs === undefined ? {} : { branchOutputs }),
    };
  });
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
    const modelRoute = /^\/api\/projects\/([^/]+)\/workflow-models$/.exec(pathname!);
    const startRoute = /^\/api\/projects\/([^/]+)\/workflows\/([^/]+)\/runs$/.exec(pathname!);
    const runRoute = /^\/api\/projects\/([^/]+)\/workflow-runs\/([^/]+)(\/events|\/branches|\/cancel|\/retry|\/rerun|\/compare|\/promote|\/discard)?$/.exec(pathname!);
    const rawProjectId = modelRoute?.[1] ?? startRoute?.[1] ?? runRoute?.[1];
    const rawIdentity = startRoute?.[2] ?? runRoute?.[2];
    const projectId = decodeSegment(rawProjectId);
    const identityValue = decodeSegment(rawIdentity);
    if (
      (modelRoute === null && startRoute === null && runRoute === null)
      || projectId === undefined
      || (modelRoute === null && identityValue === undefined)
    ) return rejection(404, "workflow_run_route_not_found", "Workflow Run route was not found.");
    if (projectId !== config.projectId || !config.authorizeProject(projectId)) {
      return rejection(404, "workflow_project_not_found", "Project was not found.");
    }
    if (modelRoute !== null) {
      if (envelope.method !== "GET" || query !== undefined) {
        return rejection(404, "workflow_run_route_not_found", "Workflow Run route was not found.");
      }
      let models: WorkflowModelRoute[];
      try { models = config.resolveModelRoutes ? await config.resolveModelRoutes() : config.modelRoutes ?? []; }
      catch { return rejection(503, "workflow_model_unavailable", "Your account model is unavailable. Check its connection and retry."); }
      return {
        statusCode: 200,
        body: {
          schemaVersion: 2,
          projectId,
          models: structuredClone(models),
          capabilities: structuredClone(config.capabilities ?? { imageGeneration: { enabled: false } }),
        },
      };
    }
    if (identityValue === undefined) {
      return rejection(404, "workflow_run_route_not_found", "Workflow Run route was not found.");
    }

    if (startRoute !== null && envelope.method === "POST") {
      const input = startBody(envelope.body);
      if (input === undefined) {
        return rejection(400, "invalid_workflow_run", "Run input contains invalid policy or idempotency fields.");
      }
      const graph = await port.graphReader.getCurrentGraph(projectId, identityValue);
      if (graph === undefined || (config.boardId !== undefined && graph.boardId !== config.boardId)) return rejection(404, "workflow_graph_not_found", "Workflow graph was not found.");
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
    if (config.boardId !== undefined) {
      const graph = await port.graphReader.getGraphRevision(projectId, snapshot.run.graphId, snapshot.run.graphVersion);
      if (graph?.boardId !== config.boardId) return rejection(404, "workflow_run_not_found", "Workflow Run was not found.");
    }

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
    if (envelope.method === "GET" && action === "/branches") {
      return {
        statusCode: 200,
        body: {
          schemaVersion: 1,
          projectId,
          baseRunId: runId,
          branches: await port.runStore.listBranchRuns(projectId, runId),
        },
      };
    }
    if (envelope.method === "GET" && action === "/compare") {
      const lineage = snapshot.run.branch;
      if (lineage === undefined) {
        return rejection(409, "workflow_run_is_not_branch", "Only a branch Run can be compared.");
      }
      const base = await port.runStore.getRunSnapshot(projectId, lineage.baseRunId);
      if (base === undefined) return rejection(409, "workflow_branch_base_missing", "The immutable base Run could not be resolved.");
      return {
        statusCode: 200,
        body: {
          schemaVersion: 1,
          branchId: lineage.branchId,
          baseRunId: base.run.runId,
          branchRunId: snapshot.run.runId,
          rootBlockId: lineage.rootBlockId,
          rerunMode: lineage.rerunMode,
          ...(lineage.modelRoute === undefined ? {} : { modelRoute: lineage.modelRoute }),
          decision: await port.branchDecisions.getDecision(projectId, lineage.branchId),
          blocks: branchComparison(base, snapshot),
        },
      };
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
    if (envelope.method === "POST" && action === "/rerun") {
      const input = rerunBody(envelope.body);
      if (input === undefined) {
        return rejection(400, "invalid_workflow_rerun", "Rerun requires a key, root block, local/downstream mode, and optional allowed model.");
      }
      if (snapshot.status !== "succeeded") {
        return rejection(409, "workflow_run_not_branchable", "Only a succeeded Run can be used as an immutable branch base.");
      }
      const graph = await port.graphReader.getGraphRevision(projectId, snapshot.run.graphId, snapshot.run.graphVersion);
      if (graph === undefined) return rejection(404, "workflow_graph_not_found", "Pinned workflow graph was not found.");
      if (!graph.blocks.some((block) => block.blockId === input.rootBlockId)) {
        return rejection(404, "workflow_block_not_found", "Rerun root block was not found in the pinned graph.");
      }
      let route: WorkflowModelRoute | undefined;
      if (input.modelId !== undefined) {
        let models: WorkflowModelRoute[];
        try { models = config.resolveModelRoutes ? await config.resolveModelRoutes() : config.modelRoutes ?? []; }
        catch { return rejection(503, "workflow_model_unavailable", "Your account model is unavailable. Check its connection and retry."); }
        route = models.find((candidate) => candidate.modelId === input.modelId);
      }
      if (input.modelId !== undefined && route === undefined) {
        return rejection(422, "workflow_model_not_allowed", "The selected model is not enabled for Workflow branches.");
      }
      const invalidated = input.rerunMode === "local"
        ? new Set([input.rootBlockId])
        : descendants(graph, input.rootBlockId);
      const reusedBlocks = snapshot.blocks
        .filter((block) => !invalidated.has(block.blockId))
        .map((block) => {
          const outputs = blockOutputs(block);
          if (block.status !== "succeeded" || outputs === undefined) {
            throw new Error(`workflow branch cannot reuse incomplete block ${block.blockId}`);
          }
          const attempt = block.attempts.at(-1);
          return {
            blockId: block.blockId,
            sourceRunId: snapshot.run.runId,
            ...(attempt === undefined ? {} : { sourceAttemptNumber: attempt.attemptNumber }),
            outputs,
          };
        });
      const branchId = stableId("workflow-branch", projectId, config.actorId, input.idempotencyKey);
      const run: WorkflowRun = {
        runId: stableId("workflow-branch-run", projectId, config.actorId, input.idempotencyKey),
        projectId,
        graphId: graph.graphId,
        graphVersion: graph.version,
        policy: structuredClone(snapshot.run.policy),
        branch: {
          branchId,
          baseRunId: snapshot.run.runId,
          rootBlockId: input.rootBlockId,
          rerunMode: input.rerunMode,
          reusedBlocks,
          ...(route === undefined ? {} : { modelRoute: structuredClone(route) }),
        },
        createdBy: config.actorId,
        createdAt: identity.now(),
      };
      const result = await createRun(port.runStore, { run, idempotencyKey: input.idempotencyKey });
      return result === undefined
        ? rejection(409, "workflow_branch_idempotency_conflict", "Branch key was reused with different semantics.")
        : { statusCode: result.created ? 202 : 200, body: runBody(result.snapshot) };
    }
    if (envelope.method === "POST" && (action === "/promote" || action === "/discard")) {
      const input = actionBody(envelope.body);
      if (input === undefined) return rejection(400, "invalid_workflow_branch_decision", "Branch decision requires idempotencyKey.");
      const lineage = snapshot.run.branch;
      if (lineage === undefined) return rejection(409, "workflow_run_is_not_branch", "Only a branch Run can be decided.");
      if (action === "/promote" && snapshot.status !== "succeeded") {
        return rejection(409, "workflow_branch_not_promotable", "Only a succeeded branch can be promoted.");
      }
      if (action === "/discard" && (snapshot.status === "queued" || snapshot.status === "running")) {
        return rejection(409, "workflow_branch_not_discardable", "Cancel an active branch before discarding it.");
      }
      const requestedDecision = action === "/promote" ? "promoted" : "discarded";
      const existingDecision = await port.branchDecisions.getDecision(projectId, lineage.branchId);
      if (existingDecision !== undefined) {
        return existingDecision.decision === requestedDecision
          ? { statusCode: 200, body: { schemaVersion: 1, decision: existingDecision } }
          : rejection(409, "workflow_branch_already_decided", "Workflow branch already has a terminal decision.");
      }
      const decision: WorkflowBranchDecision = {
        decisionId: stableId("workflow-branch-decision", projectId, config.actorId, input.idempotencyKey),
        projectId,
        branchId: lineage.branchId,
        runId,
        decision: requestedDecision,
        decidedBy: config.actorId,
        decidedAt: identity.now(),
      };
      try {
        const decided = await port.branchDecisions.decide({ decision, idempotencyKey: input.idempotencyKey });
        return { statusCode: 200, body: { schemaVersion: 1, decision: decided } };
      } catch (error) {
        const conflict = typeof error === "object" && error !== null
          && /conflict|terminal decision|reused/u.test(error instanceof Error ? error.message : "");
        if (!conflict) throw error;
        return rejection(409, "workflow_branch_already_decided", "Workflow branch already has a terminal decision.");
      }
    }
    return rejection(404, "workflow_run_route_not_found", "Workflow Run route was not found.");
  };
}
