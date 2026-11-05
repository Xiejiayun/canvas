import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Pool } from "pg";
import { ARTIFACT_CLIENT_CAPABILITIES, collectArtifactResourceRefs, type ArtifactPlacementMutationResult, type EditableArtifactRevisionRecord } from "@societas/editable-artifact-contracts";
import { startTestPostgres } from "../../../scripts/test-support/postgres.js";
import { nativeVariantSource } from "../../../scripts/test-support/native-variant-source.js";
import { createPostgresRuntimeComposition, parseProductRuntimeConfig, ProductRuntime, type ProductRuntimeApiHandler, type ProductRequestIdentity } from "../src/index.js";
import type { NativeArtifactEditInput } from "../src/native-artifact-edit-provider.js";
import { nativeSceneAppearanceContext } from "../src/native-scene-appearance-context.js";
import { NativeExportRenderError } from "../src/native-export-renderer.js";

const owner: ProductRequestIdentity = { actorId: "google:native-variants", email: "native-variants@example.invalid", displayName: "Native variants", authMethod: "google" };
const other: ProductRequestIdentity = { actorId: "google:other-variants", email: "other-variants@example.invalid", displayName: "Other", authMethod: "google" };
type Receipt = { generation: { generationId: string; completion?: string }; drafts: { revision: EditableArtifactRevisionRecord; placement: { elementId: string; elementRevision: number } }[] };
function value<T>(response: { statusCode: number; body: unknown }, status = 200): T { assert.equal(response.statusCode, status, JSON.stringify(response.body)); return response.body as T; }

