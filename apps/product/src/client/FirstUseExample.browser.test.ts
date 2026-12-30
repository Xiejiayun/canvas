import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { type ViteDevServer } from "vite";
import { beforeAll, afterAll, it } from "vitest";
import { createIsolatedBrowserViteCache, startWarmBrowserViteServer } from "../test/browser-vite-harness";

const root = fileURLToPath(new URL("../../../..", import.meta.url));
const output = resolve(root, "output/first-use-example");
const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");
interface TestRoute {
  request(): { url(): string; method(): string };
  fulfill(options: { status: number; body: string }): Promise<void>;
  continue(): Promise<void>;
  abort(error?: string): Promise<void>;
}
function runFeedbackState(status: HTMLElement) {
  const bounds = status.getBoundingClientRect();
  return { visible: bounds.height > 0 && bounds.top >= 0 && bounds.bottom <= window.innerHeight + 1, focus: document.activeElement?.id };
}
// Controlled empty adapter: all product UI and sandbox modules below are real.
const fixture = `import React from 'react'; import {createRoot} from 'react-dom/client'; import {App} from '/src/client/App.tsx'; import {createLlmProductAdapter} from '/src/client/product-adapter.ts'; import '/src/client/styles.css';
  window.mutations=[];window.pageIdentity=crypto.randomUUID();
  const adapter={...createLlmProductAdapter(),loadWorkspace:async()=>({projectId:'example-review',projectName:'Example review',intent:'',prototypes:[],conversations:[]})};
  for(const name of ['createWorkspace','generate','saveDraft','keep','discard','organize'])adapter[name]=async()=>{window.mutations.push(name);throw Error('Unexpected mutation in authored example');};
  createRoot(document.getElementById('root')).render(React.createElement(App,{adapter}));`;
const escapeFixture = `import React,{useState} from 'react';import{createRoot}from'react-dom/client';import{HtmlAppFrame}from'/src/client/HtmlAppFrame.tsx';import{firstUseExample}from'/src/client/first-use-example.ts';
  window.escapeCalls=[];window.forwardedEscapeMessages=0;window.addEventListener('message',event=>{if(event.data?.type==='canvas-html-escape')window.forwardedEscapeMessages++});
  function Test(){const[enabled,setEnabled]=useState(false),[version,setVersion]=useState(1);return React.createElement(React.Fragment,null,
    React.createElement('button',{onClick:()=>setEnabled(true)},'Enable Escape'),React.createElement('button',{onClick:()=>setVersion(2)},'Change callback'),React.createElement('button',{onClick:()=>setEnabled(false)},'Disable Escape'),
    React.createElement(HtmlAppFrame,{document:firstUseExample,title:'Escape boundary example',style:{width:390,height:700},onEscape:enabled?()=>window.escapeCalls.push(version):undefined}));}
  createRoot(document.getElementById('root')).render(React.createElement(Test));`;

