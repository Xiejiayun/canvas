import assert from "node:assert/strict";
import test from "node:test";
import { Pool } from "pg";
import { ARTIFACT_CLIENT_CAPABILITIES, type NativeArtifactDocument } from "@societas/editable-artifact-contracts";
import { createPgSqlClient } from "@societas/persistence-postgres";
import { startTestPostgres } from "../../../scripts/test-support/postgres.js";
import { nativeGenerationFixture } from "../../../scripts/test-support/native-generation.js";
import { createPostgresRuntimeComposition, parseProductRuntimeConfig, ProductRuntime, type ProductRuntimeApiHandler, type ProductRequestIdentity } from "../src/index.js";
import { PostgresGenerationRunStore } from "../src/generation-run-store.js";
import { validateNativeGeneration } from "../src/native-artifact-generation.js";
import type { PrototypeGenerationProgress } from "../src/prototype-generation-provider.js";

const owner: ProductRequestIdentity = { actorId: "google:takeover", email: "takeover@example.com", displayName: "Takeover owner", authMethod: "google" };
const other: ProductRequestIdentity = { actorId: "google:other-editor", email: "other-editor@example.com", displayName: "Other editor", authMethod: "google" };
type Receipt = { boardRevision: number; generation: { generationId: string; completion: string; progress: PrototypeGenerationProgress }; drafts: {
  revision: { revisionId: string; document: NativeArtifactDocument }; placement: { elementId: string; elementRevision: number };
}[] };

