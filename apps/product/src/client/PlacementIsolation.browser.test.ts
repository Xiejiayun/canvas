import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { BROWSER_TEST_MOUNT_TIMEOUT_MS, createIsolatedBrowserViteCache, startWarmBrowserViteServer } from "../test/browser-vite-harness";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");

it("isolates duplicate resource selections and mounted HTML editing channels by placement", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const source = "<!doctype html><html><body><h1>Shared heading</h1><p>Same resource in three placements</p><script>window.runtimeId=Math.random()</script></body></html>";
  const code = `import React,{useReducer,useState}from'react';import{createRoot}from'react-dom/client';import{WorkspaceShell}from'/src/client/WorkspaceShell.tsx';import{initialOperatorState}from'/src/client/operator-state.ts';import{createInitialWorkspaceState,workspaceReducer}from'/src/client/workspace-state.ts';import{prototypeFromRevisionResponse}from'/src/client/product-adapter.ts';import{createBlankPrototype}from'/src/client/model.ts';import'/src/client/styles.css';import'/src/client/home.css';
    const source=${JSON.stringify(source)};const html=new URL(location.href).searchParams.has('html');const document={schemaVersion:1,kind:'html',prototypeId:'X',name:'Shared App',preset:'web',purpose:'prototype',entrypoint:'index.html',defaultViewport:{width:320,height:240},createdAt:'2026-10-30',updatedAt:'2026-10-30',files:[{path:'index.html',content:source}]};
    const resource=html?prototypeFromRevisionResponse({revisionId:'development:r1',revisionNumber:1,status:'draft',document}):{...createBlankPrototype('X','Shared UI',{x:0,y:0},{width:320,height:240}),nodes:[{id:'same-node',kind:'text',label:'Shared text',text:'Shared text',x:20,y:20,width:200,height:45,fill:'transparent',color:'#111111'}]};
    const prototypes=['A','B','C'].map((id,index)=>({...structuredClone(resource),id,artifactId:'X',boardElementId:id,artifactRevisionId:id==='B'?'development:r2':'development:r1',x:index*360,y:0}));const initial=createInitialWorkspaceState({projectId:'project',projectName:'Placement isolation',intent:'',prototypes,conversations:[]});initial.selection={nodeIds:[]};initial.viewport={x:30,y:100,zoom:.8};const noop=()=>{};
    function Test(){const[state,dispatch]=useReducer(workspaceReducer,initial),[view,setView]=useState('canvas');window.currentState=state;window.dispatch=dispatch;return React.createElement(WorkspaceShell,{key:state.sessionId,state,operator:initialOperatorState,workspaceAccess:{projectId:'project',role:'owner',actor:{actorId:'owner',email:'owner@example.com',displayName:'Owner'},capabilities:{edit:true,comment:false,manageMembers:false}},view,dispatch,onViewChange:setView,onHome:noop,onPrompt:noop,onOrganizeCanvas:noop,onLoadArtifactHistory:noop,onRestoreArtifactRevision:noop,onGenerateVariants:noop,onKeep:noop,onRevert:noop,onPreviewCandidate:noop,onApplyCandidate:noop,onRetryAgentTask:noop,onCancelAgentTask:noop,onInspectAgentArtifact:noop});}createRoot(window.document.getElementById('root')).render(React.createElement(Test));`;
  const cacheRoot = resolve(root, "node_modules/.cache/placement-isolation-tests");
  const { cacheDir, cleanup } = createIsolatedBrowserViteCache(cacheRoot);
  onTestFinished(cleanup);
  const vite = await startWarmBrowserViteServer({ root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
    plugins: [{ name: "placement-isolation-test", resolveId(id) { if (id === "virtual:placement-test") return "\0placement-test"; }, load(id) { if (id === "\0placement-test") return code; }, configureServer(server) { server.middlewares.use(async (request, response, next) => {
      if (!request.url?.startsWith("/test")) return next();
      response.setHeader("content-type", "text/html");
      response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><title>Placement isolation</title><link rel="icon" href="data:,"></head><body><div id="root"></div><script type="module" src="/@id/virtual:placement-test"></script></body></html>'));
    }); } }], server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } }, ["virtual:placement-test"]);
  const address = vite.httpServer!.address();
  if (!address || typeof address === "string") throw new Error("Test server has no port");
  const executablePath = process.env["BROWSER_EXECUTABLE_PATH"] || undefined;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }).catch(async (error: unknown) => { await vite.close(); throw error; });
  try {
    const page = await browser.newPage({ viewport: { width: 1800, height: 1000 } });
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${address.port}/test`, { waitUntil: "domcontentloaded", timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    await page.locator('[data-prototype="A"] [data-render-object="same-node"]').waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    await page.locator('[data-prototype="A"] [data-render-object="same-node"]').click();
    await expect.poll(() => page.locator('[data-prototype="A"] .ui-node.selected').count()).toBe(1);
    expect(await page.locator('[data-prototype="B"] .ui-node.selected, [data-prototype="C"] .ui-node.selected').count()).toBe(0);
    const selectedText = page.locator('[data-prototype="A"] .ui-node.selected [contenteditable="true"]');
    const protectedKeys = await selectedText.evaluate(async (editable: HTMLElement) => {
      const nested = document.createElement("strong");
      editable.append(nested);
      const backspace = { key: "Backspace", bubbles: true, cancelable: true };
      const consumed = new KeyboardEvent("keydown", backspace);
      consumed.preventDefault();
      document.body.dispatchEvent(consumed);
      const untouched = [
        document.body.dispatchEvent(new KeyboardEvent("keydown", { ...backspace, isComposing: true })),
        document.body.dispatchEvent(new KeyboardEvent("keydown", { ...backspace, keyCode: 229 })),
        nested.dispatchEvent(new KeyboardEvent("keydown", backspace)),
      ];
      nested.remove();
      await new Promise<void>(done => requestAnimationFrame(() => done()));
      return untouched;
    });
    expect(protectedKeys).toEqual([true, true, true]);
    expect(await selectedText.count()).toBe(1);
    await page.locator("body").dispatchEvent("keydown", { key: "Backspace" });
    await expect.poll(() => page.locator('[data-prototype="A"] [data-render-object="same-node"]').count()).toBe(0);
    expect(await page.locator('[data-prototype="B"] [data-render-object="same-node"], [data-prototype="C"] [data-render-object="same-node"]').count()).toBe(2);
    await page.goto(`http://127.0.0.1:${address.port}/test?html=1`, { waitUntil: "domcontentloaded" });
    await expect.poll(() => page.locator('.html-app-canvas[data-app-state="ready"]').count(), { timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS }).toBe(3);
    await page.locator('[data-prototype="B"] .prototype-chrome').click();
    await page.getByRole("button", { name: "Edit App", exact: true }).click();
    const editor = page.getByRole("region", { name: "App editor", exact: true });
    await editor.waitFor();
    const host = page.locator('[data-prototype="B"] .html-app-canvas > iframe');
    const outer = await (await host.elementHandle())!.contentFrame();
    if (outer?.childFrames().length === 0) await host.evaluate((frame: HTMLIFrameElement) => { const source = frame.srcdoc; frame.srcdoc = source; });
    const app = page.frameLocator('[data-prototype="B"] .html-app-canvas > iframe').frameLocator('iframe');
    await app.getByRole("heading", { name: "Shared heading" }).waitFor();
    const bounds = await host.boundingBox();
    if (!bounds) throw new Error("Selected placement must be visible");
    const point = await app.locator("h1").evaluate((element: HTMLElement) => { const rect = element.getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, width: innerWidth, height: innerHeight }; });
    await page.mouse.click(bounds.x + point.x * bounds.width / point.width, bounds.y + point.y * bounds.height / point.height);
    const text = editor.getByRole("textbox", { name: "Text content", exact: true });
    await expect.poll(() => text.inputValue()).toBe("Shared heading");
    await text.fill("Only placement B");
    await app.getByRole("heading", { name: "Only placement B" }).waitFor();
    // Both siblings carry the same resource and DOM object IDs, but receive no patch.
    for (const id of ["A", "C"]) {
      const siblingHost = page.locator(`[data-prototype="${id}"] .html-app-canvas > iframe`);
      const siblingOuter = await (await siblingHost.elementHandle())!.contentFrame();
      if (siblingOuter?.childFrames().length === 0) await siblingHost.evaluate((frame: HTMLIFrameElement) => { const source = frame.srcdoc; frame.srcdoc = source; });
      await page.frameLocator(`[data-prototype="${id}"] .html-app-canvas > iframe`).frameLocator('iframe').getByRole("heading", { name: "Shared heading", exact: true }).waitFor();
    }
    await editor.getByRole("button", { name: "Save changes", exact: true }).click();
    await page.waitForFunction("window.currentState.prototypes[1].html.files[0].content.includes('Only placement B')");
    expect(await page.evaluate("window.currentState.prototypes.map(p=>[p.id,p.artifactId,p.artifactRevisionId])")).toEqual([["A", "X", "development:r1"], ["B", "X", "development:r2"], ["C", "X", "development:r1"]]);
    expect(await page.evaluate("[window.currentState.prototypes[0].html.files[0].content,window.currentState.prototypes[2].html.files[0].content]")).toEqual([source, source]);
    expect(errors).toEqual([]);
  } finally { await browser.close(); await vite.close(); }
}, 60_000);