const cacheRoot = resolve(root, "apps/product/node_modules/.cache/first-use-tests");
let cleanupCache: (() => void) | undefined;
let vite: ViteDevServer;
let browser: Awaited<ReturnType<typeof chromium.launch>>;
let url: string;
beforeAll(async () => {
  mkdirSync(output, { recursive: true });
  const { cacheDir, cleanup } = createIsolatedBrowserViteCache(cacheRoot);
  cleanupCache = cleanup;
  vite = await startWarmBrowserViteServer({ root: resolve(root, "apps/product"), configFile: false, cacheDir, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
    plugins: [{ name: "first-use-example-test",
      resolveId(id) { if (id === "virtual:first-use-home") return "\0first-use-home"; if (id === "virtual:first-use-escape") return "\0first-use-escape"; },
      load(id) { if (id === "\0first-use-home") return fixture; if (id === "\0first-use-escape") return escapeFixture; },
      configureServer(server) { server.middlewares.use(async (req, res, next) => {
        if (req.url !== "/test" && req.url !== "/escape-test") return next();
        res.setHeader("content-type", "text/html");
        res.end(await server.transformIndexHtml(req.url, `<!doctype html><html lang="zh-CN"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><title>Canvas first-use example test</title></head><body><div id="root"></div><script type="module" src="/@id/virtual:first-use-${req.url === "/test" ? "home" : "escape"}"></script></body></html>`));
      }); },
    }], server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } }, ["virtual:first-use-home", "virtual:first-use-escape"]);
  const address = vite.httpServer!.address(); assert.ok(address && typeof address !== "string");
  url = `http://127.0.0.1:${address.port}/test`;
  browser = await chromium.launch({ headless: true, ...(process.env.BROWSER_EXECUTABLE_PATH ? { executablePath: process.env.BROWSER_EXECUTABLE_PATH } : {}) });
}, 60_000);
afterAll(async () => {
  const closed = await Promise.allSettled([browser?.close(), vite?.close()]);
  cleanupCache?.();
  for (const result of closed) if (result.status === "rejected") throw result.reason;
}, 30_000);
it("runs the authored example without a model, preserves the composer, recovers errors and exports offline", async () => {
const errors: string[] = [], apiRequests: string[] = [], external: string[] = [], intentionalPreviewFaults: string[] = [];
let injectingPreviewFault = false;
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
try {
  page.on('pageerror', (error: Error) => { if (injectingPreviewFault && error.message === 'Controlled first-use preview fault') intentionalPreviewFaults.push(error.message); else errors.push(String(error)); });
  await page.route('**/*', (route: TestRoute) => { const request = route.request(), target = new URL(request.url()); if (target.pathname.startsWith('/api/')) { apiRequests.push(`${request.method()} ${target.pathname}`); return route.fulfill({ status: 503, body: '{}' }); } if (target.origin !== new URL(url).origin) { external.push(target.href); return route.abort(); } return route.continue(); });
  await page.goto(url); const opener = page.getByRole('button', { name: /先试试交互示例/ }); await opener.waitFor({ timeout: 60000 });
  const prompt = page.getByRole('textbox', { name: 'Creation prompt', exact: true });
  await prompt.fill('保留我的原始需求，不要替换成示例');
  await page.locator('.generation-image-actions input[type=file]').setInputFiles({ name: 'reference.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64') });
  await page.getByRole('button', { name: 'Remove image reference.png', exact: true }).waitFor();
  const image = await page.getByAltText('reference.png', { exact: true }).getAttribute('src');
  await page.screenshot({ path: resolve(output, 'home-example-entry.png') });
  await opener.focus(); await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: '先体验一个可以操作的想法', exact: true });
  await dialog.locator('[data-app-state="ready"]').waitFor();
  assert.equal(await dialog.evaluate((element: HTMLElement) => element.matches(':modal')), true);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), '关闭交互示例');
  await dialog.getByRole('button', { name: '关闭交互示例', exact: true }).press('Shift+Tab');
  // Chromium's native modal dialog includes browser chrome in the Tab cycle.
  // Leaving the document is allowed; focusing the inert background is not.
  assert.deepEqual(await page.evaluate(() => ({ focused: document.hasFocus(), active: document.activeElement?.tagName })), { focused: false, active: 'BODY' });
  await page.keyboard.press('Shift+Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), '回到我的想法');
  await dialog.getByRole('button', { name: '回到我的想法', exact: true }).press('Tab');
  assert.deepEqual(await page.evaluate(() => ({ focused: document.hasFocus(), active: document.activeElement?.tagName })), { focused: false, active: 'BODY' });
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), '关闭交互示例');
  await prompt.evaluate((element: HTMLElement) => element.focus());
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), '关闭交互示例');
  const frame = dialog.frameLocator('.html-app-frame > iframe').frameLocator('#canvas-html-app');
  await frame.getByRole('heading', { name: '找到自己的节奏。' }).waitFor();
  await page.screenshot({ path: resolve(output, 'home-example-dialog-desktop.png') });
  await frame.getByRole('button', { name: '调整目标', exact: true }).click();
  const range = frame.getByLabel('每周距离目标'); await range.focus(); await range.press('End'); await range.press('ArrowLeft'); await range.press('ArrowLeft');
  await frame.getByRole('button', { name: '应用目标', exact: false }).click();
  assert.equal(await frame.locator('#weekly-goal').textContent(), '30');
  await frame.locator('body').evaluate(() => window.addEventListener('keydown', event => { if (event.key === 'Escape') event.preventDefault(); }, { once: true }));
  await page.keyboard.press('Escape');
  // A subsequent real interaction proves the page-owned Escape did not dismiss.
  await frame.locator('#run-button').evaluate((button: HTMLElement) => button.scrollIntoView({ block: 'end' }));
  await frame.getByRole('button', { name: '体验开始跑步', exact: false }).click();
  assert.match(await frame.getByRole('status').textContent(), /没有启动真实运动记录/);
  assert.deepEqual(await frame.getByRole('status').evaluate(runFeedbackState), { visible: true, focus: 'run-button' });
  await frame.getByRole('button', { name: '结束本次体验', exact: false }).click();
  assert.match(await frame.getByRole('status').textContent(), /体验已结束，没有保存运动记录/);
  assert.deepEqual(await frame.getByRole('status').evaluate(runFeedbackState), { visible: true, focus: 'run-button' });
  await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.activeElement?.classList.contains('home-example-entry'));
  assert.equal(await prompt.inputValue(), '保留我的原始需求，不要替换成示例');
  assert.equal(await page.getByAltText('reference.png', { exact: true }).getAttribute('src'), image);
  await opener.click(); await dialog.locator('[data-app-state="ready"]').waitFor();
  assert.equal(await frame.locator('#weekly-goal').textContent(), '20');
  const outer = dialog.frameLocator('.html-app-frame > iframe');
  const readChannel = async () => JSON.parse((await dialog.locator('.html-app-frame > iframe').getAttribute('srcdoc'))!.match(/hostChannel=("(?:[^"\\]|\\.)*")/u)![1]!);
  const staleChannel = await readChannel();
  injectingPreviewFault = true;
  await frame.locator('body').evaluate(() => { setTimeout(() => { throw new Error('Controlled first-use preview fault'); }, 0); });
  await dialog.getByRole('alert').filter({ hasText: 'Controlled first-use preview fault' }).waitFor();
  injectingPreviewFault = false; assert.deepEqual(intentionalPreviewFaults, ['Controlled first-use preview fault']);
  await page.screenshot({ path: resolve(output, 'home-example-preview-fault.png') });
  await dialog.getByRole('button', { name: 'Reload App', exact: true }).click();
  await dialog.locator('[data-app-state="ready"]').waitFor();
  const currentChannel = await readChannel(); assert.notEqual(currentChannel, staleChannel);
  await outer.locator('body').evaluate((_body: HTMLElement, channel: string) => window.parent.postMessage({ type: 'canvas-html-escape', channel }, '*'), staleChannel);
  await page.evaluate((channel: string) => window.postMessage({ type: 'canvas-html-escape', channel }, '*'), currentChannel);
  await frame.getByRole('button', { name: '调整目标', exact: true }).click(); await frame.getByLabel('每周距离目标').waitFor();
  await frame.getByRole('button', { name: '应用目标', exact: false }).click();
  const downloadEvent = page.waitForEvent('download'); await dialog.getByRole('button', { name: '下载交互示例 HTML', exact: true }).click(); const download = await downloadEvent;
  assert.equal(download.suggestedFilename(), 'canvas-running-example.html'); await download.saveAs(resolve(output, 'downloaded-example.html'));
  const downloadedPage = await browser.newPage({ viewport: { width: 390, height: 800 } });
  try {
    const downloadedErrors: string[] = [], downloadedRequests: string[] = [];
    downloadedPage.on('pageerror', (error: Error) => downloadedErrors.push(String(error)));
    downloadedPage.on('request', (request: { url(): string }) => { if (/^https?:/u.test(request.url())) downloadedRequests.push(request.url()); });
    await downloadedPage.context().setOffline(true); await downloadedPage.goto(pathToFileURL(resolve(output, 'downloaded-example.html')).href);
    const downloadedFrame = downloadedPage.frameLocator('#canvas-html-app');
    await downloadedFrame.getByRole('button', { name: '调整目标', exact: true }).click();
    const downloadedRange = downloadedFrame.getByLabel('每周距离目标'); await downloadedRange.focus(); await downloadedRange.press('End');
    await downloadedFrame.getByRole('button', { name: '应用目标', exact: false }).click();
    assert.equal(await downloadedFrame.locator('#weekly-goal').textContent(), '40');
    await downloadedPage.setViewportSize({ width: 320, height: 568 });
    const runButton = downloadedFrame.getByRole('button', { name: '体验开始跑步' });
    await runButton.focus();
    await downloadedPage.keyboard.press('Enter');
    await downloadedFrame.locator('#run-button').evaluate((button: HTMLElement) => button.scrollIntoView({ block: 'end' }));
    await downloadedPage.keyboard.press('Space');
    assert.match(await downloadedFrame.getByRole('status').textContent(), /体验已结束，没有保存运动记录/);
    assert.deepEqual(await downloadedFrame.getByRole('status').evaluate(runFeedbackState), { visible: true, focus: 'run-button' });
    assert.deepEqual(downloadedErrors, []); assert.deepEqual(downloadedRequests, []);
  } finally { await downloadedPage.close(); }
  await page.evaluate('window.restoreExampleDownload=URL.createObjectURL;URL.createObjectURL=()=>{throw new Error("Controlled example download failure")}');
  try {
    await dialog.getByRole('button', { name: '下载交互示例 HTML', exact: true }).click();
    await dialog.getByRole('alert').filter({ hasText: '示例暂时无法下载' }).waitFor();
    assert.equal(await frame.locator('#weekly-goal').textContent(), '20');
  } finally { await page.evaluate('URL.createObjectURL=window.restoreExampleDownload;delete window.restoreExampleDownload'); }
  await dialog.getByRole('button', { name: '回到我的想法', exact: true }).click();
  await page.waitForFunction(() => document.activeElement?.getAttribute('name') === 'creation-prompt');
  assert.equal(await prompt.inputValue(), '保留我的原始需求，不要替换成示例');
  assert.equal(await page.getByAltText('reference.png', { exact: true }).getAttribute('src'), image);
  assert.deepEqual(await page.evaluate('window.mutations'), []); assert.deepEqual(apiRequests, []); assert.deepEqual(external, []);
  await page.setViewportSize({ width: 360, height: 800 }); await opener.click(); await dialog.locator('[data-app-state="ready"]').waitFor();
  assert.equal(await dialog.evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth), true);
  assert.equal(await frame.locator('body').evaluate((body: HTMLElement) => body.scrollWidth <= body.clientWidth), true);
  await page.screenshot({ path: resolve(output, 'home-example-dialog-mobile.png') });
  await dialog.locator('.first-use-preview').scrollIntoViewIfNeeded();
  await frame.getByRole('button', { name: '体验开始跑步', exact: false }).click();
  assert.match(await frame.getByRole('status').textContent(), /没有启动真实运动记录/);
  await frame.getByRole('button', { name: '结束本次体验', exact: false }).click();
  assert.match(await frame.getByRole('status').textContent(), /体验已结束，没有保存运动记录/);
  await page.screenshot({ path: resolve(output, 'home-example-mobile-interaction.png') });
  for (const width of [320, 540]) {
    await page.setViewportSize({ width, height: 800 });
    assert.equal(await dialog.evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth), true, `${width}px dialog overflow`);
    assert.equal(await frame.locator('body').evaluate((body: HTMLElement) => body.scrollWidth <= body.clientWidth), true, `${width}px sample overflow`);
    for (const control of [dialog.getByRole('button', { name: '关闭交互示例', exact: true }), dialog.getByRole('button', { name: '回到我的想法', exact: true })]) {
      const bounds = await control.boundingBox(); assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= width && bounds.y + bounds.height <= 800, `${width}px modal exit control is outside viewport`);
    }
    await page.screenshot({ path: resolve(output, `home-example-dialog-${width}.png`) });
  }
  await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Create session', exact: true }).click();
  await page.getByRole('dialog').filter({ has: page.getByText('Model connection', { exact: true }) }).waitFor({ timeout: 60000 });
  assert.deepEqual(await page.evaluate('window.mutations'), []);
  assert.deepEqual(errors, []); assert.deepEqual(external, []);


} finally { await page.close(); }
}, 90_000);

