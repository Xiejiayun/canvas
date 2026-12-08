import assert from "node:assert/strict";
import test from "node:test";
import type { CanvasSummary } from "@societas/persistence-postgres";
import { canvasBoardScope, createCanvasCollectionHandler, withoutCanvasBoardQuery } from "../src/canvas-handler.js";

const canvasId = "7fd05d1a-615c-4d11-a96e-3b5a07584801";
const record: CanvasSummary = { tenantId: "tenant", projectId: "project", canvasId, title: "First canvas", intent: "First brief", createdBy: "owner", createdAt: "2026-09-14T00:00:00Z", updatedAt: "2026-09-14T00:00:00Z", prototypeCount: 1 };

test("Canvas collection returns every summary, preserves optional categoryCounts, and omits persistence ownership fields", async () => {
  const withCounts: CanvasSummary = { ...record, categoryCounts: { app: 1, web: 2, diagram: 0, poster: 1, scene: 0 } };
  const handler = createCanvasCollectionHandler({ async list() { return [withCounts, { ...record, canvasId: "legacy" }]; }, async create() { throw new Error("not called"); }, async delete() { throw new Error("not called"); } }, { projectId: "project", actorId: "owner", now: () => record.createdAt });
  const result = await handler({ method: "GET", path: "/api/projects/project/canvases" });
  assert.equal(result.statusCode, 200);
  const canvases = (result.body as { canvases: Array<Record<string, unknown>> }).canvases;
  assert.equal(canvases.length, 2);
  assert.equal(canvases[0]?.["tenantId"], undefined);
  assert.deepEqual(canvases[0]?.["categoryCounts"], { app: 1, web: 2, diagram: 0, poster: 1, scene: 0 });
  assert.equal(canvases[1]?.["categoryCounts"], undefined);
  assert.equal((await handler({ method: "GET", path: "/api/projects/other/canvases" })).statusCode, 404);
});

test("Canvas creation rejects legacy ids, malformed payloads, and conflicting retries", async () => {
  const handler = createCanvasCollectionHandler({ async list() { return []; }, async create(input) {
    if (input.title === "conflict") throw Object.assign(new Error("different payload"), { code: "idempotency_conflict" });
    return { canvas: { ...record, ...input }, replayed: input.title === "replay" };
  }, async delete() { throw new Error("not called"); } }, { projectId: "project", actorId: "owner", now: () => record.createdAt });
  const send = (body: unknown) => handler({ method: "POST", path: "/api/projects/project/canvases", body });
  assert.equal((await send({ canvasId, title: "First", intent: "Brief" })).statusCode, 201);
  assert.equal((await send({ canvasId, title: "replay", intent: "Brief" })).statusCode, 200);
  assert.equal((await send({ canvasId, title: "conflict", intent: "Brief" })).statusCode, 409);
  assert.equal((await send({ canvasId: "board-demo", title: "First", intent: "Brief" })).statusCode, 400);
  assert.equal((await send({ canvasId, title: " ", intent: "Brief" })).statusCode, 400);
  assert.equal((await send({ canvasId, title: "First", intent: "Brief", projectId: "other" })).statusCode, 400);
});

test("Canvas deletion scopes legacy and new ids, rejects payloads, and reports active generation", async () => {
  const deleted: string[] = [];
  const handler = createCanvasCollectionHandler({
    async list() { throw new Error("not called"); },
    async create() { throw new Error("not called"); },
    async delete(id) {
      if (id === "busy") throw Object.assign(new Error("active generation"), { code: "canvas_busy" });
      if (id === "missing") return false;
      deleted.push(id);
      return true;
    },
  }, { projectId: "project", actorId: "owner", now: () => record.createdAt });
  const send = (id: string, projectId = "project", body?: unknown) => handler({ method: "DELETE", path: `/api/projects/${projectId}/canvases/${encodeURIComponent(id)}`, ...(body === undefined ? {} : { body }) });
  assert.deepEqual(await send(canvasId), { statusCode: 200, body: { deleted: true, canvasId }, headers: { "cache-control": "no-store" } });
  assert.equal((await send("legacy:board/a")).statusCode, 200);
  assert.equal((await send(canvasId, "other")).statusCode, 404);
  assert.equal((await send("missing")).statusCode, 404);
  assert.equal((await send("busy")).statusCode, 409);
  assert.equal((await send(canvasId, "project", {})).statusCode, 400);
  assert.equal((await handler({ method: "GET", path: `/api/projects/project/canvases/${canvasId}` })).statusCode, 405);
  assert.equal((await handler({ method: "DELETE", path: "/api/projects/project/canvases/%invalid" })).statusCode, 400);
  assert.deepEqual(deleted, [canvasId, "legacy:board/a"]);
});

test("Board routing resolves query, board paths, and presence bodies without accepting conflicting scope", () => {
  assert.deepEqual(canvasBoardScope({ path: "/api/projects/project/workspace" }, "legacy"), { boardId: "legacy", explicit: false });
  assert.deepEqual(canvasBoardScope({ path: `/api/projects/project/workspace?boardId=${canvasId}` }, "legacy"), { boardId: canvasId, explicit: true });
  assert.deepEqual(canvasBoardScope({ path: `/api/boards/${canvasId}/agent-tasks` }, "legacy"), { boardId: canvasId, explicit: true });
  assert.deepEqual(canvasBoardScope({ path: "/api/projects/project/presence/sessions", body: { boardId: canvasId } }, "legacy"), { boardId: canvasId, explicit: true });
  assert.equal(canvasBoardScope({ path: "/api/projects/project/workspace?boardId=" }, "legacy"), undefined);
  assert.equal(canvasBoardScope({ path: `/api/projects/project/workspace?boardId=${canvasId}&boardId=${canvasId}` }, "legacy"), undefined);
  assert.equal(canvasBoardScope({ path: `/api/boards/${canvasId}/agent-tasks?boardId=other` }, "legacy"), undefined);
  assert.equal(canvasBoardScope({ path: `/api/projects/project/presence/sessions?boardId=${canvasId}`, body: { boardId: "other" } }, "legacy"), undefined);
  assert.deepEqual(withoutCanvasBoardQuery({ method: "GET", path: `/api/boards/${canvasId}/agent-tasks/task/events?boardId=${canvasId}&afterSequence=3` }), { method: "GET", path: `/api/boards/${canvasId}/agent-tasks/task/events?afterSequence=3` });
});
