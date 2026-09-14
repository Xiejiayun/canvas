import assert from "node:assert/strict";
import { test } from "node:test";
import { PostgreSqlContainer } from "@testcontainers/postgresql";

import { parseProductRuntimeConfig } from "../src/config.js";
import { generationImageAssetPath, type PrototypeGenerationImage } from "../src/generation-images.js";
import { buildDocument } from "../src/prototype-generation-provider.js";
import { createPostgresRuntimeComposition, type PostgresRuntimeHttpFactory } from "../src/postgres-runtime.js";
import { ProductRuntime } from "../src/runtime.js";
import type { ProductRequestIdentity } from "../src/google-auth-store.js";

const imageBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5ZkAAAAASUVORK5CYII=";

test("real project image upload resolves authenticated pixels through App generation and standalone export", { timeout: 120_000 }, async () => {
  const database = await new PostgreSqlContainer("postgres:16.14-alpine3.24").start();
  const config = parseProductRuntimeConfig({ DATABASE_URL: database.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", WORKSPACE_OWNER_EMAILS: "legacy@example.com", WORKER_IDLE_BACKOFF_MS: "20", RELAY_POLL_MS: "20" });
  let handlers!: Parameters<PostgresRuntimeHttpFactory["build"]>[0];
  let captured: PrototypeGenerationImage[] | undefined;
  let providerCalls = 0;
  const alice: ProductRequestIdentity = { actorId: "google:image-alice", email: "image-alice@example.com", displayName: "Alice", authMethod: "google" };
  const bob: ProductRequestIdentity = { actorId: "google:image-bob", email: "image-bob@example.com", displayName: "Bob", authMethod: "google" };
  const runtime = new ProductRuntime(createPostgresRuntimeComposition(config, { async build(input) { handlers = input; return { async listen() {}, async close() {} }; } }, {
    accountModels: {
      async resolveRoute() { return { providerId: "image-contract", modelOrAgentId: "fixture-model" }; },
      providerFor(actorId) { return { id: "image-contract", async generate(input) {
        providerCalls += 1;
        assert.equal(actorId, alice.actorId); captured = input.referenceImages;
        assert.equal(input.purpose, "design");
        assert.equal(captured?.[0]?.base64, imageBase64);
        const imagePath = generationImageAssetPath(captured![0]!);
        return { providerId: "image-contract", document: buildDocument({ name: "Photo App", preset: "web", defaultViewport: { width: 1280, height: 800 }, entrypoint: "index.html",
          files: [{ path: "index.html", content: `<!doctype html><html lang="en"><head><title>Photo App</title></head><body><h1>Uploaded photograph</h1><img src="${imagePath}" alt="User photograph"></body></html>` }] }, input) };
      } }; },
    },
  }));
  const call = (identity: ProductRequestIdentity, method: string, path: string, body?: unknown) => handlers.workspaceHandler({ method, path, ...(body === undefined ? {} : { body }) }, identity);
  try {
    await runtime.start();
    const access = await call(alice, "GET", "/api/workspace-access"); assert.equal(access.statusCode, 200);
    const projectId = (access.body as { projectId: string }).projectId, prefix = `/api/projects/${encodeURIComponent(projectId)}`;
    const upload = await call(alice, "POST", `${prefix}/image-assets/uploads`, { idempotencyKey: "photo-upload", fileName: "photo.png", mediaType: "image/png", bytesBase64: imageBase64 });
    assert.equal(upload.statusCode, 201, JSON.stringify(upload.body));
    const imageRevision = (upload.body as { revisionId: string }).revisionId;
    const imageReferences = [{ revisionId: imageRevision, name: "Real user photo", role: "asset" }];
    const generationBody = { idempotencyKey: "photo-generation", intent: "Design an App using the actual uploaded photograph", kind: "web", purpose: "design", scope: "project", anchor: { x: 0, y: 0 }, imageReferences };
    const generated = await call(alice, "POST", `${prefix}/generations`, generationBody);
    assert.equal(generated.statusCode, 201, JSON.stringify(generated.body));
    assert.equal(captured?.[0]?.revisionId, imageRevision);
    const draft = (generated.body as { drafts: Array<{ revision: { artifactId: string; revisionId: string; document: { purpose: string; files: Array<{ path: string; content: string }> } } }> }).drafts[0]!.revision;
    assert.equal(draft.document.purpose, "design");
    assert.ok(draft.document.files.some(file => file.path.startsWith("canvas-assets/images/") && file.content.includes(imageBase64)));
    const restored = await call(alice, "GET", `${prefix}/artifacts/${encodeURIComponent(draft.artifactId)}/revisions/${encodeURIComponent(draft.revisionId)}`);
    assert.equal(restored.statusCode, 200);
    assert.equal((restored.body as { revision: { document: { purpose: string } } }).revision.document.purpose, "design");
    const differentPurpose = await call(alice, "POST", `${prefix}/generations`, { ...generationBody, purpose: "prototype" });
    assert.equal(differentPurpose.statusCode, 409);
    assert.equal(providerCalls, 1, "A reused key with different purpose must fail before inference.");
    const exported = await call(alice, "GET", `${prefix}/artifacts/${encodeURIComponent(draft.artifactId)}/revisions/${encodeURIComponent(draft.revisionId)}/export.html`);
    assert.equal(exported.statusCode, 200, JSON.stringify(exported.body));
    assert.ok(String(exported.body).includes(encodeURIComponent(imageBase64)), "Standalone export must retain the exact uploaded pixel bytes.");
    assert.equal((await call(bob, "POST", `${prefix}/generations`, { ...generationBody, idempotencyKey: "foreign-user" })).statusCode, 404);
    const bobAccess = await call(bob, "GET", "/api/workspace-access");
    const bobProject = (bobAccess.body as { projectId: string }).projectId;
    const foreignPin = await call(bob, "POST", `/api/projects/${encodeURIComponent(bobProject)}/generations`, { ...generationBody, idempotencyKey: "foreign-pin" });
    assert.equal(foreignPin.statusCode, 502, "Another project cannot resolve the uploaded image revision.");
    assert.equal(providerCalls, 1, "Unauthorized image references must fail before any model invocation.");
    const forged = await call(alice, "POST", `${prefix}/generations`, { ...generationBody, idempotencyKey: "forged-bytes", referenceImages: captured });
    assert.equal(forged.statusCode, 400, "Durable generation must reject client-supplied image bytes.");
  } finally { await runtime.stop(); await database.stop(); }
});
