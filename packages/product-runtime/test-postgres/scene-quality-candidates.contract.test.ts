import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";
import { applyOperations, createEmptyDocument, identityTransform, inspectGlb } from "@societas/scene-core";
import { ARTIFACT_CLIENT_CAPABILITIES, collectArtifactResourceRefs, type ArtifactPlacementMutationResult, type SceneArtifactDocument } from "@societas/editable-artifact-contracts";
import { createPgSqlClient, PostgresEditableArtifactStore, PostgresPersistenceAdapter } from "@societas/persistence-postgres";
import type { CandidateRevision, CandidateSet } from "@societas/agent-contracts";
import type { DurableTaskAttempt } from "@societas/agent-lifecycle";
import { startTestPostgres } from "../../../scripts/test-support/postgres.js";
import { createPostgresRuntimeComposition, parseProductRuntimeConfig, ProductRuntime, type ProductRuntimeApiHandler, type ProductRequestIdentity } from "../src/index.js";
import { OpenAiPrototypeGenerationProvider } from "../src/prototype-generation-provider.js";

const owner: ProductRequestIdentity = { actorId: "google:quality-candidate-owner", email: "quality-candidate@example.com", displayName: "Quality candidate owner", authMethod: "google" };
const other: ProductRequestIdentity = { actorId: "google:quality-candidate-other", email: "quality-candidate-other@example.com", displayName: "Other owner", authMethod: "google" };
const selectedId = "d0000000-0000-4000-8000-000000000001", untouchedId = "d0000000-0000-4000-8000-000000000002";
function value<T>(response: { statusCode: number; body: unknown }, status = 200): T { assert.equal(response.statusCode, status, JSON.stringify(response.body)); return response.body as T; }

