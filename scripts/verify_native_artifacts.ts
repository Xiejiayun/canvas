/** Real App -> HTTP -> PostgreSQL acceptance for native versioned resources.
 * Identity is a loopback fixture; documents, resources, mutation admission,
 * history, browser editors and runtime restart use production implementations.
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { createServer, type ViteDevServer } from "vite";
import type { Browser } from "../apps/browser-runner/node_modules/playwright/index.js";
import { createProductServer, type ProductApiHandlers } from "../apps/product/src/server/app.js";
import type { ProductAuthService } from "../apps/product/src/server/google-auth.js";
import { createPostgresRuntimeComposition, parseProductRuntimeConfig, ProductRuntime, type ProductRequestIdentity } from "../packages/product-runtime/src/index.js";
import { ARTIFACT_CLIENT_CAPABILITIES, collectArtifactResourceRefs, type ArtifactPlacementMutation, type ArtifactPlacementMutationResult, type EditableArtifactRevisionRecord, type NativeArtifactDocument, type NativeUserReviewState } from "../packages/editable-artifact-contracts/src/index.js";
import { createDeskDocument, migrateToSpace } from "../packages/scene-core/src/index.js";
import { enclosureFixture } from "../packages/scene-core/test/doctype-scene/boolean-fixtures.js";
import { triangleFixture } from "../packages/scene-core/test/glb-fixtures.js";
import { initialPosterScene } from "../packages/poster-core/src/index.js";
import { startTestPostgres } from "./test-support/postgres.js";
import { startNativeModelHttpFixture } from "./test-support/native-model-http.js";
import { reference, subject, tableInput } from "./test-support/scene-modeling.js";
import { startNativeRunnerHttp } from "./test-support/native-runner-http.js";
import { nativeVariantSource } from "./test-support/native-variant-source.js";
import { CanvasClient, type CanvasNativeExportRequest } from "../packages/canvas-sdk/src/index.js";
import type { SubmissionRecoveryRecord } from "../apps/product/src/client/submission-recovery-store.js";
import type { CreateTaskInput } from "../apps/product/src/client/lifecycle-api.js";

const root = resolve(process.cwd());
const { chromium } = createRequire(resolve(root, "apps/browser-runner/package.json"))("playwright") as typeof import("../apps/browser-runner/node_modules/playwright/index.js");
const output = resolve(process.env.CANVAS_NATIVE_OUTPUT ?? "output/playwright/native-artifacts");
const owner: ProductRequestIdentity = { actorId: "google:native-browser-owner", email: "native-browser@example.invalid", displayName: "Native acceptance", authMethod: "google" };
const now = "2026-10-30T00:00:00.000Z";
interface Workspace {
  boardId: string;
  board: { boardRevision: number };
  prototypes: Array<{ elementId: string; elementRevision: number; artifactHeadRevisionId: string; revision: EditableArtifactRevisionRecord }>;
  generations?: Array<{ generationId: string; status: string; failure?: unknown }>;
}

async function main() {
  await mkdir(output, { recursive: true });
  const postgres = await startTestPostgres();
  const variantModels = ["native-browser-model", "native-browser-alternative"];
  const modelHttp = await startNativeModelHttpFixture(undefined, undefined, variantModels);
  const nativeRunner = await startNativeRunnerHttp(root, output);
  const config = parseProductRuntimeConfig({ DATABASE_URL: postgres.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", MODEL_OR_AGENT_ID: variantModels[0]!, ENABLED_MODEL_IDS: variantModels.join(","), WORKSPACE_OWNER_EMAILS: owner.email, WORKER_IDLE_BACKOFF_MS: "50", RELAY_POLL_MS: "50", BROWSER_RUNNER_URL: nativeRunner.url, BROWSER_RUNNER_TOKEN_FILE: nativeRunner.tokenFile, BROWSER_RUNNER_TIMEOUT_MS: "120000" });
  let backend = "", port = 0;
  let vite: ViteDevServer | undefined;
  let browser: Browser | undefined;
  const unavailable = async () => { throw new Error("OAuth is outside loopback native acceptance."); };
  const sdkToken = `canvas_pat_${"x".repeat(43)}`;
  const auth: ProductAuthService = { publicConfig: () => ({ googleEnabled: false, developmentAuth: true, accessRestricted: true }), authenticate: async () => owner, authenticateApiToken: async header => header === `Bearer ${sdkToken}` ? owner : undefined, authenticateGoogleAccessToken: async () => owner, beginGoogleLogin: unavailable, completeGoogleLogin: unavailable, logout: async () => "", clearStateCookie: () => "" };
  const createRuntime = () => new ProductRuntime(createPostgresRuntimeComposition(config, { async build(input) {
    const absent = async () => ({ statusCode: 404, body: {} });
    // The account uses the controlled HTTP model above; expose its settings to
    // the home composer without exercising credential storage or live OAuth.
    const workspace: ProductApiHandlers["workspace"] = async (raw, ...args) => {
      const request = raw as { path: string; method: string };
      if (request.method === "GET" && request.path === "/api/account/model-connection") return { statusCode: 200, body: { connection: { version: 1, protocol: "openai-responses", baseUrl: "http://127.0.0.1/native-model-fixture", model: "native-browser-model", timeoutMs: 10_000, hasApiKey: true, verifiedAt: now, updatedAt: now } } };
      return input.workspaceHandler(raw, ...args);
    };
    const handlers: ProductApiHandlers = { workspace, workflowGraph: input.workflowGraphHandler, workflowRun: input.workflowRunHandler, workflowSchedule: input.workflowScheduleHandler, candidateApply: input.candidateHandler, agentLifecycle: input.handler, presence: input.presenceHandler, boardCommand: absent, undoRedo: absent };
    const app = await createProductServer({ serveStatic: false, auth, apiHandlers: handlers, generationInteractions: input.generationInteractions });
    return { async listen() { backend = await app.listen({ host: "127.0.0.1", port }); port = Number(new URL(backend).port); }, close: () => app.close() };
  } }, { accountModels: modelHttp.accountModels(owner.actorId) }));
  let runtime = createRuntime();
  const report: Record<string, unknown> = { status: "running", authentication: "loopback authenticated owner/token fixture; live OAuth and token issuance not exercised", model: "deterministic loopback HTTP; actual provider, candidate and transaction pipeline; live inference not exercised", persistence: "isolated PostgreSQL 16", browser: "Chromium with software WebGL", apiMocks: ["GET /api/account/model-connection returns controlled model metadata"], artifactApiMocks: false };
  const checkpoint = async (stage: string) => {
    Object.assign(report, { stage, checkpointAt: new Date().toISOString() });
    await writeFile(resolve(output, "result.json"), JSON.stringify(report, null, 2));
    console.log(`Native artifacts: ${stage}`);
  };
  async function api<T>(suffix: string, body?: unknown): Promise<T> {
    const response = await fetch(`${backend}/api/projects/${config.projectId}${suffix}`, {
      ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
      headers: { "content-type": "application/json", "x-canvas-artifact-capabilities": JSON.stringify(ARTIFACT_CLIENT_CAPABILITIES), origin: backend },
    });
    const result = await response.json();
    assert.ok(response.ok, `${suffix}: ${response.status} ${JSON.stringify(result)}`);
    return result as T;
  }
  const read = () => api<Workspace>(`/workspace?boardId=${config.boardId}`);
  const mutate = (body: ArtifactPlacementMutation) => api<ArtifactPlacementMutationResult>(`/artifact-mutations?boardId=${config.boardId}`, body);
  async function until<T>(readValue: () => Promise<T>, matches: (value: T) => boolean, description: string, timeoutMs = 30_000) {
    const deadline = Date.now() + timeoutMs;
    let value = await readValue();
    while (!matches(value) && Date.now() < deadline) { await new Promise(done => setTimeout(done, 100)); value = await readValue(); }
    assert.ok(matches(value), `${description}: ${JSON.stringify(value)}`);
    return value;
  }
  try {
    await runtime.start();
    await read();
    const scene: NativeArtifactDocument = { schemaVersion: 1, kind: "scene", prototypeId: "native-browser-scene", name: "Versioned Scene", createdAt: now, updatedAt: now, content: createDeskDocument() };
    const poster: NativeArtifactDocument = { schemaVersion: 1, kind: "poster", prototypeId: "native-browser-poster", name: "Versioned Poster", createdAt: now, updatedAt: now, content: { format: "canvas-poster/1", scene: initialPosterScene(), resources: {} } };
    const sceneCreated = await mutate({ operation: "create", mutationId: "seed-scene", clientTimestamp: now, document: scene, resources: [], placement: { placementId: "scene-A", x: 60, y: 80, width: 420, height: 300 } });
    const initialRevision = sceneCreated.revision!;
    await mutate({ operation: "place", mutationId: "seed-second-placement", clientTimestamp: now, source: { artifactId: scene.prototypeId, revisionId: initialRevision.revisionId }, placement: { placementId: "scene-B", x: 540, y: 80, width: 420, height: 300 } });
    const posterCreated = await mutate({ operation: "create", mutationId: "seed-poster", clientTimestamp: now, document: poster, resources: [], placement: { placementId: "poster-P", x: 60, y: 430, width: 420, height: 300 } });
    await checkpoint("real-native-http-seed-ready");

    const access = { projectId: config.projectId, actor: owner, role: "owner", capabilities: { read: true, edit: true, comment: true, manageMembers: true } };
    const entry = resolve(output, "entry.tsx");
    await writeFile(entry, `import React from "react";import{createRoot}from"react-dom/client";import{App}from"/src/client/App.tsx";import"@fontsource-variable/inter";import"/src/client/styles.css";createRoot(document.getElementById("root")).render(<App authUser={${JSON.stringify(owner)}} initialWorkspaceAccess={${JSON.stringify(access)}}/>);`);
    vite = await createServer({ configFile: resolve(root, "apps/product/vite.config.ts"), root: resolve(root, "apps/product"), resolve: { dedupe: ["react", "react-dom", "@fontsource-variable/inter"] }, server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] }, fs: { allow: [root] }, proxy: { "/api": { target: backend, changeOrigin: true } } }, plugins: [{ name: "native-acceptance", configureServer(server) { server.middlewares.use("/native-acceptance", async (_request, response) => { response.setHeader("content-type", "text/html"); response.end(await server.transformIndexHtml("/native-acceptance", `<html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,"></head><body><div id="root"></div><script type="module" src="/@fs/${entry.replaceAll("\\", "/")}"></script></body></html>`)); }); } }] });
    await vite.listen();
    const address = vite.httpServer!.address(); assert.ok(address !== null && typeof address !== "string");
    const url = `http://127.0.0.1:${address.port}/native-acceptance?canvasId=${config.boardId}&view=canvas`;
    const executablePath = process.env.BROWSER_EXECUTABLE_PATH ?? process.env.A26_CHROMIUM_PATH;
    // Keep default-redacted transport diagnostics for intermittent module loads;
    // a caught editor import failure does not emit an uncaught pageerror.
    browser = await chromium.launch({ headless: true, args: ["--enable-unsafe-swiftshader", `--log-net-log=${resolve(output, "chromium-netlog.json")}`], ...(executablePath ? { executablePath } : {}) });
    let context = await browser.newContext({ viewport: { width: 1700, height: 1200 } });
    let page = await context.newPage();
    const errors: string[] = [];
    report.browserErrors = errors;
    const loadingEvents: unknown[] = [];
    report.loadingEvents = loadingEvents;
    const recordErrors = () => {
      page.on("console", message => { if (message.type() === "error") loadingEvents.push({ type: "console", text: message.text(), location: message.location(), at: new Date().toISOString() }); });
      page.on("pageerror", (error: Error) => errors.push(error.message));
      page.on("requestfailed", request => loadingEvents.push({ type: "requestfailed", url: request.url(), resourceType: request.resourceType(), failure: request.failure(), at: new Date().toISOString() }));
      page.on("response", response => { if (response.status() >= 400) loadingEvents.push({ type: "response", url: response.url(), status: response.status(), at: new Date().toISOString() }); });
      page.on("framenavigated", frame => { if (frame === page.mainFrame()) loadingEvents.push({ type: "navigation", url: frame.url(), at: new Date().toISOString() }); });
    };
    recordErrors();
    page.setDefaultTimeout(30_000);
    const openScene = async (placement: string) => {
      await page.locator(".react-flow__controls-fitview").click();
      await page.locator(`[data-prototype="${placement}"]`).getByRole("button", { name: "Open Scene", exact: true }).click();
      await page.getByTestId("scene-editor").waitFor({ timeout: 60_000 });
      assert.equal(await page.locator('[data-testid="scene-editor"]').count(), 1);
      assert.equal(await page.locator('[data-testid="poster-editor"]').count(), 0);
    };
    const openPoster = async (placement: string) => {
      await page.locator(".react-flow__controls-fitview").click();
      await page.locator(`[data-prototype="${placement}"]`).getByRole("button", { name: "Open Poster", exact: true }).click();
      await page.getByTestId("poster-editor").waitFor({ timeout: 60_000 });
    };
    const expectSaveBadge = async (dirty: boolean) => {
      await page.waitForFunction(expected => window.document.querySelector(".sync-badge")?.textContent === expected, dirty ? "Canvas savedEditor unsaved" : "Canvas saved");
    };
    const closeEditor = async () => { await page.locator(".native-artifact-host__toolbar").getByRole("button", { name: "关闭", exact: true }).click(); await page.locator(".native-artifact-host").waitFor({ state: "detached" }); await expectSaveBadge(false); };
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.locator('[data-prototype="scene-A"]').waitFor({ timeout: 120_000 });
    await expectSaveBadge(false);
    await page.screenshot({ path: resolve(output, "01-mixed-canvas.png") });
    await openScene("scene-A");
    const personalReview = (artifactId: string, revisionId: string) => api<NativeUserReviewState>(`/native-user-reviews?${new URLSearchParams({ artifactId, revisionId })}`);
    const reviewPanel = () => page.locator(".native-user-review");
    await reviewPanel().locator("summary").click();
    await reviewPanel().getByRole("button", { name: "标记可用", exact: true }).click();
    const initialDecision = await until(() => personalReview(scene.prototypeId, initialRevision.revisionId), value => value.latest?.decision === "ready", "Scene user decision is durably stored");
    assert.equal(initialDecision.latest!.actorId, owner.actorId); assert.equal(initialDecision.sourceContentHash, initialRevision.contentHash);
    await reviewPanel().locator("summary").click();
    const triangle = triangleFixture().bytes;
    await page.getByLabel("导入模型文件", { exact: true }).setInputFiles({ name: "triangle.glb", mimeType: "model/gltf-binary", buffer: Buffer.from(triangle) });
    await page.getByRole("button", { name: "选择 Triangle", exact: true }).waitFor();
    const originalName = Object.values(scene.content.scene.nodes).find(node => node.kind === "primitive")!.name;
    await page.getByRole("button", { name: `选择 ${originalName}`, exact: true }).click();
    await page.getByLabel("对象名称", { exact: true }).fill("Durable scene revision 2");
    await page.getByRole("button", { name: "聚焦选中 F", exact: true }).click();
    await expectSaveBadge(true);
    await page.screenshot({ path: resolve(output, "01b-unsaved-scene-status.png") });
    await page.locator(".native-artifact-host__toolbar").getByRole("button", { name: "保存并保留旧版", exact: true }).click();
    const afterSave = await until(read, value => value.prototypes.find(item => item.elementId === "scene-A")?.revision.revisionId !== initialRevision.revisionId, "Scene A advances");
    await expectSaveBadge(false);
    const saved = afterSave.prototypes.find(item => item.elementId === "scene-A")!.revision;
    assert.equal((await personalReview(scene.prototypeId, saved.revisionId)).latest, null, "A new saved revision cannot inherit acceptance");
    await page.locator(`.native-user-review[data-review-revision="${saved.revisionId}"]`).waitFor();
    await reviewPanel().locator("summary").click();
    await reviewPanel().getByLabel("验收备注", { exact: true }).fill("Check the imported model placement");
    await reviewPanel().getByRole("button", { name: "需要修改", exact: true }).click();
    const savedDecision = await until(() => personalReview(scene.prototypeId, saved.revisionId), value => value.latest?.decision === "needs_changes", "Scene revision-specific change request persists");
    await reviewPanel().locator("summary").click();
    assert.equal(afterSave.prototypes.length, 4);
    assert.equal(afterSave.prototypes.find(item => item.elementId === "scene-B")!.revision.revisionId, initialRevision.revisionId);
    assert.equal(afterSave.prototypes.filter(item => item.revision.artifactId === scene.prototypeId && item.revision.revisionId === initialRevision.revisionId).length, 2);
    const resource = collectArtifactResourceRefs(saved.document)[0]!;
    assert.equal(resource.hash, `sha256:${createHash("sha256").update(triangle).digest("hex")}`);
    const resourceUrl = `${backend}/api/projects/${config.projectId}/artifact-resources/${encodeURIComponent(resource.hash)}?artifactId=${scene.prototypeId}&revisionId=${saved.revisionId}`;
    const materialized = await fetch(resourceUrl); assert.equal(materialized.status, 200);
    assert.deepEqual(Buffer.from(await materialized.arrayBuffer()), Buffer.from(triangle));
    await checkpoint("browser-upload-save-keeps-independent-placement-pins");

    await page.getByLabel("对象名称", { exact: true }).fill("Recovered unsaved scene");
    await page.getByRole("button", { name: "聚焦选中 F", exact: true }).click();
    await closeEditor();
    await page.reload({ waitUntil: "domcontentloaded" });
    await openScene("scene-A");
    await page.getByRole("button", { name: "选择 Recovered unsaved scene", exact: true }).click();
    assert.equal(await page.getByLabel("对象名称", { exact: true }).inputValue(), "Recovered unsaved scene");
    await expectSaveBadge(true);
    assert.equal((await read()).prototypes.find(item => item.elementId === "scene-A")!.revision.revisionId, saved.revisionId);
    await closeEditor();
    await checkpoint("opaque-local-recovery-survives-browser-reload");

    // A clean browser context proves reads use committed manifests, not recovered/upload bytes.
    await context.close();
    await runtime.stop(); runtime = createRuntime(); await runtime.start();
    context = await browser.newContext({ viewport: { width: 1700, height: 1200 } }); page = await context.newPage(); recordErrors(); page.setDefaultTimeout(30_000);
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await openScene("scene-A");
    await page.getByRole("button", { name: "选择 Triangle", exact: true }).waitFor();
    await page.getByRole("button", { name: "选择 Durable scene revision 2", exact: true }).waitFor();
    await expectSaveBadge(false);
    assert.deepEqual((await personalReview(scene.prototypeId, saved.revisionId)).latest, savedDecision.latest);
    assert.deepEqual((await personalReview(scene.prototypeId, initialRevision.revisionId)).latest, initialDecision.latest);
    await reviewPanel().locator("summary").click();
    await reviewPanel().getByRole("button", { name: "撤回我的验收", exact: true }).click();
    await until(() => personalReview(scene.prototypeId, saved.revisionId), value => value.latest?.decision === "withdrawn", "User withdraws only their saved revision decision");
    report.nativeUserReview = { immutableSource: true, newVersionUnreviewed: true, survivedRuntimeAndBrowserRestart: true, withdrawal: true };
    await closeEditor();
    await openScene("scene-B");
    assert.equal(await page.locator(".native-artifact-host__toolbar").getByRole("button", { name: "保存版本", exact: true }).count(), 0);
    await page.getByRole("button", { name: `选择 ${originalName}`, exact: true }).click();
    assert.equal(await page.getByLabel("对象名称", { exact: true }).isDisabled(), true);
    assert.equal(await page.getByRole("button", { name: "选择 Triangle", exact: true }).count(), 0);
    await closeEditor();
    await checkpoint("runtime-restart-restores-exact-versions-and-glb-manifest");

    await page.locator(".canvas-tool-dock").getByRole("button", { name: "Undo", exact: true }).click();
    await until(read, value => value.prototypes.length === 3 && value.prototypes.find(item => item.elementId === "scene-A")?.revision.revisionId === initialRevision.revisionId, "Board undo restores pins");
    assert.equal((await read()).prototypes.find(item => item.elementId === "scene-A")!.artifactHeadRevisionId, saved.revisionId);
    await page.locator(".canvas-tool-dock").getByRole("button", { name: "Redo", exact: true }).click();
    await until(read, value => value.prototypes.length === 4 && value.prototypes.find(item => item.elementId === "scene-A")?.revision.revisionId === saved.revisionId, "Board redo restores saved placement");
    assert.equal((await fetch(resourceUrl)).status, 200, "Undo/redo must retain immutable resource bytes");
    await checkpoint("board-undo-redo-retains-revision-and-materials");

    await openPoster("poster-P");
    assert.equal(await page.getByTestId("scene-editor").count(), 0);
    await page.getByLabel("页面名称", { exact: true }).fill("Durable Poster page");
    await page.locator(".canvas-poster-editor").focus();
    await expectSaveBadge(true);
    await page.locator(".native-artifact-host__toolbar").getByRole("button", { name: "保存版本", exact: true }).click();
    await until(read, value => value.prototypes.find(item => item.elementId === "poster-P")?.revision.revisionId !== posterCreated.revision!.revisionId, "Poster save commits");
    await expectSaveBadge(false);
    await checkpoint("workspace-save-status-follows-drafts-and-durable-revisions");
    const posterRevision = (await read()).prototypes.find(item => item.elementId === "poster-P")!.revision;
    await page.locator(`.native-user-review[data-review-revision="${posterRevision.revisionId}"]`).waitFor();
    await reviewPanel().locator("summary").click();
    await reviewPanel().getByRole("button", { name: "标记可用", exact: true }).click();
    await until(() => personalReview(poster.prototypeId, posterRevision.revisionId), value => value.latest?.decision === "ready", "Poster review uses its saved revision");
    await reviewPanel().locator("summary").click();
    await page.screenshot({ path: resolve(output, "02-poster-editor.png") });
    await closeEditor();
    await page.getByRole("button", { name: "Project resources", exact: true }).first().click();
    const library = page.getByRole("complementary", { name: "Project resource library" });
    await library.getByRole("button").filter({ hasText: "Versioned Scene" }).click();
    await library.locator(".resource-version-list button").filter({ hasText: "v1" }).click();
    await library.getByRole("button", { name: "Fork v1", exact: true }).click();
    const forked = await until(read, value => value.prototypes.length === 5, "Historical fork placed");
    const fork = forked.prototypes.find(item => item.revision.artifactId !== scene.prototypeId && item.revision.artifactId !== poster.prototypeId)!;
    assert.ok(fork); assert.equal(fork.revision.document.kind, "scene");
    assert.notEqual(fork.revision.artifactId, scene.prototypeId);
    assert.deepEqual(collectArtifactResourceRefs(fork.revision.document), [], "Fork retains the selected old revision without later GLB");
    await page.getByRole("button", { name: "Close resource library", exact: true }).click();
    await page.screenshot({ path: resolve(output, "03-independent-versions.png") });

    // The converter must bind the saved revision even when the editor has a dirty draft.
    await openScene("scene-A");
    await page.getByRole("button", { name: "选择 Durable scene revision 2", exact: true }).click();
    await page.getByLabel("对象名称", { exact: true }).fill("Unsaved conversion draft");
    await page.getByRole("button", { name: "聚焦选中 F", exact: true }).click();
    await page.getByRole("button", { name: "从已保存版本创建海报", exact: true }).click();
    await page.getByTestId("poster-editor").waitFor({ timeout: 60_000 });
    await expectSaveBadge(false);
    await page.getByText("场景来源 · 固定版本", { exact: true }).click();
    await page.locator(`[data-source-revision="${saved.revisionId}"]`).waitFor();
    const convertedWorkspace = await until(read, value => value.prototypes.length === 6, "Scene-derived Poster is placed");
    const converted = convertedWorkspace.prototypes.find(item => item.revision.document.kind === "poster" && item.revision.artifactId !== poster.prototypeId)!;
    assert.ok(converted); assert.equal(converted.revision.document.kind, "poster");
    const origin = converted.revision.document.resourceOrigins!["scene-render"]!;
    assert.equal(origin.source.revisionId, saved.revisionId);
    assert.equal(origin.source.contentHash, saved.contentHash);
    assert.equal(origin.viewId, "default");
    const sdk = new CanvasClient({ baseUrl: backend, token: sdkToken });
    const png = await sdk.readArtifactResource(config.projectId, origin.imageHash, { kind: "revision", artifactId: converted.revision.artifactId, revisionId: converted.revision.revisionId });
    assert.equal(png.mediaType, "image/png");
    assert.equal(`sha256:${createHash("sha256").update(png.bytes).digest("hex")}`, origin.imageHash);
    assert.equal(Buffer.from(png.bytes).readUInt32BE(16), 1600); assert.equal(Buffer.from(png.bytes).readUInt32BE(20), 1200);
    await page.screenshot({ path: resolve(output, "04-scene-derived-poster.png") });
    await closeEditor();
    await checkpoint("scene-to-poster-pins-saved-source-and-own-png");

    // Real UI -> provider HTTP -> immutable candidate -> review/apply -> durable history.
    await openScene("scene-A");
    await page.getByRole("button", { name: "选择 Unsaved conversion draft", exact: true }).click();
    assert.equal(await page.getByLabel("AI 编辑范围", { exact: true }).inputValue(), "selection");
    await page.getByLabel("AI 编辑要求", { exact: true }).fill("Rename only the selected object");
    await page.getByRole("button", { name: "保存并生成候选", exact: true }).click();
    await page.locator(".native-artifact-host").waitFor({ state: "detached" });
    const candidate = page.locator('section[aria-label="Canvas Agent activity"] .candidate-card').first();
    await candidate.waitFor({ timeout: 60_000 });
    assert.equal(modelHttp.calls.length, 1);
    const sceneCall = modelHttp.calls[0]!;
    assert.equal(sceneCall.document.kind, "scene"); assert.equal(sceneCall.scope.scope, "selection");
    assert.equal(sceneCall.scope.objectIds.length, 1);
    const selectedNodeId = sceneCall.scope.objectIds[0]!;
    assert.equal(sceneCall.document.content.scene.nodes[selectedNodeId]!.name, "Unsaved conversion draft");
    const retainedSubmissions = () => page.evaluate(async () => {
      const opening = globalThis.indexedDB.open("canvas-submission-recovery", 1);
      const db = await new Promise<IDBDatabase>((done, fail) => { opening.onsuccess = () => done(opening.result); opening.onerror = () => fail(opening.error); });
      try {
        const request = db.transaction("submissions").objectStore("submissions").getAll();
        return await new Promise<SubmissionRecoveryRecord[]>((done, fail) => { request.onsuccess = () => done(request.result.map((row: { value: SubmissionRecoveryRecord }) => row.value)); request.onerror = () => fail(request.error); });
      } finally { db.close(); }
    });
    const sceneSubmission = (await retainedSubmissions()).find(record => record.draft.prompt === "Rename only the selected object")!;
    assert.ok(sceneSubmission.checkpoint.taskId);
    assert.deepEqual((sceneSubmission.request.input as CreateTaskInput).selectionProjection.selectedSemanticObjectIds, [selectedNodeId]);
    await page.reload({ waitUntil: "domcontentloaded" });
    const retainedScene = page.getByRole("article", { name: "保留的提交：Rename only the selected object", exact: true });
    await retainedScene.getByRole("button", { name: "查看原任务", exact: true }).click();
    await candidate.waitFor({ timeout: 60_000 });
    assert.equal(modelHttp.calls.length, 1, "Recovering the admitted selection task must not execute the model again");
    assert.equal((await retainedSubmissions()).find(record => record.id === sceneSubmission.id)!.checkpoint.taskId, sceneSubmission.checkpoint.taskId);
    const aiBase = (await read()).prototypes.find(item => item.elementId === "scene-A")!.revision;
    assert.notEqual(aiBase.revisionId, saved.revisionId, "Dirty state is saved before the task captures its base");
    await candidate.getByRole("button", { name: "Preview", exact: true }).click();
    await candidate.getByRole("button", { name: "Apply", exact: true }).click();
    const applied = await until(read, value => value.prototypes.find(item => item.elementId === "scene-A")?.revision.revisionId !== aiBase.revisionId, "Scene AI candidate is applied");
    const aiScene = applied.prototypes.find(item => item.elementId === "scene-A")!.revision;
    assert.equal(aiScene.document.kind, "scene");
    assert.equal(aiScene.document.content.scene.nodes[selectedNodeId]!.name, "Native AI Scene 1");
    assert.deepEqual(collectArtifactResourceRefs(aiScene.document), collectArtifactResourceRefs(aiBase.document));
    assert.equal(applied.prototypes.find(item => item.elementId === "scene-B")!.revision.revisionId, initialRevision.revisionId);
    assert.deepEqual(applied.prototypes.find(item => item.elementId === converted.elementId)!.revision, converted.revision);
    await candidate.getByText("Applied", { exact: true }).waitFor();
    await page.locator(".canvas-tool-dock").getByRole("button", { name: "Undo", exact: true }).click();
    await until(read, value => value.prototypes.find(item => item.elementId === "scene-A")?.revision.revisionId === aiBase.revisionId, "Human undo owns the AI apply transaction");
    await page.locator(".canvas-tool-dock").getByRole("button", { name: "Redo", exact: true }).click();
    await until(read, value => value.prototypes.find(item => item.elementId === "scene-A")?.revision.revisionId === aiScene.revisionId, "Human redo restores AI candidate pin");
    await checkpoint("scene-ai-model-http-review-apply-undo-redo");

    await openPoster("poster-P");
    await page.getByLabel("AI 编辑范围", { exact: true }).selectOption("page");
    await page.getByLabel("AI 编辑要求", { exact: true }).fill("Rename this Poster page");
    await page.evaluate(() => {
      const add = globalThis.IDBObjectStore.prototype.add;
      globalThis.IDBObjectStore.prototype.add = function (value, key) {
        if (this.name === "submissions") {
          globalThis.IDBObjectStore.prototype.add = add;
          throw new DOMException("Controlled native submission storage full", "QuotaExceededError");
        }
        return key === undefined ? add.call(this, value) : add.call(this, value, key);
      };
    });
    await page.getByRole("button", { name: "保存并生成候选", exact: true }).click();
    await page.getByRole("alert").filter({ hasText: "Controlled native submission storage full" }).waitFor();
    assert.equal(await page.getByLabel("AI 编辑要求", { exact: true }).inputValue(), "Rename this Poster page");
    assert.equal(await page.getByLabel("AI 编辑范围", { exact: true }).inputValue(), "page");
    assert.equal(modelHttp.calls.length, 1, "Storage failure must not invoke the native model");
    await page.screenshot({ path: resolve(output, "04a-native-submission-storage-full.png") });
    // Drop a response only AFTER real HTTP admission. Retrying must recover the
    // same durable task, not create another candidate or save another revision.
    const taskSubmissions: Array<{ input: unknown; taskId: string }> = [];
    const taskRoute = `**/api/boards/${config.boardId}/agent-tasks`;
    await page.route(taskRoute, async route => {
      if (route.request().method() !== "POST") { await route.continue(); return; }
      const response = await route.fetch();
      assert.ok(response.ok(), "Controlled response loss must follow successful real task admission");
      const body = await response.json();
      taskSubmissions.push({ input: route.request().postDataJSON(), taskId: body.taskAttempt.task.task.id });
      if (taskSubmissions.length === 1) await route.abort("failed");
      else await route.fulfill({ response });
    });
    await page.getByRole("button", { name: "保存并生成候选", exact: true }).click();
    await page.locator(".native-artifact-host").waitFor({ state: "detached" });
    const retainedPoster = page.getByRole("article", { name: "保留的提交：Rename this Poster page", exact: true });
    await retainedPoster.locator(".submission-recovery-error").waitFor();
    assert.equal(taskSubmissions.length, 1);
    const posterBeforeRetry = (await read()).prototypes.find(item => item.elementId === "poster-P")!.revision;
    const posterSubmission = (await retainedSubmissions()).find(record => record.draft.prompt === "Rename this Poster page")!;
    assert.equal(posterSubmission.checkpoint.phase, "unconfirmed");
    assert.deepEqual(posterSubmission.request.input, taskSubmissions[0]!.input);
    assert.equal(posterSubmission.draft.target!.artifactRevisionId, posterBeforeRetry.revisionId);
    assert.equal(posterSubmission.draft.target!.pageId, (taskSubmissions[0]!.input as CreateTaskInput).selectionProjection.selectedPageId);
    await page.screenshot({ path: resolve(output, "04b-native-task-confirmation-lost.png") });
    // Wait for the original worker to finish before restarting the runtime;
    // this tests lost admission recovery rather than intentionally re-executing
    // an unfinished provider operation after a worker crash.
    await until(async () => {
      const response = await fetch(`${backend}/api/boards/${config.boardId}/agent-tasks/${taskSubmissions[0]!.taskId}`);
      assert.ok(response.ok); return await response.json() as { taskAttempt: { task: { task: { status: string } } } };
    }, value => value.taskAttempt.task.task.status === "ready", "Original Poster task completes before runtime restart", 60_000);
    await runtime.stop(); runtime = createRuntime(); await runtime.start();
    await page.reload({ waitUntil: "domcontentloaded" });
    await retainedPoster.waitFor();
    assert.ok((await retainedPoster.getByLabel("原任务目标", { exact: true }).innerText()).includes("原范围：页面"));
    await page.route(`**/agent-tasks/${taskSubmissions[0]!.taskId}/events*`, route => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ rejection: { code: "controlled_native_events_unavailable", message: "Controlled native task event read failure" } }) }), { times: 1 });
    await retainedPoster.getByRole("button", { name: "继续原提交", exact: true }).click();
    await retainedPoster.getByText("Controlled native task event read failure", { exact: true }).waitFor();
    assert.equal(taskSubmissions.length, 2);
    assert.deepEqual(taskSubmissions[1], taskSubmissions[0], "Retry must preserve exact input and recover the same admitted task");
    assert.equal((await read()).prototypes.find(item => item.elementId === "poster-P")!.revision.revisionId, posterBeforeRetry.revisionId);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Ask Canvas", exact: true }).click();
    await page.setViewportSize({ width: 540, height: 1000 });
    const originalTaskButton = retainedPoster.getByRole("button", { name: "查看原任务", exact: true });
    await originalTaskButton.focus(); await originalTaskButton.press("Enter");
    await candidate.waitFor({ timeout: 60_000 });
    assert.equal(taskSubmissions.length, 2, "An admitted task is observed after reload, never created again");
    assert.equal(modelHttp.calls.length, 2, "Admission replay and observer recovery use the original model result");
    await page.screenshot({ path: resolve(output, "04c-native-submission-recovered-compact.png") });
    await page.setViewportSize({ width: 1700, height: 1200 });
    await page.unroute(taskRoute);
    report.taskTransportRecovery = { fault: "controlled storage failure, lost real admission response, and event read failure", runtimeRestart: true, browserReloads: 2, requestCount: taskSubmissions.length, modelCallCount: 1, taskId: taskSubmissions[0]!.taskId, exactRetryInput: true, savedRevisionUnchanged: true, keyboardRecovery: true };
    await candidate.getByRole("button", { name: "Preview", exact: true }).click();
    await candidate.getByRole("button", { name: "Apply", exact: true }).click();
    await candidate.getByText("Applied", { exact: true }).waitFor();
    assert.equal(modelHttp.calls.length, 2);
    assert.equal(modelHttp.calls[1]!.document.kind, "poster"); assert.equal(modelHttp.calls[1]!.scope.scope, "page");
    await checkpoint("poster-page-ai-model-http-review-apply");

    await openPoster("poster-P");
    await page.getByLabel("AI 编辑范围", { exact: true }).selectOption("document");
    await page.getByLabel("AI 编辑要求", { exact: true }).fill("Prepare an alternative for the entire Poster");
    await page.route("**/agent-tasks/*/events*", route => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ rejection: { code: "controlled_document_events_unavailable", message: "Controlled document task observation interruption" } }) }), { times: 1 });
    await page.getByRole("button", { name: "保存并生成候选", exact: true }).click();
    await page.locator(".native-artifact-host").waitFor({ state: "detached" });
    const retainedDocument = page.getByRole("article", { name: "保留的提交：Prepare an alternative for the entire Poster", exact: true });
    await retainedDocument.getByText("Controlled document task observation interruption", { exact: true }).waitFor();
    assert.ok((await retainedDocument.getByLabel("原任务目标", { exact: true }).innerText()).includes("原范围：整个文档"));
    const documentSubmission = (await retainedSubmissions()).find(record => record.draft.prompt === "Prepare an alternative for the entire Poster")!;
    const documentInput = documentSubmission.request.input as CreateTaskInput;
    assert.equal(documentInput.structuredIntent.scope, "document");
    assert.equal(documentInput.selectionProjection.selectedPageId, undefined);
    assert.deepEqual(documentInput.selectionProjection.selectedSemanticObjectIds, []);
    await page.reload({ waitUntil: "domcontentloaded" });
    await retainedDocument.getByRole("button", { name: "查看原任务", exact: true }).click();
    await candidate.waitFor({ timeout: 60_000 });
    assert.equal(modelHttp.calls.length, 3);
    assert.equal(modelHttp.calls[2]!.scope.scope, "document");
    const reopenedDocument = (await retainedSubmissions()).find(record => record.id === documentSubmission.id)!;
    assert.deepEqual(reopenedDocument.request, documentSubmission.request);
    assert.equal(reopenedDocument.checkpoint.taskId, documentSubmission.checkpoint.taskId);
    report.nativeSubmissionScopes = ["Scene selection", "Poster page", "Poster document"];
    await checkpoint("native-document-submission-reopens-original-task-after-observer-interruption");

    await context.close(); await runtime.stop(); runtime = createRuntime(); await runtime.start();
    context = await browser.newContext({ viewport: { width: 1700, height: 1200 } }); page = await context.newPage(); recordErrors(); page.setDefaultTimeout(30_000);
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await openPoster("poster-P");
    assert.equal(await page.getByLabel("页面名称", { exact: true }).inputValue(), "Native AI Poster 2");
    await closeEditor(); await openScene("scene-A");
    await page.getByRole("button", { name: "选择 Native AI Scene 1", exact: true }).waitFor();
    await closeEditor();
    const libraryAfterRestart = await sdk.listResources(config.projectId);
    assert.equal(libraryAfterRestart.items.length, 4);
    const convertedAfterRestart = await sdk.getResourceRevision(config.projectId, converted.revision.artifactId, converted.revision.revisionId);
    const sdkRevision = convertedAfterRestart["revision"];
    assert.ok(sdkRevision !== null && typeof sdkRevision === "object" && !Array.isArray(sdkRevision));
    assert.deepEqual(sdkRevision["document"], converted.revision.document);
    assert.deepEqual((await sdk.readArtifactResource(config.projectId, origin.imageHash, { kind: "revision", artifactId: converted.revision.artifactId, revisionId: converted.revision.revisionId })).bytes, png.bytes);
    const latestWorkspace = await read();
    const aiPoster = latestWorkspace.prototypes.find(item => item.elementId === "poster-P")!.revision;
    assert.equal(aiPoster.document.kind, "poster");
    if (aiPoster.document.kind !== "poster" || initialRevision.document.kind !== "scene") throw new Error("Native revision kinds changed");
    const posterPage = aiPoster.document.content.scene.pageOrder[0]!;
    const exportCases: Array<{ revision: EditableArtifactRevisionRecord; request: CanvasNativeExportRequest }> = [
      { revision: initialRevision, request: { schemaVersion: 1, idempotencyKey: "export-historical-scene-png", format: "png", options: { viewId: "default", width: 640, height: 480 } } },
      ...(["glb", "scene"] as const).map(format => ({ revision: aiScene, request: { schemaVersion: 1 as const, idempotencyKey: `export-scene-${format}`, format, options: {} } })),
      ...(["png", "jpeg", "svg"] as const).map(format => ({ revision: aiPoster, request: { schemaVersion: 1 as const, idempotencyKey: `export-poster-${format}`, format, options: { pageId: posterPage } } })),
      { revision: aiPoster, request: { schemaVersion: 1, idempotencyKey: "export-poster-pdf", format: "pdf", options: { pageIds: [posterPage] } } },
      { revision: aiPoster, request: { schemaVersion: 1, idempotencyKey: "export-poster-native", format: "poster", options: {} } },
    ];
    const exported: Array<{ exportId: string; format: string; revisionId: string; contentHash: string }> = [];
    for (const { revision, request } of exportCases) {
      const created = await sdk.createNativeExport(config.projectId, revision.artifactId, revision.revisionId, request);
      const currentExport = { exportId: created.exportId, artifactId: revision.artifactId, revisionId: revision.revisionId,
        format: request.format, status: created.status, failure: created.failure };
      report["currentExport"] = currentExport;
      await writeFile(resolve(output, "result.json"), JSON.stringify(report, null, 2));
      const complete = await until(() => sdk.getNativeExport(config.projectId, created.exportId), job => ["succeeded", "failed", "cancelled"].includes(job.status), `Export ${request.format} completed`, 120_000);
      currentExport.status = complete.status; currentExport.failure = complete.failure;
      await writeFile(resolve(output, "result.json"), JSON.stringify(report, null, 2));
      assert.equal(complete.status, "succeeded", JSON.stringify(report["currentExport"]));
      assert.equal(complete.revisionId, revision.revisionId);
      assert.equal(complete.sourceContentHash, revision.contentHash.startsWith("sha256:") ? revision.contentHash : `sha256:${revision.contentHash}`);
      const download = await sdk.downloadNativeExport(config.projectId, complete.exportId);
      assert.equal(download.bytes.length, complete.result!.sizeBytes);
      assert.equal(`sha256:${createHash("sha256").update(download.bytes).digest("hex")}`, complete.result!.contentHash);
      assert.equal(download.contentHash, complete.result!.contentHash);
      await writeFile(resolve(output, complete.result!.filename), download.bytes);
      exported.push({ exportId: complete.exportId, format: request.format, revisionId: revision.revisionId, contentHash: complete.result!.contentHash });
    }
    await checkpoint("real-runner-http-eight-native-formats-and-historical-pin");
    await openScene("scene-A");
    await page.getByRole("button", { name: "导出已保存版本", exact: true }).click();
    const exportPanel = page.getByRole("region", { name: "固定版本服务端导出", exact: true });
    await exportPanel.waitFor();
    assert.equal(await exportPanel.locator("[data-export-revision]").getAttribute("data-export-revision"), aiScene.revisionId);
    await exportPanel.getByLabel("服务端导出格式", { exact: true }).selectOption("png");
    await exportPanel.getByRole("button", { name: "导出此已保存版本", exact: true }).click();
    await exportPanel.getByRole("link", { name: /下载/ }).waitFor({ timeout: 120_000 });
    const savedDownloadHref = await exportPanel.getByRole("link", { name: /下载/ }).getAttribute("href");
    assert.ok(savedDownloadHref?.includes("artifact-exports/"));
    await page.screenshot({ path: resolve(output, "06-fixed-version-server-export.png") });
    const downloadEvent = page.waitForEvent("download");
    await exportPanel.getByRole("link", { name: /下载/ }).click();
    const browserDownload = await downloadEvent;
    assert.ok(browserDownload.suggestedFilename().endsWith(".png"));
    await browserDownload.saveAs(resolve(output, "browser-server-scene.png"));
    await closeEditor();
    await page.reload({ waitUntil: "domcontentloaded" });
    await openScene("scene-A");
    await page.getByRole("button", { name: "导出已保存版本", exact: true }).click();
    const recoveredExport = page.getByRole("region", { name: "固定版本服务端导出", exact: true });
    await recoveredExport.getByRole("link", { name: /下载/ }).waitFor({ timeout: 30_000 });
    assert.equal(await recoveredExport.getByRole("link", { name: /下载/ }).getAttribute("href"), savedDownloadHref, "Reload must recover the same durable export job");
    await closeEditor();
    await context.close(); await runtime.stop(); runtime = createRuntime(); await runtime.start();
    const replay = await sdk.createNativeExport(config.projectId, initialRevision.artifactId, initialRevision.revisionId, exportCases[0]!.request);
    assert.equal(replay.exportId, exported[0]!.exportId);
    assert.equal(replay.result!.contentHash, exported[0]!.contentHash);
    assert.equal((await sdk.downloadNativeExport(config.projectId, replay.exportId)).contentHash, exported[0]!.contentHash);
    await checkpoint("export-jobs-and-downloads-survive-runtime-restart");
    context = await browser.newContext({ viewport: { width: 1700, height: 1200 } }); page = await context.newPage(); recordErrors(); page.setDefaultTimeout(30_000);
    await page.goto(url, { waitUntil: "domcontentloaded" }); await page.locator('[data-prototype="scene-A"]').waitFor({ timeout: 60_000 });
    await page.locator(".react-flow__controls-fitview").click();
    for (const { elementId: placement, revision: { revisionId } } of (await read()).prototypes) {
      await page.waitForFunction(({ placement, revisionId }) => {
        const image = document.querySelector(`[data-prototype="${placement}"] .native-artifact-card__snapshot`);
        return image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0 && image.dataset.revisionId === revisionId;
      }, { placement, revisionId }, { timeout: 60_000 });
    }
    assert.equal(await page.locator(".native-artifact-card canvas").count(), 0, "Inactive cards must show saved bitmaps rather than retain live canvases");
    await checkpoint("real-fixed-revision-card-previews-loaded");
    await page.screenshot({ path: resolve(output, "05-ai-and-versioned-resources.png") });
    const assertNativeReviewPresentation = async (kind: "scene" | "poster", researched: boolean) => {
      const completed = page.locator(".canvas-assistant .assistant-review").last();
      await completed.locator("summary").getByText("Ready for your review", { exact: true }).waitFor({ timeout: 60_000 });
      assert.equal(await completed.getByRole("status", { name: "Generation warnings", exact: true }).count(), 0);
      const steps = completed.locator(".codex-progress > ol > li.complete");
      assert.equal(await steps.count(), researched ? 7 : kind === "scene" ? 6 : 4);
      if (researched) {
        assert.deepEqual(modelHttp.searches, [subject]);
        assert.equal(await completed.getByRole("link", { name: reference.title }).getAttribute("href"), reference.url);
        assert.equal(await steps.filter({ hasText: "X 550 mm，Y 450 mm，Z 550 mm" }).count(), 1);
      } else if (kind === "scene") {
        assert.equal(await steps.filter({ hasText: "假设（未核实）：示意户型" }).count(), 1);
        assert.equal(await steps.filter({ hasText: "X 20000 mm，Y 3000 mm，Z 10100 mm" }).count(), 1);
      }
      assert.match(await completed.getByRole("status", { name: "Review before use", exact: true }).innerText(), /Your final acceptance is still needed/);
    };
    for (const { kind, choice, prompt } of [
      { kind: "scene", choice: "auto", prompt: "创建一张3D的户型图，200平" },
      { kind: "poster", choice: "auto", prompt: "创建一张秋日艺术展海报" },
      { kind: "scene", choice: "scene", prompt: "为房产网站制作一个户型展示，原木风" },
      { kind: "poster", choice: "poster", prompt: "用于活动网站，秋日艺术展主视觉" },
      { kind: "scene", choice: "scene", prompt: tableInput.intent },
    ] as const) {
      const researched = prompt === tableInput.intent;
      const scenario = researched ? "scene-researched" : `${kind}-${choice}`;
      const before = new Set((await read()).prototypes.map(item => item.elementId));
      await page.getByLabel("Generation options", { exact: true }).click();
      await page.getByLabel("Prompt scope", { exact: true }).selectOption("canvas");
      await page.getByRole("combobox", { name: "Output type", exact: true }).selectOption(choice);
      await page.locator('textarea[name="canvas-prompt"]').fill(prompt);
      if (await page.getByRole("button", { name: "Send prompt", exact: true }).isDisabled()) {
        await page.screenshot({ path: resolve(output, "chat-generation-before-submit.png") });
        await writeFile(resolve(output, "chat-generation-before-submit.txt"), await page.locator("body").innerText());
      }
      if (researched) await page.locator(".canvas-assistant .assistant-thread").evaluate(thread => { thread.scrollTop = thread.scrollHeight; });
      await page.getByRole("button", { name: "Send prompt", exact: true }).click();
      if (researched) {
        const permission = page.getByRole("region", { name: "Tool permission request" });
        await permission.getByText("web_search", { exact: true }).waitFor();
        await page.waitForFunction(() => {
          const thread = document.querySelector(".canvas-assistant .assistant-thread")?.getBoundingClientRect();
          const card = document.querySelector(".canvas-assistant .generation-interaction")?.getBoundingClientRect();
          return thread && card && card.top >= thread.top && card.bottom <= thread.bottom;
        });
        assert.ok((await permission.innerText()).includes(subject));
        assert.deepEqual(modelHttp.searches, []);
        await page.screenshot({ path: resolve(output, "06-research-permission.png") });
        await permission.getByRole("button", { name: "Approve once" }).click();
      }
      const generated = await until(read, value => value.prototypes.some(item => !before.has(item.elementId)), `chat generates ${kind}`);
      const added = generated.prototypes.find(item => !before.has(item.elementId))!;
      assert.equal(added.revision.document.kind, kind, "Chat must preserve the requested native artifact type");
      const reviews = modelHttp.reviewCalls.filter(call => call.document.prototypeId === added.revision.artifactId);
      assert.equal(reviews.length, kind === "scene" ? 2 : 1);
      if (kind === "scene") {
        assert.match(reviews[1]!.context!, /temporary side camera/);
        assert.notEqual(reviews[0]!.image.base64, reviews[1]!.image.base64);
      }
      await assertNativeReviewPresentation(kind, researched);
      await page.reload({ waitUntil: "domcontentloaded" });
      await assertNativeReviewPresentation(kind, researched);
      await page.locator(".canvas-assistant .assistant-review").last().scrollIntoViewIfNeeded();
      await page.screenshot({ path: resolve(output, `06-chat-reviewed-${scenario}.png`) });
      if (kind === "scene") {
        await openScene(added.elementId);
        await page.getByRole("button", { name: researched ? "选择 Top" : "选择 200m² floor", exact: true }).waitFor();
      } else {
        await openPoster(added.elementId);
        await page.getByTestId("poster-editor").getByRole("button", { name: "图层", exact: true }).click();
        await page.getByTestId("poster-editor").getByText("Headline", { exact: true }).first().waitFor();
      }
      await page.screenshot({ path: resolve(output, `06-chat-generated-${scenario}.png`) });
      await closeEditor();
      await checkpoint(`chat-generated-${scenario}-persisted-and-reopened`);
    }
    report.nativeReviewPresentation = "Five native chat generations preserve review notices across reload, including a controlled search approved once, measured dimensions and two distinct rendered views; no live model or user acceptance claim";
    await checkpoint("chat-generates-native-scene-and-poster-through-real-http-and-reload");
    for (const kind of ["scene", "poster"] as const) {
      await page.getByRole("button", { name: "Back to sessions", exact: true }).click();
      const chooser = page.getByRole("combobox", { name: "Output type", exact: true });
      assert.deepEqual(await chooser.locator("option").evaluateAll(options => options.map(option => (option as HTMLOptionElement).value)), ["auto", "design", "prototype", "diagram", "poster", "scene"]);
      await chooser.selectOption(kind);
      await page.getByRole("textbox", { name: "Creation prompt", exact: true }).fill(kind === "scene" ? "为房产网站制作一个户型展示，原木风" : "用于活动网站，秋日艺术展主视觉");
      await page.screenshot({ path: resolve(output, `07-home-output-${kind}.png`) });
      const previousCanvasId = new URL(page.url()).searchParams.get("canvasId");
      await page.getByRole("button", { name: "Create session", exact: true }).click();
      await page.waitForFunction(previous => { const current = new URL(location.href).searchParams.get("canvasId"); return current !== null && current !== previous; }, previousCanvasId);
      const canvasId = new URL(page.url()).searchParams.get("canvasId")!;
      const generated = await until(() => api<Workspace>(`/workspace?boardId=${encodeURIComponent(canvasId)}`), value => value.prototypes.length === 1, `home output choice creates ${kind}`);
      assert.equal(generated.prototypes[0]!.revision.document.kind, kind, "Home output selection must override App keywords");
      await page.reload({ waitUntil: "domcontentloaded" });
      if (kind === "scene") await openScene(generated.prototypes[0]!.elementId);
      else await openPoster(generated.prototypes[0]!.elementId);
      await closeEditor();
    }
    await checkpoint("home-explicit-native-output-choices-persist-and-reload");
    const nativeVariants: unknown[] = [];
    for (const kind of ["poster", "scene"] as const) {
      const canvasId = randomUUID();
      await api("/canvases", { canvasId, title: `Saved ${kind} variants`, intent: "Retain uploaded native resources" });
      const source = await nativeVariantSource(kind, `variant-source-${kind}`);
      for (const [index, item] of source.resources.entries()) await api("/artifact-resource-uploads", { schemaVersion: 1, uploadId: `variant-${kind}-${index}`, resource: item.resource, dataBase64: Buffer.from(item.bytes).toString("base64") });
      const created = await api<ArtifactPlacementMutationResult>(`/artifact-mutations?boardId=${canvasId}`, { operation: "create", mutationId: `variant-source-${kind}`, clientTimestamp: now, document: source.document,
        resources: source.resources.map((item, index) => ({ hash: item.resource.hash, source: { kind: "upload", uploadId: `variant-${kind}-${index}` } })), placement: { placementId: `variant-source-${kind}`, x: 0, y: 0, width: 420, height: 300 } });
      const sourceRevision = created.revision!;
      const variantUrl = new URL(url); variantUrl.searchParams.set("canvasId", canvasId);
      await page.goto(variantUrl.href, { waitUntil: "domcontentloaded" });
      if (kind === "poster") await openPoster(created.placement!.id); else await openScene(created.placement!.id);
      await closeEditor();
      const callsBefore = modelHttp.calls.length;
      await page.getByLabel("Generation options", { exact: true }).click();
      await page.getByRole("button", { name: "2 variants", exact: true }).click();
      // Workspace projection reads placements before the generation catalogue.
      // A completed run may be newer than this response's placement snapshot;
      // wait for its actual delivery, while still stopping on terminal failure.
      const workspace = await until(() => api<Workspace>(`/workspace?boardId=${canvasId}`), current => current.prototypes.length >= 3
        || current.generations?.length === 2 && current.generations.every(run => run.status !== "running") && current.generations.some(run => run.status !== "completed"), `${kind} creates two saved-source variants`, 120_000);
      assert.equal(workspace.prototypes.length, 3, JSON.stringify(workspace.generations));
      const variants = workspace.prototypes.filter(item => item.revision.artifactId !== sourceRevision.artifactId);
      const calls = modelHttp.calls.slice(callsBefore);
      assert.equal(calls.length, 2);
      assert.deepEqual(calls.map(call => call.modelId), variantModels);
      for (const call of calls) {
        assert.notEqual(call.document.prototypeId, sourceRevision.artifactId);
        assert.deepEqual(call.document.content, source.document.content, "The model must receive the saved layers, pages, fonts and imported assets");
      }
      assert.equal(new Set(variants.map(item => item.revision.variant!.branchId)).size, 2);
      assert.deepEqual(variants.map(item => item.revision.variant!.modelRoute.modelId).sort(), [...variantModels].sort());
      for (const variant of variants) {
        assert.equal(variant.revision.variant!.baseArtifactRevisionId, sourceRevision.revisionId);
        assert.equal(variant.revision.variant!.baseContentHash, sourceRevision.contentHash);
        assert.deepEqual(collectArtifactResourceRefs(variant.revision.document), collectArtifactResourceRefs(sourceRevision.document));
        for (const item of source.resources) assert.deepEqual((await sdk.readArtifactResource(config.projectId, item.resource.hash, { kind: "revision", artifactId: variant.revision.artifactId, revisionId: variant.revision.revisionId })).bytes, item.bytes);
        const reviews = modelHttp.reviewCalls.filter(call => call.document.prototypeId === variant.revision.artifactId);
        assert.equal(reviews.length, kind === "poster" ? 2 : 1, "Review every real rendered page or imported-only Scene view");
        for (const [index, review] of reviews.entries()) await writeFile(resolve(output, `variant-${kind}-${variant.revision.variant!.modelRoute.modelId}-${index}.png`), Buffer.from(review.image.base64, "base64"));
      }
      await page.getByLabel("Generation options", { exact: true }).click();
      // Bring virtualized cards into view before waiting for their PNGs.
      await page.locator(".react-flow__controls-fitview").click();
      for (const { elementId: placement, revision: { revisionId } } of workspace.prototypes) {
        await page.waitForFunction(({ placement, revisionId }) => {
          const image = document.querySelector(`[data-prototype="${placement}"] .native-artifact-card__snapshot`);
          return image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0 && image.dataset.revisionId === revisionId;
        }, { placement, revisionId }, { timeout: 60_000 });
      }
      for (const variant of variants) await page.locator(`[data-prototype="${variant.elementId}"]`).getByRole("button", { name: kind === "poster" ? "Open Poster" : "Open Scene", exact: true }).click({ trial: true });
      const bounds = await Promise.all(workspace.prototypes.map(item => page.locator(`[data-prototype="${item.elementId}"]`).boundingBox()));
      for (const [index, left] of bounds.entries()) {
        assert.ok(left);
        for (const right of bounds.slice(index + 1)) {
          assert.ok(right);
          assert.ok(left.x + left.width <= right.x || right.x + right.width <= left.x || left.y + left.height <= right.y || right.y + right.height <= left.y,
            "Generated native cards must not overlap even when their saved source was resized");
        }
      }
      await page.screenshot({ path: resolve(output, `08-${kind}-two-resource-variants.png`) });
      await context.close(); await runtime.stop(); runtime = createRuntime(); await runtime.start();
      context = await browser.newContext({ viewport: { width: 1700, height: 1200 } }); page = await context.newPage(); recordErrors(); page.setDefaultTimeout(30_000);
      await page.goto(variantUrl.href, { waitUntil: "domcontentloaded" });
      const reopened = await api<Workspace>(`/workspace?boardId=${canvasId}`);
      assert.deepEqual(reopened.prototypes.map(item => item.revision), workspace.prototypes.map(item => item.revision));
      const original = reopened.prototypes.find(item => item.revision.artifactId === sourceRevision.artifactId)!;
      assert.equal(original.artifactHeadRevisionId, sourceRevision.revisionId);
      assert.equal(original.revision.contentHash, sourceRevision.contentHash);
      assert.deepEqual(original.revision.document, sourceRevision.document);
      for (const [index, variant] of variants.entries()) {
        if (kind === "poster") await openPoster(variant.elementId); else await openScene(variant.elementId);
        await page.screenshot({ path: resolve(output, `09-${kind}-variant-${index}-reopened.png`) });
        await closeEditor();
      }
      await page.getByRole("button", { name: "Back to sessions", exact: true }).click();
      const homeCard = page.locator(`.home-recent-card[title="Saved ${kind} variants"]`);
      const cover = homeCard.locator(".recent-card-native-cover img");
      await homeCard.scrollIntoViewIfNeeded();
      await page.waitForFunction(({ title, revisionId }) => {
        const image = document.querySelector(`.home-recent-card[title="${title}"] .recent-card-native-cover img`);
        return image instanceof HTMLImageElement && image.complete && image.naturalWidth > 1 && image.dataset.revisionId === revisionId;
      }, { title: `Saved ${kind} variants`, revisionId: original.revision.revisionId }, { timeout: 60_000 });
      const homeCoverHash = createHash("sha256").update(await cover.screenshot()).digest("hex");
      await page.screenshot({ path: resolve(output, `10-${kind}-saved-home-cover.png`) });
      // A fresh page exercises App's catalog and session loading, not the open Canvas state.
      await page.reload({ waitUntil: "domcontentloaded" });
      await cover.waitFor({ timeout: 60_000 });
      await page.waitForFunction(title => {
        const image = document.querySelector(`.home-recent-card[title="${title}"] .recent-card-native-cover img`);
        return image instanceof HTMLImageElement && image.complete && image.naturalWidth > 1;
      }, `Saved ${kind} variants`);
      assert.equal(await cover.getAttribute("data-revision-id"), original.revision.revisionId);
      assert.equal(createHash("sha256").update(await cover.screenshot()).digest("hex"), homeCoverHash, "Reload preserves the actual saved Home cover");
      await homeCard.focus(); await page.keyboard.press("Enter");
      if (kind === "poster") await openPoster(original.elementId); else await openScene(original.elementId);
      assert.equal(new URL(page.url()).searchParams.get("canvasId"), canvasId);
      await closeEditor();
      assert.equal(modelHttp.calls.length, callsBefore + 2, "Reopening does not generate another variant");
      nativeVariants.push({ kind, canvasId, sourceRevisionId: sourceRevision.revisionId, variants: variants.map(item => ({ artifactId: item.revision.artifactId, revisionId: item.revision.revisionId, lineage: item.revision.variant })), resourceHashes: source.resources.map(item => item.resource.hash) });
      await checkpoint(`${kind}-two-model-variants-preserve-real-resources-and-reopen-after-restart`);
    }
    report.nativeVariants = nativeVariants;
    report.nativeHomeCovers = { savedResources: true, exactRevision: true, reload: true, keyboardOpen: true };

    // Exercise the new nested Scene contract across the real host, database and
    // immutable export worker. The separate editor gate covers each modeling tool.
    await page.goto(url, { waitUntil: "domcontentloaded" }); await openScene("scene-A");
    const legacyModelingBase = (await read()).prototypes.find(item => item.elementId === "scene-A")!.revision;
    await page.getByRole("button", { name: "启用完整建模", exact: true }).click();
    await page.getByLabel("工作视图", { exact: true }).selectOption("top");
    await page.getByRole("button", { name: "保存当前视角", exact: true }).click();
    await page.locator(".native-artifact-host__toolbar").getByRole("button", { name: "保存版本", exact: true }).click();
    const modelingWorkspace = await until(read, value => {
      const current = value.prototypes.find(item => item.elementId === "scene-A")!.revision;
      return current.document.kind === "scene" && current.document.content.version === 10;
    }, "Complete modeling revision persisted");
    const modeling = modelingWorkspace.prototypes.find(item => item.elementId === "scene-A")!.revision;
    assert.equal(modeling.document.kind, "scene");
    if (modeling.document.kind !== "scene") throw new Error("Scene modeling kind changed");
    assert.equal(modeling.document.content.scene.views["default"]!.projection, "orthographic");
    assert.deepEqual(collectArtifactResourceRefs(modeling.document), collectArtifactResourceRefs(legacyModelingBase.document));
    const legacyModelingReview = await personalReview(legacyModelingBase.artifactId, legacyModelingBase.revisionId);
    assert.equal((await personalReview(modeling.artifactId, modeling.revisionId)).latest, null, "The upgraded Scene revision requires its own personal review");
    await page.locator(`.native-user-review[data-review-revision="${modeling.revisionId}"]`).waitFor();
    await reviewPanel().locator("summary").click();
    await reviewPanel().getByRole("button", { name: "标记可用", exact: true }).click();
    const modelingReview = await until(() => personalReview(modeling.artifactId, modeling.revisionId), value => value.latest?.decision === "ready", "Scene v10 review is durably stored");
    assert.equal(modelingReview.sourceContentHash, modeling.contentHash);
    assert.deepEqual(await personalReview(legacyModelingBase.artifactId, legacyModelingBase.revisionId), legacyModelingReview);
    await until(async () => reviewPanel().locator("summary").innerText(), value => value.includes("可用"), "Scene v10 review readback finishes");
    await closeEditor();
    const legacyCapabilities = { protocolVersion: 1, documentVersions: ARTIFACT_CLIENT_CAPABILITIES.documentVersions };
    const legacyWrite = await fetch(`${backend}/api/projects/${config.projectId}/artifact-mutations?boardId=${config.boardId}`, {
      method: "POST", headers: { "content-type": "application/json", "x-canvas-artifact-capabilities": JSON.stringify(legacyCapabilities), origin: backend },
      body: JSON.stringify({ operation: "create", mutationId: "deny-legacy-client-in-modeling-board", clientTimestamp: now,
        document: { ...scene, prototypeId: "legacy-client-must-not-create" }, resources: [], placement: { placementId: "legacy-denied", x: 0, y: 0, width: 420, height: 300 } }),
    });
    assert.equal(legacyWrite.status, 409); assert.match(JSON.stringify(await legacyWrite.json()), /artifact_client_upgrade_required/);
    assert.ok(!(await read()).prototypes.some(item => item.elementId === "legacy-denied"));
    const enclosure = await mutate({ operation: "create", mutationId: "seed-modeling-enclosure", clientTimestamp: now,
      document: { schemaVersion: 1, kind: "scene", prototypeId: "native-v10-enclosure", name: "Parametric Boolean enclosure", createdAt: now, updatedAt: now,
        content: migrateToSpace(enclosureFixture(120)) }, resources: [], placement: { placementId: "modeling-enclosure", x: 1800, y: 80, width: 420, height: 300 } });
    const uncertified = await sdk.createNativeExport(config.projectId, modeling.artifactId, modeling.revisionId,
      { schemaVersion: 1, idempotencyKey: "modeling-uncertified-stl", format: "stl", options: {} });
    const rejectedStl = await until(() => sdk.getNativeExport(config.projectId, uncertified.exportId), job => ["succeeded", "failed", "cancelled"].includes(job.status), "Uncertified imported mesh STL rejection", 120_000);
    assert.equal(rejectedStl.status, "failed"); assert.equal(rejectedStl.result, undefined);
    const modelingExports = [];
    for (const format of ["png", "glb", "stl", "scene"] as const) {
      const request: CanvasNativeExportRequest = format === "png"
        ? { schemaVersion: 1, idempotencyKey: "modeling-png", format, options: { viewId: "default", width: 640, height: 480 } }
        : { schemaVersion: 1, idempotencyKey: `modeling-${format}`, format, options: {} };
      const source = format === "stl" ? enclosure.revision! : modeling;
      const created = await sdk.createNativeExport(config.projectId, source.artifactId, source.revisionId, request);
      const complete = await until(() => sdk.getNativeExport(config.projectId, created.exportId), job => ["succeeded", "failed", "cancelled"].includes(job.status), `Modeling ${format}`, 120_000);
      assert.equal(complete.status, "succeeded", JSON.stringify(complete.failure));
      const download = await sdk.downloadNativeExport(config.projectId, created.exportId);
      assert.equal(`sha256:${createHash("sha256").update(download.bytes).digest("hex")}`, complete.result!.contentHash);
      if (format === "stl" || format === "glb") {
        assert.equal(complete.result!.report?.format, format); assert.ok(complete.result!.report!.certifiedTriangles > 0);
        if (format === "stl") {
          const binary = Buffer.from(download.bytes); assert.equal(binary.length, 84 + 50 * binary.readUInt32LE(80));
          assert.equal(complete.result!.report!.unit, "mm"); assert.equal(complete.result!.report!.upAxis, "Z");
        }
      }
      await writeFile(resolve(output, `modeling-${complete.result!.filename}`), download.bytes);
      modelingExports.push({ format, exportId: complete.exportId, contentHash: complete.result!.contentHash, report: complete.result!.report });
    }
    await context.close(); await runtime.stop(); runtime = createRuntime(); await runtime.start();
    context = await browser.newContext({ viewport: { width: 1700, height: 1200 } }); page = await context.newPage(); recordErrors(); page.setDefaultTimeout(30_000);
    await page.goto(url, { waitUntil: "domcontentloaded" }); await openScene("scene-A");
    assert.deepEqual((await read()).prototypes.find(item => item.elementId === "scene-A")!.revision, modeling);
    assert.equal(await page.getByRole("button", { name: "启用完整建模", exact: true }).count(), 0);
    await page.getByRole("heading", { name: "空间原型", exact: true }).waitFor();
    assert.deepEqual(await personalReview(modeling.artifactId, modeling.revisionId), modelingReview);
    await until(async () => reviewPanel().locator("summary").innerText(), value => value.includes("可用"), "Scene v10 review survives runtime restart");
    const historicalModel = await sdk.getResourceRevision(config.projectId, legacyModelingBase.artifactId, legacyModelingBase.revisionId);
    assert.deepEqual((historicalModel["revision"] as unknown as EditableArtifactRevisionRecord).document, legacyModelingBase.document);
    await page.screenshot({ path: resolve(output, "10-complete-scene-modeling.png") }); await closeEditor();
    report.completeSceneModeling = { revisionId: modeling.revisionId, legacyRevisionId: legacyModelingBase.revisionId, legacyWriteDenied: true,
      restartEquality: true, orthographicCamera: true, personalReviewRestartEquality: true, reviewId: modelingReview.latest!.reviewId, uncertifiedStlRejected: true, enclosureRevisionId: enclosure.revision!.revisionId, exports: modelingExports };
    await checkpoint("scene-v10-upgrade-capability-save-exports-and-restart");
    assert.deepEqual(errors, [], "No uncaught browser runtime errors");
    Object.assign(report, { status: "passed", sourceRevision: initialRevision.revisionId, savedRevision: saved.revisionId, resourceHash: resource.hash, historicalForkArtifact: fork.revision.artifactId, derivedPoster: converted.revision.artifactId, derivedSourceRevision: origin.source.revisionId, derivedPngHash: origin.imageHash, aiSceneRevision: aiScene.revisionId, modelHttpCalls: modelHttp.calls.length, sdkRealHttp: true, nativeRunnerRealHttp: true, fixedRevisionCardPreviews: true, exported, finalPlacementCount: (await read()).prototypes.length });
    await checkpoint("native-resource-browser-acceptance-passed");
  } catch (error) {
    Object.assign(report, { status: "failed", error: error instanceof Error ? error.stack : String(error) });
    await writeFile(resolve(output, "result.json"), JSON.stringify(report, null, 2));
    if (browser !== undefined) for (const context of browser.contexts()) for (const page of context.pages()) await page.screenshot({ path: resolve(output, "failure.png") }).catch(() => undefined);
    throw error;
  } finally { await browser?.close(); await vite?.close(); await runtime.stop(); await modelHttp.close(); await nativeRunner.close(); await postgres.stop(); }
}

void main().catch(error => { console.error(error); process.exitCode = 1; });
