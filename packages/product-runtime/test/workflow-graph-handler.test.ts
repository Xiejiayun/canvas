import assert from "node:assert/strict";
import { test } from "node:test";

import type { WorkflowGraphDocument } from "@societas/workflow-graph";

import {
  createWorkflowGraphHandler,
  type WorkflowGraphSaveRequest,
  type WorkflowGraphProductPort,
} from "../src/index.js";

function conflict(): Error & { code: string } {
  const error = new Error("head changed") as Error & { code: string };
  error.name = "WorkflowGraphStoreError";
  error.code = "conflicting_record";
  return error;
}

const NOW = "2026-07-31T13:00:00.000Z";

class MemoryGraphPort implements WorkflowGraphProductPort {
  readonly revisions = new Map<string, WorkflowGraphDocument>();

  key(projectId: string, graphId: string, version: number): string {
    return `${projectId}\u0000${graphId}\u0000${version}`;
  }

  async getCurrentGraph(projectId: string, graphId: string): Promise<WorkflowGraphDocument | undefined> {
    return [...this.revisions.values()]
      .filter((graph) => graph.projectId === projectId && graph.graphId === graphId)
      .sort((left, right) => right.version - left.version)
      .map((graph) => structuredClone(graph))[0];
  }

  async getGraphRevision(
    projectId: string,
    graphId: string,
    version: number,
  ): Promise<WorkflowGraphDocument | undefined> {
    return structuredClone(this.revisions.get(this.key(projectId, graphId, version)));
  }

  async listCurrentBoardGraphs(projectId: string, boardId: string): Promise<WorkflowGraphDocument[]> {
    const ids = new Set(
      [...this.revisions.values()]
        .filter((graph) => graph.projectId === projectId && graph.boardId === boardId)
        .map((graph) => graph.graphId),
    );
    return Promise.all([...ids].sort().map(async (graphId) => (await this.getCurrentGraph(projectId, graphId))!));
  }

  async saveGraph(input: WorkflowGraphSaveRequest): Promise<WorkflowGraphDocument> {
    const current = await this.getCurrentGraph(input.document.projectId, input.document.graphId);
    if ((current?.version ?? 0) !== input.expectedVersion) {
      throw conflict();
    }
    this.revisions.set(
      this.key(input.document.projectId, input.document.graphId, input.document.version),
      structuredClone(input.document),
    );
    return structuredClone(input.document);
  }
}

function inputBlock(blockId = "input") {
  return {
    blockId,
    kind: "input" as const,
    label: "Brief",
    position: { x: 80, y: 80 },
    config: { text: "Build a dashboard" },
  };
}

function handler(port: MemoryGraphPort, authorized = true) {
  let time = Date.parse(NOW);
  return createWorkflowGraphHandler(port, {
    projectId: "project-1",
    boardId: "board-1",
    actorId: "human-1",
    authorizeProject: () => authorized,
  }, {
    now: () => new Date(time += 1_000).toISOString(),
  });
}

test("creates a server-owned graph and replays the same semantic request", async () => {
  const port = new MemoryGraphPort();
  const handle = handler(port);
  const body = { blocks: [inputBlock()], edges: [], idempotencyKey: "create-1" };
  const first = await handle({ method: "POST", path: "/api/projects/project-1/workflows", body });
  const replay = await handle({ method: "POST", path: "/api/projects/project-1/workflows", body });

  assert.equal(first.statusCode, 201);
  assert.equal(replay.statusCode, 200);
  const graph = (first.body as { graph: WorkflowGraphDocument }).graph;
  assert.match(graph.graphId, /^workflow:[a-f0-9]{24}$/u);
  assert.equal(graph.projectId, "project-1");
  assert.equal(graph.boardId, "board-1");
  assert.equal(graph.createdBy, "human-1");
  assert.equal(graph.createdAt, graph.updatedAt);
  assert.deepEqual((replay.body as { graph: WorkflowGraphDocument }).graph, graph);
  assert.equal(port.revisions.size, 1);

  const list = await handle({ method: "GET", path: "/api/projects/project-1/workflows" });
  const read = await handle({
    method: "GET",
    path: `/api/projects/project-1/workflows/${encodeURIComponent(graph.graphId)}`,
  });
  assert.deepEqual((list.body as { graphs: WorkflowGraphDocument[] }).graphs, [graph]);
  assert.deepEqual((read.body as { graph: WorkflowGraphDocument }).graph, graph);
});

