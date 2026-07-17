import { createHash, randomUUID } from "node:crypto";

import type { AgentAttempt, CandidateRevision, CandidateSet } from "@societas/agent-contracts";
import { AgentLifecycleService, type AgentProviderPort, type DurableTaskAttempt } from "@societas/agent-lifecycle";
import {
  decodeAgentLifecycleRequest,
  handleAgentLifecycleRequest,
  type AgentLifecycleTransportFacade,
  type AgentLifecycleTrustedDeps,
  type DecodedAgentLifecycleRequest,
} from "@societas/agent-lifecycle-transport";
import { AgentLifecycleWorker, type WorkerClock } from "@societas/agent-lifecycle-worker";
import type { BoardDocument, ISODateTime } from "@societas/board-schema";
import { OutboxRelayProjectionPump } from "@societas/outbox-relay-pump";
import type { OutboxEventDraft } from "@societas/persistence-ports";
import {
  createPgSqlClient,
  migratePostgresPersistence,
  PostgresAgentLifecycleFacade,
  PostgresPersistenceAdapter,
  recoverUndoLineageProjection,
  type SqlClient,
} from "@societas/persistence-postgres";
import { Pool } from "pg";

import type { ProductRuntimeConfig } from "./config.js";
import type {
  RuntimeComposition,
  RuntimeHttpServer,
  RuntimePool,
  RuntimeRelay,
} from "./runtime.js";

export interface PostgresRuntimePool extends RuntimePool {
  pool: Pool;
  sql: SqlClient;
}

export interface PostgresRuntimeHttpFactory {
  build(input: {
    handler: (raw: unknown) => Promise<{ statusCode: number; body: unknown }>;
    isReady(): boolean;
  }): Promise<RuntimeHttpServer>;
}

function now(): ISODateTime {
  return new Date().toISOString() as ISODateTime;
}

export interface ProductRuntimeIdentitySource {
  now(): ISODateTime;
  newId(): string;
}

const DEFAULT_IDENTITY_SOURCE: ProductRuntimeIdentitySource = {
  now,
  newId: randomUUID,
};

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`).join(",")}}`;
}

function hash(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex");
}

export async function ensureDevBoardBaseline(
  sql: SqlClient,
  config: ProductRuntimeConfig,
  identity: ProductRuntimeIdentitySource = DEFAULT_IDENTITY_SOURCE,
): Promise<void> {
  if (!config.devAuthEnabled || config.nodeEnv === "production") return;
  const snapshotId = `snapshot:${config.boardId}:0`;
  const adapter = new PostgresPersistenceAdapter(sql);
  if (await adapter.getBoardSnapshot(snapshotId) !== undefined) return;
  const createdAt = identity.now();
  const document: BoardDocument = {
    id: config.boardId,
    projectId: config.projectId,
    schemaVersion: 1,
    boardRevision: 0,
    contextRevisionId: "context-demo",
    elements: {},
    orderByParent: { root: [] },
    createdAt,
    updatedAt: createdAt,
  };
  await adapter.saveBoardSnapshot({
    snapshotId,
    boardId: config.boardId,
    boardSequence: 0,
    document,
    contentHash: hash(document),
    createdAt,
    verified: true,
  });
}

function eventDraft(input: {
  config: ProductRuntimeConfig;
  eventId: string;
  eventType: string;
  boardId: string;
  taskId: string;
  attemptId: string;
  createdAt: string;
}): OutboxEventDraft {
  return {
    eventId: input.eventId,
    eventType: input.eventType,
    tenantId: input.config.tenantId,
    projectId: input.config.projectId,
    boardId: input.boardId,
    actorId: input.config.agentActorId,
    correlationId: input.taskId,
    causationId: input.attemptId,
    payload: { taskId: input.taskId, attemptId: input.attemptId },
    createdAt: input.createdAt,
  };
}

class RealWorkerClock implements WorkerClock {
  now(): ISODateTime {
    return now();
  }

  everyMs(callback: () => void, ms: number) {
    const handle = setInterval(callback, ms);
    return { cancel: () => clearInterval(handle) };
  }

  async sleep(ms: number): Promise<void> {
    await new Promise<void>((resolve) => setTimeout(resolve, ms));
  }
}

