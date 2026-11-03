import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { Pool } from "pg";
import { ARTIFACT_CLIENT_CAPABILITIES, type NativeArtifactDocument } from "@societas/editable-artifact-contracts";
import { generateDemoPrototype } from "@societas/prototype-artifacts";
import { startTestPostgres } from "../../../scripts/test-support/postgres.js";
import { nativeGenerationFixture } from "../../../scripts/test-support/native-generation.js";
import { createPostgresRuntimeComposition, parseProductRuntimeConfig, ProductRuntime, type ProductRuntimeApiHandler, type ProductRequestIdentity } from "../src/index.js";
import { NativeExportRenderError } from "../src/native-export-renderer.js";
import type { PrototypeGenerationProgress } from "../src/prototype-generation-provider.js";

const owner: ProductRequestIdentity = { actorId: "google:native-generation", email: "native-generation@example.com", displayName: "Native generation", authMethod: "google" };

/** Valid PNG bytes for the controlled renderer in persistence-only tests. */
function controlledPng(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]), output = Buffer.alloc(body.length + 8); output.writeUInt32BE(data.length); body.copy(output, 4);
    let crc = 0xffffffff;
    for (const byte of body) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1; }
    output.writeUInt32BE((crc ^ 0xffffffff) >>> 0, output.length - 4); return output;
  };
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  const pixels = Buffer.alloc((width * 4 + 1) * height, 255);
  for (let row = 0; row < height; row++) pixels[row * (width * 4 + 1)] = 0;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk("IHDR", header), chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))]);
}
test("native chat generation commits, reloads, resumes without re-inference, and coexists with diagrams", { timeout: 120_000 }, async () => {
  const postgres = await startTestPostgres();
  const config = parseProductRuntimeConfig({ DATABASE_URL: postgres.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", WORKSPACE_OWNER_EMAILS: owner.email, WORKER_IDLE_BACKOFF_MS: "20", RELAY_POLL_MS: "20" });
  const pool = new Pool({ connectionString: postgres.getConnectionUri() });
  let handler!: ProductRuntimeApiHandler, calls = 0;
  const createRuntime = () => new ProductRuntime(createPostgresRuntimeComposition(config, { async build(input) { handler = input.workspaceHandler; return { async listen() {}, async close() {} }; } }, { accountModels: {
    async resolveRoute() { return { providerId: "native-generation-fixture", modelOrAgentId: "fixture" }; },
    providerFor() { return { id: "native-generation-fixture", async generate(input) { return { document: generateDemoPrototype(input), providerId: "fixture" }; }, async editNative(input) { calls++; return nativeGenerationFixture(input); } }; },
  } }));
  let runtime = createRuntime();
  const path = (suffix: string) => `/api/projects/${config.projectId}${suffix}?boardId=${config.boardId}`;
  const call = (method: string, suffix: string, body?: unknown, capabilities: unknown = ARTIFACT_CLIENT_CAPABILITIES) => handler({ method, path: path(suffix), ...(body === undefined ? {} : { body }), ...(capabilities === null ? {} : { artifactCapabilities: capabilities }) }, owner);
  const value = <T>(response: { statusCode: number; body: unknown }, status = 200): T => { assert.equal(response.statusCode, status, JSON.stringify(response.body)); return response.body as T; };
  type Created = { generation: { generationId: string; status: string }; drafts: { revision: { revisionId: string; document: NativeArtifactDocument }; placement: { elementId: string; kind: string } }[] };
  try {
    await runtime.start(); value(await call("GET", "/workspace"));
    value(await call("GET", "/context"));
    for (const kind of ["scene", "poster"] as const) {
      const request = { idempotencyKey: `native-${kind}`, intent: kind === "scene" ? "创建一张3D的户型图，200平" : "设计秋日艺术展海报", kind, scope: "project", anchor: { x: 20, y: 30 }, artifactReferences: [] };
      value(await call("POST", "/generations", request, null), 409);
      const created = value<Created>(await call("POST", "/generations", request), 201);
      assert.equal(created.drafts[0]!.revision.document.kind, kind);
      assert.equal(created.drafts[0]!.placement.kind, kind === "scene" ? "model3d" : "poster");
      assert.equal(created.generation.status, "completed");
      const before = calls;
      const replay = value<Created>(await call("POST", "/generations", request), 201);
      assert.deepEqual(replay.drafts, created.drafts); assert.equal(calls, before);
      const resumed = value<Created>(await call("POST", `/generations/${created.generation.generationId}/resume`, {}), 201);
      assert.deepEqual(resumed.drafts, created.drafts); assert.equal(calls, before);
      assert.deepEqual(value<Created>(await call("GET", `/generations/${created.generation.generationId}/drafts`)).drafts, created.drafts);
      const generated = created.drafts[0]!;
      const placement = generated.placement as typeof generated.placement & { elementRevision: number };
      value(await call("POST", "/artifact-mutations", { operation: "save", mutationId: `edit-${kind}`, clientTimestamp: new Date().toISOString(),
        expectedHeadRevisionId: generated.revision.revisionId,
        target: { placementId: placement.elementId, artifactId: generated.revision.document.prototypeId, revisionId: generated.revision.revisionId, elementRevision: placement.elementRevision },
        document: { ...generated.revision.document, name: "Edited after generation" }, resources: [] }));
      assert.deepEqual(value<Created>(await call("GET", `/generations/${created.generation.generationId}/drafts`)).drafts, created.drafts, "Generation recovery must keep its original revision after later edits");
      value(await call("POST", "/generations", { ...request, intent: "changed" }), 409);
      const saved = await pool.query("SELECT status, checkpoint FROM canvas_generation_run WHERE generation_id=$1", [created.generation.generationId]);
      assert.equal(saved.rows[0].status, "completed"); assert.equal(saved.rows[0].checkpoint.nativeDocument.kind, kind);
    }
    value(await call("POST", "/generations", { idempotencyKey: "mixed-diagram", intent: "Draw a flowchart", kind: "flowchart", scope: "project", anchor: { x: 1000, y: 30 }, artifactReferences: [] }), 201);
    value(await call("POST", "/generations", { idempotencyKey: "wrong-kind", intent: "创建3D户型图", kind: "diagram", scope: "project", anchor: { x: 0, y: 0 } }), 422);
    await pool.query("ALTER TABLE prototype_artifact ADD CONSTRAINT native_generation_storage_failure CHECK (kind <> 'scene') NOT VALID");
    const retryRequest = { idempotencyKey: "native-recovery", intent: "Create a 3D room", kind: "scene", scope: "project", anchor: { x: 0, y: 800 } };
    value(await call("POST", "/generations", retryRequest), 503);
    const interrupted = (await pool.query("SELECT generation_id, status, checkpoint FROM canvas_generation_run WHERE request ->> 'idempotencyKey' = 'native-recovery'")).rows[0];
    assert.equal(interrupted.status, "interrupted"); assert.equal(interrupted.checkpoint.nativeDocument.kind, "scene");
    await pool.query("ALTER TABLE prototype_artifact DROP CONSTRAINT native_generation_storage_failure");
    const beforeResume = calls;
    value(await call("POST", `/generations/${interrupted.generation_id}/resume`, {}), 201);
    assert.equal(calls, beforeResume, "A saved native candidate must resume without re-inference");
    await runtime.stop(); runtime = createRuntime(); await runtime.start();
    const workspace = value<{ prototypes: { revision: { document: { kind: string } } }[]; generations: { status: string }[] }>(await call("GET", "/workspace"));
    assert.deepEqual(workspace.prototypes.map(item => item.revision.document.kind).sort(), ["diagram", "poster", "scene", "scene"]);
    assert.ok(workspace.generations.every(run => run.status === "completed"));
  } finally { await runtime.stop(); await pool.end(); await postgres.stop(); }
});

test("renderer outage retains native candidate across runtime restart and resumes without another model call", { timeout: 120_000 }, async () => {
  const postgres = await startTestPostgres();
  const config = parseProductRuntimeConfig({ DATABASE_URL: postgres.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", WORKSPACE_OWNER_EMAILS: owner.email, WORKER_IDLE_BACKOFF_MS: "20", RELAY_POLL_MS: "20" });
  const pool = new Pool({ connectionString: postgres.getConnectionUri() });
  let handler!: ProductRuntimeApiHandler, calls = 0, renders = 0, outage = true;
  const createRuntime = () => new ProductRuntime(createPostgresRuntimeComposition(config, { async build(input) { handler = input.workspaceHandler; return { async listen() {}, async close() {} }; } }, {
    accountModels: {
      async resolveRoute() { return { providerId: "native-generation-fixture", modelOrAgentId: "fixture" }; },
      providerFor() { return { id: "native-generation-fixture", async generate() { throw new Error("unused"); }, async editNative(input) { calls++; return nativeGenerationFixture(input); } }; },
    },
    nativeExportRenderer: { async render({ source, inspectContent }) {
      renders++; assert.equal(inspectContent, true);
      const saved = (await pool.query("SELECT checkpoint FROM canvas_generation_run WHERE prototype_id=$1", [source.document.prototypeId])).rows[0];
      assert.deepEqual(saved.checkpoint.nativeDocument, source.document, "save candidate before contacting the renderer");
      if (outage) throw new NativeExportRenderError("native_render_timeout", "controlled renderer outage");
      return { bytes: new Uint8Array(), result: { filename: "controlled.png", mediaType: "image/png", sizeBytes: 0, contentHash: "fixture", rendererVersion: "controlled", widthPx: 1024, heightPx: 768 },
        contentInspection: { visiblePixels: 30000, totalPixels: 1024 * 768 } };
    } },
  }));
  let runtime = createRuntime();
  const call = (method: string, suffix: string, body?: unknown) => handler({ method, path: `/api/projects/${config.projectId}${suffix}?boardId=${config.boardId}`, ...(body === undefined ? {} : { body }), artifactCapabilities: ARTIFACT_CLIENT_CAPABILITIES }, owner);
  try {
    await runtime.start(); assert.equal((await call("GET", "/workspace")).statusCode, 200);
    const failed = await call("POST", "/generations", { idempotencyKey: "render-outage", intent: "Create a 3D room", kind: "scene", scope: "project", anchor: { x: 0, y: 0 } });
    assert.equal(failed.statusCode, 502); assert.match(JSON.stringify(failed.body), /generation_native_render_unavailable/);
    const stored = (await pool.query("SELECT generation_id,status,checkpoint FROM canvas_generation_run WHERE request->>'idempotencyKey'='render-outage'")).rows[0];
    assert.equal(stored.status, "failed"); assert.equal(stored.checkpoint.nativeDocument.kind, "scene"); assert.equal(stored.checkpoint.nativeRenderCheck, undefined);
    const workspace = (await call("GET", "/workspace")).body as { generations: { hasNativeDraft: boolean; hasCheckpoint: boolean; checkpoint?: unknown }[]; prototypes: unknown[] };
    assert.equal(workspace.prototypes.length, 0); assert.equal(workspace.generations[0]!.hasNativeDraft, true);
    assert.equal(workspace.generations[0]!.hasCheckpoint, true); assert.equal(workspace.generations[0]!.checkpoint, undefined);
    await runtime.stop(); outage = false; runtime = createRuntime(); await runtime.start();
    const resumed = await call("POST", `/generations/${stored.generation_id}/resume`, {});
    assert.equal(resumed.statusCode, 201, JSON.stringify(resumed.body)); assert.equal(calls, 1); assert.equal(renders, 2);
    const result = resumed.body as { drafts: { revision: { document: NativeArtifactDocument } }[]; generation: { progress: { warnings: { code: string }[] } } };
    const committed = result.drafts[0]!.revision.document;
    // The existing mutation facade assigns authoritative commit timestamps.
    // Every authored field must remain identical to the inspected candidate.
    assert.deepEqual({ ...committed, createdAt: stored.checkpoint.nativeDocument.createdAt, updatedAt: stored.checkpoint.nativeDocument.updatedAt }, stored.checkpoint.nativeDocument);
    assert.equal(committed.createdAt, committed.updatedAt);
    assert.ok(Date.parse(committed.createdAt) >= Date.parse(stored.checkpoint.nativeDocument.createdAt));
    assert.ok(result.generation.progress.warnings.some(warning => warning.code === "generation_native_quality_unverified"));
    const replay = await call("POST", `/generations/${stored.generation_id}/resume`, {});
    assert.equal(replay.statusCode, 201); assert.equal(calls, 1); assert.equal(renders, 2);
  } finally { await runtime.stop(); await pool.end(); await postgres.stop(); }
});

for (const recovery of ["resume", "takeover"] as const) test(`model review outage retains the candidate for ${recovery} across runtime restart`, { timeout: 120_000 }, async () => {
  const postgres = await startTestPostgres();
  const config = parseProductRuntimeConfig({ DATABASE_URL: postgres.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", WORKSPACE_OWNER_EMAILS: owner.email, WORKER_IDLE_BACKOFF_MS: "20", RELAY_POLL_MS: "20" });
  const pool = new Pool({ connectionString: postgres.getConnectionUri() });
  const png = controlledPng(1024, 768), intent = "Create a 3D living room with the whole room visible";
  let handler!: ProductRuntimeApiHandler, calls = 0, reviews = 0, renders = 0, outage = true;
  const createRuntime = () => new ProductRuntime(createPostgresRuntimeComposition(config, { async build(input) { handler = input.workspaceHandler; return { async listen() {}, async close() {} }; } }, {
    accountModels: {
      async resolveRoute() { return { providerId: "native-quality-fixture", modelOrAgentId: "quality-fixture" }; },
      providerFor() { return { id: "native-quality-fixture", async generate() { throw new Error("unused"); }, async editNative(input) { calls++; return nativeGenerationFixture(input); }, async reviewNative(input) {
        reviews++; assert.equal(input.intent, intent); assert.deepEqual(Buffer.from(input.image.base64, "base64"), png);
        const stored = (await pool.query("SELECT checkpoint FROM canvas_generation_run WHERE prototype_id=$1", [input.document.prototypeId])).rows[0];
        assert.deepEqual(input.document, stored.checkpoint.nativeDocument, "the draft must be durable before the model sees its PNG");
        if (outage) throw new Error("controlled model review outage");
        return { approved: true, feedback: "Controlled model review, not live inference" };
      } }; },
    },
    nativeExportRenderer: { async render({ inspectContent }) {
      renders++; assert.equal(inspectContent, true);
      return { bytes: png, result: { filename: "controlled.png", mediaType: "image/png", sizeBytes: png.length, contentHash: `sha256:${createHash("sha256").update(png).digest("hex")}`,
        rendererVersion: "controlled-persistence-fixture", widthPx: 1024, heightPx: 768 }, contentInspection: { visiblePixels: 30000, totalPixels: 1024 * 768 } };
    } },
  }));
  let runtime = createRuntime();
  const call = (method: string, suffix: string, body?: unknown) => handler({ method, path: `/api/projects/${config.projectId}${suffix}?boardId=${config.boardId}`, ...(body === undefined ? {} : { body }), artifactCapabilities: ARTIFACT_CLIENT_CAPABILITIES }, owner);
  try {
    await runtime.start(); assert.equal((await call("GET", "/workspace")).statusCode, 200);
    const failed = await call("POST", "/generations", { idempotencyKey: "quality-outage", intent, kind: "scene", scope: "project", anchor: { x: 0, y: 0 } });
    assert.equal(failed.statusCode, 502); assert.match(JSON.stringify(failed.body), /generation_native_quality_unavailable/);
    const stored = (await pool.query("SELECT generation_id,status,checkpoint FROM canvas_generation_run WHERE request->>'idempotencyKey'='quality-outage'")).rows[0];
    assert.equal(stored.status, "failed"); assert.equal(stored.checkpoint.nativeDocument.kind, "scene"); assert.equal(stored.checkpoint.nativeQualityCheck, undefined);
    const workspace = (await call("GET", "/workspace")).body as { generations: { hasNativeDraft: boolean; checkpoint?: unknown }[]; prototypes: unknown[] };
    assert.equal(workspace.prototypes.length, 0); assert.equal(workspace.generations[0]!.hasNativeDraft, true); assert.equal(workspace.generations[0]!.checkpoint, undefined);
    if (recovery === "takeover") {
      assert.equal(calls, 1); assert.equal(reviews, 1); assert.equal(renders, 1);
      await runtime.stop(); runtime = createRuntime(); await runtime.start();
      const taken = await call("POST", `/generations/${stored.generation_id}/takeover`, {});
      assert.equal(taken.statusCode, 201, JSON.stringify(taken.body));
      const receipt = taken.body as { generation: { completion: string; progress: PrototypeGenerationProgress }; drafts: {
        revision: { revisionId: string; document: NativeArtifactDocument }; placement: { elementId: string; elementRevision: number };
      }[] };
      const draft = receipt.drafts[0]!;
      assert.equal(receipt.generation.completion, "manual");
      assert.deepEqual(receipt.generation.progress.steps, stored.checkpoint.progress.steps, "manual editing must retain the failed quality step");
      assert.equal(receipt.generation.progress.steps.find(step => step.id === "native-quality")?.status, "failed");
      assert.ok(receipt.generation.progress.warnings?.some(warning => warning.code === "generation_native_manual_takeover"));
      assert.ok(!receipt.generation.progress.warnings?.some(warning => warning.code === "generation_native_human_review_required"));
      assert.deepEqual({ ...draft.revision.document, createdAt: stored.checkpoint.nativeDocument.createdAt, updatedAt: stored.checkpoint.nativeDocument.updatedAt }, stored.checkpoint.nativeDocument);
      assert.ok(!JSON.stringify(taken.body).includes('"checkpoint"'));
      const edited = await call("POST", "/artifact-mutations", { operation: "save", mutationId: "edit-after-model-outage", clientTimestamp: new Date().toISOString(),
        expectedHeadRevisionId: draft.revision.revisionId,
        target: { placementId: draft.placement.elementId, artifactId: draft.revision.document.prototypeId, revisionId: draft.revision.revisionId, elementRevision: draft.placement.elementRevision },
        document: { ...draft.revision.document, name: "Manually finished after model outage" }, resources: [] });
      assert.equal(edited.statusCode, 200, JSON.stringify(edited.body));
      await runtime.stop(); runtime = createRuntime(); await runtime.start();
      assert.match(JSON.stringify((await call("GET", "/workspace")).body), /Manually finished after model outage/);
      const replay = await call("POST", `/generations/${stored.generation_id}/resume`, {});
      assert.equal(replay.statusCode, 201);
      assert.deepEqual((replay.body as typeof receipt).drafts, receipt.drafts, "resume replays the original manual receipt, not the later edit");
      const saved = (await pool.query("SELECT checkpoint FROM canvas_generation_run WHERE generation_id=$1", [stored.generation_id])).rows[0];
      assert.equal(saved.checkpoint.nativeQualityCheck, undefined, "taking over cannot fabricate model approval");
      assert.equal(calls, 1); assert.equal(reviews, 1); assert.equal(renders, 1, "takeover, manual save and replay do not invoke generation or review");
      return;
    }
    await runtime.stop(); outage = false; runtime = createRuntime(); await runtime.start();
    await pool.query("ALTER TABLE prototype_artifact ADD CONSTRAINT native_quality_commit_failure CHECK (kind <> 'scene') NOT VALID");
    const commitFailed = await call("POST", `/generations/${stored.generation_id}/resume`, {});
    assert.equal(commitFailed.statusCode, 503, JSON.stringify(commitFailed.body));
    const checked = (await pool.query("SELECT checkpoint FROM canvas_generation_run WHERE generation_id=$1", [stored.generation_id])).rows[0].checkpoint;
    assert.ok(checked.nativeRenderCheck); assert.ok(checked.nativeQualityCheck);
    assert.deepEqual(checked.nativeDocument, stored.checkpoint.nativeDocument);
    assert.equal(calls, 1); assert.equal(reviews, 2); assert.equal(renders, 2);
    await pool.query("ALTER TABLE prototype_artifact DROP CONSTRAINT native_quality_commit_failure");
    await runtime.stop(); runtime = createRuntime(); await runtime.start();
    const resumed = await call("POST", `/generations/${stored.generation_id}/resume`, {});
    assert.equal(resumed.statusCode, 201, JSON.stringify(resumed.body));
    const result = resumed.body as { drafts: { revision: { document: NativeArtifactDocument } }[]; generation: { progress: { warnings: { code: string }[] } } };
    const committed = result.drafts[0]!.revision.document;
    assert.deepEqual({ ...committed, createdAt: checked.nativeDocument.createdAt, updatedAt: checked.nativeDocument.updatedAt }, checked.nativeDocument);
    assert.ok(result.generation.progress.warnings.some(warning => warning.code === "generation_native_human_review_required"));
    assert.equal((await call("POST", `/generations/${stored.generation_id}/resume`, {})).statusCode, 201);
    assert.equal(calls, 1); assert.equal(reviews, 2); assert.equal(renders, 2, "matching source and brief evidence survives commit failure and restart");
  } finally { await runtime.stop(); await pool.end(); await postgres.stop(); }
});

test("quality rejection persists privately across restart and resume repairs it before another review", { timeout: 120_000 }, async () => {
  const postgres = await startTestPostgres();
  const config = parseProductRuntimeConfig({ DATABASE_URL: postgres.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", WORKSPACE_OWNER_EMAILS: owner.email, WORKER_IDLE_BACKOFF_MS: "20", RELAY_POLL_MS: "20" });
  const pool = new Pool({ connectionString: postgres.getConnectionUri() });
  let handler!: ProductRuntimeApiHandler, edits = 0, reviews = 0, recover = false;
  const feedback = "PRIVATE review: default view clips the requested geometry.";
  const png = controlledPng(1024, 768);
  const createRuntime = () => new ProductRuntime(createPostgresRuntimeComposition(config, { async build(input) { handler = input.workspaceHandler; return { async listen() {}, async close() {} }; } }, {
    accountModels: {
      async resolveRoute() { return { providerId: "rejection-fixture", modelOrAgentId: "fixture" }; },
      providerFor() { return { id: "rejection-fixture", async generate() { throw new Error("unused"); }, async editNative(input) {
        edits++;
        if (edits === 1) return nativeGenerationFixture(input);
        assert.ok(input.intent.includes(feedback));
        if (recover) assert.equal(reviews, 3, "restart must use the persisted rejection before requesting a fresh judgment");
        return { document: { ...input.document, name: `Repaired ${edits}` }, providerId: "rejection-fixture", summary: "repair" };
      }, async reviewNative() { reviews++; return { approved: recover, feedback }; } }; },
    },
    nativeExportRenderer: { async render() {
      return { bytes: png, result: { filename: "controlled.png", mediaType: "image/png", sizeBytes: png.length, contentHash: `sha256:${createHash("sha256").update(png).digest("hex")}`,
        rendererVersion: "controlled-persistence-fixture", widthPx: 1024, heightPx: 768 }, contentInspection: { visiblePixels: 30000, totalPixels: 1024 * 768 } };
    } },
  }));
  let runtime = createRuntime();
  const call = (method: string, suffix: string, body?: unknown) => handler({ method, path: `/api/projects/${config.projectId}${suffix}?boardId=${config.boardId}`, ...(body === undefined ? {} : { body }), artifactCapabilities: ARTIFACT_CLIENT_CAPABILITIES }, owner);
  try {
    await runtime.start(); assert.equal((await call("GET", "/workspace")).statusCode, 200);
    const failed = await call("POST", "/generations", { idempotencyKey: "quality-rejection", intent: "Create a 3D living room", kind: "scene", scope: "project", anchor: { x: 0, y: 0 } });
    assert.equal(failed.statusCode, 502); assert.match(JSON.stringify(failed.body), /generation_native_quality_failed/);
    assert.ok(!JSON.stringify(failed.body).includes(feedback));
    const saved = (await pool.query("SELECT generation_id,checkpoint FROM canvas_generation_run WHERE request->>'idempotencyKey'='quality-rejection'")).rows[0];
    assert.equal(saved.checkpoint.nativeReviewFailure.feedback, `Default Scene view: ${feedback}`);
    assert.equal(saved.checkpoint.nativeQualityCheck, undefined); assert.equal(edits, 3); assert.equal(reviews, 3);
    assert.ok(!JSON.stringify((await call("GET", "/workspace")).body).includes(feedback));
    await runtime.stop(); recover = true; runtime = createRuntime(); await runtime.start();
    const resumed = await call("POST", `/generations/${saved.generation_id}/resume`, {});
    assert.equal(resumed.statusCode, 201, JSON.stringify(resumed.body)); assert.equal(edits, 4); assert.equal(reviews, 4);
    const completed = (await pool.query("SELECT checkpoint FROM canvas_generation_run WHERE generation_id=$1", [saved.generation_id])).rows[0].checkpoint;
    assert.equal(completed.nativeReviewFailure, undefined); assert.ok(completed.nativeQualityCheck);
    assert.ok(!JSON.stringify(resumed.body).includes(feedback));
  } finally { await runtime.stop(); await pool.end(); await postgres.stop(); }
});
