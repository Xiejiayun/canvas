import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { BROWSER_TEST_MOUNT_TIMEOUT_MS, createIsolatedBrowserViteCache, startWarmBrowserViteServer } from "../test/browser-vite-harness";
import type { SubmissionRecoveryRecord } from "./submission-recovery-store";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");
const now = "2026-11-06T00:00:00.000Z", png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
interface GenerationHarnessWindow extends Window { restoreSubmissionStorage(): void; renderAccess(edit?: boolean, actorId?: string, paused?: boolean): void }
interface SavedRun { request: Record<string, unknown>; generationId: string; prototypeId: string; status: "running" | "failed" | "completed" }
const revision = (prototypeId: string, name: string) => ({ revisionId: `revision-${prototypeId}`, revisionNumber: 1, status: "draft", document: { schemaVersion: 1, kind: "diagram", prototypeId, name, diagramType: "architecture", nodeOrder: ["client"], nodes: { client: { id: "client", type: "service", label: "Client", x: 40, y: 40, width: 160, height: 80 } }, edgeOrder: [], edges: {}, createdAt: now, updatedAt: now } });

it("retains Canvas creation, reads admitted runs and reattaches original questions without another generation", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url)), repository = resolve(root, "../..");
  const output = resolve(repository, "output/submission-recovery/generation-browser"); mkdirSync(output, { recursive: true });
  const cacheRoot = resolve(root, "node_modules/.cache/generation-recovery-tests");
  const { cacheDir, cleanup } = createIsolatedBrowserViteCache(cacheRoot);
  const user = { actorId: "generation-owner", email: "generation@example.invalid", displayName: "Generation recovery", authMethod: "development" };
  const access = { projectId: "project-generation", actor: user, role: "owner", capabilities: { read: true, edit: true, comment: true, manageMembers: true } };
  const context = { id: "context-original", projectId: access.projectId, revisionNumber: 1, projectGoals: [], targetAudiences: [], brandVoice: [], semanticRationale: [], forbiddenPatterns: [], createdBy: user.actorId, createdAt: now, accessibilityPolicy: { minimumContrastRatio: 4.5, requireKeyboardNavigation: true, respectReducedMotion: true, minimumTargetSizePx: 44, requireAltText: true } };
  const canvas = { canvasId: "board-generation", projectId: access.projectId, title: "原画布", intent: "Architecture", prototypeCount: 1, createdAt: now, updatedAt: now };
  const otherCanvas = { ...canvas, canvasId: "board-other", title: "另一画布" };
  const seed = { elementId: "original-element", transform: { x: 42, y: 84 }, width: 600, height: 300, revision: revision("original", "原作品") };
  const fixture = `import React from'react';import{createRoot}from'react-dom/client';import{flushSync}from'react-dom';import{App}from'/src/client/App.tsx';import'/src/client/styles.css';
    const root=createRoot(document.getElementById('root'));window.renderAccess=(edit=true,actorId=${JSON.stringify(user.actorId)},paused=false)=>flushSync(()=>root.render(React.createElement(React.Activity,{mode:paused?"hidden":"visible"},React.createElement(App,{authUser:{...${JSON.stringify(user)},actorId},initialWorkspaceAccess:{...${JSON.stringify(access)},actor:{...${JSON.stringify(user)},actorId},capabilities:{...${JSON.stringify(access.capabilities)},edit}}}))));window.renderAccess();`;
  const requests: Record<string, unknown>[] = [], runs = new Map<string, SavedRun>(), answers: Record<string, unknown>[] = [], failures: string[] = [];
  let failAdmission = true, loseCompletion = true, uploads = 0, resumes = 0;
  let workspaceUnavailable = false, failedWorkspaceReads = 0;
  let mode: "complete" | "stream" | "failed" = "complete", release: (() => void) | undefined, interaction: ((value: unknown) => void) | undefined;
  let holdWorkspace = false, workspaceHeld = false, releaseWorkspace: (() => void) | undefined;
  const placement = (run: SavedRun) => ({ elementId: `element-${run.prototypeId}`, transform: run.request["anchor"], width: 600, height: 300, revision: revision(run.prototypeId, `Result ${run.prototypeId}`) });
  const result = (run: SavedRun) => ({ boardId: canvas.canvasId, boardRevision: 8 + runs.size, contextRevisionId: run.request["contextRevisionId"], drafts: [{ generationId: run.generationId, placement: placement(run), revision: revision(run.prototypeId, `Result ${run.prototypeId}`) }] });
  const runView = (run: SavedRun) => ({ generationId: run.generationId, prototypeId: run.prototypeId, idempotencyKey: run.request["idempotencyKey"], status: run.status, canResume: run.status === "failed", hasCheckpoint: true, intent: run.request["intent"], kind: run.request["kind"], scope: run.request["scope"], anchor: run.request["anchor"], createdAt: now, updatedAt: now, pagePreviews: [], ...(run.status === "failed" ? { failure: { code: "generation_provider_failed", message: "Original unfinished validation must remain visible" } } : {}), progress: { steps: [{ id: "verify", label: "Original generation validation", status: run.status === "completed" ? "complete" : run.status === "failed" ? "failed" : "active" }], sources: [], ...(run.status === "failed" ? { warnings: [{ code: "generation_provider_failed", message: "Original unfinished validation must remain visible" }] } : {}) } });
  const vite = await startWarmBrowserViteServer({ root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
    plugins: [{ name: "generation-recovery-test", resolveId(id) { if (id === "virtual:generation-recovery") return "\0generation-recovery"; }, load(id) { if (id === "\0generation-recovery") return fixture; }, configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        const url = new URL(request.url ?? "/", "http://127.0.0.1"), path = url.pathname;
        if (path === "/test") { response.setHeader("content-type", "text/html"); response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"></head><body><div id="root"></div><script type="module" src="/@id/virtual:generation-recovery"></script></body></html>')); return; }
        if (!path.startsWith("/api/")) return next();
        response.setHeader("content-type", "application/json"); const json = (body: unknown) => response.end(JSON.stringify(body));
        try {
          if (path === "/api/account/model-connection") { json({ connection: { protocol: "openai-responses", baseUrl: "http://127.0.0.1/controlled", model: "fixture", timeoutMs: 180000, hasApiKey: false, version: 1, verifiedAt: now, updatedAt: now } }); return; }
          if (path.endsWith("/context")) { json({ context }); return; }
          if (path.endsWith("/canvases") && request.method === "GET") { json({ canvases: [canvas, otherCanvas] }); return; }
          if (path.endsWith("/workspace")) {
            if (workspaceUnavailable && request.method === "GET" && url.searchParams.get("boardId") === canvas.canvasId) {
              failedWorkspaceReads++;
              response.statusCode = 503;
              json({ rejection: { code: "workspace_unavailable", message: "Controlled original generation read failure" } });
              return;
            }
            const requestedCanvas = url.searchParams.get("boardId") === otherCanvas.canvasId ? otherCanvas : canvas;
            const savedRuns = requestedCanvas === canvas ? [...runs.values()] : [];
            const snapshot = { boardId: requestedCanvas.canvasId, board: { boardRevision: 8 + runs.size, contextRevisionId: context.id }, canvas: requestedCanvas, prototypes: [seed, ...savedRuns.filter(run => run.status === "completed").map(placement)], generations: savedRuns.map(runView) };
            if (holdWorkspace && requestedCanvas === canvas) { holdWorkspace = false; workspaceHeld = true; await new Promise<void>(done => { releaseWorkspace = done; }); }
            json(snapshot); return;
          }
          if (path.startsWith("/api/account/generation-interactions/") && request.method === "POST") {
            let body = ""; for await (const chunk of request) body += chunk.toString(); answers.push(JSON.parse(body) as Record<string, unknown>); response.statusCode = 204; response.end(); return;
          }
          if (path.includes("/generations/") && path.endsWith("/resume") && request.method === "POST") {
            resumes++; const id = path.split("/").at(-2), run = [...runs.values()].find(run => run.generationId === id); assert.ok(run);
            run.status = "completed"; json({ ...result(run), generation: runView(run) }); return;
          }
          if (request.method === "POST" && (path.endsWith("/generations") || path.endsWith("/image-assets/uploads"))) {
            let body = ""; for await (const chunk of request) body += chunk.toString(); const input = JSON.parse(body) as Record<string, unknown>;
            if (path.endsWith("/image-assets/uploads")) {
              uploads++; json({ schemaVersion: 1, artifactId: `image-${uploads}`, revisionId: `image-revision-${uploads}`, revisionNumber: 1, contentUrl: `/api/projects/project-generation/image-assets/image-revision-${uploads}/content`, mediaType: "image/png", width: 1, height: 1, sizeBytes: Buffer.from(png, "base64").length,
                contentHash: `sha256:${"a".repeat(64)}`, recipe: { kind: "image", schemaVersion: 1, sourceBlobId: `sha256:${"a".repeat(64)}`, steps: [] }, provenance: { schemaVersion: 1, source: "upload" }, createdAt: now }); return;
            }
            requests.push(input);
            if (failAdmission) { failAdmission = false; response.statusCode = 503; json({ rejection: { code: "admission_unavailable", message: "Controlled failure before generation admission" } }); return; }
            const id = String(input["idempotencyKey"]), run: SavedRun = { request: input, generationId: `generation-${runs.size + 1}`, prototypeId: `generated-${runs.size + 1}`, status: mode === "stream" ? "running" : mode === "failed" ? "failed" : "completed" }; runs.set(id, run);
            if (mode === "failed") { response.statusCode = 503; json({ rejection: { code: "generation_provider_failed", message: "Original unfinished validation must remain visible" } }); return; }
            if (mode === "stream") {
              response.setHeader("content-type", "application/x-ndjson"); response.write(`${JSON.stringify({ type: "progress", progress: runView(run).progress })}\n`);
              interaction = value => { response.write(`${JSON.stringify({ type: "interaction", interaction: value })}\n`); };
              await new Promise<void>(done => { release = done; }); run.status = "completed";
              response.write(`${JSON.stringify({ type: "progress", progress: runView(run).progress })}\n`); response.end(`${JSON.stringify({ type: "result", statusCode: 201, body: result(run) })}\n`); return;
            }
            if (loseCompletion) {
              loseCompletion = false;
              workspaceUnavailable = true;
              response.statusCode = 201;
              response.end('{"drafts":');
            } else json(result(run));
            return;
          }
          response.statusCode = 404; json({ rejection: { code: "fixture_endpoint_unused", message: "Outside this controlled browser fixture." } });
        } catch (error) { failures.push(String(error)); response.statusCode = 500; json({ rejection: { code: "fixture_error", message: String(error) } }); }
      });
    } }], server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } }, ["virtual:generation-recovery"]);
  const address = vite.httpServer!.address(); assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true, ...(process.env["BROWSER_EXECUTABLE_PATH"] ? { executablePath: process.env["BROWSER_EXECUTABLE_PATH"] } : {}) });
  const browserContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await browserContext.newPage(), errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
  try {
    await page.goto(`http://127.0.0.1:${address.port}/test?canvasId=${canvas.canvasId}&view=canvas`, { waitUntil: "domcontentloaded", timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    const prompt = page.locator('textarea[name="canvas-prompt"]'), send = page.getByRole("button", { name: "Send prompt", exact: true }); await prompt.waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    await page.getByLabel("Generation options", { exact: true }).click(); await page.getByRole("combobox", { name: "Prompt scope", exact: true }).selectOption("generate-here");
    await prompt.fill("@"); await page.getByRole("option").first().click();
    const original = "在原位置附近创建架构图，保留原参考和要求。"; await prompt.fill(original);
    await page.locator('.generation-image-attachments input[type="file"]').setInputFiles({ name: "original.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") }); await page.getByRole("button", { name: "Remove image original.png", exact: true }).waitFor();
    await page.evaluate(() => { const add = IDBObjectStore.prototype.add; (window as unknown as GenerationHarnessWindow).restoreSubmissionStorage = () => { IDBObjectStore.prototype.add = add; }; IDBObjectStore.prototype.add = function () { throw new DOMException("Controlled generation storage full", "QuotaExceededError"); }; });
    await send.click(); await page.getByText("Controlled generation storage full", { exact: true }).waitFor(); expect(requests).toEqual([]); expect(await prompt.inputValue()).toBe(original);
    expect(await page.getByRole("button", { name: "Remove image original.png", exact: true }).isVisible()).toBe(true);
    await page.evaluate(() => { (window as unknown as GenerationHarnessWindow).restoreSubmissionStorage(); });
    await send.click(); await prompt.press("Enter");
    const retained = page.getByRole("article", { name: `保留的提交：${original}`, exact: true }), retry = retained.getByRole("button", { name: "继续原提交", exact: true });
    await expect.poll(async () => await retry.isEnabled()).toBe(true); expect(requests.length).toBe(1); expect(await prompt.inputValue()).toBe("");
    await retained.getByText("Controlled failure before generation admission", { exact: true }).waitFor();
    expect(await page.getByText("Submission unconfirmed", { exact: true }).count()).toBeGreaterThan(0);
    expect(await page.getByText("Generation stopped", { exact: true }).count()).toBe(0);
    expect(await retained.getByRole("img", { name: "original.png", exact: true }).isVisible()).toBe(true);
    const newer = "新的独立草稿，原生成恢复时不可清空。"; await prompt.fill(newer);
    await page.locator('.generation-image-attachments input[type="file"]').setInputFiles({ name: "newer.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") }); await page.getByRole("button", { name: "Remove image newer.png", exact: true }).waitFor();
    await page.screenshot({ path: resolve(output, "01-unconfirmed-original-and-new-draft.png") });
    const otherTab = await browserContext.newPage(); otherTab.on("pageerror", (error: Error) => errors.push(error.message));
    await otherTab.goto(`http://127.0.0.1:${address.port}/test?canvasId=${canvas.canvasId}&view=canvas`);
    const staleCard = otherTab.getByRole("article", { name: `保留的提交：${original}`, exact: true });
    await staleCard.getByRole("button", { name: "继续原提交", exact: true }).waitFor();
    const otherDraft = otherTab.locator('textarea[name="canvas-prompt"]'); await otherDraft.fill("另一个标签页的新草稿");
    await page.bringToFront();
    await retry.click(); await expect.poll(() => requests.length).toBe(2); await expect.poll(async () => await retry.isEnabled()).toBe(true);
    expect(requests[1]).toEqual(requests[0]); expect(runs.size).toBe(1); expect(await prompt.inputValue()).toBe(newer);
    expect(requests[0]).toMatchObject({ intent: original, kind: "architecture", scope: "project", contextRevisionId: "context-original", imageReferences: [{ revisionId: "image-revision-1", name: "original.png", role: "reference" }], artifactReferences: [{ label: "原作品", boardElementId: "original-element", artifactRevisionId: "revision-original" }] });
    await expect.poll(() => failedWorkspaceReads).toBeGreaterThan(0);
    const backgroundReads = failedWorkspaceReads;
    await retry.click(); await retained.getByText("Controlled original generation read failure", { exact: true }).waitFor();
    expect(failedWorkspaceReads).toBeGreaterThan(backgroundReads);
    workspaceUnavailable = false;
    expect(requests.length).toBe(2); expect(await prompt.inputValue()).toBe(newer);
    const previousFailure = staleCard.getByText("Controlled failure before generation admission", { exact: true });
    await previousFailure.waitFor();
    await staleCard.getByRole("button", { name: "放弃此记录", exact: true }).click();
    await otherTab.getByText("这条提交已有新进度，未放弃。请核对更新后的记录。", { exact: true }).waitFor();
    await expect.poll(async () => await previousFailure.count()).toBe(0);
    await staleCard.getByRole("button", { name: "继续原提交", exact: true }).waitFor();
    expect(await otherDraft.inputValue()).toBe("另一个标签页的新草稿");
    expect(requests.length).toBe(2);
    const reader = await browserContext.newPage(); reader.on("pageerror", (error: Error) => errors.push(error.message));
    await reader.goto(page.url());
    const readerCard = reader.getByRole("article", { name: `保留的提交：${original}`, exact: true });
    const readerRetry = readerCard.getByRole("button", { name: "继续原提交", exact: true });
    await readerRetry.waitFor();
    const readFailure = readerCard.getByText("Controlled original generation read failure", { exact: true });
    workspaceUnavailable = true;
    try { await readerRetry.click(); await readFailure.waitFor(); }
    finally { workspaceUnavailable = false; }
    await page.bringToFront();
    context.id = "context-newer";
    await page.reload(); await retry.waitFor(); await prompt.fill(newer); await retry.click();
    await expect.poll(async () => await retained.getByRole("button", { name: "打开原结果", exact: true }).isEnabled()).toBe(true);
    expect(requests.length).toBe(2); expect(await prompt.inputValue()).toBe(newer); expect(await page.getByText("Created an editable Draft.", { exact: true }).count()).toBe(1);
    await page.screenshot({ path: resolve(output, "02-reloaded-original-result.png") });
    await reader.bringToFront();
    await reader.evaluate(() => window.dispatchEvent(new Event("focus")));
    await readerCard.getByRole("button", { name: "打开原结果", exact: true }).waitFor();
    expect(await readFailure.count()).toBe(0);
    await reader.close();
    await staleCard.getByRole("button", { name: "继续原提交", exact: true }).click();
    await staleCard.getByRole("button", { name: "打开原结果", exact: true }).waitFor();
    expect(requests.length).toBe(2); expect(await otherDraft.inputValue()).toBe("另一个标签页的新草稿");
    await otherTab.screenshot({ path: resolve(output, "02b-cross-tab-original-result.png") }); await otherTab.close();
    // The running stream and its question remain the same when Home is opened.
    mode = "stream"; const second = "创建下一张架构图，等待原任务回答。"; await prompt.fill(second); await send.click();
    await expect.poll(() => requests.length).toBe(3); await page.getByRole("button", { name: "Back to sessions", exact: true }).click();
    const homePrompt = page.getByRole("textbox", { name: "Creation prompt", exact: true }); await homePrompt.fill("新的首页草稿");
    interaction!({ id: "original-generation-question", kind: "question", question: "原图面向哪些用户？", choices: ["工程师", "产品经理"], allowFreeform: true });
    await page.locator("button.home-recent-card").filter({ hasText: "原画布" }).click();
    const question = page.getByRole("region", { name: "Question from Canvas", exact: true }); await question.getByText("原图面向哪些用户？", { exact: true }).waitFor();
    expect(requests.length).toBe(3); await page.screenshot({ path: resolve(output, "03-reattached-original-question.png") });
    await question.getByRole("textbox", { name: "Your answer", exact: true }).fill("面向工程师，保留原要求。"); await question.getByRole("button", { name: "Send answer", exact: true }).click();
    await expect.poll(() => answers.length).toBe(1); await prompt.fill(newer); release!();
    const secondCard = page.getByRole("article", { name: `保留的提交：${second}`, exact: true });
    await expect.poll(async () => await secondCard.getByRole("button", { name: "打开原结果", exact: true }).isEnabled()).toBe(true);
    expect(await prompt.inputValue()).toBe(newer); expect(requests.length).toBe(3);
    const discardPromptAndLeave = async () => {
      let confirmation: string | undefined;
      page.once("dialog", async (dialog: import("playwright").Dialog) => {
        confirmation = dialog.message();
        await dialog.accept();
      });
      await page.getByRole("button", { name: "Back to sessions", exact: true }).click();
      expect(confirmation).toMatch(/unsaved Canvas Chat/i);
    };
    await discardPromptAndLeave();
    expect(await homePrompt.inputValue()).toBe("新的首页草稿");
    await page.locator("button.home-recent-card").filter({ hasText: "原画布" }).click(); expect(await question.count()).toBe(0);
    // An admitted failed run is opened with its saved failures. Inference only
    // resumes when the existing explicit Resume generation control is activated.
    mode = "failed"; const third = "创建架构图并保留未完成校验。"; await prompt.fill(third); await send.click();
    const thirdCard = page.getByRole("article", { name: `保留的提交：${third}`, exact: true });
    await expect.poll(async () => await thirdCard.getByRole("button", { name: "继续原提交", exact: true }).isEnabled()).toBe(true);
    await thirdCard.getByRole("button", { name: "继续原提交", exact: true }).click();
    await thirdCard.getByRole("button", { name: "查看原生成", exact: true }).waitFor();
    await page.getByRole("button", { name: "Resume generation", exact: true }).waitFor();
    expect(requests.length).toBe(4); expect(resumes).toBe(0); await page.getByText("Original unfinished validation must remain visible", { exact: true }).first().waitFor();
    await page.screenshot({ path: resolve(output, "04-original-saved-failure.png") });
    await prompt.fill(newer); await page.getByRole("button", { name: "Resume generation", exact: true }).click();
    await expect.poll(() => resumes).toBe(1); await expect.poll(async () => await page.getByRole("button", { name: "Resume generation", exact: true }).count()).toBe(0);
    await thirdCard.getByRole("button", { name: "查看原生成", exact: true }).click(); await thirdCard.getByRole("button", { name: "打开原结果", exact: true }).waitFor();
    expect(requests.length).toBe(4); expect(await prompt.inputValue()).toBe(newer);
    const view = retained.getByRole("button", { name: "打开原结果", exact: true });
    await page.setViewportSize({ width: 390, height: 844 }); await page.keyboard.press("Control+k");
    await view.scrollIntoViewIfNeeded(); await view.focus(); await page.keyboard.press("Enter");
    await expect.poll(async () => await view.isEnabled()).toBe(true); await view.scrollIntoViewIfNeeded();
    const bounds = await view.boundingBox(); assert.ok(bounds);
    expect(bounds.x).toBeGreaterThanOrEqual(0); expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
    expect(bounds.y).toBeGreaterThanOrEqual(0); expect(bounds.y + bounds.height).toBeLessThanOrEqual(844);
    expect(await prompt.isVisible()).toBe(true); expect(await prompt.inputValue()).toBe(newer); expect(requests.length).toBe(4);
    await page.screenshot({ path: resolve(output, "05-narrow-keyboard-recovery.png") }); await page.setViewportSize({ width: 1440, height: 1000 });
    // Change authority while the original result read is in flight. Neither
    // the reply nor a card from another scope may admit a new generation.
    for (const boundary of ["permission", "account", "board"] as const) {
      holdWorkspace = true; workspaceHeld = false; await view.click(); await expect.poll(() => workspaceHeld).toBe(true);
      if (boundary === "board") {
        await page.getByRole("button", { name: "Back to sessions", exact: true }).click();
        await page.locator("button.home-recent-card").filter({ hasText: otherCanvas.title }).click(); await prompt.waitFor();
        await prompt.fill("另一画布的新草稿");
      } else {
        await page.evaluate((boundary: string) => { (window as unknown as GenerationHarnessWindow).renderAccess(boundary !== "permission", boundary === "account" ? "another-owner" : undefined); }, boundary);
      }
      releaseWorkspace!(); releaseWorkspace = undefined;
      if (boundary === "permission") {
        await expect.poll(async () => await view.isDisabled()).toBe(true);
        await retained.getByText("请返回原账户和画布，并确认仍有编辑权限。原生成请求保留在本机。", { exact: true }).waitFor();
        expect(await prompt.inputValue()).toBe(newer);
        await page.evaluate(() => { (window as unknown as GenerationHarnessWindow).renderAccess(); });
      } else if (boundary === "account") {
        await expect.poll(async () => await retained.count()).toBe(0);
        await page.evaluate(() => { (window as unknown as GenerationHarnessWindow).renderAccess(); });
      } else {
        await expect.poll(async () => await retained.count()).toBe(0);
        expect(await prompt.inputValue()).toBe("另一画布的新草稿");
        expect(await page.getByText("Result generated-1", { exact: true }).count()).toBe(0);
        await page.screenshot({ path: resolve(output, "06-other-canvas-after-delayed-result.png") });
        await discardPromptAndLeave();
        await page.locator("button.home-recent-card").filter({ hasText: canvas.title }).click();
      }
      await view.waitFor(); await expect.poll(async () => await view.isEnabled()).toBe(true); expect(requests.length).toBe(4);
    }
    // Permission changes during a real IndexedDB write must withhold the
    // composer acknowledgement while retaining the complete original record.
    await page.getByLabel("Generation options", { exact: true }).click();
    await page.getByRole("combobox", { name: "Prompt scope", exact: true }).selectOption("canvas");
    const revokedDraft = "准备原生成时撤销权限，保留文字图片与引用。"; await prompt.fill("@"); await page.getByRole("option").first().click(); await prompt.fill(revokedDraft);
    await page.locator('.generation-image-attachments input[type="file"]').setInputFiles({ name: "revoked.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
    await page.getByRole("button", { name: "Remove image revoked.png", exact: true }).waitFor();
    await page.evaluate(() => {
      const add = IDBObjectStore.prototype.add;
      IDBObjectStore.prototype.add = function (value, key) {
        IDBObjectStore.prototype.add = add;
        const request = key === undefined ? add.call(this, value) : add.call(this, value, key);
        (window as unknown as GenerationHarnessWindow).renderAccess(false);
        return request;
      };
    });
    await send.click(); await page.getByText("请返回原账户和画布，并确认仍有编辑权限。原生成请求保留在本机。", { exact: true }).first().waitFor();
    const revoked = page.getByRole("article", { name: `保留的提交：${revokedDraft}`, exact: true }); await revoked.waitFor();
    expect(await revoked.getByRole("button", { name: "继续原提交", exact: true }).isDisabled()).toBe(true);
    expect(await revoked.getByRole("status").textContent()).toBe("原请求已保存在本机，尚未发送。");
    expect(await prompt.inputValue()).toBe(revokedDraft); expect(requests.length).toBe(4);
    expect(await page.getByRole("button", { name: "Remove image revoked.png", exact: true }).isVisible()).toBe(true);
    expect(await page.getByRole("button", { name: "Remove 原作品", exact: true }).isVisible()).toBe(true);
    await page.screenshot({ path: resolve(output, "07-permission-changed-during-retention.png") });
    const readRecords = (): Promise<SubmissionRecoveryRecord[]> => page.evaluate(async () => {
      const opening = indexedDB.open("canvas-submission-recovery", 1); const db = await new Promise<IDBDatabase>((done, fail) => { opening.onsuccess = () => done(opening.result); opening.onerror = () => fail(opening.error); });
      const request = db.transaction("submissions").objectStore("submissions").getAll(); const values = await new Promise<Array<{ value: SubmissionRecoveryRecord }>>((done, fail) => { request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error); }); db.close(); return values.map(value => value.value);
    });
    const records = await readRecords();
    expect(records).toHaveLength(4); expect(records.filter(record => record.checkpoint.phase === "completed")).toHaveLength(3);
    expect(records.find(record => record.draft.prompt === revokedDraft)).toMatchObject({ checkpoint: { phase: "prepared" }, draft: { images: [{ base64: png }], artifactReferences: [{ label: "原作品" }] } });
    expect(records[0]!.draft.images[0]!.base64).toBe(png); expect(records[0]!.request.generation).toMatchObject({ currentPrototype: { id: "original-element", artifactRevisionId: "revision-original" }, scope: "generate-here", contextRevisionId: "context-original" });
    await page.reload(); await prompt.waitFor();
    await page.getByLabel("Generation options", { exact: true }).click();
    await page.getByRole("combobox", { name: "Prompt scope", exact: true }).selectOption("canvas");
    const abandoned = "只放弃未确认的原提交，不清除新草稿。";
    mode = "complete"; failAdmission = true;
    await prompt.fill(abandoned); await send.click();
    const abandonedCard = page.getByRole("article", { name: `保留的提交：${abandoned}`, exact: true });
    await abandonedCard.getByText("Controlled failure before generation admission", { exact: true }).waitFor();
    const unconfirmed = page.getByText("Submission unconfirmed", { exact: true });
    await page.locator(".infinite-canvas").getByText("Submission unconfirmed", { exact: true }).waitFor();
    expect(await unconfirmed.count()).toBeGreaterThan(0);
    await prompt.fill(newer);
    await abandonedCard.getByRole("button", { name: "放弃此记录", exact: true }).click();
    await expect.poll(async () => await abandonedCard.count()).toBe(0);
    await expect.poll(() => unconfirmed.count()).toBe(0);
    expect(await page.getByText("Controlled failure before generation admission", { exact: true }).count()).toBe(0);
    expect(await prompt.inputValue()).toBe(newer); expect(requests.length).toBe(5); expect(runs.size).toBe(3);
    expect(await view.count()).toBe(1); expect(await revoked.count()).toBe(1);
    const originalTitle = page.locator(".prototype-chrome strong").filter({ hasText: "原作品" });
    await expect.poll(() => originalTitle.evaluate((title: Element) => {
      const canvas = title.closest(".infinite-canvas")!.getBoundingClientRect(), bounds = title.getBoundingClientRect();
      return bounds.left >= canvas.left && bounds.top >= canvas.top && bounds.right <= canvas.right && bounds.bottom <= canvas.bottom;
    })).toBe(true);
    expect(await page.locator(".react-flow__node.selected").count()).toBe(0);
    await page.screenshot({ path: resolve(output, "08-dismissed-original.png") });
    await page.reload(); await prompt.waitFor(); await prompt.fill(newer);
    await page.route("**/workspace?*", (route: import("playwright").Route) => route.continue());
    const holdOpen = async (card: import("playwright").Locator) => {
      const open = card.getByRole("button", { name: "打开原结果", exact: true });
      holdWorkspace = true; workspaceHeld = false;
      await open.press("Enter"); await expect.poll(() => workspaceHeld).toBe(true);
      await card.getByRole("button", { name: "查看原提交", exact: true }).waitFor();
      const finish = releaseWorkspace!;
      return async () => { finish(); await open.waitFor(); };
    };
    const selectedTitles = () => page.locator(".react-flow__node.selected .prototype-chrome strong").allTextContents();
    await expect.poll(selectedTitles).toEqual(["原作品"]);
    const finishFirst = await holdOpen(retained), finishThird = await holdOpen(thirdCard);
    await finishFirst();
    expect(await selectedTitles()).toEqual(["原作品"]);
    await finishThird();
    await expect.poll(selectedTitles).toEqual(["Result generated-3"]);
    await expect.poll(() => page.locator(".react-flow__node.selected").evaluate((node: Element) => {
      const area = node.closest(".infinite-canvas")!.getBoundingClientRect(), bounds = node.getBoundingClientRect();
      return Math.abs(bounds.left + bounds.width / 2 - area.left - area.width / 2);
    })).toBeLessThan(1);
    const selectedWidth = () => page.locator(".react-flow__node.selected").evaluate((node: Element) => node.getBoundingClientRect().width);
    const firstWidth = await selectedWidth();
    const finishAgain = await holdOpen(thirdCard);
    await finishAgain();
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    expect(await selectedWidth()).toBeCloseTo(firstWidth, 0);
    await page.screenshot({ path: resolve(output, "09-focused-original.png") });
    const finishSecond = await holdOpen(secondCard);
    await page.locator(".infinite-canvas .react-flow__pane").click({ position: { x: 80, y: 105 } });
    await expect.poll(selectedTitles).toEqual([]);
    await finishSecond();
    expect(await selectedTitles()).toEqual([]);
    expect(await prompt.inputValue()).toBe(newer); expect(requests.length).toBe(5); expect(runs.size).toBe(3); expect(resumes).toBe(1);
    const pause = async (paused: boolean) => {
      await page.evaluate((paused: boolean) => (window as unknown as GenerationHarnessWindow).renderAccess(true, undefined, paused), paused);
      await prompt.waitFor({ state: paused ? "hidden" : "visible" });
    };
    // Hold the actual HTTP reply until Activity has disconnected the App's
    // effects. Read IndexedDB before restoring access to order the race.
    for (const outcome of ["failed", "complete"] as const) {
      const text = `断线期间收到生成回执 ${outcome}`;
      const count = requests.length;
      mode = outcome;
      let deliver!: () => void;
      const held = new Promise<void>(resolve => { deliver = resolve; });
      await page.route((url: URL) => url.pathname.endsWith("/generations"), async (route: import("playwright").Route) => {
        const response = await route.fetch();
        await held;
        await route.fulfill({ response });
      }, { times: 1 });
      try {
        await prompt.fill(text); await send.click();
        await expect.poll(() => requests.length).toBe(count + 1);
        await prompt.fill(newer);
        expect(await send.isDisabled()).toBe(true);
        await page.locator(".infinite-canvas .react-flow__pane").click({ position: { x: 80, y: 105 } });
        await expect.poll(selectedTitles).toEqual([]);
        await pause(true);
      } finally { deliver(); }
      await expect.poll(async () => (await readRecords()).find(record => record.draft.prompt === text)?.checkpoint.phase)
        .toBe(outcome === "complete" ? "completed" : "unconfirmed");
      await pause(false);
      await expect.poll(() => send.isEnabled()).toBe(true);
      expect(await prompt.inputValue()).toBe(newer);
      const card = page.getByRole("article", { name: `保留的提交：${text}`, exact: true });
      const action = card.getByRole("button", { name: outcome === "complete" ? "打开原结果" : "继续原提交", exact: true });
      await action.waitFor();
      expect(await action.isEnabled()).toBe(true);
      expect(await card.getByRole("button", { name: "放弃此记录", exact: true }).isEnabled()).toBe(true);
      await expect.poll(selectedTitles).toEqual([]);
      if (outcome === "complete") {
        const saved = runs.get(String(requests[count]!["idempotencyKey"]));
        assert.ok(saved);
        const title = `Result ${saved.prototypeId}`;
        await page.locator(".prototype-chrome strong").filter({ hasText: title }).waitFor();
        await action.click();
        await expect.poll(selectedTitles).toEqual([title]);
      } else {
        await card.getByText("Original unfinished validation must remain visible", { exact: true }).waitFor();
        await action.click();
        await card.getByRole("button", { name: "查看原生成", exact: true }).waitFor();
      }
      expect(requests.length).toBe(count + 1);
      expect(resumes).toBe(1);
      expect(await prompt.inputValue()).toBe(newer);
    }
    // Disconnect on receipt of a specific stream event, before the product's
    // interaction handler runs. Restore the parser before rendering the pause.
    mode = "stream";
    const waiting = "生成过程中等待我确认原提问。", beforeQuestion = requests.length;
    await prompt.fill(waiting); await send.click();
    await expect.poll(() => requests.length).toBe(beforeQuestion + 1);
    await prompt.fill(newer);
    await page.evaluate(() => {
      const parse = JSON.parse;
      JSON.parse = (text, reviver) => {
        const event: unknown = parse(text, reviver);
        if (text.includes('"paused-question"')) {
          JSON.parse = parse;
          (window as unknown as GenerationHarnessWindow).renderAccess(true, undefined, true);
        }
        return event;
      };
    });
    interaction!({ id: "paused-question", kind: "question", question: "这张图应包含哪些角色？", allowFreeform: true });
    await prompt.waitFor({ state: "hidden" });
    await pause(false);
    await expect.poll(() => question.count()).toBe(1);
    const answer = question.getByRole("textbox", { name: "Your answer", exact: true });
    await answer.fill("产品经理");
    await pause(true); await pause(false);
    expect(await question.count()).toBe(1);
    expect(await answer.inputValue()).toBe("产品经理");
    expect(answers).toHaveLength(1);
    await question.getByRole("button", { name: "Send answer", exact: true }).click();
    await expect.poll(() => answers.length).toBe(2);
    expect(answers[1]).toEqual({ kind: "answer", answer: "产品经理", wasFreeform: true });
    release!();
    await page.getByRole("article", { name: `保留的提交：${waiting}`, exact: true }).getByRole("button", { name: "打开原结果", exact: true }).waitFor();
    expect(await prompt.inputValue()).toBe(newer);
    expect(await send.isEnabled()).toBe(true);
    expect(requests.length).toBe(beforeQuestion + 1);
    expect(errors).toEqual([]); expect(failures).toEqual([]);
    writeFileSync(resolve(output, "result.json"), JSON.stringify({ status: "passed", scope: "Actual App, real Chromium/IndexedDB and controlled HTTP; not server/database proof", requests, uploads, resumes, answers, records, errors, failures }, null, 2));
  } catch (error) { await page.screenshot({ path: resolve(output, "failure.png") }); writeFileSync(resolve(output, "failure-dom.txt"), await page.locator("body").innerText()); throw error; }
  finally { release?.(); releaseWorkspace?.(); await browser.close(); await vite.close(); cleanup(); }
}, 120_000);
