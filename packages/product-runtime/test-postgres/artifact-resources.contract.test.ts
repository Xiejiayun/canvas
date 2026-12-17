import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { Pool } from "pg";
import { initialPosterScene } from "@societas/poster-core";
import { createEmptyDocument } from "@societas/scene-core";
import { admitNativeArtifactResources, type ArtifactDraftRead, type ArtifactDraftCheckpointResult, type ArtifactResourceUploadResult, type PosterArtifactDocument } from "@societas/editable-artifact-contracts";
import { ARTIFACT_UPLOAD_STAGING_MAX_BYTES, ARTIFACT_UPLOAD_STAGING_MAX_COUNT, bindSqlClientToTransaction, createPgSqlClient, PostgresA26BlobStore, PostgresArtifactResourceStore, type ArtifactResourceStoreOptions } from "@societas/persistence-postgres";
import { startTestPostgres } from "../../../scripts/test-support/postgres.js";
import { createPostgresRuntimeComposition, parseProductRuntimeConfig, ProductRuntime, type ProductRuntimeApiHandler, type ProductRequestIdentity } from "../src/index.js";

const owner: ProductRequestIdentity = { actorId: "google:resource-owner", email: "resource-owner@example.com", displayName: "Resource owner", authMethod: "google" };
const editor: ProductRequestIdentity = { actorId: "google:resource-editor", email: "resource-editor@example.com", displayName: "Resource editor", authMethod: "google" };
const now = "2026-10-30T00:00:00.000Z";
const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64");
const resource = { kind: "canvas-resource" as const, hash: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, mediaType: "image/png", sizeBytes: bytes.length };
function value<T>(response: { statusCode: number; body: unknown }, status = 200): T { assert.equal(response.statusCode, status, JSON.stringify(response.body)); return response.body as T; }
function document(): PosterArtifactDocument {
  const scene = initialPosterScene(); scene.assets["photo"] = { byteLength: bytes.length, mediaType: "image/png", width: 1, height: 1 };
  return { schemaVersion: 1, kind: "poster", prototypeId: "poster-artifact", name: "Retained poster", createdAt: now, updatedAt: now, content: { format: "canvas-poster/1", scene, resources: { photo: resource } } };
}

