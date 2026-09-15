import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { expect, it, onTestFinished } from "vitest";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");

it("selects output purpose in Home and chat, browses Design pages, and edits the selected canonical page", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const code = `import React,{useReducer,useState} from 'react';import{createRoot}from'react-dom/client';
    import{IntentEntry}from'/src/client/App.tsx';import{WorkspaceShell}from'/src/client/WorkspaceShell.tsx';
    import{WorkflowBlockInspector}from'/src/client/WorkflowStudio.tsx';import{initialOperatorState}from'/src/client/operator-state.ts';
    import{createInitialWorkspaceState,workspaceReducer}from'/src/client/workspace-state.ts';import{prototypeFromRevisionResponse,prototypeDocumentForContext}from'/src/client/product-adapter.ts';
    import'/src/client/styles.css';
    const document={schemaVersion:1,kind:'html',prototypeId:'pages',name:'Page designs',preset:'web',purpose:'design',entrypoint:'index.html',defaultViewport:{width:1280,height:800},createdAt:'2026-09-14',updatedAt:'2026-09-14',files:[{path:'index.html',content:'<!doctype html><html><head><style>body{font:24px sans-serif;padding:32px;background:#f4f3ee}</style></head><body><h1>Home design</h1><p>Selected stories from the studio.</p></body></html>'},{path:'details.html',content:'<!doctype html><html><head><style>body{font:24px sans-serif;padding:32px;background:#f4f3ee}</style></head><body><h1>Details design</h1><p>The complete story on a separate designed page.</p></body></html>'}]};
    const prototype=prototypeFromRevisionResponse({revisionId:'revision-pages',revisionNumber:1,status:'draft',document});
    const initial=createInitialWorkspaceState({projectId:'project',projectName:'Pages',intent:'Design the pages',prototypes:[prototype],conversations:[]});initial.selection={prototypeId:prototype.id,nodeIds:[]};initial.promptScope='prototype';
    const noop=()=>{};window.submissions=[];window.original=JSON.stringify(document);
    function Test(){const[mode,setMode]=useState('home'),[purpose,setPurpose]=useState('auto'),[state,dispatch]=useReducer(workspaceReducer,initial),[block,setBlock]=useState({blockId:'prototype',kind:'prototype',label:'Prototype',position:{x:0,y:0},config:{intent:'Create pages'}});
      window.canonical=prototypeDocumentForContext(state.prototypes[0]);window.currentState=state;window.workflowBlock=block;
      return React.createElement(React.Fragment,null,React.createElement('nav',{style:{position:'fixed',top:0,right:0,zIndex:9999}},['home','workspace','workflow'].map(value=>React.createElement('button',{key:value,onClick:()=>setMode(value)},'Show '+value))),
        mode==='home'?React.createElement(IntentEntry,{state,dispatch,purpose,onPurposeChange:setPurpose,onCreate:event=>event.preventDefault(),onOpenSession:noop}):mode==='workflow'?React.createElement(WorkflowBlockInspector,{block,disabled:false,models:[],projectId:'project',researchSources:[],onChange:setBlock,onDelete:noop,onExpandList:noop,onUploadImage:noop}):
        React.createElement(WorkspaceShell,{state,operator:initialOperatorState,workspaceAccess:{projectId:'project',role:'owner',actor:{actorId:'owner',email:'owner@example.com',displayName:'Owner'},capabilities:{edit:true,comment:false,manageMembers:false}},view:'canvas',dispatch,onViewChange:noop,onHome:()=>setMode('home'),onPrompt:value=>window.submissions.push(value),onOrganizeCanvas:noop,onLoadArtifactHistory:noop,onRestoreArtifactRevision:noop,onGenerateVariants:noop,onKeep:noop,onRevert:noop,onPreviewCandidate:noop,onApplyCandidate:noop,onRetryAgentTask:noop,onCancelAgentTask:noop,onInspectAgentArtifact:noop}));}
    createRoot(window.document.getElementById('root')).render(React.createElement(Test));`;
  // Parallel browser harnesses must not replace one another's optimized dependencies.
  const cacheRoot = resolve(root, "node_modules/.cache/canvas-purpose-tests");
  mkdirSync(cacheRoot, { recursive: true });
  const cacheDir = mkdtempSync(resolve(cacheRoot, "vite-"));
  onTestFinished(() => {
    if (dirname(cacheDir) !== cacheRoot) throw new Error("Vite test cache escaped its cleanup directory.");
    rmSync(cacheDir, { recursive: true, force: true });
  });
  const vite = await createServer({ root: resolve(root), cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
    plugins: [{ name: "purpose-ui-test", resolveId(id) { if (id === "virtual:purpose-test") return "\0purpose-test"; }, load(id) { if (id === "\0purpose-test") return code; },
      configureServer(server) { server.middlewares.use(async (request, response, next) => {
        if (request.url !== "/test") return next();
        response.setHeader("content-type", "text/html"); response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><title>Design purpose</title></head><body><div id="root"></div><script type="module" src="/@id/virtual:purpose-test"></script></body></html>'));
      }); } }], server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } });
  await vite.listen();
  const address = vite.httpServer!.address(); if (!address || typeof address === "string") throw new Error("Test server has no port");
  const executablePath = [process.env["BROWSER_EXECUTABLE_PATH"], chromium.executablePath(), "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(path => path && existsSync(path));
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }).catch(async (error: unknown) => { await vite.close(); throw error; });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    page.on("console", (message: { type(): string; text(): string }) => { if (message.type() === "error") errors.push(message.text()); });
    await page.goto(`http://127.0.0.1:${address.port}/test`);
    const purpose = page.getByRole("combobox", { name: "App output", exact: true });
    await purpose.waitFor({ timeout: 15_000 }).catch((error: unknown) => { throw new Error(`${String(error)}\n${errors.join("\n")}`); });
    expect(await purpose.inputValue()).toBe("auto");
    await purpose.selectOption("design");
    expect(await page.getByText("Page-by-page visual designs", { exact: true }).isVisible()).toBe(true);
    await purpose.selectOption("prototype");
    expect(await page.getByText("A working interactive prototype", { exact: true }).isVisible()).toBe(true);
    const output = resolve(root, "../../output/html-app-quality"); mkdirSync(output, { recursive: true });
    await page.screenshot({ path: resolve(output, "purpose-home.png"), animations: "disabled" });
    await page.getByRole("button", { name: "Show workspace", exact: true }).click();
    await purpose.waitFor();
    expect(await purpose.inputValue()).toBe("auto");
    const prompt = page.locator('textarea[name="canvas-prompt"]');
    for (const value of ["auto", "design", "prototype"]) {
      await purpose.selectOption(value); await prompt.fill("Revise the selected page"); await page.getByRole("button", { name: "Send prompt", exact: true }).click();
    }
    expect((await page.evaluate("window.submissions")).map((value: { purpose?: string }) => value.purpose)).toEqual([undefined, "design", "prototype"]);
    expect(await page.evaluate("Object.hasOwn(window.submissions[0], 'purpose')")).toBe(false);
    const canvasPicker = page.locator('.prototype-chrome select[aria-label="Design page"]');
    await canvasPicker.selectOption("details.html");
    await page.waitForFunction("window.currentState.prototypes[0].activePageId === 'details.html'");
    const sourceBefore = await page.evaluate("JSON.stringify(window.canonical)");
    expect(await page.evaluate("window.canonical")).toEqual(await page.evaluate("JSON.parse(window.original)"));
    await page.getByRole("button", { name: "Preview", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Page designs preview", exact: true });
    await dialog.waitFor();
    expect(await dialog.getByRole("combobox", { name: "Design page" }).inputValue()).toBe("details.html");
    const preview = page.frameLocator('.preview-dialog .html-app-frame > iframe').frameLocator('iframe');
    const attachPreviewFrame = async () => {
      await page.locator('.preview-dialog .html-app-frame[data-app-state="ready"]').waitFor();
      const host = page.locator('.preview-dialog .html-app-frame > iframe');
      const outer = await (await host.elementHandle())!.contentFrame();
      // Chromium can omit an already-rendered opaque child from its CDP frame
      // tree. Reattach the identical source, as in html-renderer.browser.test.
      if (outer?.childFrames().length === 0) await host.evaluate((frame: HTMLIFrameElement) => { const source = frame.srcdoc; frame.srcdoc = source; });
    };
    await attachPreviewFrame();
    await preview.locator("h1").filter({ hasText: "Details design" }).waitFor({ timeout: 10_000 }).catch(async (error: unknown) => {
      await page.screenshot({ path: resolve(output, "purpose-preview-diagnostic.png") });
      const frames = await Promise.all(page.frames().map(async (frame: { url(): string; locator(selector: string): { innerText(): Promise<string> } }) => ({ url: frame.url(), text: await frame.locator("body").innerText().catch(() => "unavailable") })));
      throw new Error(`${String(error)}\n${JSON.stringify(frames)}\n${await page.locator('.preview-dialog .html-app-frame').evaluate((element: Element) => element.outerHTML.slice(0, 1200))}\n${errors.join("\n")}`);
    });
    await dialog.getByRole("combobox", { name: "Design page" }).selectOption("index.html");
    await attachPreviewFrame();
    await preview.locator("h1").filter({ hasText: "Home design" }).waitFor();
    await dialog.getByRole("combobox", { name: "Design page" }).selectOption("details.html");
    await attachPreviewFrame();
    await preview.locator("h1").filter({ hasText: "Details design" }).waitFor();
    await page.screenshot({ path: resolve(output, "purpose-design-preview.png"), animations: "disabled" });
    await dialog.getByRole("button", { name: "Edit page", exact: true }).click();
    expect(await page.getByRole("combobox", { name: "Content page", exact: true }).inputValue()).toBe("details.html");
    expect(await page.evaluate("JSON.stringify(window.canonical)")).toBe(sourceBefore);
    expect(await page.evaluate("window.currentState.pendingSavePrototypeIds")).toEqual([]);
    await page.getByRole("button", { name: "Show workflow", exact: true }).click();
    const workflowPurpose = page.getByRole("combobox", { name: "Workflow App output" });
    expect(await workflowPurpose.inputValue()).toBe("prototype");
    await workflowPurpose.selectOption("design");
    await page.getByLabel(/Generation intent/u).fill("Updated page direction");
    expect(await page.evaluate("window.workflowBlock.config")).toEqual({ intent: "Updated page direction", purpose: "design" });
  } finally { await browser.close(); await vite.close(); }
}, 90_000);
