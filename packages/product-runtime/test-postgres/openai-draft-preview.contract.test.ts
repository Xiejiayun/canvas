import assert from "node:assert/strict";
import { test } from "node:test";
import { startTestPostgres } from "../../../scripts/test-support/postgres.js";
import { parseProductRuntimeConfig } from "../src/config.js";
import { OpenAiPrototypeGenerationProvider, type PrototypeGenerationProgress } from "../src/prototype-generation-provider.js";
import { createPostgresRuntimeComposition, type PostgresRuntimeHttpFactory } from "../src/postgres-runtime.js";
import { ProductRuntime } from "../src/runtime.js";
import type { ProductRequestIdentity } from "../src/google-auth-store.js";
import { htmlAppResponse } from "../test/fixtures/html-app.js";
import { htmlDesignBriefFixture, isHtmlDesignRequest } from "../test/fixtures/html-design.js";
import { htmlInspectorFixture } from "../test/fixtures/html-inspector.js";

test("OpenAI draft previews persist during review, survive failure and restart, and resume without regenerating source", { timeout: 150_000 }, async () => {
  const database = await startTestPostgres();
  const config = parseProductRuntimeConfig({ DATABASE_URL: database.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", WORKSPACE_OWNER_EMAILS: "legacy@example.com", WORKER_IDLE_BACKOFF_MS: "20", RELAY_POLL_MS: "20" });
  const actor: ProductRequestIdentity = { actorId: "google:draft-preview", email: "draft-preview@example.invalid", displayName: "Draft preview", authMethod: "google" };
  let handlers!: Parameters<PostgresRuntimeHttpFactory["build"]>[0];
  let reachedReview!: () => void, releaseReview!: () => void;
  const reviewing = new Promise<void>(resolve => { reachedReview = resolve; });
  const reviewGate = new Promise<void>(resolve => { releaseReview = resolve; });
  let outage = true, designs = 0, sources = 0, resumedReviews = 0;
  const response = (value: unknown) => Response.json({ output: [{ content: [{ type: "output_text", text: JSON.stringify(value) }] }] });
  const createRuntime = () => {
    const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "fixture-model", protocol: "openai-responses", timeoutMs: 1000,
      htmlAppInspector: htmlInspectorFixture(),
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        if (isHtmlDesignRequest(body)) { designs++; return response(htmlDesignBriefFixture()); }
        if (body.text.format.name !== "canvas_html_visual_review") { sources++; return response(htmlAppResponse()); }
        if (outage) { reachedReview(); await reviewGate; return new Response("Authentication expired", { status: 401 }); }
        return response({ approved: true, feedback: "The booking flow is complete.", probes: ++resumedReviews === 1
          ? [{ entrypoint: "index.html", width: 390, type: "click", selector: "#book", value: null, key: null, expect: { selector: "#status", state: "text", value: "Booking confirmed locally" } }] : [] });
      },
    });
    return new ProductRuntime(createPostgresRuntimeComposition(config, { async build(input) { handlers = input; return { async listen() {}, async close() {} }; } }, {
      accountModels: { async resolveRoute() { return { providerId: provider.id, modelOrAgentId: "fixture-model" }; }, providerFor() { return provider; } },
    }));
  };
  const call = (method: string, path: string, body?: unknown, observer?: (progress: PrototypeGenerationProgress) => void) => handlers.workspaceHandler({ method, path, ...(body === undefined ? {} : { body }) }, actor, undefined, observer);
  let runtime = createRuntime();
  let pending: ReturnType<typeof call> | undefined;
  type PublicRun = { generationId: string; status: string; canResume: boolean; progress: PrototypeGenerationProgress; pagePreviews: NonNullable<PrototypeGenerationProgress["pagePreview"]>[] };
  const readWorkspace = async (prefix: string) => {
    const result = await call("GET", `${prefix}/workspace`);
    assert.equal(result.statusCode, 200);
    return result.body as { generations: PublicRun[]; prototypes: Array<{ revision: { document: unknown } }> };
  };
  try {
    await runtime.start();
    const access = await call("GET", "/api/workspace-access");
    assert.equal(access.statusCode, 200);
    const prefix = `/api/projects/${encodeURIComponent((access.body as { projectId: string }).projectId)}`;
    const updates: PrototypeGenerationProgress[] = [];
    pending = call("POST", `${prefix}/generations`, { idempotencyKey: "draft-preview", intent: "Build a booking website", kind: "web", purpose: "prototype", scope: "project", anchor: { x: 42, y: 84 } }, progress => updates.push(progress));
    await reviewing;
    const active = await readWorkspace(prefix);
    const run = active.generations[0]!;
    assert.equal(run.status, "running");
    assert.equal(active.prototypes.length, 0, "A visible candidate is not a committed artifact.");
    assert.equal(run.pagePreviews.length, 1);
    assert.equal(run.progress.pages?.[0]?.scope, "entrypoint");
    assert.equal(run.progress.pagePreview, undefined, "Public progress avoids duplicating source already in pagePreviews.");
    assert.ok(run.progress.steps.some(step => step.status !== "complete"));
    assert.equal("checkpoint" in run, false);
    const preview = run.pagePreviews[0]!;
    releaseReview();
    const failure = await pending;
    assert.equal(failure.statusCode, 502, JSON.stringify(failure.body));
    assert.equal(updates.filter(update => update.pagePreview !== undefined).length, 1);
    const failed = (await readWorkspace(prefix)).generations[0]!;
    assert.equal(failed.status, "failed");
    assert.equal(failed.canResume, true);
    assert.deepEqual(failed.pagePreviews, [preview]);
    assert.equal(failed.progress.steps.find(step => step.id === "review")?.status, "failed");

    await runtime.stop();
    outage = false;
    runtime = createRuntime(); await runtime.start();
    const reopened = (await readWorkspace(prefix)).generations[0]!;
    assert.deepEqual(reopened.pagePreviews, [preview]);
    assert.equal(reopened.progress.pages?.[0]?.scope, "entrypoint");
    const resumed = await call("POST", `${prefix}/generations/${encodeURIComponent(run.generationId)}/resume`, {});
    assert.equal(resumed.statusCode, 201, JSON.stringify(resumed.body));
    const completed = await readWorkspace(prefix);
    assert.equal(completed.prototypes.length, 1);
    assert.deepEqual(completed.prototypes[0]?.revision.document, preview.document);
    assert.deepEqual(completed.generations[0]?.pagePreviews, []);
    assert.equal(completed.generations[0]?.status, "completed");
    assert.equal(designs, 1); assert.equal(sources, 1); assert.equal(resumedReviews, 2);
  } finally {
    releaseReview();
    await pending?.catch(() => undefined);
    await runtime.stop();
    await database.stop();
  }
});