class DeterministicLifecycleProvider implements AgentProviderPort {
  async generate(context: Parameters<AgentProviderPort["generate"]>[0]) {
    const task = context.task.task;
    const attempt = context.attempt.attempt;
    const candidateSetId = `candidate-set:${task.id}:${attempt.attemptNumber}`;
    const revisionId = `candidate-revision:${task.id}:${attempt.attemptNumber}:1`;
    const operationId = `candidate-operation:${task.id}:${attempt.attemptNumber}:1`;
    const elementId = `candidate-element:${task.id}:${attempt.attemptNumber}:1`;
    const revision: CandidateRevision = {
      id: revisionId,
      candidateSetId,
      revisionNumber: 1,
      proposedOperations: [{
        operationId,
        schemaVersion: 1,
        type: "createElement",
        element: {
          id: elementId,
          type: "shape",
          schemaVersion: 1,
          transform: { x: 120, y: 120, scaleX: 1, scaleY: 1, rotation: 0 },
          opacity: 1,
          visible: true,
          locked: false,
          shape: "rectangle",
          fill: "#4f8cff",
          stroke: "#9fc0ff",
          strokeWidth: 2,
          width: 240,
          height: 140,
        },
      }],
      proposedArtifactRevisions: [],
      preconditions: [{
        entityType: "board",
        entityId: task.boardId,
        expectedRevision: task.baseBoardRevision,
      }],
      previewRefs: [],
      validation: { status: "valid", messages: ["deterministic local Demo provider"] },
      provenance: {
        source: "agent-apply",
        taskId: task.id,
        attemptId: attempt.id,
        providerId: attempt.providerId,
        modelOrAgentId: attempt.modelOrAgentId,
      },
    };
    const candidateSet: CandidateSet = {
      id: candidateSetId,
      taskId: task.id,
      baseSnapshotId: `snapshot:${task.boardId}:${task.baseBoardRevision}`,
      baseBoardSequence: task.baseBoardRevision,
      visibility: task.visibility,
      completeness: "complete",
      previewModeHint: "overlay",
      state: "ready",
      revisionIds: [revisionId],
    };
    const generated = { candidateSet, revisions: [revision] };
    return {
      outputManifestHash: hash(generated),
      completeness: "complete" as const,
      generated,
    };
  }
}

class RelayLoop implements RuntimeRelay {
  readonly #pump: OutboxRelayProjectionPump;
  readonly #pollMs: number;
  #stopRequested = false;
  #wake: (() => void) | undefined;
  #activeDrain: ReturnType<OutboxRelayProjectionPump["drain"]> | undefined;

  constructor(pump: OutboxRelayProjectionPump, pollMs: number) {
    this.#pump = pump;
    this.#pollMs = pollMs;
  }

  async run(): Promise<void> {
    while (!this.#stopRequested) {
      this.#pump.resume();
      this.#activeDrain = this.#pump.drain();
      const result = await this.#activeDrain;
      this.#activeDrain = undefined;
      if (result.status === "failed") throw result.error;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, this.#pollMs);
        this.#wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.#wake = undefined;
    }
  }

  async stopAndDrain(): Promise<void> {
    this.#stopRequested = true;
    this.#wake?.();
    try {
      await this.#activeDrain;
      this.#pump.resume();
      const result = await this.#pump.drain();
      if (result.status === "failed") throw result.error;
    } finally {
      this.#pump.requestStop();
    }
  }
}

function freshAttempt(
  current: DurableTaskAttempt,
  config: ProductRuntimeConfig,
  identity: ProductRuntimeIdentitySource,
): AgentAttempt {
  return {
    id: identity.newId(),
    taskId: current.task.task.id,
    attemptNumber: current.task.currentAttemptNumber + 1,
    providerId: config.providerId,
    modelOrAgentId: config.modelOrAgentId,
    capabilityContractVersion: config.capabilityContractVersion,
    status: "queued",
    inputProjectionHash: hash({
      structuredIntent: current.task.task.structuredIntent,
      selectionProjection: current.task.task.selectionProjection,
      contextRevisionId: current.task.task.contextRevisionId,
      baseBoardRevision: current.task.task.baseBoardRevision,
    }),
  };
}

function trustedDeps(
  request: DecodedAgentLifecycleRequest,
  current: DurableTaskAttempt | undefined,
  config: ProductRuntimeConfig,
  identity: ProductRuntimeIdentitySource,
): AgentLifecycleTrustedDeps {
  const base: AgentLifecycleTrustedDeps = {
    callerActorId: config.callerActorId,
    authorizeBoard: (boardId) => config.devAuthEnabled && boardId === config.boardId,
    authorizeTask: (task) => config.devAuthEnabled
      && task.task.projectId === config.projectId
      && task.task.boardId === config.boardId
      && task.task.actorId === config.agentActorId,
  };
  if (request.kind === "create") {
    const createdAt = identity.now();
    const taskId = identity.newId();
    const attemptId = identity.newId();
    return {
      ...base,
      create: {
        tenantId: config.tenantId,
        projectId: config.projectId,
        agentActorId: config.agentActorId,
        taskId,
        attemptId,
        now: createdAt,
        providerId: config.providerId,
        modelOrAgentId: config.modelOrAgentId,
        capabilityContractVersion: config.capabilityContractVersion,
        inputProjectionHash: hash({
          selectionProjection: request.body.selectionProjection,
          contextRevisionId: request.body.contextRevisionId,
          baseBoardRevision: request.body.baseBoardRevision,
        }),
        canonicalRequestHash: hash({ boardId: request.boardId, body: request.body }),
        idempotencyScope: {
          tenantId: config.tenantId,
          actorId: config.agentActorId,
          boardId: request.boardId,
          operation: "agent-task:create",
        },
        outboxEvent: eventDraft({
          config,
          eventId: identity.newId(),
          eventType: "agent.task.queued.v1",
          boardId: request.boardId,
          taskId,
          attemptId,
          createdAt,
        }),
      },
    };
  }
  if (current === undefined) return base;
  if (request.kind === "retry") {
    const createdAt = identity.now();
    const attempt = freshAttempt(current, config, identity);
    return {
      ...base,
      retry: {
        now: createdAt,
        freshAttempt: attempt,
        outboxEvent: eventDraft({
          config,
          eventId: identity.newId(),
          eventType: "agent.task.queued.v1",
          boardId: request.boardId,
          taskId: request.taskId,
          attemptId: attempt.id,
          createdAt,
        }),
      },
    };
  }
  if (request.kind === "cancel") {
    const createdAt = identity.now();
    return {
      ...base,
      cancel: {
        now: createdAt,
        outboxEvent: eventDraft({
          config,
          eventId: identity.newId(),
          eventType: "agent.attempt.terminal.v1",
          boardId: request.boardId,
          taskId: request.taskId,
          attemptId: current.attempt.attempt.id,
          createdAt,
        }),
      },
    };
  }
  return base;
}

