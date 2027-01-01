import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, preview, type ViteDevServer } from "vite";
import { expect, it } from "vitest";
import { createIsolatedBrowserViteCache, startWarmBrowserViteServer } from "../test/browser-vite-harness";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");
interface TestRoute {
  request(): { url(): string };
  fulfill(options: { status: number; contentType: string; body: string }): Promise<void>;
  continue(): Promise<void>;
  abort(error: string): Promise<void>;
}
const root = fileURLToPath(new URL("../..", import.meta.url));
const output = resolve(root, "../../output/module-load-recovery");

async function harness(code: string) {
  const cacheRoot = resolve(root, "node_modules/.cache/module-load-tests");
  mkdirSync(output, { recursive: true });
  const { cacheDir, cleanup } = createIsolatedBrowserViteCache(cacheRoot);
  let vite: ViteDevServer | undefined;
  let browser: { close(): Promise<void> } | undefined;
  async function close() {
    try { await browser?.close(); } finally {
      try { await vite?.close(); } finally {
        cleanup();
      }
    }
  }
  try {
    vite = await startWarmBrowserViteServer({ root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
      plugins: [{ name: "module-load-test", resolveId(id) { if (id === "virtual:module-load-test") return "\0module-load-test"; }, load(id) { if (id === "\0module-load-test") return code; },
        configureServer(server) { server.middlewares.use(async (request, response, next) => {
          if (request.url?.split("?")[0] === "/module-content.js") { response.setHeader("content-type", "text/javascript"); response.end("export default function Loaded(props) { return props.children; }"); return; }
          if (request.url?.startsWith("/api/")) { response.setHeader("content-type", "application/json"); response.end("{}"); return; }
          if (request.url?.split("?")[0] !== "/test") return next();
          response.setHeader("content-type", "text/html");
          response.end(await server.transformIndexHtml("/test", '<!doctype html><html lang="zh"><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Module recovery</title><link rel="icon" href="data:,"></head><body><div id="root"></div><script type="module" src="/@id/virtual:module-load-test"></script></body></html>'));
        }); } }], server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } }, ["virtual:module-load-test"]);
    const address = vite.httpServer!.address(); if (!address || typeof address === "string") throw new Error("Missing test port");
    const launchedBrowser = await chromium.launch({ headless: true, ...(process.env.BROWSER_EXECUTABLE_PATH ? { executablePath: process.env.BROWSER_EXECUTABLE_PATH } : {}) });
    browser = launchedBrowser;
    const page = await launchedBrowser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors: string[] = [], diagnostics: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    page.on("console", (message: { type(): string; text(): string }) => { if (message.type() === "error") diagnostics.push(message.text()); });
    return { page, errors, diagnostics, url: `http://127.0.0.1:${address.port}/test`, close };
  } catch (error) { await close(); throw error; }
}

