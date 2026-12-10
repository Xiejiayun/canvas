/** Actual App -> HTTP -> PostgreSQL saved-version review acceptance.
 * Account identities and authored HTML are controlled local fixtures. Review,
 * version saving, preview, export and restart use the production implementations.
 */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type { Browser, Page } from "../apps/browser-runner/node_modules/playwright/index.js";
import { createProductServer, type ProductApiHandlers } from "../apps/product/src/server/app.js";
import type { ProductAuthService } from "../apps/product/src/server/google-auth.js";
import { createPostgresRuntimeComposition, parseProductRuntimeConfig, ProductRuntime, type ProductRequestIdentity } from "../packages/product-runtime/src/index.js";
import { ARTIFACT_CLIENT_CAPABILITIES, type AppUserReviewState, type ArtifactPlacementMutationResult, type EditableArtifactRevisionRecord } from "../packages/editable-artifact-contracts/src/index.js";
import type { HtmlPrototypeDocument } from "../packages/prototype-artifacts/src/index.js";
import { startTestPostgres } from "./test-support/postgres.js";

const root = resolve(process.cwd()), output = resolve(process.env.CANVAS_APP_REVIEW_OUTPUT ?? "output/app-saved-review/real-app");
const { chromium } = createRequire(resolve(root, "apps/browser-runner/package.json"))("playwright") as typeof import("../apps/browser-runner/node_modules/playwright/index.js");
const { Pool } = createRequire(resolve(root, "packages/product-runtime/package.json"))("pg") as typeof import("../packages/product-runtime/node_modules/pg/lib/index.js");
const owner: ProductRequestIdentity = { actorId: "google:app-review-owner", email: "app-review-owner@example.invalid", displayName: "App review owner", authMethod: "google" };
const editor: ProductRequestIdentity = { actorId: "google:app-review-editor", email: "app-review-editor@example.invalid", displayName: "Second reviewer", authMethod: "google" };
const now = "2026-11-05T00:00:00.000Z";
interface Workspace { prototypes: Array<{ elementId: string; revision: EditableArtifactRevisionRecord }> }

async function until<T>(read: () => Promise<T>, matches: (value: T) => boolean, message: string, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let value = await read();
  while (!matches(value) && Date.now() < deadline) { await new Promise(done => setTimeout(done, 100)); value = await read(); }
  assert.ok(matches(value), `${message}: ${JSON.stringify(value)}`);
  return value;
}