function cachedCurrentFacade(
  facade: AgentLifecycleTransportFacade,
  taskId: string,
  current: DurableTaskAttempt | undefined,
): AgentLifecycleTransportFacade {
  return {
    createQueuedTask: (input) => facade.createQueuedTask(input),
    getCurrentTaskAttempt: (requestedTaskId) => requestedTaskId === taskId
      ? Promise.resolve(current)
      : facade.getCurrentTaskAttempt(requestedTaskId),
    listTaskEventsAfter: (requestedTaskId, afterSequence) =>
      facade.listTaskEventsAfter(requestedTaskId, afterSequence),
    listCandidateSetsForTask: (requestedTaskId, actorId) =>
      facade.listCandidateSetsForTask(requestedTaskId, actorId),
    retryTask: (requestedTaskId, input) => facade.retryTask(requestedTaskId, input),
    cancelTask: (requestedTaskId, input) => facade.cancelTask(requestedTaskId, input),
  };
}

export function createPostgresLifecycleHandler(
  facade: AgentLifecycleTransportFacade,
  config: ProductRuntimeConfig,
  identity: ProductRuntimeIdentitySource = DEFAULT_IDENTITY_SOURCE,
) {
  return async (raw: unknown) => {
    let decoded: DecodedAgentLifecycleRequest | undefined;
    try {
      decoded = decodeAgentLifecycleRequest(raw);
    } catch {
      return handleAgentLifecycleRequest(raw, {
        facade,
        depsFor: () => trustedDeps(
          { kind: "read", boardId: "", taskId: "" },
          undefined,
          config,
          identity,
        ),
      });
    }
    const current = decoded.kind === "create"
      ? undefined
      : await facade.getCurrentTaskAttempt(decoded.taskId);
    return handleAgentLifecycleRequest(raw, {
      facade: decoded.kind === "create"
        ? facade
        : cachedCurrentFacade(facade, decoded.taskId, current),
      depsFor: (request) => trustedDeps(request, current, config, identity),
    });
  };
}

export function createPostgresRuntimeComposition(
  config: ProductRuntimeConfig,
  httpFactory: PostgresRuntimeHttpFactory,
): RuntimeComposition<PostgresRuntimePool> {
  return {
    async openPool() {
      const pool = new Pool({ connectionString: config.databaseUrl, max: config.databasePoolSize });
      return { pool, sql: createPgSqlClient(pool), close: () => pool.end() };
    },
    async migrate(resource) {
      await migratePostgresPersistence(resource.sql);
      await ensureDevBoardBaseline(resource.sql, config);
    },
    async recover(resource) {
      await recoverUndoLineageProjection(resource.sql);
    },
    async buildLifecycle(resource) {
      const facade = new PostgresAgentLifecycleFacade(resource.sql);
      const adapter = new PostgresPersistenceAdapter(resource.sql);
      const pump = new OutboxRelayProjectionPump({ port: adapter, clock: now });
      const initialDrain = await pump.drain();
      if (initialDrain.status === "failed") throw initialDrain.error;
      const provider = new DeterministicLifecycleProvider();
      const service = new AgentLifecycleService(facade, provider, {
        now,
        computeFinalRequestHash: (taskAttempt) => hash(taskAttempt),
      });
      const worker = new AgentLifecycleWorker(service, {
        clock: new RealWorkerClock(),
        heartbeat: facade,
        mintLeaseToken: randomUUID,
        owner: config.workerOwner,
        leaseMs: config.workerLeaseMs,
        heartbeatMs: config.workerHeartbeatMs,
        idleBackoffMs: config.workerIdleBackoffMs,
      });
      return {
        handler: createPostgresLifecycleHandler(facade, config),
        worker,
        relay: new RelayLoop(pump, config.relayPollMs),
      };
    },
    buildHttp(input) {
      return httpFactory.build(input);
    },
  };
}
