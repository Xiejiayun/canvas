import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { BROWSER_TEST_MOUNT_TIMEOUT_MS, createIsolatedBrowserViteCache, startWarmBrowserViteServer } from "../test/browser-vite-harness";
import type { CreateTaskInput, DurableTaskAttempt } from "./lifecycle-api";
import type { SubmissionRecoveryRecord } from "./submission-recovery-store";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");
const now = "2026-11-06T00:00:00.000Z";
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
interface AgentHarnessWindow extends Window {
  renderAccess(edit?: boolean, actorId?: string, paused?: boolean): void;
  restoreSubmissionStorage?: () => void;
}

it("recovers the original App Agent task across storage faults, lost receipts, reload and access changes", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url)), repository = resolve(root, "../..");
  const output = resolve(repository, "output/submission-recovery/agent-browser"); mkdirSync(output, { recursive: true });
  const cacheRoot = resolve(root, "node_modules/.cache/agent-recovery-tests");
  const { cacheDir, cleanup } = createIsolatedBrowserViteCache(cacheRoot);
  const user = { actorId: "agent-owner", email: "agent@example.invalid", displayName: "Agent recovery", authMethod: "development" };
  const access = { projectId: "project-agent", actor: user, role: "owner", capabilities: { read: true, edit: true, comment: true, manageMembers: true } };
  const context = { id: "context-original", projectId: access.projectId, revisionNumber: 1, projectGoals: [], targetAudiences: [], brandVoice: [], semanticRationale: [], forbiddenPatterns: [], createdBy: user.actorId, createdAt: now,
    accessibilityPolicy: { minimumContrastRatio: 4.5, requireKeyboardNavigation: true, respectReducedMotion: true, minimumTargetSizePx: 44, requireAltText: true } };
  const canvases = ["board-original", "board-other"].map(canvasId => ({ canvasId, projectId: access.projectId, title: canvasId, intent: canvasId, prototypeCount: 1, createdAt: now, updatedAt: now }));
  const revision = { revisionId: "revision-original", revisionNumber: 1, status: "draft", document: { schemaVersion: 1, kind: "diagram", prototypeId: "original-diagram", name: "原作品", diagramType: "architecture",
    nodeOrder: ["client"], nodes: { client: { id: "client", type: "service", label: "Client", x: 40, y: 40, width: 160, height: 80 } }, edgeOrder: [], edges: {}, createdAt: now, updatedAt: now } };
  const fixture = `import React from'react';import{createRoot}from'react-dom/client';import{flushSync}from'react-dom';import{App}from'/src/client/App.tsx';import'/src/client/styles.css';
    const root=createRoot(document.getElementById('root'));window.renderAccess=(edit=true,actorId=${JSON.stringify(user.actorId)},paused=false)=>flushSync(()=>root.render(React.createElement(React.Activity,{mode:paused?"hidden":"visible"},React.createElement(App,{authUser:{...${JSON.stringify(user)},actorId},initialWorkspaceAccess:{...${JSON.stringify(access)},actor:{...${JSON.stringify(user)},actorId},capabilities:{...${JSON.stringify(access.capabilities)},edit}}}))));window.renderAccess();`;
  const creates: CreateTaskInput[] = [], tasks = new Map<string, DurableTaskAttempt>(), observed: string[] = [], failures: string[] = [];
  let runningTask: string | undefined;
  let holdCandidates = false, releaseCandidates: (() => void) | undefined;
  let lostReceipt = true, failEvents = true, failCandidates = false, uploads = 0;
  const vite = await startWarmBrowserViteServer({ root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
    plugins: [{ name: "agent-recovery-test", resolveId(id) { if (id === "virtual:agent-recovery") return "\0agent-recovery"; }, load(id) { if (id === "\0agent-recovery") return fixture; }, configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        const url = new URL(request.url ?? "/", "http://127.0.0.1"), path = url.pathname;
        if (path === "/test") { response.setHeader("content-type", "text/html"); response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"></head><body><div id="root"></div><script type="module" src="/@id/virtual:agent-recovery"></script></body></html>')); return; }
        if (!path.startsWith("/api/")) return next();
        response.setHeader("content-type", "application/json");
        const json = (body: unknown) => response.end(JSON.stringify(body));
        try {
          if (path === "/api/account/model-connection") { json({ connection: { protocol: "openai-responses", baseUrl: "http://127.0.0.1/controlled", model: "fixture", timeoutMs: 180000, hasApiKey: false, version: 1, verifiedAt: now, updatedAt: now } }); return; }
          if (path === "/api/account/generation-interactions") { json({ interactions: [] }); return; }
          if (path.endsWith("/context")) { json({ context }); return; }
          if (path.endsWith("/canvases") && request.method === "GET") { json({ canvases }); return; }
          if (path.endsWith("/workspace")) { const boardId = url.searchParams.get("boardId") ?? "board-original"; json({ boardId, board: { boardRevision: 7, contextRevisionId: context.id }, canvas: canvases.find(canvas => canvas.canvasId === boardId), prototypes: [{ elementId: "element-original", transform: { x: 42, y: 84 }, width: 600, height: 300, revision }] }); return; }
          if (request.method === "POST" && (path.endsWith("/agent-tasks") || path.endsWith("/image-assets/uploads"))) {
            let source = ""; for await (const chunk of request) source += chunk.toString();
            const body = JSON.parse(source) as CreateTaskInput;
            if (path.endsWith("/image-assets/uploads")) {
              uploads++; json({ schemaVersion: 1, artifactId: `image-${uploads}`, revisionId: `image-revision-${uploads}`, revisionNumber: 1,
                contentUrl: `/api/projects/project-agent/image-assets/image-revision-${uploads}/content`, mediaType: "image/png", width: 1, height: 1, sizeBytes: Buffer.from(png, "base64").length,
                contentHash: `sha256:${"a".repeat(64)}`, recipe: { kind: "image", schemaVersion: 1, sourceBlobId: `sha256:${"a".repeat(64)}`, steps: [] }, provenance: { schemaVersion: 1, source: "upload" }, createdAt: now }); return;
            }
            // Controlled HTTP protocol fixture. Real database idempotency and
            // provider invocation counts are verified by the separate real harness.
            creates.push(body);
            let receipt = tasks.get(body.idempotencyKey);
            if (receipt === undefined) {
              const id = `task-${tasks.size + 1}`;
              receipt = { task: { task: { id, actorId: "agent", requestedByActorId: user.actorId, projectId: access.projectId, boardId: path.split("/")[3]!, capability: body.capability, structuredIntent: body.structuredIntent, selectionProjection: body.selectionProjection, contextRevisionId: body.contextRevisionId, baseBoardRevision: body.baseBoardRevision, visibility: body.visibility, status: "ready", createdAt: now }, version: 1, currentAttemptNumber: 1, queuedAt: now, updatedAt: now },
                attempt: { attempt: { id: `attempt-${id}`, taskId: id, attemptNumber: 1, providerId: "fixture", modelOrAgentId: "fixture", capabilityContractVersion: "v1", status: "succeeded", inputProjectionHash: "fixture" }, leaseVersion: 1, queuedAt: now } };
              tasks.set(body.idempotencyKey, receipt);
            }
            if (lostReceipt) { lostReceipt = false; response.statusCode = 201; response.end('{"taskAttempt":'); } else json({ taskAttempt: receipt });
            return;
          }
          if (path.includes("/agent-tasks/") && request.method === "GET") {
            const taskId = path.split("/")[5]!;
            const taskAttempt = [...tasks.values()].find(value => value.task.task.id === taskId); assert.ok(taskAttempt, `Unknown task ${taskId}`);
            if (path.endsWith("/events")) {
              if (failEvents) { failEvents = false; response.statusCode = 503; json({ rejection: { code: "monitor_unavailable", message: "Controlled event read failure" } }); } else json({ events: [], nextAfterSequence: null }); return;
            }
            if (path.endsWith("/orchestration-runs")) { json({ runs: [] }); return; }
            if (path.endsWith("/candidate-sets")) {
              if (holdCandidates) {
                holdCandidates = false;
                await new Promise<void>(done => { releaseCandidates = done; });
              }
              if (failCandidates) { failCandidates = false; response.statusCode = 503; json({ rejection: { code: "candidate_unavailable", message: "Controlled saved result read failure" } }); return; }
              json({ candidateSets: [{ id: `candidate-${taskId}`, taskId, baseSnapshotId: "base", baseBoardSequence: 7, visibility: "private", completeness: "complete", previewModeHint: "overlay", state: "ready", revisionIds: ["candidate-revision"] }] }); return;
            }
            observed.push(taskId);
            if (taskId === runningTask) {
              const active = structuredClone(taskAttempt);
              active.task.task.status = "running";
              active.attempt.attempt.status = "running";
              json({ taskAttempt: active }); return;
            }
            json({ taskAttempt }); return;
          }
          response.statusCode = 404; json({ rejection: { code: "fixture_endpoint_unused", message: "Outside this controlled browser fixture." } });
        } catch (error) { failures.push(String(error)); response.statusCode = 500; json({ rejection: { code: "fixture_error", message: String(error) } }); }
      });
    } }], server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } }, ["virtual:agent-recovery"]);
  const address = vite.httpServer!.address(); assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true, ...(process.env["BROWSER_EXECUTABLE_PATH"] ? { executablePath: process.env["BROWSER_EXECUTABLE_PATH"] } : {}) });
  const browserContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await browserContext.newPage();
  const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
  try {
    await page.goto(`http://127.0.0.1:${address.port}/test?canvasId=board-original&view=canvas`, { waitUntil: "domcontentloaded", timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    const prompt = page.locator('textarea[name="canvas-prompt"]'), send = page.getByRole("button", { name: "Send prompt", exact: true });
    await prompt.waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    await page.getByLabel("Generation options", { exact: true }).click();
    await page.getByRole("combobox", { name: "Prompt scope", exact: true }).selectOption("prototype");
    await prompt.fill("@"); await page.getByRole("option").first().click();
    const original = "只修改原作品，保留原版本、参考图片与要求。";
    await prompt.fill(original);
    await page.locator('.generation-image-attachments input[type="file"]').setInputFiles({ name: "original.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
    const originalImage = page.getByRole("button", { name: "Remove image original.png", exact: true }); await originalImage.waitFor();
    await page.evaluate(() => {
      const add = IDBObjectStore.prototype.add;
      (window as unknown as AgentHarnessWindow).restoreSubmissionStorage = () => { IDBObjectStore.prototype.add = add; };
      IDBObjectStore.prototype.add = function () { throw new DOMException("Controlled Agent storage full", "QuotaExceededError"); };
    });
    await send.click(); await page.getByText("Controlled Agent storage full", { exact: true }).waitFor();
    expect(creates).toEqual([]); expect(await prompt.inputValue()).toBe(original); expect(await originalImage.isVisible()).toBe(true);
    await page.screenshot({ path: resolve(output, "01-storage-full.png") });
    await page.evaluate(() => { (window as unknown as AgentHarnessWindow).restoreSubmissionStorage!(); });
    await send.click(); await prompt.press("Enter");
    const recovery = page.getByRole("region", { name: "保留的提交", exact: true });
    const retained = recovery.getByRole("article", { name: `保留的提交：${original}`, exact: true });
    const retry = retained.getByRole("button", { name: "继续原提交", exact: true });
    await expect.poll(async () => await retry.isEnabled()).toBe(true);
    expect(creates.length).toBe(1); expect(await prompt.inputValue()).toBe("");
    expect(await retained.getByRole("img", { name: "original.png", exact: true }).isVisible()).toBe(true);
    expect(await retained.getByRole("list", { name: "原提交的作品引用" }).innerText()).toContain("revision-original");
    expect(await retained.getByLabel("原任务目标", { exact: true }).innerText()).toBe("原目标：原作品 · 原范围：作品 · 原版本：revision-original");
    const newer = "新的独立草稿，继续原任务时不能清除。"; await prompt.fill(newer);
    await page.locator('.generation-image-attachments input[type="file"]').setInputFiles({ name: "newer.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
    await page.getByRole("button", { name: "Remove image newer.png", exact: true }).waitFor();
    await retained.getByRole("alert").waitFor();
    const otherTab = await browserContext.newPage(); otherTab.on("pageerror", (error: Error) => errors.push(error.message));
    await otherTab.goto(page.url());
    const otherCard = otherTab.getByRole("article", { name: `保留的提交：${original}`, exact: true });
    await otherCard.getByRole("button", { name: "继续原提交", exact: true }).click();
    await otherCard.getByText("Controlled event read failure", { exact: true }).waitFor();
    expect(await otherTab.getByText("Controlled event read failure", { exact: true }).count()).toBe(1);
    await page.bringToFront();
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    const view = retained.getByRole("button", { name: "查看原任务", exact: true }); await expect.poll(async () => await view.isEnabled()).toBe(true);
    expect(await page.getByText("Controlled event read failure", { exact: true }).count()).toBe(1);
    expect(await retained.getByRole("alert").innerText()).toBe("Controlled event read failure");
    await otherTab.close();
    expect(creates.length).toBe(2); expect(creates[1]).toEqual(creates[0]); expect(tasks.size).toBe(1);
    expect(creates[0]).toMatchObject({ contextRevisionId: "context-original", baseBoardRevision: 7, structuredIntent: { goal: original, artifactReferences: [{ label: "原作品", boardElementId: "element-original", artifactRevisionId: "revision-original" }], imageReferences: [{ revisionId: "image-revision-1", name: "original.png", role: "reference" }] }, selectionProjection: { selectedArtifactRevisionId: "revision-original" } });
    expect(await prompt.inputValue()).toBe(newer); expect(await page.getByRole("button", { name: "Remove image newer.png", exact: true }).isVisible()).toBe(true);
    await page.screenshot({ path: resolve(output, "02-confirmed-monitor-failed.png") });
    context.id = "context-newer";
    revision.document.name = "后来重命名的作品";
    await page.reload(); await view.waitFor(); await prompt.fill(newer);
    expect(await retained.getByLabel("原任务目标", { exact: true }).innerText()).toBe("原目标：原作品 · 原范围：作品 · 原版本：revision-original");
    await page.setViewportSize({ width: 540, height: 1000 });
    await page.getByRole("button", { name: "Ask Canvas", exact: true }).click();
    await page.route("**/api/boards/board-original/agent-tasks/task-1", (route: import("playwright").Route) => route.abort("failed"), { times: 1 });
    await view.press("Enter");
    const connectionMessage = "暂时无法连接服务，请检查网络后重试。";
    await expect.poll(async () => await retained.getByRole("alert").allTextContents()).toEqual([connectionMessage]);
    expect(await page.getByText(connectionMessage, { exact: true }).count()).toBe(1);
    expect(await page.getByText("Failed to fetch", { exact: true }).count()).toBe(0);
    expect(await prompt.inputValue()).toBe(newer); expect(creates.length).toBe(2);
    await page.screenshot({ path: resolve(output, "02b-original-task-offline.png") });
    await view.click(); const completion = page.getByText("Canvas Agent prepared 1 reviewable Candidate.", { exact: true }); await completion.waitFor();
    await expect.poll(async () => await view.isEnabled()).toBe(true);
    await expect.poll(async () => await page.getByText(connectionMessage, { exact: true }).count()).toBe(0);
    await page.setViewportSize({ width: 1440, height: 1000 });
    failCandidates = true; await view.click(); await retained.getByText("Controlled saved result read failure", { exact: true }).waitFor();
    await expect.poll(async () => await view.isEnabled()).toBe(true);
    expect(await page.getByText("Controlled saved result read failure", { exact: true }).count()).toBe(1);
    await view.click(); await expect.poll(async () => await view.isEnabled()).toBe(true);
    await expect.poll(async () => await retained.getByRole("alert").count()).toBe(0);
    await page.evaluate(() => {
      const get = IDBObjectStore.prototype.get;
      IDBObjectStore.prototype.get = function (key) {
        if (this.name !== "submissions") return get.call(this, key);
        IDBObjectStore.prototype.get = get;
        throw new DOMException("Controlled Agent storage read failure", "InvalidStateError");
      };
    });
    await view.click();
    await page.getByText("Controlled Agent storage read failure", { exact: true }).waitFor();
    expect(await retained.getByRole("alert").count()).toBe(0);
    await view.click(); await expect.poll(async () => await view.isEnabled()).toBe(true);
    expect(await page.getByText("Controlled Agent storage read failure", { exact: true }).count()).toBe(0);
    expect(await completion.count()).toBe(1); expect(creates.length).toBe(2); expect(await prompt.inputValue()).toBe(newer);
    await page.screenshot({ path: resolve(output, "03-reloaded-result.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.keyboard.press("Control+k"); await view.waitFor();
    await expect.poll(() => prompt.evaluate((input: HTMLTextAreaElement) => input === document.activeElement)).toBe(true);
    // Exercise a second shortcut and a newer focus choice within one frame.
    const focus = await view.evaluate(async (button: HTMLButtonElement) => {
      const shortcut = new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true });
      button.dispatchEvent(shortcut);
      button.focus();
      await new Promise(resolve => requestAnimationFrame(resolve));
      return { handled: shortcut.defaultPrevented, kept: document.activeElement === button };
    });
    expect(focus).toEqual({ handled: true, kept: true });
    const beforeEnter = observed.length;
    await page.keyboard.press("Enter");
    await expect.poll(() => observed.slice(beforeEnter)).toEqual(["task-1"]);
    await expect.poll(async () => await view.isEnabled()).toBe(true);
    const bounds = await view.boundingBox(); assert.ok(bounds);
    expect(bounds.x).toBeGreaterThanOrEqual(0); expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
    expect(bounds.y).toBeGreaterThanOrEqual(0); expect(bounds.y + bounds.height).toBeLessThanOrEqual(844);
    expect(await prompt.isVisible()).toBe(true); expect(await prompt.inputValue()).toBe(newer); expect(await completion.count()).toBe(1); expect(creates.length).toBe(2);
    await page.screenshot({ path: resolve(output, "03b-narrow-keyboard-recovery.png") });
    await page.setViewportSize({ width: 1440, height: 1000 });
    // Same-account membership changes must take effect without remounting App.
    await page.evaluate(() => { (window as unknown as AgentHarnessWindow).renderAccess(false); });
    await expect.poll(async () => await view.isDisabled()).toBe(true); expect(await send.isDisabled()).toBe(true);
    const observationCount = observed.length; await view.evaluate((button: HTMLButtonElement) => button.click());
    expect(observed.length).toBe(observationCount); expect(await prompt.inputValue()).toBe(newer);
    await page.evaluate(() => { (window as unknown as AgentHarnessWindow).renderAccess(); });
    await expect.poll(async () => await view.isEnabled()).toBe(true);
    const back = page.getByRole("button", { name: "Back to sessions", exact: true });
    const prompts: string[] = [];
    page.once("dialog", async (dialog: import("playwright").Dialog) => {
      prompts.push(dialog.message());
      await dialog.dismiss();
    });
    await back.click();
    expect(prompts).toEqual([expect.stringMatching(/unsaved Canvas Chat/i)]);
    expect(await prompt.inputValue()).toBe(newer);
    expect(await view.isVisible()).toBe(true);
    page.once("dialog", async (dialog: import("playwright").Dialog) => {
      prompts.push(dialog.message());
      await dialog.accept();
    });
    await back.click();
    expect(prompts).toEqual([expect.stringMatching(/unsaved Canvas Chat/i), expect.stringMatching(/unsaved Canvas Chat/i)]);
    await page.locator("button.home-recent-card").filter({ hasText: "board-other" }).click(); await prompt.waitFor();
    expect(await recovery.count()).toBe(0); expect(creates.length).toBe(2);
    expect(await prompt.inputValue()).toBe("");
    await back.click();
    await page.locator("button.home-recent-card").filter({ hasText: "board-original" }).click(); await view.waitFor();
    await page.evaluate(() => { (window as unknown as AgentHarnessWindow).renderAccess(true, "another-owner"); });
    await prompt.waitFor(); await expect.poll(async () => await recovery.count()).toBe(0);
    expect(creates.length).toBe(2);
    await page.evaluate(() => { (window as unknown as AgentHarnessWindow).renderAccess(); }); await view.waitFor();
    await page.getByLabel("Generation options", { exact: true }).click();
    await page.getByRole("combobox", { name: "Prompt scope", exact: true }).selectOption("prototype");
    // Suspend during a real write and resume only once its transaction commits.
    const pausedDraft = "准备原任务时会话检查暂停。";
    await prompt.fill(pausedDraft);
    await page.evaluate(() => {
      const add = IDBObjectStore.prototype.add;
      IDBObjectStore.prototype.add = function (value, key) {
        IDBObjectStore.prototype.add = add;
        const request = key === undefined ? add.call(this, value) : add.call(this, value, key);
        const fixture = window as unknown as AgentHarnessWindow;
        fixture.renderAccess(true, undefined, true);
        this.transaction.addEventListener("complete", () => window.setTimeout(() => fixture.renderAccess(), 0));
        return request;
      };
    });
    await send.click();
    const paused = recovery.getByRole("article", { name: `保留的提交：${pausedDraft}`, exact: true });
    await paused.waitFor();
    expect(await paused.getByRole("status").textContent()).toBe("原请求已保存在本机，尚未发送。");
    expect(await page.locator(".canvas-chatbox [role=alert]").count()).toBe(0);
    expect(await send.isEnabled()).toBe(true);
    expect(await prompt.inputValue()).toBe(pausedDraft);
    expect(creates.length).toBe(2);
    await paused.getByRole("button", { name: "放弃此记录", exact: true }).click();
    await paused.waitFor({ state: "detached" });
    // Revoke editing during the actual IndexedDB insertion, before its durable
    // preparation promise resolves. The draft must remain and no POST may run.
    const revokedDraft = "准备完成前撤销权限，保留这份输入。"; await prompt.fill(revokedDraft);
    await page.evaluate(() => {
      const add = IDBObjectStore.prototype.add;
      IDBObjectStore.prototype.add = function (value, key) {
        IDBObjectStore.prototype.add = add;
        const request = key === undefined ? add.call(this, value) : add.call(this, value, key);
        (window as unknown as AgentHarnessWindow).renderAccess(false);
        return request;
      };
    });
    await send.click(); await page.getByText("请返回原账户与画布，并确认仍有编辑权限。原任务请求保留在本机。", { exact: true }).waitFor();
    const revoked = recovery.getByRole("article", { name: `保留的提交：${revokedDraft}`, exact: true }); await revoked.waitFor();
    expect(creates.length).toBe(2); expect(await prompt.inputValue()).toBe(revokedDraft);
    expect(await revoked.getByRole("button", { name: "继续原提交", exact: true }).isDisabled()).toBe(true);
    await page.screenshot({ path: resolve(output, "04-permission-changed-during-retention.png") });
    const readRecords = (): Promise<SubmissionRecoveryRecord[]> => page.evaluate(async () => {
      const opening = indexedDB.open("canvas-submission-recovery", 1);
      const db = await new Promise<IDBDatabase>((done, fail) => { opening.onsuccess = () => done(opening.result); opening.onerror = () => fail(opening.error); });
      const request = db.transaction("submissions").objectStore("submissions").getAll();
      const stored = await new Promise<Array<{ value: SubmissionRecoveryRecord }>>((done, fail) => { request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error); }); db.close(); return stored.map(item => item.value);
    });
    const records = await readRecords();
    expect(records.find(record => record.id === creates[0]!.idempotencyKey)).toMatchObject({ request: { input: creates[0] }, checkpoint: { phase: "completed", taskId: "task-1" }, draft: { images: [{ base64: png }] } });
    expect(records.find(record => record.draft.prompt === revokedDraft)?.checkpoint.phase).toBe("prepared");
    const renderSession = async (paused: boolean, edit = true) => {
      await page.evaluate(({ paused, edit }: { paused: boolean; edit: boolean }) => (window as unknown as AgentHarnessWindow).renderAccess(edit, undefined, paused), { paused, edit });
      await prompt.waitFor({ state: paused ? "hidden" : "visible" });
    };
    await renderSession(false);
    // Commit the receipt in IndexedDB with the App hidden. The original task
    // must not be read until both the account and membership are visible again.
    const receiveWhilePaused = async (goal: string, taskId?: string) => {
      const count = creates.length, reads = observed.length;
      let deliver!: () => void;
      const held = new Promise<void>(resolve => { deliver = resolve; });
      await page.route("**/agent-tasks", async (route: import("playwright").Route) => {
        const response = await route.fetch();
        await held;
        await route.fulfill({ response });
      }, { times: 1 });
      try {
        await prompt.fill(goal); await send.click();
        await expect.poll(() => creates.length).toBe(count + 1);
        await prompt.fill(newer);
        await renderSession(true);
      } finally { deliver(); }
      const checkpoint = async () => (await readRecords()).find(record => record.draft.prompt === goal)?.checkpoint;
      await expect.poll(checkpoint).toMatchObject(taskId === undefined ? { phase: "unconfirmed" } : { phase: "observing", taskId });
      expect(observed.length).toBe(reads);
      return recovery.getByRole("article", { name: `保留的提交：${goal}`, exact: true });
    };
    const admitted = await receiveWhilePaused("断线时收到原任务编号。", "task-2");
    await renderSession(false);
    const readTask = admitted.getByRole("button", { name: "查看原任务", exact: true });
    await expect.poll(() => observed.filter(id => id === "task-2")).toEqual(["task-2"]);
    await expect.poll(() => readTask.isEnabled()).toBe(true);
    expect(await admitted.getByRole("alert").count()).toBe(0);
    expect(await prompt.inputValue()).toBe(newer);
    expect(await send.isEnabled()).toBe(true);
    expect(creates.length).toBe(3);

    // A paused monitor loses its HTTP connection without closing the task.
    // Read the same ID again without a new create or a retry action.
    holdCandidates = true;
    await readTask.click();
    await expect.poll(() => releaseCandidates !== undefined).toBe(true);
    try { await renderSession(true); } finally { releaseCandidates!(); }
    await renderSession(false);
    await expect.poll(() => observed.filter(id => id === "task-2")).toHaveLength(3);
    await expect.poll(() => readTask.isEnabled()).toBe(true);
    expect(await admitted.getByRole("alert").count()).toBe(0);
    expect(await prompt.inputValue()).toBe(newer);
    expect(await send.isEnabled()).toBe(true);
    expect(creates.length).toBe(3);

    // Without a readable receipt an explicit retry is required.
    lostReceipt = true;
    const unknown = await receiveWhilePaused("不确定是否接收，不要自动重发。");
    await renderSession(false);
    const retryUnknown = unknown.getByRole("button", { name: "继续原提交", exact: true });
    await expect.poll(() => retryUnknown.isEnabled()).toBe(true);
    expect(await unknown.getByRole("alert").count()).toBe(1);
    expect(await prompt.inputValue()).toBe(newer);
    expect(await send.isEnabled()).toBe(true);
    expect(creates.length).toBe(4);
    const noAccess = await receiveWhilePaused("接收原任务期间变为只读。", "task-4");
    await renderSession(false, false);
    const readAfterRevocation = noAccess.getByRole("button", { name: "查看原任务", exact: true });
    await readAfterRevocation.waitFor();
    expect(await readAfterRevocation.isDisabled()).toBe(true);
    expect(await send.isDisabled()).toBe(true);
    expect(observed).not.toContain("task-4");
    expect(creates.length).toBe(5);
    await renderSession(false);
    await expect.poll(() => readAfterRevocation.isEnabled()).toBe(true);
    expect(observed).not.toContain("task-4");
    await readAfterRevocation.press("Enter");
    await expect.poll(() => observed.filter(id => id === "task-4")).toEqual(["task-4"]);
    await expect.poll(() => readAfterRevocation.isEnabled()).toBe(true);
    expect(await noAccess.getByRole("alert").count()).toBe(0);
    expect(await prompt.inputValue()).toBe(newer);
    expect(creates.length).toBe(5);

    // Losing access during an active poll must not leave stale Working or
    // Cancel controls once the task is no longer being observed.
    runningTask = "task-5";
    const runningGoal = "跟踪任务时切换为只读。";
    await prompt.fill(runningGoal); await send.click();
    const cancel = page.getByRole("button", { name: "Cancel task", exact: true });
    await cancel.waitFor();
    await prompt.fill(newer);
    await renderSession(true);
    runningTask = undefined;
    const reads = observed.length;
    await renderSession(false, false);
    const interrupted = recovery.getByRole("article", { name: `保留的提交：${runningGoal}`, exact: true });
    await interrupted.getByRole("alert").waitFor();
    expect(await send.isDisabled()).toBe(true);
    await renderSession(false);
    const recheck = interrupted.getByRole("button", { name: "查看原任务", exact: true });
    await expect.poll(() => recheck.isEnabled()).toBe(true);
    expect(observed.length).toBe(reads);
    expect(await cancel.count()).toBe(0);
    expect(await send.isEnabled()).toBe(true);
    await recheck.press("Enter");
    await expect.poll(() => observed.slice(reads)).toEqual(["task-5"]);
    await expect.poll(() => recheck.isEnabled()).toBe(true);
    expect(await interrupted.getByRole("alert").count()).toBe(0);
    expect(await prompt.inputValue()).toBe(newer);
    expect(creates.length).toBe(6);
    expect(errors).toEqual([]); expect(failures).toEqual([]);
    writeFileSync(resolve(output, "result.json"), JSON.stringify({ status: "passed", scope: "Actual App and Chromium/IndexedDB, controlled HTTP fixture; no database/provider execution claim", creates, observed, uploads, records, errors, failures }, null, 2));
  } catch (error) {
    await page.screenshot({ path: resolve(output, "failure.png") }); writeFileSync(resolve(output, "failure-dom.txt"), await page.locator("body").innerText()); throw error;
  } finally { releaseCandidates?.(); await browser.close(); await vite.close(); cleanup(); }
}, 120_000);
