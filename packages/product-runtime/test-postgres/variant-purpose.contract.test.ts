import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { Pool } from "pg";
import type { HtmlPrototypeDocument } from "@societas/prototype-artifacts";
import { startTestPostgres } from "../../../scripts/test-support/postgres.js";
import { parseProductRuntimeConfig } from "../src/config.js";
import { GenerationFailure } from "../src/generation-failure.js";
import type { ProductRequestIdentity } from "../src/google-auth-store.js";
import { createPostgresRuntimeComposition, type PostgresRuntimeHttpFactory } from "../src/postgres-runtime.js";
import { buildDocument, type PrototypeGenerationInput } from "../src/prototype-generation-provider.js";
import { ProductRuntime } from "../src/runtime.js";

type Receipt = { drafts: Array<{ revision: {
  artifactId: string; revisionId: string; document: HtmlPrototypeDocument;
  variant?: { baseArtifactRevisionId: string; baseContentHash: string; modelRoute: { modelId: string } };
} }> };

test("HTML variant purpose survives HTTP retries and PostgreSQL runtime recovery without replacing its source", { timeout: 120_000 }, async () => {
  const database = await startTestPostgres();
  const pool = new Pool({ connectionString: database.getConnectionUri() });
  const config = parseProductRuntimeConfig({ DATABASE_URL: database.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", ENABLED_MODEL_IDS: "variant-one,variant-two", WORKSPACE_OWNER_EMAILS: "legacy@example.com", WORKER_IDLE_BACKOFF_MS: "20", RELAY_POLL_MS: "20" });
  const alice: ProductRequestIdentity = { actorId: "google:variant-alice", email: "variant-alice@example.invalid", displayName: "Alice", authMethod: "google" };
  const bob: ProductRequestIdentity = { actorId: "google:variant-bob", email: "variant-bob@example.invalid", displayName: "Bob", authMethod: "google" };
  const inputs: PrototypeGenerationInput[] = [];
  const transportErrors: string[] = [];
  let baseUrl = "", interruptVariant = true;
  const createRuntime = () => new ProductRuntime(createPostgresRuntimeComposition(config, {
    async build(handlers: Parameters<PostgresRuntimeHttpFactory["build"]>[0]) {
      // Real loopback HTTP with explicitly controlled test identities; this does
      // not exercise the Google OAuth transport or a live model account.
      const server = createServer((request, response) => {
        void (async () => {
          let source = "";
          for await (const chunk of request) source += chunk.toString();
          const result = await handlers.workspaceHandler({ method: request.method ?? "GET", path: request.url ?? "/", ...(source === "" ? {} : { body: JSON.parse(source) }) }, request.headers["x-test-actor"] === "bob" ? bob : alice);
          response.writeHead(result.statusCode, { "content-type": "application/json" });
          response.end(JSON.stringify(result.body));
        })().catch((error: unknown) => {
          transportErrors.push(String(error));
          response.writeHead(500, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: String(error) }));
        });
      });
      return {
        async listen() {
          await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
          const address = server.address();
          assert.ok(address && typeof address !== "string");
          baseUrl = `http://127.0.0.1:${address.port}`;
        },
        async close() { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); },
      };
    },
  }, {
    accountModels: {
      async resolveRoute() { return { providerId: "variant-contract", modelOrAgentId: "variant-one" }; },
      providerFor() { return { id: "variant-contract", async generate(input) {
        inputs.push(input);
        const document = buildDocument({ name: "Museum visit", preset: "web", defaultViewport: { width: 1280, height: 800 }, entrypoint: "index.html", files: [
          { path: "index.html", content: '<!doctype html><html><head><title>Museum visit</title></head><body><h1>Material Futures</h1><p>Gallery Street, Tuesday to Sunday</p></body></html>' },
        ] }, input);
        if (input.referenceDocuments?.some(reference => reference.name === "Variant base") && interruptVariant) {
          interruptVariant = false;
          await input.onCheckpoint?.({ version: 1, providerId: "variant-contract", prototypeId: input.prototypeId, document,
            tasks: [{ id: "review", label: "Review design", kind: "artifact", status: "failed" }], progress: { steps: [{ id: "review", label: "Review design", status: "failed" }], sources: [] } });
          throw new GenerationFailure("generation_session_failed", { provider: "copilot-sdk", model: "variant-one", stage: "session", operation: "session_event", errorCategory: "rate_limit", httpStatus: 429 });
        }
        return { providerId: "variant-contract", document };
      } }; },
    },
  }));
  const call = async (method: string, path: string, body?: unknown, actor = "alice") => {
    const response = await fetch(`${baseUrl}${path}`, { method, headers: { "content-type": "application/json", "x-test-actor": actor }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { statusCode: response.status, body: await response.json() as Record<string, unknown> };
  };
  let runtime = createRuntime();
  try {
    await runtime.start();
    const access = await call("GET", "/api/workspace-access");
    assert.equal(access.statusCode, 200);
    const projectId = String(access.body["projectId"]), prefix = `/api/projects/${encodeURIComponent(projectId)}`;
    const baseResponse = await call("POST", `${prefix}/generations`, { idempotencyKey: "design-source", intent: "Design a museum visit page", kind: "web", purpose: "design", scope: "project", anchor: { x: 0, y: 0 } });
    assert.equal(baseResponse.statusCode, 201, JSON.stringify(baseResponse.body));
    const base = (baseResponse.body as Receipt).drafts[0]!.revision;
    assert.equal(base.document.purpose, "design");
    const body = { idempotencyKey: "inherit-design", intent: "Create an independent direction", kind: "web", scope: "prototype", anchor: { x: 1400, y: 0 }, modelId: "variant-one", variantBaseRevisionId: base.revisionId };
    const interrupted = await call("POST", `${prefix}/generations`, body);
    assert.equal(interrupted.statusCode, 502, JSON.stringify(interrupted.body));
    assert.equal(inputs.length, 2);
    assert.equal(inputs[1]!.purpose, "design");
    const stored = await pool.query<{ generation_id: string; provider_input: { purpose: string }; request: Record<string, unknown> }>("SELECT generation_id, provider_input, request FROM canvas_generation_run WHERE project_id = $1 AND request->>'idempotencyKey' = $2", [projectId, body.idempotencyKey]);
    assert.equal(stored.rows.length, 1);
    assert.equal(stored.rows[0]!.request["purpose"], undefined, "The HTTP request did not supply the inherited purpose.");
    assert.equal(stored.rows[0]!.provider_input.purpose, "design", "The resolved purpose must be durable before the provider runs.");
    const resumePath = `${prefix}/generations/${encodeURIComponent(stored.rows[0]!.generation_id)}/resume`;
    await runtime.stop(); runtime = createRuntime(); await runtime.start();
    assert.equal((await call("POST", resumePath, {}, "bob")).statusCode, 404);
    assert.equal((await call("POST", `${prefix}/generations`, { ...body, purpose: "prototype" })).statusCode, 409);
    assert.equal(inputs.length, 2, "Unauthorized or drifted requests must not invoke a provider.");
    const resumed = await call("POST", resumePath, {});
    assert.equal(resumed.statusCode, 201, JSON.stringify(resumed.body));
    assert.equal(inputs.length, 3);
    assert.equal(inputs[2]!.purpose, "design");
    assert.deepEqual(inputs[2]!.referenceDocuments, inputs[1]!.referenceDocuments);
    assert.deepEqual(inputs[2]!.promptContext, inputs[1]!.promptContext);
    assert.equal(inputs[2]!.now, inputs[1]!.now);
    assert.equal(inputs[2]!.resumeCheckpoint?.document?.kind, "html");
    const variant = (resumed.body as Receipt).drafts[0]!.revision;
    assert.equal(variant.document.purpose, "design");
    assert.notEqual(variant.artifactId, base.artifactId);
    assert.equal(variant.variant?.baseArtifactRevisionId, base.revisionId);
    assert.equal(variant.variant?.modelRoute.modelId, "variant-one");
    assert.deepEqual((await call("POST", `${prefix}/generations`, body)).body["drafts"], resumed.body["drafts"]);
    assert.deepEqual((await call("POST", resumePath, {})).body["drafts"], resumed.body["drafts"]);
    assert.equal(inputs.length, 3, "Both retry paths reuse the same committed variant.");
    const explicit = await call("POST", `${prefix}/generations`, { ...body, idempotencyKey: "explicit-prototype", modelId: "variant-two", purpose: "prototype", anchor: { x: 2800, y: 0 } });
    assert.equal(explicit.statusCode, 201, JSON.stringify(explicit.body));
    assert.equal((explicit.body as Receipt).drafts[0]!.revision.document.purpose, "prototype");
    assert.equal(inputs.at(-1)!.purpose, "prototype");
    const original = await call("GET", `${prefix}/artifacts/${encodeURIComponent(base.artifactId)}/revisions/${encodeURIComponent(base.revisionId)}`);
    assert.equal(original.statusCode, 200);
    assert.deepEqual((original.body["revision"] as typeof base).document, base.document);
    const count = await pool.query<{ count: number }>("SELECT COUNT(*)::integer AS count FROM prototype_artifact_revision WHERE artifact_id = $1", [variant.artifactId]);
    assert.equal(count.rows[0]!.count, 1);
    assert.deepEqual(transportErrors, []);
  } finally { await runtime.stop(); await pool.end(); await database.stop(); }
});
