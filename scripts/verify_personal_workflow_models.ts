/** Real App -> HTTP -> encrypted account connection -> model HTTP -> PostgreSQL.
 * Google identity and model responses are controlled loopback fixtures. The
 * catalog/history faults below are explicit; all successful API responses remain real.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createServer, type ViteDevServer } from "vite";
import { chromium, type Browser } from "playwright";
import { createProductServer, type ProductApiHandlers } from "../apps/product/src/server/app.js";
import type { ProductAuthService } from "../apps/product/src/server/google-auth.js";
import { createPostgresRuntimeComposition, parseProductRuntimeConfig, ProductRuntime, type ProductRequestIdentity } from "../packages/product-runtime/src/index.js";
import type { WorkflowRunSnapshot } from "../packages/workflow-graph/src/index.js";
import { workflowRunStorageKey } from "../apps/product/src/client/workspace-browser-cache.js";
import { startTestPostgres } from "./test-support/postgres.js";

const root = resolve(process.cwd());
const output = resolve(process.env.CANVAS_WORKFLOW_OUTPUT ?? "output/playwright/personal-workflow-models");
const owner: ProductRequestIdentity = { actorId: "google:workflow-browser", email: "workflow-browser@example.invalid", displayName: "Workflow acceptance", authMethod: "google" };
const releaseTask = "核验键盘导航", taskOwner = "林";
function latch() { let release!: () => void; const promise = new Promise<void>(done => { release = done; }); return { promise, release }; }
async function until(check: () => Promise<boolean>, description: string) {
  const deadline = Date.now() + 30_000;
  while (!await check()) { assert.ok(Date.now() < deadline, description); await new Promise(done => setTimeout(done, 50)); }
}

async function main() {
  await mkdir(output, { recursive: true });
  const secrets = await mkdtemp(join(tmpdir(), "canvas-workflow-browser-"));
  assert.equal(dirname(secrets), tmpdir(), "Temporary key directory stays in its parent.");
  const keyFile = join(secrets, "key"); await writeFile(keyFile, randomBytes(32).toString("base64url"));
  const postgres = await startTestPostgres();
  const modelRequests: Array<{ schema: string; model: string; input: string }> = [];
  const modelErrors: string[] = [];
  let holdList: ReturnType<typeof latch> | undefined;
  const modelServer = createHttpServer((request, response) => { void (async () => {
    assert.equal(request.headers.authorization, "Bearer fixture-workflow-key");
    response.setHeader("content-type", "application/json");
    if (request.method === "GET" && request.url === "/v1/models") { response.end(JSON.stringify({ data: [{ id: "personal-workflow-model" }] })); return; }
    assert.equal(request.url, "/v1/responses");
    let text = ""; for await (const chunk of request) text += String(chunk);
    const body = JSON.parse(text) as { model: string; input: string; text?: { format: { name: string } } };
    let result = "OK";
    const schema = body.text?.format.name;
    if (schema) {
      modelRequests.push({ schema, model: body.model, input: body.input });
      assert.equal(body.model, "personal-workflow-model");
      assert.ok(schema === "workflow_list_items" || schema === "workflow_table");
      if (schema === "workflow_list_items" && holdList) await holdList.promise;
      result = JSON.stringify(schema === "workflow_list_items" ? { items: [releaseTask] }
        : { columns: ["Task", "Owner"], rows: [{ values: [releaseTask, taskOwner], sourceUrls: [] }] });
    }
    response.end(JSON.stringify({ status: "completed", output: [{ content: [{ type: "output_text", text: result }] }] }));
  })().catch(error => { modelErrors.push(String(error)); response.statusCode = 500; response.end(); }); });
  modelServer.listen(0, "127.0.0.1"); await once(modelServer, "listening");
  const modelAddress = modelServer.address(); assert.ok(modelAddress && typeof modelAddress !== "string");
  const config = parseProductRuntimeConfig({ DATABASE_URL: postgres.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake",
    MODEL_CONNECTION_ENCRYPTION_KEY_FILE: keyFile, WORKER_IDLE_BACKOFF_MS: "30", RELAY_POLL_MS: "30", WORKFLOW_SCHEDULE_POLL_MS: "50" });
  let backend = "", port = 0, modelDiscoveryUnavailable = false, researchCatalogUnavailable = false;
  let historyReadUnavailable: "run" | "events" | undefined;
  let heldHistory: ReturnType<typeof latch> | undefined;
  let vite: ViteDevServer | undefined, browser: Browser | undefined;
  const unavailable = async () => { throw new Error("Live OAuth is outside this loopback acceptance."); };
  const auth: ProductAuthService = { publicConfig: () => ({ googleEnabled: false, developmentAuth: true, accessRestricted: true }),
    authenticate: async () => owner, authenticateApiToken: async () => undefined, authenticateGoogleAccessToken: async () => owner,
    beginGoogleLogin: unavailable, completeGoogleLogin: unavailable, logout: async () => "", clearStateCookie: () => "" };
  const createRuntime = () => new ProductRuntime(createPostgresRuntimeComposition(config, { async build(input) {
    const absent = async () => ({ statusCode: 404, body: {} });
    const handlers: ProductApiHandlers = { workspace: async (raw, ...args) => {
        const request = raw as { method: string; path: string };
        if (researchCatalogUnavailable && request.method === "GET" && request.path.split("?", 1)[0]!.endsWith("/research-sources")) return { statusCode: 503, body: { rejection: { code: "research_sources_unavailable", message: "Research sources are unavailable. Reload the workflow to retry." } } };
        return input.workspaceHandler(raw, ...args);
      }, workflowGraph: input.workflowGraphHandler,
      workflowRun: async (raw, ...args) => {
        const request = raw as { method: string; path: string };
        const path = request.path.split("?", 1)[0]!;
        if (request.method === "GET" && (historyReadUnavailable === "run" && /\/workflow-runs\/[^/]+$/u.test(path)
          || historyReadUnavailable === "events" && /\/workflow-runs\/[^/]+\/events$/u.test(path))) {
          return { statusCode: 503, body: { rejection: { code: "workflow_history_unavailable", message: "Saved run history is temporarily unavailable." } } };
        }
        if (modelDiscoveryUnavailable && request.method === "GET" && request.path.split("?", 1)[0]!.endsWith("/workflow-models")) return { statusCode: 503, body: { rejection: { code: "workflow_model_unavailable", message: "Your account model is unavailable. Check its connection and retry." } } };
        return input.workflowRunHandler(raw, ...args);
      }, workflowSchedule: input.workflowScheduleHandler, agentLifecycle: input.handler, candidateApply: input.candidateHandler,
      presence: input.presenceHandler, boardCommand: absent, undoRedo: absent };
    const server = await createProductServer({ serveStatic: false, auth, apiHandlers: handlers });
    return { async listen() { backend = await server.listen({ host: "127.0.0.1", port }); port = Number(new URL(backend).port); }, close: () => server.close() };
  } }));
  let runtime = createRuntime();
  const report: Record<string, unknown> = { status: "running", authentication: "controlled Google identity", model: "controlled loopback Responses HTTP", accountConnection: "real encrypted storage and credential resolution", persistence: "isolated PostgreSQL 16", faultInjection: "model/research catalogs and primary run/event history return 503 in separate recovery cases, including active event polling; one real run response is held across graph selection" };
  const checkpoint = async (stage: string) => { Object.assign(report, { stage, checkpointAt: new Date().toISOString() }); await writeFile(resolve(output, "result.json"), JSON.stringify(report, null, 2)); console.log(`Personal workflows: ${stage}`); };
  async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${backend}${path}`, { method, headers: { "content-type": "application/json", origin: backend }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const result = response.status === 204 ? undefined : await response.json(); assert.ok(response.ok, `${method} ${path}: ${response.status} ${JSON.stringify(result)}`); return result as T;
  }
  try {
    await runtime.start();
    const access = await api<{ projectId: string; membership: { role: string } }>("GET", "/api/workspace-access");
    const project = `/api/projects/${encodeURIComponent(access.projectId)}`;
    const workspace = await api<{ boardId: string }>("GET", `${project}/workspace`);
    await api("PUT", "/api/account/model-connection", { expectedVersion: 0, connection: { protocol: "openai-responses", baseUrl: `http://127.0.0.1:${modelAddress.port}/v1`, model: "personal-workflow-model", timeoutMs: 30_000, apiKey: "fixture-workflow-key" } });
    const graph = await api<{ graph: { graphId: string } }>("POST", `${project}/workflows`, { idempotencyKey: "browser-workflow",
      blocks: [
        { blockId: "input", kind: "input", label: "Release brief", position: { x: 0, y: 0 }, config: { text: `发布前${releaseTask}，负责人${taskOwner}。` } },
        { blockId: "list", kind: "list", label: "Release tasks", position: { x: 330, y: 0 }, config: { prompt: "Extract the supplied release tasks", items: [], maxItems: 3 } },
        { blockId: "table", kind: "table", label: "Release owners", position: { x: 660, y: 0 }, config: { prompt: "Arrange supplied tasks and owners", columns: ["Task", "Owner"], rows: [], maxRows: 3, webSearch: false } },
      ], edges: [
        { edgeId: "brief", sourceBlockId: "input", sourcePortId: "value", targetBlockId: "list", targetPortId: "context" },
        { edgeId: "tasks", sourceBlockId: "list", sourcePortId: "items", targetBlockId: "table", targetPortId: "context" },
        { edgeId: "owners", sourceBlockId: "input", sourcePortId: "value", targetBlockId: "table", targetPortId: "context" },
      ] });
    await checkpoint("account-and-workflow-seeded-through-http");
    const entry = resolve(output, "entry.tsx");
    const workspaceAccess = { projectId: access.projectId, actor: owner, role: "owner", capabilities: { read: true, edit: true, comment: true, manageMembers: true } };
    await writeFile(entry, `import React from'react';import{createRoot}from'react-dom/client';import{App}from'/src/client/App.tsx';import'@fontsource-variable/inter';import'/src/client/styles.css';createRoot(document.getElementById('root')).render(<App authUser={${JSON.stringify(owner)}} initialWorkspaceAccess={${JSON.stringify(workspaceAccess)}}/>);`);
    vite = await createServer({ configFile: resolve(root, "apps/product/vite.config.ts"), root: resolve(root, "apps/product"), resolve: { dedupe: ["react", "react-dom", "@fontsource-variable/inter"] },
      server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] }, fs: { allow: [root] }, proxy: { "/api": { target: backend, changeOrigin: true } } },
      plugins: [{ name: "personal-workflow-acceptance", configureServer(server) { server.middlewares.use("/workflow-acceptance", async (_request, response) => {
        response.setHeader("content-type", "text/html"); response.end(await server.transformIndexHtml("/workflow-acceptance", `<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"></head><body><div id="root"></div><script type="module" src="/@fs/${entry.replaceAll("\\", "/")}"></script></body></html>`));
      }); } }] });
    await vite.listen(); const address = vite.httpServer!.address(); assert.ok(address && typeof address !== "string");
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1700, height: 1100 }, acceptDownloads: true });
    let page = await context.newPage();
    const errors: string[] = []; report.browserErrors = errors;
    const watch = () => { page.setDefaultTimeout(30_000); page.on("pageerror", error => errors.push(error.message)); };
    watch();
    const url = `http://127.0.0.1:${address.port}/workflow-acceptance?canvasId=${encodeURIComponent(workspace.boardId)}&view=workflow`;
    const open = async () => { await page.goto(url, { waitUntil: "domcontentloaded" }); await page.getByRole("heading", { name: "Workflow Builder", exact: true }).waitFor(); await page.locator('.react-flow__node[data-id="list"]').waitFor(); };
    const runFromPage = async () => {
      const started = page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/runs"));
      await page.locator(".workflow-toolbar").getByRole("button", { name: "Run", exact: true }).click();
      const response = await started; assert.equal(response.status(), 202);
      return (await response.json() as { snapshot: WorkflowRunSnapshot }).snapshot.run.runId;
    };
    await open();
    assert.equal(await page.locator('select[name="workflow-graph"]').inputValue(), graph.graph.graphId);
    await page.locator('.react-flow__node[data-id="list"]').click();
    await page.getByRole("textbox", { name: /generation prompt/iu }).fill("Extract only release tasks explicitly present in context");
    holdList = latch();
    const runId = await runFromPage();
    await until(async () => modelRequests.length === 1, "The first List request reaches the controlled model.");
    historyReadUnavailable = "events";
    await page.getByText("Run updates delayed", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Cancel run", exact: true }).isEnabled(), true);
    historyReadUnavailable = undefined;
    await page.getByText("Run updates delayed", { exact: true }).waitFor({ state: "hidden" });
    holdList.release(); holdList = undefined;
    await page.getByText("Run complete", { exact: true }).waitFor();
    const durable = await api<{ snapshot: WorkflowRunSnapshot }>("GET", `${project}/workflow-runs/${encodeURIComponent(runId)}`);
    assert.equal(durable.snapshot.status, "succeeded");
    await page.getByRole("region", { name: "Workflow run status" }).getByText(`sequence ${durable.snapshot.highWaterSequence}`, { exact: true }).waitFor();
    await checkpoint("active-event-history-recovers-through-final-sequence");
    assert.equal(modelRequests.length, 2);
    assert.match(modelRequests[0]!.input, /Extract only release tasks explicitly present in context/u);
    assert.ok(modelRequests[1]!.input.includes(releaseTask) && modelRequests[1]!.input.includes(taskOwner));
    await page.locator('.react-flow__node[data-id="table"]').click();
    await page.locator(".workflow-table-output").getByText(releaseTask, { exact: true }).waitFor();
    assert.equal(await page.getByRole("checkbox", { name: /web search enrichment/iu }).isChecked(), false);
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "CSV", exact: true }).click();
    const downloaded = await download, csvPath = resolve(output, "release-owners.csv"); await downloaded.saveAs(csvPath);
    const csv = await readFile(csvPath, "utf8"); assert.ok(csv.includes(releaseTask) && csv.includes(taskOwner));
    await page.screenshot({ path: resolve(output, "01-account-list-table-complete.png") });
    await checkpoint("real-account-list-table-run-and-csv");

    await page.close(); await runtime.stop(); runtime = createRuntime(); await runtime.start();
    page = await context.newPage(); watch(); await open();
    await page.getByText("Run complete", { exact: true }).waitFor();
    await checkpoint("restart-awaiting-table-node");
    await page.locator('.react-flow__node[data-id="table"]').click();
    await page.locator(".workflow-table-output").getByText(releaseTask, { exact: true }).waitFor();
    assert.equal(modelRequests.length, 2, "Reopening loads persisted outputs without model execution.");
    await checkpoint("restart-restores-account-graph-and-run");

    for (const history of ["run", "events"] as const) {
      historyReadUnavailable = history;
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByText("Previous run could not be loaded", { exact: true }).waitFor();
      await page.getByText("Saved run history is temporarily unavailable.", { exact: true }).waitFor();
      await page.getByRole("region", { name: "Workflow run status" }).getByText("Unconfirmed", { exact: true }).waitFor();
      await page.locator('.react-flow__node[data-id="table"]').waitFor();
      assert.equal(await page.evaluate(key => window.localStorage.getItem(key), workflowRunStorageKey(access.projectId, graph.graph.graphId)), runId);
      assert.equal(await page.locator(".workflow-toolbar").getByRole("button", { name: "Run", exact: true }).isDisabled(), true);
      await page.screenshot({ path: resolve(output, `04-${history}-history-recovery.png`) });
      if (history === "run") {
        await page.setViewportSize({ width: 540, height: 900 });
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.getByText("Previous run could not be loaded", { exact: true }).waitFor();
        assert.equal(await page.getByRole("region", { name: "Selected workflow block" }).count(), 0);
        assert.equal(await page.getByRole("button", { name: "Run", exact: true }).isDisabled(), true);
      }
      historyReadUnavailable = undefined;
      if (history === "run") {
        const retry = page.getByRole("button", { name: "Retry loading run", exact: true });
        await retry.scrollIntoViewIfNeeded();
        const bounds = await retry.boundingBox();
        assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 540 && bounds.y + bounds.height <= 900,
          "The recovery action must stay inside the narrow viewport.");
        await page.screenshot({ path: resolve(output, "04-run-history-recovery-narrow.png") });
        await retry.focus(); await page.keyboard.press("Enter");
      } else await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByText("Run complete", { exact: true }).waitFor();
      await page.setViewportSize({ width: 1700, height: 1100 });
      await page.locator('.react-flow__node[data-id="table"]').click();
      await page.locator(".workflow-table-output").getByText(releaseTask, { exact: true }).waitFor();
      assert.equal(modelRequests.length, 2, "History recovery must not start another generation.");
      await checkpoint(`${history}-history-failure-retains-run-and-recovers`);
    }

    const cancelRunIds: string[] = [];
    for (const catalog of ["model", "research"] as const) {
      holdList = latch();
      const cancelRunId = await runFromPage(); cancelRunIds.push(cancelRunId);
      await until(async () => modelRequests.length === 2 + cancelRunIds.length, "List request did not start");
      modelDiscoveryUnavailable = catalog === "model";
      researchCatalogUnavailable = catalog === "research";
      await checkpoint(`${catalog}-catalog-failure-awaiting-history`);
      if (catalog === "research") await page.setViewportSize({ width: 390, height: 844 });
      await page.reload({ waitUntil: "domcontentloaded" });
      const failureMessage = catalog === "model" ? "Your account model is unavailable. Check its connection and retry." : "Research sources are unavailable. Reload the workflow to retry.";
      await page.getByText(failureMessage, { exact: true }).waitFor();
      await page.locator('.react-flow__node[data-id="list"]').waitFor();
      assert.equal(await page.locator('select[name="workflow-graph"]').inputValue(), graph.graph.graphId);
      if (catalog === "research") {
        await page.getByRole("button", { name: "Show run status", exact: true }).click();
        assert.equal(await page.getByRole("region", { name: "Selected workflow block" }).count(), 0);
        assert.ok(await page.getByRole("button", { name: "Dismiss workflow error" }).evaluate(button => {
          const rect = button.getBoundingClientRect();
          return button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
        }), "The open run inspector must not cover the catalog warning.");
      }
      const runPath = `${project}/workflow-runs/${encodeURIComponent(cancelRunId)}`;
      // A click can finish before the server records cancellation. Keep the model
      // paused until this run acknowledges it, even when the cancel POST is slow.
      const [response] = await Promise.all([
        page.waitForResponse(reply => reply.request().method() === "POST" && new URL(reply.url()).pathname === `${runPath}/cancel`),
        page.getByRole("button", { name: "Cancel run", exact: true }).click(),
      ]);
      assert.equal(response.status(), 200);
      const { snapshot } = await response.json() as { snapshot: WorkflowRunSnapshot };
      assert.equal(snapshot.run.projectId, access.projectId);
      assert.equal(snapshot.run.runId, cancelRunId);
      assert.ok(snapshot.cancelRequestedAt, "The run must acknowledge cancellation before receiving the late model output.");
      holdList.release(); holdList = undefined;
      await page.getByRole("region", { name: "Workflow run status" }).getByText("cancelled", { exact: true }).waitFor();
      await page.locator('.react-flow__node[data-id="list"]').waitFor();
      await page.locator('.react-flow__node[data-id="table"]').waitFor();
      const cancelled = await api<{ snapshot: WorkflowRunSnapshot }>("GET", runPath);
      assert.equal(cancelled.snapshot.status, "cancelled");
      assert.equal(cancelled.snapshot.cancelRequestedAt, snapshot.cancelRequestedAt);
      assert.ok(cancelled.snapshot.blocks.find(block => block.blockId === "list")!.attempts.every(attempt => attempt.outputs === undefined));
      await page.screenshot({ path: resolve(output, catalog === "model" ? "02-discovery-error-still-allows-cancel.png" : "03-research-error-still-allows-cancel.png") });
      await checkpoint(`${catalog}-catalog-failure-keeps-history-and-cancel`);
      modelDiscoveryUnavailable = false; researchCatalogUnavailable = false;
      if (catalog === "research") await page.setViewportSize({ width: 1700, height: 1100 });
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByRole("region", { name: "Workflow run status" }).getByText("cancelled", { exact: true }).waitFor();
    }

    await api("DELETE", "/api/account/model-connection", { expectedVersion: 1 });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByRole("region", { name: "Workflow run status" }).getByText("cancelled", { exact: true }).waitFor();
    assert.equal(await page.locator('.react-flow__node[data-id="table"]').count(), 1);
    const failedRunId = await runFromPage();
    await page.getByRole("region", { name: "Workflow run status" }).getByText("failed", { exact: true }).waitFor();
    const failed = await api<{ snapshot: WorkflowRunSnapshot }>("GET", `${project}/workflow-runs/${encodeURIComponent(failedRunId)}`);
    assert.equal(failed.snapshot.status, "failed");
    assert.equal(modelRequests.length, 4, "Disconnected users must never fall back to service models.");
    const otherGraph = await api<{ graph: { graphId: string } }>("POST", `${project}/workflows`, { idempotencyKey: "history-isolation-workflow",
      blocks: [{ blockId: "other-input", kind: "input", label: "Separate brief", position: { x: 0, y: 0 }, config: { text: "A different workflow" } }], edges: [] });
    await page.reload({ waitUntil: "domcontentloaded" });
    const graphChoice = page.locator('select[name="workflow-graph"]');
    await graphChoice.selectOption(otherGraph.graph.graphId);
    await page.getByRole("region", { name: "Workflow run status" }).getByText("Not started", { exact: true }).waitFor();
    let historyStarted = false, historyFinished = false; heldHistory = latch();
    const failedRunPath = `${project}/workflow-runs/${encodeURIComponent(failedRunId)}`;
    await page.route(url => url.pathname === failedRunPath, async route => {
      const response = await route.fetch(); historyStarted = true; await heldHistory!.promise;
      await route.fulfill({ response }); historyFinished = true;
    }, { times: 1 });
    await graphChoice.selectOption(graph.graph.graphId);
    await until(async () => historyStarted, "The old graph's run read was not held");
    const lateHistoryReads = Promise.all(["events", "branches"].map(suffix => page.waitForResponse(response =>
      response.request().method() === "GET" && new URL(response.url()).pathname === `${failedRunPath}/${suffix}`)));
    await graphChoice.selectOption(otherGraph.graph.graphId); heldHistory.release();
    await until(async () => historyFinished, "The old graph's run response was not released");
    await Promise.all((await lateHistoryReads).map(response => response.finished()));
    await page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    assert.equal(await graphChoice.inputValue(), otherGraph.graph.graphId);
    assert.equal(await page.getByRole("region", { name: "Workflow run status" }).getByText("Not started", { exact: true }).isVisible(), true);
    assert.equal(await page.getByRole("button", { name: "Retry as new run", exact: true }).count(), 0);
    await graphChoice.selectOption(graph.graph.graphId);
    await page.getByRole("region", { name: "Workflow run status" }).getByText("failed", { exact: true }).waitFor();
    assert.equal(modelRequests.length, 4);
    await checkpoint("late-history-response-cannot-replace-selected-graph");
    assert.deepEqual(errors, []); assert.deepEqual(modelErrors, []);
    Object.assign(report, { status: "passed", runId, cancelRunIds, failedRunId, modelRequestCount: modelRequests.length, csv: "release-owners.csv", liveInferenceVerified: false });
    await checkpoint("personal-workflow-browser-acceptance-passed");
  } catch (error) {
    Object.assign(report, { status: "failed", error: error instanceof Error ? error.stack : String(error) });
    if (browser) for (const context of browser.contexts()) for (const page of context.pages()) {
      try {
        report.workflowFailureState = await page.evaluate(`(() => {
          const geometry = (element) => {
            if (!element) return null;
            const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
            return { width: rect.width, height: rect.height, x: rect.x, y: rect.y, visibility: style.visibility, display: style.display, transform: style.transform, inlineStyle: element.getAttribute("style") };
          };
          return { canvas: geometry(document.querySelector(".workflow-canvas")), viewport: geometry(document.querySelector(".workflow-canvas .react-flow__viewport")), nodes: [...document.querySelectorAll(".workflow-canvas .react-flow__node")].map(node => ({ id: node.getAttribute("data-id"), ...geometry(node) })), rememberedRuns: Object.fromEntries(Object.keys(localStorage).filter(key => key.startsWith("canvas.workflow.lastRun.")).map(key => [key, localStorage.getItem(key)])), runPanel: document.querySelector(".run-panel")?.textContent };
        })()`);
      } catch (diagnosticError) { report.workflowDiagnosticError = String(diagnosticError); }
    }
    await writeFile(resolve(output, "result.json"), JSON.stringify(report, null, 2));
    if (browser) for (const context of browser.contexts()) for (const page of context.pages()) await page.screenshot({ path: resolve(output, "failure.png") }).catch(() => undefined);
    throw error;
  } finally {
    holdList?.release(); heldHistory?.release(); await browser?.close(); await vite?.close(); await runtime.stop();
    modelServer.closeAllConnections(); await new Promise<void>((done, reject) => modelServer.close(error => error ? reject(error) : done()));
    await postgres.stop();
    await rm(secrets, { recursive: true, force: true });
  }
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
