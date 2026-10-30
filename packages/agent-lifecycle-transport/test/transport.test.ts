import assert from "node:assert/strict";
import test from "node:test";

import type { AgentAttempt, CandidateSet } from "@societas/agent-contracts";
import { AgentLifecycleRejected } from "@societas/agent-lifecycle";
import type { DurableTaskAttempt } from "@societas/agent-lifecycle";
import type { OutboxEvent, OutboxEventDraft } from "@societas/persistence-ports";

import {
  decodeAgentLifecycleRequest,
  handleAgentLifecycleRequest,
} from "../src/index.js";
import type {
  AgentLifecycleTransportFacade,
  AgentLifecycleTransportPorts,
  AgentLifecycleTrustedDeps,
  DecodedAgentLifecycleRequest,
} from "../src/index.js";

const BOARD_ID = "board-1";
const TASK_ID = "task-1";
const ATTEMPT_ID = "attempt-1";
const NOW = "2026-07-17T08:00:00.000Z";

test("encoded personal board and task IDs are decoded once and malformed segments are rejected", () => {
  assert.deepEqual(decodeAgentLifecycleRequest({ method: "GET", path: "/api/boards/board%3Apersonal/agent-tasks/task%3Aone" }), {
    kind: "read", boardId: "board:personal", taskId: "task:one",
  });
  for (const segment of ["bad%", "bad%ZZ", "board%2Fother"]) {
    assert.throws(() => decodeAgentLifecycleRequest({ method: "GET", path: `/api/boards/${segment}/agent-tasks/task-1` }));
    assert.throws(() => decodeAgentLifecycleRequest({ method: "GET", path: `/api/boards/board-1/agent-tasks/${segment}` }));
  }
});

function taskAttempt(
  overrides: Partial<DurableTaskAttempt["task"]["task"]> = {},
): DurableTaskAttempt {
  return {
    task: {
      task: {
        id: TASK_ID,
        projectId: "project-1",
        boardId: BOARD_ID,
        actorId: "agent-1",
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
        status: "queued",
        createdAt: NOW,
        ...overrides,
      },
      version: 2,
      currentAttemptNumber: 1,
      queuedAt: NOW,
      updatedAt: NOW,
    },
    attempt: {
      attempt: {
        id: ATTEMPT_ID,
        taskId: TASK_ID,
        attemptNumber: 1,
        providerId: "provider-1",
        modelOrAgentId: "model-1",
        capabilityContractVersion: "cap-v1",
        status: "queued",
        inputProjectionHash: "projection-hash",
      },
      leaseVersion: 0,
      queuedAt: NOW,
    },
  };
}

function event(
  sequence: number,
  overrides: Partial<OutboxEvent> = {},
): OutboxEvent {
  return {
    eventId: `event-${sequence}`,
    sequence,
    eventType: "agent.task.queued.v1",
    tenantId: "tenant-1",
    projectId: "project-1",
    boardId: BOARD_ID,
    actorId: "agent-1",
    correlationId: TASK_ID,
    causationId: ATTEMPT_ID,
    payload: { status: "queued" },
    createdAt: NOW,
    ...overrides,
  };
}

function draft(eventType: string): OutboxEventDraft {
  const value = event(1, { eventId: `${eventType}:${TASK_ID}`, eventType });
  const { sequence: _sequence, publishedAt: _publishedAt, ...result } = value;
  void _sequence;
  void _publishedAt;
  return result;
}

function retryDraft(): OutboxEventDraft {
  return {
    ...draft("agent.task.queued.v1"),
    eventId: "agent.task.queued.v1:task-1:attempt-2",
    causationId: "attempt-2",
  };
}

function createBody(overrides: Record<string, unknown> = {}) {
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
    ...overrides,
  };
}

function trustedDeps(
  request: DecodedAgentLifecycleRequest,
  overrides: Partial<AgentLifecycleTrustedDeps> = {},
): AgentLifecycleTrustedDeps {
  const nextAttempt: AgentAttempt = {
    id: "attempt-2",
    taskId: TASK_ID,
    attemptNumber: 2,
    providerId: "provider-1",
    modelOrAgentId: "model-1",
    capabilityContractVersion: "cap-v1",
    status: "queued",
    inputProjectionHash: "projection-hash-2",
  };
  return {
    callerActorId: "human-1",
    authorizeBoard: () => true,
    authorizeTask: () => true,
    ...(request.kind === "create"
      ? {
          create: {
            tenantId: "tenant-1",
            projectId: "project-1",
            agentActorId: "agent-1",
            taskId: TASK_ID,
            attemptId: ATTEMPT_ID,
            now: NOW,
            providerId: "provider-1",
            modelOrAgentId: "model-1",
            capabilityContractVersion: "cap-v1",
            inputProjectionHash: "projection-hash",
            canonicalRequestHash: "request-hash",
            idempotencyScope: {
              tenantId: "tenant-1",
              actorId: "agent-1",
              operation: "agent-task-create",
              boardId: BOARD_ID,
            },
            outboxEvent: draft("agent.task.queued.v1"),
          },
        }
      : {}),
    ...(request.kind === "retry"
      ? { retry: { now: NOW, freshAttempt: nextAttempt, outboxEvent: retryDraft() } }
      : {}),
    ...(request.kind === "cancel"
      ? { cancel: { now: NOW, outboxEvent: draft("agent.attempt.terminal.v1") } }
      : {}),
    ...overrides,
  };
}

