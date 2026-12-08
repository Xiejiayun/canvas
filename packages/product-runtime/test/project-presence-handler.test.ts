import assert from "node:assert/strict";
import test from "node:test";

import {
  createProjectPresenceHandler,
  ProjectPresenceCoordinator,
} from "../src/project-presence-handler.js";
import type { ProductRequestIdentity } from "../src/google-auth-store.js";
import type { ProjectAccess } from "../src/project-access.js";

const owner: ProductRequestIdentity = {
  actorId: "actor-owner",
  email: "owner@example.test",
  displayName: "Owner One",
  authMethod: "google",
};
const viewer: ProductRequestIdentity = {
  actorId: "actor-viewer",
  email: "viewer@example.test",
  displayName: "Viewer Two",
  authMethod: "google",
};

function access(identity: ProductRequestIdentity, role: ProjectAccess["role"]): ProjectAccess {
  const edit = role === "owner" || role === "editor";
  return {
    projectId: "project-1",
    actor: { actorId: identity.actorId, email: identity.email, displayName: identity.displayName },
    role,
    capabilities: { read: true, edit, comment: edit || role === "commenter", manageMembers: role === "owner" },
  };
}

function update(sessionId: string, sequence: number, overrides: Record<string, unknown> = {}) {
  return {
    method: "POST",
    path: "/api/projects/project-1/presence/sessions",
    body: {
      boardId: "board-1",
      sessionId,
      sequence,
      activity: "active",
      cursor: { x: 120, y: 80 },
      selection: { prototypeId: "prototype-1", nodeIds: ["node-1"] },
      viewport: { x: 10, y: 20, zoom: 0.8 },
      ...overrides,
    },
  };
}

test("Project presence accepts every member role and projects no email or private Agent detail", async () => {
  let now = Date.parse("2026-08-02T01:00:00.000Z");
  const coordinator = new ProjectPresenceCoordinator({ now: () => now });
  const handler = createProjectPresenceHandler(coordinator, { projectId: "project-1", boardId: "board-1" });

  assert.equal((await handler(update("session-owner", 1), owner, access(owner, "owner"))).statusCode, 200);
  now += 1_000;
  assert.equal((await handler(update("session-viewer", 1, { cursor: null }), viewer, access(viewer, "viewer"))).statusCode, 200);

  const response = await handler({ method: "GET", path: "/api/projects/project-1/presence?boardId=board-1" }, viewer, access(viewer, "viewer"));
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body, {
    presence: {
      revision: 2,
      selfActorId: "actor-viewer",
      members: [
        {
          actorId: "actor-viewer",
          displayName: "Viewer Two",
          role: "viewer",
          activity: "active",
          selection: { prototypeId: "prototype-1", nodeIds: ["node-1"] },
          viewport: { x: 10, y: 20, zoom: 0.8 },
          updatedAt: "2026-08-02T01:00:01.000Z",
          sessionCount: 1,
        },
        {
          actorId: "actor-owner",
          displayName: "Owner One",
          role: "owner",
          activity: "active",
          cursor: { x: 120, y: 80 },
          selection: { prototypeId: "prototype-1", nodeIds: ["node-1"] },
          viewport: { x: 10, y: 20, zoom: 0.8 },
          updatedAt: "2026-08-02T01:00:00.000Z",
          sessionCount: 1,
        },
      ],
    },
  });
  assert.equal(JSON.stringify(response.body).includes("@example.test"), false);
});

test("Project presence rejects malformed, cross-board, and cross-actor session writes", async () => {
  const coordinator = new ProjectPresenceCoordinator();
  const handler = createProjectPresenceHandler(coordinator, { projectId: "project-1", boardId: "board-1" });
  assert.equal((await handler(update("shared", 1), owner, access(owner, "owner"))).statusCode, 200);
  assert.equal((await handler(update("shared", 2), viewer, access(viewer, "viewer"))).statusCode, 409);
  assert.equal((await handler(update("wrong-board", 1, { boardId: "board-2" }), owner, access(owner, "owner"))).statusCode, 404);
  assert.equal((await handler(update("bad", 1, { cursor: { x: Number.NaN, y: 1 } }), owner, access(owner, "owner"))).statusCode, 400);
  assert.equal((await handler(update("extra", 1, { prompt: "must remain private" }), owner, access(owner, "owner"))).statusCode, 400);
  const malformedSession = await handler({ method: "POST", path: "/api/projects/project-1/presence/sessions/%E0%A4%A/leave", body: { sequence: 2 } }, owner, access(owner, "owner"));
  assert.deepEqual(malformedSession, {
    statusCode: 400,
    body: { rejection: { code: "invalid_request", message: "must be valid URL encoding", detail: { path: "$.path.sessionId" } } },
    headers: { "cache-control": "no-store" },
  });
});

test("Project presence ignores stale sequence updates and combines a member's tabs", async () => {
  const coordinator = new ProjectPresenceCoordinator();
  const handler = createProjectPresenceHandler(coordinator, { projectId: "project-1", boardId: "board-1" });
  await handler(update("tab-a", 3, { activity: "idle" }), owner, access(owner, "owner"));
  const stale = await handler(update("tab-a", 2), owner, access(owner, "owner"));
  assert.deepEqual(stale.body, { presence: { accepted: false, revision: 1 } });
  await handler(update("tab-b", 1, { cursor: { x: 9, y: 7 } }), owner, access(owner, "owner"));
  const snapshot = coordinator.snapshot("project-1", "board-1", owner.actorId);
  assert.equal(snapshot.members.length, 1);
  assert.equal(snapshot.members[0]?.sessionCount, 2);
  assert.equal(snapshot.members[0]?.activity, "active");
  assert.deepEqual(snapshot.members[0]?.cursor, { x: 9, y: 7 });
});

