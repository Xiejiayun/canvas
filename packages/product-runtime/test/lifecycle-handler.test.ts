import assert from "node:assert/strict";
import { test } from "node:test";

import type { DurableTaskAttempt } from "@societas/agent-lifecycle";
import type {
  AgentLifecycleTransportFacade,
  CancelTaskCommand,
  CreateQueuedTaskCommand,
  RetryTaskCommand,
} from "@societas/agent-lifecycle-transport";

import {
  createPostgresLifecycleHandler,
  type ProductRuntimeConfig,
  type ProductRuntimeIdentitySource,
} from "../src/index.js";

const NOW = "2026-07-17T10:00:00.000Z";
const BOARD_ID = "board-demo";
const TASK_ID = "task-current";
const ATTEMPT_ID = "attempt-current";

const CONFIG: ProductRuntimeConfig = {
  nodeEnv: "development",
  host: "127.0.0.1",
  port: 3000,
  databaseUrl: "postgres://unused",
  databasePoolSize: 1,
  tenantId: "tenant-demo",
  projectId: "project-demo",
  boardId: BOARD_ID,
  callerActorId: "human-demo",
  agentActorId: "agent-demo",
  providerId: "fake-provider",
  modelOrAgentId: "fake-model",
  enabledModelIds: ["fake-model", "fake-model-variant"],
  capabilityContractVersion: "v1",
  workerOwner: "worker-demo",
  workerLeaseMs: 30_000,
  workerHeartbeatMs: 5_000,
  workerIdleBackoffMs: 100,
  workflowSchedulePollMs: 1_000,
  relayPollMs: 100,
  webhookPollMs: 1_000,
  webhookTimeoutMs: 10_000,
  devAuthEnabled: true,
  googleAuthEnabled: false,
  authAllowedEmails: [],
  authAllowedDomains: [],
  workspaceOwnerEmails: [],
  authSessionTtlMs: 7 * 24 * 60 * 60 * 1_000,
  authCookieSecure: false,
  providerMode: "fake",
  aerialBaseUrl: "http://127.0.0.1:18181/v1",
  aerialTimeoutMs: 180_000,
  browserRunnerTimeoutMs: 300_000,
  imageGenerationEnabled: false,
};

function taskAttempt(): DurableTaskAttempt {
  return {
    task: {
      task: {
        id: TASK_ID,
        projectId: CONFIG.projectId,
        boardId: BOARD_ID,
        actorId: CONFIG.agentActorId,
        capability: "layout",
        structuredIntent: { goal: "align" },
        selectionProjection: {
          selectedElementIds: ["element-1"],
          pinnedContextRevisionId: "context-1",
          allowedOperationTypes: ["createElement"],
        },
        contextRevisionId: "context-1",
        baseBoardRevision: 3,
        visibility: "private",
        status: "ready",
        createdAt: NOW,
      },
      version: 4,
      currentAttemptNumber: 1,
      queuedAt: NOW,
      updatedAt: NOW,
    },
    attempt: {
      attempt: {
        id: ATTEMPT_ID,
        taskId: TASK_ID,
        attemptNumber: 1,
        providerId: CONFIG.providerId,
        modelOrAgentId: CONFIG.modelOrAgentId,
        capabilityContractVersion: CONFIG.capabilityContractVersion,
        status: "succeeded",
        inputProjectionHash: "input-hash",
        outputManifestHash: "output-hash",
        finishedAt: NOW,
      },
      leaseVersion: 1,
      queuedAt: NOW,
    },
  };
}

function identity(ids: string[]): ProductRuntimeIdentitySource {
  let index = 0;
  return {
    now: () => NOW,
    newId: () => {
      const value = ids[index];
      assert.ok(value, `missing deterministic id at index ${index}`);
      index += 1;
      return value;
    },
  };
}

function createBody() {
  return {
    capability: "layout",
    structuredIntent: { goal: "align" },
    selectionProjection: {
      selectedElementIds: ["element-1"],
      pinnedContextRevisionId: "context-1",
      allowedOperationTypes: ["createElement"],
    },
    contextRevisionId: "context-1",
    baseBoardRevision: 3,
    visibility: "private",
    idempotencyKey: "client-key-1",
  };
}

