/** Real PostgreSQL + Fastify + browser crash/restart acceptance, with a controlled provider.
 * No external model, OAuth flow or production service is used.
 * Run: pnpm exec tsx scripts/verify_generation_recovery.ts
 */
import { startTestPostgres } from "./test-support/postgres.js";
import assert from "node:assert/strict";
import { fork, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createServer, type ViteDevServer } from "vite";
import { createProductServer, type ApiHandler } from "../apps/product/src/server/app.js";
import type { ProductAuthService } from "../apps/product/src/server/google-auth.js";
import { createPostgresRuntimeComposition, parseProductRuntimeConfig, ProductRuntime, type ProductRequestIdentity } from "../packages/product-runtime/src/index.js";
import type { PrototypeGenerationCheckpoint, PrototypeGenerationProvider } from "../packages/product-runtime/src/prototype-generation-provider.js";
import type { HtmlPrototypeDocument } from "../packages/prototype-artifacts/src/index.js";
import { ARTIFACT_CLIENT_CAPABILITIES, type NativeArtifactDocument } from "../packages/editable-artifact-contracts/src/index.js";
import { nativeGenerationFixture } from "./test-support/native-generation.js";
import { observeCanvasSessionLoads, type CanvasSessionLoads } from "./test-support/canvas-session-diagnostics.js";
import { validateNativeGeneration } from "../packages/product-runtime/src/native-artifact-generation.js";
import { NativeExportRenderError } from "../packages/product-runtime/src/native-export-renderer.js";
import type { Browser, Page, Response as PlaywrightResponse } from "playwright";

const root = resolve(process.cwd());
const output = resolve(root, "output/playwright/generation-recovery");
const identity: ProductRequestIdentity = { actorId: "google:recovery-acceptance", email: "recovery@example.invalid", displayName: "Recovery acceptance", authMethod: "google" };
const prompt = "为独立咖啡品牌设计一个网站，展示品牌故事、产品系列和门店信息。";
const detachedPrompt = "Design a coffee shop website while the progress stream is disconnected.";