async function fixture() {
  const database = await startTestPostgres();
  const config = parseProductRuntimeConfig({ DATABASE_URL: database.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", WORKSPACE_OWNER_EMAILS: owner.email, WORKER_IDLE_BACKOFF_MS: "20", RELAY_POLL_MS: "20" });
  const pool = new Pool({ connectionString: database.getConnectionUri() });
  let handler!: ProductRuntimeApiHandler, edits = 0, renders = 0;
  const createRuntime = () => new ProductRuntime(createPostgresRuntimeComposition(config, { async build(input) { handler = input.workspaceHandler; return { async listen() {}, async close() {} }; } }, {
    accountModels: { async resolveRoute() { return { providerId: "controlled-takeover", modelOrAgentId: "fixture" }; }, providerFor() { return {
      id: "controlled-takeover", async generate() { throw new Error("unused"); }, async editNative(input) {
        edits++;
        try { validateNativeGeneration(input.document, { kind: input.document.kind, prototypeId: input.document.prototypeId }); }
        catch { return nativeGenerationFixture(input); }
        return { document: input.document, providerId: "controlled-takeover", summary: "Controlled unchanged repair, for persistent rejection" };
      },
    }; } },
    nativeExportRenderer: { async render() {
      renders++;
      return { bytes: new Uint8Array(), result: { filename: "controlled.png", mediaType: "image/png", sizeBytes: 0, contentHash: "fixture", rendererVersion: "controlled-rejection", widthPx: 1024, heightPx: 768 },
        contentInspection: { visiblePixels: 0, totalPixels: 1024 * 768 } };
    } },
  }));
  let runtime = createRuntime();
  const call = (method: string, suffix: string, body?: unknown, actor = owner, boardId = config.boardId, capabilities: unknown = ARTIFACT_CLIENT_CAPABILITIES) => handler({ method,
    path: `/api/projects/${config.projectId}${suffix}?boardId=${encodeURIComponent(boardId)}`, ...(body === undefined ? {} : { body }), ...(capabilities === null ? {} : { artifactCapabilities: capabilities }) }, actor);
  await runtime.start(); assert.equal((await call("GET", "/workspace")).statusCode, 200);
  return { config, pool, call, counts: () => ({ edits, renders }),
    async restart() { await runtime.stop(); runtime = createRuntime(); await runtime.start(); },
    async close() { await runtime.stop(); await pool.end(); await database.stop(); },
    async failed(kind: "scene" | "poster", key: string) {
      const request = { idempotencyKey: key, intent: `Create an editable ${kind}`, kind, scope: "project", anchor: { x: 30, y: 40 } };
      const failure = await call("POST", "/generations", request);
      assert.equal(failure.statusCode, 502, JSON.stringify(failure.body));
      const row = (await pool.query("SELECT generation_id,checkpoint FROM canvas_generation_run WHERE request->>'idempotencyKey'=$1", [key])).rows[0];
      assert.equal(row.checkpoint.nativeDocument.kind, kind);
      return { request, generationId: String(row.generation_id), document: row.checkpoint.nativeDocument as NativeArtifactDocument };
    },
  };
}

for (const kind of ["scene", "poster"] as const) test(`${kind} rejected draft can be taken over, edited and reopened without inference or false approval`, { timeout: 120_000 }, async () => {
  const f = await fixture();
  try {
    const saved = await f.failed(kind, `manual-${kind}`), path = `/generations/${saved.generationId}/takeover`, counts = f.counts();
    await f.pool.query("UPDATE canvas_generation_run SET checkpoint = checkpoint || $2::jsonb WHERE generation_id=$1", [saved.generationId, JSON.stringify({ workspaceFiles: [{ path: "private.txt", content: "private-provider-checkpoint" }] })]);
    await f.restart();
    assert.equal((await f.call("POST", path, {}, owner, "another-board")).statusCode, 404);
    assert.equal((await f.call("POST", path, { document: saved.document })).statusCode, 400);
    assert.equal((await f.call("POST", path, {}, owner, f.config.boardId, null)).statusCode, 409);
    await f.pool.query(`INSERT INTO project_membership (tenant_id,project_id,actor_id,email,normalized_email,display_name,role,created_by,created_at,updated_by,updated_at)
      VALUES ($1,$2,$3,$4,$4,$5,'editor',$6,clock_timestamp(),$6,clock_timestamp())`, [f.config.tenantId, f.config.projectId, other.actorId, other.email, other.displayName, owner.actorId]);
    assert.equal((await f.call("POST", path, {}, other)).statusCode, 404, "another editor cannot take over a private generation");
    await f.pool.query("UPDATE project_membership SET role='viewer' WHERE project_id=$1 AND actor_id=$2", [f.config.projectId, owner.actorId]);
    assert.equal((await f.call("POST", path, {})).statusCode, 403);
    await f.pool.query("UPDATE project_membership SET role='owner' WHERE project_id=$1 AND actor_id=$2", [f.config.projectId, owner.actorId]);
    assert.equal((await f.call("POST", path, {}, { ...owner, authMethod: "api_token", apiTokenId: "read-only-fixture", apiTokenProjectId: f.config.projectId, apiTokenScope: "read" })).statusCode, 403);

    await f.pool.query("ALTER TABLE prototype_artifact ADD CONSTRAINT takeover_storage_failure CHECK (kind NOT IN ('poster','scene')) NOT VALID");
    assert.equal((await f.call("POST", path, {})).statusCode, 503);
    assert.equal((await f.pool.query("SELECT count(*)::int AS count FROM prototype_artifact WHERE artifact_id=$1", [saved.document.prototypeId])).rows[0].count, 0);
    assert.deepEqual((await f.pool.query("SELECT checkpoint->'nativeDocument' AS document FROM canvas_generation_run WHERE generation_id=$1", [saved.generationId])).rows[0].document, saved.document);
    await f.pool.query("ALTER TABLE prototype_artifact DROP CONSTRAINT takeover_storage_failure");
    const attempts = await Promise.all([f.call("POST", path, {}), f.call("POST", path, {})]);
    assert.ok(attempts.some(result => result.statusCode === 201)); assert.ok(attempts.every(result => result.statusCode === 201 || result.statusCode === 409));
    const response = await f.call("POST", path, {});
    assert.equal(response.statusCode, 201, JSON.stringify(response.body));
    const receipt = response.body as Receipt, draft = receipt.drafts[0]!;
    assert.equal(receipt.generation.completion, "manual");
    assert.ok(receipt.generation.progress.steps.some(step => step.status === "failed"));
    assert.ok(receipt.generation.progress.warnings?.some(warning => warning.code === "generation_native_manual_takeover"));
    assert.deepEqual({ ...draft.revision.document, createdAt: saved.document.createdAt, updatedAt: saved.document.updatedAt }, saved.document);
    assert.ok(!JSON.stringify(response.body).includes("private-provider-checkpoint"));
    assert.ok(!JSON.stringify(response.body).includes('"checkpoint"'));
    await f.restart();
    const reopened = await f.call("GET", "/workspace"), body = reopened.body as { prototypes: unknown[]; generations: { status: string; progress: PrototypeGenerationProgress }[] };
    assert.equal(body.prototypes.length, 1); assert.equal(body.generations[0]!.status, "completed");
    assert.deepEqual(body.generations[0]!.progress, receipt.generation.progress);
    for (const suffix of [path, `/generations/${saved.generationId}/resume`]) {
      const replay = await f.call("POST", suffix, {});
      assert.equal(replay.statusCode, 201); assert.deepEqual((replay.body as Receipt).drafts, receipt.drafts);
    }
    assert.deepEqual(f.counts(), counts, "takeover and retries must never contact the model or renderer");
    const edited = await f.call("POST", "/artifact-mutations", { operation: "save", mutationId: `manual-edit-${kind}`, clientTimestamp: new Date().toISOString(), expectedHeadRevisionId: draft.revision.revisionId,
      target: { placementId: draft.placement.elementId, artifactId: saved.document.prototypeId, revisionId: draft.revision.revisionId, elementRevision: draft.placement.elementRevision }, document: { ...draft.revision.document, name: "Manually edited" }, resources: [] });
    assert.equal(edited.statusCode, 200, JSON.stringify(edited.body));
    assert.deepEqual(((await f.call("GET", `/generations/${saved.generationId}/drafts`)).body as Receipt).drafts, receipt.drafts, "original recovery receipt remains immutable after manual edits");
    await f.restart();
    assert.match(JSON.stringify((await f.call("GET", "/workspace")).body), /Manually edited/);
  } finally { await f.close(); }
});

test("active ownership and permission revocation fence native takeover without losing its candidate", { timeout: 120_000 }, async () => {
  const f = await fixture();
  const originalSave = PostgresGenerationRunStore.prototype.save;
  try {
    const saved = await f.failed("scene", "fenced-takeover"), path = `/generations/${saved.generationId}/takeover`, counts = f.counts();
    const scope = { tenantId: f.config.tenantId, projectId: f.config.projectId, boardId: f.config.boardId };
    const store = new PostgresGenerationRunStore(createPgSqlClient(f.pool)), run = (await store.get(scope, saved.generationId))!;
    const claimed = await store.claim({ ...scope, generationId: saved.generationId, prototypeId: run.prototypeId, actorId: owner.actorId, request: run.request });
    assert.equal((await f.call("POST", path, {})).statusCode, 409);
    await store.finish(scope, saved.generationId, claimed.token!, "interrupted");
    PostgresGenerationRunStore.prototype.save = async function(scope, id, token, update) {
      await originalSave.call(this, scope, id, token, update);
      if (id === saved.generationId && update.checkpoint?.progress.warnings?.some(warning => warning.code === "generation_native_manual_takeover")) {
        await f.pool.query("UPDATE project_membership SET role='viewer' WHERE project_id=$1 AND actor_id=$2", [scope.projectId, owner.actorId]);
      }
    };
    const revoked = await f.call("POST", path, {});
    assert.ok(revoked.statusCode >= 400, JSON.stringify(revoked.body));
    assert.equal((await f.pool.query("SELECT count(*)::int AS count FROM prototype_artifact WHERE artifact_id=$1", [saved.document.prototypeId])).rows[0].count, 0);
    assert.deepEqual((await store.get(scope, saved.generationId))?.checkpoint?.nativeDocument, saved.document);
    assert.deepEqual(f.counts(), counts);
  } finally { PostgresGenerationRunStore.prototype.save = originalSave; await f.close(); }
});

test("a lost takeover response after commit recovers the same manual draft after restart", { timeout: 120_000 }, async () => {
  const f = await fixture(), originalFinish = PostgresGenerationRunStore.prototype.finish;
  try {
    const saved = await f.failed("poster", "lost-takeover-response"), path = `/generations/${saved.generationId}/takeover`, counts = f.counts();
    PostgresGenerationRunStore.prototype.finish = async function(scope, id, token, status, failure) {
      if (id === saved.generationId && status === "completed") throw new Error("Controlled loss after the native placement transaction committed");
      return originalFinish.call(this, scope, id, token, status, failure);
    };
    assert.equal((await f.call("POST", path, {})).statusCode, 503);
    const committed = (await f.pool.query("SELECT status,progress,checkpoint FROM canvas_generation_run WHERE generation_id=$1", [saved.generationId])).rows[0];
    assert.equal(committed.status, "completed");
    assert.ok(committed.progress.warnings.some((warning: { code: string }) => warning.code === "generation_native_manual_takeover"));
    assert.deepEqual(committed.checkpoint.nativeDocument, saved.document);
    PostgresGenerationRunStore.prototype.finish = originalFinish;
    await f.restart();
    const replay = await f.call("POST", path, {});
    assert.equal(replay.statusCode, 201);
    const workspace = (await f.call("GET", "/workspace")).body as { prototypes: unknown[] };
    assert.equal(workspace.prototypes.length, 1);
    assert.deepEqual(((await f.call("POST", `/generations/${saved.generationId}/resume`, {})).body as Receipt).drafts, (replay.body as Receipt).drafts);
    assert.deepEqual(f.counts(), counts);
  } finally { PostgresGenerationRunStore.prototype.finish = originalFinish; await f.close(); }
});