test("create mints server-owned identity and a valid agent idempotency scope", async () => {
  let command: CreateQueuedTaskCommand | undefined;
  const facade = facadeStub({
    async createQueuedTask(input) {
      command = structuredClone(input);
      return {
        task: {
          task: structuredClone(input.task),
          version: 1,
          currentAttemptNumber: 1,
          queuedAt: input.queuedAt,
          updatedAt: input.queuedAt,
        },
        attempt: {
          attempt: structuredClone(input.attempt),
          leaseVersion: 0,
          queuedAt: input.queuedAt,
        },
      };
    },
  });
  const handler = createPostgresLifecycleHandler(
    facade,
    CONFIG,
    identity(["task-server", "attempt-server", "event-server"]),
  );

  const response = await handler({
    method: "POST",
    path: `/api/boards/${BOARD_ID}/agent-tasks`,
    body: createBody(),
  });

  assert.equal(response.statusCode, 200);
  assert.ok(command);
  assert.equal(command.task.id, "task-server");
  assert.equal(command.attempt.id, "attempt-server");
  assert.equal(command.task.actorId, CONFIG.agentActorId);
  assert.equal(command.idempotencyScope.actorId, CONFIG.agentActorId);
  assert.equal(command.outboxEvent.eventId, "event-server");
  assert.equal(command.outboxEvent.correlationId, "task-server");
  assert.equal(command.outboxEvent.causationId, "attempt-server");
  assert.notEqual(command.requestHash, command.attempt.inputProjectionHash);
});

test("read authorizes against one durable snapshot", async () => {
  let reads = 0;
  const facade = facadeStub({
    async getCurrentTaskAttempt() {
      reads += 1;
      return taskAttempt();
    },
  });
  const handler = createPostgresLifecycleHandler(facade, CONFIG, identity([]));

  const response = await handler({
    method: "GET",
    path: `/api/boards/${BOARD_ID}/agent-tasks/${TASK_ID}`,
  });

  assert.equal(response.statusCode, 200);
  assert.equal(reads, 1);
});

test("retry preloads the current attempt and mints the exact next attempt", async () => {
  let reads = 0;
  let command: RetryTaskCommand | undefined;
  const facade = facadeStub({
    async getCurrentTaskAttempt() {
      reads += 1;
      return taskAttempt();
    },
    async retryTask(_taskId, input) {
      command = structuredClone(input);
      return taskAttempt();
    },
  });
  const handler = createPostgresLifecycleHandler(
    facade,
    CONFIG,
    identity(["attempt-next", "event-retry"]),
  );

  const response = await handler({
    method: "POST",
    path: `/api/boards/${BOARD_ID}/agent-tasks/${TASK_ID}/retry`,
    body: { expectedVersion: 4 },
  });

  assert.equal(response.statusCode, 200);
  assert.equal(reads, 1);
  assert.ok(command);
  assert.equal(command.expectedVersion, 4);
  assert.equal(command.freshAttempt.id, "attempt-next");
  assert.equal(command.freshAttempt.attemptNumber, 2);
  assert.equal(command.freshAttempt.taskId, TASK_ID);
  assert.equal(command.outboxEvent.eventId, "event-retry");
  assert.equal(command.outboxEvent.causationId, "attempt-next");
});

test("cancel binds its event to the durable current attempt", async () => {
  let command: CancelTaskCommand | undefined;
  const facade = facadeStub({
    async getCurrentTaskAttempt() {
      return taskAttempt();
    },
    async cancelTask(_taskId, input) {
      command = structuredClone(input);
      return taskAttempt();
    },
  });
  const handler = createPostgresLifecycleHandler(
    facade,
    CONFIG,
    identity(["event-cancel"]),
  );

  const response = await handler({
    method: "POST",
    path: `/api/boards/${BOARD_ID}/agent-tasks/${TASK_ID}/cancel`,
    body: { expectedVersion: 4 },
  });

  assert.equal(response.statusCode, 200);
  assert.ok(command);
  assert.equal(command.expectedVersion, 4);
  assert.equal(command.outboxEvent.eventId, "event-cancel");
  assert.equal(command.outboxEvent.correlationId, TASK_ID);
  assert.equal(command.outboxEvent.causationId, ATTEMPT_ID);
});

function facadeStub(
  overrides: Partial<AgentLifecycleTransportFacade>,
): AgentLifecycleTransportFacade {
  return {
    createQueuedTask: async () => taskAttempt(),
    getCurrentTaskAttempt: async () => taskAttempt(),
    listTaskEventsAfter: async () => [],
    listCandidateSetsForTask: async () => [],
    retryTask: async () => taskAttempt(),
    cancelTask: async () => taskAttempt(),
    ...overrides,
  };
}