it("keeps parent edits after a failed import until the user explicitly reloads, then caches success", async () => {
  const h = await harness(`import React,{useState}from'react';import{createRoot}from'react-dom/client';import{recoverableLazy}from'/src/client/recoverable-lazy.tsx';
    const moduleUrl='/module-content.js',Panel=recoverableLazy(()=>import(/* @vite-ignore */ moduleUrl),{title:'测试面板'});
    window.pageIdentity=crypto.randomUUID();
    function Test(){const[text,setText]=useState(''),[shown,setShown]=useState(false);return React.createElement(React.Fragment,null,
      React.createElement('label',null,'未保存的内容',React.createElement('input',{value:text,onChange:event=>setText(event.target.value)})),
      React.createElement('button',{onClick:()=>setShown(value=>!value)},'Toggle panel'),shown&&React.createElement(Panel,null,React.createElement('section',null,React.createElement('h2',null,'模块已载入'),React.createElement('output',null,text))));}
    createRoot(document.getElementById('root')).render(React.createElement(Test));`);
  let blocked = true, requests = 0;
  try {
    await h.page.route("**/module-content.js*", async (route: TestRoute) => { requests++; if (blocked) await route.fulfill({ status: 503, contentType: "text/plain", body: "private-diagnostic-marker" }); else await route.continue(); });
    await h.page.goto(h.url);
    const identity = await h.page.evaluate("window.pageIdentity");
    await h.page.getByLabel("未保存的内容").fill("Keep this unsaved edit");
    await h.page.getByRole("button", { name: "Toggle panel", exact: true }).click();
    await h.page.getByRole("heading", { name: "测试面板暂时无法加载", exact: true }).waitFor();
    expect(await h.page.locator("body").textContent()).not.toContain("private-diagnostic-marker");
    expect(requests, h.diagnostics.join("\n")).toBe(1);
    // Reopening retains the actionable failure instead of retrying a poisoned
    // browser module map or silently refreshing away the parent's unsaved edit.
    await h.page.getByRole("button", { name: "Toggle panel", exact: true }).click();
    await h.page.getByRole("button", { name: "Toggle panel", exact: true }).click();
    await h.page.getByRole("heading", { name: "测试面板暂时无法加载", exact: true }).waitFor();
    expect(requests).toBe(1);
    expect(await h.page.getByLabel("未保存的内容").inputValue()).toBe("Keep this unsaved edit");
    expect(await h.page.evaluate("window.pageIdentity")).toBe(identity);
    expect(await h.page.getByText(/尚未保存的修改可能丢失/).count()).toBe(1);
    await h.page.setViewportSize({ width: 390, height: 844 });
    expect(await h.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await h.page.screenshot({ path: resolve(output, "01-failed-mobile.png") });
    blocked = false;
    await h.page.getByRole("button", { name: "重新加载页面", exact: true }).focus();
    await Promise.all([h.page.waitForNavigation(), h.page.keyboard.press("Enter")]);
    expect(await h.page.evaluate("window.pageIdentity")).not.toBe(identity);
    await h.page.getByRole("button", { name: "Toggle panel", exact: true }).click();
    await h.page.getByRole("heading", { name: "模块已载入", exact: true }).waitFor();
    expect(requests).toBe(2);
    await h.page.getByRole("button", { name: "Toggle panel", exact: true }).click();
    await h.page.getByRole("button", { name: "Toggle panel", exact: true }).click();
    await h.page.getByRole("heading", { name: "模块已载入", exact: true }).waitFor();
    expect(requests).toBe(2);
    expect(h.errors).toEqual([]);
    expect(h.diagnostics.some(message => message.includes("Canvas could not load 测试面板"))).toBe(true);
  } finally { writeFileSync(resolve(output, "import-diagnostics.json"), JSON.stringify({ requests, diagnostics: h.diagnostics, errors: h.errors }, null, 2)); await h.close(); }
}, 120_000);

it.each(["css", "js"])("retries failed split %s before rendering a production module, without refreshing parent edits", async extension => {
  const { cacheDir, cleanup } = createIsolatedBrowserViteCache(resolve(root, "node_modules/.cache/module-load-tests"));
  let server: Awaited<ReturnType<typeof preview>> | undefined;
  let browser: { close(): Promise<void> } | undefined;
  try {
    writeFileSync(resolve(cacheDir, "index.html"), `<!doctype html><input aria-label="Draft"><div id="root"></div><script type="module">
      import React from 'react';import {createRoot} from 'react-dom/client';import {recoverableLazy} from 'test-loader';
      const Panel = recoverableLazy(() => import('./panel.js').then(m => ({default:m.Panel})), {title:'测试面板'});
      function Host() {
        const [show,setShow]=React.useState(true);
        return React.createElement(React.Fragment,null,React.createElement('button',{onClick:()=>setShow(!show)},'Toggle'),
          show&&React.createElement(Panel,null,React.createElement('output',null,'模块已载入')));
      }
      createRoot(document.getElementById('root')).render(React.createElement(Host));
    </script>`);
    writeFileSync(resolve(cacheDir, "panel.js"), "import './panel.css';export function Panel(props){return props.children;}");
    writeFileSync(resolve(cacheDir, "panel.css"), "output { display: grid; }");
    await build({ root: cacheDir, configFile: resolve(root, "vite.config.ts"), logLevel: "error", base: "./", build: { outDir: "dist" },
      resolve: { alias: { "test-loader": resolve(root, "src/client/recoverable-lazy.tsx") } } });
    server = await preview({ root: cacheDir, configFile: false, logLevel: "error", preview: { host: "127.0.0.1", port: 0 } });
    const address = server.httpServer.address();
    if (!address || typeof address === "string") throw new Error("Missing preview port");
    const launchedBrowser = await chromium.launch({ headless: true, ...(process.env.BROWSER_EXECUTABLE_PATH ? { executablePath: process.env.BROWSER_EXECUTABLE_PATH } : {}) });
    browser = launchedBrowser;
    const page = await launchedBrowser.newPage();
    const asset = `**/assets/panel-*.${extension}*`;
    const urls: string[] = [];
    if (extension === "js") {
      // Report the CSS failure first, then let the script fail after Vite has rejected.
      await page.route("**/assets/panel-*.css", (route: TestRoute) => route.abort("failed"), { times: 1 });
      await page.addInitScript(() => window.addEventListener("error", event => {
        const link = event.target;
        if (link instanceof HTMLLinkElement && link.rel === "modulepreload") link.dataset.testError = "true";
      }, true));
    }
    let releaseRetry!: () => void;
    const pendingRetry = new Promise<void>(resolve => { releaseRetry = resolve; });
    const retry = page.getByRole("button", { name: "重试加载" });
    await page.route(asset, async (route: TestRoute) => {
      const attempt = urls.push(route.request().url());
      if (attempt === 1 && extension === "js") {
        await retry.waitFor();
        return route.abort("failed");
      }
      if (attempt === 2) await pendingRetry;
      return attempt < 3 ? route.fulfill({ status: 503, contentType: "text/plain", body: "Asset temporarily unavailable" }) : route.continue();
    });
    await page.goto(`http://127.0.0.1:${address.port}`, { waitUntil: "domcontentloaded" });
    if (extension === "js") await page.locator('link[href*="panel-"][data-test-error]').waitFor({ state: "attached" });
    const draft = page.getByLabel("Draft");
    await retry.waitFor();
    await draft.fill("unsaved edits");
    const toggle = page.getByRole("button", { name: "Toggle" });
    await toggle.click();
    await toggle.click();
    await retry.waitFor();
    expect(urls).toHaveLength(1);
    await retry.press("Enter");
    try {
      await expect.poll(() => urls.length).toBe(2);
      expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-disabled"))).toBe("true");
      await page.keyboard.press("Enter");
    } finally {
      releaseRetry();
    }
    await page.getByText(/重试仍未成功/).waitFor();
    await retry.waitFor();
    expect(urls).toHaveLength(2);
    expect(await page.locator("output").count()).toBe(0);
    expect(await retry.evaluate((button: HTMLElement) => button === document.activeElement)).toBe(true);
    await page.keyboard.press("Enter");
    const loaded = page.getByText("模块已载入");
    await loaded.waitFor();
    await toggle.click();
    await toggle.click();
    await loaded.waitFor();
    expect(urls).toHaveLength(3);
    expect(new Set(urls.map(url => new URL(url).pathname)).size).toBe(1);
    expect(new Set(urls).size).toBe(extension === "js" ? 3 : 1);
    expect(await page.locator("output").evaluate((element: HTMLElement) => getComputedStyle(element).display)).toBe("grid");
    expect(await page.locator('link[rel="stylesheet"][href*="panel-"]').count()).toBe(1);
    expect(await draft.inputValue()).toBe("unsaved edits");

    if (extension === "js") {
      // A successful fetch followed by an exception must not repeat module side effects.
      await page.unroute(asset);
      await page.route(asset, (route: TestRoute) => route.fulfill({ status: 200, contentType: "text/javascript",
        body: "export function Panel(){}; window.runs = (window.runs ?? 0) + 1; throw new TypeError('evaluation failure');" }));
      await page.reload();
      await retry.press("Enter");
      await page.getByText(/重试仍未成功/).waitFor();
      expect(await page.evaluate("window.runs")).toBe(1);
    }
  } finally {
    try { await browser?.close(); } finally {
      try { await server?.close(); } finally { cleanup(); }
    }
  }
}, 120_000);

it("recovers actual App workspace and settings imports while retaining the current canvas", async () => {
  const h = await harness(`import React from'react';import{createRoot}from'react-dom/client';import{App}from'/src/client/App.tsx';import{createDiagramPrototype}from'/src/client/model.ts';import{createLlmProductAdapter}from'/src/client/product-adapter.ts';import'/src/client/styles.css';
    const snapshot={projectId:'module-test',projectName:'Preserved project',intent:'Preserved original brief',prototypes:[createDiagramPrototype('module-doc','Kept diagram',{x:0,y:0})],conversations:[]};
    const adapter={...createLlmProductAdapter(),loadWorkspace:async()=>snapshot};
    window.pageIdentity=crypto.randomUUID();createRoot(document.getElementById('root')).render(React.createElement(App,{initialSnapshot:snapshot,adapter}));`);
  let blockWorkspace = true, blockSettings = true;
  try {
    await h.page.route("**/src/client/WorkspaceShell.tsx*", (route: TestRoute) => blockWorkspace ? route.abort("failed") : route.continue());
    await h.page.route("**/src/client/ModelConnectionDialog.tsx*", (route: TestRoute) => blockSettings ? route.abort("failed") : route.continue());
    await h.page.goto(h.url);
    await h.page.getByRole("heading", { name: "工作台暂时无法加载", exact: true }).waitFor({ timeout: 60_000 });
    const identity = await h.page.evaluate("window.pageIdentity");
    await h.page.screenshot({ path: resolve(output, "02-workspace-failed.png") });
    blockWorkspace = false;
    await Promise.all([h.page.waitForNavigation(), h.page.getByRole("button", { name: "重新加载页面", exact: true }).click()]);
    await h.page.locator('[data-prototype="module-doc"]').waitFor({ timeout: 60_000 });
    expect(await h.page.evaluate("window.pageIdentity")).not.toBe(identity);
    await h.page.getByRole("button", { name: "Back to sessions", exact: true }).click();
    await h.page.getByRole("textbox", { name: "Creation prompt", exact: true }).fill("Unsaved next project brief");
    await h.page.getByRole("button", { name: "模型设置", exact: false }).click();
    await h.page.getByRole("heading", { name: "模型设置暂时无法加载", exact: true }).waitFor();
    expect(await h.page.locator(".module-load-dialog").evaluate((element: HTMLElement) => element.matches(":modal"))).toBe(true);
    await h.page.screenshot({ path: resolve(output, "03-settings-failed.png") });
    await h.page.setViewportSize({ width: 390, height: 844 });
    expect(await h.page.locator(".module-load-dialog").evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await h.page.screenshot({ path: resolve(output, "04-settings-mobile.png") });
    const retry = h.page.getByRole("button", { name: "重试加载", exact: true });
    await retry.press("Enter");
    await expect.poll(() => h.diagnostics.filter(message => message.includes("Canvas could not load 模型设置")).length).toBe(2);
    await retry.waitFor();
    expect(await retry.evaluate((button: HTMLElement) => button === document.activeElement)).toBe(true);
    expect(await h.page.getByRole("alert").innerText()).toContain("重试仍未成功");
    await h.page.setViewportSize({ width: 1440, height: 1000 });
    await h.page.keyboard.press("Escape");
    await h.page.locator(".module-load-dialog").waitFor({ state: "detached" });
    expect(await h.page.getByRole("textbox", { name: "Creation prompt", exact: true }).inputValue()).toBe("Unsaved next project brief");
    expect(await h.page.getByRole("button", { name: "模型设置", exact: false }).evaluate((element: HTMLElement) => element === document.activeElement)).toBe(true);
    blockSettings = false;
    await h.page.getByRole("button", { name: "模型设置", exact: false }).click();
    await h.page.getByRole("heading", { name: "模型设置暂时无法加载", exact: true }).waitFor();
    expect(await h.page.getByRole("textbox", { name: "Creation prompt", exact: true }).inputValue()).toBe("Unsaved next project brief");
    await Promise.all([h.page.waitForNavigation(), h.page.getByRole("button", { name: "重新加载页面", exact: true }).click()]);
    await h.page.locator('[data-prototype="module-doc"]').waitFor({ timeout: 60_000 });
    await h.page.getByRole("button", { name: "Back to sessions", exact: true }).click();
    await h.page.getByRole("button", { name: "模型设置", exact: false }).click();
    await h.page.getByRole("dialog", { name: "Model connection", exact: true }).waitFor({ timeout: 60_000 });
    await h.page.keyboard.press("Escape");
    await h.page.getByRole("dialog", { name: "Model connection", exact: true }).waitFor({ state: "detached" });
    expect(await h.page.getByRole("button", { name: "模型设置", exact: false }).evaluate((element: HTMLElement) => element === document.activeElement)).toBe(true);
    expect(h.errors).toEqual([]);
    writeFileSync(resolve(output, "app-result.json"), JSON.stringify({ passed: true, scope: "Actual App and module requests with controlled HTTP failure and in-memory adapter; no backend durability claim", diagnostics: h.diagnostics }, null, 2));
  } catch (error) {
    await h.page.screenshot({ path: resolve(output, "app-failure.png") });
    writeFileSync(resolve(output, "app-failure.json"), JSON.stringify({ diagnostics: h.diagnostics, errors: h.errors, url: h.page.url(), text: await h.page.locator("body").innerText(), error: String(error) }, null, 2));
    throw error;
  } finally { await h.close(); }
}, 180_000);

it("keeps a dismissed loading dialog closed when its module arrives and uses fresh props on reopening", async () => {
  const h = await harness(`import React,{useState}from'react';import{createRoot}from'react-dom/client';import{recoverableLazy}from'/src/client/recoverable-lazy.tsx';
    const Panel=recoverableLazy(()=>new Promise(resolve=>{window.finishModule=()=>resolve({default:props=>React.createElement('output',null,props.label)});}),{title:'延迟设置',modal:true,onDismiss:props=>props.onClose()});
    function Test(){const[shown,setShown]=useState(false),[text,setText]=useState('first');return React.createElement(React.Fragment,null,
      React.createElement('label',null,'当前输入',React.createElement('input',{value:text,onChange:event=>setText(event.target.value)})),
      React.createElement('button',{onClick:()=>setShown(true)},'Open deferred'),shown&&React.createElement(Panel,{label:text,onClose:()=>setShown(false)}));}
    createRoot(document.getElementById('root')).render(React.createElement(Test));`);
  try {
    await h.page.goto(h.url);
    await h.page.getByRole("button", { name: "Open deferred", exact: true }).click();
    await h.page.getByRole("heading", { name: "正在加载延迟设置…", exact: true }).waitFor();
    expect(await h.page.locator(".module-load-dialog").evaluate((element: HTMLElement) => element.matches(":modal"))).toBe(true);
    await h.page.keyboard.press("Escape");
    await h.page.locator(".module-load-dialog").waitFor({ state: "detached" });
    await h.page.getByLabel("当前输入").fill("latest unsaved input");
    await h.page.evaluate("window.finishModule()");
    await h.page.evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
    expect(await h.page.locator("output,.module-load-dialog").count()).toBe(0);
    await h.page.getByRole("button", { name: "Open deferred", exact: true }).click();
    await h.page.getByText("latest unsaved input", { exact: true }).waitFor();
    expect(h.errors).toEqual([]);
  } finally { await h.close(); }
}, 120_000);
