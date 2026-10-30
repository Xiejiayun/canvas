import assert from "node:assert/strict";
import test from "node:test";
import { Pool } from "pg";
import type { BoardElement } from "@societas/board-schema";
import type { ArtifactLibraryPage, ArtifactLibraryRevisionPage, ArtifactLibraryRevisionRead, PlacementMutationResult } from "@societas/editable-artifact-contracts";
import { createPgSqlClient, PostgresPrototypeArtifactStore, PostgresProjectApiTokenStore, placementContentHash } from "@societas/persistence-postgres";
import { startTestPostgres } from "../../../scripts/test-support/postgres.js";
import { createPostgresRuntimeComposition, parseProductRuntimeConfig, ProductRuntime, type ProductRuntimeApiHandler, type ProductRequestIdentity } from "../src/index.js";

const owner: ProductRequestIdentity = { actorId: "google:library-owner", email: "library-owner@example.com", displayName: "Library owner", authMethod: "google" };
const now = "2026-10-30T00:00:00.000Z";
function value<T>(response: { statusCode: number; body: unknown }, status = 200): T { assert.equal(response.statusCode, status, JSON.stringify(response.body)); return response.body as T; }
function target(element: BoardElement) {
  assert.ok(element.type === "ui" || element.type === "diagram");
  return { placementId: element.id, artifactId: element.artifactId, revisionId: element.artifactRevisionId, elementRevision: element.elementRevision };
}

