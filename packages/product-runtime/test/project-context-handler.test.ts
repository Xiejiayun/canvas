import assert from "node:assert/strict";
import { test } from "node:test";

import type { ProjectContextRevision } from "@societas/project-context";
import type { ProjectContextSaveInput, ProjectContextSaveResult } from "@societas/persistence-postgres";

import { createProjectContextHandler } from "../src/index.js";

const NOW = "2026-07-31T15:00:00.000Z";

function context(overrides: Partial<ProjectContextRevision> = {}): ProjectContextRevision {
  return {
    id: "context-1",
    projectId: "project-1",
    revisionNumber: 1,
    projectGoals: ["Build clearly"],
    targetAudiences: ["Product teams"],
    brandVoice: ["Direct"],
    semanticRationale: [],
    accessibilityPolicy: {
      minimumContrastRatio: 4.5,
      requireKeyboardNavigation: true,
      respectReducedMotion: true,
      minimumTargetSizePx: 44,
      requireAltText: true,
    },
    forbiddenPatterns: ["Dark patterns"],
    createdBy: "human-1",
    createdAt: NOW,
    ...overrides,
  };
}

function saveBody() {
  return {
    expectedRevisionNumber: 1,
    expectedBoardRevision: 3,
    idempotencyKey: "save-context-2",
    projectGoals: ["Build clearly", "Preserve evidence"],
    targetAudiences: ["Product teams"],
    brandVoice: ["Direct"],
    semanticRationale: [{ id: "decision-1", topic: "Hierarchy", rationale: "Make lineage visible", sourceRefs: ["brief-1"] }],
    accessibilityPolicy: {
      minimumContrastRatio: 4.5,
      requireKeyboardNavigation: true,
      respectReducedMotion: true,
      minimumTargetSizePx: 44,
      requireAltText: true,
    },
    forbiddenPatterns: ["Dark patterns"],
  };
}

function accepted(input: ProjectContextSaveInput): ProjectContextSaveResult {
  const revision = structuredClone(input.projectContext.revision);
  return {
    status: "saved",
    revision,
    board: {
      status: "accepted",
      transaction: {
        transactionId: "transaction-1",
        boardId: "board-1",
        actor: { actorId: "human-1", actorType: "human" },
        source: "human",
        idempotencyKey: "project-context-board:save-context-2",
        preconditions: [{ entityType: "board", entityId: "board-1", expectedRevision: 3 }],
        operations: [{
          operationId: `set-board-context:${revision.id}`,
          schemaVersion: 1,
          type: "setBoardContext",
          contextRevisionId: revision.id,
        }],
        beforeBoardRevision: 3,
        afterBoardRevision: 4,
        createdArtifactRevisionIds: [],
        acceptedAt: NOW,
        boardSequence: 4,
      },
    },
  };
}

function fixture() {
  const saves: ProjectContextSaveInput[] = [];
  const ids = ["context-2", "transaction-1", "snapshot-1", "event-1"];
  const handler = createProjectContextHandler({
    getCurrent: async (projectId) => projectId === "project-1" ? context() : undefined,
  }, {
    async save(input) {
      saves.push(structuredClone(input));
      return accepted(input);
    },
  }, {
    tenantId: "tenant-1",
    projectId: "project-1",
    boardId: "board-1",
    actorId: "human-1",
    authorizeProject: (projectId) => projectId === "project-1",
    now: () => NOW,
    newId: () => ids.shift()!,
  });
  return { handler, saves };
}

test("reads current Project memory and saves one server-owned successor bound to the Board", async () => {
  const { handler, saves } = fixture();
  const read = await handler({ method: "GET", path: "/api/projects/project-1/context" });
  const saved = await handler({ method: "POST", path: "/api/projects/project-1/context", body: saveBody() });

  assert.deepEqual(read, { statusCode: 200, body: { context: context() } });
  assert.equal(saved.statusCode, 200);
  assert.equal((saved.body as { context: ProjectContextRevision }).context.id, "context-2");
  assert.equal(saves[0]?.projectContext.revision.parentRevisionId, "context-1");
  assert.equal(saves[0]?.projectContext.revision.createdBy, "human-1");
  assert.equal(saves[0]?.board.expectedBoardRevision, 3);
  assert.equal(saves[0]?.board.context.transactionId, "transaction-1");
});

test("fails closed for stale, unauthorized, malformed, and unsupported requests", async () => {
  const { handler, saves } = fixture();
  assert.equal((await handler({ method: "GET", path: "/api/projects/other/context" })).statusCode, 404);
  assert.equal((await handler({ method: "DELETE", path: "/api/projects/project-1/context" })).statusCode, 405);
  assert.equal((await handler({ method: "POST", path: "/api/projects/project-1/context", body: { ...saveBody(), expectedRevisionNumber: 8 } })).statusCode, 409);
  assert.equal((await handler({ method: "POST", path: "/api/projects/project-1/context", body: { ...saveBody(), extra: true } })).statusCode, 400);
  assert.equal((await handler({ method: "POST", path: "/api/projects/project-1/context", body: { ...saveBody(), projectGoals: [""] } })).statusCode, 400);
  assert.equal(saves.length, 0);
});

test("accepts capability transport metadata without widening the context body contract", async () => {
  const { handler } = fixture();
  const transport = { path: "/api/projects/project-1/context", artifactCapabilities: { protocolVersion: 1 } };
  assert.equal((await handler({ ...transport, method: "GET" })).statusCode, 200);
  assert.equal((await handler({ ...transport, method: "POST", body: saveBody() })).statusCode, 200);
  assert.equal((await handler({ ...transport, method: "POST", body: { ...saveBody(), artifactCapabilities: {} } })).statusCode, 400);
});

test("propagates unknown persistence failures", async () => {
  const failure = new Error("database unavailable");
  const handler = createProjectContextHandler({ getCurrent: async () => context() }, {
    save: async () => { throw failure; },
  }, {
    tenantId: "tenant-1", projectId: "project-1", boardId: "board-1", actorId: "human-1",
    authorizeProject: () => true, now: () => NOW, newId: () => "id-1",
  });
  await assert.rejects(handler({ method: "POST", path: "/api/projects/project-1/context", body: saveBody() }), failure);
});
