import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { BROWSER_TEST_MOUNT_TIMEOUT_MS, createIsolatedBrowserViteCache, startWarmBrowserViteServer } from "../test/browser-vite-harness";
import type { SubmissionRecoveryRecord } from "./submission-recovery-store";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");
const now = "2026-11-06T00:00:00.000Z";
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
interface HomeHarnessWindow extends Window { signOuts: number; renderAccount(actor?: string, edit?: boolean, paused?: boolean): void }

it("retains Home requests across receipt loss, reload and later navigation without replacing a newer brief", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const output = resolve(root, "../../output/submission-recovery/home-browser-reattach");
  mkdirSync(output, { recursive: true });
  const cacheRoot = resolve(root, "node_modules/.cache/home-recovery-tests");
  const { cacheDir, cleanup } = createIsolatedBrowserViteCache(cacheRoot);
  const context = { id: "context-original", projectId: "project-home", revisionNumber: 1, projectGoals: [], targetAudiences: [], brandVoice: [], semanticRationale: [], forbiddenPatterns: [], createdBy: "home-owner", createdAt: now,
    accessibilityPolicy: { minimumContrastRatio: 4.5, requireKeyboardNavigation: true, respectReducedMotion: true, minimumTargetSizePx: 44, requireAltText: true } };
  const user = { actorId: "home-owner", email: "home@example.invalid", displayName: "Home recovery", authMethod: "development" };
  const access = { projectId: context.projectId, actor: user, role: "owner", capabilities: { read: true, edit: true, comment: true, manageMembers: true } };
  const fixture = `import React from'react';import{createRoot}from'react-dom/client';import{flushSync}from'react-dom';import{App}from'/src/client/App.tsx';import'/src/client/styles.css';
    const root=createRoot(document.getElementById('root'));window.signOuts=0;window.renderAccount=(actor=${JSON.stringify(user.actorId)},edit=true,paused=false)=>flushSync(()=>root.render(React.createElement(React.Activity,{mode:paused?"hidden":"visible"},React.createElement(App,{onSignOut:async()=>{window.signOuts++},authUser:{...${JSON.stringify(user)},actorId:actor},initialWorkspaceAccess:{...${JSON.stringify(access)},actor:{...${JSON.stringify(user)},actorId:actor},capabilities:{...${JSON.stringify(access.capabilities)},edit}}}))));window.renderAccount();`;
  const creations: Array<Record<string, unknown>> = [], generations: Array<Record<string, unknown>> = [];
  const canvases = new Map<string, Record<string, unknown>>();
  const savedDiagrams = new Map<string, Record<string, unknown>>();
  let lostCanvasReceipts = 2, contextReads = 0, uploads = 0;
  let releaseGeneration: (() => void) | undefined;
  let generationResponse: "fail" | "complete" = "fail";
  let streamGeneration = false;
  let holdContext = false, contextHeld = false, releaseContext: (() => void) | undefined;
  let emitInteraction: ((interaction: Record<string, unknown>) => void) | undefined;
  const answers: Array<{ id: string; body: Record<string, unknown> }> = [];
  const failures: string[] = [];
  const vite = await startWarmBrowserViteServer({ root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
    plugins: [{ name: "home-recovery-test", resolveId(id) { if (id === "virtual:home-recovery-test") return "\0home-recovery-test"; }, load(id) { if (id === "\0home-recovery-test") return fixture; }, configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        const url = new URL(request.url ?? "/", "http://127.0.0.1"), path = url.pathname;
        if (path === "/test") { response.setHeader("content-type", "text/html"); response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"></head><body><div id="root"></div><script type="module" src="/@id/virtual:home-recovery-test"></script></body></html>')); return; }
        if (!path.startsWith("/api/")) return next();
        response.setHeader("content-type", "application/json");
        const json = (body: unknown) => response.end(JSON.stringify(body));
        try {
          if (path === "/api/account/model-connection") { json({ connection: { protocol: "openai-responses", baseUrl: "http://127.0.0.1/controlled-fixture", model: "fixture", timeoutMs: 180000, hasApiKey: false, version: 1, verifiedAt: now, updatedAt: now } }); return; }
          if (path.endsWith("/context")) { contextReads++; if (holdContext) { holdContext = false; contextHeld = true; await new Promise<void>(done => { releaseContext = done; }); } json({ context }); return; }
          if (path.endsWith("/canvases") && request.method === "GET") { json({ canvases: [...canvases.values()] }); return; }
          if (path.endsWith("/workspace")) {
            const id = url.searchParams.get("boardId") ?? "board-home";
            json({ boardId: id, board: { boardRevision: 1, contextRevisionId: context.id }, prototypes: [], ...savedDiagrams.get(id), ...(canvases.has(id) ? { canvas: canvases.get(id) } : {}) }); return;
          }
          if (path.startsWith("/api/account/generation-interactions/") && request.method === "POST") {
            let source = ""; for await (const chunk of request) source += chunk.toString();
            answers.push({ id: path.split("/").at(-1)!, body: JSON.parse(source) as Record<string, unknown> });
            response.statusCode = 204; response.end(); return;
          }
          if (request.method === "POST" && (path.endsWith("/canvases") || path.endsWith("/generations") || path.endsWith("/image-assets/uploads"))) {
            let source = ""; for await (const chunk of request) source += chunk.toString();
            const body = JSON.parse(source) as Record<string, unknown>;
            if (path.endsWith("/image-assets/uploads")) {
              uploads++; response.statusCode = 201;
              json({ schemaVersion: 1, artifactId: "image-reference", revisionId: "uploaded-reference", revisionNumber: 1,
                contentUrl: "/api/projects/project-home/image-assets/uploaded-reference/content", mediaType: "image/png", width: 1, height: 1, sizeBytes: Buffer.from(png, "base64").length,
                contentHash: `sha256:${"a".repeat(64)}`, recipe: { kind: "image", schemaVersion: 1, sourceBlobId: `sha256:${"a".repeat(64)}`, steps: [] }, provenance: { schemaVersion: 1, source: "upload" }, createdAt: now }); return;
            }
            if (path.endsWith("/canvases")) {
              creations.push(body);
              const id = String(body["canvasId"]), previous = canvases.get(id);
              const canvas = previous ?? { ...body, projectId: context.projectId, prototypeCount: 0, createdAt: now, updatedAt: now };
              canvases.set(id, canvas); response.statusCode = 201;
              if (lostCanvasReceipts-- > 0) response.end('{"canvas":'); else json({ canvas });
              return;
            }
            generations.push(body);
            const streaming = streamGeneration;
            if (streaming) {
              response.setHeader("content-type", "application/x-ndjson");
              response.write(`${JSON.stringify({ type: "progress", progress: { steps: [{ id: "plan", label: "Retained original planning", status: "active" }], sources: [] } })}\n`);
              emitInteraction = interaction => { response.write(`${JSON.stringify({ type: "interaction", interaction })}\n`); };
            }
            await new Promise<void>(done => { releaseGeneration = done; });
            if (generationResponse === "fail") { response.statusCode = 503; json({ rejection: { code: "controlled_unavailable", message: "生成服务暂时不可用，原提交仍保留。" } }); return; }
            const id = `diagram-${generations.length}`;
            // Explicit protocol fixture: this verifies App recovery, not model quality or server idempotency.
            const result = { boardId: url.searchParams.get("boardId"), boardRevision: 2, contextRevisionId: body["contextRevisionId"], drafts: [{ generationId: `generation-${id}`,
              placement: { elementId: `placement-${id}`, transform: body["anchor"], width: 600, height: 300 },
              revision: { revisionId: `revision-${id}`, revisionNumber: 1, status: "draft", document: { schemaVersion: 1, kind: "diagram", prototypeId: id, name: "Recovered architecture", diagramType: "architecture",
                nodeOrder: ["client", "service"], nodes: { client: { id: "client", type: "service", label: "Client", x: 40, y: 40, width: 160, height: 80 }, service: { id: "service", type: "service", label: "Service", x: 260, y: 40, width: 160, height: 80 } },
                edgeOrder: ["request"], edges: { request: { id: "request", sourceNodeId: "client", targetNodeId: "service", kind: "dependency" } }, createdAt: now, updatedAt: now } },
            }] };
            const draft = result.drafts[0]!;
            savedDiagrams.set(result.boardId!, {
              board: { boardRevision: result.boardRevision, contextRevisionId: result.contextRevisionId },
              prototypes: [{ ...draft.placement, revision: draft.revision }],
              generations: [{ generationId: draft.generationId, idempotencyKey: body["idempotencyKey"], prototypeId: id, kind: "diagram", status: "completed", intent: body["intent"], createdAt: now, updatedAt: now }],
            });
            if (streaming) {
              response.write(`${JSON.stringify({ type: "progress", progress: { steps: [{ id: "plan", label: "Retained original planning", status: "complete" }], sources: [] } })}\n`);
              response.end(`${JSON.stringify({ type: "result", statusCode: 201, body: result })}\n`);
            } else json(result);
            return;
          }
          response.statusCode = 404; json({ rejection: { code: "fixture_endpoint_unused", message: "Outside this controlled browser test." } });
        } catch (error) { failures.push(String(error)); response.statusCode = 500; json({ rejection: { code: "fixture_error", message: String(error) } }); }
      });
    } }], server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } }, ["virtual:home-recovery-test"]);
  const address = vite.httpServer!.address(); assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true, ...(process.env["BROWSER_EXECUTABLE_PATH"] ? { executablePath: process.env["BROWSER_EXECUTABLE_PATH"] } : {}) });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  try {
    const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${address.port}/test`, { waitUntil: "domcontentloaded", timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    const prompt = page.getByRole("textbox", { name: "Creation prompt", exact: true }), create = page.getByRole("button", { name: "Create session", exact: true });
    await prompt.waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    const recovery = page.getByRole("region", { name: "保留的提交", exact: true });
    const warnsOnUnload = () => page.evaluate(() => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    });
    const menu = page.getByRole("button", { name: "展开导航菜单", exact: true });
    const fresh = page.getByRole("button", { name: "新建画布", exact: true });
    const choose = async (action: "new" | "sign-out", discard: boolean) => {
      if (!await fresh.isVisible()) await menu.click();
      const messages: string[] = [];
      const confirm = async (dialog: import("playwright").Dialog) => {
        messages.push(dialog.message());
        if (discard) await dialog.accept();
        else await dialog.dismiss();
      };
      page.on("dialog", confirm);
      try {
        const button = action === "new" ? fresh : page.getByRole("button", { name: "Sign out", exact: true });
        await button.press("Enter");
      } finally { page.off("dialog", confirm); }
      return messages;
    };
    expect(await warnsOnUnload()).toBe(false);
    const setEdit = (allowed: boolean) => page.evaluate((edit: boolean) => (window as unknown as HomeHarnessWindow).renderAccount(undefined, edit), allowed);
    const readOnly = page.getByRole("status").filter({ hasText: "没有编辑权限" });
    await setEdit(false);
    expect(await readOnly.isVisible()).toBe(true);
    expect(await prompt.isVisible()).toBe(false);
    expect(await create.isVisible()).toBe(false);
    const search = page.getByRole("searchbox", { name: "Search sessions" });
    await search.fill("查找画布");
    expect(await page.getByRole("button", { name: "开始一个想法" }).count()).toBe(0);
    await search.press("Escape");
    await setEdit(true);
    await prompt.fill("保留我的首页草稿");
    await expect.poll(warnsOnUnload).toBe(true);
    await setEdit(false);
    expect(await prompt.isEditable()).toBe(false);
    expect(await prompt.isEnabled()).toBe(true);
    expect(await readOnly.isVisible()).toBe(true);
    expect(await create.isDisabled()).toBe(true);
    expect(await page.getByRole("button", { name: "Attach image" }).isDisabled()).toBe(true);
    expect(await page.locator('.generation-image-actions input[type="file"]').isDisabled()).toBe(true);
    expect(await page.getByRole("combobox", { name: "Output type" }).isDisabled()).toBe(true);
    expect(await page.getByRole("group", { name: "创作灵感" }).count()).toBe(0);
    await prompt.press("Control+Enter");
    await prompt.press("Meta+Enter");
    await prompt.evaluate((field: HTMLTextAreaElement) => field.form!.requestSubmit());
    await menu.click();
    expect(await fresh.isDisabled()).toBe(true);
    await page.keyboard.press("Escape");
    expect(await page.getByRole("alert").allTextContents()).toEqual([]);
    expect(await recovery.count()).toBe(0);
    expect(await warnsOnUnload()).toBe(true);
    expect(await prompt.inputValue()).toBe("保留我的首页草稿");
    expect(creations).toEqual([]); expect(generations).toEqual([]); expect(uploads).toBe(0);
    await setEdit(true);
    expect(await readOnly.count()).toBe(0);
    expect(await prompt.isEditable()).toBe(true);
    expect(await create.isEnabled()).toBe(true);
    expect(await choose("new", false)).toEqual([expect.stringContaining("首页")]);
    expect(await prompt.inputValue()).toBe("保留我的首页草稿");
    expect(await choose("sign-out", false)).toEqual([expect.stringContaining("首页")]);
    expect(await page.evaluate(() => (window as unknown as HomeHarnessWindow).signOuts)).toBe(0);
    expect(await prompt.inputValue()).toBe("保留我的首页草稿");
    expect(await choose("new", true)).toHaveLength(1);
    await expect.poll(() => prompt.inputValue()).toBe("");
    await expect.poll(warnsOnUnload).toBe(false);
    expect(await choose("new", false)).toEqual([]);
    expect(creations).toEqual([]);
    const brief = "创建架构图，保留原需求与参考图片。";
    let releaseUpload!: () => void;
    const uploading = new Promise<void>(resolve => { releaseUpload = resolve; });
    await page.route("**/image-assets/uploads", async (route: import("playwright").Route) => {
      await uploading;
      await route.continue();
    }, { times: 1 });
    try {
      await page.locator('.generation-image-actions input[type="file"]').setInputFiles({ name: "reference.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
      await page.getByRole("button", { name: "Preparing image", exact: true }).waitFor();
      await expect.poll(warnsOnUnload).toBe(true);
      await menu.click();
      expect(await fresh.isDisabled()).toBe(true);
      expect(await choose("sign-out", false)).toHaveLength(1);
      expect(await page.evaluate(() => (window as unknown as HomeHarnessWindow).signOuts)).toBe(0);
    } finally { releaseUpload(); }
    await page.getByRole("button", { name: "Remove image reference.png", exact: true }).waitFor();
    await expect.poll(warnsOnUnload).toBe(true);
    expect(await choose("new", false)).toHaveLength(1);
    expect(await page.getByRole("button", { name: "Remove image reference.png", exact: true }).isVisible()).toBe(true);
    await prompt.fill(brief);
    for (let attempt = 1; attempt <= 2; attempt++) {
      await create.click();
      await expect.poll(() => creations.length).toBe(attempt);
      await expect.poll(async () => await recovery.getByRole("button", { name: "继续原提交", exact: true }).isEnabled()).toBe(true);
      expect(await prompt.inputValue()).toBe(brief);
      // This exact draft now has a recoverable record, including the image.
      await expect.poll(warnsOnUnload).toBe(false);
      expect(await recovery.getByRole("img", { name: "reference.png", exact: true }).isVisible()).toBe(true);
    }
    expect(canvases.size).toBe(1); expect(creations[1]).toEqual(creations[0]); expect(generations).toEqual([]); expect(uploads).toBe(1);
    const originalContextReads = contextReads;
    context.id = "context-newer";
    await page.reload({ waitUntil: "domcontentloaded" });
    await recovery.getByText(brief, { exact: true }).waitFor();
    await setEdit(false);
    const emptyPreview = page.locator("button.home-recent-card .recent-card-preview");
    await expect.poll(() => emptyPreview.innerText()).toBe("尚未生成 · 打开查看");
    expect(await recovery.getByRole("button", { name: "继续原提交", exact: true }).isDisabled()).toBe(true);
    await setEdit(true);
    expect(await emptyPreview.innerText()).toBe("尚未生成 · 继续创作");
    const newerBrief = "新的需求草稿，不能被原任务的结果覆盖。";
    await prompt.fill(newerBrief);
    await recovery.getByRole("button", { name: "继续原提交", exact: true }).click();
    await expect.poll(() => generations.length).toBe(1);
    expect(creations[2]).toEqual(creations[0]); expect(generations[0]).toMatchObject({ intent: brief, contextRevisionId: "context-original", imageReferences: [{ revisionId: "uploaded-reference", name: "reference.png", role: "reference" }] });
    expect(contextReads).toBe(originalContextReads); expect(uploads).toBe(1);
    await expect.poll(async () => await recovery.count()).toBe(0);
    expect(await page.locator(".sync-badge").count()).toBe(0);
    await page.getByRole("button", { name: "Back to sessions", exact: true }).click();
    expect(await prompt.inputValue()).toBe(newerBrief);
    await page.screenshot({ path: resolve(output, "new-draft-while-original-runs.png") });
    releaseGeneration!();
    await expect.poll(async () => await recovery.getByRole("button", { name: "继续原提交", exact: true }).isEnabled()).toBe(true);
    expect(await prompt.inputValue()).toBe(newerBrief); expect(await page.getByRole("button", { name: "Back to sessions", exact: true }).count()).toBe(0);
    generationResponse = "complete";
    await recovery.getByRole("button", { name: "继续原提交", exact: true }).click();
    await expect.poll(() => generations.length).toBe(2);
    expect(generations[1]).toEqual(generations[0]); expect(creations.length).toBe(3);
    await page.getByRole("button", { name: "Back to sessions", exact: true }).click();
    releaseGeneration!();
    await expect.poll(async () => await recovery.count()).toBe(0);
    expect(await prompt.inputValue()).toBe(newerBrief); expect(await create.isEnabled()).toBe(true);
    await expect.poll(warnsOnUnload).toBe(true);
    await page.screenshot({ path: resolve(output, "new-draft-after-original-completes.png") });
    await page.locator('.generation-image-actions input[type="file"]').setInputFiles({ name: "new-reference.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
    await page.getByRole("button", { name: "Remove image new-reference.png", exact: true }).waitFor();
    await page.evaluate(() => {
      const original = IDBObjectStore.prototype.add;
      (window as Window & { restoreSubmissionStorage?: () => void }).restoreSubmissionStorage = () => { IDBObjectStore.prototype.add = original; };
      IDBObjectStore.prototype.add = function () { throw new DOMException("Controlled submission storage-full fault", "QuotaExceededError"); };
    });
    await create.click();
    await page.getByText("Controlled submission storage-full fault", { exact: true }).waitFor();
    expect(await warnsOnUnload()).toBe(true);
    expect(creations.length).toBe(3); expect(generations.length).toBe(2);
    expect(await prompt.inputValue()).toBe(newerBrief);
    expect(await page.getByRole("button", { name: "Remove image new-reference.png", exact: true }).isVisible()).toBe(true);
    await page.screenshot({ path: resolve(output, "storage-full-preserves-input.png") });
    await page.evaluate(() => { (window as Window & { restoreSubmissionStorage?: () => void }).restoreSubmissionStorage!(); });
    lostCanvasReceipts = 1;
    await create.click();
    await expect.poll(() => creations.length).toBe(4);
    await expect.poll(async () => await recovery.getByRole("button", { name: "继续原提交", exact: true }).isEnabled()).toBe(true);
    expect(creations[3]).not.toEqual(creations[0]);
    await page.evaluate(() => { (window as unknown as Window & { renderAccount(actor: string): void }).renderAccount("another-owner"); });
    await prompt.waitFor();
    await expect.poll(async () => await recovery.count()).toBe(0);
    expect(await prompt.inputValue()).toBe(""); expect(creations.length).toBe(4);
    await page.evaluate(() => { (window as unknown as Window & { renderAccount(actor: string): void }).renderAccount("home-owner"); });
    await recovery.getByText(newerBrief, { exact: true }).waitFor();
    expect(await recovery.getByRole("img", { name: "new-reference.png", exact: true }).isVisible()).toBe(true);
    expect(creations.length).toBe(4); expect(generations.length).toBe(2);
    // A background stream can ask for input after Home is already visible.
    // Both the recovery card and the saved-canvas card must attach to that same
    // stream, including progress, questions and the eventual result.
    streamGeneration = true;
    const nextBrief = "下一份草稿，与等待回答的原任务无关。";
    await prompt.fill(nextBrief);
    await recovery.getByRole("button", { name: "继续原提交", exact: true }).click();
    await expect.poll(() => generations.length).toBe(3);
    await page.getByRole("button", { name: "Back to sessions", exact: true }).click();
    expect(await prompt.inputValue()).toBe(nextBrief);
    emitInteraction!({ id: "retained-question", kind: "question", question: "原方案服务哪些用户？", choices: ["研发团队", "产品团队"], allowFreeform: true });
    await recovery.getByText("原提交正在等待你的回答，请打开后继续。", { exact: true }).waitFor();
    expect(await prompt.isVisible()).toBe(true);
    await page.screenshot({ path: resolve(output, "background-question-at-home.png") });
    await recovery.getByRole("button", { name: "查看原提交", exact: true }).click();
    const question = page.getByRole("region", { name: "Question from Canvas", exact: true });
    await question.getByText("原方案服务哪些用户？", { exact: true }).waitFor();
    await page.getByText("Retained original planning", { exact: true }).first().waitFor();
    expect(generations.length).toBe(3); expect(creations.length).toBe(5);
    await page.screenshot({ path: resolve(output, "reattached-question-and-progress.png") });
    await question.getByRole("textbox", { name: "Your answer", exact: true }).fill("供研发团队评审，保留原参考图。");
    await question.getByRole("button", { name: "Send answer", exact: true }).click();
    await expect.poll(async () => await question.count()).toBe(0);
    expect(answers).toEqual([{ id: "retained-question", body: { kind: "answer", answer: "供研发团队评审，保留原参考图。", wasFreeform: true } }]);
    await page.getByRole("button", { name: "Back to sessions", exact: true }).click();
    await page.locator("button.home-recent-card").filter({ hasText: newerBrief }).click();
    await page.getByRole("button", { name: "Back to sessions", exact: true }).waitFor();
    expect(await question.count()).toBe(0); expect(generations.length).toBe(3); expect(creations.length).toBe(5);
    await page.getByRole("button", { name: "Back to sessions", exact: true }).click();
    emitInteraction!({ id: "retained-permission", kind: "permission", toolName: "controlled-research", description: "原任务需要一次研究权限。" });
    await recovery.getByText("原提交正在等待你的回答，请打开后继续。", { exact: true }).waitFor();
    await page.locator("button.home-recent-card").filter({ hasText: newerBrief }).click();
    const permission = page.getByRole("region", { name: "Tool permission request", exact: true });
    await permission.getByText("原任务需要一次研究权限。", { exact: true }).waitFor();
    await permission.getByRole("button", { name: "Reject", exact: true }).click();
    await expect.poll(async () => await permission.count()).toBe(0);
    expect(answers[1]).toEqual({ id: "retained-permission", body: { kind: "permission", approved: false } });
    releaseGeneration!();
    await page.getByText("Created a durable diagram Draft.", { exact: true }).waitFor();
    await expect.poll(async () => await recovery.count()).toBe(0);
    await page.screenshot({ path: resolve(output, "reattached-result.png") });
    await page.getByRole("button", { name: "Back to sessions", exact: true }).click();
    expect(await prompt.inputValue()).toBe(nextBrief);
    expect(creations.length).toBe(5); expect(generations.length).toBe(3); expect(uploads).toBe(2);
    // Delay makeRequest's real context lookup, then change account/permission.
    // The original captured input remains recoverable, with no creation POST.
    const preparedPrompts: string[] = [];
    for (const boundary of ["permission", "account", "storage-permission"] as const) {
      const original = `准备首页请求期间改变${boundary}，保留原文与图片。`; preparedPrompts.push(original);
      await prompt.fill(original);
      await page.locator('.generation-image-actions input[type="file"]').setInputFiles({ name: `${boundary}.png`, mimeType: "image/png", buffer: Buffer.from(png, "base64") });
      await page.getByRole("button", { name: `Remove image ${boundary}.png`, exact: true }).waitFor();
      if (boundary === "storage-permission") {
        await page.evaluate(() => {
          const add = IDBObjectStore.prototype.add;
          IDBObjectStore.prototype.add = function (value, key) {
            IDBObjectStore.prototype.add = add; const request = key === undefined ? add.call(this, value) : add.call(this, value, key);
            (window as unknown as HomeHarnessWindow).renderAccount(undefined, false); return request;
          };
        });
        await create.click();
      } else {
        holdContext = true; contextHeld = false; await create.click(); await expect.poll(() => contextHeld).toBe(true);
        await page.evaluate((boundary: string) => { (window as unknown as HomeHarnessWindow).renderAccount(boundary === "account" ? "another-owner" : undefined, boundary !== "permission"); }, boundary);
        if (boundary === "account") await prompt.fill("另一账户自己的新输入");
        releaseContext!(); releaseContext = undefined;
      }
      if (boundary === "account") {
        await expect.poll(async () => await create.isEnabled()).toBe(true);
        expect(await prompt.inputValue()).toBe("另一账户自己的新输入"); expect(await recovery.count()).toBe(0);
        await page.evaluate(() => { (window as unknown as HomeHarnessWindow).renderAccount(); });
      }
      const card = page.getByRole("article", { name: `保留的提交：${original}`, exact: true }); await card.waitFor();
      if (boundary !== "account") {
        await expect.poll(async () => await card.getByRole("button", { name: "继续原提交", exact: true }).isDisabled()).toBe(true);
        expect(await prompt.inputValue()).toBe(original);
        expect(await page.getByRole("button", { name: `Remove image ${boundary}.png`, exact: true }).isVisible()).toBe(true);
        expect(await page.getByRole("button", { name: `Remove image ${boundary}.png`, exact: true }).isDisabled()).toBe(true);
        expect(await readOnly.isVisible()).toBe(true);
        expect(await create.isDisabled()).toBe(true);
        await setEdit(true);
        expect(await readOnly.count()).toBe(0);
        expect(await page.locator(".home-composer").getByRole("alert").allTextContents()).toEqual([]);
        expect(await prompt.inputValue()).toBe(original);
      }
      expect(creations.length).toBe(5); expect(generations.length).toBe(3);
      for (const button of await page.getByRole("button", { name: /^Remove image / }).all()) await button.click();
    }
    await page.screenshot({ path: resolve(output, "preparation-authority-preserves-originals.png") });
    // A future-version/damaged record stays byte-for-byte intact. Ordinary
    // creation blocks; only the explicit separate-create control can proceed.
    const rawOriginal = await page.evaluate(async (prompt: string) => {
      const open = indexedDB.open("canvas-submission-recovery", 1);
      const db = await new Promise<IDBDatabase>((done, fail) => { open.onsuccess = () => done(open.result); open.onerror = () => fail(open.error); });
      let raw: { key: string; value: SubmissionRecoveryRecord } | undefined;
      await new Promise<void>((done, fail) => {
        const tx = db.transaction("submissions", "readwrite"), store = tx.objectStore("submissions"), read = store.getAll();
        read.onsuccess = () => { raw = read.result.find((row: { value: SubmissionRecoveryRecord }) => row.value.draft.prompt === prompt); if (raw === undefined) { tx.abort(); return; } (raw.value as unknown as { schemaVersion: number }).schemaVersion = 999; store.put(raw); };
        tx.oncomplete = () => done(); tx.onabort = () => fail(tx.error);
      }); db.close(); return raw;
    }, preparedPrompts[0]);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await recovery.getByText("1 条本机提交记录暂时无法读取，原记录仍保留。", { exact: false }).waitFor();
    const independent = "明确创建新的独立架构图，保留旧记录。"; await prompt.fill(independent);
    await page.locator('.generation-image-actions input[type="file"]').setInputFiles({ name: "independent.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
    await page.getByRole("button", { name: "Remove image independent.png", exact: true }).waitFor();
    await create.click(); await page.getByText("部分本机提交记录无法读取，暂时不能确认是否已提交。原输入与记录仍保留，请重试读取，或选择保留旧记录并继续创建。", { exact: true }).waitFor();
    expect(creations.length).toBe(5); expect(generations.length).toBe(3); expect(await prompt.inputValue()).toBe(independent);
    await page.setViewportSize({ width: 390, height: 844 });
    await recovery.getByText("旧记录无法读取时继续创建", { exact: true }).click();
    await recovery.getByText("无法确认旧提交是否已执行。提交当前输入可能产生重复画布。所有旧记录仍保留，可以稍后重试读取。", { exact: true }).waitFor();
    const separateCreate = recovery.getByRole("button", { name: "保留旧记录并继续创建", exact: true });
    await separateCreate.scrollIntoViewIfNeeded(); const bounds = await separateCreate.boundingBox(); assert.ok(bounds);
    expect(bounds.x).toBeGreaterThanOrEqual(0); expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
    await page.screenshot({ path: resolve(output, "unreadable-records-explicit-narrow-choice.png") });
    streamGeneration = false; lostCanvasReceipts = 1;
    await separateCreate.focus(); await page.keyboard.press("Enter"); await expect.poll(() => creations.length).toBe(6);
    const independentCard = page.getByRole("article", { name: `保留的提交：${independent}`, exact: true });
    await expect.poll(async () => await independentCard.getByRole("button", { name: "继续原提交", exact: true }).isEnabled()).toBe(true);
    expect(await prompt.inputValue()).toBe(independent); expect(generations.length).toBe(3);
    const rawAfter = await page.evaluate(async (key: string) => {
      const open = indexedDB.open("canvas-submission-recovery", 1), db = await new Promise<IDBDatabase>((done, fail) => { open.onsuccess = () => done(open.result); open.onerror = () => fail(open.error); });
      const read = db.transaction("submissions").objectStore("submissions").get(key);
      const value = await new Promise<unknown>((done, fail) => { read.onsuccess = () => done(read.result); read.onerror = () => fail(read.error); }); db.close(); return value;
    }, rawOriginal!.key);
    expect(rawAfter).toEqual(rawOriginal);
    await page.screenshot({ path: resolve(output, "unreadable-record-preserved-after-explicit-create.png") });
    // Exercise the two orders of a session reconnect and local preparation.
    // A fresh actor keeps this independent of the deliberately unreadable row.
    await page.setViewportSize({ width: 1440, height: 1000 });
    const renderSession = async (paused: boolean) => {
      await page.evaluate((hidden: boolean) => (window as unknown as HomeHarnessWindow).renderAccount("home-reconnected", true, hidden), paused);
      await prompt.waitFor({ state: paused ? "hidden" : "visible" });
    };
    const retainedFor = (brief: string) => page.evaluate(async (brief: string) => {
      const open = indexedDB.open("canvas-submission-recovery", 1);
      const db = await new Promise<IDBDatabase>((done, fail) => { open.onsuccess = () => done(open.result); open.onerror = () => fail(open.error); });
      try {
        const read = db.transaction("submissions").objectStore("submissions").getAll();
        const rows = await new Promise<Array<{ value: SubmissionRecoveryRecord }>>((done, fail) => { read.onsuccess = () => done(read.result); read.onerror = () => fail(read.error); });
        return rows.find(row => row.value.draft.prompt === brief)?.value;
      } finally { db.close(); }
    }, brief);
    await renderSession(false);
    // A failed preparation has no recovery card. Report it with the draft
    // even when the response was delivered while the session was hidden.
    const offlineBrief = "中断前读取项目记忆失败，保留输入。";
    const unavailable = "暂时无法读取项目记忆，请重试。";
    await prompt.fill(offlineBrief);
    let deliverError!: () => void;
    const pendingError = new Promise<void>(resolve => { deliverError = resolve; });
    let requested = false;
    await page.route("**/context", async (route: import("playwright").Route) => {
      requested = true;
      await pendingError;
      await route.fulfill({ status: 503, json: { rejection: { code: "unavailable", message: unavailable } } });
    }, { times: 1 });
    try {
      await create.click();
      await expect.poll(() => requested).toBe(true);
      await renderSession(true);
    } finally { deliverError(); }
    await renderSession(false);
    const failure = page.locator(".home-composer").getByRole("alert");
    await expect.poll(() => failure.allTextContents()).toEqual([unavailable]);
    expect(await create.isEnabled()).toBe(true);
    expect(await prompt.inputValue()).toBe(offlineBrief);
    expect(await warnsOnUnload()).toBe(true);
    expect(await retainedFor(offlineBrief)).toBeUndefined();
    expect(creations.length).toBe(6); expect(generations.length).toBe(3);
    for (const late of [false, true]) {
      const original = `会话中断时保留架构图请求，${late ? "重连后" : "暂停期间"}完成准备。`;
      const imageName = late ? "late.png" : "early.png";
      const createCount = creations.length, generationCount = generations.length, uploadCount = uploads;
      await prompt.fill(original);
      expect(await failure.count()).toBe(0);
      await page.locator('.generation-image-actions input[type="file"]').setInputFiles({ name: imageName, mimeType: "image/png", buffer: Buffer.from(png, "base64") });
      const remove = page.getByRole("button", { name: `Remove image ${imageName}`, exact: true });
      await remove.waitFor();
      holdContext = true; contextHeld = false;
      await create.click(); await expect.poll(() => contextHeld).toBe(true);
      await renderSession(true);
      if (late) await renderSession(false);
      releaseContext!(); releaseContext = undefined;
      await expect.poll(async () => (await retainedFor(original))?.checkpoint.phase).toBe("prepared");
      if (!late) await renderSession(false);
      const card = recovery.getByRole("article", { name: `保留的提交：${original}`, exact: true });
      const retry = card.getByRole("button", { name: "继续原提交", exact: true });
      await expect.poll(() => create.isEnabled()).toBe(true);
      await expect.poll(() => retry.isEnabled()).toBe(true);
      expect(await card.getByRole("status").textContent()).toBe("原请求已保存在本机，尚未发送。");
      await expect.poll(warnsOnUnload).toBe(false);
      const retained = await retainedFor(original);
      expect(retained?.draft).toMatchObject({ prompt: original, images: [{ name: imageName, base64: png }] });
      expect(await prompt.inputValue()).toBe(original); expect(await remove.isVisible()).toBe(true);
      expect(creations.length).toBe(createCount); expect(generations.length).toBe(generationCount);
      const reads = contextReads;
      if (late) await create.click();
      else { await prompt.fill(nextBrief); await retry.press("Enter"); }
      await expect.poll(() => generations.length).toBe(generationCount + 1);
      expect(creations.length).toBe(createCount + 1); expect(creations.at(-1)).toEqual(retained!.request["canvas"]);
      expect(generations.at(-1)).toMatchObject({ idempotencyKey: retained!.id, intent: original, imageReferences: [{ name: imageName, revisionId: "uploaded-reference" }] });
      expect(contextReads).toBe(reads); expect(uploads).toBe(uploadCount + 1);
      releaseGeneration!();
      await page.getByText("Created a durable diagram Draft.", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Back to sessions", exact: true }).click();
      expect(await prompt.inputValue()).toBe(late ? original : nextBrief);
      await expect.poll(warnsOnUnload).toBe(!late);
      expect(await card.count()).toBe(0);
      await remove.click();
      await expect.poll(warnsOnUnload).toBe(true);
    }
    // A result, an interaction or a create receipt may arrive while the
    // workspace is hidden for revalidation. Only a real navigation detaches it.
    const chat = page.locator('textarea[name="canvas-prompt"]');
    const send = page.getByRole("button", { name: "Send prompt", exact: true });
    const back = page.getByRole("button", { name: "Back to sessions", exact: true });
    const pauseWorkspace = async (paused: boolean, edit = true) => {
      await page.evaluate(({ hidden, edit }: { hidden: boolean; edit: boolean }) => (window as unknown as HomeHarnessWindow).renderAccount("home-reconnected", edit, hidden), { hidden: paused, edit });
      await chat.waitFor({ state: paused ? "hidden" : "visible" });
    };
    const completed = page.getByText("Created a durable diagram Draft.", { exact: true });
    const leave = async () => {
      await chat.fill("");
      await back.click(); await prompt.waitFor();
    };
    for (const late of [false, true]) {
      const original = `已提交架构图，${late ? "恢复后" : "断线期间"}返回生成结果。`;
      const createCount = creations.length, generationCount = generations.length;
      await prompt.fill(original); await create.click();
      await expect.poll(() => generations.length).toBe(generationCount + 1);
      await chat.fill(nextBrief);
      await pauseWorkspace(true);
      if (late) await pauseWorkspace(false);
      releaseGeneration!();
      await expect.poll(async () => (await retainedFor(original))?.checkpoint.phase).toBe("completed");
      if (!late) await pauseWorkspace(false);
      await expect.poll(() => completed.count()).toBe(1);
      expect(await chat.inputValue()).toBe(nextBrief);
      await expect.poll(() => send.isEnabled()).toBe(true);
      expect(await recovery.count()).toBe(0);
      expect(creations.length).toBe(createCount + 1); expect(generations.length).toBe(generationCount + 1);
      await leave();
      await expect.poll(warnsOnUnload).toBe(false);
    }

    // Reopening a saved result after a permission change must preserve the
    // current composer. A pre-admission failure can also be retried in place.
    const restricted = "更改权限后打开原架构图。";
    const beforeRestricted = generations.length;
    await prompt.fill(restricted); await create.click();
    await expect.poll(() => generations.length).toBe(beforeRestricted + 1);
    await chat.fill(nextBrief);
    await pauseWorkspace(true);
    releaseGeneration!();
    await expect.poll(async () => (await retainedFor(restricted))?.checkpoint.phase).toBe("completed");
    await pauseWorkspace(false, false);
    const reopen = recovery.getByRole("button", { name: "打开原结果", exact: true });
    await reopen.waitFor();
    expect(await reopen.isDisabled()).toBe(true);
    expect(await send.isDisabled()).toBe(true);
    expect(await chat.inputValue()).toBe(nextBrief);
    await pauseWorkspace(true, false); await pauseWorkspace(false);
    await expect.poll(() => reopen.isEnabled()).toBe(true);
    await reopen.press("Enter");
    await expect.poll(() => recovery.count()).toBe(0);
    await page.getByText("Created an editable Draft.", { exact: true }).waitFor();
    expect(await chat.inputValue()).toBe(nextBrief);
    await expect.poll(() => send.isEnabled()).toBe(true);
    expect(generations.length).toBe(beforeRestricted + 1);
    await leave();

    const retryable = "生成请求未接收，手动继续原架构图。";
    const beforeRetry = generations.length, beforeRetryCanvas = creations.length;
    generationResponse = "fail";
    await prompt.fill(retryable); await create.click();
    await expect.poll(() => generations.length).toBe(beforeRetry + 1);
    await chat.fill(nextBrief);
    await pauseWorkspace(true);
    releaseGeneration!();
    await pauseWorkspace(false);
    const retry = recovery.getByRole("button", { name: "继续原提交", exact: true });
    await expect.poll(() => retry.isEnabled()).toBe(true);
    expect(await chat.inputValue()).toBe(nextBrief);
    expect(generations.length).toBe(beforeRetry + 1);
    generationResponse = "complete";
    await retry.press("Enter");
    await expect.poll(() => generations.length).toBe(beforeRetry + 2);
    expect(generations.at(-1)).toEqual(generations.at(-2));
    expect(await chat.inputValue()).toBe(nextBrief);
    releaseGeneration!();
    await completed.waitFor();
    await expect.poll(() => send.isEnabled()).toBe(true);
    expect(await chat.inputValue()).toBe(nextBrief);
    expect(creations.length).toBe(beforeRetryCanvas + 1);
    await leave();

    const interrupted = "重新连接时仅画布已创建，请等待我确认生成。";
    const beforeCreation = creations.length, beforeGeneration = generations.length;
    let deliverCanvas!: () => void;
    const delayedCanvas = new Promise<void>(resolve => { deliverCanvas = resolve; });
    await page.route("**/canvases", async (route: import("playwright").Route) => {
      if (route.request().method() !== "POST") { await route.continue(); return; }
      const response = await route.fetch();
      await delayedCanvas;
      await route.fulfill({ response });
    });
    try {
      await prompt.fill(interrupted); await create.click();
      await expect.poll(() => creations.length).toBe(beforeCreation + 1);
      await chat.waitFor();
      await pauseWorkspace(true);
    } finally { deliverCanvas(); }
    const admitted = creations.at(-1)!["canvasId"];
    await expect.poll(async () => (await retainedFor(interrupted))?.checkpoint.canvasId).toBe(admitted);
    await renderSession(false);
    await page.unroute("**/canvases");
    const resume = recovery.getByRole("article", { name: `保留的提交：${interrupted}`, exact: true }).getByRole("button", { name: "继续原提交", exact: true });
    await expect.poll(() => resume.isEnabled()).toBe(true);
    expect(await prompt.inputValue()).toBe(interrupted);
    await expect.poll(() => page.getByText("生成请求尚未发送。请点击「继续原提交」。", { exact: true }).count()).toBe(1);
    expect(await recovery.getByRole("status").textContent()).toBe("继续时将使用已创建的画布。");
    expect(generations.length).toBe(beforeGeneration);
    await prompt.fill(nextBrief); await resume.press("Enter");
    await expect.poll(() => generations.length).toBe(beforeGeneration + 1);
    expect(generations.at(-1)!["idempotencyKey"]).toBe((await retainedFor(interrupted))?.id);
    releaseGeneration!();
    await completed.waitFor();
    expect(creations.length).toBe(beforeCreation + 1);
    expect(new URL(page.url()).searchParams.get("canvasId")).toBe(admitted);
    await leave();
    expect(await prompt.inputValue()).toBe(nextBrief);

    streamGeneration = true;
    const askCount = generations.length, answerCount = answers.length;
    await prompt.fill("重新连接后恢复尚未回答的架构图问题。"); await create.click();
    await expect.poll(() => generations.length).toBe(askCount + 1);
    await page.getByText("Retained original planning", { exact: true }).first().waitFor();
    await pauseWorkspace(true);
    emitInteraction!({ id: "paused-question", kind: "question", question: "需要保留哪项服务？", choices: ["文件服务", "检索服务"], allowFreeform: true });
    await pauseWorkspace(false);
    await question.getByText("需要保留哪项服务？", { exact: true }).waitFor();
    const answer = question.getByRole("textbox", { name: "Your answer", exact: true });
    await answer.fill("两种服务都保留");
    await pauseWorkspace(true); await pauseWorkspace(false);
    expect(await question.count()).toBe(1);
    expect(await answer.inputValue()).toBe("两种服务都保留");
    await question.getByRole("button", { name: "Send answer", exact: true }).click();
    await expect.poll(() => question.count()).toBe(0);
    await pauseWorkspace(true); await pauseWorkspace(false);
    expect(await question.count()).toBe(0);
    expect(answers.slice(answerCount)).toEqual([{ id: "paused-question", body: { kind: "answer", answer: "两种服务都保留", wasFreeform: true } }]);
    releaseGeneration!(); await completed.waitFor();
    expect(generations.length).toBe(askCount + 1);
    await leave();
    // A delayed local save acknowledges only the original input. Removing a
    // retained submission must not silence the warning for a newer draft.
    const previousInput = "先保留这份架构图需求。";
    await prompt.fill(previousInput);
    holdContext = true; contextHeld = false;
    await create.click(); await expect.poll(() => contextHeld).toBe(true);
    await prompt.fill(nextBrief);
    await renderSession(true);
    releaseContext!(); releaseContext = undefined;
    await expect.poll(async () => (await retainedFor(previousInput))?.checkpoint.phase).toBe("prepared");
    await renderSession(false);
    const previousCard = recovery.getByRole("article", { name: `保留的提交：${previousInput}`, exact: true });
    await previousCard.waitFor();
    expect(await prompt.inputValue()).toBe(nextBrief);
    await expect.poll(warnsOnUnload).toBe(true);
    await previousCard.getByRole("button", { name: "放弃此记录", exact: true }).click();
    await previousCard.waitFor({ state: "detached" });
    expect(await warnsOnUnload()).toBe(true);
    expect(await choose("sign-out", true)).toHaveLength(1);
    expect(await page.evaluate(() => (window as unknown as HomeHarnessWindow).signOuts)).toBe(1);
    expect(failures).toEqual([]); expect(errors).toEqual([]);
    writeFileSync(resolve(output, "result.json"), JSON.stringify({ status: "passed", scope: "Actual App, real Chromium/IndexedDB, controlled HTTP fixtures; no database or live model", creations, generations, uploads, answers, preparedPrompts, rawOriginal, rawAfter, errors, failures }, null, 2));
  } catch (error) { await page.screenshot({ path: resolve(output, "failure.png") }); writeFileSync(resolve(output, "failure-dom.txt"), await page.locator("body").innerText()); throw error; }
  finally {
    releaseGeneration?.(); releaseContext?.(); await browser.close(); await vite.close();
    cleanup();
  }
}, 120_000);

it("hands off admitted server failures to Canvas, supports explicit dismiss, and localizes failure messages", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const output = resolve(root, "../../output/submission-recovery/home-browser-handoff");
  mkdirSync(output, { recursive: true });
  const cacheRoot = resolve(root, "node_modules/.cache/home-recovery-tests");
  const { cacheDir, cleanup } = createIsolatedBrowserViteCache(cacheRoot);
  const context = {
    id: "context-handoff",
    projectId: "project-home",
    revisionNumber: 1,
    projectGoals: [],
    targetAudiences: [],
    brandVoice: [],
    semanticRationale: [],
    forbiddenPatterns: [],
    createdBy: "home-owner",
    createdAt: now,
    accessibilityPolicy: { minimumContrastRatio: 4.5, requireKeyboardNavigation: true, respectReducedMotion: true, minimumTargetSizePx: 44, requireAltText: true },
  };
  const user = { actorId: "home-owner", email: "home@example.invalid", displayName: "Home recovery", authMethod: "development" };
  const access = { projectId: context.projectId, actor: user, role: "owner", capabilities: { read: true, edit: true, comment: true, manageMembers: true } };
  const fixture = `import React from'react';import{createRoot}from'react-dom/client';import{App}from'/src/client/App.tsx';import'/src/client/styles.css';
    createRoot(document.getElementById('root')).render(React.createElement(App,{authUser:${JSON.stringify(user)},initialWorkspaceAccess:${JSON.stringify(access)}}));`;

  const creations: Array<Record<string, unknown>> = [];
  const generations: Array<Record<string, unknown>> = [];
  const canvases = new Map<string, Record<string, unknown>>();
  const admittedRuns = new Map<string, Array<Record<string, unknown>>>();
  const failures: string[] = [];
  let mode: "admitted-native-failure" | "pre-admission-resource-failure" | "complete" = "admitted-native-failure";
  let delayCanvasesList = false;
  let unavailableCanvasId: string | undefined;

  const vite = await startWarmBrowserViteServer({
    root,
    cacheDir,
    configFile: false,
    appType: "custom",
    logLevel: "error",
    esbuild: { jsx: "automatic" },
    plugins: [{
      name: "home-recovery-handoff-test",
      resolveId(id) { if (id === "virtual:home-recovery-handoff") return "\0home-recovery-handoff"; },
      load(id) { if (id === "\0home-recovery-handoff") return fixture; },
      configureServer(server) {
        server.middlewares.use(async (request, response, next) => {
          const url = new URL(request.url ?? "/", "http://127.0.0.1"), path = url.pathname;
          if (path === "/test") {
            response.setHeader("content-type", "text/html");
            response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"></head><body><div id="root"></div><script type="module" src="/@id/virtual:home-recovery-handoff"></script></body></html>'));
            return;
          }
          if (!path.startsWith("/api/")) return next();
          response.setHeader("content-type", "application/json");
          const json = (body: unknown) => response.end(JSON.stringify(body));
          try {
            if (path === "/api/account/model-connection") {
              json({ connection: { protocol: "openai-responses", baseUrl: "http://127.0.0.1/controlled-fixture", model: "fixture", timeoutMs: 180000, hasApiKey: false, version: 1, verifiedAt: now, updatedAt: now } });
              return;
            }
            if (path.endsWith("/context")) { json({ context }); return; }
            if (path.endsWith("/canvases") && request.method === "GET") {
              if (delayCanvasesList) await new Promise(resolveDelay => setTimeout(resolveDelay, 60_000));
              json({ canvases: [...canvases.values()] });
              return;
            }
            if (request.method === "DELETE" && path.includes("/canvases/")) {
              const canvasId = decodeURIComponent(path.split("/").at(-1)!);
              canvases.delete(canvasId);
              admittedRuns.delete(canvasId);
              json({ deleted: true, canvasId });
              return;
            }
            if (path.endsWith("/workspace")) {
              const boardId = url.searchParams.get("boardId") ?? "board-home";
              if (boardId === unavailableCanvasId) {
                response.statusCode = 503;
                json({ rejection: { code: "workspace_unavailable", message: "原画布暂时不可用。" } });
                return;
              }
              const canvas = canvases.get(boardId);
              if (boardId !== "board-home" && canvas === undefined) {
                response.statusCode = 404;
                json({ rejection: { code: "workspace_not_found", message: "Project workspace was not found." } });
                return;
              }
              json({
                boardId,
                board: { boardRevision: 1, contextRevisionId: context.id },
                prototypes: [],
                generations: admittedRuns.get(boardId) ?? [],
                ...(canvas === undefined ? {} : { canvas }),
              });
              return;
            }
            if (request.method === "POST" && (path.endsWith("/canvases") || path.endsWith("/generations"))) {
              let source = "";
              for await (const chunk of request) source += chunk.toString();
              const body = JSON.parse(source) as Record<string, unknown>;
              if (path.endsWith("/canvases")) {
                creations.push(body);
                const id = String(body["canvasId"]);
                const canvas = canvases.get(id) ?? { ...body, projectId: context.projectId, prototypeCount: 0, createdAt: now, updatedAt: now };
                canvases.set(id, canvas);
                response.statusCode = 201;
                json({ canvas });
                return;
              }
              generations.push(body);
              const boardId = url.searchParams.get("boardId")!;
              const idempotencyKey = String(body["idempotencyKey"]);
              const rawError = "The native resource could not be stored or read with its authorized binding. Retry when resource storage is available; expired uploads require creating the resource again.";
              if (mode === "admitted-native-failure") {
                const run = {
                  generationId: `generation:${idempotencyKey}`,
                  prototypeId: `prototype:${idempotencyKey}`,
                  idempotencyKey,
                  status: "failed",
                  canResume: true,
                  hasCheckpoint: true,
                  hasNativeDraft: true,
                  intent: body["intent"],
                  kind: body["kind"],
                  scope: body["scope"],
                  anchor: body["anchor"],
                  createdAt: now,
                  updatedAt: now,
                  pagePreviews: [],
                  failure: { code: "generation_native_resource_unavailable", message: rawError },
                  progress: { steps: [{ id: "stage", label: "Stage 3D mesh", status: "failed" }], sources: [] },
                };
                admittedRuns.set(boardId, [run]);
                const existingCanvas = canvases.get(boardId);
                if (existingCanvas !== undefined) {
                  canvases.set(boardId, { ...existingCanvas, generationActivity: { running: 0, interrupted: 0, failed: 1 } });
                }
                response.statusCode = 502;
                json({ rejection: { code: "generation_native_resource_unavailable", message: rawError } });
                return;
              }
              if (mode === "pre-admission-resource-failure") {
                response.statusCode = 502;
                json({ rejection: { code: "generation_native_resource_unavailable", message: rawError } });
                return;
              }
              const id = `diagram-${generations.length}`;
              const result = {
                boardId,
                boardRevision: 2,
                contextRevisionId: body["contextRevisionId"],
                drafts: [{
                  generationId: `generation-${id}`,
                  placement: { elementId: `placement-${id}`, transform: body["anchor"], width: 600, height: 300 },
                  revision: {
                    revisionId: `revision-${id}`,
                    revisionNumber: 1,
                    status: "draft",
                    document: {
                      schemaVersion: 1,
                      kind: "diagram",
                      prototypeId: id,
                      name: "Recovered diagram",
                      diagramType: "architecture",
                      nodeOrder: ["client"],
                      nodes: { client: { id: "client", type: "service", label: "Client", x: 40, y: 40, width: 160, height: 80 } },
                      edgeOrder: [],
                      edges: {},
                      createdAt: now,
                      updatedAt: now,
                    },
                  },
                }],
              };
              response.statusCode = 201;
              json(result);
              return;
            }
            response.statusCode = 404;
            json({ rejection: { code: "fixture_endpoint_unused", message: "Outside this controlled browser test." } });
          } catch (error) {
            failures.push(String(error));
            response.statusCode = 500;
            json({ rejection: { code: "fixture_error", message: String(error) } });
          }
        });
      },
    }],
    server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
  }, ["virtual:home-recovery-handoff"]);

  const address = vite.httpServer!.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true, ...(process.env["BROWSER_EXECUTABLE_PATH"] ? { executablePath: process.env["BROWSER_EXECUTABLE_PATH"] } : {}) });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  try {
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${address.port}/test`, { waitUntil: "domcontentloaded", timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    const prompt = page.getByRole("textbox", { name: "Creation prompt", exact: true });
    const create = page.getByRole("button", { name: "Create session", exact: true });
    const recovery = page.getByRole("region", { name: "保留的提交", exact: true });
    await prompt.waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });

    // 1. Admitted server failure hands off to Canvas (Open saved draft + Resume generation)
    // and NEVER leaves a stuck "继续之前的提交" banner when returning to Home!
    const porschePrompt = "创建一个保时捷的3D模型";
    await prompt.fill(porschePrompt);
    await create.click();
    await page.getByRole("button", { name: "Resume generation", exact: true }).waitFor();
    await page.getByRole("button", { name: "Open saved draft", exact: true }).waitFor();
    expect(generations.length).toBe(1);
    await page.getByRole("button", { name: "Back to sessions", exact: true }).click();
    await prompt.waitFor();
    await expect.poll(async () => await recovery.count()).toBe(0);
    await page.locator(".home-recent-card").filter({ hasText: porschePrompt }).getByText("1 生成失败", { exact: true }).waitFor();

    // 2. Simulate a legacy browser with a pre-existing stuck unconfirmed Home record for an admitted run:
    //2a. Before /canvases finishes loading, clicking "继续原提交" opens the Canvas cleanly without re-POSTing /generations!
    //2b. When /canvases loads on Home, background reconciliation also automatically clears any stale banner!
    const existingCanvasId = String(creations[0]!["canvasId"]);
    const existingKey = String(generations[0]!["idempotencyKey"]);
    const readCheckpoint = () => page.evaluate(async (id: string) => {
      const open = indexedDB.open("canvas-submission-recovery", 1);
      const db = await new Promise<IDBDatabase>((done, fail) => { open.onsuccess = () => done(open.result); open.onerror = () => fail(open.error); });
      const read = db.transaction("submissions").objectStore("submissions").getAll();
      const rows = await new Promise<Array<{ value: SubmissionRecoveryRecord }>>((done, fail) => { read.onsuccess = () => done(read.result); read.onerror = () => fail(read.error); });
      db.close();
      return rows.find(row => row.value.id === id)?.value.checkpoint;
    }, existingKey);
    const restoreStuckHomeRecord = async () => {
      await page.evaluate(async ({ canvasId, idempotencyKey }: { canvasId: string; idempotencyKey: string }) => {
        const open = indexedDB.open("canvas-submission-recovery", 1);
        const db = await new Promise<IDBDatabase>((done, fail) => { open.onsuccess = () => done(open.result); open.onerror = () => fail(open.error); });
        await new Promise<void>((done, fail) => {
          const tx = db.transaction("submissions", "readwrite");
          const store = tx.objectStore("submissions");
          const getAll = store.getAll();
          getAll.onsuccess = () => {
            const match = getAll.result.find((item: { value: SubmissionRecoveryRecord }) => item.value.id === idempotencyKey);
            if (match !== undefined) {
              match.value.checkpoint = {
                canvasId,
                phase: "unconfirmed",
                message: "The native resource could not be stored or read with its authorized binding. Retry when resource storage is available; expired uploads require creating the resource again.",
              };
              store.put(match);
            }
          };
          tx.oncomplete = () => done();
          tx.onabort = () => fail(tx.error);
        });
        db.close();
      }, { canvasId: existingCanvasId, idempotencyKey: existingKey });
    };

    delayCanvasesList = true;
    await restoreStuckHomeRecord();
    await page.reload({ waitUntil: "domcontentloaded" });
    await recovery.getByText("原生 3D/海报资源暂存凭证已失效或存储暂不可用，请重试或重新发起创建。", { exact: true }).waitFor();
    unavailableCanvasId = existingCanvasId;
    const unavailableRead = page.waitForResponse((response: { url(): string; status(): number }) => {
      const url = new URL(response.url());
      return url.pathname.endsWith("/workspace") && url.searchParams.get("boardId") === existingCanvasId && response.status() === 503;
    });
    await recovery.getByRole("button", { name: "继续原提交", exact: true }).click();
    await unavailableRead;
    await expect.poll(readCheckpoint).toMatchObject({ phase: "unconfirmed", canvasId: existingCanvasId });
    expect(generations).toHaveLength(1);
    expect(creations).toHaveLength(1);
    await page.getByRole("button", { name: "Back to sessions", exact: true }).click();
    await recovery.getByText(/未重新发送/).waitFor();
    unavailableCanvasId = undefined;
    await recovery.getByRole("button", { name: "继续原提交", exact: true }).click();
    await page.getByRole("button", { name: "Resume generation", exact: true }).waitFor();
    expect(generations.length).toBe(1);
    delayCanvasesList = false;
    await page.getByRole("button", { name: "Back to sessions", exact: true }).click();
    await prompt.waitFor();
    await expect.poll(async () => await recovery.count()).toBe(0);

    const originalRuns = admittedRuns.get(existingCanvasId)!;
    admittedRuns.set(existingCanvasId, [{ ...originalRuns[0], idempotencyKey: "different-request", generationId: "different-run", prototypeId: "different-prototype" }]);
    await restoreStuckHomeRecord();
    const unrelatedWorkspace = page.waitForResponse((response: { url(): string }) => {
      const url = new URL(response.url());
      return url.pathname.endsWith("/workspace") && url.searchParams.get("boardId") === existingCanvasId;
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    expect(await (await unrelatedWorkspace).json()).toMatchObject({ generations: [{ generationId: "different-run" }] });
    await page.locator(".home-recent-card").filter({ hasText: porschePrompt }).getByText("1 生成失败", { exact: true }).waitFor();
    await prompt.fill("另一份独立草稿");
    expect(await readCheckpoint()).toMatchObject({ phase: "unconfirmed", canvasId: existingCanvasId });
    await recovery.getByRole("button", { name: "继续原提交", exact: true }).waitFor();
    expect(generations).toHaveLength(1);

    admittedRuns.set(existingCanvasId, originalRuns);
    await page.reload({ waitUntil: "domcontentloaded" });
    await prompt.waitFor();
    await expect.poll(readCheckpoint).toMatchObject({ phase: "completed", generationId: `generation:${existingKey}` });
    await expect.poll(async () => await recovery.count()).toBe(0);
    expect(generations).toHaveLength(1);

    // 3. Pre-admission failure shows localized Chinese error and "放弃此记录" button;
    // clicking "放弃此记录" removes the banner and unblocks re-submitting the exact same prompt!
    mode = "pre-admission-resource-failure";
    const retryablePrompt = "绘制保时捷系统架构图";
    await prompt.fill(retryablePrompt);
    await create.click();
    await page.getByRole("button", { name: "Back to sessions", exact: true }).waitFor();
    await page.getByRole("button", { name: "Back to sessions", exact: true }).click();
    const card = recovery.getByRole("article", { name: `保留的提交：${retryablePrompt}`, exact: true });
    await card.waitFor();
    await card.getByText("原生 3D/海报资源暂存凭证已失效或存储暂不可用，请重试或重新发起创建。", { exact: true }).waitFor();
    expect(await card.innerText()).not.toContain("The native resource could not be stored");
    await card.getByRole("button", { name: "放弃此记录", exact: true }).click();
    await expect.poll(async () => await recovery.count()).toBe(0);

    mode = "complete";
    await prompt.fill(retryablePrompt);
    await create.click();
    await page.getByText("Created a durable diagram Draft.", { exact: true }).waitFor();
    expect(creations.length).toBe(3);
    expect(creations[2]!["canvasId"]).not.toBe(creations[1]!["canvasId"]);
    expect(failures).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await vite.close();
    cleanup();
  }
}, 120_000);