it("keeps the original prompt when the example module cannot load", async () => {
  const failurePage = await browser.newPage({ viewport: { width: 360, height: 800 } });
  try {
    await failurePage.route('**/src/client/FirstUseExampleDialog.tsx*', (route: TestRoute) => route.abort('failed'));
    await failurePage.goto(url);
    const failurePrompt = failurePage.getByRole('textbox', { name: 'Creation prompt', exact: true });
    await failurePrompt.fill('加载失败也保留这段需求'); const identity = await failurePage.evaluate('window.pageIdentity');
    await failurePage.getByRole('button', { name: /先试试交互示例/ }).click();
    await failurePage.getByRole('heading', { name: '交互示例暂时无法加载', exact: true }).waitFor();
    assert.equal(await failurePage.locator('.module-load-dialog').evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth), true);
    await failurePage.screenshot({ path: resolve(output, 'home-example-module-failure.png') });
    await failurePage.keyboard.press('Escape');
    await failurePage.waitForFunction(() => document.activeElement?.classList.contains('home-example-entry'));
    assert.equal(await failurePrompt.inputValue(), '加载失败也保留这段需求'); assert.equal(await failurePage.evaluate('window.pageIdentity'), identity);
  } finally { await failurePage.close(); }


}, 45_000);

it("ignores late module completion after dismissal", async () => {
  const loadingPage = await browser.newPage();
  let releaseModule: (() => void) | undefined;
  let notifyRequest!: (url: string) => void;
  const moduleRequested = new Promise<string>(resolve => { notifyRequest = resolve; });
  try {
    await loadingPage.route('**/src/client/FirstUseExampleDialog.tsx*', async (route: TestRoute) => {
      await new Promise<void>(resolve => {
        releaseModule = resolve;
        notifyRequest(route.request().url());
      });
      await route.continue();
    });
    await loadingPage.goto(url);
    const loadingPrompt = loadingPage.getByRole('textbox', { name: 'Creation prompt', exact: true }); await loadingPrompt.fill('关闭加载中的示例');
    await loadingPage.getByRole('button', { name: /先试试交互示例/ }).click();
    await loadingPage.getByRole('heading', { name: '正在加载交互示例…', exact: true }).waitFor();
    await loadingPage.keyboard.press('Escape'); await loadingPage.locator('.module-load-dialog').waitFor({ state: 'detached' });
    // React can dismiss the loading UI before Playwright delivers the intercepted request.
    const requestedUrl = await moduleRequested;
    assert.ok(releaseModule && requestedUrl);
    releaseModule();
    await loadingPage.evaluate(`import(${JSON.stringify(requestedUrl)}).then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))`);
    assert.equal(await loadingPage.getByRole('dialog').count(), 0); assert.equal(await loadingPrompt.inputValue(), '关闭加载中的示例');
  } finally { releaseModule?.(); await loadingPage.close(); }


}, 45_000);

