import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { Pool } from "pg";
import { ARTIFACT_CLIENT_CAPABILITIES, collectArtifactResourceRefs, type NativeArtifactDocument } from "@societas/editable-artifact-contracts";
import { identityTransform, inspectGlb } from "@societas/scene-core";
import { startTestPostgres } from "../../../scripts/test-support/postgres.js";
import { createPostgresRuntimeComposition, parseProductRuntimeConfig, ProductRuntime, type ProductRuntimeApiHandler, type ProductRequestIdentity } from "../src/index.js";
import { nativeArtifactEditModelPrompt, nativeArtifactEditPrompt, prepareNativeArtifactEditResult } from "../src/native-artifact-edit-provider.js";

const owner: ProductRequestIdentity = { actorId: "google:quality-generation", email: "quality-generation@example.com", displayName: "Quality generation", authMethod: "google" };
function value<T>(response: { statusCode: number; body: unknown }, status = 200): T { assert.equal(response.statusCode, status, JSON.stringify(response.body)); return response.body as T; }
for (const mode of ["generated", "operation-repaired", "appearance-repaired"] as const) test(`${mode} quality GLB survives private checkpoint restart, actual byte admission and saved revision adoption`, { timeout: 120_000 }, async () => {
  const repair = mode === "operation-repaired", appearanceRepair = mode === "appearance-repaired";
  const postgres = await startTestPostgres(), pool = new Pool({ connectionString: postgres.getConnectionUri() });
  const config = parseProductRuntimeConfig({ DATABASE_URL: postgres.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", WORKSPACE_OWNER_EMAILS: owner.email, WORKER_IDLE_BACKOFF_MS: "20", RELAY_POLL_MS: "20" });
  let handler!: ProductRuntimeApiHandler, calls = 0, outage = true, renderedBytes: Uint8Array | undefined;
  const expectedCalls = repair || appearanceRepair ? 2 : 1;
  const createRuntime = () => new ProductRuntime(createPostgresRuntimeComposition(config, { async build(input) { handler = input.workspaceHandler; return { async listen() {}, async close() {} }; } }, {
    accountModels: {
      async resolveRoute() { return { providerId: "quality-fixture", modelOrAgentId: "quality-model" }; },
      providerFor() { return { id: "quality-fixture", async generate() { throw new Error("unused"); }, async editNative(input) {
        calls++;
        if (appearanceRepair && calls === 2) {
          const prompt = await nativeArtifactEditModelPrompt(input);
          assert.match(prompt, /"status":"verified"/);
          assert.match(prompt, /"textures":\{"baseColor":true/);
          assert.match(prompt, /focused repair of the existing candidate/);
          assert.equal(input.originalDocument, null);
          return prepareNativeArtifactEditResult({ summary: "Adjusted light while retaining the admitted walnut asset", operationsJson: '[{"type":"setEnvironment","patch":{"exposure":2}}]' }, input, "quality-fixture");
        }
        const fill = { type: "createNode", id: "00000000-0000-4000-8000-000000000001", node: { kind: "light", name: "Repair fixture fill", parentId: null, order: 0, visible: true, locked: false, transform: identityTransform(),
          light: { type: "directional", color: "#ffffff", intensityCandela: .45, distance: 0, castShadow: calls === 1 } } };
        const batch = [
          { type: "createQualityObject", alias: "speaker", name: "Speaker", parts: [{ key: "body", geometry: { type: "rounded-box", size: [.12, .2, .08], radius: .006 }, material: { preset: "walnut" } }] },
          { type: "createProductStage", objectIds: ["$speaker"] },
          ...(repair ? [fill] : []),
        ];
        if (repair && calls === 2) {
          assert.match(nativeArtifactEditPrompt(input), /Operation replacement mode is required/);
          assert.equal((await pool.query("SELECT count(*)::int AS count FROM artifact_resource_upload")).rows[0].count, 0, "rejected batch cannot stage assets");
        }
        return prepareNativeArtifactEditResult({ summary: "Created a textured walnut speaker", operationsJson: JSON.stringify(repair && calls === 2
          ? { replaceRejectedOperations: [{ index: 2, operations: [fill] }] } : batch) }, input, "quality-fixture");
      } }; },
    },
    nativeExportRenderer: { async render({ source }) {
      assert.equal(source.resources.length, 1);
      const actual = source.resources[0]!; renderedBytes = actual.bytes;
      assert.ok(inspectGlb(actual.bytes).textureBytes > 0);
      assert.equal(`sha256:${createHash("sha256").update(actual.bytes).digest("hex")}`, actual.resource.hash);
      const saved = (await pool.query("SELECT checkpoint FROM canvas_generation_run WHERE prototype_id=$1", [source.document.prototypeId])).rows[0];
      assert.deepEqual(saved.checkpoint.nativeDocument, source.document);
      assert.equal(saved.checkpoint.nativeInput.generatedResources[0].binding.hash, actual.resource.hash);
      const requestAppearanceRepair = appearanceRepair && calls === 1;
      if (outage && !requestAppearanceRepair) throw new Error("Controlled renderer outage after actual resource admission");
      return { bytes: new Uint8Array(), result: { filename: "controlled.png", mediaType: "image/png", sizeBytes: 0, contentHash: "fixture", rendererVersion: "controlled", widthPx: 1024, heightPx: 768 }, contentInspection: { visiblePixels: requestAppearanceRepair ? 0 : 30000, totalPixels: 1024 * 768 } };
    } },
  }));
  let runtime = createRuntime();
  const call = (method: string, suffix: string, body?: unknown) => handler({ method, path: `/api/projects/${config.projectId}${suffix}${suffix.startsWith("/artifact-resource") ? "" : `${suffix.includes("?") ? "&" : "?"}boardId=${config.boardId}`}`, ...(body === undefined ? {} : { body }), artifactCapabilities: ARTIFACT_CLIENT_CAPABILITIES }, owner);
  try {
    await runtime.start(); value(await call("GET", "/workspace"));
    value(await call("POST", "/generations", { idempotencyKey: "quality-recovery", intent: "Create a walnut speaker", kind: "scene", scope: "project", anchor: { x: 0, y: 0 }, artifactReferences: [] }), 502);
    const stored = (await pool.query("SELECT generation_id,status,checkpoint FROM canvas_generation_run WHERE request->>'idempotencyKey'='quality-recovery'")).rows[0];
    assert.equal(stored.status, "failed"); assert.equal(calls, expectedCalls);
    assert.doesNotMatch(JSON.stringify(stored.checkpoint), /rejectedEdit|replaceRejectedOperations/);
    const receipt = stored.checkpoint.nativeInput.generatedResources[0];
    assert.equal(receipt.binding.source.kind, "upload"); assert.equal(receipt.resource.hash, receipt.binding.hash);
    const upload = (await pool.query("SELECT actor_id,content_hash FROM artifact_resource_upload WHERE upload_id=$1", [receipt.binding.source.uploadId])).rows[0];
    assert.equal(upload.actor_id, owner.actorId); assert.equal(upload.content_hash, receipt.resource.hash);
    const workspace = value<{ prototypes: unknown[] }>(await call("GET", "/workspace")); assert.equal(workspace.prototypes.length, 0);
    assert.equal(JSON.stringify(workspace).includes(receipt.binding.source.uploadId), false, "private resource contexts must not leak into workspace summaries");
    await runtime.stop(); runtime = createRuntime(); outage = false; await runtime.start();
    const created = value<{ drafts: { revision: { revisionId: string; document: NativeArtifactDocument } }[] }>(await call("POST", `/generations/${stored.generation_id}/resume`, {}), 201);
    assert.equal(calls, expectedCalls, "saved quality assets do not require re-inference or re-upload");
    const revision = created.drafts[0]!.revision, ref = collectArtifactResourceRefs(revision.document)[0]!;
    assert.equal(ref.hash, receipt.resource.hash);
    const manifests = (await pool.query("SELECT content_hash FROM artifact_revision_resource WHERE revision_id=$1", [revision.revisionId])).rows;
    assert.deepEqual(manifests.map(item => item.content_hash), [ref.hash]);
    await pool.query("UPDATE artifact_resource_upload SET created_at='2020-01-01', expires_at='2020-01-02' WHERE upload_id=$1", [receipt.binding.source.uploadId]);
    const bytes = value<Buffer>(await call("GET", `/artifact-resources/${encodeURIComponent(ref.hash)}?artifactId=${revision.document.prototypeId}&revisionId=${encodeURIComponent(revision.revisionId)}`));
    assert.deepEqual(bytes, Buffer.from(renderedBytes!));
    value(await call("GET", `/artifact-resources/${encodeURIComponent(ref.hash)}?uploadId=${receipt.binding.source.uploadId}`), 404);
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM artifact_resource_upload")).rows[0].count, 1);
  } finally { await runtime.stop(); await pool.end(); await postgres.stop(); }
});

test("multi-pass 15-part 3D Porsche generation deduplicates actor staging quota, releases adopted quota, and regenerates expired checkpoint bindings on resume", { timeout: 180_000 }, async () => {
  const postgres = await startTestPostgres(), pool = new Pool({ connectionString: postgres.getConnectionUri() });
  const config = parseProductRuntimeConfig({ DATABASE_URL: postgres.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", WORKSPACE_OWNER_EMAILS: owner.email, WORKER_IDLE_BACKOFF_MS: "20", RELAY_POLL_MS: "20" });
  let handler!: ProductRuntimeApiHandler, calls = 0, failRender = false, triggerQualityRepair = true;
  const porscheBatch = (variantColor: string) => [
    ...Array.from({ length: 15 }, (_, index) => ({
      type: "createQualityObject",
      alias: `porsche_part_${index + 1}`,
      name: `Porsche Part ${index + 1}`,
      position: [(index % 5) * 0.35 - 0.7, 0.15 + Math.floor(index / 5) * 0.12, 0],
      parts: [{
        key: "mesh",
        geometry: { type: "rounded-box", size: [0.22 + (index % 3) * 0.02, 0.1 + (index % 2) * 0.03, 0.18 + (index % 4) * 0.01], radius: 0.01 },
        material: { preset: index % 2 === 0 ? "ceramic" : "leather", baseColor: index === 0 ? variantColor : `#${((index + 1) * 11).toString(16).padStart(2, "0")}3344` },
      }],
    })),
    { type: "createProductStage", objectIds: Array.from({ length: 15 }, (_, index) => `$porsche_part_${index + 1}`) },
  ];
  const createRuntime = () => new ProductRuntime(createPostgresRuntimeComposition(config, { async build(input) { handler = input.workspaceHandler; return { async listen() {}, async close() {} }; } }, {
    accountModels: {
      async resolveRoute() { return { providerId: "porsche-fixture", modelOrAgentId: "porsche-model" }; },
      providerFor() {
        return {
          id: "porsche-fixture",
          async generate() { throw new Error("unused"); },
          async editNative(input) {
            calls++;
            assert.equal(input.document.kind, "scene");
            // Verify appearance context works cleanly on multi-part 15-asset scene during repair pass!
            if (Object.keys(input.document.content.scene.assets).length > 0) {
              const prompt = await nativeArtifactEditModelPrompt(input);
              assert.match(prompt, /Embedded Scene appearance/);
              // Delete previous nodes when re-emitting full 15-part car in repair pass (14 unchanged hashes + 1 updated body color!)
              const rootIds = Object.entries(input.document.content.scene.nodes)
                .filter(([, node]) => node.parentId === null)
                .map(([id]) => id);
              return prepareNativeArtifactEditResult({
                summary: "Refined 15-part Porsche 3D model",
                operationsJson: JSON.stringify([...(rootIds.length ? [{ type: "delete", ids: rootIds }] : []), ...porscheBatch("#d4af37")]),
              }, input, "porsche-fixture");
            }
            return prepareNativeArtifactEditResult({
              summary: "Created 15-part Porsche 3D model",
              operationsJson: JSON.stringify(porscheBatch("#c8102e")),
            }, input, "porsche-fixture");
          },
          async reviewNative() {
            if (triggerQualityRepair) {
              triggerQualityRepair = false;
              return { approved: false, feedback: "Refine primary body finish to gold while preserving remaining 14 parts." };
            }
            return { approved: true, feedback: "Approved 15-part Porsche 3D model." };
          },
        };
      },
    },
    nativeExportRenderer: {
      async render({ source }) {
        assert.equal(source.resources.length, 15);
        if (failRender) throw new Error("Controlled renderer outage before completion");
        const bytes = Buffer.alloc(24);
        bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
        bytes.writeUInt32BE(1024, 16);
        bytes.writeUInt32BE(768, 20);
        return {
          bytes,
          result: { filename: "porsche.png", mediaType: "image/png", sizeBytes: bytes.length, contentHash: "porsche-png", rendererVersion: "controlled", widthPx: 1024, heightPx: 768 },
          contentInspection: { visiblePixels: 50000, totalPixels: 1024 * 768 },
        };
      },
    },
  }));
  const runtime = createRuntime();
  const call = (method: string, suffix: string, body?: unknown) => handler({
    method,
    path: `/api/projects/${config.projectId}${suffix}${suffix.startsWith("/artifact-resource") ? "" : `${suffix.includes("?") ? "&" : "?"}boardId=${config.boardId}`}`,
    ...(body === undefined ? {} : { body }),
    artifactCapabilities: ARTIFACT_CLIENT_CAPABILITIES,
  }, owner);
  try {
    await runtime.start();
    value(await call("GET", "/workspace"));

    // 1. Complete a full multi-pass (Pass 1 + Quality Repair Pass 2) 15-part Porsche generation.
    const completed = value<{ drafts: { revision: { revisionId: string; document: NativeArtifactDocument } }[] }>(
      await call("POST", "/generations", { idempotencyKey: "porsche-run-1", intent: "创建一个保时捷的3D模型", kind: "scene", scope: "project", anchor: { x: 0, y: 0 }, artifactReferences: [] }),
      201,
    );
    assert.equal(calls, 2, "Pass 1 + quality repair Pass 2 executed");
    assert.equal(collectArtifactResourceRefs(completed.drafts[0]!.revision.document).length, 15);

    // Verify un-adopted staging quota is strictly bounded: the 15 adopted hashes no longer count against un-adopted quota,
    // and only the 1 superseded Pass-1 body hash remains un-adopted!
    const unAdoptedAfterCommit = (await pool.query(`
      SELECT count(DISTINCT u.content_hash)::int AS count
      FROM artifact_resource_upload u
      WHERE u.actor_id = $1
        AND NOT EXISTS (
          SELECT 1 FROM artifact_revision_resource r
          WHERE r.tenant_id = u.tenant_id AND r.project_id = u.project_id AND r.content_hash = u.content_hash
        )
    `, [owner.actorId])).rows[0];
    assert.equal(unAdoptedAfterCommit.count, 1, "adopted 15 parts are excluded from un-adopted staging quota; only 1 superseded repair hash remains");

    // 2. Start a second Porsche generation that saves a checkpoint and fails on renderer outage, then expire its upload receipts!
    failRender = true;
    value(await call("POST", "/generations", { idempotencyKey: "porsche-expired-resume", intent: "创建一个保时捷的3D模型", kind: "scene", scope: "project", anchor: { x: 480, y: 0 }, artifactReferences: [] }), 502);
    const failedRun = (await pool.query("SELECT generation_id, status, checkpoint FROM canvas_generation_run WHERE request->>'idempotencyKey' = 'porsche-expired-resume'")).rows[0];
    assert.equal(failedRun.status, "failed");
    assert.equal(failedRun.checkpoint.nativeInput.generatedResources.length, 15);

    // Expire every staged upload row for this actor in PostgreSQL (simulating returning >24h later and clicking 继续原提交 / Resume).
    await pool.query("UPDATE artifact_resource_upload SET created_at = '2020-01-01', expires_at = '2020-01-02' WHERE actor_id = $1", [owner.actorId]);

    // Verify /takeover on expired upload receipt returns clean 502 generation_native_resource_unavailable (NOT 503 generation_interrupted)!
    const takeoverExpired = await call("POST", `/generations/${failedRun.generation_id}/takeover`, {});
    assert.equal(takeoverExpired.statusCode, 502);
    assert.equal((takeoverExpired.body as { rejection: { code: string; detail?: { operation?: string } } }).rejection.code, "generation_native_resource_unavailable");
    assert.equal((takeoverExpired.body as { rejection: { detail?: { operation?: string } } }).rejection.detail?.operation, "native_commit");

    // Now re-POST /generations with the exact same idempotencyKey (exact Home 继续原提交 replay!) or /resume with renderer restored:
    // Expired checkpoint bindings must be pruned + regenerated cleanly from seed, succeeding with 201!
    failRender = false;
    const callsBeforeResume = calls;
    const recovered = value<{ drafts: { revision: { revisionId: string; document: NativeArtifactDocument } }[] }>(
      await call("POST", "/generations", { idempotencyKey: "porsche-expired-resume", intent: "创建一个保时捷的3D模型", kind: "scene", scope: "project", anchor: { x: 480, y: 0 }, artifactReferences: [] }),
      201,
    );
    assert.equal(calls, callsBeforeResume + 1, "expired checkpoint upload receipts discarded stale draft and regenerated fresh GLBs");
    assert.equal(collectArtifactResourceRefs(recovered.drafts[0]!.revision.document).length, 15);
    // Expired rows were also pruned on upload!
    assert.equal((await pool.query("SELECT count(*)::int AS expired FROM artifact_resource_upload WHERE expires_at <= '2020-01-03'")).rows[0].expired, 0);
  } finally {
    await runtime.stop();
    await pool.end();
    await postgres.stop();
  }
});
