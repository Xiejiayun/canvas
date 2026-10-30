import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";
import type { BoardDocument, BoardElement } from "@societas/board-schema";
import type { PlacementMutationResult } from "@societas/editable-artifact-contracts";
import { createPgSqlClient, PostgresPrototypeArtifactStore, placementContentHash } from "@societas/persistence-postgres";
import { startTestPostgres } from "../../../scripts/test-support/postgres.js";
import { createPostgresRuntimeComposition, parseProductRuntimeConfig, ProductRuntime, type ProductRuntimeApiHandler, type ProductRequestIdentity } from "../src/index.js";

const owner: ProductRequestIdentity = { actorId: "google:placement-owner", email: "placement-owner@example.com", displayName: "Placement owner", authMethod: "google" };
function value<T>(response: { statusCode: number; body: unknown }, status = 200): T { assert.equal(response.statusCode, status, JSON.stringify(response.body)); return response.body as T; }
function target(element: BoardElement) {
  assert.ok(element.type === "ui" || element.type === "diagram");
  return { placementId: element.id, artifactId: element.artifactId, revisionId: element.artifactRevisionId, elementRevision: element.elementRevision };
}
test("placement runtime persists independent references, rejects unsafe legacy routes, and rechecks revoked permission under lock", { timeout: 120_000 }, async () => {
  const postgres = await startTestPostgres();
  const config = parseProductRuntimeConfig({ DATABASE_URL: postgres.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", WORKSPACE_OWNER_EMAILS: owner.email, WORKER_IDLE_BACKOFF_MS: "20", RELAY_POLL_MS: "20" });
  let workspace!: ProductRuntimeApiHandler;
  const createRuntime = () => new ProductRuntime(createPostgresRuntimeComposition(config, { async build(input) { workspace = input.workspaceHandler; return { async listen() {}, async close() {} }; } }));
  let runtime = createRuntime();
  const pool = new Pool({ connectionString: postgres.getConnectionUri() });
  const path = (suffix: string) => `/api/projects/${config.projectId}${suffix}?boardId=${config.boardId}`;
  const read = async () => value<{ board: BoardDocument; prototypes: Array<{ elementId: string; elementRevision: number; artifactHeadRevisionId: string }> }>(await workspace({ method: "GET", path: path("/workspace") }, owner));
  const post = (body: Record<string, unknown>, identity = owner) => workspace({ method: "POST", path: path("/placement-mutations"), body: { clientTimestamp: new Date().toISOString(), ...body } }, identity);
  try {
    await runtime.start();
    await read();
    const now = new Date().toISOString();
    const document = { schemaVersion: 1 as const, kind: "blank" as const, prototypeId: "runtime-artifact", name: "First", createdAt: now, updatedAt: now };
    const store = new PostgresPrototypeArtifactStore(createPgSqlClient(pool));
    await store.saveArtifactRevision({ artifactId: document.prototypeId, projectId: config.projectId, kind: "blank", currentRevisionId: "runtime-r1", createdBy: owner.actorId, createdAt: now },
      { artifactId: document.prototypeId, projectId: config.projectId, revisionId: "runtime-r1", revisionNumber: 1, status: "draft", document, contentHash: placementContentHash(document), createdBy: owner.actorId, createdAt: now });
    const first = value<PlacementMutationResult>(await post({ operation: "place", mutationId: "place-first", source: { artifactId: document.prototypeId, revisionId: "runtime-r1" }, placement: { placementId: "p1", x: 0, y: 0, width: 400, height: 300 } }));
    assert.equal(first.placement?.id, "p1");
    // Existing single-placement saves remain usable, including their revision history.
    value(await workspace({ method: "POST", path: path("/drafts/runtime-r1/save"), body: { document: { ...document, name: "Legacy edited" } } }, owner));
    const single = await read();
    const pinned = target(single.board.elements["p1"]!);
    assert.equal(single.prototypes[0]?.elementRevision, single.board.elements["p1"]!.elementRevision);
    assert.equal(single.prototypes[0]?.artifactHeadRevisionId, pinned.revisionId);
    const otherBoardId = "4adf2531-718e-4e8c-89e2-d38d6979c840";
    value(await workspace({ method: "POST", path: `/api/projects/${config.projectId}/canvases`, body: { canvasId: otherBoardId, title: "Shared placement", intent: "" } }, owner), 201);
    const shared = value<PlacementMutationResult>(await workspace({ method: "POST", path: `/api/projects/${config.projectId}/placement-mutations?boardId=${otherBoardId}`, body: {
      operation: "place", mutationId: "share-across-boards", clientTimestamp: now, source: { artifactId: document.prototypeId, revisionId: pinned.revisionId }, placement: { placementId: "shared", x: 0, y: 0, width: 400, height: 300 },
    } }, owner));
    value(await workspace({ method: "POST", path: path(`/drafts/${encodeURIComponent(pinned.revisionId)}/discard`) }, owner), 409);
    assert.equal((await store.getArtifact(document.prototypeId))?.deletedAt, undefined);
    value(await workspace({ method: "POST", path: `/api/projects/${config.projectId}/placement-mutations?boardId=${otherBoardId}`, body: {
      operation: "remove", mutationId: "unshare", clientTimestamp: now, target: target(shared.placement!),
    } }, owner));
    value(await post({ operation: "place", mutationId: "place-second", source: { artifactId: document.prototypeId, revisionId: pinned.revisionId }, placement: { placementId: "p2", x: 500, y: 0, width: 400, height: 300 } }));
    const before = await read();
    for (const suffix of ["save", "keep", "discard"]) {
      value(await workspace({ method: "POST", path: path(`/drafts/${encodeURIComponent(pinned.revisionId)}/${suffix}`), ...(suffix === "discard" ? {} : { body: { document: { ...document, name: "Unsafe legacy" } } }) }, owner), 409);
    }
    value(await workspace({ method: "POST", path: path("/artifacts/runtime-artifact/revisions/runtime-r1/restore"), body: { expectedCurrentRevisionId: pinned.revisionId } }, owner), 409);
    assert.deepEqual((await read()).board, before.board);
    const saveRequest = { operation: "save", mutationId: "save-one", target: pinned, expectedHeadRevisionId: pinned.revisionId, document: { ...document, name: "Only first placement" } };
    const saved = value<PlacementMutationResult>(await post(saveRequest));
    assert.equal(target((await read()).board.elements["p2"]!).revisionId, pinned.revisionId);
    value(await post({ operation: "update", mutationId: "forged-token", target: target(saved.placement!), patch: { x: 20 } }, { ...owner, authMethod: "api_token", apiTokenId: "not-a-real-token", apiTokenProjectId: config.projectId, apiTokenScope: "write" }), 403);
    // Board-only layout remains valid with repeated artifacts and historical pins.
    const framed = value<{ board: BoardDocument; organization: { frameId: string } }>(await workspace({ method: "POST", path: path("/canvas-organization"), body: {
      action: "create_frame", idempotencyKey: "shared-resource-frame", expectedBoardRevision: saved.boardRevision, clientTimestamp: now,
      name: "Shared resources", frame: { x: 20, y: 30, width: 1000, height: 500 }, children: [{ elementId: "p1", x: 10, y: 10 }, { elementId: "p2", x: 500, y: 10 }],
    } }, owner));
    const moved = value<{ board: BoardDocument }>(await workspace({ method: "POST", path: path("/canvas-organization"), body: {
      action: "move_frame", idempotencyKey: "move-shared-frame", expectedBoardRevision: framed.board.boardRevision, clientTimestamp: now,
      frameId: framed.organization.frameId, x: 40, y: 60,
    } }, owner));
    assert.equal(moved.board.elements[framed.organization.frameId]!.transform.x, 40);
    assert.equal(target(moved.board.elements["p2"]!).revisionId, pinned.revisionId);
    assert.equal((await store.getArtifact(document.prototypeId))!.currentRevisionId, saved.revision!.revisionId);
    await runtime.stop(); runtime = createRuntime(); await runtime.start();
    const restarted = await read();
    assert.equal(restarted.prototypes.length, 2);
    assert.equal(target(restarted.board.elements["p1"]!).revisionId, saved.revision!.revisionId);
    assert.equal(value<PlacementMutationResult>(await post(saveRequest)).replayed, true);
    // Revoke after outer request authorization, while the placement waits for the Board lock.
    const blocker = await pool.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT current_sequence FROM board_head WHERE board_id = $1 FOR UPDATE", [config.boardId]);
      const waiting = post({ operation: "update", mutationId: "permission-race", target: target(restarted.board.elements["p1"]!), patch: { x: 999 } });
      let blocked = false;
      for (let attempt = 0; attempt < 100; attempt++) {
        const state = await pool.query("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE 'SELECT current_sequence FROM board_head%' AND pid <> pg_backend_pid()");
        if (state.rowCount! > 0) { blocked = true; break; }
        await delay(20);
      }
      assert.equal(blocked, true, "request must reach and wait at the Board lock before revocation");
      await blocker.query("UPDATE project_membership SET role = 'viewer' WHERE tenant_id = $1 AND project_id = $2 AND actor_id = $3", [config.tenantId, config.projectId, owner.actorId]);
      await blocker.query("COMMIT");
      value(await waiting, 403);
      assert.equal((await read()).board.elements["p1"]!.transform.x, restarted.board.elements["p1"]!.transform.x);
    } finally { await blocker.query("ROLLBACK"); blocker.release(); }
  } finally { await runtime.stop(); await pool.end(); await postgres.stop(); }
});
