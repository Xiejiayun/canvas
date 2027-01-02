import { describe, expect, it } from "vitest";

import {
  createLifecycleApi,
  LifecycleApiError,
  type DurableTaskAttempt,
} from "./lifecycle-api";
import { initialOperatorState, operatorReducer } from "./operator-state";

const NOW = "2026-07-17T08:00:00.000Z";

function taskAttempt(status: "queued" | "running" | "failed" | "cancelled" = "running"): DurableTaskAttempt {
  const attemptStatus = status === "failed" ? "failed" : status === "cancelled" ? "cancelled" : status;
  return {
    task: {
      task: {
        id: "task-1",
        projectId: "project-1",
        boardId: "board-1",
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
        status,
        createdAt: NOW,
      },
      version: 4,
      currentAttemptNumber: 1,
      queuedAt: NOW,
      updatedAt: NOW,
    },
    attempt: {
      attempt: {
        id: "attempt-1",
        taskId: "task-1",
        attemptNumber: 1,
        providerId: "provider-1",
        modelOrAgentId: "model-1",
        capabilityContractVersion: "v1",
        status: attemptStatus,
        inputProjectionHash: "projection-1",
        ...(status === "running" ? { startedAt: NOW } : {}),
        ...(status === "failed" || status === "cancelled" ? { finishedAt: NOW } : {}),
      },
      leaseVersion: status === "queued" ? 0 : 1,
      queuedAt: NOW,
      ...(status === "running"
        ? {
            lease: {
              leaseToken: "lease-1",
              leaseVersion: 1,
              leaseOwner: "worker-1",
              leaseExpiresAt: "2026-07-17T08:02:00.000Z",
              heartbeatAt: "2026-07-17T08:01:00.000Z",
            },
          }
        : {}),
      ...(status === "failed"
        ? { terminalOutcome: { kind: "failed" as const, reason: "provider_error" } }
        : status === "cancelled"
          ? { terminalOutcome: { kind: "cancelled" as const, reason: "task cancelled" } }
          : {}),
    },
  };
}

function response(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => structuredClone(body),
  };
}

function orchestrationRun() {
  const artifact = {
    artifactRef: "artifact:1",
    nodeId: "planner",
    attemptId: "node-attempt-1",
    kind: "agent-node-output",
    contentHash: `sha256:${"a".repeat(64)}`,
    createdAt: NOW,
  };
  const route = {
    policyId: "policy-1",
    selectedModelId: "model-1",
    selectedProviderId: "provider-1",
    fallbackModelIds: ["model-2"],
  };
  return {
    projectId: "project-1",
    boardId: "board-1",
    taskId: "task-1",
    authorizedPhases: ["interpret"],
    run: {
      runId: "run:1",
      generationId: "task-1",
      recipeId: "recipe-1",
      providerId: "router-1",
      rootNodeId: "planner",
      personas: [{
        personaId: "planner",
        role: "planner",
        name: "Planner",
        description: "Plans bounded work",
        capabilityTags: ["planning"],
      }],
      modelPolicyRefs: ["policy-1"],
      maxRepairAttempts: 1,
      phaseDag: [{
        nodeId: "planner",
        phase: "interpret",
        role: "planner",
        personaId: "planner",
        objective: "Interpret the request",
        dependsOn: [],
        inputs: [],
        outputs: ["plan"],
        sourceRefs: [],
        capabilities: ["read_context"],
        budgets: { maxTokens: 1_000, maxWallClockMs: 60_000, maxCostMicros: 1_000_000 },
        modelPolicyRef: "policy-1",
        modelRequirements: {
          capabilities: ["reasoning"],
          minimumContextTokens: 32_000,
          dataClass: "project_private",
        },
        reviewSubjectNodeIds: [],
        idempotencyKey: "run:1:planner",
      }],
      status: "planned",
      createdAt: NOW,
    },
    observationVersion: 4,
    observation: {
      runId: "run:1",
      status: "succeeded",
      nodeObservations: [{
        nodeId: "planner",
        status: "succeeded",
        attemptIds: ["node-attempt-1"],
        attemptRoutes: [route],
        progress: { completed: 1, total: 1, unit: "task", message: "Complete" },
        usage: { inputTokens: 64, outputTokens: 32, costMicros: 0, wallClockMs: 2 },
        outputRefs: ["artifact:1"],
        updatedAt: NOW,
      }],
      sources: [],
      intermediateArtifacts: [artifact],
      handoffs: [],
      findings: [],
      updatedAt: NOW,
    },
    createdBy: "agent-1",
    createdAt: NOW,
    updatedBy: "agent-1",
    updatedAt: NOW,
  };
}

