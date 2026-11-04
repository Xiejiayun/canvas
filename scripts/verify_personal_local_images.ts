/** Actual App/HTTP/PostgreSQL acceptance. Google identity and the uploaded raster
 * are controlled fixtures; no model is connected or required for local edits. */
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type { Browser } from "../apps/browser-runner/node_modules/playwright/index.js";
import { createProductServer, type ProductApiHandlers } from "../apps/product/src/server/app.js";
import type { ProductAuthService } from "../apps/product/src/server/google-auth.js";
import { createPostgresRuntimeComposition, parseProductRuntimeConfig, ProductRuntime, type ProductRequestIdentity } from "../packages/product-runtime/src/index.js";
import type { WorkflowRunSnapshot } from "../packages/workflow-graph/src/index.js";
import { createWorkflowBlock } from "../apps/product/src/client/workflow-editor.js";
import { startTestPostgres } from "./test-support/postgres.js";

const root = resolve(process.cwd()), output = resolve(process.env.CANVAS_LOCAL_IMAGE_OUTPUT ?? "output/personal-local-images/real-app");
const { chromium } = createRequire(resolve(root, "apps/browser-runner/package.json"))("playwright") as typeof import("../apps/browser-runner/node_modules/playwright/index.js");
const owner: ProductRequestIdentity = { actorId: "google:local-image-owner", email: "local-image-owner@example.invalid", displayName: "Local image owner", authMethod: "google" };
async function until<T>(read: () => Promise<T>, matches: (value: T) => boolean, message: string, timeout = 30_000): Promise<T> {
  const deadline = Date.now() + timeout;
  let value = await read();
  while (!matches(value) && Date.now() < deadline) { await new Promise(done => setTimeout(done, 100)); value = await read(); }
  assert.ok(matches(value), message); return value;
}
async function main() {
  await mkdir(output, { recursive: true });
  const database = await startTestPostgres();
  const config = parseProductRuntimeConfig({ DATABASE_URL: database.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", WORKER_IDLE_BACKOFF_MS: "30", RELAY_POLL_MS: "30" });
  let backend = "", port = 0, vite: ViteDevServer | undefined, browser: Browser | undefined;
  const unavailable = async () => { throw new Error("OAuth is outside this controlled acceptance."); };
  const auth: ProductAuthService = { publicConfig: () => ({ googleEnabled: false, developmentAuth: true, accessRestricted: true }), authenticate: async () => owner,
    authenticateApiToken: async () => undefined, authenticateGoogleAccessToken: async () => owner, beginGoogleLogin: unavailable, completeGoogleLogin: unavailable, logout: async () => "", clearStateCookie: () => "" };
  const createRuntime = () => new ProductRuntime(createPostgresRuntimeComposition(config, { async build(input) {
    const absent = async () => ({ statusCode: 404, body: {} });
    const handlers: ProductApiHandlers = { workspace: input.workspaceHandler, workflowGraph: input.workflowGraphHandler, workflowRun: input.workflowRunHandler,
      workflowSchedule: input.workflowScheduleHandler, candidateApply: input.candidateHandler, agentLifecycle: input.handler, presence: input.presenceHandler, boardCommand: absent, undoRedo: absent };
    const server = await createProductServer({ serveStatic: false, auth, apiHandlers: handlers });
    return { async listen() { backend = await server.listen({ host: "127.0.0.1", port }); port = Number(new URL(backend).port); }, close: () => server.close() };
  } }));
  let runtime = createRuntime();
  const errors: string[] = [], report: Record<string, unknown> = { status: "running", authentication: "controlled Google identity", input: "authored raster fixture", modelConnected: false, apiMocks: false, persistence: "isolated PostgreSQL", browserErrors: errors };
  const checkpoint = async (stage: string) => { Object.assign(report, { stage, checkedAt: new Date().toISOString() }); await writeFile(resolve(output, "result.json"), JSON.stringify(report, null, 2)); console.log(`Personal local images: ${stage}`); };
  async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${backend}${path}`, { method, headers: { "content-type": "application/json", origin: backend }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const value = await response.json(); assert.ok(response.ok, `${method} ${path}: ${response.status} ${JSON.stringify(value)}`); return value as T;
  }
  try {
    await runtime.start();
    const access = await api<{ projectId: string }>("GET", "/api/workspace-access"), project = `/api/projects/${encodeURIComponent(access.projectId)}`;
    const workspace = await api<{ boardId: string }>("GET", `${project}/workspace`);
    const configuration = await api<{ models: unknown[]; capabilities: { imageGeneration: { enabled: boolean } } }>("GET", `${project}/workflow-models`);
    assert.deepEqual(configuration.models, []); assert.equal(configuration.capabilities.imageGeneration.enabled, false);
    const block = createWorkflowBlock("image", "local-image", 0); block.label = "Local reference";
    await api("POST", `${project}/workflows`, { idempotencyKey: "local-image-browser", blocks: [block], edges: [] });
    const entry = resolve(output, "entry.tsx"), workspaceAccess = { projectId: access.projectId, actor: owner, role: "owner", capabilities: { read: true, edit: true, comment: true, manageMembers: true } };
    await writeFile(entry, `import React from'react';import{createRoot}from'react-dom/client';import{App}from'/src/client/App.tsx';import'@fontsource-variable/inter';import'/src/client/styles.css';createRoot(document.getElementById('root')).render(<App authUser={${JSON.stringify(owner)}} initialWorkspaceAccess={${JSON.stringify(workspaceAccess)}}/>);`);
    vite = await createServer({ configFile: resolve(root, "apps/product/vite.config.ts"), root: resolve(root, "apps/product"), resolve: { dedupe: ["react", "react-dom", "@fontsource-variable/inter"] },
      server: { host: "127.0.0.1", port: 0, hmr: false, watch: null, fs: { allow: [root] }, proxy: { "/api": { target: backend, changeOrigin: true } } },
      plugins: [{ name: "personal-local-image-acceptance", configureServer(server) { server.middlewares.use("/local-image-acceptance", async (_request, response) => {
        response.setHeader("content-type", "text/html"); response.end(await server.transformIndexHtml("/local-image-acceptance", `<html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"/></head><body><div id="root"></div><script type="module" src="/@fs/${entry.replaceAll("\\", "/")}"></script></body></html>`));
      }); } }] });
    await vite.listen(); const address = vite.httpServer!.address(); assert.ok(address && typeof address !== "string");
    browser = await chromium.launch({ headless: true }); const context = await browser.newContext({ viewport: { width: 1700, height: 1100 } });
    let page = await context.newPage();
    const watch = () => { page.setDefaultTimeout(30_000); page.on("pageerror", error => errors.push(error.message)); }; watch();
    const url = `http://127.0.0.1:${address.port}/local-image-acceptance?canvasId=${encodeURIComponent(workspace.boardId)}&view=workflow`;
    const open = async () => { await page.goto(url, { waitUntil: "domcontentloaded" }); await page.locator('.react-flow__node[data-id="local-image"]').waitFor({ timeout: 90_000 }); await page.locator('.react-flow__node[data-id="local-image"]').click(); };
    await open(); const inspector = () => page.getByRole("complementary", { name: "Workflow inspector" });
    await inspector().getByRole("button", { name: "Edit", exact: true }).click();
    const raster = Buffer.from(await page.evaluate(() => {
      const canvas = document.createElement("canvas"); canvas.width = 240; canvas.height = 160;
      const paint = canvas.getContext("2d")!; paint.fillStyle = "#d8e6e1"; paint.fillRect(0, 0, 240, 160); paint.fillStyle = "#184b40"; paint.fillRect(20, 10, 90, 120); paint.fillStyle = "#d89f39"; paint.fillRect(110, 10, 90, 120);
      return canvas.toDataURL("image/png").split(",")[1]!;
    }), "base64");
    await writeFile(resolve(output, "source.png"), raster);
    const uploadResponse = page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/image-assets/uploads"));
    await inspector().locator(".workflow-image-upload").filter({ hasText: "Source image" }).locator('input[type="file"]').setInputFiles({ name: "source.png", mimeType: "image/png", buffer: raster });
    const uploaded = await (await uploadResponse).json() as { revisionId: string; contentUrl: string };
    await until(() => inspector().getByRole("button", { name: "Edit", exact: true }).isEnabled(), Boolean, "Upload did not settle");
    await inspector().getByRole("textbox", { name: "Edit prompt (optional)", exact: true }).fill("Replace the background");
    assert.equal(await page.locator(".workflow-toolbar").getByRole("button", { name: "Run", exact: true }).isDisabled(), true);
    await inspector().getByRole("textbox", { name: "Edit prompt (optional)", exact: true }).fill("");
    await checkpoint("source-uploaded-and-model-operation-blocked");
    await inspector().getByRole("checkbox", { name: /Crop source/u }).check();
    for (const [label, value] of Object.entries({ x: 20, y: 10, width: 180, height: 120 })) await inspector().getByLabel(label, { exact: true }).fill(String(value));
    await inspector().getByRole("slider", { name: /brightness/u }).press("ArrowRight");
    assert.equal(await inspector().getByRole("slider", { name: /brightness/u }).inputValue(), "0.05");
    await inspector().getByRole("checkbox", { name: /Expand canvas/u }).check(); await inspector().getByLabel("right", { exact: true }).fill("20");
    const started = page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/runs"));
    await page.locator(".workflow-toolbar").getByRole("button", { name: "Run", exact: true }).click();
    const startResponse = await started; assert.equal(startResponse.status(), 202);
    const runId = (await startResponse.json() as { snapshot: WorkflowRunSnapshot }).snapshot.run.runId;
    const runPath = `${project}/workflow-runs/${encodeURIComponent(runId)}`;
    const completed = await until(() => api<{ snapshot: WorkflowRunSnapshot }>("GET", runPath), value => ["succeeded", "failed"].includes(value.snapshot.status), "Local image workflow did not finish");
    assert.equal(completed.snapshot.status, "succeeded", JSON.stringify(completed));
    const image = completed.snapshot.blocks[0]!.attempts.at(-1)!.outputs![0]!.context.value as { contentUrl: string; providerId: string; width: number; height: number; revisionNumber: number; provenance: { inputRevisionIds: string[] }; recipe: { steps: { type: string; name?: string; amount?: number }[] } };
    assert.equal(image.providerId, "canvas-image-recipe"); assert.equal(image.width, 200); assert.equal(image.height, 120); assert.equal(image.revisionNumber, 2); assert.deepEqual(image.provenance.inputRevisionIds, [uploaded.revisionId]);
    assert.deepEqual(image.recipe.steps.find(step => step.type === "filter" && step.name === "brightness"), { type: "filter", name: "brightness", amount: 0.05 });
    const result = () => inspector().locator(".workflow-image-result"); await result().waitFor(); await result().scrollIntoViewIfNeeded();
    await until(() => result().locator("img").evaluate(element => (element as HTMLImageElement).naturalWidth), value => value === 200, "Saved image preview did not load");
    assert.equal(await result().locator(".workflow-image-preview span").innerText(), "Local Edit");
    assert.equal(await page.locator('.react-flow__node[data-id="local-image"] article > p').innerText(), "Edit source · Crop · Adjust · Expand");
    await page.screenshot({ path: resolve(output, "01-local-image-complete.png") });
    const downloaded = page.waitForEvent("download"); await result().getByRole("link", { name: "Download", exact: true }).click();
    const download = await downloaded, file = resolve(output, "local-reference.svg"); await download.saveAs(file);
    const savedBytes = Buffer.from(await (await fetch(`${backend}${image.contentUrl}`)).arrayBuffer()); assert.deepEqual(await readFile(file), savedBytes);
    assert.deepEqual(Buffer.from(await (await fetch(`${backend}${uploaded.contentUrl}`)).arrayBuffer()), raster);
    const reopened = await context.newPage(); await reopened.goto(pathToFileURL(file).href); assert.deepEqual(await reopened.locator("svg").evaluate(element => ({ width: element.getAttribute("width"), height: element.getAttribute("height") })), { width: "200", height: "120" }); await reopened.close();
    await checkpoint("local-crop-adjust-expand-preview-and-downloaded-svg");
    await page.close(); await runtime.stop(); runtime = createRuntime(); await runtime.start(); page = await context.newPage(); watch(); await open();
    await result().waitFor(); await result().scrollIntoViewIfNeeded(); await until(() => result().locator("img").evaluate(element => (element as HTMLImageElement).naturalWidth), value => value === 200, "Restarted image did not load");
    assert.deepEqual(await api("GET", runPath), completed); assert.deepEqual(Buffer.from(await (await fetch(`${backend}${image.contentUrl}`)).arrayBuffer()), savedBytes);
    await page.screenshot({ path: resolve(output, "02-restored-local-image.png") });
    await page.setViewportSize({ width: 540, height: 900 }); const link = result().getByRole("link", { name: "Download", exact: true }); await link.scrollIntoViewIfNeeded(); await link.focus();
    const bounds = await link.boundingBox(); assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 540 && bounds.y >= 0 && bounds.y + bounds.height <= 900);
    const keyboardDownload = page.waitForEvent("download"); await page.keyboard.press("Enter"); await (await keyboardDownload).saveAs(resolve(output, "local-reference-keyboard.svg"));
    assert.deepEqual(await readFile(resolve(output, "local-reference-keyboard.svg")), savedBytes);
    await page.screenshot({ path: resolve(output, "03-narrow-keyboard-download.png") });
    assert.deepEqual(errors, []); Object.assign(report, { status: "passed", runId, sourceRevisionId: uploaded.revisionId, recipeProvider: image.providerId, localEdits: true, originalUnchanged: true, downloadedSvgReopened: true, restart: true, keyboardDownloadAt540px: true });
    await checkpoint("personal-local-image-acceptance-passed");
  } catch (error) {
    Object.assign(report, { status: "failed", error: error instanceof Error ? error.stack : String(error) }); await checkpoint("personal-local-image-acceptance-failed");
    const page = browser?.contexts()[0]?.pages()[0]; if (page) {
      await page.screenshot({ path: resolve(output, "failure.png") }).catch(screenshotError => console.error(screenshotError));
      await writeFile(resolve(output, "failure.html"), await page.content());
    } throw error;
  } finally { await browser?.close(); await vite?.close(); await runtime.stop(); await database.stop(); }
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
