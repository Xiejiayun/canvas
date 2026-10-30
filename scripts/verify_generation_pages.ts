/** Real product/server/browser transport acceptance with controlled generation events.
 * No Copilot inference, OAuth, PostgreSQL or production writes are exercised.
 * Optional replay: CANVAS_GENERATION_PAGES_REPLAY points to { progress, result } JSON.
 * pnpm exec tsx scripts/verify_generation_pages.ts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createServer, type ViteDevServer } from "vite";
import { createProductServer, type ApiHandler, type ProductApiHandlers } from "../apps/product/src/server/app.js";
import type { ProductAuthService, ProductRequestIdentity } from "../apps/product/src/server/google-auth.js";
import { renderHtmlPrototypeHtml, type HtmlPrototypeDocument } from "../packages/prototype-artifacts/src/index.js";
import type { PrototypeGenerationInput, PrototypeGenerationProgress, PrototypeGenerationProvider, PrototypeGenerationResult } from "../packages/product-runtime/src/prototype-generation-provider.js";
import type { Browser, Frame, Locator, Page } from "../apps/browser-runner/node_modules/playwright/index.js";
import { createCopilotLiveWorkspace } from "./copilot-live-workspace.js";

const root = resolve(process.cwd());
const output = resolve(root, process.env.CANVAS_GENERATION_PAGES_OUTPUT ?? "output/playwright/generation-pages");
const { chromium } = createRequire(resolve(root, "apps/browser-runner/package.json"))("playwright") as typeof import("../apps/browser-runner/node_modules/playwright/index.js");
const identity: ProductRequestIdentity = { actorId: "generation-pages-browser", email: "pages@example.invalid", displayName: "Page generation acceptance", authMethod: "google" };
const access = { projectId: "project-demo", actor: identity, role: "owner", capabilities: { read: true, edit: true, comment: true, manageMembers: true } };
const assertions: Array<{ scenario: string; name: string; evidence?: unknown }> = [];
const artifacts: string[] = [];
const failures: string[] = [];
const generatedAppFindings: Array<{ name: string; expected: number; actual: number; source: string }> = [];
const replayPath = process.env.CANVAS_GENERATION_PAGES_REPLAY;
let replay: { progress: PrototypeGenerationProgress[]; result: PrototypeGenerationResult } | undefined;

function deferred<T>() { let resolve!: (value: T) => void; let reject!: (error: Error) => void; const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; }); return { promise, resolve, reject }; }
async function until(condition: () => Promise<boolean>, label: string, timeout = 20_000) {
  const start = Date.now();
  while (Date.now() - start < timeout) { if (await condition()) return; await new Promise(done => setTimeout(done, 80)); }
  throw new Error(`Timed out: ${label}`);
}
function checked(scenario: string, name: string, evidence?: unknown) { assertions.push({ scenario, name, ...(evidence === undefined ? {} : { evidence }) }); console.log(`PASS [${scenario}] ${name}`); }
async function capture(page: Page, name: string) { const path = resolve(output, `${name}.png`); await page.screenshot({ path, fullPage: false, animations: "disabled" }); artifacts.push(path); }

function fixture(prototypeId: string, now: string): HtmlPrototypeDocument {
  const style = `*{box-sizing:border-box}body{margin:0;font-family:Arial,sans-serif;background:#f8fafc;color:#13283a}main{padding:30px 25px}header{display:flex;justify-content:space-between;align-items:center;font-size:12px;letter-spacing:2px;color:#52736b;margin-bottom:48px}h1{font-size:38px;line-height:1.08;margin:0 0 20px}p{line-height:1.6;color:#516476}.metric{padding:22px;border-radius:20px;background:#e4f2e9;margin:28px 0}.metric strong{display:block;font-size:52px}a,button{display:block;width:100%;border:0;border-radius:14px;padding:17px;text-align:center;text-decoration:none;background:#126948;color:white;font:700 16px Arial;margin-top:12px}output{display:block;margin-top:18px;font-weight:bold}small{display:block;color:#516476;line-height:1.5}`;
  return { schemaVersion: 1, kind: "html", prototypeId, name: "每日跑步", preset: "mobile", defaultViewport: { width: 390, height: 720 }, entrypoint: "index.html", createdAt: now, updatedAt: now, files: [
    { path: "index.html", content: `<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>跑步首页</title><link rel="stylesheet" href="styles.css"></head><body><main><header>RUN CLUB <span>MON 14</span></header><h1>今天，迈出第一步</h1><p>轻松开始，按自己的节奏跑。你的每一次进步都值得记录。</p><section class="metric"><small>本周已跑</small><strong>12.8 <small>公里</small></strong></section><a href="goals.html">设置跑步目标</a><button id="start">开始跑步</button><output id="status" aria-live="polite"></output></main><script>document.getElementById('start').onclick=()=>{document.getElementById('status').textContent='跑步计时已开始';}</script></body></html>` },
    { path: "goals.html", content: `<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>跑步目标</title><link rel="stylesheet" href="styles.css"></head><body><main><header>RUN CLUB <span>YOUR PLAN</span></header><h1>让目标更近一步</h1><p>为下次跑步设定一个可以完成的小目标。</p><section class="metric"><small>今日距离目标</small><strong>5.0 <small>公里</small></strong></section><button id="save">保存目标</button><output id="status" aria-live="polite"></output><a href="index.html">返回跑步首页</a></main><script>document.getElementById('save').onclick=()=>{document.getElementById('status').textContent='已保存 5 公里目标';}</script></body></html>` },
    { path: "styles.css", content: style },
  ] };
}
function events(document: HtmlPrototypeDocument): PrototypeGenerationProgress[] {
  const pages: NonNullable<PrototypeGenerationProgress["pages"]> = [{ id: "home", title: "跑步首页", entrypoint: "index.html", status: "active" }, { id: "goals", title: "跑步目标", entrypoint: "goals.html", status: "pending" }];
  const steps: PrototypeGenerationProgress["steps"] = [{ id: "plan", label: "确定页面结构", status: "complete" }, { id: "build", label: "逐页生成跑步应用", status: "active" }, { id: "check", label: "检查完整应用", status: "pending" }];
  const base = { steps, sources: [] };
  return [
    { ...base, pages },
    { ...base, pages: pages.map((page, index) => ({ ...page, status: index === 0 ? "complete" : "active" })), pagePreview: { pageId: "home", document } },
    { ...base, pages: pages.map(page => ({ ...page, status: "complete" })), pagePreview: { pageId: "goals", document: { ...document, entrypoint: "goals.html" } } },
  ];
}
async function renderedFrames(page: Page): Promise<Frame[]> {
  const result: Frame[] = [];
  for (const iframe of await page.locator(".prototype-frame iframe").all()) {
    const wrapper = await (await iframe.elementHandle())?.contentFrame();
    const child = wrapper?.childFrames()[0];
    if (child) result.push(child);
  }
  return result;
}
async function visibleContent(page: Page): Promise<string[]> { return Promise.all((await renderedFrames(page)).map(frame => frame.locator("body").innerText({ timeout: 1_000 }).catch(() => ""))); }
async function readyPreviews(page: Page) {
  const previews: Array<{ ready: boolean; path: string | null; error: string | null }> = [];
  for (const iframe of await page.locator(".prototype-frame iframe").all()) {
    const wrapper = await (await iframe.elementHandle())?.contentFrame();
    if (!wrapper) continue;
    const inner = wrapper.locator("#canvas-html-app");
    if (await inner.count()) previews.push({ ready: await inner.getAttribute("data-canvas-html-ready") === "true", path: await inner.getAttribute("data-canvas-html-path"), error: await inner.getAttribute("data-canvas-html-error") });
  }
  return previews.filter(preview => preview.ready && !preview.error);
}
async function trustedClick(page: Page, locator: Locator) {
  const local = await locator.evaluate(element => { const box = element.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; });
  const host = await page.locator(".html-app-canvas > iframe").evaluate(element => { const box = element.getBoundingClientRect(); return { x: box.x, y: box.y, scaleX: box.width / (element as HTMLElement).offsetWidth, scaleY: box.height / (element as HTMLElement).offsetHeight }; });
  await page.mouse.click(host.x + local.x * host.scaleX, host.y + local.y * host.scaleY);
}
async function run(scenario: "success" | "failure" | "web") {
  let app: Awaited<ReturnType<typeof createProductServer>> | undefined;
  let vite: ViteDevServer | undefined;
  let browser: Browser | undefined;
  let page: Page | undefined;
  const clientErrors: string[] = [];
  const consoleErrors: string[] = [];
  const failedRequests: Array<{ url: string; error: string | null }> = [];
  const started = deferred<PrototypeGenerationInput>();
  const outcome = deferred<PrototypeGenerationResult>();
  let requestOpen = false;
  let streamOpen = false;
  const provider: PrototypeGenerationProvider = { id: "controlled-page-transport", async generate(input) { requestOpen = true; started.resolve(input); input.signal?.addEventListener("abort", () => outcome.reject(new Error("Acceptance request aborted")), { once: true }); try { return await outcome.promise; } finally { requestOpen = false; } } };
  try {
    const workspace = await createCopilotLiveWorkspace(provider);
    const unavailable = async () => { throw new Error("OAuth is outside this local transport test."); };
    const auth: ProductAuthService = { publicConfig: () => ({ googleEnabled: false, developmentAuth: true, accessRestricted: true }), authenticate: async () => identity, authenticateApiToken: async () => undefined, authenticateGoogleAccessToken: async () => identity, beginGoogleLogin: unavailable, completeGoogleLogin: unavailable, logout: async () => "", clearStateCookie: () => "" };
    const handler: ApiHandler = async (raw, actor, signal, onProgress, onInteraction) => {
      const request = raw as { path: string };
      if (request.path === "/api/account/model-connection") return { statusCode: 200, body: { connection: { version: 1, protocol: "openai-responses", baseUrl: "https://transport-acceptance.invalid", model: "controlled-page-events", timeoutMs: 120_000, hasApiKey: false, verifiedAt: new Date().toISOString(), updatedAt: new Date().toISOString() } } };
      if (request.path.endsWith("/membership")) return { statusCode: 200, body: access };
      return workspace.handler(raw, actor, signal, onProgress, onInteraction);
    };
    const absent: ApiHandler = async () => ({ statusCode: 404, body: { error: "Outside acceptance scope" } });
    const handlers: ProductApiHandlers = { workspace: handler, workflowGraph: absent, workflowRun: absent, workflowSchedule: absent, boardCommand: absent, candidateApply: absent, undoRedo: absent, presence: absent, agentLifecycle: absent };
    app = await createProductServer({ serveStatic: false, auth, apiHandlers: handlers });
    const backend = await app.listen({ host: "127.0.0.1", port: 0 });
    const entry = resolve(output, `entry-${scenario}.tsx`);
    await writeFile(entry, `import React from 'react';import{createRoot}from'react-dom/client';import{App}from'/src/client/App.tsx';import{createHttpProductAdapter}from'/src/client/product-adapter.ts';import'/src/client/styles.css';createRoot(document.getElementById('root')!).render(<App adapter={createHttpProductAdapter()} authUser={${JSON.stringify(identity)}} initialWorkspaceAccess={${JSON.stringify(access)}}/>);`);
    vite = await createServer({ configFile: resolve(root, "apps/product/vite.config.ts"), root: resolve(root, "apps/product"), resolve: { dedupe: ["react", "react-dom"] }, server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] }, fs: { allow: [root] }, proxy: { "/api": { target: backend, changeOrigin: true } } }, plugins: [{ name: "generation-pages-acceptance", configureServer(server) { server.middlewares.use("/generation-pages", async (_request, response) => { response.setHeader("content-type", "text/html"); response.end(await server.transformIndexHtml("/generation-pages", `<html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/@fs/${entry.replaceAll("\\", "/")}"></script></body></html>`)); }); } }] });
    await vite.listen();
    const address = vite.httpServer!.address(); assert.ok(address && typeof address !== "string");
    browser = await chromium.launch({ headless: true });
    page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    page.on("pageerror", error => clientErrors.push(error.stack ?? error.message));
    page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
    page.on("request", request => { if (request.url().endsWith("/generations")) streamOpen = true; });
    page.on("requestfinished", request => { if (request.url().endsWith("/generations")) streamOpen = false; });
    page.on("requestfailed", request => {
      if (request.url().endsWith("/generations")) streamOpen = false;
      failedRequests.push({ url: request.url(), error: request.failure()?.errorText ?? null });
    });
    if (!replay) await page.clock.install();
    await page.goto(`http://127.0.0.1:${address.port}/generation-pages`);
    // The initial workspace snapshot hydrates the composer; fill only after it has loaded.
    await page.waitForLoadState("networkidle");
    await page.getByRole("textbox", { name: "Creation prompt" }).fill(`创建一个 ${scenario === "web" ? "web" : "mobile"} 跑步应用，包含跑步首页和目标设置页，逐页展示生成结果。`);
    await page.getByRole("button", { name: "Create session", exact: true }).click();
    const input = await Promise.race([started.promise, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Generation request did not start")), 20_000))]);
    const document = replay?.result.document.kind === "html" ? { ...replay.result.document, prototypeId: input.prototypeId, createdAt: input.now, updatedAt: input.now } : { ...fixture(input.prototypeId, input.now), ...(scenario === "web" ? { preset: "web" as const, defaultViewport: { width: 1200, height: 760 } } : {}) };
    const progress = replay ? replay.progress.map(update => ({ ...update, ...(update.pagePreview ? { pagePreview: { ...update.pagePreview, document: { ...update.pagePreview.document, prototypeId: input.prototypeId, createdAt: input.now, updatedAt: input.now } } } : {}) })) : events(document);
    const firstIndex = progress.findIndex(update => update.pagePreview);
    assert.ok(firstIndex >= 0, "Need at least one page preview event");
    const first = progress[firstIndex]!;
    const secondIndex = progress.findIndex((update, index) => index > firstIndex && update.pagePreview?.pageId !== first.pagePreview!.pageId && update.pagePreview !== undefined);
    assert.ok(secondIndex > firstIndex, "Need a second page preview event");
    for (const update of progress.slice(0, firstIndex)) input.onProgress?.(update);
    await page.locator(".prototype-frame.generating").waitFor();
    await page.locator("[data-generation-page]").first().waitFor();
    if (scenario === "web") {
      await until(async () => page!.locator("[data-generation-page]").evaluateAll(elements => elements.every(element => { const rect = element.getBoundingClientRect(); return rect.left >= 320 && rect.right <= window.innerWidth && rect.top >= 48 && rect.bottom <= window.innerHeight; })), "both planned Web pages are inside the viewport");
      checked(scenario, "both planned Web pages are visible without manual zoom", await page.locator("[data-generation-page]").evaluateAll(elements => elements.map(element => { const rect = element.getBoundingClientRect(); return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }; })));
    }
    await capture(page, `${scenario}-00-planned`);
    if (!replay) {
      const planned = progress[firstIndex - 1]!;
      const plannedPages = planned.pages!;
      const activePage = plannedPages.find(candidate => candidate.status === "active")!;
      const waitingPage = plannedPages.find(candidate => candidate.status === "pending")!;
      const activeStep = planned.steps.find(step => step.status === "active")!;
      const summary = page.locator(".generation-pages-progress");
      await summary.waitFor({ state: "visible" });
      assert.ok((await summary.innerText()).includes(`0 of ${plannedPages.length} pages ready`));
      assert.ok((await summary.innerText()).includes(`${planned.steps.filter(step => step.status === "complete").length} of ${planned.steps.length} steps`));
      assert.equal(await summary.locator("progress").getAttribute("value"), "0");
      assert.ok((await page.locator(`[data-generation-page="${activePage.id}"]`).innerText()).includes(activeStep.label), "The active page shows the actual current TODO");
      assert.match(await page.locator(`[data-generation-page="${waitingPage.id}"]`).innerText(), /waiting for (the )?previous page/i);
      checked(scenario, "Canvas shows visible page and step counts, the current TODO and the reason another page is waiting", { summary: await summary.innerText(), currentTask: activeStep.label });

      const surfaces = [page.locator(".prototype-frame .generation-activity").first(), page.locator(".codex-progress .generation-activity").first()];
      for (const outputCharacters of [1_200, 2_600]) {
        input.onProgress?.({ ...planned, activity: { state: "responding", updatedAt: await page.evaluate(() => new Date().toISOString()), outputCharacters } });
        await until(async () => {
          for (const surface of surfaces) {
            if (!await surface.isVisible()) return false;
            if (!(await surface.locator(".generation-activity-label").innerText()).includes("Receiving output")) return false;
            if (!(await surface.locator(".generation-activity-detail").innerText()).includes(`${outputCharacters.toLocaleString("en-US")} characters received`)) return false;
          }
          return true;
        }, `Canvas and chat display ${outputCharacters} received characters before the result`);
        assert.equal(requestOpen, true); assert.equal(streamOpen, true);
        assert.equal(await page.locator(".prototype-frame iframe").count(), 0, "Activity arrives before any completed page source");
      }
      for (const surface of surfaces) assert.equal(await surface.locator(".generation-elapsed").isVisible(), true);
      checked(scenario, "Canvas and chat update from 1,200 to 2,600 received characters while the NDJSON request stays open", { requestOpen, streamOpen, activities: await Promise.all(surfaces.map(surface => surface.innerText())) });
      await capture(page, `${scenario}-00-live-output`);

      const elapsedBefore = await Promise.all(surfaces.map(surface => surface.locator(".generation-elapsed").innerText()));
      await page.clock.fastForward(31_000);
      await until(async () => {
        for (const surface of surfaces) {
          const quiet = surface.locator(".generation-activity-quiet");
          if (!await quiet.isVisible()) return false;
          const text = await quiet.innerText();
          if (!/No new activity/i.test(text) || !/Waiting for the next update/i.test(text)) return false;
        }
        return true;
      }, "Canvas and chat explain that no new activity arrived for 30 seconds");
      for (const [index, surface] of surfaces.entries()) assert.notEqual(await surface.locator(".generation-elapsed").innerText(), elapsedBefore[index], "Elapsed time continues updating during silence");
      assert.equal(await summary.locator("progress").getAttribute("value"), "0", "Elapsed time alone must not advance page completion");
      assert.equal(requestOpen, true); assert.equal(streamOpen, true);
      checked(scenario, "after 30 seconds of silence both surfaces show an honest waiting message and elapsed time continues", { activities: await Promise.all(surfaces.map(surface => surface.innerText())), requestOpen, streamOpen });
      await capture(page, `${scenario}-00-waiting-for-update`);

      input.onProgress?.({ ...planned, activity: { state: "thinking", updatedAt: await page.evaluate(() => new Date().toISOString()), outputCharacters: 2_600 } });
      await until(async () => {
        for (const surface of surfaces) {
          if (await surface.locator(".generation-activity-quiet").isVisible()) return false;
          if (!(await surface.locator(".generation-activity-label").innerText()).includes("Working on the current task")) return false;
        }
        return true;
      }, "new progress clears the quiet state in Canvas and chat");
      checked(scenario, "new progress clears the quiet state and shows the resumed task without inventing completion", { activities: await Promise.all(surfaces.map(surface => surface.innerText())) });
      await capture(page, `${scenario}-00-activity-resumed`);
    }
    input.onProgress?.(first);
    await until(async () => (await readyPreviews(page!)).length === 1, "first rendered page load before terminal result");
    assert.equal(await page.locator(".generation-pages-progress progress").getAttribute("value"), "1");
    assert.equal(requestOpen, true); assert.equal(streamOpen, true);
    const firstTexts = await visibleContent(page);
    const pendingPage = first.pages!.find(candidate => candidate.id !== first.pagePreview!.pageId)!;
    const pendingLabel = pendingPage.title;
    assert.ok((await page.locator(".prototype-frame").innerText()).includes(pendingLabel), "The next planned page remains visible");
    assert.notEqual(await page.locator(`[data-generation-page="${pendingPage.id}"]`).getAttribute("data-page-status"), "complete");
    assert.equal(await page.locator(".prototype-frame iframe").count(), 1, "Only the completed first page has rendered source");
    checked(scenario, "first page is visible while NDJSON request is still open and next page is pending", { requestOpen, streamOpen, iframeCount: 1, rendererReadiness: await readyPreviews(page), observedText: firstTexts, pendingLabel });
    await capture(page, `${scenario}-01-first-page`);
    const iframe = page.locator(".prototype-frame iframe").first();
    assert.equal(await iframe.getAttribute("sandbox"), "allow-scripts allow-forms");
    const inspectedFrame = (await renderedFrames(page))[0] ?? await (await iframe.elementHandle())!.contentFrame();
    assert.ok(inspectedFrame);
    const isolation = await inspectedFrame.evaluate(() => { let parentBlocked = false, storageBlocked = false; try { void parent.document.body; } catch { parentBlocked = true; } try { localStorage.getItem("generation-pages-acceptance"); } catch { storageBlocked = true; } return { parentBlocked, storageBlocked }; });
    assert.deepEqual(isolation, { parentBlocked: true, storageBlocked: true });
    checked(scenario, "generated source stays in an opaque sandbox", isolation);
    if (scenario === "failure") {
      outcome.reject(new Error("Controlled failure after the first completed page"));
      await until(async () => !streamOpen, "failure response stream closes");
      await page.locator(".prototype-frame.failed").waitFor();
      assert.equal(await page.locator(".prototype-frame.failed .canvas-generation-spinner, .prototype-frame.failed .generation-activity, .codex-progress.failed .generation-activity").count(), 0, "Stopped generation must not keep an activity spinner running");
      assert.equal((await readyPreviews(page)).length, 1);
      assert.equal(await page.locator(".prototype-frame iframe").count(), 1);
      if (firstTexts.length) assert.deepEqual(await visibleContent(page), firstTexts);
      checked(scenario, "failure retains the completed first page", { observedText: await visibleContent(page), rendererReadiness: await readyPreviews(page), streamOpen });
      checked(scenario, "failure removes active generation spinners from Canvas and chat");
      await capture(page, "failure-02-retained-page");
    } else {
      for (const update of progress.slice(firstIndex + 1, secondIndex + 1)) input.onProgress?.(update);
      await until(async () => (await readyPreviews(page!)).length === 2, "second rendered page load before terminal result");
      assert.equal(await page.locator(".generation-pages-progress progress").getAttribute("value"), "2");
      assert.equal(requestOpen, true); assert.equal(streamOpen, true);
      checked(scenario, "second page appears separately while generation is still running", { requestOpen, streamOpen, observedText: await visibleContent(page), rendererReadiness: await readyPreviews(page) });
      await capture(page, `${scenario}-02-both-pages`);
      for (const update of progress.slice(secondIndex + 1)) input.onProgress?.(update);
      const last = progress.at(-1)!;
      const terminal: PrototypeGenerationProgress = { steps: last.steps.map(step => ({ ...step, status: "complete" })), sources: last.sources, ...(last.tools ? { tools: last.tools.map(tool => ({ ...tool, status: "complete" })) } : {}), pages: last.pages!.map(candidate => ({ ...candidate, status: "complete" })) };
      outcome.resolve({ document, providerId: provider.id, progress: terminal });
      await page.locator(".prototype-frame.draft .html-app-canvas iframe").waitFor();
      await until(async () => !streamOpen, "completed response stream closes");
      const saved = await workspace.readBack();
      assert.equal(saved.revisions.length, 1);
      assert.deepEqual(saved.revisions[0]!.document, document);
      await until(async () => (await readyPreviews(page!)).length === 1, "saved full App rendered");
      if ((await renderedFrames(page)).length === 0) {
        await page.reload();
        await page.locator(".prototype-frame.draft .html-app-canvas iframe").waitFor();
        await until(async () => (await readyPreviews(page!)).length === 1, "saved full App rendered after reload");
        checked(scenario, "reopened the saved App to attach Chromium nested-frame observation");
      }
      const fullApp = page.frameLocator(".html-app-canvas iframe").frameLocator("#canvas-html-app");
      const activate = page.getByRole("button", { name: `Interact with ${document.name}`, exact: true });
      if (await activate.isVisible()) await activate.click();
      if (!replay) {
        await fullApp.getByRole("heading", { name: "今天，迈出第一步" }).waitFor();
        await trustedClick(page, fullApp.getByRole("link", { name: "设置跑步目标" }));
        await fullApp.getByRole("heading", { name: "让目标更近一步" }).waitFor();
        await trustedClick(page, fullApp.getByRole("button", { name: "保存目标" }));
        await fullApp.getByText("已保存 5 公里目标").waitFor();
        await trustedClick(page, fullApp.getByRole("link", { name: "返回跑步首页" }));
        await fullApp.getByRole("heading", { name: "今天，迈出第一步" }).waitFor();
      } else if (document.name === "晨跑") {
        // The footer target is visible in the captured Canvas and its authored CSS
        // fixes a 58px button 18px above the bottom of this 390x844 source viewport.
        const clickCanvasFooter = async () => {
          const box = await page!.locator(".html-app-canvas > iframe").boundingBox(); assert.ok(box);
          await page!.mouse.click(box.x + box.width / 2, box.y + box.height * (document.defaultViewport.height - 47) / document.defaultViewport.height);
        };
        await clickCanvasFooter();
        await until(async () => (await readyPreviews(page!))[0]?.path === "settings.html", "recorded App opens settings on the actual Canvas");
        await capture(page, `${scenario}-canvas-settings`);
        await clickCanvasFooter();
        await until(async () => (await readyPreviews(page!))[0]?.path === "index.html", "recorded App returns home on the actual Canvas");
        checked(scenario, "recorded App navigates between its real Canvas pages using trusted pointer clicks", { routeRoundTrip: ["index.html", "settings.html", "index.html"] });
        // The same canonical App is also its exported standalone document. A single
        // sandbox avoids Chromium's intermittent missing nested-frame CDP attachment.
        const standalone = await browser.newPage({ viewport: document.defaultViewport });
        await standalone.setContent(renderHtmlPrototypeHtml(document));
        const exportedApp = standalone.frameLocator("#canvas-html-app");
        await exportedApp.locator("[data-home-goal]").waitFor();
        const oldGoal = Number(await exportedApp.locator("[data-home-goal]").innerText());
        await exportedApp.getByRole("link", { name: "前往设置每周跑步目标" }).click();
        await exportedApp.getByRole("heading", { name: "每周目标", exact: true }).waitFor();
        await exportedApp.getByRole("button", { name: "将每周目标增加五公里" }).click();
        assert.equal(await exportedApp.locator("#goal-range").inputValue(), String(oldGoal + 5));
        await capture(standalone, `${scenario}-export-adjusted-goal`);
        await exportedApp.getByRole("button", { name: "保存每周跑步公里目标" }).click();
        await exportedApp.locator("[data-home-goal]").waitFor();
        const savedGoal = Number(await exportedApp.locator("[data-home-goal]").innerText());
        await capture(standalone, `${scenario}-export-saved-goal`);
        checked(scenario, "the recorded live-generated standalone App navigation and goal adjustment work with real pointer clicks", { surface: "exported HTML from the exact saved canonical document", before: oldGoal, adjusted: oldGoal + 5, returnedHome: true });
        if (savedGoal !== oldGoal + 5) {
          generatedAppFindings.push({ name: "The generated App resets the adjusted goal when returning home", expected: oldGoal + 5, actual: savedGoal, source: "The recorded app.js reads window.location.search instead of window.canvasAppLocation.search inside opaque srcdoc. This generated-source issue is separate from progressive delivery; recorded files were not modified." });
          console.log(`GENERATED APP FINDING: adjusted goal ${oldGoal + 5}, returned-home goal ${savedGoal}`);
        }
        await standalone.close();
      }
      checked(scenario, "terminal result becomes the complete saved App", { persistedRevisionCount: saved.revisions.length, sourceFiles: document.files.map(file => file.path), localNavigationAndInteraction: !replay || document.name === "晨跑" });
      await capture(page, `${scenario}-03-complete-app`);
    }
    assert.deepEqual(clientErrors, [], "Product browser must not throw runtime errors");
    checked(scenario, "no uncaught product browser errors");
  } catch (error) {
    if (page) await capture(page, `${scenario}-failed-check`).catch(() => undefined);
    const diagnostics = { scenario, error: error instanceof Error ? error.stack ?? error.message : String(error), clientErrors, consoleErrors, failedRequests,
      requestOpen, streamOpen, url: page?.url(),
      pageState: page ? await page.evaluate(() => ({ readyState: document.readyState, rootHtml: document.getElementById("root")?.innerHTML.slice(0, 12_000), bodyText: document.body.innerText.slice(0, 4_000) })).catch(reason => ({ diagnosticError: String(reason) })) : undefined };
    const path = resolve(output, `${scenario}-failure-diagnostics.json`);
    await writeFile(path, JSON.stringify(diagnostics, null, 2)); artifacts.push(path);
    console.error(`FAILURE DIAGNOSTICS [${scenario}]: ${JSON.stringify(diagnostics, null, 2)}`);
    throw error;
  } finally { await browser?.close(); await vite?.close(); await app?.close(); }
}

async function main() {
  if (replayPath) replay = JSON.parse(await readFile(resolve(replayPath), "utf8")) as typeof replay;
  await mkdir(output, { recursive: true });
  for (const scenario of (replay ? ["success", "failure"] : ["success", "failure", "web"]) as Array<"success" | "failure" | "web">) {
    try { await run(scenario); } catch (error) { const message = error instanceof Error ? error.stack ?? error.message : String(error); failures.push(`${scenario}: ${message}`); console.error(message); }
  }
  await writeFile(resolve(output, "report.json"), JSON.stringify({ scope: replay ? "Recorded provider events replayed through the real product server, NDJSON transport and Vite UI. Not a live Copilot request. Generated-source behavior findings are recorded separately from progressive-delivery acceptance." : "Controlled provider events through the real product server, NDJSON transport and Vite UI. No live Copilot inference or production writes.", assertions, artifacts, failures, generatedAppFindings }, null, 2));
  if (failures.length > 0) process.exitCode = 1;
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