test("advances by expectedVersion and makes an exact save retry write-free", async () => {
  const port = new MemoryGraphPort();
  const handle = handler(port);
  const created = await handle({
    method: "POST",
    path: "/api/projects/project-1/workflows",
    body: { blocks: [inputBlock()], edges: [], idempotencyKey: "create-1" },
  });
  const graph = (created.body as { graph: WorkflowGraphDocument }).graph;
  const path = `/api/projects/project-1/workflows/${encodeURIComponent(graph.graphId)}/save`;
  const body = {
    expectedVersion: 1,
    blocks: [{ ...inputBlock(), label: "Updated brief" }],
    edges: [],
    idempotencyKey: "save-1",
  };
  const saved = await handle({ method: "POST", path, body });
  const replay = await handle({ method: "POST", path, body });

  assert.equal(saved.statusCode, 200);
  assert.equal(replay.statusCode, 200);
  assert.equal((saved.body as { graph: WorkflowGraphDocument }).graph.version, 2);
  assert.deepEqual(replay.body, saved.body);
  assert.equal(port.revisions.size, 2);

  const stale = await handle({
    method: "POST",
    path,
    body: { ...body, blocks: [{ ...inputBlock(), label: "Conflicting brief" }] },
  });
  assert.equal(stale.statusCode, 409);
  assert.equal((stale.body as { rejection: { code: string } }).rejection.code, "workflow_save_conflict");
});

test("rejects invalid graph semantics before persistence", async () => {
  const port = new MemoryGraphPort();
  const handle = handler(port);
  const promptA = {
    blockId: "a",
    kind: "prompt",
    label: "A",
    position: { x: 0, y: 0 },
    config: { template: "A" },
  } as const;
  const promptB = { ...promptA, blockId: "b", label: "B", position: { x: 200, y: 0 } };
  const response = await handle({
    method: "POST",
    path: "/api/projects/project-1/workflows",
    body: {
      blocks: [promptA, promptB],
      edges: [
        { edgeId: "e1", sourceBlockId: "a", sourcePortId: "prompt", targetBlockId: "b", targetPortId: "context" },
        { edgeId: "e2", sourceBlockId: "b", sourcePortId: "prompt", targetBlockId: "a", targetPortId: "context" },
      ],
      idempotencyKey: "cycle-1",
    },
  });

  assert.equal(response.statusCode, 400);
  assert.equal((response.body as { rejection: { code: string } }).rejection.code, "invalid_workflow_graph");
  assert.equal(port.revisions.size, 0);
});

test("fails closed for malformed, unauthorized, and cross-Project requests", async () => {
  const port = new MemoryGraphPort();
  const authorized = handler(port);
  const denied = handler(port, false);
  assert.equal((await authorized({ method: "POST", path: "/api/projects/project-1/workflows", body: {} })).statusCode, 400);
  assert.equal((await authorized({ method: "GET", path: "/api/projects/project-2/workflows" })).statusCode, 404);
  assert.equal((await denied({ method: "GET", path: "/api/projects/project-1/workflows" })).statusCode, 404);
  assert.equal((await authorized({ method: "GET", path: "/api/projects/project-1/workflows?x=1" })).statusCode, 400);
  assert.equal((await authorized({ method: "GET", path: "/api/projects/project-1/workflows/%2F" })).statusCode, 404);
  assert.equal((await authorized({
    method: "POST",
    path: "/api/projects/project-1/workflows",
    body: { blocks: Array.from({ length: 257 }, () => inputBlock()), edges: [], idempotencyKey: "too-large" },
  })).statusCode, 400);
});