function ports(
  overrides: Partial<AgentLifecycleTransportFacade> = {},
  depsOverride?: (
    request: DecodedAgentLifecycleRequest,
  ) => AgentLifecycleTrustedDeps,
): AgentLifecycleTransportPorts {
  const durable = taskAttempt();
  const facade: AgentLifecycleTransportFacade = {
    createQueuedTask: async () => structuredClone(durable),
    getCurrentTaskAttempt: async () => structuredClone(durable),
    listTaskEventsAfter: async () => [],
    listCandidateSetsForTask: async () => [],
    retryTask: async () => structuredClone(durable),
    cancelTask: async () => structuredClone(durable),
    ...overrides,
  };
  return {
    facade,
    depsFor: depsOverride ?? ((request) => trustedDeps(request)),
  };
}

function get(path: string) {
  return { method: "GET", path };
}

function post(path: string, body: unknown) {
  return { method: "POST", path, body };
}

function rejectionCode(response: Awaited<ReturnType<typeof handleAgentLifecycleRequest>>) {
  return "rejection" in response.body ? response.body.rejection.code : undefined;
}

test("decodes the six closed lifecycle routes and the event cursor", () => {
  assert.equal(
    decodeAgentLifecycleRequest(post(`/api/boards/${BOARD_ID}/agent-tasks`, createBody())).kind,
    "create",
  );
  assert.deepEqual(
    decodeAgentLifecycleRequest(
      get(`/api/boards/${BOARD_ID}/agent-tasks/${TASK_ID}/events?afterSequence=7`),
    ),
    { kind: "events", boardId: BOARD_ID, taskId: TASK_ID, afterSequence: 7 },
  );
  assert.equal(
    decodeAgentLifecycleRequest(get(`/api/boards/${BOARD_ID}/agent-tasks/${TASK_ID}`)).kind,
    "read",
  );
  assert.equal(
    decodeAgentLifecycleRequest(
      get(`/api/boards/${BOARD_ID}/agent-tasks/${TASK_ID}/candidate-sets`),
    ).kind,
    "candidateSets",
  );
  assert.equal(
    decodeAgentLifecycleRequest(
      post(`/api/boards/${BOARD_ID}/agent-tasks/${TASK_ID}/retry`, { expectedVersion: 2 }),
    ).kind,
    "retry",
  );
  assert.equal(
    decodeAgentLifecycleRequest(
      post(`/api/boards/${BOARD_ID}/agent-tasks/${TASK_ID}/cancel`, { expectedVersion: 2 }),
    ).kind,
    "cancel",
  );
});

test("task requester is persisted only from the authenticated server identity", async () => {
  const response = await handleAgentLifecycleRequest(post(`/api/boards/${BOARD_ID}/agent-tasks`, createBody({ structuredIntent: { goal: "rename", requestedByActorId: "other-user" } })), ports({
    async createQueuedTask(input) {
      assert.equal(input.task.actorId, "agent-1");
      assert.equal(input.task.requestedByActorId, "human-1");
      assert.equal(input.idempotencyScope.actorId, "human-1");
      return taskAttempt(input.task);
    },
  }, (request) => {
    const deps = trustedDeps(request);
    deps.create = { ...deps.create!, requestedByActorId: "human-1", idempotencyScope: { ...deps.create!.idempotencyScope, actorId: "human-1" } };
    return deps;
  }));
  assert.equal(response.statusCode, 200);
  const forged = await handleAgentLifecycleRequest(post(`/api/boards/${BOARD_ID}/agent-tasks`, createBody({ requestedByActorId: "other-user" })), ports());
  assert.equal(forged.statusCode, 400);
});