test("native staging, private checkpoints and revision manifests enforce ownership, atomic adoption and retention", { timeout: 120_000 }, async () => {
  const postgres = await startTestPostgres();
  const config = parseProductRuntimeConfig({ DATABASE_URL: postgres.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", WORKSPACE_OWNER_EMAILS: owner.email, WORKER_IDLE_BACKOFF_MS: "20", RELAY_POLL_MS: "20" });
  let workspace!: ProductRuntimeApiHandler;
  const createRuntime = () => new ProductRuntime(createPostgresRuntimeComposition(config, { async build(input) { workspace = input.workspaceHandler; return { async listen() {}, async close() {} }; } }));
  let runtime = createRuntime();
  const pool = new Pool({ connectionString: postgres.getConnectionUri() }), sql = createPgSqlClient(pool);
  const path = (suffix: string) => `/api/projects/${config.projectId}${suffix}`;
  const request = (method: string, suffix: string, body?: unknown, identity = owner) => workspace({ method, path: path(suffix), ...(body === undefined ? {} : { body }) }, identity);
  const upload = { schemaVersion: 1, uploadId: "upload-1", resource, dataBase64: bytes.toString("base64") };
  const draft = { schemaVersion: 1, draftId: "draft-1", mutationId: "checkpoint-1", expectedDraftVersion: 0, editorEditSequence: 4, document: document(), resources: [{ hash: resource.hash, source: { kind: "upload", uploadId: upload.uploadId } }] };
  const resourcePath = `/artifact-resources/${encodeURIComponent(resource.hash)}`;
  const actor = { tenantId: config.tenantId, projectId: config.projectId, actorId: owner.actorId };
  const options: ArtifactResourceStoreOptions = { authorize: async () => {}, admitDocument: admitNativeArtifactResources };
  const counts = async () => (await pool.query(`SELECT (SELECT count(*)::int FROM prototype_artifact_revision) AS revisions,
    (SELECT count(*)::int FROM artifact_revision_resource) AS manifests, (SELECT count(*)::int FROM board_transaction) AS transactions,
    (SELECT count(*)::int FROM content_blob_descriptor WHERE scope->>'ownerKind'='artifact_revision') AS retained`)).rows[0];
  try {
    await runtime.start(); value(await request("GET", "/workspace"));
    await pool.query(`INSERT INTO project_membership (tenant_id,project_id,actor_id,email,normalized_email,display_name,role,created_by,created_at,updated_by,updated_at)
      VALUES ($1,$2,$3,$4,$4,$5,'editor',$6,$7,$6,$7)`, [config.tenantId, config.projectId, editor.actorId, editor.email, editor.displayName, owner.actorId, now]);
    const before = await counts();
    value(await request("POST", "/artifact-resource-uploads", { ...upload, resource: { ...resource, hash: `sha256:${"0".repeat(64)}` } }), 400);
    const uploaded = value<ArtifactResourceUploadResult>(await request("POST", "/artifact-resource-uploads", upload), 201);
    assert.equal(uploaded.replayed, false);
    assert.equal(value<ArtifactResourceUploadResult>(await request("POST", "/artifact-resource-uploads", upload)).replayed, true);
    value(await request("POST", "/artifact-resource-uploads", { ...upload, resource: { ...resource, mediaType: "image/jpeg" } }), 409);
    assert.deepEqual(value<Buffer>(await request("GET", `${resourcePath}?uploadId=upload-1`)), bytes);
    value(await request("GET", resourcePath), 400);
    value(await request("GET", `${resourcePath}?uploadId=upload-1&draftId=draft-1`), 400);
    value(await request("GET", `${resourcePath}?uploadId=upload-1`, undefined, editor), 404);
    value(await request("POST", "/artifact-drafts/draft-1/checkpoint", draft, editor), 404);
    const checkpoint = value<ArtifactDraftCheckpointResult>(await request("POST", "/artifact-drafts/draft-1/checkpoint", draft));
    assert.equal(checkpoint.draftVersion, 1);
    assert.deepEqual((await counts()), before, "checkpoints must not commit artifact revisions or Board history");
    assert.deepEqual(value<ArtifactDraftRead>(await request("GET", "/artifact-drafts/draft-1")).document, draft.document);
    value(await request("GET", "/artifact-drafts/draft-1", undefined, editor), 404);
    value(await request("POST", "/artifact-drafts/draft-1/checkpoint", { ...draft, mutationId: "bad-kind", expectedDraftVersion: 1, resources: [], document: { ...draft.document, kind: "scene", content: createEmptyDocument() } }), 409);
    value(await request("POST", "/artifact-drafts/draft-1/checkpoint", { ...draft, document: { ...draft.document, content: {} } }), 400);
    const changes = ["A", "B"].map(name => ({ ...draft, expectedDraftVersion: 1, mutationId: `checkpoint-${name}`, document: { ...draft.document, name }, resources: [{ hash: resource.hash, source: { kind: "draft", draftId: "draft-1" } }] }));
    const concurrent = await Promise.all(changes.map(input => request("POST", "/artifact-drafts/draft-1/checkpoint", input)));
    assert.deepEqual(concurrent.map(response => response.statusCode).sort(), [200, 409]);
    assert.equal(value<ArtifactDraftCheckpointResult>(await request("POST", "/artifact-drafts/draft-1/checkpoint", draft)).draftVersion, 1);
    value(await request("POST", "/artifact-drafts/draft-1/checkpoint", { ...draft, document: { ...draft.document, name: "Changed replay" } }), 409);
    const invalid = structuredClone(draft); invalid.draftId = "bad-draft"; invalid.mutationId = "bad"; invalid.document.content.scene.assets["photo"]!.width = 2;
    value(await request("POST", "/artifact-drafts/bad-draft/checkpoint", invalid), 422);
    value(await request("GET", "/artifact-drafts/bad-draft"), 404);
    await runtime.stop(); runtime = createRuntime(); await runtime.start();
    assert.equal(value<ArtifactDraftRead>(await request("GET", "/artifact-drafts/draft-1")).draftVersion, 2);
    assert.deepEqual(value<Buffer>(await request("GET", `${resourcePath}?draftId=draft-1`)), bytes);
    const commit = async (tx: Parameters<Parameters<typeof sql.transaction>[0]>[0], artifactId: string, revisionId: string) => {
      const saved = { ...draft.document, prototypeId: artifactId };
      await tx.query("INSERT INTO prototype_artifact (artifact_id,project_id,kind,current_revision_id,created_by,created_at) VALUES ($1,$2,'poster',$3,$4,$5)", [artifactId, config.projectId, revisionId, owner.actorId, now]);
      await tx.query("INSERT INTO prototype_artifact_revision (revision_id,artifact_id,project_id,revision_number,status,document,content_hash,created_by,created_at) VALUES ($1,$2,$3,1,'kept',$4::jsonb,$5,$6,$7)", [revisionId, artifactId, config.projectId, JSON.stringify(saved), `sha256:${createHash('sha256').update(JSON.stringify(saved)).digest('hex')}`, owner.actorId, now]);
      await new PostgresArtifactResourceStore(bindSqlClientToTransaction(tx), options).attachRevisionManifest({ artifactId, revisionId, document: saved, resources: [{ hash: resource.hash, source: { kind: "draft", draftId: "draft-1" } }] }, actor);
    };
    const atomicBefore = await counts();
    await assert.rejects(sql.transaction(async tx => { await commit(tx, "rollback-artifact", "rollback-revision"); throw new Error("injected outbox failure"); }), /injected outbox failure/);
    assert.deepEqual(await counts(), atomicBefore);
    await sql.transaction(tx => commit(tx, draft.document.prototypeId, "poster-r1"));
    assert.deepEqual(value<Buffer>(await request("GET", `${resourcePath}?artifactId=poster-artifact&revisionId=poster-r1`, undefined, editor)), bytes);
    value(await request("GET", `${resourcePath}?artifactId=other-artifact&revisionId=poster-r1`), 404);
    const checkpointAfterSave = { ...draft, mutationId: "checkpoint-after-save", expectedDraftVersion: 2, baseRevisionId: "poster-r1", resources: [{ hash: resource.hash, source: { kind: "revision", artifactId: "poster-artifact", revisionId: "poster-r1" } }] };
    assert.equal(value<ArtifactDraftCheckpointResult>(await request("POST", "/artifact-drafts/draft-1/checkpoint", checkpointAfterSave)).draftVersion, 3);
    const restored = value<ArtifactDraftRead>(await request("GET", "/artifact-drafts/draft-1"));
    assert.equal(restored.editorEditSequence, 4); assert.equal(restored.baseRevisionId, "poster-r1");
    const uploadScope = (await pool.query("SELECT scope_id FROM artifact_resource_upload WHERE upload_id='upload-1' AND actor_id=$1", [owner.actorId])).rows[0].scope_id;
    await pool.query("UPDATE artifact_resource_upload SET created_at='2020-01-01',expires_at='2020-01-02' WHERE upload_id='upload-1' AND actor_id=$1", [owner.actorId]);
    value(await request("GET", `${resourcePath}?uploadId=upload-1`), 404);
    const collected = await new PostgresA26BlobStore(sql).deleteIfUnreferenced({ access: { actorId: owner.actorId, projectId: config.projectId, capabilities: ["gc"] }, hash: resource.hash, expectedClass: "source", expectedScope: { class: "source", ownerKind: "artifact_upload", ownerRevisionId: uploadScope }, observedAt: new Date(Date.parse(uploaded.expiresAt) + 1).toISOString() });
    assert.equal(collected, true);
    assert.deepEqual(value<Buffer>(await request("GET", `${resourcePath}?artifactId=poster-artifact&revisionId=poster-r1`)), bytes);
    value(await request("POST", "/artifact-drafts/draft-1/discard", { schemaVersion: 1, expectedDraftVersion: 2 }), 409);
    value(await request("POST", "/artifact-drafts/draft-1/discard", { schemaVersion: 1, expectedDraftVersion: 3 }));
    value(await request("GET", "/artifact-drafts/draft-1"), 404); value(await request("GET", `${resourcePath}?draftId=draft-1`), 404);
    value(await request("POST", "/artifact-drafts/draft-1/checkpoint", { ...checkpointAfterSave, mutationId: "after-discard", expectedDraftVersion: 3 }), 409);
    assert.deepEqual(value<Buffer>(await request("GET", `${resourcePath}?artifactId=poster-artifact&revisionId=poster-r1`)), bytes);
    // Re-uploading identical content_hash across new uploadIds re-extends staging without multiplying quota or unbounded rows, while keeping both recent receipts readable.
    for (let i = 1; i <= 6; i++) {
      const deduped = value<ArtifactResourceUploadResult>(await request("POST", "/artifact-resource-uploads", { ...upload, uploadId: `dedup-${i}` }), 201);
      assert.equal(deduped.uploadId, `dedup-${i}`);
    }
    assert.deepEqual(value<Buffer>(await request("GET", `${resourcePath}?uploadId=dedup-6`)), bytes);
    assert.deepEqual(value<Buffer>(await request("GET", `${resourcePath}?uploadId=dedup-5`)), bytes);
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM artifact_resource_upload WHERE actor_id=$1 AND content_hash=$2", [owner.actorId, resource.hash])).rows[0].count, 4);
    // Distinct un-adopted uploads still enforce ARTIFACT_UPLOAD_STAGING_MAX_COUNT / ARTIFACT_UPLOAD_STAGING_MAX_BYTES strictly.
    assert.equal(ARTIFACT_UPLOAD_STAGING_MAX_COUNT, 512);
    assert.equal(ARTIFACT_UPLOAD_STAGING_MAX_BYTES, 256 * 1024 * 1024);
    for (let index = 0; index < 32; index++) {
      const synthBytes = Buffer.alloc(16);
      synthBytes.writeUInt32BE(index + 1, 0);
      const synthHash = `sha256:${createHash("sha256").update(synthBytes).digest("hex")}`;
      await pool.query(`INSERT INTO artifact_resource_upload (tenant_id,project_id,actor_id,upload_id,scope_id,content_hash,media_type,size_bytes,created_at,expires_at)
        VALUES ($1,$2,$3,$4,$5,$6,'model/gltf-binary',$7,$8,$9)`,
        [config.tenantId, config.projectId, owner.actorId, `quota-seed-${index}`, `quota-scope-${index}`, synthHash, 8 * 1024 * 1024, now, "2099-01-01T00:00:00.000Z"]);
    }
    const overBudgetBytes = Buffer.from("over-budget-payload");
    const overBudgetRef = { kind: "canvas-resource" as const, hash: `sha256:${createHash("sha256").update(overBudgetBytes).digest("hex")}`, mediaType: "model/gltf-binary", sizeBytes: overBudgetBytes.length };
    const quotaRejected = await request("POST", "/artifact-resource-uploads", { schemaVersion: 1, uploadId: "over-budget-upload", resource: overBudgetRef, dataBase64: overBudgetBytes.toString("base64") });
    assert.equal(quotaRejected.statusCode, 413);
    assert.equal((quotaRejected.body as { rejection: { code: string } }).rejection.code, "artifact_upload_quota");
    value(await request("POST", "/artifact-resource-uploads", { ...upload, uploadId: "forged-token" }, { ...owner, authMethod: "api_token", apiTokenId: "missing-token", apiTokenProjectId: config.projectId, apiTokenScope: "write" }), 403);
  } finally { await runtime.stop(); await pool.end(); await postgres.stop(); }
});