for (const kind of ["poster", "scene"] as const) test(`${kind} saved-source variants retain resources, lineage and recovery under real PostgreSQL`, { timeout: 120_000 }, async () => {
  const database = await startTestPostgres();
  const config = parseProductRuntimeConfig({ DATABASE_URL: database.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", ENABLED_MODEL_IDS: "variant-one,variant-two", WORKSPACE_OWNER_EMAILS: owner.email, WORKER_IDLE_BACKOFF_MS: "20", RELAY_POLL_MS: "20" });
  const pool = new Pool({ connectionString: database.getConnectionUri() });
  const fixture = await nativeVariantSource(kind);
  const calls: NativeArtifactEditInput[] = [];
  let handler!: ProductRuntimeApiHandler, outage = false, renders = 0, revokeOnRender = false;
  const createRuntime = () => new ProductRuntime(createPostgresRuntimeComposition(config, { async build(input) { handler = input.workspaceHandler; return { async listen() {}, async close() {} }; } }, {
    accountModels: { async resolveRoute() { return { providerId: "variant-provider", modelOrAgentId: "variant-one" }; }, providerFor() { return {
      id: "variant-provider", async generate() { throw new Error("must use native operations"); }, async editNative(input) {
        calls.push(input);
        if (kind === "scene") {
          const appearance = JSON.parse(await nativeSceneAppearanceContext(input));
          assert.equal(appearance.omittedAssets, 0);
          assert.deepEqual(appearance.assets.map((asset: { role: string; status: string }) => [asset.role, asset.status]), [["pinned", "verified"], ["original", "verified"]]);
        }
        return { document: { ...input.document, name: `Alternative ${input.modelId}` }, providerId: "variant-provider", summary: "Controlled name change preserving native source" };
      },
    }; } },
    nativeExportRenderer: { async render({ source, job }) {
      renders++;
      const saved = (await pool.query("SELECT checkpoint FROM canvas_generation_run WHERE prototype_id=$1", [source.document.prototypeId])).rows[0];
      assert.deepEqual(saved.checkpoint.nativeDocument, source.document);
      assert.equal(source.resources.length, fixture.resources.length);
      for (const item of source.resources) assert.deepEqual(item.bytes, fixture.resources.find(original => original.resource.hash === item.resource.hash)!.bytes);
      assert.match(job.resourceManifestHash, /^sha256:/);
      if (outage) throw new NativeExportRenderError("native_render_timeout", "controlled outage");
      if (revokeOnRender) await pool.query("UPDATE project_membership SET role='viewer' WHERE project_id=$1 AND actor_id=$2", [config.projectId, owner.actorId]);
      return { bytes: new Uint8Array(), result: { filename: "fixture.png", mediaType: "image/png", sizeBytes: 0, contentHash: "fixture", rendererVersion: "controlled-persistence-only", widthPx: 100, heightPx: 100 }, contentInspection: { visiblePixels: 1000, totalPixels: 10000 } };
    } },
  }));
  let runtime = createRuntime();
  const call = (method: string, suffix: string, body?: unknown, actor = owner, boardId = config.boardId) => handler({ method, path: `/api/projects/${config.projectId}${suffix}${suffix.startsWith("/artifact-resource") ? "" : `${suffix.includes("?") ? "&" : "?"}boardId=${boardId}`}`, ...(body === undefined ? {} : { body }), artifactCapabilities: ARTIFACT_CLIENT_CAPABILITIES }, actor);
  const restart = async () => { await runtime.stop(); runtime = createRuntime(); await runtime.start(); };
  try {
    await runtime.start(); value(await call("GET", "/workspace"));
    for (const [index, item] of fixture.resources.entries()) value(await call("POST", "/artifact-resource-uploads", { schemaVersion: 1, uploadId: `source-${index}`, resource: item.resource, dataBase64: Buffer.from(item.bytes).toString("base64") }), 201);
    const seeded = value<ArtifactPlacementMutationResult>(await call("POST", "/artifact-mutations", { operation: "create", mutationId: "source", clientTimestamp: fixture.document.createdAt, document: fixture.document,
      resources: fixture.resources.map((item, index) => ({ hash: item.resource.hash, source: { kind: "upload", uploadId: `source-${index}` } })), placement: { placementId: "source-placement", x: 0, y: 0, width: 540, height: 720 } }));
    const base = seeded.revision!;
    assert.ok(base.document.kind === "poster" || base.document.kind === "scene");
    const request = { idempotencyKey: "variant-first", intent: "Keep the saved content and assets, create an alternative", kind, scope: "prototype", variantBaseRevisionId: base.revisionId, modelId: "variant-one", anchor: { x: 600, y: 0 } };
    value(await call("POST", "/generations", { ...request, kind: kind === "poster" ? "scene" : "poster", idempotencyKey: "wrong-kind" }), 409);
    value(await call("POST", "/generations", { ...request, variantBaseRevisionId: "missing", idempotencyKey: "missing" }), 409);
    const otherCanvas = randomUUID();
    value(await call("POST", "/canvases", { canvasId: otherCanvas, title: "No source placement", intent: "" }), 201);
    value(await call("POST", "/generations", { ...request, idempotencyKey: "source-on-another-canvas" }, owner, otherCanvas), 409);
    value(await call("POST", "/generations", request, other), 404);
    value(await call("POST", "/generations", { ...request, variant: { forged: true } }), 400);
    assert.equal(calls.length, 0);
    const first = value<Receipt>(await call("POST", "/generations", request), 201);
    const assertVariant = async (result: Receipt, modelId: string, original = base) => {
      const revision = result.drafts[0]!.revision;
      assert.ok(revision.document.kind === "poster" || revision.document.kind === "scene");
      assert.ok(original.document.kind === "poster" || original.document.kind === "scene");
      assert.notEqual(revision.artifactId, original.artifactId);
      assert.equal(revision.variant!.baseArtifactRevisionId, original.revisionId);
      assert.equal(revision.variant!.baseContentHash, original.contentHash);
      assert.deepEqual(revision.variant!.modelRoute, { providerId: "variant-provider", modelId, displayName: modelId });
      assert.deepEqual(revision.document.content, original.document.content);
      const manifests = (await pool.query("SELECT content_hash FROM artifact_revision_resource WHERE revision_id=$1 ORDER BY content_hash", [revision.revisionId])).rows;
      assert.deepEqual(manifests.map(row => row.content_hash), fixture.resources.map(item => item.resource.hash).sort());
      for (const resource of fixture.resources) assert.deepEqual(value<Buffer>(await call("GET", `/artifact-resources/${encodeURIComponent(resource.resource.hash)}?artifactId=${revision.artifactId}&revisionId=${revision.revisionId}`)), Buffer.from(resource.bytes));
      assert.deepEqual((await pool.query("SELECT document FROM prototype_artifact_revision WHERE revision_id=$1", [original.revisionId])).rows[0].document, original.document);
    };
    await assertVariant(first, "variant-one");
    assert.equal(calls[0]!.modelId, "variant-one"); assert.deepEqual(calls[0]!.document.content, base.document.content);
    value(await call("POST", "/generations", { ...request, modelId: "variant-two" }), 409);
    assert.deepEqual(value<Receipt>(await call("POST", "/generations", request), 201).drafts, first.drafts);
    assert.equal(calls.length, 1);

    outage = true;
    value(await call("POST", "/generations", { ...request, idempotencyKey: "variant-second", modelId: "variant-two" }), 502);
    const interrupted = (await pool.query("SELECT generation_id,checkpoint FROM canvas_generation_run WHERE request->>'idempotencyKey'='variant-second'")).rows[0];
    assert.deepEqual(interrupted.checkpoint.nativeInput.variantBase.document, base.document);
    assert.ok(!JSON.stringify((await call("GET", "/workspace")).body).includes('"variantBase"'), "source checkpoints stay private");
    const updated = value<ArtifactPlacementMutationResult>(await call("POST", "/artifact-mutations", { operation: "save", mutationId: "source-new-version", clientTimestamp: new Date().toISOString(), expectedHeadRevisionId: base.revisionId,
      target: { placementId: seeded.placement!.id, elementRevision: seeded.placement!.elementRevision, artifactId: base.artifactId, revisionId: base.revisionId }, document: { ...base.document, name: "Source changed while variant was interrupted" },
      resources: fixture.resources.map(item => ({ hash: item.resource.hash, source: { kind: "revision", artifactId: base.artifactId, revisionId: base.revisionId } })) }));
    await restart(); outage = false;
    await pool.query("ALTER TABLE prototype_artifact ADD CONSTRAINT variant_commit_failure CHECK (kind NOT IN ('poster','scene')) NOT VALID");
    value(await call("POST", `/generations/${interrupted.generation_id}/resume`, {}), 503);
    await pool.query("ALTER TABLE prototype_artifact DROP CONSTRAINT variant_commit_failure");
    const renderedBefore = renders; await restart();
    const second = value<Receipt>(await call("POST", `/generations/${interrupted.generation_id}/resume`, {}), 201);
    await assertVariant(second, "variant-two");
    assert.equal(calls.length, 2); assert.equal(renders, renderedBefore, "commit retry reuses exact checked candidate");
    assert.notEqual(second.drafts[0]!.revision.artifactId, first.drafts[0]!.revision.artifactId);
    assert.notEqual(second.drafts[0]!.revision.variant!.branchId, first.drafts[0]!.revision.variant!.branchId);

    outage = true;
    value(await call("POST", "/generations", { ...request, idempotencyKey: "variant-manual", variantBaseRevisionId: updated.revision!.revisionId }), 502);
    const manual = (await pool.query("SELECT generation_id FROM canvas_generation_run WHERE request->>'idempotencyKey'='variant-manual'")).rows[0];
    const beforeManual = { edits: calls.length, renders };
    await restart();
    value(await call("POST", `/generations/${manual.generation_id}/takeover`, {}, other), 404);
    await pool.query("UPDATE project_membership SET role='viewer' WHERE project_id=$1 AND actor_id=$2", [config.projectId, owner.actorId]);
    value(await call("POST", `/generations/${manual.generation_id}/takeover`, {}), 403);
    await pool.query("UPDATE project_membership SET role='owner' WHERE project_id=$1 AND actor_id=$2", [config.projectId, owner.actorId]);
    const attempts = await Promise.all([call("POST", `/generations/${manual.generation_id}/takeover`, {}), call("POST", `/generations/${manual.generation_id}/takeover`, {})]);
    assert.ok(attempts.every(item => item.statusCode === 201 || item.statusCode === 409));
    const taken = value<Receipt>(await call("POST", `/generations/${manual.generation_id}/takeover`, {}), 201);
    assert.equal(taken.generation.completion, "manual"); await assertVariant(taken, "variant-one", updated.revision!);
    assert.deepEqual({ edits: calls.length, renders }, beforeManual);
    assert.deepEqual(value<Receipt>(await call("POST", `/generations/${manual.generation_id}/resume`, {}), 201).drafts, taken.drafts);
    const counts = (await pool.query("SELECT count(*)::int AS count FROM prototype_artifact WHERE kind=$1", [kind])).rows[0];
    assert.equal(counts.count, 4, "one source and exactly three independent variants");

    outage = false; revokeOnRender = true;
    const revoked = await call("POST", "/generations", { ...request, idempotencyKey: "revoked-during-generation", variantBaseRevisionId: updated.revision!.revisionId });
    assert.ok(revoked.statusCode >= 400, JSON.stringify(revoked.body));
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM prototype_artifact WHERE kind=$1", [kind])).rows[0].count, 4);
    assert.equal(collectArtifactResourceRefs(base.document).length, fixture.resources.length);
    await pool.query("UPDATE project_membership SET role='owner' WHERE project_id=$1 AND actor_id=$2", [config.projectId, owner.actorId]);
    revokeOnRender = false;
    value(await call("POST", "/artifact-mutations", { operation: "remove", mutationId: "remove-original-placement", clientTimestamp: new Date().toISOString(),
      target: { placementId: updated.placement!.id, elementRevision: updated.placement!.elementRevision, artifactId: base.artifactId, revisionId: updated.revision!.revisionId } }));
    const firstDraft = first.drafts[0]!;
    const edited = value<ArtifactPlacementMutationResult>(await call("POST", "/artifact-mutations", { operation: "save", mutationId: "edit-independent-variant", clientTimestamp: new Date().toISOString(), expectedHeadRevisionId: firstDraft.revision.revisionId,
      target: { placementId: firstDraft.placement.elementId, elementRevision: firstDraft.placement.elementRevision, artifactId: firstDraft.revision.artifactId, revisionId: firstDraft.revision.revisionId },
      document: { ...firstDraft.revision.document, name: "Manually refined variant" }, resources: fixture.resources.map(item => ({ hash: item.resource.hash, source: { kind: "revision", artifactId: firstDraft.revision.artifactId, revisionId: firstDraft.revision.revisionId } })) }));
    assert.deepEqual(edited.revision!.variant, firstDraft.revision.variant);
    await restart();
    assert.equal(value<{ prototypes: unknown[] }>(await call("GET", "/workspace")).prototypes.length, 3);
    await assertVariant(second, "variant-two");
    for (const resource of fixture.resources) assert.deepEqual(value<Buffer>(await call("GET", `/artifact-resources/${encodeURIComponent(resource.resource.hash)}?artifactId=${edited.artifact!.artifactId}&revisionId=${edited.revision!.revisionId}`)), Buffer.from(resource.bytes));
    assert.deepEqual(value<Receipt>(await call("POST", `/generations/${first.generation.generationId}/resume`, {}), 201).drafts, first.drafts, "Generation replay remains fixed even after manually editing its variant");
  } finally { await runtime.stop(); await pool.end(); await database.stop(); }
});
