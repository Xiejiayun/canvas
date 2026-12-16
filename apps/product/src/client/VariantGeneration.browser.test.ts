import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { BROWSER_TEST_MOUNT_TIMEOUT_MS, createIsolatedBrowserViteCache, startWarmBrowserViteServer } from "../test/browser-vite-harness";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");
const now = "2026-11-03T00:00:00.000Z";
const source = '<!doctype html><html><head><title>Museum visit</title></head><body><h1>Material Futures</h1><p>Gallery Street</p></body></html>';
function revision(id: string, purpose = "design") {
  return { revisionId: `${id}-r1`, revisionNumber: 1, status: "draft", document: {
    schemaVersion: 1, kind: "html", prototypeId: id, name: id === "source-1" ? "Museum visit" : id === "source-2" ? "Gallery guide" : id,
    preset: "web", purpose, entrypoint: "index.html", defaultViewport: { width: 360, height: 320 },
    files: [{ path: "index.html", content: source }], createdAt: now, updatedAt: now,
  } };
}

it("keeps saved Design purpose and rejects duplicate, stale and unsaved variant requests through the actual App", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const generations: Record<string, unknown>[] = [], saves: Record<string, unknown>[] = [];
  const modelGates: Array<() => void> = [];
  let holdModels = false, releaseSave: (() => void) | undefined, modelRequests = 0;
  const context = { id: "context-1", projectId: "project-1", revisionNumber: 1, projectGoals: ["Design a museum visit page"], targetAudiences: ["Museum visitors"], brandVoice: ["Clear"], semanticRationale: [],
    accessibilityPolicy: { minimumContrastRatio: 4.5, requireKeyboardNavigation: true, respectReducedMotion: true, minimumTargetSizePx: 44, requireAltText: true }, forbiddenPatterns: [], createdBy: "owner", createdAt: now };
  const fixture = `import React from'react';import{createRoot}from'react-dom/client';import{App}from'/src/client/App.tsx';import{createHttpProductAdapter,prototypeFromRevisionResponse}from'/src/client/product-adapter.ts';import'/src/client/styles.css';
    const prototypes=${JSON.stringify([revision("source-1"), revision("source-2")])}.map((item,index)=>({...prototypeFromRevisionResponse(item),x:index*500,y:0}));
    const initialSnapshot={projectId:'project-1',boardId:'board-1',boardRevision:1,contextRevisionId:'context-1',projectName:'Museum design',intent:'Museum visit',prototypes,conversations:[]};
    createRoot(document.getElementById('root')).render(React.createElement(App,{initialSnapshot,adapter:createHttpProductAdapter({projectId:'project-1',boardId:'board-1'})}));`;
  const cacheRoot = resolve(root, "node_modules/.cache/variant-generation-tests");
  const { cacheDir, cleanup } = createIsolatedBrowserViteCache(cacheRoot);
  onTestFinished(cleanup);
  const vite = await startWarmBrowserViteServer({ root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
    plugins: [{ name: "variant-generation-test", resolveId(id) { if (id === "virtual:variant-generation-test") return "\0variant-generation-test"; }, load(id) { if (id === "\0variant-generation-test") return fixture; },
      configureServer(server) { server.middlewares.use(async (request, response, next) => {
        const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
        if (path === "/test") { response.setHeader("content-type", "text/html"); response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><title>Variant generation</title><link rel="icon" href="data:,"></head><body><div id="root"></div><script type="module" src="/@id/virtual:variant-generation-test"></script></body></html>')); return; }
        if (!path.startsWith("/api/")) return next();
        response.setHeader("content-type", "application/json");
        if (path.endsWith("/context")) { response.end(JSON.stringify({ context })); return; }
        if (path.endsWith("/workflow-models")) {
          modelRequests++;
          if (holdModels) await new Promise<void>(resolve => { modelGates.push(resolve); });
          response.end(JSON.stringify({ schemaVersion: 2, projectId: "project-1", models: [1, 2].map(index => ({ providerId: "fixture", modelId: `model-${index}`, displayName: `Model ${index}` })), capabilities: { imageGeneration: { enabled: false } } })); return;
        }
        if (request.method === "POST") {
          let text = ""; for await (const chunk of request) text += chunk.toString();
          const body = JSON.parse(text) as Record<string, unknown>;
          if (path.endsWith("/generations")) {
            generations.push(body);
            response.end(JSON.stringify({ boardId: "board-1", boardRevision: 10 + generations.length, contextRevisionId: "context-1", drafts: [{ generationId: `generation-${generations.length}`, revision: revision(`variant-${generations.length}`, String(body["purpose"] ?? "prototype")), placement: { elementId: `variant-element-${generations.length}`, transform: body["anchor"], width: 360, height: 320 } }] })); return;
          }
          if (path.endsWith("/drafts/source-1-r1/save")) {
            saves.push(body);
            await new Promise<void>(resolve => { releaseSave = resolve; });
            response.end(JSON.stringify({ boardId: "board-1", boardRevision: 2, contextRevisionId: "context-1", draft: { revisionId: "source-1-r2", revisionNumber: 2, status: "draft", document: body["document"] } })); return;
          }
        }
        response.statusCode = 404; response.end(JSON.stringify({ rejection: { code: "fixture_endpoint_unused", message: "Outside this browser regression." } }));
      }); },
    }], server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } }, ["virtual:variant-generation-test"]);
  const address = vite.httpServer!.address();
  if (!address || typeof address === "string") throw new Error("Test server has no port.");
  const executablePath = process.env["BROWSER_EXECUTABLE_PATH"] || undefined;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }).catch(async (error: unknown) => { await vite.close(); throw error; });
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1100 } });
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    const options = page.getByLabel("Generation options", { exact: true });
    const variants = page.getByRole("button", { name: "2 variants", exact: true });
    const output = resolve(root, "../../output/variant-generation-browser"); mkdirSync(output, { recursive: true });
    await page.goto(`http://127.0.0.1:${address.port}/test?view=canvas`, { waitUntil: "domcontentloaded", timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    await options.waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    await options.click(); await variants.click();
    await expect.poll(() => generations.length, { timeout: 10_000 }).toBe(2);
    expect(generations.map(body => ({ purpose: body["purpose"], base: body["variantBaseRevisionId"] }))).toEqual([
      { purpose: "design", base: "source-1-r1" }, { purpose: "design", base: "source-1-r1" },
    ]);
    await page.getByText("variant-2 is ready on independent Model 2 lineage.", { exact: true }).waitFor();
    expect(await page.getByText("Generation stopped", { exact: true }).count()).toBe(0);

    await page.reload({ waitUntil: "domcontentloaded" });
    generations.length = 0; modelRequests = 0; holdModels = true;
    await options.click();
    // Both events occur before React can disable the button: the callback itself
    // must protect the model lookup and generation admission.
    await variants.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
    await expect.poll(() => modelGates.length).toBe(1);
    await expect.poll(() => variants.isDisabled()).toBe(true);
    expect(modelRequests).toBe(1);
    await options.click();
    await page.locator('[data-prototype="source-2"] .prototype-chrome').click();
    modelGates.shift()!();
    await page.getByText("The source or Canvas changed while models were loading. Choose the saved source and try again.", { exact: true }).waitFor();
    expect(generations).toHaveLength(0);

    await page.locator('[data-prototype="source-1"] .prototype-chrome').click();
    await options.click(); await variants.click();
    await expect.poll(() => modelGates.length).toBe(1);
    await options.click();
    await page.getByRole("button", { name: "Edit App", exact: true }).click();
    const editor = page.getByRole("region", { name: "App editor", exact: true });
    await editor.getByRole("button", { name: "Source", exact: true }).click();
    await editor.getByRole("textbox", { name: "Source for index.html", exact: true }).fill(source.replace("Material Futures", "Saved museum direction"));
    await editor.getByRole("button", { name: "Ask Canvas", exact: true }).click();
    await options.click();
    await expect.poll(() => variants.isDisabled()).toBe(true);
    await page.getByText("Save or reset the open editor before creating variants.", { exact: true }).waitFor();
    modelGates.shift()!();
    await expect.poll(() => page.getByText("The source or Canvas changed while models were loading. Choose the saved source and try again.", { exact: true }).count()).toBe(2);
    expect(await page.getByText("Needs attention", { exact: true }).count()).toBe(2);
    expect(generations).toHaveLength(0);
    await page.screenshot({ path: resolve(output, "unsaved-source.png") });

    await options.click();
    await editor.getByRole("button", { name: "Save source", exact: true }).click();
    await expect.poll(() => saves.length).toBe(1);
    await options.click();
    await expect.poll(() => variants.isDisabled()).toBe(true);
    await page.getByText("Wait until Canvas changes are saved before creating variants.", { exact: true }).waitFor();
    expect(modelRequests).toBe(2);
    releaseSave!();
    await expect.poll(() => variants.isEnabled()).toBe(true);
    holdModels = false;
    await variants.click();
    await expect.poll(() => generations.length, { timeout: 10_000 }).toBe(2);
    expect(generations.map(body => ({ purpose: body["purpose"], base: body["variantBaseRevisionId"] }))).toEqual([
      { purpose: "design", base: "source-1-r2" }, { purpose: "design", base: "source-1-r2" },
    ]);
    expect(JSON.stringify(saves[0])).toContain("Saved museum direction");
    await page.getByText("variant-2 is ready on independent Model 2 lineage.", { exact: true }).waitFor();
    expect(await page.getByText("Generation stopped", { exact: true }).count()).toBe(0);
    expect(await editor.count()).toBe(0);
    await expect.poll(() => page.locator('[data-prototype="variant-element-1"], [data-prototype="variant-element-2"]').count()).toBe(2).catch(async (error: unknown) => {
      await page.screenshot({ path: resolve(output, "final-placement-diagnostic.png") });
      throw new Error(`${String(error)}\n${JSON.stringify({ errors, surfaces: await page.locator('[data-prototype]').evaluateAll((elements: HTMLElement[]) => elements.map(element => ({ id: element.dataset["prototype"], text: element.innerText.slice(0, 100) }))), nodes: await page.locator('.react-flow__node').evaluateAll((elements: HTMLElement[]) => elements.map(element => ({ id: element.dataset["id"], text: element.innerText.slice(0, 100) }))), body: await page.locator('body').innerText() })}`);
    });
    expect(errors).toEqual([]);
    await page.screenshot({ path: resolve(output, "saved-design-variants.png") });
  } finally { modelGates.splice(0).forEach(release => release()); releaseSave?.(); await browser.close(); await vite.close(); }
}, 90_000);