test("transport validation returns 400 before deps or facade calls", async (t) => {
  const cases: Array<[string, unknown, string]> = [
    ["envelope", null, "$"],
    ["method", get(`/api/boards/${BOARD_ID}/agent-tasks`).path, "$"],
    [
      "server field",
      post(`/api/boards/${BOARD_ID}/agent-tasks`, createBody({ actorId: "human-1" })),
      "$.body.actorId",
    ],
    [
      "get body",
      { ...get(`/api/boards/${BOARD_ID}/agent-tasks/${TASK_ID}`), body: {} },
      "$.body",
    ],
    [
      "cursor",
      get(`/api/boards/${BOARD_ID}/agent-tasks/${TASK_ID}/events?afterSequence=-1`),
      "$.path",
    ],
    [
      "version",
      post(`/api/boards/${BOARD_ID}/agent-tasks/${TASK_ID}/retry`, { expectedVersion: 0 }),
      "$.body.expectedVersion",
    ],
  ];
  for (const [name, raw, path] of cases) {
    await t.test(name, async () => {
      let depsCalls = 0;
      const response = await handleAgentLifecycleRequest(raw, {
        ...ports(),
        depsFor: (request) => {
          depsCalls += 1;
          return trustedDeps(request);
        },
      });
      assert.equal(response.statusCode, 400);
      assert.equal(rejectionCode(response), "invalid_request");
      assert.equal(
        "rejection" in response.body ? response.body.rejection.detail?.["path"] : undefined,
        path,
      );
      assert.equal(depsCalls, 0);
    });
  }
});

test("create injects server identity provider ids time hashes and event", async () => {
  let received: Parameters<AgentLifecycleTransportFacade["createQueuedTask"]>[0] | undefined;
  const response = await handleAgentLifecycleRequest(
    post(`/api/boards/${BOARD_ID}/agent-tasks`, createBody()),
    ports({
      createQueuedTask: async (input) => {
        received = structuredClone(input);
        return taskAttempt();
      },
    }),
  );
  assert.equal(response.statusCode, 200);
  assert.equal(received?.task.actorId, "agent-1");
  assert.notEqual(received?.task.actorId, "human-1");
  assert.equal(received?.task.id, TASK_ID);
  assert.equal(received?.task.createdAt, NOW);
  assert.equal(received?.attempt.providerId, "provider-1");
  assert.equal(received?.attempt.capabilityContractVersion, "cap-v1");
  assert.equal(received?.requestHash, "request-hash");
  assert.equal(received?.idempotencyKey, "client-key-1");
  assert.equal(received?.outboxEvent.eventType, "agent.task.queued.v1");
});

test("closed task validation maps to 422 without calling create", async () => {
  let calls = 0;
  const response = await handleAgentLifecycleRequest(
    post(`/api/boards/${BOARD_ID}/agent-tasks`, createBody({ baseBoardRevision: -1 })),
    ports({
      createQueuedTask: async () => {
        calls += 1;
        return taskAttempt();
      },
    }),
  );
  assert.equal(response.statusCode, 422);
  assert.equal(calls, 0);
});

test("missing wrong-board and unauthorized tasks share one hidden 404", async () => {
  const path = `/api/boards/${BOARD_ID}/agent-tasks/${TASK_ID}`;
  const missing = await handleAgentLifecycleRequest(
    get(path),
    ports({ getCurrentTaskAttempt: async () => undefined }),
  );
  const wrongBoard = await handleAgentLifecycleRequest(
    get(path),
    ports({ getCurrentTaskAttempt: async () => taskAttempt({ boardId: "board-2" }) }),
  );
  const forbidden = await handleAgentLifecycleRequest(
    get(path),
    ports({}, (request) => trustedDeps(request, { authorizeTask: () => false })),
  );
  assert.deepEqual(missing, wrongBoard);
  assert.deepEqual(wrongBoard, forbidden);
  assert.equal(missing.statusCode, 404);
  assert.equal(rejectionCode(missing), "agent_task_not_found");
});

test("events return only task history in deterministic sequence order", async () => {
  const response = await handleAgentLifecycleRequest(
    get(`/api/boards/${BOARD_ID}/agent-tasks/${TASK_ID}/events?afterSequence=3`),
    ports({
      listTaskEventsAfter: async (taskId, afterSequence) => {
        assert.equal(taskId, TASK_ID);
        assert.equal(afterSequence, 3);
        return [
          event(6),
          event(5, { correlationId: "other-task" }),
          event(4),
          event(7, { boardId: "board-2" }),
        ];
      },
    }),
  );
  assert.deepEqual(response, {
    statusCode: 200,
    body: { events: [event(4), event(6)], nextAfterSequence: 6 },
  });
});

