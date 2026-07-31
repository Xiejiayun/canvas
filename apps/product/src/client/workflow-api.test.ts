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
