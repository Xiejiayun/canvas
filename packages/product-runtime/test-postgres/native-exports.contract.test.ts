import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";
import { initialPosterScene, importNativePoster } from "@societas/poster-core";
import { createEmptyDocument, importNative } from "@societas/scene-core";
import { ARTIFACT_CLIENT_CAPABILITIES, admitNativeArtifactResources, type ArtifactPlacementMutationResult, type NativeExportJob, type PosterArtifactDocument } from "@societas/editable-artifact-contracts";
import { createPgSqlClient, PostgresNativeExportStore, type NativeExportActor } from "@societas/persistence-postgres";
import { startTestPostgres } from "../../../scripts/test-support/postgres.js";
import { CompositeNativeExportRenderer, NativeExportConcurrency, NativeExportRenderError, NativeExportWorker, createPostgresRuntimeComposition, parseProductRuntimeConfig, ProductRuntime, type ProductRuntimeApiHandler, type ProductRequestIdentity } from "../src/index.js";
import { authorizeArtifactLibraryRead } from "../src/artifact-library-authorization.js";
import { authorizeProjectWrite } from "../src/placement-mutation-authorization.js";

const owner: ProductRequestIdentity = { actorId: "google:export-owner", email: "export-owner@example.com", displayName: "Export owner", authMethod: "google" };
const viewer: ProductRequestIdentity = { actorId: "google:export-viewer", email: "export-viewer@example.com", displayName: "Export viewer", authMethod: "google" };
const now = "2026-10-30T00:00:00.000Z";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64");
const resource = { kind: "canvas-resource" as const, hash: `sha256:${createHash("sha256").update(png).digest("hex")}`, mediaType: "image/png", sizeBytes: png.length };
function value<T>(response: { statusCode: number; body: unknown }, status = 200): T { assert.equal(response.statusCode, status, JSON.stringify(response.body)); return response.body as T; }
test("native exports pin source bytes, survive restart, fence stale workers and recheck revocable permissions", { timeout: 120_000 }, async () => {
  const postgres = await startTestPostgres(), pool = new Pool({ connectionString: postgres.getConnectionUri() }), sql = createPgSqlClient(pool);
  const config = parseProductRuntimeConfig({ DATABASE_URL: postgres.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", WORKSPACE_OWNER_EMAILS: owner.email, WORKER_IDLE_BACKOFF_MS: "20", RELAY_POLL_MS: "20" });
  let workspace!: ProductRuntimeApiHandler;
  const createRuntime = () => new ProductRuntime(createPostgresRuntimeComposition(config, { async build(input) { workspace = input.workspaceHandler; return { async listen() {}, async close() {} }; } }));
  let runtime = createRuntime();
  const request = (method: string, suffix: string, body?: unknown, identity = owner) => workspace({ method, path: `/api/projects/${config.projectId}${suffix}`, ...(body === undefined ? {} : { body }) }, identity);
  const mutate = (body: object) => workspace({ method: "POST", path: `/api/projects/${config.projectId}/artifact-mutations?boardId=${config.boardId}`, artifactCapabilities: ARTIFACT_CLIENT_CAPABILITIES, body: { clientTimestamp: now, ...body } }, owner);
  const actor = (identity = owner): NativeExportActor => ({ tenantId: config.tenantId, projectId: config.projectId, actorId: identity.actorId, authorization: { authMethod: identity.authMethod,
    ...(identity.apiTokenId ? { apiTokenId: identity.apiTokenId, apiTokenProjectId: identity.apiTokenProjectId!, apiTokenScope: identity.apiTokenScope! } : {}) } });
  const store = new PostgresNativeExportStore(sql, { authorize: async (tx, current, mode) => {
    const identity = { actorId: current.actorId, email: "", displayName: "", ...current.authorization };
    if (mode === "write") await authorizeProjectWrite(tx, current, identity, config.agentActorId); else await authorizeArtifactLibraryRead(tx, current, identity, config.agentActorId);
  }, admitDocument: admitNativeArtifactResources });
  const renderer = new CompositeNativeExportRenderer();
  const exportRequest = (key: string) => ({ schemaVersion: 1, idempotencyKey: key, format: "poster", options: {} });
  try {
    await runtime.start(); value(await request("GET", "/workspace"));
    await pool.query(`INSERT INTO project_membership (tenant_id,project_id,actor_id,email,normalized_email,display_name,role,created_by,created_at,updated_by,updated_at) VALUES ($1,$2,$3,$4,$4,$5,'viewer',$6,$7,$6,$7)`, [config.tenantId, config.projectId, viewer.actorId, viewer.email, viewer.displayName, owner.actorId, now]);
    value(await request("POST", "/artifact-resource-uploads", { schemaVersion: 1, uploadId: "export-photo", resource, dataBase64: png.toString("base64") }), 201);
    const scene = initialPosterScene(); scene.assets["photo"] = { byteLength: png.length, mediaType: "image/png", width: 1, height: 1 };
    const document: PosterArtifactDocument = { schemaVersion: 1, kind: "poster", prototypeId: "export-poster", name: "Poster original", createdAt: now, updatedAt: now, content: { format: "canvas-poster/1", scene, resources: { photo: resource } } };
    const created = value<ArtifactPlacementMutationResult>(await mutate({ operation: "create", mutationId: "create-export-poster", document, placement: { placementId: "export-poster-card", x: 0, y: 0, width: 400, height: 300 }, resources: [{ hash: resource.hash, source: { kind: "upload", uploadId: "export-photo" } }] }));
    const artifactId = created.artifact!.artifactId, revisionId = created.revision!.revisionId, createPath = `/artifacts/${artifactId}/revisions/${revisionId}/exports`;
    const old = created.placement!; assert.equal(old.type, "poster");
    const edited = structuredClone(document); edited.content.scene.pages[scene.pageOrder[0]!]!.name = "Changed after pin";
    value(await mutate({ operation: "save", mutationId: "advance-export-head", target: { placementId: old.id, artifactId, revisionId, elementRevision: old.elementRevision }, expectedHeadRevisionId: revisionId, document: edited, resources: [{ hash: resource.hash, source: { kind: "revision", artifactId, revisionId } }] }));
    value(await request("POST", createPath, exportRequest("denied"), viewer), 403);
    value(await request("POST", createPath, { schemaVersion: 1, idempotencyKey: "bad-page", format: "png", options: { pageId: "missing" } }), 400);
    const queued = value<NativeExportJob>(await request("POST", createPath, exportRequest("runtime-archive")), 202);
    const itemPath = `/artifact-exports/${queued.exportId}`;
    let done = queued;
    for (let i = 0; i < 80 && ["queued", "running"].includes(done.status); i++) { await delay(50); done = value<NativeExportJob>(await request("GET", itemPath)); }
    assert.equal(done.status, "succeeded", JSON.stringify(done));
    const downloaded = value<Buffer>(await request("GET", `${itemPath}/download`, undefined, viewer));
    const reopened = await importNativePoster(downloaded); assert.deepEqual(reopened.scene, scene); assert.deepEqual(reopened.assets["photo"], new Uint8Array(png));
    assert.equal(value<NativeExportJob>(await request("POST", createPath, exportRequest("runtime-archive"))).exportId, done.exportId);
    assert.deepEqual(value<NativeExportJob>(await request("POST", `${itemPath}/retry`, { schemaVersion: 1 })).result, done.result);
    value(await request("POST", createPath, { ...exportRequest("runtime-archive"), format: "svg", options: { pageId: scene.pageOrder[0] } }), 409);
    value(await request("GET", `${itemPath}?unexpected=1`), 400);
    value(await request("POST", `${itemPath}/cancel`, { schemaVersion: 1 }, viewer), 403);
    const responseText = JSON.stringify(done); for (const secret of ["idempotencyKey", "leaseToken", "auth_context", "actor_id"]) assert.equal(responseText.includes(secret), false);

    const sceneDocument = { schemaVersion: 1, kind: "scene", prototypeId: "export-scene", name: "Scene", createdAt: now, updatedAt: now, content: createEmptyDocument() };
    const sceneCreated = value<ArtifactPlacementMutationResult>(await mutate({ operation: "create", mutationId: "create-export-scene", document: sceneDocument, placement: { placementId: "export-scene-card", x: 500, y: 0, width: 400, height: 300 }, resources: [] }));
    value(await request("POST", `/artifacts/export-scene/revisions/${sceneCreated.revision!.revisionId}/exports`, { schemaVersion: 1, idempotencyKey: "bad-view", format: "png", options: { viewId: "missing", width: 640, height: 480 } }), 400);
    await runtime.stop();
    const diagnosticJob = (await store.create("export-scene", sceneCreated.revision!.revisionId, {
      schemaVersion: 1, idempotencyKey: "context-loss-diagnostics", format: "png", options: { viewId: "default", width: 640, height: 480 },
    }, actor())).job;
    const diagnostics = { kind: "scene-export", stage: "ready", format: "png", widthPx: 640, heightPx: 480,
      viewport: { disposed: false, contextLost: true, canvasConnected: true } };
    const diagnosticWorker = new NativeExportWorker(store, { async render() {
      // Controlled renderer failure; compiled browser/HTTP loss is covered separately.
      throw new NativeExportRenderError("native_render_failed", "WebGL context unavailable", { ...diagnostics, stack: "private-stack", document: "private-document",
        viewport: { ...diagnostics.viewport, driver: "private-driver" } });
    } }, config, new NativeExportConcurrency(1));
    assert.equal(await diagnosticWorker.runOnce(), true);
    assert.deepEqual((await store.get(diagnosticJob.exportId, actor())).failure, {
      code: "native_render_failed", message: "WebGL context unavailable", diagnostics,
    });
    assert.deepEqual((await pool.query("SELECT failure FROM artifact_export_job WHERE export_id=$1", [diagnosticJob.exportId])).rows[0].failure,
      { code: "native_render_failed", message: "WebGL context unavailable", diagnostics });
    const capacity = new NativeExportConcurrency(1), releaseCapacity = capacity.acquire()!;
    const limitedWorker = new NativeExportWorker(store, renderer, config, capacity);
    assert.equal(await limitedWorker.runOnce(), false); releaseCapacity();
    const quotaJobs: NativeExportJob[] = [];
    for (let i = 0; i < 8; i++) quotaJobs.push((await store.create(artifactId, revisionId, exportRequest(`quota-${i}`), actor())).job);
    await assert.rejects(store.create(artifactId, revisionId, exportRequest("quota-overflow"), actor()), /eight active exports/);
    await store.control(quotaJobs[0]!.exportId, "cancel", actor());
    quotaJobs.push((await store.create(artifactId, revisionId, exportRequest("quota-replacement"), actor())).job);
    await assert.rejects(store.control(quotaJobs[0]!.exportId, "retry", actor()), /eight active exports/);
    for (const queuedJob of quotaJobs) await store.control(queuedJob.exportId, "cancel", actor());
    const busy = (await store.create(artifactId, revisionId, exportRequest("runner-busy"), actor())).job;
    let attempts = 0;
    const worker = new NativeExportWorker(store, { async render(input) { if (++attempts === 1) throw new NativeExportRenderError("native_renderer_busy", "Capacity is full."); return renderer.render(input); } }, config, new NativeExportConcurrency(1));
    assert.equal(await worker.runOnce(), false); assert.equal((await store.get(busy.exportId, actor())).status, "queued");
    assert.equal(await worker.runOnce(), true); assert.equal((await store.get(busy.exportId, actor())).status, "succeeded"); assert.equal(attempts, 2);
    const shutdown = (await store.create(artifactId, revisionId, exportRequest("worker-shutdown"), actor())).job;
    let signalReady!: () => void;
    const ready = new Promise<void>(resolve => { signalReady = resolve; });
    const stopping = new NativeExportWorker(store, { async render(input) { signalReady(); await delay(5000, undefined, { signal: input.signal }); return renderer.render(input); } }, config, new NativeExportConcurrency(1));
    const stoppingRun = stopping.runOnce(); await ready; await stopping.stop(); await stoppingRun;
    assert.equal((await store.get(shutdown.exportId, actor())).status, "queued"); await store.control(shutdown.exportId, "cancel", actor());
    const renderClaim = async (claim: NonNullable<Awaited<ReturnType<typeof store.claim>>>) => renderer.render({ job: claim.job, source: await store.prepare(claim), signal: new AbortController().signal });
    const firstJob = (await store.create(artifactId, revisionId, exportRequest("crash-recovery"), actor())).job;
    const first = (await store.claim(actor()))!, rendered = await renderClaim(first);
    await pool.query("UPDATE artifact_export_job SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE export_id=$1", [firstJob.exportId]);
    const recovered = (await store.claim(actor()))!; assert.notEqual(recovered.leaseToken, first.leaseToken);
    await assert.rejects(store.complete(first, rendered.result, rendered.bytes), /no longer owns/);
    await store.fail(first, { code: "old_worker", message: "stale" }); assert.equal((await store.get(firstJob.exportId, actor())).status, "running");
    await store.complete(recovered, rendered.result, rendered.bytes);
    assert.equal((await store.get(firstJob.exportId, actor())).status, "succeeded");
    const cancelled = (await store.create(artifactId, revisionId, exportRequest("cancel-rendering"), actor())).job, running = (await store.claim(actor()))!;
    await store.control(cancelled.exportId, "cancel", actor());
    await assert.rejects(store.complete(running, rendered.result, rendered.bytes), /no longer owns/);
    assert.equal((await store.control(cancelled.exportId, "retry", actor())).status, "queued");
    const failed = (await store.claim(actor()))!; await store.fail(failed, { code: "needs_confirmation", message: "Review the PDF text." });
    assert.equal((await store.get(cancelled.exportId, actor())).failure?.code, "needs_confirmation");
    assert.equal((await store.control(cancelled.exportId, "retry", actor())).exportId, cancelled.exportId);
    await store.control(cancelled.exportId, "cancel", actor());
    await pool.query("UPDATE project_membership SET role='editor' WHERE project_id=$1 AND actor_id=$2", [config.projectId, viewer.actorId]);
    await assert.rejects(store.control(cancelled.exportId, "retry", actor(viewer)), /Only the export requester/);
    await pool.query("INSERT INTO project_api_token (tenant_id,project_id,token_id,token_hash,name,scope,created_by,created_at,expires_at) VALUES ($1,$2,'export-token',$3,'Export fixture','write',$4,clock_timestamp(),clock_timestamp()+interval '1 day')", [config.tenantId, config.projectId, `sha256:${"a".repeat(64)}`, owner.actorId]);
    const tokenActor = actor({ ...owner, authMethod: "api_token", apiTokenId: "export-token", apiTokenProjectId: config.projectId, apiTokenScope: "write" });
    const tokenJob = (await store.create(artifactId, revisionId, exportRequest("token-revoked"), tokenActor)).job, tokenClaim = (await store.claim(actor()))!;
    await pool.query("UPDATE project_api_token SET revoked_at=clock_timestamp(),revoked_by=$1 WHERE token_id='export-token'", [owner.actorId]);
    await assert.rejects(store.prepare(tokenClaim), /permission is no longer/);
    await assert.rejects(store.complete(tokenClaim, rendered.result, rendered.bytes), /permission is no longer/);
    await store.control(tokenJob.exportId, "cancel", actor());
    const revokedMemberJob = (await store.create(artifactId, revisionId, exportRequest("member-revoked"), actor())).job, memberClaim = (await store.claim(actor()))!;
    await pool.query("UPDATE project_membership SET role='viewer' WHERE project_id=$1 AND actor_id=$2", [config.projectId, owner.actorId]);
    await assert.rejects(store.prepare(memberClaim), /permission is no longer/);
    await assert.rejects(store.complete(memberClaim, rendered.result, rendered.bytes), /permission is no longer/);
    await pool.query("UPDATE project_membership SET role='owner' WHERE project_id=$1 AND actor_id=$2", [config.projectId, owner.actorId]); await store.control(revokedMemberJob.exportId, "cancel", actor());
    await pool.query("DELETE FROM project_membership WHERE project_id=$1 AND actor_id=$2", [config.projectId, viewer.actorId]);
    await assert.rejects(store.download(done.exportId, actor(viewer)), /Resource not found/);
    const tampered = (await store.create(artifactId, revisionId, exportRequest("source-corrupt"), actor())).job;
    const originalHash = (await pool.query("SELECT content_hash FROM prototype_artifact_revision WHERE revision_id=$1", [revisionId])).rows[0].content_hash;
    await pool.query("UPDATE prototype_artifact_revision SET content_hash=$1 WHERE revision_id=$2", ["f".repeat(64), revisionId]);
    await assert.rejects(store.prepare((await store.claim(actor()))!), /saved digest/);
    await pool.query("UPDATE prototype_artifact_revision SET content_hash=$1 WHERE revision_id=$2", [originalHash, revisionId]); await store.control(tampered.exportId, "cancel", actor());
    const manifestJob = (await store.create(artifactId, revisionId, exportRequest("missing-manifest"), actor())).job;
    await pool.query("UPDATE artifact_revision_resource SET media_type='image/jpeg' WHERE revision_id=$1", [revisionId]);
    await assert.rejects(store.prepare((await store.claim(actor()))!), /manifest does not exactly/);
    await pool.query("UPDATE artifact_revision_resource SET media_type='image/png' WHERE revision_id=$1", [revisionId]); await store.control(manifestJob.exportId, "cancel", actor());
    const bytesJob = (await store.create(artifactId, revisionId, exportRequest("corrupt-bytes"), actor())).job;
    const corrupted = Buffer.from(png); corrupted[30] = corrupted[30]! ^ 1;
    await pool.query("UPDATE content_blob SET bytes=$1 WHERE project_id=$2 AND content_hash=$3 AND blob_class='source'", [corrupted, config.projectId, resource.hash]);
    await assert.rejects(store.prepare((await store.claim(actor()))!));
    await pool.query("UPDATE content_blob SET bytes=$1 WHERE project_id=$2 AND content_hash=$3 AND blob_class='source'", [png, config.projectId, resource.hash]); await store.control(bytesJob.exportId, "cancel", actor());
    const sceneJob = (await store.create("export-scene", sceneCreated.revision!.revisionId, { schemaVersion: 1, idempotencyKey: "restart-scene", format: "scene", options: {} }, actor())).job;
    const crash = (await store.claim(actor()))!; assert.equal(crash.job.exportId, sceneJob.exportId);
    await pool.query("UPDATE artifact_export_job SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE export_id=$1", [sceneJob.exportId]);
    runtime = createRuntime(); await runtime.start();
    let sceneDone = sceneJob;
    for (let i = 0; i < 100 && ["queued", "running"].includes(sceneDone.status); i++) { await delay(50); sceneDone = value<NativeExportJob>(await request("GET", `/artifact-exports/${sceneJob.exportId}`)); }
    assert.equal(sceneDone.status, "succeeded", JSON.stringify(sceneDone));
    assert.deepEqual((await importNative(value<Buffer>(await request("GET", `/artifact-exports/${sceneJob.exportId}/download`)))).document, sceneDocument.content);
    assert.equal(value<NativeExportJob>(await request("GET", itemPath)).result?.contentHash, done.result!.contentHash);
    const diagnosticAfterRestart = value<NativeExportJob>(await request("GET", `/artifact-exports/${diagnosticJob.exportId}`));
    assert.equal(diagnosticAfterRestart.status, "failed");
    assert.deepEqual(diagnosticAfterRestart.failure?.diagnostics, diagnostics);
    const retriedDiagnostic = value<NativeExportJob>(await request("POST", `/artifact-exports/${diagnosticJob.exportId}/retry`, { schemaVersion: 1 }));
    assert.equal(retriedDiagnostic.status, "queued"); assert.equal(retriedDiagnostic.failure, undefined);
    await request("POST", `/artifact-exports/${diagnosticJob.exportId}/cancel`, { schemaVersion: 1 });
    assert.equal(Number((await pool.query("SELECT count(*) FROM artifact_export_job WHERE idempotency_key='runtime-archive'")).rows[0].count), 1);
  } finally { await runtime.stop(); await pool.end(); await postgres.stop(); }
});
