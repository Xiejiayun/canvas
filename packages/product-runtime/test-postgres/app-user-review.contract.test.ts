import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";
import { generateDemoHtmlPrototype } from "@societas/prototype-artifacts";
import { createPgSqlClient, PostgresPrototypeArtifactStore, placementContentHash } from "@societas/persistence-postgres";
import { type AppUserReviewRequest, type AppUserReviewResult, type AppUserReviewState } from "@societas/editable-artifact-contracts";
import { startTestPostgres } from "../../../scripts/test-support/postgres.js";
import { createPostgresRuntimeComposition, parseProductRuntimeConfig, ProductRuntime, type ProductRuntimeApiHandler, type ProductRequestIdentity } from "../src/index.js";

const owner: ProductRequestIdentity = { actorId: "google:review-owner", email: "review-owner@example.com", displayName: "Human reviewer", authMethod: "google" };
const editor: ProductRequestIdentity = { actorId: "google:review-editor", email: "review-editor@example.com", displayName: "Editor", authMethod: "google" };
function value<T>(response: { statusCode: number; body: unknown }, status = 200): T { assert.equal(response.statusCode, status, JSON.stringify(response.body)); return response.body as T; }

test("App personal review requires interactive project editors and rechecks revoked access on replay", { timeout: 120_000 }, async () => {
  const postgres = await startTestPostgres(), pool = new Pool({ connectionString: postgres.getConnectionUri() });
  const config = parseProductRuntimeConfig({ DATABASE_URL: postgres.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", WORKSPACE_OWNER_EMAILS: owner.email, WORKER_IDLE_BACKOFF_MS: "20", RELAY_POLL_MS: "20" });
  let workspace!: ProductRuntimeApiHandler;
  const createRuntime = () => new ProductRuntime(createPostgresRuntimeComposition(config, { async build(input) { workspace = input.workspaceHandler; return { async listen() {}, async close() {} }; } }));
  let runtime = createRuntime();
  const path = `/api/projects/${config.projectId}`, now = new Date().toISOString();
  try {
    await runtime.start(); value(await workspace({ method: "GET", path: `${path}/workspace?boardId=${config.boardId}` }, owner));
    const document = generateDemoHtmlPrototype({ kind: "web", prototypeId: "review-app", intent: "A booking proposal", now });
    const artifact = { artifactId: document.prototypeId, projectId: config.projectId, kind: "html" as const, currentRevisionId: "app-r1", createdBy: owner.actorId, createdAt: now };
    const revision = { artifactId: artifact.artifactId, projectId: config.projectId, revisionId: "app-r1", revisionNumber: 1, status: "draft" as const, document, contentHash: placementContentHash(document), createdBy: owner.actorId, createdAt: now };
    await new PostgresPrototypeArtifactStore(createPgSqlClient(pool)).saveArtifactRevision(artifact, revision);
    const request: AppUserReviewRequest = { schemaVersion: 1, artifactId: artifact.artifactId, revisionId: revision.revisionId, sourceContentHash: revision.contentHash,
      mutationId: "personal-decision", expectedReviewId: null, decision: "ready", note: "Checked the saved App" };
    const post = (identity: ProductRequestIdentity, body: unknown = request) => workspace({ method: "POST", path: `${path}/app-user-reviews`, body }, identity);
    const get = (identity: ProductRequestIdentity, suffix = "") => workspace({ method: "GET", path: `${path}/app-user-reviews?artifactId=review-app&revisionId=${request.revisionId}${suffix}` }, identity);
    assert.equal(value<AppUserReviewState>(await get(owner)).latest, null);
    value(await post(owner, { ...request, actorId: editor.actorId }), 400);
    value(await post(owner, { ...request, actorDisplayName: "Forged" }), 400);
    value(await post(owner, { ...request, createdAt: now }), 400);
    value(await get(owner, "&artifactId=other"), 400);
    const acceptedResponse = await post(owner), accepted = value<AppUserReviewResult>(acceptedResponse);
    assert.equal(accepted.review.actorId, owner.actorId); assert.equal(accepted.review.actorDisplayName, owner.displayName);
    assert.equal(acceptedResponse.headers?.["cache-control"], "no-store");
    assert.deepEqual(value<AppUserReviewResult>(await post(owner)), { ...accepted, replayed: true });
    await runtime.stop(); runtime = createRuntime(); await runtime.start();
    assert.deepEqual(value<AppUserReviewState>(await get(owner)).latest, accepted.review);
    await pool.query("INSERT INTO project_membership (tenant_id,project_id,actor_id,email,normalized_email,display_name,role,created_by,created_at,updated_by,updated_at) VALUES ($1,$2,$3,$4,$4,$5,'editor',$6,$7,$6,$7)", [config.tenantId, config.projectId, editor.actorId, editor.email, editor.displayName, owner.actorId, now]);
    assert.equal(value<AppUserReviewState>(await get(editor)).latest, null);
    const editorDecision = value<AppUserReviewResult>(await post(editor)); assert.notEqual(editorDecision.review.reviewId, accepted.review.reviewId);
    const service: ProductRequestIdentity = { actorId: config.agentActorId, displayName: "Service", email: "service@example.com", authMethod: "service" };
    assert.equal(value<{ rejection: { code: string } }>(await post(service), 403).rejection.code, "app_review_user_required");
    await pool.query("INSERT INTO project_api_token (tenant_id,project_id,token_id,token_hash,name,scope,created_by,created_at,expires_at) VALUES ($1,$2,'review-token',$3,'Review fixture','write',$4,clock_timestamp(),clock_timestamp()+interval '1 day')", [config.tenantId, config.projectId, `sha256:${"a".repeat(64)}`, owner.actorId]);
    const token: ProductRequestIdentity = { ...owner, authMethod: "api_token", apiTokenId: "review-token", apiTokenProjectId: config.projectId, apiTokenScope: "write" };
    assert.deepEqual(value<AppUserReviewState>(await get(token)).latest, accepted.review);
    assert.equal(value<{ rejection: { code: string } }>(await post(token), 403).rejection.code, "app_review_user_required");
    // The outer request can still see the old committed membership. The write
    // transaction must wait for the real row lock, then reject both new work
    // and an exact retry after the revocation commits.
    for (const input of [request, { ...request, mutationId: "revoked-new-decision", expectedReviewId: editorDecision.review.reviewId, decision: "needs_changes", note: "A concurrent edit" }]) {
      await pool.query("UPDATE project_membership SET role='editor' WHERE tenant_id=$1 AND project_id=$2 AND actor_id=$3", [config.tenantId, config.projectId, editor.actorId]);
      const revocation = await pool.connect();
      let committed = false, pending: Promise<PromiseSettledResult<Awaited<ReturnType<typeof post>>>[]> | undefined;
      try {
        await revocation.query("BEGIN");
        await revocation.query("UPDATE project_membership SET role='viewer' WHERE tenant_id=$1 AND project_id=$2 AND actor_id=$3", [config.tenantId, config.projectId, editor.actorId]);
        pending = Promise.allSettled([post(editor, input)]);
        const deadline = Date.now() + 15_000;
        while (true) {
          const waiting = await pool.query("SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query=$1", ["SELECT role FROM project_membership WHERE tenant_id = $1 AND project_id = $2 AND actor_id = $3 FOR SHARE"]);
          if (waiting.rowCount === 1) break;
          assert.ok(Date.now() < deadline, "review transaction must wait for the revocable membership lock");
          await delay(20);
        }
        await revocation.query("COMMIT"); committed = true;
        const [result] = await pending;
        assert.equal(result!.status, "fulfilled");
        if (result!.status === "fulfilled") value(result!.value, 403);
      } finally {
        if (!committed) await revocation.query("ROLLBACK");
        revocation.release();
        await pending;
      }
    }
    value(await post(editor), 403);
    assert.deepEqual(value<AppUserReviewState>(await get(editor)).latest, editorDecision.review);
    await pool.query("DELETE FROM project_membership WHERE tenant_id=$1 AND project_id=$2 AND actor_id=$3", [config.tenantId, config.projectId, editor.actorId]);
    value(await get(editor), 404); value(await post(editor), 404);
    assert.equal(Number((await pool.query("SELECT count(*) FROM native_user_review")).rows[0].count), 2);
  } finally { await runtime.stop(); await pool.end(); await postgres.stop(); }
});
