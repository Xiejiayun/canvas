import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { Pool } from "pg";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { createPgSqlClient } from "@societas/persistence-postgres";
import { parseProductRuntimeConfig } from "../src/config.js";
import { buildDocument, type PrototypeGenerationCheckpoint, type PrototypeGenerationInput } from "../src/prototype-generation-provider.js";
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

test("durable generation survives runtime replacement and the exact Board-commit/completion window, restores every page and fences stale resume", { timeout: 150_000 }, async () => {
  const database = await new PostgreSqlContainer("postgres:16.14-alpine3.24").start();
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
          savedCheckpoint = { version: 1, providerId: "recovery-contract", prototypeId: input.prototypeId, tasks: [{ id: "build", label: "Build pages", kind: "artifact", status: "complete", summary: "Created both coffee pages." }], document,
            progress: { steps: [{ id: "build", label: "Build pages", status: "complete" }], sources: [], pages, pagePreview: { pageId: page.id, document: { ...document, entrypoint: page.entrypoint } } } };
          await input.onCheckpoint?.(savedCheckpoint);
          input.onProgress?.(savedCheckpoint.progress);
        }
        throw new GenerationFailure("generation_provider_failed");
      } }; },
    },
  }));
  const call = (method: string, path: string, body?: unknown, identity = alice) => handlers.workspaceHandler({ method, path, ...(body === undefined ? {} : { body }) }, identity);
  let runtime = createRuntime();
  try {
    await runtime.start();
    const access = await call("GET", "/api/workspace-access");
    const projectId = (access.body as { projectId: string }).projectId;
    const prefix = `/api/projects/${encodeURIComponent(projectId)}`;
    const request = { idempotencyKey: "recover-coffee", intent: "Build the coffee brand story and stores website", kind: "web", purpose: "prototype", scope: "project", anchor: { x: 42, y: 84 } };
    const first = await call("POST", `${prefix}/generations`, request);
    assert.equal(first.statusCode, 502, JSON.stringify(first.body));
    const before = await call("GET", `${prefix}/workspace`);
    const run = (before.body as { boardId: string; generations: Array<{ generationId: string; canResume: boolean; status: string; pagePreviews: unknown[]; idempotencyKey: string }> }).generations[0]!;
    assert.equal(run.status, "failed"); assert.equal(run.canResume, true); assert.equal(run.pagePreviews.length, 2); assert.equal(run.idempotencyKey, request.idempotencyKey);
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
