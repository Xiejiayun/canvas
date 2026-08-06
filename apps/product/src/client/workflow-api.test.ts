import { describe, expect, it } from "vitest";
import {
  createWorkflowRunEvent,
  initialWorkflowRunSnapshot,
  type WorkflowGraphDocument,
  type WorkflowRun,
} from "@societas/workflow-graph";

import { createWorkflowApi, WorkflowApiError } from "./workflow-api";

const NOW = "2026-07-31T12:00:00.000Z";

function graph(): WorkflowGraphDocument {
  return {
    graphId: "graph-1",
    projectId: "project-1",
    boardId: "board-1",
    version: 1,
    blocks: [{
      blockId: "input-1",
      kind: "input",
      label: "Brief",
      position: { x: 80, y: 100 },
      config: { text: "Build a dashboard" },
    }],
    edges: [],
    createdBy: "human-1",
    updatedBy: "human-1",
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function run() {
  const value: WorkflowRun = {
    runId: "run-1",
    projectId: "project-1",
    graphId: "graph-1",
    graphVersion: 1,
    policy: { maxParallelism: 4, maxAttemptsPerBlock: 2 },
    createdBy: "human-1",
    createdAt: NOW,
  };
  return initialWorkflowRunSnapshot(value, graph());
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("workflow API client", () => {
  it("maps graph and Run operations to the durable product routes", async () => {
    const calls: Array<{ path: string; init?: RequestInit }> = [];
    const document = graph();
    const snapshot = run();
    const event = createWorkflowRunEvent("run-1", 1, {
      type: "run_started",
      eventId: "event-1",
      observedAt: "2026-07-31T12:00:01.000Z",
    });
    const api = createWorkflowApi(async (input, init) => {
      const path = String(input);
      calls.push({ path, init });
      if (path.endsWith("/workflows") && init === undefined) {
        return json({ schemaVersion: 1, projectId: "project-1", boardId: "board-1", graphs: [document] });
      }
      if (path.includes("/events")) {
        return json({ schemaVersion: 1, projectId: "project-1", runId: "run-1", events: [event] });
      }
      if (path.includes("workflow-runs") || path.endsWith("/runs")) {
        return json({ schemaVersion: 1, snapshot });
      }
      return json({ schemaVersion: 1, graph: document });
    });

    expect(await api.listGraphs("project-1")).toEqual([document]);
    await api.createGraph("project-1", { blocks: document.blocks, edges: [], idempotencyKey: "create-1" });
    await api.saveGraph("project-1", document, "save-1");
    await api.startRun("project-1", "graph-1", "run-1");
    await api.getRun("project-1", "run-1");
    expect(await api.listRunEvents("project-1", "run-1", 3)).toEqual([event]);
    await api.cancelRun("project-1", "run-1", "cancel-1");
    await api.retryRun("project-1", "run-1", "retry-1");

    expect(calls.map((call) => [call.init?.method ?? "GET", call.path])).toEqual([
      ["GET", "/api/projects/project-1/workflows"],
      ["POST", "/api/projects/project-1/workflows"],
      ["POST", "/api/projects/project-1/workflows/graph-1/save"],
      ["POST", "/api/projects/project-1/workflows/graph-1/runs"],
      ["GET", "/api/projects/project-1/workflow-runs/run-1"],
      ["GET", "/api/projects/project-1/workflow-runs/run-1/events?afterSequence=3"],
      ["POST", "/api/projects/project-1/workflow-runs/run-1/cancel"],
      ["POST", "/api/projects/project-1/workflow-runs/run-1/retry"],
    ]);
  });

  it("maps and validates recurring schedule operations", async () => {
    const calls: Array<{ path: string; method: string }> = [];
    const schedule = {
      projectId: "project-1",
      scheduleId: "schedule-1",
      graphId: "graph-1",
      name: "Daily monitor",
      cadence: { kind: "daily" as const, timeOfDay: "09:00", timeZone: "UTC" },
      policy: { maxParallelism: 4, maxAttemptsPerBlock: 2 },
      status: "active" as const,
      nextRunAt: "2026-08-01T09:00:00.000Z",
      createdBy: "human-1",
      createdAt: NOW,
      updatedBy: "human-1",
      updatedAt: NOW,
    };
    const trigger = {
      projectId: "project-1",
      scheduleId: "schedule-1",
      triggerId: "trigger-1",
      scheduledFor: "2026-08-01T09:00:00.000Z",
      triggeredAt: "2026-08-01T09:00:01.000Z",
      status: "run_created",
      graphVersion: 1,
      runId: "run-1",
    };
    const api = createWorkflowApi(async (input, init) => {
      const path = String(input);
      calls.push({ path, method: init?.method ?? "GET" });
      if (path.endsWith("/triggers")) return json({ schemaVersion: 1, schedule, triggers: [trigger] });
      if (path.endsWith("/workflow-schedules?graphId=graph-1")) return json({ schemaVersion: 1, schedules: [schedule] });
      return json({ schemaVersion: 1, schedule });
    });

    expect(await api.listSchedules("project-1", "graph-1")).toEqual([schedule]);
    expect((await api.getSchedule("project-1", "schedule-1")).scheduleId).toBe("schedule-1");
    await api.createSchedule("project-1", "graph-1", {
      name: "Daily monitor",
      cadence: { kind: "daily", timeOfDay: "09:00", timeZone: "UTC" },
      idempotencyKey: "schedule-create-1",
    });
    await api.pauseSchedule("project-1", "schedule-1");
    await api.resumeSchedule("project-1", "schedule-1");
    expect((await api.listScheduleTriggers("project-1", "schedule-1")).triggers[0]).toEqual(trigger);
    expect(calls).toEqual([
      { method: "GET", path: "/api/projects/project-1/workflow-schedules?graphId=graph-1" },
      { method: "GET", path: "/api/projects/project-1/workflow-schedules/schedule-1" },
      { method: "POST", path: "/api/projects/project-1/workflows/graph-1/schedules" },
      { method: "POST", path: "/api/projects/project-1/workflow-schedules/schedule-1/pause" },
      { method: "POST", path: "/api/projects/project-1/workflow-schedules/schedule-1/resume" },
      { method: "GET", path: "/api/projects/project-1/workflow-schedules/schedule-1/triggers" },
    ]);
  });

  it("decodes model routes, immutable branch lineage, comparison, and decisions", async () => {
    const branchRun: WorkflowRun = {
      ...run().run,
      runId: "run-branch",
      branch: {
        branchId: "branch-1",
        baseRunId: "run-1",
        rootBlockId: "input-1",
        rerunMode: "local",
        reusedBlocks: [],
        modelRoute: { providerId: "provider-2", modelId: "model-2", displayName: "Model Two" },
      },
    };
    const branch = initialWorkflowRunSnapshot(branchRun, graph());
    const decision = {
      decisionId: "decision-1",
      projectId: "project-1",
      branchId: "branch-1",
      runId: "run-branch",
      decision: "promoted" as const,
      decidedBy: "human-1",
      decidedAt: NOW,
    };
    const api = createWorkflowApi(async (input) => {
      const path = String(input);
      if (path.endsWith("/workflow-models")) return json({
        schemaVersion: 2,
        projectId: "project-1",
        models: [branchRun.branch!.modelRoute],
        capabilities: { imageGeneration: { enabled: true, modelId: "image-model-1" } },
      });
      if (path.endsWith("/research-sources?limit=100")) return json({
        sources: [{
          source: {
            id: "source-1",
            kind: "file",
            title: "Market brief",
            currentRevisionId: "revision-1",
          },
          revision: { id: "revision-1", sourceId: "source-1", kind: "file" },
        }],
      });
      if (path.endsWith("/compare")) return json({
        schemaVersion: 1,
        branchId: "branch-1",
        baseRunId: "run-1",
        branchRunId: "run-branch",
        rootBlockId: "input-1",
        rerunMode: "local",
        modelRoute: branchRun.branch!.modelRoute,
        decision,
        blocks: [{ blockId: "input-1", outcome: "changed", baseOutputs: [], branchOutputs: [] }],
      });
      if (path.endsWith("/branches")) return json({
        schemaVersion: 1,
        projectId: "project-1",
        baseRunId: "run-1",
        branches: [branch],
      });
      if (path.endsWith("/promote")) return json({ schemaVersion: 1, decision });
      return json({ schemaVersion: 1, snapshot: branch });
    });

    expect(await api.listModels("project-1")).toEqual({
      models: [branchRun.branch!.modelRoute],
      capabilities: { imageGeneration: { enabled: true, modelId: "image-model-1" } },
    });
    expect(await api.listResearchSources("project-1")).toEqual([{
      sourceId: "source-1",
      revisionId: "revision-1",
      kind: "file",
      title: "Market brief",
    }]);
    expect((await api.listBranchRuns("project-1", "run-1"))[0]?.run.runId).toBe("run-branch");
    expect((await api.rerun("project-1", "run-1", {
      idempotencyKey: "branch-1",
      rootBlockId: "input-1",
      rerunMode: "local",
      modelId: "model-2",
    })).run.branch).toEqual(branchRun.branch);
    expect((await api.compareRun("project-1", "run-branch")).blocks[0]?.outcome).toBe("changed");
    expect((await api.decideBranch("project-1", "run-branch", "promote", "decision-1")).decision).toBe("promoted");
  });

  it("uploads bounded image bytes and decodes the protected durable asset URL", async () => {
    let requestBody: Record<string, unknown> | undefined;
    const api = createWorkflowApi(async (_input, init) => {
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return json({
        schemaVersion: 1,
        artifactId: "image-1",
        revisionId: "image-revision-1",
        revisionNumber: 1,
        contentUrl: "/api/projects/project-1/image-assets/image-revision-1/content",
        mediaType: "image/png",
        width: 1,
        height: 1,
        sizeBytes: 4,
        contentHash: `sha256:${"a".repeat(64)}`,
        recipe: { kind: "image", schemaVersion: 1, sourceBlobId: `sha256:${"a".repeat(64)}`, steps: [] },
        provenance: { schemaVersion: 1, source: "upload" },
        createdAt: NOW,
      });
    });
    const uploaded = await api.uploadImage("project-1", {
      name: "pixel.png",
      type: "image/png",
      arrayBuffer: async () => Uint8Array.of(137, 80, 78, 71).buffer,
    }, "upload-1");
    expect(uploaded.revisionId).toBe("image-revision-1");
    expect(requestBody).toEqual({
      idempotencyKey: "upload-1",
      fileName: "pixel.png",
      mediaType: "image/png",
      bytesBase64: "iVBORw==",
    });
  });

  it("preserves actionable server rejection codes and fails closed on malformed graphs", async () => {
    const rejected = createWorkflowApi(async () => json({
      rejection: { code: "workflow_save_conflict", message: "Workflow changed." },
    }, 409));
    await expect(rejected.listGraphs("project-1")).rejects.toEqual(
      new WorkflowApiError("workflow_save_conflict", "Workflow changed.", 409),
    );

    const malformed = createWorkflowApi(async () => json({
      schemaVersion: 1,
      projectId: "project-1",
      boardId: "board-1",
      graphs: [{ ...graph(), unexpected: true }],
    }));
    await expect(malformed.listGraphs("project-1")).rejects.toThrow(/unexpected/u);
  });
});
