import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { BROWSER_TEST_MOUNT_TIMEOUT_MS, createIsolatedBrowserViteCache, startWarmBrowserViteServer } from "../test/browser-vite-harness";
import { createDeskDocument } from "@societas/scene-core";
import { initialPosterScene } from "@societas/poster-core";

const { chromium, firefox } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");
const now = "2026-10-30T00:00:00.000Z";
const firefoxSmoke = process.env["CANVAS_NATIVE_FIREFOX_SMOKE"] === "1";
it(firefoxSmoke ? "loads, saves and reopens compiled native editors in Firefox after the Chromium lifecycle gate" : "releases every Scene context over twenty editor cycles and supports compact saved/read-only editing", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url)), output = resolve(root, firefoxSmoke ? "../../output/native-firefox" : "../../output/native-lifecycle"); mkdirSync(output, { recursive: true });
  const scene = { schemaVersion: 1, kind: "scene", prototypeId: "scene", name: "Lifecycle Scene", createdAt: now, updatedAt: now, content: createDeskDocument() };
  const poster = { schemaVersion: 1, kind: "poster", prototypeId: "poster", name: "Lifecycle Poster", createdAt: now, updatedAt: now, content: { format: "canvas-poster/1", scene: initialPosterScene(), resources: {} } };
  const node = Object.entries(scene.content.scene.nodes).find(([, value]) => value.kind === "primitive")!;
  const code = `import React,{useState}from'react';import{createRoot}from'react-dom/client';import{NativeArtifactHost}from'/src/client/NativeArtifactHost.tsx';import{createBrowserNativeDraftStore}from'/src/client/native-artifact-drafts.ts';import'/src/client/styles.css';
    const docs={scene:${JSON.stringify(scene)},poster:${JSON.stringify(poster)}},heads={scene:1,poster:1},store=createBrowserNativeDraftStore();window.savedCount=0;
    const port={stage:async()=>{throw Error('No uploads in lifecycle fixture')},read:async()=>{throw Error('No external resources in lifecycle fixture')},mutate:async mutation=>{if(mutation.operation!=='save')throw Error('Expected save');const kind=mutation.document.kind,n=++heads[kind],revisionId='r'+n;docs[kind]=structuredClone(mutation.document);window.savedCount++;return{schemaVersion:1,mutationId:mutation.mutationId,operation:'save',replayed:false,changed:true,transactionId:'tx'+n,boardRevision:n,placement:{id:kind+'-placement',artifactId:kind,artifactRevisionId:revisionId,elementRevision:n},revision:{artifactId:kind,projectId:'project',revisionId,revisionNumber:n,status:'kept',contentHash:'hash',createdBy:'actor',createdAt:'${now}',document:docs[kind]}}}};
    function Test(){const[active,setActive]=useState(null),[readOnly,setReadOnly]=useState(false),[revision,setRevision]=useState(0);window.readonly=value=>setReadOnly(value);window.savedDocs=docs;return React.createElement(React.Fragment,null,React.createElement('button',{onClick:()=>setActive('scene')},'Open Scene test'),React.createElement('button',{onClick:()=>setActive('poster')},'Open Poster test'),active&&React.createElement(NativeArtifactHost,{key:active,sessionKey:'lifecycle',scope:{actorId:'actor',projectId:'project',boardId:'board',placementId:active+'-placement',artifactId:active},document:docs[active],target:{placementId:active+'-placement',artifactId:active,revisionId:'r'+heads[active],elementRevision:heads[active]},expectedHeadRevisionId:'r'+heads[active],readOnly,store,port,onSaved:()=>setRevision(revision+1),onClose:()=>setActive(null)}));}createRoot(document.getElementById('root')).render(React.createElement(Test));`;
  const cacheRoot = resolve(root, "node_modules/.cache/native-lifecycle-tests");
  const { cacheDir, cleanup } = createIsolatedBrowserViteCache(cacheRoot);
  onTestFinished(cleanup);
  const vite = await startWarmBrowserViteServer({ root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" }, plugins: [{ name: "native-lifecycle", resolveId(id) { if (id === "virtual:native-lifecycle") return "\0native-lifecycle"; }, load(id) { if (id === "\0native-lifecycle") return code; }, configureServer(server) { server.middlewares.use(async (request, response, next) => {
    if (request.url !== "/test") return next(); response.setHeader("content-type", "text/html"); response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><title>Native lifecycle</title><link rel="icon" href="data:,"></head><body><div id="root"></div><script type="module" src="/@id/virtual:native-lifecycle"></script></body></html>'));
  }); } }], server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } }, ["virtual:native-lifecycle"]);
  const address = vite.httpServer!.address(); if (!address || typeof address === "string") throw new Error("Missing test port");
  const browser = await chromium.launch({ headless: true, args: ["--use-angle=swiftshader-webgl", "--enable-unsafe-swiftshader"] });
  const report: { browser: string; renderer: string; scope: string; firefoxInstalled: boolean; cycles: Array<{ cycle: number; activeAfterClose: number; created: number; openMs: number; closeMs: number }>; frameIntervalsMs: number[]; frameP95Ms?: number; errors: string[]; checks: string[] } = { browser: await browser.version(), renderer: "Chromium SwiftShader WebGL2", scope: "Actual compiled native editors in Product NativeArtifactHost; in-memory mutation fixture with real IndexedDB drafts. Hosted-runner timing, not a dedicated-machine performance budget.", firefoxInstalled: existsSync(firefox.executablePath()), cycles: [], frameIntervalsMs: [], errors: [], checks: [] };
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }); page.on("pageerror", (error: Error) => report.errors.push(error.message));
    await page.addInitScript(`(() => {const contexts=new Set(),get=HTMLCanvasElement.prototype.getContext;let created=0,draws=0;HTMLCanvasElement.prototype.getContext=function(...args){const result=get.apply(this,args);if((args[0]==='webgl2'||args[0]==='webgl'||args[0]==='experimental-webgl')&&result&&!contexts.has(result)){contexts.add(result);created++;for(const name of ['drawElements','drawArrays','drawElementsInstanced','drawArraysInstanced']){const method=result[name];if(method)result[name]=function(...params){draws++;return method.apply(this,params)}}}return result};window.contextMetrics=()=>({created,draws,active:[...contexts].filter(value=>!value.isContextLost()).length});window.rafIntervals=[];let last;const frame=t=>{if(last!==undefined)window.rafIntervals.push(t-last);last=t;requestAnimationFrame(frame)};requestAnimationFrame(frame)})()`);
    await page.goto(`http://127.0.0.1:${address.port}/test`, { waitUntil: "domcontentloaded", timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    await page.getByRole("button", { name: "Open Scene test", exact: true }).waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    for (let cycle = 1; cycle <= 20; cycle++) {
      const before = await page.evaluate("window.contextMetrics()"), start = await page.evaluate("performance.now()");
      await page.getByRole("button", { name: "Open Scene test", exact: true }).click(); await page.getByTestId("scene-editor").waitFor({ timeout: 60000 });
      await page.waitForFunction((draws: number) => (window as unknown as { contextMetrics(): { draws: number } }).contextMetrics().draws > draws, before.draws);
      expect(await page.locator(".native-artifact-host").count()).toBe(1); expect(await page.locator(".canvas-scene-editor .viewport canvas").count()).toBe(1);
      const ready = await page.evaluate("performance.now()");
      await page.getByRole("button", { name: "关闭", exact: true }).click(); await page.locator(".native-artifact-host").waitFor({ state: "detached" });
      const closed = await page.evaluate("performance.now()"), metrics = await page.evaluate("window.contextMetrics()");
      report.cycles.push({ cycle, activeAfterClose: metrics.active, created: metrics.created, openMs: ready - start, closeMs: closed - ready });
      expect(metrics.active, `WebGL contexts retained after Scene close ${cycle}`).toBe(0);
    }
    report.checks.push("20 real Scene open/draw/close cycles, one active editor, zero retained active WebGL contexts after each close");
    await page.setViewportSize({ width: 540, height: 850 }); await page.getByRole("button", { name: "Open Scene test", exact: true }).click(); await page.getByTestId("scene-editor").waitFor();
    await page.getByRole("button", { name: "对象", exact: true }).click(); await page.getByRole("button", { name: `选择 ${node[1].name}`, exact: true }).click();
    await page.getByRole("button", { name: "收起对象树", exact: true }).click(); await page.getByRole("button", { name: "属性", exact: true }).click();
    await page.getByLabel("对象名称", { exact: true }).fill("窄屏保存对象"); await page.getByRole("button", { name: "收起属性面板", exact: true }).click();
    await page.getByRole("button", { name: "保存版本", exact: true }).click(); await page.waitForFunction("window.savedCount===1");
    await page.getByRole("button", { name: "关闭", exact: true }).click(); await page.evaluate("window.readonly(true)");
    await page.getByRole("button", { name: "Open Scene test", exact: true }).click(); await page.getByTestId("scene-editor").waitFor();
    await page.getByRole("button", { name: "对象", exact: true }).click(); await page.getByRole("button", { name: "选择 窄屏保存对象", exact: true }).click();
    await page.getByRole("button", { name: "收起对象树", exact: true }).click(); await page.getByRole("button", { name: "属性", exact: true }).click();
    expect(await page.getByLabel("对象名称", { exact: true }).isDisabled()).toBe(true); expect(await page.getByRole("button", { name: "保存版本", exact: true }).count()).toBe(0);
    await page.screenshot({ path: resolve(output, "compact-scene-readonly.png") }); await page.getByRole("button", { name: "关闭", exact: true }).click();
    report.checks.push("540px compact Scene properties save through host, reopen preserved value, read-only fields disabled and no save action");
    await page.evaluate("window.readonly(false)"); await page.getByRole("button", { name: "Open Poster test", exact: true }).click(); await page.getByTestId("poster-editor").waitFor({ timeout: 60000 });
    expect(await page.locator(".native-artifact-host").count()).toBe(1); expect(await page.getByTestId("scene-editor").count()).toBe(0);
    await page.getByRole("button", { name: "关闭", exact: true }).click();
    report.frameIntervalsMs = await page.evaluate("window.rafIntervals"); const sorted = [...report.frameIntervalsMs].sort((a, b) => a - b); report.frameP95Ms = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * .95))];
    expect(report.errors).toEqual([]); report.checks.push("Scene-to-Poster editor switching keeps only one native editor mounted");
    if (firefoxSmoke) {
      if (!report.firefoxInstalled) throw new Error("Firefox smoke requested, but the Playwright Firefox executable is not installed.");
      const firefoxBrowser = await firefox.launch({ headless: true }).catch((error: unknown) => {
        writeFileSync(resolve(output, "firefox-report.json"), JSON.stringify({ status: "browser_launch_failed", executablePath: firefox.executablePath(), webgl2: "not probed", checks: [], error: error instanceof Error ? error.message : String(error) }, null, 2));
        throw error;
      });
      const firefoxReport = { browser: await firefoxBrowser.version(), scope: report.scope, webgl2: false, renderer: "unavailable", sceneDrawCalls: 0, checks: [] as string[], errors: [] as string[] };
      try {
        const firefoxPage = await firefoxBrowser.newPage({ viewport: { width: 1440, height: 1000 } });
        firefoxPage.on("pageerror", (error: Error) => firefoxReport.errors.push(error.message));
        await firefoxPage.addInitScript(`(() => {const get=HTMLCanvasElement.prototype.getContext;window.sceneDrawCalls=0;HTMLCanvasElement.prototype.getContext=function(...args){const result=get.apply(this,args);if(args[0]==='webgl2'&&result){for(const name of ['drawElements','drawArrays','drawElementsInstanced','drawArraysInstanced']){const method=result[name];if(method)result[name]=function(...params){window.sceneDrawCalls++;return method.apply(this,params)}}}return result}})()`);
        await firefoxPage.goto(`http://127.0.0.1:${address.port}/test`, { waitUntil: "domcontentloaded" });
        const graphics = await firefoxPage.evaluate(() => {
          const context = document.createElement("canvas").getContext("webgl2");
          if (!context) return { webgl2: false, renderer: "unavailable" };
          const extension = context.getExtension("WEBGL_debug_renderer_info");
          const renderer = String(context.getParameter(extension ? extension.UNMASKED_RENDERER_WEBGL : context.RENDERER));
          context.getExtension("WEBGL_lose_context")?.loseContext();
          return { webgl2: true, renderer };
        });
        Object.assign(firefoxReport, graphics);
        await firefoxPage.getByRole("button", { name: "Open Poster test", exact: true }).click();
        await firefoxPage.getByTestId("poster-editor").waitFor({ timeout: 60000 });
        await firefoxPage.getByLabel("页面名称", { exact: true }).fill("Firefox saved Poster");
        await firefoxPage.locator(".canvas-poster-editor").focus();
        await firefoxPage.locator(".native-artifact-host__toolbar").getByRole("button", { name: "保存版本", exact: true }).click();
        await firefoxPage.waitForFunction("window.savedCount===1");
        await firefoxPage.getByRole("button", { name: "关闭", exact: true }).click();
        await firefoxPage.getByRole("button", { name: "Open Poster test", exact: true }).click();
        await firefoxPage.getByTestId("poster-editor").waitFor();
        expect(await firefoxPage.getByLabel("页面名称", { exact: true }).inputValue()).toBe("Firefox saved Poster");
        await firefoxPage.screenshot({ path: resolve(output, "firefox-poster-saved.png") });
        await firefoxPage.getByRole("button", { name: "关闭", exact: true }).click();
        firefoxReport.checks.push("Compiled Poster loads, edits, saves through NativeArtifactHost and reopens the saved value");
        await firefoxPage.getByRole("button", { name: "Open Scene test", exact: true }).click();
        await firefoxPage.getByTestId("scene-editor").waitFor({ timeout: 60000 });
        if (graphics.webgl2) await firefoxPage.waitForFunction("window.sceneDrawCalls>0");
        await firefoxPage.getByRole("button", { name: `选择 ${node[1].name}`, exact: true }).click();
        await firefoxPage.getByLabel("对象名称", { exact: true }).fill("Firefox saved Scene");
        await firefoxPage.locator(".native-artifact-host__toolbar").getByRole("button", { name: "保存版本", exact: true }).click();
        await firefoxPage.waitForFunction("window.savedCount===2");
        await firefoxPage.getByRole("button", { name: "关闭", exact: true }).click();
        await firefoxPage.getByRole("button", { name: "Open Scene test", exact: true }).click();
        await firefoxPage.getByTestId("scene-editor").waitFor();
        await firefoxPage.getByRole("button", { name: "选择 Firefox saved Scene", exact: true }).click();
        expect(await firefoxPage.getByLabel("对象名称", { exact: true }).inputValue()).toBe("Firefox saved Scene");
        firefoxReport.sceneDrawCalls = await firefoxPage.evaluate("window.sceneDrawCalls");
        await firefoxPage.screenshot({ path: resolve(output, "firefox-scene-saved.png") });
        await firefoxPage.getByRole("button", { name: "关闭", exact: true }).click();
        firefoxReport.checks.push("Compiled Scene loads, edits, saves through NativeArtifactHost and reopens the saved value");
        firefoxReport.checks.push(graphics.webgl2 ? "Real WebGL2 Scene draw calls observed" : "Headless Firefox has no WebGL2; Scene rendering is not verified");
        expect(firefoxReport.errors).toEqual([]);
      } finally { writeFileSync(resolve(output, "firefox-report.json"), JSON.stringify(firefoxReport, null, 2)); await firefoxBrowser.close(); }
    }
  } finally { writeFileSync(resolve(output, "report.json"), JSON.stringify(report, null, 2)); await browser.close(); await vite.close(); }
}, 240000);