test("Scene quality candidates authorize new GLB bytes, reject expired or foreign uploads atomically and retain applied resources", { timeout: 120_000 }, async () => {
  const postgres = await startTestPostgres(), pool = new Pool({ connectionString: postgres.getConnectionUri() }), sql = createPgSqlClient(pool);
  const config = parseProductRuntimeConfig({ DATABASE_URL: postgres.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", WORKSPACE_OWNER_EMAILS: `${owner.email},${other.email}`, WORKER_IDLE_BACKOFF_MS: "20", RELAY_POLL_MS: "20" });
  const boards = new PostgresPersistenceAdapter(sql), artifacts = new PostgresEditableArtifactStore(sql);
  let workspace!: ProductRuntimeApiHandler, lifecycle!: ProductRuntimeApiHandler, candidate!: ProductRuntimeApiHandler, modelCalls = 0;
  const backgroundFailures: unknown[] = [];
  const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "https://model.example/v1", model: "quality-model", protocol: "openai-responses", timeoutMs: 2000, apiKey: "fixture-key", providerId: "quality-model-provider",
    fetchImpl: (async (_url, init) => {
      modelCalls++;
      const body = JSON.parse(String(init!.body)); assert.equal(body.model, "quality-model"); assert.match(body.input, /createQualityObject/);
      return new Response(JSON.stringify({ output: [{ content: [{ type: "output_text", text: JSON.stringify({ summary: "Add a walnut speaker to the selected group", operationsJson: JSON.stringify([
        { type: "createQualityObject", alias: "speaker", name: "Speaker", parentId: selectedId, position: [0, .1, 0], parts: [{ key: "body", geometry: { type: "rounded-box", size: [.12, .2, .08], radius: .006 }, material: { preset: "walnut" } }] },
        { type: "setMaterial", ids: ["$speaker.body"], patch: { roughness: .4 } },
      ]) }) }] }] }), { status: 200 });
    }) as typeof fetch });
  const composition = createPostgresRuntimeComposition(config, { async build(input) { workspace = input.workspaceHandler; lifecycle = input.handler; candidate = input.candidateHandler; return { async listen() {}, async close() {} }; } }, {
    accountModels: { async resolveRoute(actorId) { return actorId === owner.actorId ? { providerId: provider.id, modelOrAgentId: "quality-model" } : undefined; }, providerFor(actorId) { assert.equal(actorId, owner.actorId); return provider; } },
  });
  const runtime = new ProductRuntime({ ...composition, async buildLifecycle(current) {
    const active = await composition.buildLifecycle(current);
    return { ...active, worker: {
      async run() { try { await active.worker.run(); } catch (error) { backgroundFailures.push(error); throw error; } }, stop: () => active.worker.stop(),
    }, relay: {
      async run() { try { await active.relay.run(); } catch (error) { backgroundFailures.push(error); throw error; } }, stopAndDrain: () => active.relay.stopAndDrain(),
    } };
  } });
  const projectPath = (suffix: string) => `/api/projects/${config.projectId}${suffix}`;
  const createScene = async (id: string) => {
    const now = new Date().toISOString();
    const content = applyOperations(createEmptyDocument(), [selectedId, untouchedId].map((nodeId, index) => ({ type: "createNode" as const, id: nodeId, node: {
      kind: "group" as const, name: index === 0 ? "Selected group" : "Untouched group", parentId: null, order: index, visible: true, locked: false, transform: identityTransform(),
    } }))).document;
    const document: SceneArtifactDocument = { schemaVersion: 1, kind: "scene", prototypeId: id, name: "Quality candidate", createdAt: now, updatedAt: now, content };
    return value<ArtifactPlacementMutationResult>(await workspace({ method: "POST", path: projectPath(`/artifact-mutations?boardId=${config.boardId}`), artifactCapabilities: ARTIFACT_CLIENT_CAPABILITIES, body: {
      operation: "create", clientTimestamp: now, mutationId: `create-${id}`, document, resources: [], placement: { placementId: id, x: 0, y: 0, width: 400, height: 300 },
    } }, owner));
  };
  const prepare = async (created: ArtifactPlacementMutationResult, key: string) => {
    const board = (await boards.getLatestBoardSnapshot(config.boardId))!;
    const task = value<{ taskAttempt: DurableTaskAttempt }>(await lifecycle({ method: "POST", path: `/api/boards/${config.boardId}/agent-tasks`, body: {
      capability: "native-edit", structuredIntent: { goal: "Add a detailed walnut speaker inside the selected group", scope: "selection" },
      selectionProjection: { selectedElementIds: [created.placement!.id], selectedArtifactRevisionId: created.revision!.revisionId, selectedSemanticObjectIds: [selectedId], pinnedContextRevisionId: board.document.contextRevisionId, allowedOperationTypes: ["replaceArtifactRevision"] },
      contextRevisionId: board.document.contextRevisionId, baseBoardRevision: board.boardSequence, visibility: "private", idempotencyKey: key,
    } }, owner)).taskAttempt.task.task;
    for (let attempt = 0; ; attempt++) {
      assert.ifError(backgroundFailures[0]); assert.equal(runtime.isReady(), true);
      const state = value<{ taskAttempt: DurableTaskAttempt }>(await lifecycle({ method: "GET", path: `/api/boards/${config.boardId}/agent-tasks/${task.id}` }, owner)).taskAttempt;
      if (state.task.task.status === "ready") break;
      assert.ok(attempt < 400 && ["running", "queued"].includes(state.task.task.status), JSON.stringify(state)); await delay(25);
    }
    const set = value<{ candidateSets: CandidateSet[] }>(await lifecycle({ method: "GET", path: `/api/boards/${config.boardId}/agent-tasks/${task.id}/candidate-sets` }, owner)).candidateSets[0]!;
    const path = `/api/boards/${config.boardId}/candidate-sets/${set.id}`;
    return { board, path, apply: { method: "POST", path: `${path}/apply`, artifactCapabilities: ARTIFACT_CLIENT_CAPABILITIES, body: { idempotencyKey: `apply-${key}`, expectedBaseBoardSequence: board.boardSequence } } };
  };
  try {
    await runtime.start(); value(await workspace({ method: "GET", path: projectPath("/workspace") }, owner));
    for (const mode of ["valid", "expired", "foreign"] as const) {
      const artifactId = `quality-${mode}`, created = await createScene(artifactId), ready = await prepare(created, mode);
      value(await candidate({ method: "GET", path: `${ready.path}/preview` }, other), 404);
      value(await candidate(ready.apply, other), 404);
      const preview = value<{ preview: { verdict: string }; revisions: CandidateRevision[]; artifactDiffs: unknown[] }>(await candidate({ method: "GET", path: `${ready.path}/preview` }, owner));
      assert.equal(preview.preview.verdict, "clean"); assert.equal(preview.artifactDiffs.length, 1);
      const proposed = preview.revisions[0]!.proposedArtifactRevisions[0]!.proposedRevisionId;
      assert.equal(await artifacts.getRevision(proposed), undefined);
      const receipt = (await pool.query("SELECT upload_id,actor_id,content_hash,created_at,expires_at FROM artifact_resource_upload ORDER BY created_at DESC LIMIT 1")).rows[0];
      assert.equal(receipt.actor_id, config.agentActorId, "candidate uploads belong to the service actor whose apply transaction admits them");
      if (mode !== "valid") {
        if (mode === "expired") await pool.query("UPDATE artifact_resource_upload SET created_at='2020-01-01',expires_at='2020-01-02' WHERE upload_id=$1", [receipt.upload_id]);
        else await pool.query("UPDATE artifact_resource_upload SET actor_id=$1 WHERE upload_id=$2", [other.actorId, receipt.upload_id]);
        value(await candidate(ready.apply, owner), 404);
        assert.equal(await artifacts.getRevision(proposed), undefined, "rejected resource admission must not persist a native revision");
        assert.equal((await artifacts.getArtifact(artifactId))!.currentRevisionId, created.revision!.revisionId);
        assert.deepEqual(await boards.getLatestBoardSnapshot(config.boardId), ready.board, "rejected resource admission must not move the placement or advance the Board");
        assert.equal((await pool.query("SELECT count(*)::int AS n FROM artifact_revision_resource WHERE revision_id=$1", [proposed])).rows[0].n, 0);
        await pool.query("UPDATE artifact_resource_upload SET actor_id=$1,created_at=$2,expires_at=$3 WHERE upload_id=$4", [receipt.actor_id, receipt.created_at, receipt.expires_at, receipt.upload_id]);
      }
      const applied = value<{ result: { transactionId: string } }>(await candidate(ready.apply, owner));
      assert.ok(applied.result.transactionId); assert.equal((await artifacts.listArtifactRevisions(artifactId)).length, 2);
      const saved = (await artifacts.getRevision(proposed))!.document; assert.equal(saved.kind, "scene");
      const original = created.revision!.document; assert.equal(original.kind, "scene");
      assert.deepEqual(saved.content.scene.nodes[untouchedId], original.content.scene.nodes[untouchedId]);
      assert.deepEqual(saved.content.scene.nodes[selectedId], original.content.scene.nodes[selectedId]);
      assert.equal(Object.values(saved.content.scene.nodes).find(node => node.kind === "asset-instance")?.parentId, selectedId);
      const ref = collectArtifactResourceRefs(saved)[0]!; assert.equal(ref.hash, receipt.content_hash);
      const resourcePath = projectPath(`/artifact-resources/${encodeURIComponent(ref.hash)}?artifactId=${artifactId}&revisionId=${encodeURIComponent(proposed)}`);
      const bytes = value<Buffer>(await workspace({ method: "GET", path: resourcePath }, owner));
      assert.equal(bytes.length, ref.sizeBytes); assert.equal(`sha256:${createHash("sha256").update(bytes).digest("hex")}`, ref.hash);
      const glb = inspectGlb(bytes); assert.ok(glb.textureBytes > 0); assert.ok(glb.triangleCount > 12);
      assert.deepEqual((await pool.query("SELECT content_hash FROM artifact_revision_resource WHERE revision_id=$1", [proposed])).rows.map(row => row.content_hash), [ref.hash]);
      await pool.query("UPDATE artifact_resource_upload SET created_at='2020-01-01',expires_at='2020-01-02' WHERE upload_id=$1", [receipt.upload_id]);
      assert.deepEqual(value<Buffer>(await workspace({ method: "GET", path: resourcePath }, owner)), bytes, "applied revision bytes survive expiry of the temporary upload");
      assert.deepEqual(value(await candidate(ready.apply, owner)), applied, "failed admission leaves the idempotency key retryable and successful apply remains replayable");
    }
    assert.equal(modelCalls, 3);
  } finally { await runtime.stop(); await pool.end(); await postgres.stop(); }
});