async function main() {
  await mkdir(output, { recursive: true });
  const postgres = await startTestPostgres(), pool = new Pool({ connectionString: postgres.getConnectionUri() });
  const config = parseProductRuntimeConfig({ DATABASE_URL: postgres.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", WORKSPACE_OWNER_EMAILS: owner.email, WORKER_IDLE_BACKOFF_MS: "50", RELAY_POLL_MS: "50" });
  let backend = "", port = 0, vite: ViteDevServer | undefined, browser: Browser | undefined;
  const unavailable = async () => { throw new Error("OAuth is outside this loopback acceptance."); };
  const auth: ProductAuthService = { publicConfig: () => ({ googleEnabled: false, developmentAuth: true, accessRestricted: true }),
    authenticate: async cookie => cookie?.includes("fixture-reviewer=second") ? editor : owner,
    authenticateApiToken: async () => undefined, beginGoogleLogin: unavailable, completeGoogleLogin: unavailable, logout: async () => "", clearStateCookie: () => "" };
  const createRuntime = () => new ProductRuntime(createPostgresRuntimeComposition(config, { async build(input) {
    const absent = async () => ({ statusCode: 404, body: {} });
    const handlers: ProductApiHandlers = { workspace: input.workspaceHandler, workflowGraph: input.workflowGraphHandler, workflowRun: input.workflowRunHandler, workflowSchedule: input.workflowScheduleHandler,
      candidateApply: input.candidateHandler, agentLifecycle: input.handler, presence: input.presenceHandler, boardCommand: absent, undoRedo: absent };
    const app = await createProductServer({ serveStatic: false, auth, apiHandlers: handlers, generationInteractions: input.generationInteractions });
    return { async listen() { backend = await app.listen({ host: "127.0.0.1", port }); port = Number(new URL(backend).port); }, close: () => app.close() };
  } }));
  let runtime = createRuntime();
  const errors: string[] = [], loadingEvents: unknown[] = [];
  const report: Record<string, unknown> = { status: "running", authentication: "loopback owner/editor fixtures; OAuth not exercised", documents: "authored HTML fixtures; no model inference", persistence: "isolated PostgreSQL", reviewApiMocks: false, errors, loadingEvents };
  const checkpoint = async (stage: string) => { Object.assign(report, { stage, checkedAt: new Date().toISOString() }); await writeFile(resolve(output, "result.json"), JSON.stringify(report, null, 2)); console.log(`App reviews: ${stage}`); };
  async function api<T>(suffix: string, body?: unknown, second = false): Promise<T> {
    const response = await fetch(`${backend}/api/projects/${config.projectId}${suffix}`, {
      ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
      headers: { "content-type": "application/json", "x-canvas-artifact-capabilities": JSON.stringify(ARTIFACT_CLIENT_CAPABILITIES), origin: backend, ...(second ? { cookie: "fixture-reviewer=second" } : {}) },
    });
    const result = await response.json(); assert.ok(response.ok, `${suffix}: ${response.status} ${JSON.stringify(result)}`); return result as T;
  }
  const read = () => api<Workspace>(`/workspace?boardId=${config.boardId}`);
  const review = (revisionId: string, second = false) => api<AppUserReviewState>(`/app-user-reviews?${new URLSearchParams({ artifactId: "review-app", revisionId })}`, undefined, second);
  const recordErrors = (page: Page) => {
    page.on("pageerror", error => errors.push(error.message));
    page.on("requestfailed", request => loadingEvents.push({ url: request.url(), failure: request.failure() }));
  };
  try {
    await runtime.start(); await read();
    await pool.query("INSERT INTO project_membership (tenant_id,project_id,actor_id,email,normalized_email,display_name,role,created_by,created_at,updated_by,updated_at) VALUES ($1,$2,$3,$4,$4,$5,'editor',$6,$7,$6,$7)", [config.tenantId, config.projectId, editor.actorId, editor.email, editor.displayName, owner.actorId, now]);
    const source = (version: number) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Review fixture</title><style>body{font:18px system-ui;background:#f6f7f3;color:#19352b;padding:24px}button{padding:12px;background:#19352b;color:white;border:0;border-radius:8px}output{display:block;margin-top:16px}</style></head><body><h1>Saved proposal ${version}</h1><p>Controlled acceptance fixture</p><button id="demo">Try proposal</button><output></output><script>document.getElementById('demo').onclick=()=>document.querySelector('output').textContent='Proposal ${version} works';</script></body></html>`;
    const document: HtmlPrototypeDocument = { schemaVersion: 1, kind: "html", prototypeId: "review-app", name: "Versioned proposal", preset: "web", defaultViewport: { width: 900, height: 640 }, entrypoint: "index.html", createdAt: now, updatedAt: now, files: [{ path: "index.html", content: source(1) }] };
    const created = await api<ArtifactPlacementMutationResult>(`/artifact-mutations?boardId=${config.boardId}`, { operation: "create", mutationId: "seed-review-app", clientTimestamp: now, document, resources: [], placement: { placementId: "review-app-card", x: 80, y: 80, width: 900, height: 640 } });
    assert.ok(created.revision); const first = created.revision;
    const entry = resolve(output, "entry.tsx");
    await writeFile(entry, `import React from'react';import{createRoot}from'react-dom/client';import{App}from'/src/client/App.tsx';import'@fontsource-variable/inter';import'/src/client/styles.css';const second=document.cookie.includes('fixture-reviewer=second'),actor=second?${JSON.stringify(editor)}:${JSON.stringify(owner)};createRoot(document.getElementById('root')).render(<App authUser={actor} initialWorkspaceAccess={{projectId:${JSON.stringify(config.projectId)},actor,role:second?'editor':'owner',capabilities:{read:true,edit:true,comment:true,manageMembers:!second}}}/>);`);
    vite = await createServer({ configFile: resolve(root, "apps/product/vite.config.ts"), root: resolve(root, "apps/product"), resolve: { dedupe: ["react", "react-dom", "@fontsource-variable/inter"] },
      server: { host: "127.0.0.1", port: 0, hmr: false, watch: null, fs: { allow: [root] }, proxy: { "/api": { target: backend, changeOrigin: true } } },
      plugins: [{ name: "app-review-acceptance", configureServer(server) { server.middlewares.use("/app-review-acceptance", async (_request, response) => {
        response.setHeader("content-type", "text/html"); response.end(await server.transformIndexHtml("/app-review-acceptance", `<html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"/></head><body><div id="root"></div><script type="module" src="/@fs/${entry.replaceAll("\\", "/")}"></script></body></html>`));
      }); } }] });
    await vite.listen(); const address = vite.httpServer!.address(); assert.ok(address && typeof address !== "string");
    const url = `http://127.0.0.1:${address.port}/app-review-acceptance?canvasId=${config.boardId}&view=canvas`;
    browser = await chromium.launch({ headless: true });
    let context = await browser.newContext({ viewport: { width: 1500, height: 1000 } }), page = await context.newPage(); recordErrors(page);
    const drawer = () => page.getByRole("dialog", { name: "Artifact version history", exact: true });
    const panel = () => drawer().locator(".native-user-review");
    const openHistory = async () => {
      await page.locator('[data-prototype="review-app-card"]').waitFor({ timeout: 90_000 });
      await page.getByRole("button", { name: "Version history · server required", exact: true }).click();
      await panel().locator("summary").waitFor();
    };
    const selectVersion = async (version: number) => { await drawer().locator(".artifact-revision-list button").filter({ has: page.locator("span", { hasText: new RegExp(`^v${version}$`, "u") }) }).click(); await until(() => panel().locator("summary").innerText(), value => !value.includes("正在读取"), "Selected version review loads"); };
    const openReview = async () => { if (!await panel().evaluate(element => (element as HTMLDetailsElement).open)) await panel().locator("summary").click(); await until(() => panel().getByRole("button", { name: "标记可用", exact: true }).isEnabled(), Boolean, "Review is ready"); };
    const verifyPreviewAndExport = async (version: number, revisionId: string) => {
      assert.ok((await drawer().getByRole("link", { name: "HTML", exact: true }).getAttribute("href"))?.includes(`/${revisionId}/export.html`));
      await drawer().getByRole("button", { name: "Preview", exact: true }).click();
      const frame = page.getByRole("dialog", { name: "Versioned proposal preview", exact: true }).frameLocator("iframe").frameLocator("#canvas-html-app");
      await frame.getByRole("button", { name: "Try proposal", exact: true }).click(); assert.equal(await frame.locator("output").innerText(), `Proposal ${version} works`);
      await page.getByRole("button", { name: "Close preview", exact: true }).click();
      const downloadPromise = page.waitForEvent("download"); await drawer().getByRole("link", { name: "HTML", exact: true }).click();
      const download = await downloadPromise, filename = resolve(output, `reviewed-v${version}.html`); await download.saveAs(filename);
      const exported = await context.newPage(); recordErrors(exported); await exported.goto(pathToFileURL(filename).href);
      const exportedFrame = exported.frameLocator("#canvas-html-app"); await exportedFrame.getByRole("button", { name: "Try proposal", exact: true }).click();
      assert.equal(await exportedFrame.locator("output").innerText(), `Proposal ${version} works`); await exported.close();
    };
    await page.goto(url, { waitUntil: "domcontentloaded" }); await openHistory(); await openReview(); await verifyPreviewAndExport(1, first.revisionId);
    await panel().getByRole("button", { name: "标记可用", exact: true }).click();
    const accepted = await until(() => review(first.revisionId), value => value.latest?.decision === "ready", "First version decision persisted");
    await until(() => panel().locator("summary").innerText(), value => value.includes("可用"), "First version decision displayed");
    assert.equal(accepted.latest!.actorId, owner.actorId); assert.equal(accepted.sourceContentHash, first.contentHash);
    await page.screenshot({ path: resolve(output, "01-reviewed-version.png") }); await checkpoint("saved-version-preview-review-and-downloaded-html");
    await page.getByRole("button", { name: "Close version history", exact: true }).click();
    await page.getByRole("button", { name: "Edit App", exact: true }).click();
    await page.getByRole("button", { name: "Source", exact: true }).click(); await page.getByRole("combobox", { name: "App source file", exact: true }).selectOption("index.html");
    await page.getByRole("textbox", { name: "Source for index.html", exact: true }).fill(source(2)); await page.getByRole("button", { name: "Save source", exact: true }).click();
    const afterSave = await until(read, value => value.prototypes[0]?.revision.revisionId !== first.revisionId, "Source editor saves a new revision");
    const second = afterSave.prototypes[0]!.revision; assert.equal((await review(second.revisionId)).latest, null);
    await until(() => page.locator('[aria-label="App editor"] [role="status"]').innerText(), value => value === "App source saved", "Saved source reconciled");
    await page.getByRole("button", { name: "Close App editor", exact: true }).click(); await openHistory(); await selectVersion(2); await openReview();
    assert.match(await panel().locator("summary").innerText(), /待验收/u);
    await verifyPreviewAndExport(2, second.revisionId);
    await panel().getByLabel("验收备注", { exact: true }).fill("Review the proposal copy before handoff"); await panel().getByRole("button", { name: "需要修改", exact: true }).click();
    const changes = await until(() => review(second.revisionId), value => value.latest?.decision === "needs_changes", "Second version feedback persisted");
    await selectVersion(1); assert.match(await panel().locator("summary").innerText(), /可用/u); await verifyPreviewAndExport(1, first.revisionId);
    const historical = await api<{ revision: EditableArtifactRevisionRecord }>(`/artifacts/review-app/revisions/${first.revisionId}`); assert.deepEqual(historical.revision, first);
    await checkpoint("new-version-unreviewed-and-old-preview-export-unchanged");
    await context.addCookies([{ name: "fixture-reviewer", value: "second", url }]); await page.reload(); await openHistory(); await selectVersion(2); await openReview();
    assert.match(await panel().locator("summary").innerText(), /待验收/u); assert.equal(await panel().getByLabel("验收备注", { exact: true }).inputValue(), "");
    await panel().getByRole("button", { name: "标记可用", exact: true }).click();
    const peer = await until(() => review(second.revisionId, true), value => value.latest?.decision === "ready", "Second actor decision persisted");
    assert.equal(peer.latest!.actorId, editor.actorId); assert.deepEqual(await review(second.revisionId), changes);
    await until(() => panel().locator("summary").innerText(), value => value.includes("可用"), "Second actor receipt displayed");
    await page.screenshot({ path: resolve(output, "02-independent-reviewer.png") });
    await context.close(); await runtime.stop(); runtime = createRuntime(); await runtime.start();
    context = await browser.newContext({ viewport: { width: 1500, height: 1000 } }); page = await context.newPage(); recordErrors(page);
    await page.goto(url, { waitUntil: "domcontentloaded" }); await openHistory(); await selectVersion(2); await openReview();
    assert.match(await panel().locator("summary").innerText(), /需要修改/u); assert.deepEqual(await review(second.revisionId), changes); assert.deepEqual(await review(second.revisionId, true), peer);
    await selectVersion(1); await openReview(); await panel().getByRole("button", { name: "撤回我的验收", exact: true }).click();
    await until(() => review(first.revisionId), value => value.latest?.decision === "withdrawn", "Withdrawal persisted after restart");
    await until(() => panel().locator("summary").innerText(), value => value.includes("已撤回"), "Withdrawal displayed");
    await page.screenshot({ path: resolve(output, "03-restart-and-withdrawal.png") });
    assert.equal(Number((await pool.query("SELECT count(*) FROM native_user_review")).rows[0].count), 4);
    assert.deepEqual((await api<{ revision: EditableArtifactRevisionRecord }>(`/artifacts/review-app/revisions/${first.revisionId}`)).revision, first);
    assert.deepEqual(errors, []);
    Object.assign(report, { status: "passed", immutablePreviewAndExport: true, sourceEditCreatesUnreviewedVersion: true, actorIsolation: true, runtimeAndBrowserRestart: true, withdrawal: true, firstRevisionId: first.revisionId, secondRevisionId: second.revisionId });
    await checkpoint("app-saved-review-acceptance-passed");
  } catch (error) {
    Object.assign(report, { status: "failed", error: error instanceof Error ? error.stack : String(error) }); await checkpoint("app-saved-review-acceptance-failed");
    const page = browser?.contexts()[0]?.pages()[0]; if (page) await page.screenshot({ path: resolve(output, "failure.png") }).catch(screenshotError => console.error("Could not capture failure screenshot:", screenshotError));
    throw error;
  } finally { await browser?.close(); await vite?.close(); await runtime.stop(); await pool.end(); await postgres.stop(); }
}

void main().catch(error => { console.error(error); process.exitCode = 1; });