describe("Agent lifecycle API and reducer", () => {
  it("accepts the persisted authenticated requester when loading a queued edit", async () => {
    const queued = taskAttempt("queued");
    queued.task.task.requestedByActorId = "google:requester";
    const api = createLifecycleApi(async () => response({ taskAttempt: queued }));
    const result = await api.getTask("board-1", "task-1");
    expect(result.task.task.requestedByActorId).toBe("google:requester");
    expect(operatorReducer(initialOperatorState, { type: "taskLoaded", taskAttempt: result }).selected).toEqual(queued);
  });
  it("decodes create and selects the returned durable task", async () => {
    const calls: Array<{ input: string; init?: RequestInit }> = [];
    const api = createLifecycleApi(async (input, init) => {
      calls.push({ input, init });
      return response({ taskAttempt: taskAttempt("queued") });
    });

    const created = await api.createTask("board-1", {
      capability: "layout",
      structuredIntent: { goal: "align" },
      selectionProjection: {
        selectedElementIds: [],
        pinnedContextRevisionId: "context-1",
        allowedOperationTypes: ["createElement"],
      },
      contextRevisionId: "context-1",
      baseBoardRevision: 3,
      visibility: "private",
      idempotencyKey: "create-1",
    });
    const selected = operatorReducer(initialOperatorState, { type: "taskLoaded", taskAttempt: created });

    expect(selected.taskId).toBe("task-1");
    expect(selected.selected?.task.task.status).toBe("queued");
    expect(calls[0]?.input).toBe("/api/boards/board-1/agent-tasks");
    expect(calls[0]?.init?.method).toBe("POST");
  });

  it("stores refreshed status, version, attempt, lease, events, candidates, and rejection state", () => {
    const state = operatorReducer(
      {
        ...initialOperatorState,
        boardId: "board-1",
        taskId: "task-1",
        events: [{
          eventId: "event-7",
          sequence: 7,
          eventType: "agent.attempt.running.v1",
          tenantId: "tenant-1",
          projectId: "project-1",
          boardId: "board-1",
          actorId: "agent-1",
          correlationId: "task-1",
          causationId: "attempt-1",
          payload: { taskId: "task-1" },
          createdAt: NOW,
        }],
        candidateSets: [{
          id: "set-1",
          taskId: "task-1",
          baseSnapshotId: "snapshot-1",
          baseBoardSequence: 3,
          visibility: "private",
          completeness: "complete",
          previewModeHint: "overlay",
          state: "ready",
          revisionIds: ["revision-1"],
        }],
        afterSequence: 7,
        rejection: { code: "expected_version_mismatch", message: "Refresh and try again." },
      },
      { type: "taskLoaded", taskAttempt: taskAttempt("running") },
    );
    expect(state.selected?.task.task.status).toBe("running");
    expect(state.selected?.task.version).toBe(4);
    expect(state.selected?.attempt.attempt.attemptNumber).toBe(1);
    expect(state.selected?.attempt.lease?.leaseOwner).toBe("worker-1");
    expect(state.events[0]?.eventType).toBe("agent.attempt.running.v1");
    expect(state.candidateSets[0]?.id).toBe("set-1");
    expect(state.rejection).toBeUndefined();
  });

  it("preserves the cursor when an incremental event page is empty", () => {
    const state = operatorReducer(
      {
        ...initialOperatorState,
        afterSequence: 7,
        events: [{
          eventId: "event-7",
          sequence: 7,
          eventType: "agent.attempt.running.v1",
          tenantId: "tenant-1",
          projectId: "project-1",
          boardId: "board-1",
          actorId: "agent-1",
          correlationId: "task-1",
          causationId: "attempt-1",
          payload: {},
          createdAt: NOW,
        }],
      },
      { type: "eventsLoaded", events: [], nextAfterSequence: null, append: true },
    );

    expect(state.afterSequence).toBe(7);
    expect(state.events.map((event) => event.eventId)).toEqual(["event-7"]);
  });

  it("clears stale task mutation context when the board changes", () => {
    const previous = {
      ...initialOperatorState,
      boardId: "board-1",
      taskId: "task-1",
      selected: taskAttempt("running"),
      events: [{
        eventId: "event-7",
        sequence: 7,
        eventType: "agent.attempt.running.v1",
        tenantId: "tenant-1",
        projectId: "project-1",
        boardId: "board-1",
        actorId: "agent-1",
        correlationId: "task-1",
        causationId: "attempt-1",
        payload: {},
        createdAt: NOW,
      }],
      candidateSets: [{
        id: "set-1",
        taskId: "task-1",
        baseSnapshotId: "snapshot-1",
        baseBoardSequence: 3,
        visibility: "private" as const,
        completeness: "complete" as const,
        previewModeHint: "overlay" as const,
        state: "ready" as const,
        revisionIds: ["revision-1"],
      }],
      afterSequence: 7,
      busy: "cancel" as const,
      rejection: { code: "expected_version_mismatch", message: "Refresh and try again." },
    };

    const state = operatorReducer(previous, { type: "context", boardId: "board-2" });
    expect(state).toEqual({
      boardId: "board-2",
      taskId: "",
      events: [],
      candidateSets: [],
      candidateActions: {},
      orchestrationRuns: [],
      orchestrationArtifacts: {},
      afterSequence: null,
    });
  });

  it("releases only a disconnected active task, never another selection or a terminal outcome", () => {
    const active = operatorReducer({ ...initialOperatorState, boardId: "board-1" }, { type: "taskLoaded", taskAttempt: taskAttempt("running") });
    expect(operatorReducer(active, { type: "idle" }).selected).toEqual(active.selected);
    expect(operatorReducer(active, { type: "idle", disconnectedTaskId: "task-2" }).selected).toEqual(active.selected);
    expect(operatorReducer(active, { type: "idle", disconnectedTaskId: "task-1" })).toEqual({ ...initialOperatorState, boardId: "board-1" });
    const terminal = operatorReducer(active, { type: "taskLoaded", taskAttempt: taskAttempt("failed") });
    expect(operatorReducer(terminal, { type: "idle", disconnectedTaskId: "task-1" }).selected).toEqual(terminal.selected);
  });

  it("sends the exact selected task version for retry and cancel", async () => {
    const calls: Array<{ input: string; init?: RequestInit }> = [];
    const api = createLifecycleApi(async (input, init) => {
      calls.push({ input, init });
      return response({ taskAttempt: taskAttempt(input.endsWith("/cancel") ? "cancelled" : "queued") });
    });

    await api.retryTask("board-1", "task-1", 4);
    await api.cancelTask("board-1", "task-1", 5);

    expect(calls.map((call) => call.input)).toEqual([
      "/api/boards/board-1/agent-tasks/task-1/retry",
      "/api/boards/board-1/agent-tasks/task-1/cancel",
    ]);
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ expectedVersion: 4 });
    expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({ expectedVersion: 5 });
  });

  it("decodes completing fences and rejects open response shapes", async () => {
    const fenced = taskAttempt("running");
    fenced.attempt.completingFence = { leaseToken: "lease-1", leaseVersion: 1 };
    const api = createLifecycleApi(async () => response({ taskAttempt: fenced }));

    await expect(api.getTask("board-1", "task-1")).resolves.toMatchObject({
      attempt: { completingFence: { leaseToken: "lease-1", leaseVersion: 1 } },
    });

    const invalidFence = structuredClone(fenced) as DurableTaskAttempt & {
      attempt: DurableTaskAttempt["attempt"] & { completingFence: { leaseToken: string; leaseVersion: number; extra: boolean } };
    };
    invalidFence.attempt.completingFence.extra = true;
    const invalidApi = createLifecycleApi(async () => response({ taskAttempt: invalidFence }));

    await expect(invalidApi.getTask("board-1", "task-1")).rejects.toThrow(
      "completingFence has unexpected field 'extra'",
    );
  });

  it("requests incremental events with afterSequence and keeps the returned cursor", async () => {
    const calls: string[] = [];
    const api = createLifecycleApi(async (input) => {
      calls.push(input);
      return response({
        events: [{
          eventId: "event-8",
          sequence: 8,
          eventType: "agent.attempt.completed.v1",
          tenantId: "tenant-1",
          projectId: "project-1",
          boardId: "board-1",
          actorId: "agent-1",
          correlationId: "task-1",
          causationId: "attempt-1",
          payload: { taskId: "task-1" },
          createdAt: NOW,
        }],
        nextAfterSequence: 8,
      });
    });

    const result = await api.listEvents("board-1", "task-1", 7);

    expect(calls[0]).toBe("/api/boards/board-1/agent-tasks/task-1/events?afterSequence=7");
    expect(result.nextAfterSequence).toBe(8);
    expect(result.events[0]?.sequence).toBe(8);
  });

  it("decodes orchestration Runs and exact Attempt-scoped artifact payloads", async () => {
    const calls: string[] = [];
    const stored = orchestrationRun();
    const artifact = stored.observation.intermediateArtifacts[0]!;
    const api = createLifecycleApi(async (input) => {
      calls.push(input);
      if (input.includes("/artifacts/")) {
        return response({
          artifact,
          payload: {
            schemaVersion: 1,
            runId: stored.run.runId,
            nodeId: "planner",
            attemptId: artifact.attemptId,
            personaId: "planner",
            route: stored.observation.nodeObservations[0]!.attemptRoutes[0],
            dependencyOutputRefs: [],
            summary: "The bounded plan is complete",
            findings: [],
            resolvedFindingIds: [],
          },
        });
      }
      return input.endsWith("/orchestration-runs")
        ? response({ runs: [stored] })
        : response({ run: stored });
    });

    const runs = await api.listOrchestrationRuns("board-1", "task-1");
    const run = await api.getOrchestrationRun("board-1", "task-1", "run:1");
    const output = await api.readOrchestrationArtifact("board-1", "task-1", "run:1", "artifact:1");

    expect(runs[0]?.observation.status).toBe("succeeded");
    expect(run.observation.nodeObservations[0]?.attemptRoutes[0]?.selectedModelId).toBe("model-1");
    expect(output.artifact.attemptId).toBe("node-attempt-1");
    expect(output.payload.summary).toBe("The bounded plan is complete");
    let state = operatorReducer(initialOperatorState, { type: "orchestrationRunsLoaded", runs });
    state = operatorReducer(state, { type: "orchestrationArtifactBusy", artifactRef: output.artifact.artifactRef });
    expect(state.orchestrationArtifacts[output.artifact.artifactRef]?.busy).toBe(true);
    state = operatorReducer(state, {
      type: "orchestrationArtifactLoaded",
      artifactRef: output.artifact.artifactRef,
      result: output,
    });
    expect(state.orchestrationRuns[0]?.run.runId).toBe("run:1");
    expect(state.orchestrationArtifacts[output.artifact.artifactRef]?.result?.payload.nodeId).toBe("planner");
    expect(calls).toEqual([
      "/api/boards/board-1/agent-tasks/task-1/orchestration-runs",
      "/api/boards/board-1/agent-tasks/task-1/orchestration-runs/run%3A1",
      "/api/boards/board-1/agent-tasks/task-1/orchestration-runs/run%3A1/artifacts/artifact%3A1",
    ]);
  });

  it("fails closed on an open orchestration route shape", async () => {
    const stored = orchestrationRun();
    const invalid = structuredClone(stored) as ReturnType<typeof orchestrationRun> & { extra?: boolean };
    invalid.extra = true;
    const api = createLifecycleApi(async () => response({ runs: [invalid] }));

    await expect(api.listOrchestrationRuns("board-1", "task-1")).rejects.toThrow(
      "response.runs[0] has unexpected field 'extra'",
    );
  });

  it("fails closed and surfaces structured API rejections", async () => {
    const api = createLifecycleApi(async () => response({
      rejection: {
        code: "expected_version_mismatch",
        message: "The selected task changed.",
        path: "$.body.expectedVersion",
        detail: { actualVersion: 5 },
      },
    }, 409));

    await expect(api.retryTask("board-1", "task-1", 4)).rejects.toMatchObject({
      name: "LifecycleApiError",
      status: 409,
      code: "expected_version_mismatch",
      message: "The selected task changed.",
      detail: { actualVersion: 5, path: "$.body.expectedVersion" },
    } satisfies Partial<LifecycleApiError>);
  });

  it.each([
    [429, "rate_limit_exceeded", "Too many write requests."],
    [503, "rate_limit_capacity_exceeded", "Request admission is temporarily unavailable."],
    [403, "origin_not_allowed", "Cookie-authenticated mutations require the Product origin."],
  ])("surfaces the service HTTP boundary error at status %s", async (status, code, message) => {
    const api = createLifecycleApi(async () => response({ error: { code, message } }, status));
    await expect(api.retryTask("board-1", "task-1", 4)).rejects.toMatchObject({ name: "LifecycleApiError", status, code, message });
  });

  it.each([
    [401, "authentication_required", "Sign in to continue."],
    [404, "not_found", "The requested item was not found."],
  ])("surfaces the service shorthand boundary error at status %s", async (status, code, message) => {
    const api = createLifecycleApi(async () => response({ error: code }, status));
    await expect(api.retryTask("board-1", "task-1", 4)).rejects.toMatchObject({ name: "LifecycleApiError", status, code, message });
  });

  it("keeps successful responses and boundary error envelopes closed", async () => {
    const error = { code: "rate_limit_exceeded", message: "Too many write requests." };
    const successful = createLifecycleApi(async () => response({ error }, 200));
    await expect(successful.retryTask("board-1", "task-1", 4)).rejects.toThrow("response has unexpected field 'error'");
    const extra = createLifecycleApi(async () => response({ error: { ...error, unexpected: true } }, 429));
    await expect(extra.retryTask("board-1", "task-1", 4)).rejects.toThrow("error has unexpected field 'unexpected'");
  });

  it("decodes clean and stale candidate previews with operations and drift", async () => {
    const candidate = {
      id: "set-1",
      taskId: "task-1",
      baseSnapshotId: "snapshot-1",
      baseBoardSequence: 3,
      visibility: "private" as const,
      completeness: "complete" as const,
      previewModeHint: "overlay" as const,
      state: "ready" as const,
      revisionIds: ["revision-1"],
    };
    const revision = {
      id: "revision-1",
      candidateSetId: "set-1",
      revisionNumber: 1,
      proposedOperations: [{
        operationId: "operation-1",
        schemaVersion: 1,
        type: "transformElements",
        transforms: [
          { elementId: "element-1", transform: { x: 32, y: 24 } },
          { elementId: "element-2", transform: { x: 64, y: 48 } },
        ],
      }],
      proposedArtifactRevisions: [{
        proposedRevisionId: "artifact-revision-2",
        artifactId: "artifact-1",
        baseArtifactRevisionId: "artifact-revision-1",
        recipeKind: "prototype_document",
        contentHash: "sha256:abc",
      }],
      preconditions: [],
      previewRefs: ["semantic-node-1"],
      validation: { status: "valid", findings: [] },
      provenance: { providerId: "provider-1" },
    };
    const api = createLifecycleApi(async () => response({
      candidateSet: candidate,
      revisions: [revision],
      preview: {
        candidateSetId: "set-1",
        baseBoardSequence: 3,
        currentBoardSequence: 4,
        verdict: "stale",
        drifts: [{
          kind: "base_sequence_drift",
          entityType: "board",
          entityId: "set-1",
          expected: 3,
          current: 4,
        }],
      },
      artifactDiffs: [{
        artifactId: "artifact-1",
        baseRevisionId: "artifact-revision-1",
        proposedRevisionId: "artifact-revision-2",
        changedPageIds: ["page-1"],
        changes: [{
          objectId: "semantic-node-1",
          pageId: "page-1",
          objectType: "node",
          change: "modified",
          changedFields: ["x", "y"],
        }],
      }],
    }));

    const preview = await api.previewCandidate("board-1", "set-1");
    const state = operatorReducer({ ...initialOperatorState, candidateSets: [candidate] }, {
      type: "candidatePreviewLoaded",
      candidateSetId: "set-1",
      preview,
    });
    expect(preview.preview.verdict).toBe("stale");
    expect(preview.revisions[0]?.proposedOperations[0]).toMatchObject({
      type: "transformElements",
      targetElementIds: ["element-1", "element-2"],
    });
    expect(preview.revisions[0]?.proposedArtifactRevisions[0]).toMatchObject({
      proposedRevisionId: "artifact-revision-2",
      recipeKind: "prototype_document",
    });
    expect(preview.revisions[0]?.previewRefs).toEqual(["semantic-node-1"]);
    expect(preview.artifactDiffs).toEqual([{
      artifactId: "artifact-1",
      baseRevisionId: "artifact-revision-1",
      proposedRevisionId: "artifact-revision-2",
      changedPageIds: ["page-1"],
      changes: [{
        objectId: "semantic-node-1",
        pageId: "page-1",
        objectType: "node",
        change: "modified",
        changedFields: ["x", "y"],
      }],
    }]);
    expect(state.candidateActions["set-1"]?.preview?.preview.drifts[0]?.kind).toBe("base_sequence_drift");
  });

  it("sends only server-safe apply fields and decodes success and conflicts", async () => {
    const calls: Array<{ input: string; init?: RequestInit }> = [];
    let conflict = false;
    const api = createLifecycleApi(async (input, init) => {
      calls.push({ input, init });
      return conflict
        ? response({ report: { conflicts: [{ kind: "base_sequence_drift", operationId: "operation-1", detail: { currentBoardSequence: 4 } }] } }, 409)
        : response({ result: { status: "applied", transactionId: "transaction-1", appliedRevisionIds: ["revision-1"] } });
    });

    await expect(api.applyCandidate("board-1", "set-1", {
      idempotencyKey: "apply-1",
      expectedBaseBoardSequence: 3,
    })).resolves.toEqual({ status: "applied", transactionId: "transaction-1", appliedRevisionIds: ["revision-1"] });
    expect(calls[0]?.input).toBe("/api/boards/board-1/candidate-sets/set-1/apply");
    expect(JSON.parse(new Headers(calls[0]?.init?.headers).get("x-canvas-artifact-capabilities")!)).toMatchObject({ protocolVersion: 1, documentVersions: { poster: [1], scene: [1] } });
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ idempotencyKey: "apply-1", expectedBaseBoardSequence: 3 });
    expect(String(calls[0]?.init?.body)).not.toContain("requestHash");
    expect(String(calls[0]?.init?.body)).not.toContain("actorId");

    conflict = true;
    await expect(api.applyCandidate("board-1", "set-1", {
      idempotencyKey: "apply-1",
      expectedBaseBoardSequence: 3,
    })).resolves.toMatchObject({ status: "conflict", report: { conflicts: [{ kind: "base_sequence_drift" }] } });
  });

  it("tracks candidate busy, applied, conflict, and context cleanup independently", () => {
    const busy = operatorReducer(initialOperatorState, { type: "candidateActionBusy", candidateSetId: "set-1", action: "apply" });
    const applied = operatorReducer(busy, {
      type: "candidateApplied",
      candidateSetId: "set-1",
      transactionId: "transaction-1",
      appliedRevisionIds: ["revision-1"],
    });
    const conflicted = operatorReducer(applied, {
      type: "candidateConflict",
      candidateSetId: "set-1",
      report: { conflicts: [{ kind: "target_deleted", operationId: "operation-1", elementId: "element-1", detail: {} }] },
    });

    expect(busy.candidateActions["set-1"]?.busy).toBe("apply");
    expect(applied.candidateActions["set-1"]?.applied?.transactionId).toBe("transaction-1");
    expect(conflicted.candidateActions["set-1"]?.conflict?.conflicts[0]?.elementId).toBe("element-1");
    expect(operatorReducer(conflicted, { type: "context", boardId: "board-2" }).candidateActions).toEqual({});
  });
});


it("forwards monitor cancellation to every task polling request", async () => {
  const controller = new AbortController();
  const seen: unknown[] = [];
  const api = createLifecycleApi(async (input, init) => {
    seen.push(init?.signal);
    const path = String(input);
    if (path.endsWith("/events")) return response({ events: [], nextAfterSequence: null });
    if (path.endsWith("/candidate-sets")) return response({ candidateSets: [] });
    if (path.endsWith("/orchestration-runs")) return response({ runs: [] });
    return response({ taskAttempt: taskAttempt() });
  });
  await api.getTask("board-1", "task-1", controller.signal);
  await api.listEvents("board-1", "task-1", undefined, controller.signal);
  await api.listCandidateSets("board-1", "task-1", controller.signal);
  await api.listOrchestrationRuns("board-1", "task-1", controller.signal);
  expect(seen).toEqual([controller.signal, controller.signal, controller.signal, controller.signal]);
});