it("forwards only opted-in trusted Escape and uses the current host callback without resetting the App", async () => {
  const escapePage = await browser.newPage();
  try {
    const escapeErrors: string[] = []; escapePage.on('pageerror', (error: Error) => escapeErrors.push(String(error)));
    await escapePage.goto(new URL('/escape-test', url).href); await escapePage.locator('[data-app-state="ready"]').waitFor();
    const escapeFrame = escapePage.frameLocator('.html-app-frame > iframe').frameLocator('#canvas-html-app');
    await escapeFrame.getByRole('button', { name: '调整目标', exact: true }).click();
    await escapeFrame.getByLabel('每周距离目标').press('Escape');
    await escapeFrame.getByRole('button', { name: '应用目标', exact: false }).click();
    assert.equal(await escapePage.evaluate('window.forwardedEscapeMessages'), 0); assert.deepEqual(await escapePage.evaluate('window.escapeCalls'), []);
    await escapePage.getByRole('button', { name: 'Enable Escape', exact: true }).click(); await escapePage.locator('[data-app-state="ready"]').waitFor();
    await escapeFrame.getByRole('button', { name: '调整目标', exact: true }).click();
    await escapeFrame.getByLabel('每周距离目标').press('End');
    await escapeFrame.locator('body').evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await escapePage.getByRole('button', { name: 'Change callback', exact: true }).click();
    assert.equal(await escapeFrame.getByLabel('每周距离目标').inputValue(), '40', 'Changing the host callback must not reload the running frame');
    assert.equal(await escapePage.evaluate('window.forwardedEscapeMessages'), 0);
    await escapeFrame.getByLabel('每周距离目标').press('Escape');
    await escapePage.waitForFunction('window.escapeCalls.length === 1');
    assert.deepEqual(await escapePage.evaluate('window.escapeCalls'), [2]);
    await escapePage.getByRole('button', { name: 'Disable Escape', exact: true }).click(); await escapePage.locator('[data-app-state="ready"]').waitFor();
    const forwarded = await escapePage.evaluate('window.forwardedEscapeMessages');
    await escapeFrame.getByRole('button', { name: '调整目标', exact: true }).click();
    await escapeFrame.getByLabel('每周距离目标').press('Escape');
    await escapeFrame.getByRole('button', { name: '应用目标', exact: false }).click();
    assert.equal(await escapePage.evaluate('window.forwardedEscapeMessages'), forwarded); assert.deepEqual(await escapePage.evaluate('window.escapeCalls'), [2]);
    assert.deepEqual(escapeErrors, []);
  } finally { await escapePage.close(); }

}, 45_000);
