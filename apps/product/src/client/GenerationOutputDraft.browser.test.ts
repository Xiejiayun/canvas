import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { BROWSER_TEST_MOUNT_TIMEOUT_MS, createIsolatedBrowserViteCache, startWarmBrowserViteServer } from "../test/browser-vite-harness";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");
const now = "2026-12-11T00:00:00.000Z";
interface OutputFixtureWindow {
  restoreStorage(): void;
  submitMode: "ack" | "hold" | "fail" | "void";
  submissions: Array<{ prompt: string; artifactKind?: string }>;
  resolveSubmission(value: unknown): void;
}

async function harness(name: string) {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const output = resolve(root, "../../output/generation-output-draft", name);
  mkdirSync(output, { recursive: true });
  const { cacheDir, cleanup } = createIsolatedBrowserViteCache(output);
  const user = { actorId: "output-owner", email: "output@example.invalid", displayName: "Output regression", authMethod: "development" };
  const access = { projectId: "project-output", actor: user, role: "owner", capabilities: { read: true, edit: true, comment: true, manageMembers: true } };
  const context = { id: "context-output", projectId: access.projectId, revisionNumber: 1, projectGoals: [], targetAudiences: [], brandVoice: [], semanticRationale: [], forbiddenPatterns: [], createdBy: user.actorId, createdAt: now,
    accessibilityPolicy: { minimumContrastRatio: 4.5, requireKeyboardNavigation: true, respectReducedMotion: true, minimumTargetSizePx: 44, requireAltText: true } };
  const fixture = `import React,{useRef}from'react';import{createRoot}from'react-dom/client';import{App}from'/src/client/App.tsx';
    import{CanvasAssistant}from'/src/client/WorkspaceShell.tsx';import{initialOperatorState}from'/src/client/operator-state.ts';
    import{createInitialWorkspaceState}from'/src/client/workspace-state.ts';import'/src/client/styles.css';
    const user=${JSON.stringify(user)},access=${JSON.stringify(access)},noop=()=>{};
    window.submissions=[];window.submitMode='ack';
    function Composer(){const inputRef=useRef(null);return React.createElement(CanvasAssistant,{state:{...createInitialWorkspaceState(),promptScope:'canvas'},operator:initialOperatorState,workspaceAccess:access,inputRef,dispatch:noop,
      onPrompt:value=>{window.submissions.push(value);if(window.submitMode==='fail')throw Error('Controlled output retention failure');if(window.submitMode==='void')return;if(window.submitMode==='hold')return new Promise(resolve=>window.resolveSubmission=resolve);return{retained:true};},
      onGenerateVariants:noop,onPreviewCandidate:noop,onApplyCandidate:noop,onRetryAgentTask:noop,onCancelAgentTask:noop,onInspectAgentArtifact:noop});}
    createRoot(document.getElementById('root')).render(location.pathname==='/composer'?React.createElement(Composer):React.createElement(App,{authUser:user,initialWorkspaceAccess:access}));`;
  const creations: Record<string, unknown>[] = [], generations: Record<string, unknown>[] = [];
  const canvases = new Map<string, Record<string, unknown>>();
  const control: { holdContext: boolean; contextHeld: boolean; releaseContext?: () => void } = { holdContext: false, contextHeld: false };
  const failures: string[] = [], errors: string[] = [];
  const vite = await startWarmBrowserViteServer({ root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
    plugins: [{ name: "output-draft-regression", resolveId(id) { if (id === "virtual:output-draft") return "\0output-draft"; }, load(id) { if (id === "\0output-draft") return fixture; }, configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        const url = new URL(request.url ?? "/", "http://127.0.0.1"), path = url.pathname;
        if (path === "/home" || path === "/composer") {
          response.setHeader("content-type", "text/html");
          response.end(await server.transformIndexHtml(path, '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"></head><body><div id="root"></div><script type="module" src="/@id/virtual:output-draft"></script></body></html>')); return;
        }
        if (!path.startsWith("/api/")) return next();
        response.setHeader("content-type", "application/json");
        const json = (body: unknown) => response.end(JSON.stringify(body));
        try {
          if (path === "/api/account/model-connection") { json({ connection: { protocol: "openai-responses", baseUrl: "http://127.0.0.1/controlled-fixture", model: "fixture", timeoutMs: 180000, hasApiKey: false, version: 1, verifiedAt: now, updatedAt: now } }); return; }
          if (path.endsWith("/context")) {
            if (control.holdContext) { control.holdContext = false; control.contextHeld = true; await new Promise<void>(done => { control.releaseContext = done; }); }
            json({ context }); return;
          }
          if (path.endsWith("/canvases") && request.method === "GET") { json({ canvases: [...canvases.values()] }); return; }
          if (path.endsWith("/workspace")) { const id = url.searchParams.get("boardId") ?? "board-output"; json({ boardId: id, board: { boardRevision: 1, contextRevisionId: context.id }, prototypes: [], ...(canvases.has(id) ? { canvas: canvases.get(id) } : {}) }); return; }
          if (request.method === "POST" && (path.endsWith("/canvases") || path.endsWith("/generations"))) {
            let source = ""; for await (const chunk of request) source += chunk.toString();
            const body = JSON.parse(source) as Record<string, unknown>;
            if (path.endsWith("/canvases")) {
              creations.push(body); const id = String(body["canvasId"]);
              const canvas = { ...body, projectId: access.projectId, prototypeCount: 0, createdAt: now, updatedAt: now }; canvases.set(id, canvas);
              response.statusCode = 201; json({ canvas }); return;
            }
            generations.push(body);
            // Deliberately fail model execution after local retention and canvas
            // admission: a stopped task must not impose its type on a new brief.
            response.statusCode = 502; json({ rejection: { code: "generation_native_quality_failed", message: "Controlled saved draft review failure" } }); return;
          }
          response.statusCode = 404; json({ rejection: { code: "fixture_endpoint_unused", message: "Outside this controlled browser fixture." } });
        } catch (error) { failures.push(String(error)); response.statusCode = 500; json({ rejection: { code: "fixture_error", message: String(error) } }); }
      });
    } }], server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } }, ["virtual:output-draft"]);
  const address = vite.httpServer!.address(); assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true, ...(process.env["BROWSER_EXECUTABLE_PATH"] ? { executablePath: process.env["BROWSER_EXECUTABLE_PATH"] } : {}) }).catch(async (error: unknown) => { await vite.close(); throw error; });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on("pageerror", (error: Error) => errors.push(error.message));
  return { page, output, creations, generations, control, errors, failures, url: `http://127.0.0.1:${address.port}`,
    async close() { control.releaseContext?.(); await browser.close(); await vite.close(); cleanup(); },
    async evidence() { await page.screenshot({ path: resolve(output, "result.png") }); writeFileSync(resolve(output, "result.json"), JSON.stringify({ scope: "Actual App/CanvasAssistant with controlled HTTP and acknowledgement fixtures; no live model", creations, generations, errors, failures }, null, 2)); },
  };
}