test("project resource library retains unplaced resources, paginates exact history and enforces project/token boundaries", { timeout: 120_000 }, async () => {
  const postgres = await startTestPostgres();
  const config = parseProductRuntimeConfig({ DATABASE_URL: postgres.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", WORKSPACE_OWNER_EMAILS: owner.email, WORKER_IDLE_BACKOFF_MS: "20", RELAY_POLL_MS: "20" });
  let workspace!: ProductRuntimeApiHandler;
  const createRuntime = () => new ProductRuntime(createPostgresRuntimeComposition(config, { async build(input) { workspace = input.workspaceHandler; return { async listen() {}, async close() {} }; } }));
  let runtime = createRuntime();
  const pool = new Pool({ connectionString: postgres.getConnectionUri() }), sql = createPgSqlClient(pool);
  const store = new PostgresPrototypeArtifactStore(sql);
  const path = (suffix: string) => `/api/projects/${config.projectId}${suffix}`;
  const read = (suffix = "", identity = owner) => workspace({ method: "GET", path: path(`/artifact-library${suffix}`) }, identity);
  const mutate = (boardId: string, body: Record<string, unknown>) => workspace({ method: "POST", path: path(`/placement-mutations?boardId=${boardId}`), body: { clientTimestamp: now, ...body } }, owner);
  const seed = async (id: string, projectId = config.projectId, number = 1) => {
    const document = { schemaVersion: 1 as const, kind: "blank" as const, prototypeId: id, name: `${id} v${number}`, createdAt: now, updatedAt: now };
    await store.saveArtifactRevision({ artifactId: id, projectId, kind: "blank", currentRevisionId: `${id}-r${number}`, createdBy: owner.actorId, createdAt: now },
      { artifactId: id, projectId, revisionId: `${id}-r${number}`, revisionNumber: number, ...(number === 1 ? {} : { parentRevisionId: `${id}-r${number - 1}` }), status: "kept", document, contentHash: placementContentHash(document), createdBy: owner.actorId, createdAt: now });
    return document;
  };
  try {
    await runtime.start();
    value(await workspace({ method: "GET", path: path("/workspace") }, owner));
    await seed("a"); await seed("a", config.projectId, 2); await seed("a", config.projectId, 3);
    await seed("b"); const future = { ...await seed("c"), schemaVersion: 2, future: { preserve: ["字段", 1, null] } };
    await seed("foreign", "another-project"); await seed("deleted");
    await pool.query("UPDATE prototype_artifact SET deleted_at = $1 WHERE artifact_id = 'deleted'", [now]);
    await pool.query("UPDATE prototype_artifact_revision SET document = $1::jsonb WHERE revision_id = 'c-r1'", [JSON.stringify(future)]);
    // Keep microsecond ordering intact even though response timestamps use ISO milliseconds.
    for (const [id, microseconds] of [["a", "000001"], ["b", "000002"], ["c", "000003"]]) {
      await pool.query("UPDATE prototype_artifact SET created_at = $1 WHERE artifact_id = $2", [`2026-10-30T00:00:00.${microseconds}Z`, id]);
    }
    let listed = value<ArtifactLibraryPage>(await read("?limit=1"));
    assert.deepEqual(listed.items.map(item => item.artifactId), ["c"]);
    assert.equal(listed.items[0]!.documentSupport, "unsupported"); assert.equal(listed.items[0]!.capabilities.place, false);
    const firstCursor = listed.nextCursor!;
    listed = value<ArtifactLibraryPage>(await read(`?limit=1&cursor=${encodeURIComponent(firstCursor)}`));
    assert.equal(listed.items[0]!.artifactId, "b");
    listed = value<ArtifactLibraryPage>(await read(`?limit=1&cursor=${encodeURIComponent(listed.nextCursor!)}`));
    assert.equal(listed.items[0]!.artifactId, "a"); assert.equal(listed.nextCursor, undefined);
    assert.equal(listed.items[0]!.name, "a v3"); assert.equal(listed.items[0]!.headRevisionId, "a-r3");
    value(await read("?cursor=malformed"), 400);
    const otherProjectCursor = Buffer.from(JSON.stringify({ v: 1, projectId: "another-project", kind: "artifacts", createdAt: "2026-10-30T00:00:00.000003Z", artifactId: "c" })).toString("base64url");
    value(await read(`?cursor=${otherProjectCursor}`), 400);
    let versions = value<ArtifactLibraryRevisionPage>(await read("/a/revisions?limit=2"));
    assert.deepEqual(versions.items.map(item => item.revisionId), ["a-r3", "a-r2"]);
    const versionCursor = versions.nextCursor!;
    versions = value<ArtifactLibraryRevisionPage>(await read(`/a/revisions?limit=2&cursor=${versionCursor}`));
    assert.deepEqual(versions.items.map(item => item.revisionId), ["a-r1"]); assert.equal(versions.nextCursor, undefined);
    value(await read(`/b/revisions?cursor=${versionCursor}`), 400);
    const exact = value<ArtifactLibraryRevisionRead>(await read("/a/revisions/a-r1"));
    assert.equal(exact.artifact.headRevisionId, "a-r3"); assert.equal(exact.revision.revisionId, "a-r1");
    assert.deepEqual(value<ArtifactLibraryRevisionRead>(await read("/c/revisions/c-r1")).revision.document, future);
    for (const suffix of ["/foreign/revisions", "/foreign/revisions/foreign-r1", "/deleted/revisions", "/a/revisions/b-r1"]) value(await read(suffix), 404);
    const otherBoard = "a0c20532-d680-4e15-bc6f-c541471bc21b";
    value(await workspace({ method: "POST", path: path("/canvases"), body: { canvasId: otherBoard, title: "Other canvas", intent: "" } }, owner), 201);
    const first = value<PlacementMutationResult>(await mutate(config.boardId, { operation: "place", mutationId: "place-library-default", source: { artifactId: "a", revisionId: "a-r1" }, placement: { placementId: "default-card", x: 0, y: 0, width: 400, height: 300 } }));
    const second = value<PlacementMutationResult>(await mutate(otherBoard, { operation: "place", mutationId: "place-library-other", source: { artifactId: "a", revisionId: "a-r2" }, placement: { placementId: "other-card", x: 0, y: 0, width: 400, height: 300 } }));
    let artifact = value<ArtifactLibraryPage>(await read()).items.find(item => item.artifactId === "a")!;
    assert.equal(artifact.placements.length, 2); assert.equal(artifact.headRevisionId, "a-r3");
    assert.deepEqual(new Set(artifact.placements.map(item => item.revisionId)), new Set(["a-r1", "a-r2"]));
    // A snapshot from an uncatalogued Board, foreign tenant, or different project grants no reference visibility.
    for (const [boardId, boardProject, tenant] of [["unlisted", config.projectId, null], ["foreign-tenant", config.projectId, "another-tenant"], ["foreign-project", "another-project", config.tenantId]] as const) {
      await pool.query("INSERT INTO board_head (board_id,current_sequence) VALUES ($1,0)", [boardId]);
      await pool.query("INSERT INTO board_snapshot (snapshot_id,board_id,board_sequence,document,content_hash,created_at) VALUES ($1,$2,0,$3::jsonb,'hash',$4)", [`snapshot-${boardId}`, boardId, JSON.stringify({ projectId: boardProject, elements: { hidden: { artifactId: "a", artifactRevisionId: "a-r1" } } }), now]);
      if (tenant !== null) await pool.query("INSERT INTO canvas (canvas_id,tenant_id,project_id,title,intent,created_by,created_at) VALUES ($1,$2,$3,'Hidden','',$4,$5)", [boardId, tenant, boardProject, owner.actorId, now]);
    }
    assert.equal(value<ArtifactLibraryPage>(await read()).items.find(item => item.artifactId === "a")!.placements.length, 2);
    value(await mutate(config.boardId, { operation: "remove", mutationId: "remove-library-default", target: target(first.placement!) }));
    value(await mutate(otherBoard, { operation: "remove", mutationId: "remove-library-other", target: target(second.placement!) }));
    assert.equal(value<ArtifactLibraryPage>(await read()).items.find(item => item.artifactId === "a")!.placements.length, 0);
    value(await mutate(otherBoard, { operation: "place", mutationId: "place-before-board-delete", source: { artifactId: "a", revisionId: "a-r2" }, placement: { placementId: "deleted-board-card", x: 0, y: 0, width: 400, height: 300 } }));
    value(await workspace({ method: "DELETE", path: path(`/canvases/${otherBoard}`) }, owner));
    artifact = value<ArtifactLibraryPage>(await read("?boardId=missing-board")).items.find(item => item.artifactId === "a")!;
    assert.equal(artifact.placements.length, 0); assert.equal(artifact.capabilities.place, true);
    await runtime.stop(); runtime = createRuntime(); await runtime.start();
    assert.equal(value<ArtifactLibraryPage>(await read()).items.find(item => item.artifactId === "a")!.placements.length, 0);
    value(await read("", { ...owner, actorId: "outsider", email: "outsider@example.com" }), 404);
    value(await read("", { ...owner, authMethod: "api_token", apiTokenId: "forged", apiTokenProjectId: config.projectId, apiTokenScope: "write" }), 404);
    const tokens = new PostgresProjectApiTokenStore(sql);
    await tokens.createToken({ tenantId: config.tenantId, projectId: config.projectId, tokenId: "library-read-token", tokenHash: `sha256:${"a".repeat(64)}`, name: "Read library", scope: "read", createdBy: owner.actorId, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() });
    const tokenIdentity: ProductRequestIdentity = { ...owner, authMethod: "api_token", apiTokenId: "library-read-token", apiTokenProjectId: config.projectId, apiTokenScope: "read" };
    assert.equal(value<ArtifactLibraryPage>(await read("", tokenIdentity)).items.find(item => item.artifactId === "a")!.capabilities.place, false);
    await pool.query("UPDATE project_api_token SET revoked_at=clock_timestamp(),revoked_by=$1 WHERE token_id='library-read-token'", [owner.actorId]);
    value(await read("", tokenIdentity), 404);
    await pool.query("UPDATE project_membership SET role='viewer' WHERE tenant_id=$1 AND project_id=$2 AND actor_id=$3", [config.tenantId, config.projectId, owner.actorId]);
    artifact = value<ArtifactLibraryPage>(await read()).items.find(item => item.artifactId === "a")!;
    assert.equal(artifact.documentSupport, "editable"); assert.deepEqual(artifact.capabilities, { read: true, place: false, fork: false, pin: false });
  } finally { await runtime.stop(); await pool.end(); await postgres.stop(); }
});
