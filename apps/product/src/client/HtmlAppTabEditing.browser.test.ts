import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { BROWSER_TEST_MOUNT_TIMEOUT_MS, createIsolatedBrowserViteCache, startWarmBrowserViteServer } from "../test/browser-vite-harness";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");

it("edits the current App tab in its mounted canvas while retaining runtime state", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const source = `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>
    *{box-sizing:border-box}body{margin:0;background:#f5f4ef;color:#202f29;font:16px Arial,sans-serif}header{padding:28px 24px 20px;background:#e5eddf;border-bottom:1px solid #ccd7c8}header small{letter-spacing:2px;font-size:11px}header strong{display:block;font-size:25px;margin-top:8px}#app-scroll{height:480px;overflow:auto;padding:28px 24px}h1{font-size:28px;line-height:1.1;margin:32px 0 14px}p{line-height:1.6;color:#52605a}.card{padding:20px;background:white;border-radius:16px;margin:22px 0;border:1px solid #e2e5dd}input{display:block;width:100%;padding:12px;margin:10px 0 20px;border:1px solid #b9c8b7;border-radius:8px;font:inherit}button{font:inherit;cursor:pointer}.card button{padding:10px 15px;background:#264b3b;color:white;border:0;border-radius:8px}.spacer{height:260px;border-top:1px solid #dce2d8;margin-top:28px;padding-top:20px}nav{display:flex;gap:8px;padding:14px;background:white;border-top:1px solid #d8dfd4}nav button{flex:1;border:0;border-radius:10px;background:transparent;padding:12px 4px;font-size:13px;color:#66736b}nav button[aria-selected=true]{background:#e6efe2;color:#254b39;font-weight:bold}[hidden]{display:none!important}
    </style></head><body><header><small>FIELDNOTES / PERSONAL SPACE</small><strong>A quieter kind of day.</strong></header>
    <main id="app-scroll"><section id="first" role="tabpanel"><h1>Today in the garden</h1><p>Small ideas, collected every day.</p><div class="card"><h2>Morning ritual</h2><p>Water the plants and make room for a fresh start.</p></div></section>
    <section id="second" role="tabpanel" hidden><h1>Your saved moments</h1><p>The things you want to return to.</p></section>
    <section id="third" role="tabpanel" hidden><h1>Make this space yours</h1><p>A little room for your daily intentions.</p><div class="card"><label for="intention">Today’s intention</label><input id="intention" placeholder="What matters today?"><button id="increment" type="button">Add a moment</button><output id="count" aria-label="Moments">0</output></div><div class="spacer"><p>Keep growing at your own pace.</p></div></section></main>
    <nav aria-label="App tabs" role="tablist"><button type="button" role="tab" aria-selected="true" data-panel="first">Today</button><button type="button" role="tab" aria-selected="false" data-panel="second">Saved</button><button type="button" role="tab" aria-selected="false" data-panel="third">Your space</button></nav>
    <script>window.runtimeSession=String(Math.random());window.moments=0;document.querySelectorAll('[data-panel]').forEach(button=>button.addEventListener('click',()=>{document.querySelectorAll('[role=tabpanel]').forEach(panel=>panel.hidden=panel.id!==button.dataset.panel);document.querySelectorAll('[data-panel]').forEach(tab=>tab.setAttribute('aria-selected',String(tab===button)));}));document.getElementById('increment').addEventListener('click',()=>{document.getElementById('count').textContent=String(++window.moments);});</script></body></html>`;
  const appDocument = { schemaVersion: 1, kind: "html", prototypeId: "tab-app", name: "Fieldnotes", preset: "mobile", purpose: "prototype", entrypoint: "index.html", defaultViewport: { width: 390, height: 680 }, createdAt: "2026-09-15", updatedAt: "2026-09-15", files: [{ path: "index.html", content: source }] };
  const code = `import React,{useReducer,useState}from'react';import{createRoot}from'react-dom/client';import{WorkspaceShell}from'/src/client/WorkspaceShell.tsx';import{initialOperatorState}from'/src/client/operator-state.ts';import{createInitialWorkspaceState,workspaceReducer}from'/src/client/workspace-state.ts';import{prototypeFromRevisionResponse,prototypeDocumentForContext}from'/src/client/product-adapter.ts';import'/src/client/styles.css';import'/src/client/home.css';
    const document=${JSON.stringify(appDocument)};const prototype=prototypeFromRevisionResponse({revisionId:'development:tab-app',revisionNumber:1,status:'draft',document});const initial=createInitialWorkspaceState({projectId:'project',projectName:'Fieldnotes',intent:'A personal mobile space',prototypes:[prototype],conversations:[]});initial.selection={prototypeId:prototype.id,nodeIds:[]};initial.promptScope='prototype';const noop=()=>{};
    window.sentPrompts=[];
    function Test(){const[state,dispatch]=useReducer(workspaceReducer,initial),[view,setView]=useState('canvas');window.canonical=prototypeDocumentForContext(state.prototypes[0]);window.currentState=state;window.dispatch=dispatch;return React.createElement(WorkspaceShell,{state,operator:initialOperatorState,workspaceAccess:{projectId:'project',role:'owner',actor:{actorId:'owner',email:'owner@example.com',displayName:'Owner'},capabilities:{edit:true,comment:false,manageMembers:false}},view,dispatch,onViewChange:setView,onHome:noop,onPrompt:({prompt})=>{window.sentPrompts.push(prompt);return {retained:true}},onOrganizeCanvas:noop,onLoadArtifactHistory:noop,onRestoreArtifactRevision:noop,onGenerateVariants:noop,onKeep:noop,onRevert:noop,onPreviewCandidate:noop,onApplyCandidate:noop,onRetryAgentTask:noop,onCancelAgentTask:noop,onInspectAgentArtifact:noop});}createRoot(window.document.getElementById('root')).render(React.createElement(Test));`;
  const cacheRoot = resolve(root, "node_modules/.cache/canvas-tab-edit-tests");
  const { cacheDir, cleanup } = createIsolatedBrowserViteCache(cacheRoot);
  onTestFinished(cleanup);
  const vite = await startWarmBrowserViteServer({ root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
    plugins: [{ name: "tab-edit-ui-test", resolveId(id) { if (id === "virtual:tab-edit-test") return "\0tab-edit-test"; }, load(id) { if (id === "\0tab-edit-test") return code; }, configureServer(server) { server.middlewares.use(async (request, response, next) => {
      if (request.url !== "/test") return next();
      response.setHeader("content-type", "text/html");
      response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><title>App tab editing</title><link rel="icon" href="data:,"></head><body><div id="root"></div><script type="module" src="/@id/virtual:tab-edit-test"></script></body></html>'));
    }); } }], server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } }, ["virtual:tab-edit-test"]);
  const address = vite.httpServer!.address();
  if (!address || typeof address === "string") throw new Error("Test server has no port");
  const executablePath = process.env["BROWSER_EXECUTABLE_PATH"] || undefined;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }).catch(async (error: unknown) => { await vite.close(); throw error; });
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1100 } });
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    const outputRoot = resolve(root, "../../output/html-app-tab-edit");
    mkdirSync(outputRoot, { recursive: true });
    const output = mkdtempSync(resolve(outputRoot, "run-"));
    await page.goto(`http://127.0.0.1:${address.port}/test`, { waitUntil: "domcontentloaded" });
    const canvasHost = page.locator('.canvas-workspace .html-app-canvas > iframe');
    await page.locator('.canvas-workspace .html-app-canvas[data-app-state="ready"]').waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS }).catch(async (error: unknown) => {
      await page.screenshot({ path: resolve(output, "initialization-diagnostic.png") });
      throw new Error(`${String(error)}\n${errors.join("\n")}\n${await page.locator("body").innerText()}`);
    });
    await page.getByRole("button", { name: "Interact with Fieldnotes", exact: true }).click();
    const attachAppFrame = async () => {
      await page.locator('.canvas-workspace .html-app-canvas[data-app-state="ready"]').waitFor();
      const outer = await (await canvasHost.elementHandle())!.contentFrame();
      // Opaque srcdoc children can be missing from Chromium's initial CDP frame tree.
      // Only reattach before runtime checks, or following an explicit Undo/Redo reload.
      if (outer?.childFrames().length === 0) await canvasHost.evaluate((frame: HTMLIFrameElement) => { const source = frame.srcdoc; frame.srcdoc = source; });
    };
    await attachAppFrame();
    const app = page.frameLocator('.canvas-workspace .html-app-canvas > iframe').frameLocator('iframe');
    // Canvas zoom transforms both iframe levels. Native pointer coordinates avoid
    // Chromium's locator hit-testing discrepancy for transformed opaque frames.
    const clickApp = async (selector: string) => {
      const bounds = await canvasHost.boundingBox();
      if (!bounds) throw new Error("The running App must remain visible");
      const point = await app.locator(selector).evaluate((element: HTMLElement) => { const rect = element.getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, width: innerWidth, height: innerHeight }; });
      await page.mouse.click(bounds.x + point.x * bounds.width / point.width, bounds.y + point.y * bounds.height / point.height);
    };
    await app.getByRole("heading", { name: "Today in the garden", exact: true }).waitFor();
    await clickApp('[data-panel="third"]');
    await app.getByRole("heading", { name: "Make this space yours", exact: true }).waitFor({ timeout: 5_000 }).catch(async (error: unknown) => {
      await page.screenshot({ path: resolve(output, "tab-navigation-diagnostic.png") });
      throw new Error(`${String(error)}\n${errors.join("\n")}\n${await app.locator("body").innerText()}`);
    });
    await app.getByLabel("Today’s intention", { exact: true }).fill("Keep my current state");
    await clickApp("#increment");
    await clickApp("#increment");
    await app.locator("#app-scroll").evaluate((element: HTMLElement) => { element.scrollTop = 32; });
    const runtime = await app.locator("body").evaluate(() => ({ session: (window as unknown as { runtimeSession: string }).runtimeSession, scrollTop: document.getElementById("app-scroll")!.scrollTop }));
    const frameBoundsBefore = await canvasHost.boundingBox();
    await canvasHost.evaluate((frame: HTMLIFrameElement) => { (window as unknown as { originalAppFrame: HTMLIFrameElement }).originalAppFrame = frame; });
    await page.screenshot({ path: resolve(output, "01-third-tab-before-edit.png"), animations: "disabled" });
    await page.getByRole("button", { name: "Edit App", exact: true }).click();
    const editor = page.getByRole("region", { name: "App editor", exact: true });
    await editor.waitFor();
    await page.screenshot({ path: resolve(output, "02-open-editor.png"), animations: "disabled" });
    expect(await page.locator(".canvas-workspace").isVisible(), "Opening Edit App must retain the visible original canvas").toBe(true);
    expect(await canvasHost.boundingBox(), "Opening Edit App must not move or resize the prototype").toEqual(frameBoundsBefore);
    expect(await page.locator('iframe[title="Editable App content"]').count(), "Editing must reuse the current App instead of mounting a second UI").toBe(0);
    const expectRuntime = async (preserveScroll = true) => {
      expect(await canvasHost.evaluate((frame: HTMLIFrameElement) => frame === (window as unknown as { originalAppFrame: HTMLIFrameElement }).originalAppFrame)).toBe(true);
      const currentRuntime = await app.locator("body").evaluate(() => ({ session: (window as unknown as { runtimeSession: string }).runtimeSession, scrollTop: document.getElementById("app-scroll")!.scrollTop }));
      expect(currentRuntime.session).toBe(runtime.session);
      if (preserveScroll) expect(currentRuntime.scrollTop).toBe(runtime.scrollTop);
      expect(await app.getByRole("tab", { name: "Your space", exact: true }).getAttribute("aria-selected")).toBe("true");
      expect(await app.getByLabel("Today’s intention", { exact: true }).inputValue()).toBe("Keep my current state");
      expect(await app.locator("#count").innerText()).toBe("2");
    };
    await expectRuntime();
    await clickApp("#third h1");
    const text = editor.getByRole("textbox", { name: "Text content", exact: true });
    await text.waitFor();
    await expect.poll(() => text.inputValue()).toBe("Make this space yours");
    const boldCheckbox = editor.getByRole("checkbox", { name: "Bold text", exact: true });
    expect(await boldCheckbox.isChecked(), "Computed bold on <h1> must check Bold text initially").toBe(true);
    await boldCheckbox.uncheck();
    await expect.poll(() => app.locator("#third h1").evaluate((element: HTMLElement) => getComputedStyle(element).fontWeight)).toBe("400");
    await boldCheckbox.check();
    await expect.poll(() => app.locator("#third h1").evaluate((element: HTMLElement) => element.style.getPropertyValue("font-weight"))).toBe("");
    await editor.getByRole("button", { name: "Reset edits", exact: true }).click();
    await clickApp("#third h1");
    await text.waitFor();
    const saveBadge = page.locator(".sync-badge");
    expect(await saveBadge.innerText()).not.toContain("Editor unsaved");
    await text.fill("Your own quiet corner");
    await expect.poll(() => saveBadge.innerText()).toContain("Editor unsaved");
    await page.evaluate("window.dispatch({type:'setSyncStatus',status:'error'})");
    await expect.poll(() => saveBadge.innerText()).toContain("Canvas save failed");
    expect(await saveBadge.innerText()).toContain("Editor unsaved");
    await page.screenshot({ path: resolve(output, "04-canvas-error-with-editor-draft.png"), animations: "disabled" });
    await editor.getByRole("textbox", { name: "Text color", exact: true }).fill("#854d0e");
    await app.getByRole("heading", { name: "Your own quiet corner", exact: true }).waitFor();
    await expect.poll(() => app.locator("#third h1").evaluate((element: HTMLElement) => getComputedStyle(element).color)).toBe("rgb(133, 77, 14)");
    expect(await page.evaluate("window.canonical.files[0].content")).toBe(source);
    await expectRuntime();
    await editor.getByRole("button", { name: "Save changes", exact: true }).click();
    await page.waitForFunction("window.canonical.files[0].content.includes('Your own quiet corner')");
    await expect.poll(() => saveBadge.innerText()).not.toContain("Editor unsaved");
    await expect.poll(() => saveBadge.innerText()).toContain("Canvas unsaved");
    const saved = await page.evaluate("window.canonical.files[0].content") as string;
    expect(saved).toContain("Today in the garden");
    expect(saved).toContain("Your saved moments");
    expect(saved).not.toContain("Keep my current state");
    expect(saved).not.toContain("canvas-html-content");
    expect(await page.evaluate((values: { before: string; after: string }) => {
      const original = new DOMParser().parseFromString(values.before, "text/html");
      const updated = new DOMParser().parseFromString(values.after, "text/html");
      updated.querySelector("#third h1")!.replaceWith(original.querySelector("#third h1")!.cloneNode(true));
      return updated.documentElement.outerHTML === original.documentElement.outerHTML;
    }, { before: source, after: saved })).toBe(true);
    await expectRuntime();
    await page.screenshot({ path: resolve(output, "03-third-tab-saved.png"), animations: "disabled" });
    await editor.getByRole("button", { name: "Close App editor", exact: true }).click();
    await editor.waitFor({ state: "hidden" });
    await expectRuntime();
    await page.getByRole("button", { name: "Edit App", exact: true }).click();
    await editor.waitFor();
    await expectRuntime();
    await clickApp("#third h1");
    expect(await saveBadge.innerText()).not.toContain("Editor unsaved");
    await text.fill("Discard this draft");
    await expect.poll(() => saveBadge.innerText()).toContain("Editor unsaved");
    await app.getByRole("heading", { name: "Discard this draft", exact: true }).waitFor();
    const workspaceNavigation = page.getByRole("navigation", { name: "Workspace navigation", exact: true });
    await workspaceNavigation.getByRole("button", { name: "Workflow builder · server required", exact: true }).click();
    await editor.waitFor({ state: "hidden" });
    expect(await canvasHost.evaluate((frame: HTMLIFrameElement) => frame === (window as unknown as { originalAppFrame: HTMLIFrameElement }).originalAppFrame && frame.isConnected)).toBe(true);
    await workspaceNavigation.getByRole("button", { name: "Artifact canvas", exact: true }).click();
    await editor.waitFor();
    expect(await text.inputValue()).toBe("Discard this draft");
    expect(await saveBadge.innerText()).toContain("Editor unsaved");
    await expectRuntime();
    await editor.getByRole("button", { name: "Source", exact: true }).click();
    const sourceField = editor.getByRole("textbox", { name: "Source for index.html", exact: true });
    const beforeTyping = await sourceField.inputValue();
    expect(beforeTyping).toContain("Discard this draft");
    await sourceField.press("Control+End");
    await page.keyboard.insertText("\n".repeat(90) + "<!-- preview draft -->");
    const position = () => sourceField.evaluate((field: HTMLTextAreaElement) => ({
      start: field.selectionStart, end: field.selectionEnd, scroll: field.scrollTop,
    }));
    const draftSource = await sourceField.inputValue();
    expect(draftSource).toContain("<!-- preview draft -->");
    // Reproduce Firefox stopping short of the final line without racing its native scroll.
    const endScroll = await sourceField.evaluate((field: HTMLTextAreaElement) => {
      const releaseEnd = (start: number) => {
        field.setSelectionRange(start, field.textLength);
        field.scrollTop = 0;
        field.dispatchEvent(new KeyboardEvent("keyup", { key: "End", ctrlKey: true, bubbles: true }));
        return field.scrollTop;
      };
      return { range: releaseEnd(0), caret: releaseEnd(field.textLength), bottom: field.scrollHeight - field.clientHeight };
    });
    expect(endScroll.bottom).toBeGreaterThan(0);
    expect(endScroll.range).toBe(0);
    expect(endScroll.caret).toBe(endScroll.bottom);
    await sourceField.evaluate((field: HTMLTextAreaElement) => {
      field.setSelectionRange(field.value.length - 75, field.value.length - 70);
      field.scrollTop = 500;
    });
    const beforePreview = await position();
    expect(beforePreview.scroll).toBeGreaterThan(0);
    for (const action of ["Show", "Hide"]) {
      await editor.getByRole("button", { name: `${action} embedded preview`, exact: true }).click();
      await editor.getByRole("complementary", { name: "Embedded App preview", exact: true }).waitFor({ state: action === "Show" ? "visible" : "hidden" });
      expect(await position()).toEqual(beforePreview);
      expect(await sourceField.inputValue()).toBe(draftSource);
    }
    await sourceField.press("ControlOrMeta+z");
    await expect.poll(() => sourceField.inputValue()).toBe(beforeTyping);
    // Starting a short line from a horizontally scrolled one must leave its text visible.
    const sourceLeft = () => sourceField.evaluate((field: HTMLTextAreaElement) => field.scrollLeft);
    await sourceField.press("Control+End");
    expect(await sourceLeft()).toBeGreaterThan(0);
    await page.keyboard.insertText("\n<!-- ok -->");
    expect(await sourceField.inputValue()).toBe(beforeTyping + "\n<!-- ok -->");
    expect(await sourceLeft()).toBe(0);
    await sourceField.press("ControlOrMeta+z");
    await expect.poll(() => sourceField.inputValue()).toBe(beforeTyping);
    await expectRuntime();
    await editor.getByRole("button", { name: "Settings", exact: true }).click();
    const heightInput = editor.getByRole("spinbutton", { name: "App viewport height", exact: true });
    await heightInput.fill("");
    await heightInput.press("Enter");
    expect(await heightInput.inputValue(), "Empty viewport height must reset cleanly").toBe("680");
    await editor.getByRole("button", { name: "Show embedded preview", exact: true }).click();
    await editor.getByRole("complementary", { name: "Embedded App preview", exact: true }).waitFor();
    await editor.getByRole("button", { name: "Hide embedded preview", exact: true }).click();
    await expectRuntime();
    await editor.getByRole("button", { name: "Reset edits", exact: true }).click();
    await expect.poll(() => saveBadge.innerText()).not.toContain("Editor unsaved");
    await app.getByRole("heading", { name: "Your own quiet corner", exact: true }).waitFor();
    await expectRuntime();
    await editor.getByRole("button", { name: "Content", exact: true }).click();
    await clickApp('[data-panel="first"]');
    await app.getByRole("heading", { name: "Today in the garden", exact: true }).waitFor();
    await clickApp("#first h1");
    await expect.poll(() => text.inputValue()).toBe("Today in the garden");
    const options = await editor.getByRole("combobox", { name: "Page content", exact: true }).locator("option").allTextContents();
    expect(options.some((option: string) => option.includes("Today in the garden"))).toBe(true);
    expect(options.some((option: string) => option.includes("Your own quiet corner") || option.includes("Your saved moments"))).toBe(false);
    await clickApp('[data-panel="third"]');
    await clickApp("#third h1");
    await expect.poll(() => text.inputValue()).toBe("Your own quiet corner");
    expect(await page.evaluate("window.canonical.files[0].content")).toBe(saved);
    // The App itself resets scroll when switching to a shorter panel.
    await expectRuntime(false);
    await editor.getByRole("button", { name: "Close App editor", exact: true }).click();
    await editor.waitFor({ state: "hidden" });
    expect(await saveBadge.innerText()).not.toContain("Editor unsaved");
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await page.waitForFunction("window.canonical.files[0].content.includes('Make this space yours')");
    await attachAppFrame();
    await app.getByRole("heading", { name: "Today in the garden", exact: true }).waitFor();
    await clickApp('[data-panel="third"]');
    await app.getByRole("heading", { name: "Make this space yours", exact: true }).waitFor();
    expect(await page.evaluate("window.canonical.files[0].content")).toBe(source);
    await page.getByRole("button", { name: "Redo", exact: true }).click();
    await page.waitForFunction("window.canonical.files[0].content.includes('Your own quiet corner')");
    await attachAppFrame();
    await app.getByRole("heading", { name: "Today in the garden", exact: true }).waitFor();
    await clickApp('[data-panel="third"]');
    await app.getByRole("heading", { name: "Your own quiet corner", exact: true }).waitFor();
    expect(await page.evaluate("window.canonical.files[0].content")).toBe(saved);
    await page.getByRole("button", { name: "Edit App", exact: true }).click();
    await editor.waitFor();
    await editor.getByRole("button", { name: "Settings", exact: true }).click();
    const widthInput = editor.getByRole("spinbutton", { name: "App viewport width", exact: true });
    await widthInput.fill("100");
    await widthInput.press("Enter");
    expect(await widthInput.inputValue(), "Out-of-range viewport width < 240 must clamp to 240 on Enter").toBe("240");
    await widthInput.fill("5000");
    await widthInput.press("Enter");
    expect(await widthInput.inputValue(), "Out-of-range viewport width > 4096 must clamp to 4096 on Enter").toBe("4096");
    await widthInput.fill("390");
    await widthInput.press("Enter");
    expect(await widthInput.inputValue()).toBe("390");
    await editor.getByRole("button", { name: "Content", exact: true }).click();
    await clickApp("#third h1");
    await text.waitFor();
    // The selection badge ignores pointer events, so a normal click can pass through an obstruction.
    const selectionOnTop = () => page.locator(".selection-hud").evaluate((badge: HTMLElement) => {
      const rect = badge.getBoundingClientRect();
      const previous = badge.style.pointerEvents;
      try {
        badge.style.pointerEvents = "auto";
        return badge.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
      } finally {
        badge.style.pointerEvents = previous;
      }
    });
    const layouts = [];
    for (const viewport of [{ width: 1600, height: 1100 }, { width: 1280, height: 900 }, { width: 768, height: 1024 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await page.goto(`http://127.0.0.1:${address.port}/test`, { waitUntil: "domcontentloaded" });
      await page.getByRole("button", { name: "Edit App", exact: true }).waitFor();
      if (viewport.width > 720) expect(await selectionOnTop()).toBe(true);
      // Start each layout at its real viewport size; Enter focuses the selected App.
      await page.keyboard.press("Enter");
      await attachAppFrame();
      await app.getByRole("heading", { name: "Today in the garden", exact: true }).waitFor();
      await clickApp('[data-panel="third"]');
      await app.getByRole("heading", { name: "Make this space yours", exact: true }).waitFor();
      await app.getByLabel("Today’s intention", { exact: true }).fill("Keep my current state");
      await clickApp("#increment");
      await page.getByRole("button", { name: "Edit App", exact: true }).click();
      await editor.waitFor();
      await clickApp("#third h1");
      await text.waitFor();
      const geometry = await editor.evaluate((element: HTMLElement) => {
        const bounds = (target: Element | null) => { if (!target) return null; const rect = target.getBoundingClientRect(); return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height }; };
        const save = element.querySelector(".html-app-source-actions > button:last-child")!;
        const saveRect = save.getBoundingClientRect();
        const style = getComputedStyle(save), parentStyle = getComputedStyle(save.parentElement!);
        return { editor: bounds(element), app: bounds(document.querySelector(".canvas-workspace .html-app-canvas > iframe")!), reset: bounds(element.querySelector(".html-app-source-actions > button:first-child")!), save: bounds(save), saveDisabled: (save as HTMLButtonElement).disabled, saveDisplay: style.display, saveOpacity: style.opacity, saveColor: style.color, saveBackground: style.backgroundColor, saveVisibility: style.visibility, saveParent: bounds(save.parentElement), saveParentStyle: { display: parentStyle.display, flex: parentStyle.flex, width: parentStyle.width, overflow: parentStyle.overflow }, saveVisibleAtCenter: save.contains(document.elementFromPoint(saveRect.left + saveRect.width / 2, saveRect.top + saveRect.height / 2)) };
      });
      layouts.push({ viewport, ...geometry });
      writeFileSync(resolve(output, "layout-evidence.json"), JSON.stringify(layouts, null, 2));
      await page.screenshot({ path: resolve(output, `layout-${viewport.width}x${viewport.height}.png`), animations: "disabled" });
      expect(geometry.editor!.bottom).toBeLessThanOrEqual(viewport.height + 1);
      expect(geometry.reset!.bottom).toBeLessThanOrEqual(viewport.height + 1);
      expect(geometry.save!.bottom).toBeLessThanOrEqual(viewport.height + 1);
      expect(geometry.saveVisibleAtCenter).toBe(true);
      if (viewport.width > 720) expect(await selectionOnTop()).toBe(viewport.width > 1080);
      if (viewport.width > 1080) {
        expect(geometry.editor!.right).toBeLessThanOrEqual(geometry.app!.left + 1);
        await editor.getByRole("button", { name: "Show embedded preview", exact: true }).click();
        expect(await selectionOnTop()).toBe(false);
        await editor.getByRole("button", { name: "Hide embedded preview", exact: true }).click();
        expect(await selectionOnTop()).toBe(true);
      } else {
        const headerButtons = await editor.evaluate((element: HTMLElement) => {
          const ask = element.querySelector(".html-app-assistant-action")?.getBoundingClientRect();
          const preview = element.querySelector(".html-app-preview-action")?.getBoundingClientRect();
          const collapse = element.querySelector(".html-app-collapse-action")?.getBoundingClientRect();
          return {
            ask: ask ? { left: ask.left, right: ask.right } : null,
            preview: preview ? { left: preview.left, right: preview.right } : null,
            collapse: collapse ? { left: collapse.left, right: collapse.right } : null,
          };
        });
        if (headerButtons.ask && headerButtons.preview) {
          expect(headerButtons.ask.right).toBeLessThanOrEqual(headerButtons.preview.left + 1);
        }
        if (headerButtons.preview && headerButtons.collapse) {
          expect(headerButtons.preview.right).toBeLessThanOrEqual(headerButtons.collapse.left + 1);
        }
        const session = await app.locator("body").evaluate(() => (window as unknown as { runtimeSession: string }).runtimeSession);
        await canvasHost.evaluate((frame: HTMLIFrameElement) => { (window as unknown as { layoutAppFrame: HTMLIFrameElement }).layoutAppFrame = frame; });
        await editor.getByRole("button", { name: "Hide editing controls", exact: true }).click();
        expect(await editor.locator(".design-review-content").isVisible()).toBe(false);
        if (viewport.width > 720) expect(await selectionOnTop()).toBe(false);
        await clickApp('[data-panel="first"]');
        await app.getByRole("heading", { name: "Today in the garden", exact: true }).waitFor();
        await clickApp('[data-panel="third"]');
        await app.getByRole("heading", { name: "Make this space yours", exact: true }).waitFor();
        await editor.getByRole("button", { name: "Show editing controls", exact: true }).click();
        expect(await canvasHost.evaluate((frame: HTMLIFrameElement) => frame === (window as unknown as { layoutAppFrame: HTMLIFrameElement }).layoutAppFrame)).toBe(true);
        expect(await app.locator("body").evaluate(() => (window as unknown as { runtimeSession: string }).runtimeSession)).toBe(session);
        expect(await app.getByLabel("Today’s intention", { exact: true }).inputValue()).toBe("Keep my current state");
        expect(await app.locator("#count").innerText()).toBe("1");
      }
    }
    // Rotate the open phone editor. A textarea can have a box even when its scrollport is empty.
    await editor.getByRole("button", { name: "Source", exact: true }).click();
    const unmodified = await sourceField.inputValue();
    const visibleAtCenter = (element: HTMLElement) => {
      const rect = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
    };
    const expectedPrompts: string[] = [];
    for (const viewport of [{ width: 844, height: 390 }, { width: 568, height: 320 }]) {
      await page.setViewportSize(viewport);
      await sourceField.evaluate((field: HTMLTextAreaElement) => field.scrollIntoView({ block: "center" }));
      expect(await sourceField.evaluate(visibleAtCenter), `Source input at ${viewport.width}×${viewport.height}`).toBe(true);
      await sourceField.click();
      await page.keyboard.press("ControlOrMeta+End");
      await page.keyboard.insertText("<!-- landscape -->");
      await editor.getByRole("button", { name: "Close App editor", exact: true }).click();
      const warning = editor.getByRole("alert");
      expect(await warning.innerText()).toContain("Save changes or reset edits");
      await expect.poll(() => warning.evaluate(visibleAtCenter)).toBe(true);
      await editor.getByRole("button", { name: "Reset edits", exact: true }).click();
      expect(await sourceField.inputValue()).toBe(unmodified);

      // In landscape the toolbar's Undo button can sit directly under Send.
      await editor.getByRole("button", { name: "Ask Canvas", exact: true }).click();
      const chat = page.getByRole("complementary", { name: "Canvas chat" });
      const prompt = `Update the journal at ${viewport.width}px`;
      await chat.getByRole("textbox", { name: /Ask Canvas/ }).fill(prompt);
      const send = chat.getByRole("button", { name: "Send prompt", exact: true });
      expect(await send.evaluate(visibleAtCenter), `Send at ${viewport.width}×${viewport.height}`).toBe(true);
      await send.click();
      expectedPrompts.push(prompt);
      expect(await page.evaluate("window.sentPrompts")).toEqual(expectedPrompts);
      await chat.getByRole("button", { name: "Close Canvas Chat" }).click();
      expect(await sourceField.inputValue()).toBe(unmodified);
    }
    expect(errors).toEqual([]);
  } finally { await browser.close(); await vite.close(); }
}, 90_000);