it("keeps explicit Home output for its retained request and uses Auto for the next brief", async () => {
  const test = await harness("home"), { page } = test;
  try {
    await page.goto(`${test.url}/home`, { waitUntil: "domcontentloaded", timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    const prompt = page.getByRole("textbox", { name: "Creation prompt", exact: true });
    await prompt.waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    const output = page.getByRole("combobox", { name: "Output type", exact: true });
    const create = page.getByRole("button", { name: "Create session", exact: true });
    const original = "创建一个3D的摩托车模型";
    await prompt.fill(original); await output.selectOption("poster");
    await page.evaluate(() => {
      const add = IDBObjectStore.prototype.add;
      (window as unknown as OutputFixtureWindow).restoreStorage = () => { IDBObjectStore.prototype.add = add; };
      IDBObjectStore.prototype.add = function () { throw new DOMException("Controlled output storage failure", "QuotaExceededError"); };
    });
    await create.click(); await page.getByText("Controlled output storage failure", { exact: true }).waitFor();
    expect(await output.inputValue()).toBe("poster"); expect(test.generations).toEqual([]);
    await page.evaluate(() => (window as unknown as OutputFixtureWindow).restoreStorage());
    await create.click(); await expect.poll(() => test.generations.length).toBe(1);
    expect(test.generations[0]).toMatchObject({ intent: original, kind: "poster" });
    await page.getByText("Controlled saved draft review failure", { exact: true }).first().waitFor();
    await page.getByRole("button", { name: "Back to sessions", exact: true }).click();
    expect(await output.inputValue()).toBe("poster"); expect(await prompt.inputValue()).toBe(original);
    // The unchanged draft remains a retry of the original request, including
    // its chosen output and canvas identity, even with surrounding whitespace.
    await prompt.fill(`  ${original}  `);
    expect(await output.inputValue()).toBe("poster");
    await create.click();
    await expect.poll(() => test.generations.length).toBe(2);
    expect(test.generations[1]).toEqual(test.generations[0]); expect(test.creations).toHaveLength(1);
    await page.getByText("Controlled saved draft review failure", { exact: true }).first().waitFor();
    await page.getByRole("button", { name: "Back to sessions", exact: true }).click();
    await prompt.fill("创建一个3D的摩托车模型，使用蓝色车身");
    expect(await output.inputValue()).toBe("auto"); await create.click();
    await expect.poll(() => test.generations.length).toBe(3);
    expect(test.generations[2]).toMatchObject({ kind: "scene" });
    await page.getByText("Controlled saved draft review failure", { exact: true }).first().waitFor();
    await page.getByRole("button", { name: "Back to sessions", exact: true }).click();
    // Whitespace edited while preparation is pending still describes the same
    // retained request. Its output must be consumed when that request is ready.
    const pendingBrief = "创建一张等待准备的摩托车海报";
    await prompt.fill(pendingBrief); await output.selectOption("poster");
    test.control.holdContext = true; test.control.contextHeld = false;
    await create.click(); await expect.poll(() => test.control.contextHeld).toBe(true);
    await prompt.fill(`  ${pendingBrief}  `);
    test.control.releaseContext!(); await expect.poll(() => test.generations.length).toBe(4);
    expect(test.generations[3]).toMatchObject({ intent: pendingBrief, kind: "poster" });
    await page.getByText("Controlled saved draft review failure", { exact: true }).first().waitFor();
    await page.getByRole("button", { name: "Back to sessions", exact: true }).click();
    expect(await prompt.inputValue()).toBe(`  ${pendingBrief}  `); expect(await output.inputValue()).toBe("poster");
    await prompt.fill("创建一个3D的摩托车模型，使用红色车身");
    expect(await output.inputValue()).toBe("auto"); await create.click();
    await expect.poll(() => test.generations.length).toBe(5);
    expect(test.generations[4]).toMatchObject({ kind: "scene" });
    await page.getByText("Controlled saved draft review failure", { exact: true }).first().waitFor();
    await page.getByRole("button", { name: "Back to sessions", exact: true }).click();
    // A previous acknowledgement must not erase a newer choice made while its
    // context/retention work was pending.
    await prompt.fill("创建一张摩托车海报"); await output.selectOption("poster");
    test.control.holdContext = true; test.control.contextHeld = false;
    await create.click(); await expect.poll(() => test.control.contextHeld).toBe(true);
    await prompt.fill("另一份新的三维场景需求"); await output.selectOption("scene");
    test.control.releaseContext!(); await expect.poll(() => test.generations.length).toBe(6);
    expect(test.generations[5]).toMatchObject({ intent: "创建一张摩托车海报", kind: "poster" });
    await page.getByText("Controlled saved draft review failure", { exact: true }).first().waitFor();
    await page.getByRole("button", { name: "Back to sessions", exact: true }).click();
    expect(await prompt.inputValue()).toBe("另一份新的三维场景需求"); expect(await output.inputValue()).toBe("scene");
    expect(test.errors).toEqual([]); expect(test.failures).toEqual([]); await test.evidence();
  } catch (error) { await test.evidence(); throw error; } finally { await test.close(); }
}, 90_000);

it("resets only an acknowledged unchanged Canvas output and preserves failed or newer drafts", async () => {
  const test = await harness("composer"), { page } = test;
  try {
    await page.goto(`${test.url}/composer`, { waitUntil: "domcontentloaded", timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    const prompt = page.locator('textarea[name="canvas-prompt"]'), send = page.getByRole("button", { name: "Send prompt", exact: true });
    await prompt.waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    const output = page.locator('.chatbox-options select[aria-label="Output type"]');
    await page.getByLabel("Generation options", { exact: true }).click(); await output.selectOption("poster"); await prompt.fill("创建摩托车海报");
    await page.evaluate(() => { (window as unknown as OutputFixtureWindow).submitMode = "fail"; });
    await send.click(); await page.getByText("Controlled output retention failure", { exact: true }).waitFor();
    expect(await output.inputValue()).toBe("poster");
    await page.evaluate(() => { (window as unknown as OutputFixtureWindow).submitMode = "void"; });
    await send.click(); await expect.poll(async () => await send.isEnabled()).toBe(true); expect(await output.inputValue()).toBe("poster");
    await page.evaluate(() => { (window as unknown as OutputFixtureWindow).submitMode = "hold"; });
    await send.click(); await expect.poll(async () => await send.isDisabled()).toBe(true);
    await page.getByLabel("Generation options", { exact: true }).click(); await output.selectOption("scene"); await prompt.fill("下一份独立3D需求");
    await page.evaluate(() => (window as unknown as OutputFixtureWindow).resolveSubmission({ retained: true }));
    await expect.poll(async () => await send.isEnabled()).toBe(true);
    expect(await output.inputValue()).toBe("scene"); expect(await prompt.inputValue()).toBe("下一份独立3D需求");
    await page.evaluate(() => { (window as unknown as OutputFixtureWindow).submitMode = "ack"; });
    await send.click(); await expect.poll(async () => await prompt.inputValue()).toBe("");
    expect(await output.inputValue()).toBe("auto");
    expect((await page.evaluate(() => (window as unknown as OutputFixtureWindow).submissions)).at(-1)).toMatchObject({ prompt: "下一份独立3D需求", artifactKind: "scene" });
    expect(test.errors).toEqual([]); expect(test.failures).toEqual([]); await test.evidence();
  } catch (error) { await test.evidence(); throw error; } finally { await test.close(); }
}, 90_000);