function recoveryDocument(prototypeId: string, now: string): HtmlPrototypeDocument {
  const page = (title: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><link rel="stylesheet" href="style.css"></head><body><nav>COMMON GROUND · COFFEE</nav><main><small>INDEPENDENT COFFEE, SHARED MOMENTS</small><h1>${title}</h1><p>${body}</p><a href="index.html">Our story</a><span>Our stores are coming next.</span></main></body></html>`;
  return { schemaVersion: 1, kind: "html", purpose: "design", prototypeId, name: "Common Ground Coffee", preset: "web", defaultViewport: { width: 1100, height: 720 }, entrypoint: "index.html", createdAt: now, updatedAt: now, files: [
    { path: "index.html", content: page("Good coffee. Familiar faces.", "Small batches, thoughtful sourcing and a place to slow down. This original page survives the server crash unchanged.") },
    { path: "style.css", content: "*{box-sizing:border-box}body{margin:0;background:#f3eee4;color:#2d382d;font-family:Arial,sans-serif}nav{padding:28px;border-bottom:1px solid #ccc}main{padding:60px;max-width:900px}small{letter-spacing:2px}h1{font-size:76px;line-height:1.05;max-width:700px}p{font-size:23px;line-height:1.6;max-width:680px}a{display:inline-block;margin:28px 28px 0 0;color:inherit;font-weight:bold}" },
  ] };
}

async function serve() {
  const config = parseProductRuntimeConfig({ DATABASE_URL: process.env["CANVAS_RECOVERY_DATABASE_URL"], NODE_ENV: "test", PROVIDER_MODE: "fake", WORKSPACE_OWNER_EMAILS: identity.email, WORKER_IDLE_BACKOFF_MS: "30", RELAY_POLL_MS: "30" });
  let nativeEdits = 0;
  let detachedCalls = 0;
  let notifyDisconnect!: () => void;
  const disconnected = new Promise<void>(resolveClosed => { notifyDisconnect = resolveClosed; });
  const provider: PrototypeGenerationProvider = { id: "recovery-acceptance", async editNative(input) {
    process.send?.({ type: "native-edit", count: ++nativeEdits });
    try { validateNativeGeneration(input.document, { kind: input.document.kind, prototypeId: input.document.prototypeId }); }
    catch { return nativeGenerationFixture(input); }
    return { document: input.document, providerId: "recovery-acceptance", summary: "Controlled unchanged native repair" };
  }, async generate(input) {
    if (input.intent === detachedPrompt) {
      assert.equal(++detachedCalls, 1, "Reopening the saved generation must not call the provider twice");
      input.onProgress?.({ steps: [{ id: "home", label: "Build page", status: "active" }], sources: [] });
      await disconnected;
      input.signal?.throwIfAborted();
      return { providerId: "recovery-acceptance", document: recoveryDocument(input.prototypeId, input.now), progress: { steps: [{ id: "home", label: "Build page", status: "complete" }], sources: [] } };
    }
    const saved = input.resumeCheckpoint;
    if (saved !== undefined) {
      assert.equal(saved.document?.kind, "html");
      assert.equal(saved.tasks[0]?.status, "complete");
      const complete = structuredClone(saved.document) as HtmlPrototypeDocument;
      complete.files.push({ path: "stores.html", content: "<!doctype html><html lang='en'><head><meta charset='utf-8'><title>Visit Common Ground</title><link rel='stylesheet' href='style.css'></head><body><nav>COMMON GROUND · VISIT</nav><main><h1>Your neighborhood coffee stop.</h1><p>Find our shop at 18 Market Street. Open every day, 8 am – 6 pm.</p><a href='index.html'>Our story</a></main></body></html>" });
      const progress = { ...saved.progress, steps: saved.progress.steps.map(step => ({ ...step, status: "complete" as const })), pages: saved.progress.pages?.map(page => ({ ...page, status: "complete" as const })), pagePreview: { pageId: "stores", document: { ...complete, entrypoint: "stores.html" } } };
      await input.onCheckpoint?.({ ...saved, tasks: saved.tasks.map(task => ({ ...task, status: "complete" })), document: complete, completedDocument: complete, progress });
      input.onProgress?.(progress);
      process.send?.({ type: "resumed", preservedHome: complete.files.find(file => file.path === "index.html")?.content });
      return { document: complete, progress, providerId: "recovery-acceptance" };
    }
    const partial = recoveryDocument(input.prototypeId, input.now);
    const checkpoint: PrototypeGenerationCheckpoint = {
      version: 1, providerId: "recovery-acceptance", prototypeId: input.prototypeId, document: partial,
      tasks: [{ id: "home", label: "Create the brand story", kind: "artifact", status: "complete", summary: "Brand story and shared styles saved." }, { id: "stores", label: "Create store information", kind: "artifact", status: "active" }],
      progress: { steps: [{ id: "home", label: "Create the brand story", status: "complete" }, { id: "stores", label: "Create store information", status: "active" }], sources: [], pages: [{ id: "home", title: "Brand story", entrypoint: "index.html", status: "complete" }, { id: "stores", title: "Our stores", entrypoint: "stores.html", status: "active" }], pagePreview: { pageId: "home", document: partial } },
    };
    await input.onCheckpoint?.(checkpoint);
    input.onProgress?.(checkpoint.progress);
    process.send?.({ type: "checkpoint", home: partial.files[0]?.content });
    return new Promise((_resolve, reject) => input.signal?.addEventListener("abort", () => reject(input.signal?.reason), { once: true }));
  } };
  const runtime = new ProductRuntime(createPostgresRuntimeComposition(config, { async build(input) {
    const unavailable = async () => { throw new Error("OAuth is outside this acceptance test."); };
    const auth: ProductAuthService = { publicConfig: () => ({ googleEnabled: false, developmentAuth: true, accessRestricted: true }), authenticate: async () => identity, authenticateApiToken: async () => undefined, beginGoogleLogin: unavailable, completeGoogleLogin: unavailable, logout: async () => "", clearStateCookie: () => "" };
    const workspace: ApiHandler = async (raw, ...args) => {
      if ((raw as { path: string }).path === "/api/account/model-connection") return { statusCode: 200, body: { connection: { version: 1, protocol: "openai-responses", baseUrl: "https://acceptance.invalid", model: "controlled-recovery", timeoutMs: 120_000, hasApiKey: false, verifiedAt: new Date().toISOString(), updatedAt: new Date().toISOString() } } };
      return input.workspaceHandler(raw, ...args);
    };
    const absent: ApiHandler = async () => ({ statusCode: 404, body: {} });
    const app = await createProductServer({ serveStatic: false, auth, apiHandlers: { workspace, workflowGraph: input.workflowGraphHandler, workflowRun: input.workflowRunHandler, workflowSchedule: input.workflowScheduleHandler, boardCommand: absent, candidateApply: input.candidateHandler, undoRedo: absent, presence: input.presenceHandler, agentLifecycle: input.handler } });
    app.addHook("preHandler", async (request, reply) => {
      if ((request.body as { intent?: string } | undefined)?.intent === detachedPrompt) {
        reply.raw.once("close", () => { if (!reply.raw.writableEnded) notifyDisconnect(); });
      }
    });
    return { async listen() { const address = await app.listen({ host: "127.0.0.1", port: Number(process.env["CANVAS_RECOVERY_PORT"] ?? "0") }); process.send?.({ type: "ready", address }); }, async close() { await app.close(); } };
  } }, { accountModels: { async resolveRoute() { return { providerId: provider.id, modelOrAgentId: "controlled-recovery" }; }, providerFor() { return provider; } },
    nativeExportRenderer: { async render() { throw new NativeExportRenderError("native_render_failed", "Controlled native rejection for manual takeover acceptance"); } },
  }));
  await runtime.start();
}

async function acceptance() {
  const { chromium } = await import("playwright");
  await mkdir(output, { recursive: true });
  const database = await startTestPostgres();
  let child: ChildProcess | undefined, vite: ViteDevServer | undefined, browser: Browser | undefined, page: Page | undefined;
  let originalHome: string | undefined, resumedHome: string | undefined;
  let nativeEdits = 0;
  const nativeScreenshots: string[] = [];
  const sessionLoads: Partial<Record<"initial" | "poster" | "scene", CanvasSessionLoads>> = {};
  const checks: string[] = [], errors: string[] = [];
  const check = (message: string) => { checks.push(message); console.log(`PASS ${message}`); };
  async function start(port?: string): Promise<string> {
    child = fork(resolve(root, "scripts/verify_generation_recovery.ts"), ["--server"], { execArgv: ["--import", "tsx"], cwd: root, env: { ...process.env, CANVAS_RECOVERY_DATABASE_URL: database.getConnectionUri(), ...(port === undefined ? {} : { CANVAS_RECOVERY_PORT: port }) }, stdio: ["ignore", "ignore", "pipe", "ipc"] });
    let stderr = "";
    child.stderr?.on("data", data => { stderr += String(data); });
    return new Promise((resolveReady, reject) => {
      const timeout = setTimeout(() => reject(new Error(`Server readiness timed out: ${stderr}`)), 60_000);
      child!.once("exit", code => { clearTimeout(timeout); reject(new Error(`Server exited ${code}: ${stderr}`)); });
      child!.on("message", raw => {
        const message = raw as { type: string; address: string; home?: string; preservedHome?: string; count?: number };
        if (message.type === "checkpoint") originalHome = message.home;
        if (message.type === "resumed") resumedHome = message.preservedHome;
        if (message.type === "native-edit") nativeEdits = message.count!;
        if (message.type === "ready") { clearTimeout(timeout); resolveReady(message.address); }
      });
    });
  }
  try {
    const backend = await start();
    const accessResponse = await fetch(`${backend}/api/workspace-access`);
    assert.equal(accessResponse.status, 200);
    const access = (await accessResponse.json() as { membership: { projectId: string } }).membership;
    const entry = resolve(output, "entry.tsx");
    await writeFile(entry, `import React from 'react';import{createRoot}from'react-dom/client';import{App}from'/src/client/App.tsx';import'/src/client/styles.css';createRoot(document.getElementById('root')!).render(<App authUser={${JSON.stringify(identity)}} initialWorkspaceAccess={${JSON.stringify(access)}}/>);`);
    vite = await createServer({ configFile: resolve(root, "apps/product/vite.config.ts"), root: resolve(root, "apps/product"), resolve: { dedupe: ["react", "react-dom"] }, server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] }, fs: { allow: [root] }, proxy: { "/api": { target: backend, changeOrigin: true } } }, plugins: [{ name: "generation-recovery-acceptance", configureServer(server) { server.middlewares.use("/generation-recovery", async (_request, response) => { response.setHeader("content-type", "text/html"); response.end(await server.transformIndexHtml("/generation-recovery", `<html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/@fs/${entry.replaceAll("\\", "/")}"></script></body></html>`)); }); } }] });
    await vite.listen();
    const address = vite.httpServer!.address(); assert.ok(address && typeof address !== "string");
    const origin = `http://127.0.0.1:${address.port}`;
    browser = await chromium.launch({ headless: true, args: ["--use-angle=swiftshader-webgl", "--enable-unsafe-swiftshader"] });
    page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    page.on("pageerror", error => errors.push(error.message));
    sessionLoads.initial = await observeCanvasSessionLoads(page, origin);
    const initialWorkspace = page.waitForResponse(response => response.url().includes("/workspace") && response.status() === 200);
    await page.goto(`${origin}/generation-recovery`);
    await initialWorkspace;
    await page.waitForLoadState("networkidle");
    await page.getByRole("textbox", { name: "Creation prompt" }).fill(prompt);
    assert.equal(await page.getByRole("textbox", { name: "Creation prompt" }).inputValue(), prompt);
    await page.getByRole("button", { name: "Create session", exact: true }).click();
    await page.locator('[data-generation-page="home"] iframe').waitFor({ timeout: 30_000 });
    await page.screenshot({ path: resolve(output, "01-before-crash.png") });
    assert.ok(originalHome);
    const canvasId = new URL(page.url()).searchParams.get("canvasId"); assert.ok(canvasId);
    const scope = `/api/projects/${encodeURIComponent(access.projectId)}/workspace?boardId=${canvasId}`;
    const before = await (await fetch(`${backend}${scope}`)).json() as { generations: Array<{ generationId: string; canResume: boolean; status: string }>; prototypes: unknown[] };
    assert.equal(before.prototypes.length, 0);
    assert.equal(before.generations.length, 1);
    assert.equal(before.generations[0]?.canResume, false);
    check("Visible partial page was saved before the final artifact exists");
    const killed = once(child!, "exit"); child!.kill("SIGKILL"); await killed;
    await start(new URL(backend).port);
    const homeUrl = new URL(page.url());
    homeUrl.searchParams.delete("view");
    await page.goto(homeUrl.href);
    const recoveringCard = page.locator(".home-recent-card").filter({ has: page.getByText(prompt, { exact: true }) });
    await recoveringCard.waitFor({ timeout: 30_000 });
    assert.ok(!(await recoveringCard.textContent())?.includes("尚未生成"));
    // The catalog must refresh running leases without a manual page reload.
    await recoveringCard.getByText("1 已中断", { exact: true }).waitFor({ timeout: 60_000 });
    await page.screenshot({ path: resolve(output, "02a-home-interrupted.png") });
    await recoveringCard.click();
    await page.locator('[data-generation-page="home"] iframe').waitFor({ timeout: 30_000 });
    assert.ok(await page.getByText(prompt, { exact: true }).count(), "Original generation request is restored in the conversation");
    assert.ok(await page.getByText("Generation progress is saved. Resuming will use that progress.", { exact: true }).count());
    await page.screenshot({ path: resolve(output, "02-after-restart.png") });
    check("Fresh server process and browser reload restore original prompt and completed page");
    const resume = page.getByRole("button", { name: "Resume generation", exact: true }).first();
    await resume.waitFor({ timeout: 60_000 });
    await page.screenshot({ path: resolve(output, "03-ready-to-resume.png") });
    await resume.click({ timeout: 60_000 });
    await page.waitForFunction(() => document.querySelectorAll(".prototype-frame.generating,.prototype-frame.failed").length === 0 && document.querySelectorAll(".prototype-frame iframe").length > 0, undefined, { timeout: 30_000 });
    assert.equal(resumedHome, originalHome);
    const completed = await (await fetch(`${backend}${scope}`)).json() as { prototypes: Array<{ revision: { document: HtmlPrototypeDocument } }>; generations: Array<{ status: string }> };
    assert.equal(completed.prototypes.length, 1);
    assert.equal(completed.prototypes[0]?.revision.document.files.find(file => file.path === "index.html")?.content, originalHome);
    assert.ok(completed.prototypes[0]?.revision.document.files.some(file => file.path === "stores.html"));
    assert.equal(completed.generations[0]?.status, "completed");
    check("Resume receives the saved checkpoint, preserves original source and saves one completed artifact");
    await page.reload();
    await page.locator(".prototype-frame iframe").first().waitFor({ timeout: 30_000 });
    assert.equal(await page.getByRole("button", { name: "Resume generation", exact: true }).count(), 0);
    await page.screenshot({ path: resolve(output, "04-completed-reloaded.png") });
    assert.deepEqual([...errors], []);
    check("Completed artifact survives another reload with no duplicate or recovery action");
    await page.goto(homeUrl.href);
    await page.locator(".home-recent-card .recent-card-meta").getByText("1 个作品", { exact: true }).waitFor({ timeout: 30_000 });
    assert.equal(await page.locator(".recent-card-activity").count(), 0);
    await page.screenshot({ path: resolve(output, "05-home-completed.png") });
    check("Home discovers the interrupted task, updates its expired lease, and replaces attention with a completed artifact count");
    for (const kind of ["poster", "scene"] as const) {
      const editsBeforeRequest = nativeEdits;
      const failed: Response = await fetch(`${backend}/api/projects/${encodeURIComponent(access.projectId)}/generations?boardId=${canvasId}`, { method: "POST",
        headers: { "content-type": "application/json", "x-canvas-artifact-capabilities": JSON.stringify(ARTIFACT_CLIENT_CAPABILITIES) },
        body: JSON.stringify({ idempotencyKey: `manual-${kind}`, intent: `Create an editable ${kind} for manual continuation`, kind, scope: "project", anchor: { x: 1400, y: kind === "poster" ? 0 : 900 } }) });
      assert.equal(failed.status, 502, await failed.text());
      await page.goto(homeUrl.href);
      const card = page.locator(".home-recent-card").filter({ has: page.getByText(prompt, { exact: true }) });
      await card.getByText("1 生成失败", { exact: true }).waitFor({ timeout: 30_000 });
      await card.click();
      const open = page.getByRole("button", { name: "Open saved draft", exact: true });
      await open.waitFor({ timeout: 30_000 });
      const beforeTakeover = nativeEdits;
      assert.equal(beforeTakeover - editsBeforeRequest, kind === "poster" ? 3 : 2, "controlled render rejection uses the initial generation plus two Poster repairs or one Scene repair");
      const takeover: Promise<PlaywrightResponse> = page.waitForResponse(response => response.url().includes("/takeover") && response.request().method() === "POST");
      await open.click();
      const takeoverResponse = await takeover; assert.equal(takeoverResponse.status(), 201);
      const receipt = await takeoverResponse.json() as { drafts: { revision: { document: NativeArtifactDocument } }[] };
      await page.getByTestId(`${kind}-editor`).waitFor({ timeout: 60_000 });
      const name = kind === "poster" ? "人工修订海报" : "人工修订场景对象";
      if (kind === "scene") {
        const document = receipt.drafts[0]!.revision.document; assert.equal(document.kind, "scene");
        if (document.kind !== "scene") throw new Error("Scene required");
        const node = Object.values(document.content.scene.nodes).find(node => node.kind === "primitive")!;
        await page.getByRole("button", { name: `选择 ${node.name}`, exact: true }).click();
      }
      const input = page.getByLabel(kind === "poster" ? "页面名称" : "对象名称", { exact: true });
      await input.fill(name);
      if (kind === "poster") await page.locator(".canvas-poster-editor").focus();
      else await page.getByRole("button", { name: "聚焦选中 F", exact: true }).click();
      const saved: Promise<PlaywrightResponse> = page.waitForResponse(response => response.url().includes("/artifact-mutations") && response.request().method() === "POST");
      await page.locator(".native-artifact-host__toolbar").getByRole("button", { name: "保存版本", exact: true }).click();
      const savedResponse = await saved;
      assert.equal(savedResponse.status(), 200);
      const savedDocument = (await savedResponse.json() as { revision: { document: NativeArtifactDocument } }).revision.document;
      if (savedDocument.kind === "poster") assert.ok(Object.values(savedDocument.content.scene.pages).some(item => item.name === name));
      else if (savedDocument.kind === "scene") assert.ok(Object.values(savedDocument.content.scene.nodes).some(item => item.name === name));
      else throw new Error("Native saved document required");
      await page.getByRole("button", { name: "关闭", exact: true }).click();
      const savedUrl = page.url();
      // Discard browser-local recovery bytes so the reopen proves server persistence.
      await page.close();
      page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
      page.on("pageerror", error => errors.push(error.message));
      sessionLoads[kind] = await observeCanvasSessionLoads(page, origin);
      await page.goto(savedUrl);
      await page.getByText("Saved for manual editing", { exact: true }).first().waitFor({ timeout: 30_000 });
      const manualHistory = page.locator(".canvas-assistant .assistant-review").filter({ has: page.getByText("Saved for manual editing", { exact: true }) }).last();
      assert.equal(await manualHistory.locator(".generation-review-notice").count(), 0, "Manual takeover must not claim a passed native review");
      assert.ok(await manualHistory.locator(".codex-progress li.failed").count() > 0, "The failed native check remains visible after the fresh browser load");
      assert.match(await manualHistory.getByRole("status", { name: "Generation warnings", exact: true }).innerText(), /Unfinished checks have not been completed/);
      const stateScreenshot = `06-manual-${kind}-review-state.png`; nativeScreenshots.push(stateScreenshot);
      await manualHistory.scrollIntoViewIfNeeded();
      await page.screenshot({ path: resolve(output, stateScreenshot) });
      await page.getByRole("button", { name: kind === "poster" ? "Open Poster" : "Open Scene", exact: true }).click();
      await page.getByTestId(`${kind}-editor`).waitFor({ timeout: 60_000 });
      if (kind === "scene") await page.getByRole("button", { name: `选择 ${name}`, exact: true }).click();
      assert.equal(await page.getByLabel(kind === "poster" ? "页面名称" : "对象名称", { exact: true }).inputValue(), name);
      const screenshot = `06-manual-${kind}-reloaded.png`; nativeScreenshots.push(screenshot);
      await page.screenshot({ path: resolve(output, screenshot) });
      await page.getByRole("button", { name: "关闭", exact: true }).click();
      assert.equal(nativeEdits, beforeTakeover, "manual takeover and editing never invoke generation");
      check(`Failed ${kind} discovered from home, opened in the actual native editor, manually saved and reopened in a fresh browser context with its checks still incomplete`);
    }
    const headers = { "content-type": "application/json", "x-canvas-artifact-capabilities": JSON.stringify(ARTIFACT_CLIENT_CAPABILITIES) };
    const generationUrl = `${backend}/api/projects/${encodeURIComponent(access.projectId)}/generations?boardId=${canvasId}`;
    const idempotencyKey = "disconnect-acceptance";
    const body = JSON.stringify({ idempotencyKey, intent: detachedPrompt, kind: "web", purpose: "design", scope: "project", anchor: { x: 0, y: 1800 } });
    const signal = AbortSignal.timeout(30_000);
    const stream = await fetch(generationUrl, { method: "POST", headers: { ...headers, accept: "application/x-ndjson" }, body, signal });
    const reader = stream.body!.getReader();
    assert.match(new TextDecoder().decode((await reader.read()).value), /"type":"progress"/u);
    await reader.cancel();
    for (;;) {
      const restored = await (await fetch(`${backend}${scope}`, { headers, signal })).json() as {
        prototypes: Array<{ revision?: { document: { prototypeId: string } } }>;
        generations: Array<{ idempotencyKey: string; generationId: string; prototypeId: string; status: string }>;
      };
      const matches = restored.generations.filter(run => run.idempotencyKey === idempotencyKey);
      assert.equal(matches.length, 1);
      const run = matches[0]!;
      if (run.status === "running") { await new Promise(resolveWait => setTimeout(resolveWait, 100)); continue; }
      assert.equal(run.status, "completed");
      assert.equal(restored.prototypes.filter(item => item.revision?.document.prototypeId === run.prototypeId).length, 1);
      const replay = await fetch(generationUrl, { method: "POST", headers, body, signal });
      assert.equal(replay.status, 201);
      assert.equal((await replay.json() as { generation: { generationId: string } }).generation.generationId, run.generationId);
      break;
    }
    await page.reload();
    await page.getByText(detachedPrompt, { exact: true }).first().waitFor({ timeout: 30_000 });
    assert.equal(await page.getByRole("button", { name: "Resume generation", exact: true }).count(), 0);
    check("A disconnected HTTP stream leaves one completed PostgreSQL draft visible on reload without repeating inference");
    assert.deepEqual(errors, []);
    await writeFile(resolve(output, "summary.json"), JSON.stringify({ passed: true, checks, sessionLoads, externalModel: false, nativeReview: "controlled rejection; actual editor and PostgreSQL persistence", oauthFlow: false, realPostgres: true, serverKilled: true, screenshots: ["01-before-crash.png", "02a-home-interrupted.png", "02-after-restart.png", "03-ready-to-resume.png", "04-completed-reloaded.png", "05-home-completed.png", ...nativeScreenshots] }, null, 2));
  } catch (error) {
    await page?.screenshot({ path: resolve(output, "failure.png") }).catch(() => undefined);
    await writeFile(resolve(output, "summary.json"), JSON.stringify({ passed: false, checks, sessionLoads, errors, failure: String(error) }, null, 2));
    throw error;
  } finally {
    await browser?.close(); await vite?.close();
    if (child && child.exitCode === null && child.signalCode === null) { const exited = once(child, "exit"); child.kill("SIGKILL"); await exited; }
    await database.stop();
  }
}

void (process.argv.includes("--server") ? serve() : acceptance()).catch(error => { console.error(error); process.exitCode = 1; });