test("candidate-set listing authorizes the caller then reads as the task agent", async () => {
  const matching: CandidateSet = {
    id: "set-1",
    taskId: TASK_ID,
    baseSnapshotId: "snapshot-1",
    baseBoardSequence: 3,
    visibility: "private",
    completeness: "complete",
    previewModeHint: "overlay",
    state: "ready",
    revisionIds: ["revision-1"],
  };
  const response = await handleAgentLifecycleRequest(
    get(`/api/boards/${BOARD_ID}/agent-tasks/${TASK_ID}/candidate-sets`),
    ports({
      listCandidateSetsForTask: async (taskId, actorId) => {
        assert.equal(taskId, TASK_ID);
        assert.equal(actorId, "agent-1");
        return [matching, { ...matching, id: "set-2", taskId: "other-task" }];
      },
    }),
  );
  assert.deepEqual(response, {
    statusCode: 200,
    body: { candidateSets: [matching] },
  });
});

test("retry and cancel forward closed versioned object inputs", async () => {
  let retryInput: unknown;
  let cancelInput: unknown;
  const transportPorts = ports({
    retryTask: async (_taskId, input) => {
      retryInput = structuredClone(input);
      return taskAttempt();
    },
    cancelTask: async (_taskId, input) => {
      cancelInput = structuredClone(input);
      return taskAttempt({ status: "cancelled" });
    },
  });
  const retryResponse = await handleAgentLifecycleRequest(
    post(`/api/boards/${BOARD_ID}/agent-tasks/${TASK_ID}/retry`, { expectedVersion: 2 }),
    transportPorts,
  );
  const cancelResponse = await handleAgentLifecycleRequest(
    post(`/api/boards/${BOARD_ID}/agent-tasks/${TASK_ID}/cancel`, { expectedVersion: 2 }),
    transportPorts,
  );
  assert.equal(retryResponse.statusCode, 200);
  assert.equal(cancelResponse.statusCode, 200);
  assert.deepEqual(retryInput, {
    expectedVersion: 2,
    now: NOW,
    freshAttempt: trustedDeps({ kind: "retry", boardId: BOARD_ID, taskId: TASK_ID, expectedVersion: 2 }).retry?.freshAttempt,
    outboxEvent: retryDraft(),
  });
  assert.deepEqual(cancelInput, {
    expectedVersion: 2,
    now: NOW,
    outboxEvent: draft("agent.attempt.terminal.v1"),
  });
});

test("closed lifecycle errors map to 404 409 and non-leaking 500", async () => {
  const request = get(`/api/boards/${BOARD_ID}/agent-tasks/${TASK_ID}`);
  const conflict = await handleAgentLifecycleRequest(
    request,
    ports({
      getCurrentTaskAttempt: async () => {
        throw new AgentLifecycleRejected({
          code: "expected_version_mismatch",
          message: "stale",
        });
      },
    }),
  );
  const notFound = await handleAgentLifecycleRequest(
    request,
    ports({
      getCurrentTaskAttempt: async () => {
        throw new AgentLifecycleRejected({ code: "not_found", message: "secret" });
      },
    }),
  );
  const corrupt = await handleAgentLifecycleRequest(
    request,
    ports({
      getCurrentTaskAttempt: async () => {
        throw new AgentLifecycleRejected({ code: "corrupt_record", message: "secret" });
      },
    }),
  );
  assert.equal(conflict.statusCode, 409);
  assert.equal(rejectionCode(conflict), "expected_version_mismatch");
  assert.equal(notFound.statusCode, 404);
  assert.equal(rejectionCode(notFound), "agent_task_not_found");
  assert.deepEqual(corrupt, {
    statusCode: 500,
    body: {
      rejection: {
        code: "internal_error",
        message: "The Agent lifecycle request could not be completed.",
      },
    },
  });
});

test("trusted dependency and unknown failures map to generic 500", async () => {
  const create = post(`/api/boards/${BOARD_ID}/agent-tasks`, createBody());
  const badDeps = await handleAgentLifecycleRequest(
    create,
    ports({}, (request) => trustedDeps(request, { callerActorId: "" })),
  );
  const unknown = await handleAgentLifecycleRequest(
    get(`/api/boards/${BOARD_ID}/agent-tasks/${TASK_ID}`),
    ports({
      getCurrentTaskAttempt: async () => {
        throw new Error("database credentials and internal details");
      },
    }),
  );
  let createCalls = 0;
  const badEvent = await handleAgentLifecycleRequest(
    create,
    ports(
      {
        createQueuedTask: async () => {
          createCalls += 1;
          return taskAttempt();
        },
      },
      (request) => {
        const deps = trustedDeps(request);
        if (deps.create !== undefined) deps.create.outboxEvent.actorId = "human-1";
        return deps;
      },
    ),
  );
  assert.equal(badDeps.statusCode, 500);
  assert.equal(unknown.statusCode, 500);
  assert.equal(badEvent.statusCode, 500);
  assert.equal(createCalls, 0);
  assert.equal(rejectionCode(unknown), "internal_error");
});