test("Project presence long poll wakes on a semantic update", async () => {
  const coordinator = new ProjectPresenceCoordinator();
  const handler = createProjectPresenceHandler(coordinator, { projectId: "project-1", boardId: "board-1" });
  const waiting = handler({ method: "GET", path: "/api/projects/project-1/presence?boardId=board-1&after=0&waitMs=500" }, owner, access(owner, "owner"));
  await new Promise((resolve) => setTimeout(resolve, 10));
  await handler(update("session-1", 1), viewer, access(viewer, "viewer"));
  const response = await waiting;
  assert.equal(response.statusCode, 200);
  assert.equal((response.body as { presence: { revision: number } }).presence.revision, 1);
});

test("Project presence expires abandoned sessions and leave is source-preserving idempotent", async () => {
  let now = 1_000;
  const coordinator = new ProjectPresenceCoordinator({ now: () => now, ttlMs: 30_000 });
  const handler = createProjectPresenceHandler(coordinator, { projectId: "project-1", boardId: "board-1" });
  await handler(update("session-1", 1), owner, access(owner, "owner"));
  const leave = { method: "POST", path: "/api/projects/project-1/presence/sessions/session-1/leave", body: { sequence: 2 } };
  assert.deepEqual((await handler(leave, owner, access(owner, "owner"))).body, { presence: { left: true, revision: 2 } });
  assert.deepEqual((await handler(leave, owner, access(owner, "owner"))).body, { presence: { left: false, revision: 2 } });

  await handler(update("abandoned", 1), viewer, access(viewer, "viewer"));
  now += 30_001;
  const snapshot = coordinator.snapshot("project-1", "board-1", owner.actorId);
  assert.equal(snapshot.members.length, 0);
  assert.equal(snapshot.revision, 4);
});

test("Project presence decodes project:<uuid> paths for both encoded %3A and raw colon forms", async () => {
  const projectId = "project:11111111-2222-3333-4444-555555555555";
  const boardId = "board:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  const coordinator = new ProjectPresenceCoordinator();
  const handler = createProjectPresenceHandler(coordinator, { projectId, boardId });
  const personalAccess: ProjectAccess = { ...access(owner, "owner"), projectId };

  for (const segment of [encodeURIComponent(projectId), projectId]) {
    const upserted = await handler({
      method: "POST",
      path: `/api/projects/${segment}/presence/sessions`,
      body: {
        boardId,
        sessionId: `session-${segment}`,
        sequence: 1,
        activity: "active",
        cursor: { x: 42, y: 24 },
        selection: { prototypeId: "proto-1", nodeIds: ["n1"] },
        viewport: { x: 0, y: 0, zoom: 1 },
      },
    }, owner, personalAccess);
    assert.equal(upserted.statusCode, 200);

    const listed = await handler({
      method: "GET",
      path: `/api/projects/${segment}/presence?boardId=${encodeURIComponent(boardId)}`,
    }, owner, personalAccess);
    assert.equal(listed.statusCode, 200);
    assert.equal((listed.body as { presence: { members: unknown[] } }).presence.members.length, 1);

    const left = await handler({
      method: "POST",
      path: `/api/projects/${segment}/presence/sessions/${encodeURIComponent(`session-${segment}`)}/leave`,
      body: { sequence: 2 },
    }, owner, personalAccess);
    assert.equal(left.statusCode, 200);
    assert.equal((left.body as { presence: { left: boolean } }).presence.left, true);
  }
});

test("Project presence scopes revisions and listeners per board and cleans up on AbortSignal", async () => {
  const coordinator = new ProjectPresenceCoordinator();
  const boardOneHandler = createProjectPresenceHandler(coordinator, { projectId: "project-1", boardId: "board-1" });
  const boardTwoHandler = createProjectPresenceHandler(coordinator, { projectId: "project-1", boardId: "board-2" });

  let boardOneSettled = false;
  const controller = new AbortController();
  const waitingBoardOne = boardOneHandler(
    { method: "GET", path: "/api/projects/project-1/presence?boardId=board-1&after=0&waitMs=5000" },
    owner,
    access(owner, "owner"),
    controller.signal,
  ).then((response) => {
    boardOneSettled = true;
    return response;
  });

  await new Promise((resolve) => setTimeout(resolve, 15));
  const boardTwoUpdate = await boardTwoHandler(
    update("session-b2", 1, { boardId: "board-2" }),
    viewer,
    access(viewer, "viewer"),
  );
  assert.equal(boardTwoUpdate.statusCode, 200);
  assert.equal((boardTwoUpdate.body as { presence: { revision: number } }).presence.revision, 1);

  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(boardOneSettled, false, "updates on board-2 must not wake listeners on board-1");

  controller.abort();
  const abortedResponse = await waitingBoardOne;
  assert.equal(abortedResponse.statusCode, 200);
  assert.equal((abortedResponse.body as { presence: { revision: number } }).presence.revision, 0);
});
