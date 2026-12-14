import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { Pool } from "pg";
import { startTestPostgres } from "../../../scripts/test-support/postgres.js";
import { createPgSqlClient } from "@societas/persistence-postgres";
import { parseProductRuntimeConfig } from "../src/config.js";
import { buildDocument, type PrototypeGenerationCheckpoint, type PrototypeGenerationInput, type PrototypeGenerationProgress } from "../src/prototype-generation-provider.js";
import { GenerationFailure } from "../src/generation-failure.js";
import { GenerationRunError, PostgresGenerationRunStore } from "../src/generation-run-store.js";
import { createPostgresRuntimeComposition, type PostgresRuntimeHttpFactory } from "../src/postgres-runtime.js";
import { ProductRuntime } from "../src/runtime.js";
import type { ProductRequestIdentity } from "../src/google-auth-store.js";

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
}

const progressWithSkippedSearch: PrototypeGenerationProgress = {
  steps: [{ id: "search", label: "Search references", status: "skipped" }, { id: "build", label: "Build pages", status: "complete" }],
  sources: [],
  warnings: [{ code: "generation_web_search_incomplete", message: "Web search did not complete. Online information could not be verified.", stepId: "search" }],
};

test("durable generation survives runtime replacement and the exact Board-commit/completion window, restores every page and fences stale resume", { timeout: 150_000 }, async () => {
  const database = await startTestPostgres();
  const config = parseProductRuntimeConfig({ DATABASE_URL: database.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", WORKSPACE_OWNER_EMAILS: "legacy@example.com", WORKER_IDLE_BACKOFF_MS: "20", RELAY_POLL_MS: "20" });
  const pool = new Pool({ connectionString: database.getConnectionUri() });
  const sql = createPgSqlClient(pool);
  const alice: ProductRequestIdentity = { actorId: "google:recovery-alice", email: "recovery-alice@example.com", displayName: "Alice", authMethod: "google" };
  const bob: ProductRequestIdentity = { actorId: "google:recovery-bob", email: "recovery-bob@example.com", displayName: "Bob", authMethod: "google" };
  let handlers!: Parameters<PostgresRuntimeHttpFactory["build"]>[0];
  let calls = 0;
  let firstInput: PrototypeGenerationInput | undefined;
  let savedCheckpoint: PrototypeGenerationCheckpoint | undefined;
  const createRuntime = () => new ProductRuntime(createPostgresRuntimeComposition(config, { async build(input) { handlers = input; return { async listen() {}, async close() {} }; } }, {
    accountModels: {
      async resolveRoute() { return { providerId: "recovery-contract", modelOrAgentId: "fixture-model" }; },
      providerFor() { return { id: "recovery-contract", async generate(input) {
        calls++;
        if (calls > 1) {
          assert.deepEqual(input.resumeCheckpoint, savedCheckpoint);
          assert.deepEqual(input.promptContext, firstInput?.promptContext, "Resume must use the originally pinned context.");
          assert.equal(input.now, firstInput?.now, "Resume must retain artifact creation identity.");
          return { providerId: "recovery-contract", document: savedCheckpoint!.document!, progress: savedCheckpoint!.progress };
        }
        firstInput = input;
        const document = buildDocument({ name: "Recovered coffee website", preset: "web", defaultViewport: { width: 1280, height: 800 }, entrypoint: "index.html", files: [
          { path: "index.html", content: '<!doctype html><html><head><title>Coffee</title></head><body><h1>Our coffee story</h1><a href="stores.html">Stores</a></body></html>' },
          { path: "stores.html", content: '<!doctype html><html><head><title>Stores</title></head><body><h1>Find our stores</h1><a href="index.html">Home</a></body></html>' },
        ] }, input);
        assert.equal(document.kind, "html");
        const pages = [{ id: "home", title: "Home", entrypoint: "index.html", status: "complete" as const }, { id: "stores", title: "Stores", entrypoint: "stores.html", status: "complete" as const }];
        for (const page of pages) {
          savedCheckpoint = { version: 1, providerId: "recovery-contract", prototypeId: input.prototypeId, tasks: [{ id: "search", label: "Search references", kind: "web-search", status: "skipped", summary: "Search unavailable; continued from the request." }, { id: "build", label: "Build pages", kind: "artifact", status: "complete", summary: "Created both coffee pages." }], document,
            progress: { ...progressWithSkippedSearch, pages, pagePreview: { pageId: page.id, document: { ...document, entrypoint: page.entrypoint } } } };
          await input.onCheckpoint?.(savedCheckpoint);
          input.onProgress?.(savedCheckpoint.progress);
        }
        throw new GenerationFailure("generation_session_failed", {
          provider: "copilot-sdk", model: "fixture-model", stage: "session", operation: "session_event",
          errorCategory: "rate_limit", providerErrorCode: "user_model_rate_limited", httpStatus: 429,
        });
      } }; },
    },
  }));
  let claims = 0;
  const call = (method: string, path: string, body?: unknown, identity = alice) => handlers.workspaceHandler(
    { method, path, ...(body === undefined ? {} : { body }) }, identity, undefined, undefined, undefined, () => { claims++; });
  let runtime = createRuntime();
  try {
    await runtime.start();
    const access = await call("GET", "/api/workspace-access");
    const projectId = (access.body as { projectId: string }).projectId;
    const prefix = `/api/projects/${encodeURIComponent(projectId)}`;
    const request = { idempotencyKey: "recover-coffee", intent: "Build the coffee brand story and stores website", kind: "web", purpose: "prototype", scope: "project", anchor: { x: 42, y: 84 } };
    const first = await call("POST", `${prefix}/generations`, request);
    assert.equal(first.statusCode, 502, JSON.stringify(first.body));
    assert.equal(claims, 1);
    const savedFailure = (first.body as { rejection: unknown }).rejection;
    const before = await call("GET", `${prefix}/workspace`);
    const run = (before.body as { boardId: string; generations: Array<{ generationId: string; canResume: boolean; status: string; pagePreviews: unknown[]; idempotencyKey: string; progress: PrototypeGenerationProgress }> }).generations[0]!;
    assert.equal(run.status, "failed"); assert.equal(run.canResume, true); assert.equal(run.pagePreviews.length, 2); assert.equal(run.idempotencyKey, request.idempotencyKey);
    assert.equal((run as unknown as { hasCheckpoint: boolean }).hasCheckpoint, true);
    assert.equal("checkpoint" in run, false, "The public view exposes checkpoint availability, not raw provider state.");
    const catalog = await call("GET", `${prefix}/canvases`);
    const unfinished = (catalog.body as { canvases: Array<{ prototypeCount: number; generationActivity: unknown }> }).canvases;
    assert.equal(unfinished.length, 1, "A legacy canvas with no final artifact must remain discoverable.");
    assert.equal(unfinished[0]?.prototypeCount, 0);
    assert.deepEqual(unfinished[0]?.generationActivity, { running: 0, interrupted: 0, failed: 1 });
    assert.equal((await call("GET", `${prefix}/canvases`, undefined, bob)).statusCode, 404);
    assert.deepEqual(run.progress.warnings, progressWithSkippedSearch.warnings);
    assert.deepEqual(run.progress.steps, progressWithSkippedSearch.steps);
    assert.deepEqual((run as unknown as { failure: unknown }).failure, savedFailure, "The workspace must expose the same sanitized failure metadata as the generation response.");
    const generationId = run.generationId;
    assert.equal((await call("POST", `${prefix}/generations/${encodeURIComponent(generationId)}/resume`, {}, bob)).statusCode, 404);
    assert.equal((await call("POST", `${prefix}/generations`, { ...request, intent: "Changed identity" })).statusCode, 409);
    await runtime.stop();

    // An ungracefully terminated server leaves a running row until its lease expires.
    await pool.query("UPDATE canvas_generation_run SET status = 'running', owner_token = 'dead-process', lease_expires_at = clock_timestamp() - interval '1 second' WHERE generation_id = $1", [generationId]);
    runtime = createRuntime(); await runtime.start();
    const reopened = await call("GET", `${prefix}/workspace`);
    const recovered = (reopened.body as { generations: Array<{ status: string; canResume: boolean; pagePreviews: unknown[] }> }).generations[0]!;
    assert.equal(recovered.status, "interrupted"); assert.equal(recovered.canResume, true); assert.deepEqual(recovered.pagePreviews, run.pagePreviews);
    const scope = { tenantId: config.tenantId, projectId, boardId: (before.body as { boardId: string }).boardId };
    const store = new PostgresGenerationRunStore(sql);
    const restored = await store.get(scope, generationId);
    assert.ok(restored);
    assert.deepEqual(restored.failure, savedFailure, "Safe diagnostic classification must survive persistence and runtime replacement.");
    const resumedClaim = await store.claim({ ...scope, generationId, prototypeId: restored.prototypeId, actorId: alice.actorId, request: restored.request });
    assert.deepEqual(resumedClaim.run.checkpoint, savedCheckpoint, "A fresh store claim must retain skipped tasks, warnings, and saved page state.");
    assert.deepEqual(resumedClaim.run.progress?.warnings, progressWithSkippedSearch.warnings);
    await store.finish(scope, generationId, resumedClaim.token!, "interrupted");
    const originalCommit = PostgresGenerationRunStore.prototype.commitDraft;
    let committedToken: string | undefined;
    let committedDraft: Parameters<PostgresGenerationRunStore["commitDraft"]>[3] | undefined;
    try {
      // Stop execution exactly after the real transaction commits, so the
      // handler never reaches finish(completed). The process-local failure
      // cleanup must also be unable to downgrade this completed transaction.
      PostgresGenerationRunStore.prototype.commitDraft = async function(scope, id, token, draft) {
        const result = await originalCommit.call(this, scope, id, token, draft);
        assert.notEqual(result?.status, "conflict");
        committedToken = token;
        committedDraft = structuredClone(draft);
        throw new Error("Injected process exit immediately after Board commit");
      };
      const resumed = await call("POST", `${prefix}/generations/${encodeURIComponent(generationId)}/resume`, {});
      assert.equal(resumed.statusCode, 503, JSON.stringify(resumed.body)); assert.equal(calls, 2);
    } finally { PostgresGenerationRunStore.prototype.commitDraft = originalCommit; }
    assert.ok(committedToken);
    assert.equal((await store.get(scope, generationId))?.status, "completed", "The Board and generation completion must commit atomically, before finish is called.");
    assert.deepEqual((await store.get(scope, generationId))?.progress?.warnings, progressWithSkippedSearch.warnings);
    await runtime.stop(); runtime = createRuntime(); await runtime.start();
    const reopenedAfterCommit = await call("GET", `${prefix}/workspace`);
    const reopenedView = reopenedAfterCommit.body as { prototypes: unknown[]; generations: Array<{ status: string; canResume: boolean }> };
    assert.equal(reopenedView.prototypes.length, 1);
    assert.equal(reopenedView.generations[0]?.status, "completed", "A new server must restore the result as completed immediately, without waiting for a lease or requiring a hidden Resume action.");
    assert.equal(reopenedView.generations[0]?.canResume, false);
    const completionTime = (await store.get(scope, generationId))?.updatedAt;
    await store.finish(scope, generationId, committedToken, "completed");
    await store.finish(scope, generationId, committedToken, "completed");
    assert.equal((await store.get(scope, generationId))?.updatedAt, completionTime, "Same-token completion acknowledgements are idempotent.");
    await assert.rejects(store.finish(scope, generationId, "another-owner", "completed"), /taken over/);
    await assert.rejects(store.finish(scope, generationId, committedToken, "interrupted"), /taken over/);
    const replay = await call("POST", `${prefix}/generations/${encodeURIComponent(generationId)}/resume`, {});
    assert.equal(replay.statusCode, 201); assert.equal(calls, 2, "A completed resume must never invoke the model twice.");
    assert.equal(claims, 2, "Only the initial generation and its live resume acquired leases, not denials, conflicts or replays.");
    const completed = await call("GET", `${prefix}/workspace`);
    const view = completed.body as { prototypes: unknown[]; generations: Array<{ status: string; canResume: boolean }> };
    assert.equal(view.prototypes.length, 1); assert.equal(view.generations[0]?.status, "completed"); assert.equal(view.generations[0]?.canResume, false);

    const claimInput = { ...scope, generationId: "generation:fencing", prototypeId: "artifact:fencing", actorId: alice.actorId, request: { ...request, idempotencyKey: "fencing" } };
    const claim = await store.claim(claimInput);
    await assert.rejects(store.claim(claimInput), (error: unknown) => error instanceof GenerationRunError && error.code === "generation_already_running");
    await pool.query("UPDATE canvas_generation_run SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE generation_id = $1", [claimInput.generationId]);
    const replacement = await new PostgresGenerationRunStore(sql).claim(claimInput);
    assert.notEqual(replacement.token, claim.token);
    await assert.rejects(store.save(scope, claimInput.generationId, claim.token!, { progress: { steps: [], sources: [] } }), /taken over/);
    await assert.rejects(store.commitDraft(scope, claimInput.generationId, claim.token!, {}), /taken over/);
    await assert.rejects(store.finish(scope, claimInput.generationId, claim.token!, "completed"), /taken over/);
    assert.equal((await store.get(scope, claimInput.generationId))?.status, "running");
    assert.equal(await store.get({ ...scope, boardId: "other-board" }, claimInput.generationId), undefined);
    assert.ok(committedDraft?.board);
    assert.ok(committedDraft.revision);
    const conflictingArtifactId = "artifact:rollback-placement", conflictingRevisionId = "revision:rollback-placement";
    const conflictingDocument = { ...committedDraft.revision.revision.document, prototypeId: conflictingArtifactId };
    const conflicting = await store.commitDraft(scope, claimInput.generationId, replacement.token!, {
      revision: {
        artifact: { ...committedDraft.revision.artifact, artifactId: conflictingArtifactId, currentRevisionId: conflictingRevisionId },
        revision: { ...committedDraft.revision.revision, artifactId: conflictingArtifactId, revisionId: conflictingRevisionId, document: conflictingDocument, contentHash: createHash("sha256").update(canonical(conflictingDocument)).digest("hex") },
      },
      board: {
        command: { ...committedDraft.board.command, commandId: "command:stale-placement", idempotencyKey: "stale-placement" },
        context: { ...committedDraft.board.context, transactionId: "transaction:stale-placement", snapshotId: "snapshot:stale-placement", outboxEventId: "outbox:stale-placement" },
      },
    });
    assert.equal(conflicting?.status, "conflict");
    assert.equal((await pool.query("SELECT artifact_id FROM prototype_artifact WHERE artifact_id = $1", [conflictingArtifactId])).rowCount, 0, "A Board conflict must roll back its newly inserted artifact.");
    assert.equal((await pool.query("SELECT revision_id FROM prototype_artifact_revision WHERE revision_id = $1", [conflictingRevisionId])).rowCount, 0, "A Board conflict must roll back its newly inserted revision.");
    assert.equal((await store.get(scope, claimInput.generationId))?.status, "running", "A rejected Board transaction must never mark a generation completed.");
    await store.finish(scope, claimInput.generationId, replacement.token!, "failed", { code: "generation_placement_conflict", message: "Placement needs a retry." });
    assert.equal((await store.get(scope, claimInput.generationId))?.status, "failed");
  } finally { await runtime.stop(); await pool.end(); await database.stop(); }
});

test("detached observers do not block PostgreSQL commits, while save failure, lease loss and revoked access do", { timeout: 150_000 }, async () => {
  const database = await startTestPostgres();
  const config = parseProductRuntimeConfig({ DATABASE_URL: database.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", WORKSPACE_OWNER_EMAILS: "legacy@example.com", WORKER_IDLE_BACKOFF_MS: "20", RELAY_POLL_MS: "20" });
  const pool = new Pool({ connectionString: database.getConnectionUri() });
  const store = new PostgresGenerationRunStore(createPgSqlClient(pool));
  const actor: ProductRequestIdentity = { actorId: "google:observer-alice", email: "observer-alice@example.com", displayName: "Alice", authMethod: "google" };
  let handlers!: Parameters<PostgresRuntimeHttpFactory["build"]>[0];
  let scenario: "observer" | "save" | "lease" | "revoked" = "observer";
  let projectId: string;
  const runtime = new ProductRuntime(createPostgresRuntimeComposition(config, { async build(input) { handlers = input; return { async listen() {}, async close() {} }; } }, {
    accountModels: {
      async resolveRoute() { return { providerId: "observer-contract", modelOrAgentId: "fixture-model" }; },
      providerFor() { return { id: "observer-contract", async generate(input) {
        const document = buildDocument({ name: "Available draft", preset: "web", defaultViewport: { width: 1280, height: 800 }, entrypoint: "index.html", files: [
          { path: "index.html", content: '<!doctype html><html><head><title>Draft</title></head><body><h1>Available draft</h1></body></html>' },
        ] }, input);
        if (scenario === "lease") {
          const takenOver = await pool.query("UPDATE canvas_generation_run SET owner_token = 'replacement-owner', lease_expires_at = clock_timestamp() + interval '1 minute' WHERE prototype_id = $1 AND status = 'running'", [input.prototypeId]);
          assert.equal(takenOver.rowCount, 1);
        }
        if (scenario === "revoked") {
          const changed = await pool.query("UPDATE project_membership SET role = 'viewer' WHERE tenant_id = $1 AND project_id = $2 AND actor_id = $3", [config.tenantId, projectId, actor.actorId]);
          assert.equal(changed.rowCount, 1);
        }
        input.onProgress?.(progressWithSkippedSearch);
        return { providerId: "observer-contract", document, progress: progressWithSkippedSearch };
      } }; },
    },
  }));
  const call = (method: string, path: string, body?: unknown, observer?: (progress: PrototypeGenerationProgress) => void) => handlers.workspaceHandler({ method, path, ...(body === undefined ? {} : { body }) }, actor, undefined, observer);
  try {
    await runtime.start();
    const access = await call("GET", "/api/workspace-access");
    assert.equal(access.statusCode, 200);
    projectId = (access.body as { projectId: string }).projectId;
    const prefix = `/api/projects/${encodeURIComponent(projectId)}`;
    const request = () => ({ idempotencyKey: `${scenario}-contract`, intent: "Build the available draft", kind: "web", scope: "project", anchor: { x: 42, y: 84 } });
    const observedProgress: PrototypeGenerationProgress[] = [];
    const observedSavedProgress: Promise<unknown>[] = [];
    const completed = await call("POST", `${prefix}/generations`, request(), progress => {
      observedProgress.push(structuredClone(progress));
      observedSavedProgress.push(pool.query("SELECT progress FROM canvas_generation_run WHERE request ->> 'idempotencyKey' = 'observer-contract'").then(result => assert.deepEqual(result.rows[0]?.progress, progressWithSkippedSearch, "Progress must already be saved when an observer runs.")));
      throw new Error("The progress client disconnected");
    });
    assert.equal(completed.statusCode, 201, JSON.stringify(completed.body));
    assert.ok(observedProgress.length > 0);
    for (const progress of observedProgress) assert.deepEqual(progress, progressWithSkippedSearch);
    await Promise.all(observedSavedProgress);
    const completedBody = completed.body as { boardId: string; generation: { generationId: string }; drafts: unknown[] };
    const scope = { tenantId: config.tenantId, projectId, boardId: completedBody.boardId };
    const saved = await store.get(scope, completedBody.generation.generationId);
    assert.equal(saved?.status, "completed");
    assert.deepEqual(saved?.progress, progressWithSkippedSearch);
    assert.equal(completedBody.drafts.length, 1);
    const beforeFailures = await call("GET", `${prefix}/workspace`);
    assert.equal((beforeFailures.body as { prototypes: unknown[] }).prototypes.length, 1, "The observer failure must not prevent the actual Board placement.");

    // Reject the real SQL progress UPDATE, without replacing the store's save method.
    await pool.query("ALTER TABLE canvas_generation_run ADD CONSTRAINT reject_contract_progress CHECK (request ->> 'idempotencyKey' <> 'save-contract' OR progress IS NULL)");
    scenario = "save";
    const saveFailure = await call("POST", `${prefix}/generations`, request());
    assert.equal(saveFailure.statusCode, 503, JSON.stringify(saveFailure.body));
    const failedSave = (await store.list(scope)).find(run => run.request["idempotencyKey"] === "save-contract");
    assert.equal(failedSave?.status, "interrupted");
    assert.equal(failedSave?.progress, undefined);
    assert.equal(failedSave?.checkpoint, undefined);
    await pool.query("ALTER TABLE canvas_generation_run DROP CONSTRAINT reject_contract_progress");

    scenario = "lease";
    const leaseFailure = await call("POST", `${prefix}/generations`, request());
    assert.equal(leaseFailure.statusCode, 409, JSON.stringify(leaseFailure.body));
    assert.equal((leaseFailure.body as { rejection: { code: string } }).rejection.code, "generation_lease_lost");
    const takenOver = await pool.query("SELECT status, owner_token, progress FROM canvas_generation_run WHERE request ->> 'idempotencyKey' = 'lease-contract'");
    assert.deepEqual(takenOver.rows[0], { status: "running", owner_token: "replacement-owner", progress: null }, "A stale execution must not overwrite the replacement owner's progress or state.");
    scenario = "revoked";
    const revoked = await call("POST", `${prefix}/generations`, request());
    assert.equal(revoked.statusCode, 403, JSON.stringify(revoked.body));
    assert.equal((revoked.body as { rejection: { code: string } }).rejection.code, "project_write_forbidden");
    const stopped = (await store.list(scope)).find(run => run.request["idempotencyKey"] === "revoked-contract");
    assert.equal(stopped?.status, "interrupted");
    assert.ok(stopped?.hasCheckpoint);
    const afterFailures = await call("GET", `${prefix}/workspace`);
    assert.equal((afterFailures.body as { prototypes: unknown[] }).prototypes.length, 1);
    assert.equal((await pool.query("SELECT COUNT(*)::int AS count FROM prototype_artifact WHERE project_id = $1", [projectId])).rows[0]?.count, 1, "Persistence and lease failures must not commit artifacts.");
  } finally { await runtime.stop(); await pool.end(); await database.stop(); }
});
