import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { expect, it } from "vitest";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");

function removeTestCache(cacheDir: string, cacheRoot: string) {
  if (dirname(cacheDir) !== cacheRoot) throw new Error("Vite cache escaped cleanup directory");
  rmSync(cacheDir, { recursive: true, force: true });
}

it("keeps review-ready, limited and manually continued history distinct in the actual App after reload", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const output = resolve(root, "../../output/generation-review-state/browser");
  const cacheRoot = resolve(root, "node_modules/.cache/generation-completion-tests");
  mkdirSync(output, { recursive: true }); mkdirSync(cacheRoot, { recursive: true });
  const cacheDir = mkdtempSync(resolve(cacheRoot, "vite-"));
  const code = `import React from'react';import{createRoot}from'react-dom/client';import{App}from'/src/client/App.tsx';
    import{createDiagramPrototype}from'/src/client/model.ts';import{createLlmProductAdapter}from'/src/client/product-adapter.ts';import{parseGenerationProgress}from'/src/client/generation-progress.ts';import'/src/client/styles.css';
    const steps=['native-create','native-validate','native-render','native-quality'].map((id,index)=>({id,label:['生成可编辑海报','校验作品内容','检查导出与文字','评审实际画面'][index],status:'complete'}));
    const ready=parseGenerationProgress({steps,sources:[],warnings:[{code:'generation_native_human_review_required',message:'private-provider-text',stepId:'native-quality'}]});
    const limited={...ready,warnings:[...ready.warnings,{code:'generation_web_search_incomplete',message:'Web search did not complete.',stepId:'search'}],steps:[...steps,{id:'search',label:'Search references',status:'skipped'}]};
    const manual={...ready,steps:steps.map(step=>step.id==='native-quality'?{...step,status:'failed'}:step),warnings:[{code:'generation_native_manual_takeover',message:'Manual editing was requested. Unfinished checks have not been completed.'}]};
    const snapshot={projectId:'review-state',projectName:'Review states',intent:'Review saved work',prototypes:[createDiagramPrototype('existing','Existing diagram',{x:0,y:0})],conversations:[ready,limited,manual].map((generationProgress,index)=>({id:'recorded-'+index,role:'assistant',text:['Reviewable draft','Draft with unavailable research','Draft saved for manual continuation'][index],createdAt:'2026-11-04T00:00:00.000Z',generationProgress}))};
    const adapter={...createLlmProductAdapter(),loadWorkspace:async()=>snapshot};window.pageIdentity=crypto.randomUUID();
    createRoot(document.getElementById('root')).render(React.createElement(App,{initialSnapshot:snapshot,adapter}));`;
  const vite = await createServer({ root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
    plugins: [{ name: "generation-completion-test", resolveId(id) { if (id === "virtual:generation-completion-test") return "\0generation-completion-test"; }, load(id) { if (id === "\0generation-completion-test") return code; },
      configureServer(server) { server.middlewares.use(async (request, response, next) => {
        if (request.url?.startsWith("/api/")) { response.setHeader("content-type", "application/json"); response.end("{}"); return; }
        // App persists its view in the query string; reload must serve that same route.
        if (new URL(request.url ?? "/", "http://127.0.0.1").pathname !== "/test") return next();
        response.setHeader("content-type", "text/html"); response.end(await server.transformIndexHtml("/test", '<!doctype html><html lang="zh"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><title>Generation review states</title></head><body><div id="root"></div><script type="module" src="/@id/virtual:generation-completion-test"></script></body></html>'));
      }); } }], server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } });
  let browser: { close(): Promise<void> } | undefined;
  try {
    await vite.listen(); const address = vite.httpServer!.address(); if (!address || typeof address === "string") throw new Error("Missing test port");
    const launchedBrowser = await chromium.launch({ headless: true, ...(process.env.BROWSER_EXECUTABLE_PATH ? { executablePath: process.env.BROWSER_EXECUTABLE_PATH } : {}) });
    browser = launchedBrowser;
    const page = await launchedBrowser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${address.port}/test`);
    const records = page.locator(".canvas-assistant .assistant-review"), ready = records.nth(0), limited = records.nth(1), manual = records.nth(2);
    await ready.locator("summary").getByText("Ready for your review", { exact: true }).waitFor({ timeout: 60_000 });
    const check = async () => {
      expect(await records.count()).toBe(3);
      expect(await ready.locator("summary").innerText()).toContain("Ready for your review");
      expect(await ready.getByRole("status", { name: "Generation warnings", exact: true }).count()).toBe(0);
      expect(await ready.getByRole("status", { name: "Review before use", exact: true }).innerText()).toContain("Your final acceptance is still needed");
      expect(await limited.locator("summary").innerText()).toContain("Completed with warnings");
      expect(await limited.getByRole("status", { name: "Generation warnings", exact: true }).innerText()).toContain("Web search did not complete");
      expect(await limited.getByRole("status", { name: "Review before use", exact: true }).count()).toBe(1);
      expect(await manual.locator("summary").innerText()).toContain("Saved for manual editing");
      expect(await manual.locator("li.failed").innerText()).toContain("评审实际画面");
      expect(await manual.getByRole("status", { name: "Review before use", exact: true }).count()).toBe(0);
      expect(await page.locator("body").innerText()).not.toContain("private-provider-text");
    };
    await check();
    await ready.scrollIntoViewIfNeeded();
    await page.screenshot({ path: resolve(output, "01-review-ready.png") });
    await limited.scrollIntoViewIfNeeded();
    await page.screenshot({ path: resolve(output, "02-real-warning.png") });
    await manual.scrollIntoViewIfNeeded();
    await page.screenshot({ path: resolve(output, "03-manual-takeover.png") });
    await ready.locator("summary").focus(); await page.keyboard.press("Enter");
    expect(await ready.getAttribute("open")).toBeNull();
    await page.keyboard.press("Enter"); expect(await ready.getAttribute("open")).not.toBeNull();
    const identity = await page.evaluate("window.pageIdentity");
    const reloaded = await page.reload(); expect(reloaded?.status()).toBe(200);
    await ready.locator("summary").getByText("Ready for your review", { exact: true }).waitFor({ timeout: 60_000 });
    expect(await page.evaluate("window.pageIdentity")).not.toBe(identity); await check();
    await page.setViewportSize({ width: 700, height: 900 });
    await page.keyboard.press("Control+k");
    await ready.scrollIntoViewIfNeeded();
    expect(await ready.evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.screenshot({ path: resolve(output, "04-review-ready-narrow.png") });
    expect(errors).toEqual([]);
    writeFileSync(resolve(output, "result.json"), JSON.stringify({ passed: true, scope: "Actual App with recorded-progress fixtures and in-memory adapter; no backend durability or live model quality claim", errors, keyboardDisclosure: true, reloaded: true, narrowWidth: 700 }, null, 2));
  } finally {
    try { await browser?.close(); } finally { await vite.close();
      removeTestCache(cacheDir, cacheRoot);
    }
  }
}, 180_000);
