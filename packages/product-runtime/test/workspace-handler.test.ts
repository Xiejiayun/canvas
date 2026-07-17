import assert from "node:assert/strict";
import test from "node:test";

import type { BoardDocument } from "@societas/board-schema";
import type { BoardSnapshotRecord } from "@societas/persistence-ports";

import { createWorkspaceReadHandler, type WorkspaceReadPort } from "../src/index.js";

const board: BoardDocument = {
  id: "board-demo",
  projectId: "project-demo",
  schemaVersion: 1,
  boardRevision: 4,
  contextRevisionId: "context-demo",
  elements: {
    "prototype-1": {
      id: "prototype-1",
      type: "ui",
      schemaVersion: 1,
      elementRevision: 2,
      transform: { x: 120, y: 80, scaleX: 1, scaleY: 1, rotation: 0 },
      opacity: 1,
      visible: true,
      locked: false,
      createdBy: "human-demo",
      updatedBy: "human-demo",
      artifactId: "artifact-1",
      artifactRevisionId: "artifact-revision-2",
      width: 390,
      height: 844,
    },
    "shape-1": {
      id: "shape-1",
      type: "shape",
      schemaVersion: 1,
      elementRevision: 1,
      transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 },
      opacity: 1,
      visible: true,
      locked: false,
      createdBy: "human-demo",
      updatedBy: "human-demo",
      shape: "rectangle",
      width: 20,
      height: 20,
    },
  },
  orderByParent: { root: ["prototype-1", "shape-1"] },
  createdAt: "2026-07-17T00:00:00.000Z",
  updatedAt: "2026-07-17T00:05:00.000Z",
};

const snapshot: BoardSnapshotRecord = {
  snapshotId: "snapshot-4",
  boardId: board.id,
  boardSequence: board.boardRevision,
  document: board,
  contentHash: "hash-4",
  createdAt: board.updatedAt,
  verified: true,
};

function port(value: BoardSnapshotRecord | undefined): WorkspaceReadPort & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async getLatestBoardSnapshot(boardId) {
      calls.push(boardId);
      return value;
    },
  };
}

test("workspace handler rejects malformed and unavailable routes", async () => {
  const adapter = port(snapshot);
  const handler = createWorkspaceReadHandler(adapter, {
    projectId: "project-demo",
    boardId: "board-demo",
  });

  assert.deepEqual(await handler(undefined), {
    statusCode: 400,
    body: { rejection: { code: "invalid_workspace_request", message: "Workspace request is malformed." } },
  });
  assert.deepEqual(await handler({ method: "POST", path: "/api/projects/project-demo/generations" }), {
    statusCode: 501,
    body: {
      rejection: {
        code: "workspace_route_not_available",
        message: "This product workspace route is not available yet.",
      },
    },
  });
  assert.deepEqual(adapter.calls, []);
});

test("workspace handler hides unknown projects before persistence", async () => {
  const adapter = port(snapshot);
  const handler = createWorkspaceReadHandler(adapter, {
    projectId: "project-demo",
    boardId: "board-demo",
  });

  assert.equal((await handler({ method: "GET", path: "/api/projects/other/workspace" })).statusCode, 404);
  assert.deepEqual(adapter.calls, []);
});

test("workspace handler returns a closed workspace projection", async () => {
  const adapter = port(snapshot);
  const handler = createWorkspaceReadHandler(adapter, {
    projectId: "project-demo",
    boardId: "board-demo",
  });

  const response = await handler({ method: "GET", path: "/api/projects/project-demo/workspace" });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(adapter.calls, ["board-demo"]);
  assert.deepEqual(response.body, {
    schemaVersion: 1,
    projectId: "project-demo",
    boardId: "board-demo",
    board,
    prototypes: [
      {
        elementId: "prototype-1",
        kind: "ui",
        artifactId: "artifact-1",
        artifactRevisionId: "artifact-revision-2",
        width: 390,
        height: 844,
        transform: board.elements["prototype-1"]!.transform,
        opacity: 1,
        visible: true,
        locked: false,
      },
    ],
    generations: [],
    conversation: [],
  });
});

test("workspace handler rejects missing or cross-project snapshots", async () => {
  const missing = port(undefined);
  const missingHandler = createWorkspaceReadHandler(missing, {
    projectId: "project-demo",
    boardId: "board-demo",
  });
  assert.equal((await missingHandler({ method: "GET", path: "/api/projects/project-demo/workspace" })).statusCode, 404);

  const crossProject = port({ ...snapshot, document: { ...board, projectId: "other-project" } });
  const crossProjectHandler = createWorkspaceReadHandler(crossProject, {
    projectId: "project-demo",
    boardId: "board-demo",
  });
  assert.equal((await crossProjectHandler({ method: "GET", path: "/api/projects/project-demo/workspace" })).statusCode, 404);
});
