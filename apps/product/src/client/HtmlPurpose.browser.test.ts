import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { BROWSER_TEST_MOUNT_TIMEOUT_MS, createIsolatedBrowserViteCache, startWarmBrowserViteServer } from "../test/browser-vite-harness";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");

it("selects output purpose, browses Design pages, and edits the selected page within the workspace", async () => {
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
    function Test(){const[mode,setMode]=useState('home'),[workspaceView,setWorkspaceView]=useState('canvas'),[purpose,setPurpose]=useState('auto'),[state,dispatch]=useReducer(workspaceReducer,initial),[block,setBlock]=useState({blockId:'prototype',kind:'prototype',label:'Prototype',position:{x:0,y:0},config:{intent:'Create pages'}});
      window.canonical=prototypeDocumentForContext(state.prototypes[0]);window.currentState=state;window.workflowBlock=block;
      return React.createElement(React.Fragment,null,React.createElement('nav',{'aria-label':'Test controls',style:{position:'fixed',top:0,right:0,zIndex:9999}},['home','workspace','workflow'].map(value=>React.createElement('button',{key:value,onClick:()=>setMode(value)},'Show '+value))),
        mode==='home'?React.createElement(IntentEntry,{state,dispatch,purpose,onPurposeChange:setPurpose,onCreate:event=>event.preventDefault(),onOpenSession:noop}):mode==='workflow'?React.createElement(WorkflowBlockInspector,{block,disabled:false,models:[],projectId:'project',researchSources:[],onChange:setBlock,onDelete:noop,onExpandList:noop,onUploadImage:noop}):
        React.createElement(WorkspaceShell,{state,operator:initialOperatorState,workspaceAccess:{projectId:'project',role:'owner',actor:{actorId:'owner',email:'owner@example.com',displayName:'Owner'},capabilities:{edit:true,comment:false,manageMembers:false}},view:workspaceView,dispatch,onViewChange:setWorkspaceView,onHome:()=>setMode('home'),onPrompt:value=>{window.submissions.push(value);return {retained:true};},onOrganizeCanvas:noop,onLoadArtifactHistory:noop,onRestoreArtifactRevision:noop,onGenerateVariants:noop,onKeep:noop,onRevert:noop,onPreviewCandidate:noop,onApplyCandidate:noop,onRetryAgentTask:noop,onCancelAgentTask:noop,onInspectAgentArtifact:noop}));}
    createRoot(window.document.getElementById('root')).render(React.createElement(Test));`;
  // Parallel browser harnesses must not replace one another's optimized dependencies.
  const cacheRoot = resolve(root, "node_modules/.cache/canvas-purpose-tests");
  const { cacheDir, cleanup } = createIsolatedBrowserViteCache(cacheRoot);
  onTestFinished(cleanup);
  const vite = await startWarmBrowserViteServer({ root: resolve(root), cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
    plugins: [{ name: "purpose-ui-test", resolveId(id) { if (id === "virtual:purpose-test") return "\0purpose-test"; }, load(id) { if (id === "\0purpose-test") return code; },
      configureServer(server) { server.middlewares.use(async (request, response, next) => {
        if (request.url !== "/test") return next();
        response.setHeader("content-type", "text/html"); response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><title>Design purpose</title><link rel="icon" href="data:,"></head><body><div id="root"></div><script type="module" src="/@id/virtual:purpose-test"></script></body></html>'));
      }); } }], server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } }, ["virtual:purpose-test"]);
  const address = vite.httpServer!.address(); if (!address || typeof address === "string") throw new Error("Test server has no port");
  const executablePath = process.env["BROWSER_EXECUTABLE_PATH"] || undefined;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }).catch(async (error: unknown) => { await vite.close(); throw error; });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors: string[] = [];
    const pageErrors: string[] = [];
    page.on("pageerror", (error: Error) => { errors.push(error.message); pageErrors.push(error.message); });
    page.on("console", (message: { type(): string; text(): string }) => { if (message.type() === "error") errors.push(message.text()); });
    await page.goto(`http://127.0.0.1:${address.port}/test`);
    const outputType = page.getByRole("combobox", { name: "Output type", exact: true });
    await outputType.waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS }).catch((error: unknown) => { throw new Error(`${String(error)}\n${errors.join("\n")}`); });
    expect(await outputType.inputValue()).toBe("auto");
    for (const value of ["design", "prototype", "poster", "scene"]) {
      await outputType.selectOption(value);
      expect(await outputType.inputValue()).toBe(value);
    }
    const output = resolve(root, "../../output/html-app-quality"); mkdirSync(output, { recursive: true });
    await page.screenshot({ path: resolve(output, "purpose-home.png"), animations: "disabled" });
    await page.getByRole("button", { name: "Show workspace", exact: true }).click();
    const purpose = page.getByRole("combobox", { name: "App output", exact: true });
    expect(await page.locator('.chatbox-options select[aria-label="App output"]').inputValue()).toBe("auto");
    const prompt = page.locator('textarea[name="canvas-prompt"]');
    for (const value of ["auto", "design", "prototype"]) {
      await page.getByLabel("Generation options", { exact: true }).click();
      await purpose.selectOption(value); await prompt.fill("Revise the selected page"); await page.getByRole("button", { name: "Send prompt", exact: true }).click();
    }
    expect((await page.evaluate("window.submissions")).map((value: { purpose?: string }) => value.purpose)).toEqual([undefined, "design", "prototype"]);
    expect(await page.evaluate("Object.hasOwn(window.submissions[0], 'purpose')")).toBe(false);
    await page.getByLabel("Generation options", { exact: true }).click();
    await page.getByRole("combobox", { name: "Prompt scope", exact: true }).selectOption("canvas");
    await outputType.selectOption("diagram");
    await expect.poll(() => page.getByLabel("Generation options", { exact: true }).innerText()).toContain("Diagram");
    await prompt.fill("Build a mobile checkout app screen");
    await page.getByRole("button", { name: "Send prompt", exact: true }).click();
    expect(await page.evaluate("window.submissions.at(-1)")).toMatchObject({ prompt: "Build a mobile checkout app screen", artifactKind: "diagram" });
    expect(await page.evaluate("Object.hasOwn(window.submissions.at(-1), 'purpose')")).toBe(false);
    await page.getByLabel("Generation options", { exact: true }).click();
    await outputType.selectOption("scene");
    await prompt.fill("A room in natural wood");
    await page.getByRole("button", { name: "Send prompt", exact: true }).click();
    expect(await page.evaluate("window.submissions.at(-1)")).toMatchObject({ artifactKind: "scene" });
    expect(await page.evaluate("Object.hasOwn(window.submissions.at(-1), 'purpose')")).toBe(false);
    await page.getByLabel("Generation options", { exact: true }).click();
    await page.getByRole("combobox", { name: "Prompt scope", exact: true }).selectOption("prototype");
    expect(await purpose.inputValue()).toBe("auto");
    await prompt.fill("Revise this App");
    await page.getByRole("button", { name: "Send prompt", exact: true }).click();
    expect(await page.evaluate("Object.hasOwn(window.submissions.at(-1), 'artifactKind')")).toBe(false);
    const canvasPicker = page.locator('.prototype-chrome select[aria-label="Design page"]');
    await canvasPicker.selectOption("details.html");
    await page.waitForFunction("window.currentState.prototypes[0].activePageId === 'details.html'");
    const sourceBefore = await page.evaluate("JSON.stringify(window.canonical)");
    expect(await page.evaluate("window.canonical")).toEqual(await page.evaluate("JSON.parse(window.original)"));
    await page.getByRole("button", { name: "Preview", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Page designs preview", exact: true });
    await dialog.waitFor();
    expect(await dialog.getByRole("combobox", { name: "Design page" }).inputValue()).toBe("details.html");
    expect(await dialog.getByRole("combobox", { name: "Preview device" }).count()).toBe(0);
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
    const editor = page.getByRole("region", { name: "App editor", exact: true });
    await editor.waitFor();
    expect(await page.getByRole("dialog", { name: "App editor", exact: true }).count()).toBe(0);
    expect(await page.locator(".canvas-workspace:visible, .canvas-tool-dock:visible, .selection-hud:visible").count()).toBe(0);
    expect(await page.getByRole("combobox", { name: "Content page", exact: true }).inputValue()).toBe("details.html");
    expect(await page.evaluate("JSON.stringify(window.canonical)")).toBe(sourceBefore);
    expect(await page.evaluate("window.currentState.pendingSavePrototypeIds")).toEqual([]);
    for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }, { width: 768, height: 1024 }, { width: 390, height: 844 }, { width: 844, height: 390 }]) {
      await page.setViewportSize(viewport);
      await editor.getByRole("button", { name: "Content", exact: true }).click();
      const geometry = await editor.evaluate((element: HTMLElement) => {
        const bounds = (selector: string) => {
          const found = element.querySelector(selector);
          if (!found) throw new Error(`Missing editor element: ${selector}`);
          const rect = found.getBoundingClientRect();
          return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
        };
        const rect = element.getBoundingClientRect();
        const main = element.closest("main.session-canvas")?.getBoundingClientRect();
        const topbar = document.querySelector(".workspace-topbar")?.getBoundingClientRect();
        if (!main || !topbar) throw new Error("The editor must share the workspace with its topbar");
        return { modal: element.matches(":modal"), position: getComputedStyle(element).position, main: { left: main.left, top: main.top, right: main.right, bottom: main.bottom }, topbarBottom: topbar.bottom, left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: element.clientWidth, scrollWidth: element.scrollWidth, footer: bounds(".html-app-save"), reset: bounds(".html-app-source-actions > button:first-child"), save: bounds(".html-app-source-actions > button:last-child"), body: bounds(".design-review-content"), preview: bounds(".html-content-preview"), frame: bounds('iframe[title="Editable App content"]'), fields: bounds(".html-content-fields") };
      });
      expect(geometry.modal).toBe(false);
      expect(["absolute", "fixed"]).not.toContain(geometry.position);
      expect(geometry.left).toBeGreaterThanOrEqual(0);
      expect(geometry.top).toBeGreaterThanOrEqual(geometry.topbarBottom - 1);
      expect(geometry.right).toBeLessThanOrEqual(viewport.width + 1);
      expect(geometry.bottom).toBeLessThanOrEqual(viewport.height + 1);
      expect(geometry.left).toBeGreaterThanOrEqual(geometry.main.left - 1);
      expect(geometry.top).toBeGreaterThanOrEqual(geometry.main.top - 1);
      expect(geometry.right).toBeLessThanOrEqual(geometry.main.right + 1);
      expect(geometry.bottom).toBeLessThanOrEqual(geometry.main.bottom + 1);
      expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.width + 1);
      expect(geometry.footer.top).toBeGreaterThanOrEqual(0);
      expect(geometry.footer.bottom).toBeLessThanOrEqual(viewport.height + 1);
      expect(Math.abs(geometry.reset.top - geometry.save.top)).toBeLessThanOrEqual(1);
      expect(Math.abs(geometry.reset.height - geometry.save.height)).toBeLessThanOrEqual(1);
      expect(geometry.body.bottom).toBeLessThanOrEqual(geometry.footer.top + 1);
      expect(geometry.frame.width).toBeGreaterThan(100);
      expect(geometry.frame.height).toBeGreaterThan(100);
      if (viewport.width > 760) expect(geometry.preview.right).toBeLessThanOrEqual(geometry.fields.left + 1);
      else expect(geometry.preview.bottom).toBeLessThanOrEqual(geometry.fields.top + 1);
      await editor.getByRole("textbox", { name: "Text content", exact: true }).scrollIntoViewIfNeeded();
      expect(await editor.getByRole("button", { name: "Save changes", exact: true }).evaluate((element: HTMLElement) => {
        const rect = element.getBoundingClientRect();
        return rect.top >= 0 && rect.bottom <= innerHeight && element.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
      })).toBe(true);
      await page.screenshot({ path: resolve(output, `content-editor-${viewport.width}x${viewport.height}.png`), animations: "disabled", style: 'nav[aria-label="Test controls"] { visibility:hidden !important; }' });
      await editor.getByRole("button", { name: "Settings", exact: true }).click();
      expect(await editor.getByRole("combobox", { name: "Device frame", exact: true }).count()).toBe(0);
      expect(await editor.getByRole("link", { name: "Download source ZIP", exact: true }).getAttribute("href")).toContain("/revision-pages/export.zip");
      await editor.getByRole("button", { name: "Source", exact: true }).click();
      const source = editor.getByRole("textbox", { name: "Source for details.html", exact: true });
      await source.scrollIntoViewIfNeeded();
      await source.focus();
      await page.keyboard.press("ArrowDown");
      expect(await source.evaluate((element: HTMLElement) => document.activeElement === element)).toBe(true);
      expect(await source.inputValue()).toContain("Details design");
      expect(await editor.getByRole("button", { name: "Save source", exact: true }).evaluate((element: HTMLElement) => {
        const rect = element.getBoundingClientRect();
        return rect.top >= 0 && rect.bottom <= innerHeight && element.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
      })).toBe(true);
      if (viewport.height === 390) await page.screenshot({ path: resolve(output, "source-editor-844x390.png"), animations: "disabled", style: 'nav[aria-label="Test controls"] { visibility:hidden !important; }' });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await editor.getByRole("button", { name: "Content", exact: true }).click();
    const text = editor.getByRole("textbox", { name: "Text content", exact: true });
    expect(await text.inputValue()).toBe("Details design");
    await text.fill("Edited details design");
    await page.getByRole("button", { name: "Back to sessions", exact: true }).click();
    expect(await editor.isVisible()).toBe(true);
    expect(await text.inputValue()).toBe("Edited details design");
    expect(await editor.getByRole("alert").innerText()).toContain("Save changes or reset edits before leaving this workspace");
    await page.setViewportSize({ width: 390, height: 844 });
    const assistant = page.getByRole("complementary", { name: "Canvas chat", exact: true });
    expect(await assistant.isVisible()).toBe(false);
    await editor.getByRole("button", { name: "Ask Canvas", exact: true }).click();
    await assistant.waitFor({ state: "visible" });
    expect(await assistant.locator('textarea[name="canvas-prompt"]').evaluate((element: HTMLElement) => document.activeElement === element)).toBe(true);
    expect(await editor.isVisible()).toBe(true);
    await assistant.getByRole("button", { name: "Close Canvas Chat", exact: true }).click();
    await assistant.waitFor({ state: "hidden" });
    expect(await text.inputValue()).toBe("Edited details design");
    await page.setViewportSize({ width: 1440, height: 900 });
    const selectionBeforeShortcuts = await page.evaluate("window.currentState.selection");
    for (const shortcut of ["Delete", "Backspace", "Control+z", "Control+d"]) {
      await editor.getByRole("button", { name: "Content", exact: true }).focus();
      await page.keyboard.press(shortcut);
      expect(await editor.isVisible()).toBe(true);
      expect(await page.evaluate("window.currentState.prototypes.map(prototype => prototype.id)")).toEqual(["pages"]);
      expect(await page.evaluate("window.currentState.selection")).toEqual(selectionBeforeShortcuts);
      expect(await page.evaluate("JSON.stringify(window.canonical)")).toBe(sourceBefore);
      if (shortcut === "Control+z") await text.fill("Edited details design");
      else expect(await text.inputValue(), `${shortcut} from a mode button must retain the editor draft`).toBe("Edited details design");
    }
    await editor.getByRole("button", { name: "Close App editor", exact: true }).click();
    expect(await editor.isVisible()).toBe(true);
    expect(await editor.getByRole("alert").innerText()).toContain("Save changes or reset edits");
    await page.keyboard.press("Escape");
    expect(await text.inputValue()).toBe("Edited details design");
    // Workspace navigation remains usable while the editor holds an unsaved draft.
    const workspaceNavigation = page.getByRole("navigation", { name: "Workspace navigation", exact: true });
    await workspaceNavigation.getByRole("button", { name: "Workflow builder · server required", exact: true }).click();
    await editor.waitFor({ state: "hidden" });
    expect(await workspaceNavigation.getByRole("button", { name: "Workflow builder · server required", exact: true }).getAttribute("aria-pressed")).toBe("true");
    expect(await page.getByRole("dialog", { name: "App editor", exact: true }).count()).toBe(0);
    await workspaceNavigation.getByRole("button", { name: "Artifact canvas", exact: true }).click();
    await editor.waitFor({ state: "visible" });
    expect(await text.inputValue()).toBe("Edited details design");
    expect(await workspaceNavigation.getByRole("button", { name: "Artifact canvas", exact: true }).getAttribute("aria-pressed")).toBe("true");
    expect(await editor.evaluate((element: HTMLElement) => element.matches(":modal"))).toBe(false);
    expect(await page.locator(".canvas-workspace:visible, .canvas-tool-dock:visible, .selection-hud:visible").count()).toBe(0);
    for (const shortcut of ["Delete", "Backspace", "Control+z", "Control+d"]) {
      await workspaceNavigation.getByRole("button", { name: "Artifact canvas", exact: true }).focus();
      await page.keyboard.press(shortcut);
      expect(await page.evaluate("window.currentState.prototypes.map(prototype => prototype.id)")).toEqual(["pages"]);
      expect(await page.evaluate("window.currentState.selection")).toEqual(selectionBeforeShortcuts);
      expect(await page.evaluate("JSON.stringify(window.canonical)")).toBe(sourceBefore);
      if (shortcut === "Control+z") await text.fill("Edited details design");
      else expect(await text.inputValue(), `${shortcut} from the workspace topbar must retain the editor draft`).toBe("Edited details design");
    }
    await editor.getByRole("button", { name: "Source", exact: true }).click();
    expect(await editor.getByRole("textbox", { name: "Source for details.html", exact: true }).inputValue()).toContain("Edited details design");
    await editor.getByRole("button", { name: "Settings", exact: true }).click();
    await editor.getByRole("button", { name: "Reset edits", exact: true }).click();
    await editor.getByRole("button", { name: "Content", exact: true }).click();
    expect(await text.inputValue()).toBe("Details design");
    expect(await page.evaluate("JSON.stringify(window.canonical)")).toBe(sourceBefore);
    await editor.getByRole("button", { name: "Open interactive preview", exact: true }).click();
    await dialog.waitFor();
    expect(await dialog.evaluate((element: HTMLElement) => element.matches(":modal"))).toBe(true);
    await dialog.getByRole("button", { name: "Close preview", exact: true }).click();
    expect(await editor.isVisible()).toBe(true);
    await text.fill("Edited details design");
    await editor.getByRole("button", { name: "Save changes", exact: true }).click();
    await page.waitForFunction("window.canonical.files.find(file => file.path === 'details.html').content.includes('Edited details design')");
    expect(await page.evaluate("window.canonical.files.find(file => file.path === 'index.html').content")).toBe(JSON.parse(sourceBefore).files[0].content);
    await editor.getByRole("button", { name: "Close App editor", exact: true }).click();
    expect(await editor.isVisible()).toBe(false);
    expect(await page.locator(".canvas-workspace").isVisible()).toBe(true);
    expect(await page.getByRole("group", { name: "Canvas tools", exact: true }).isVisible()).toBe(true);
    await page.getByRole("button", { name: "Back to sessions", exact: true }).click();
    expect(await page.locator("main.session-canvas").count()).toBe(0);
    expect(await outputType.isVisible()).toBe(true);
    await page.getByRole("button", { name: "Show workflow", exact: true }).click();
    const workflowPurpose = page.getByRole("combobox", { name: "Workflow App output" });
    expect(await workflowPurpose.inputValue()).toBe("prototype");
    await workflowPurpose.selectOption("design");
    await page.getByLabel(/Generation intent/u).fill("Updated page direction");
    expect(await page.evaluate("window.workflowBlock.config")).toEqual({ intent: "Updated page direction", purpose: "design" });
    expect(pageErrors).toEqual([]);
  } finally { await browser.close(); await vite.close(); }
}, 90_000);
