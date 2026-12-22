import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createUiReferencePrototype } from "@societas/prototype-artifacts";
import { expect, it, onTestFinished } from "vitest";
import { BROWSER_TEST_MOUNT_TIMEOUT_MS, createIsolatedBrowserViteCache, startWarmBrowserViteServer } from "../test/browser-vite-harness";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");

it("replaces and saves iPhone frames, keeps source intact, and previews interactive pages at real device dimensions", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const mobilePage = (title: string) => `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>
    *{box-sizing:border-box}body{margin:0;background:#f3f5ef;color:#17352c;font:16px system-ui,sans-serif}main{padding:70px 24px 32px}small{font-size:11px;letter-spacing:.15em;font-weight:700;color:#5b796c}h1{font-size:36px;line-height:1.08;letter-spacing:-1.3px;margin:14px 0}p{line-height:1.55;color:#62746a}.hero{background:#dce8bb;border-radius:24px;padding:24px;margin:28px 0}.hero strong{font-size:54px;letter-spacing:-3px}.hero span{display:block;font-size:14px;margin-top:8px}button{width:100%;border:0;border-radius:16px;padding:17px;background:#234f3b;color:white;font:600 15px system-ui;cursor:pointer}.row{padding:24px 0;border-bottom:1px solid #dce2d8;display:flex;align-items:center;justify-content:space-between}.row b{display:block;margin-bottom:6px}.row span{font-size:13px;color:#748173}.dot{width:38px;height:38px;border-radius:50%;background:#e4e9da;display:grid;place-items:center}footer{padding:24px 0 20px;text-align:center;color:#7b897e;font-size:12px}@media(max-width:380px){h1{font-size:31px}main{padding-inline:20px}.hero{margin-block:22px;padding:20px}}
    </style></head><body><main><small>MONDAY, SEPTEMBER 15</small><h1>${title}</h1><p>A little more space for what matters.</p><section class="hero"><small>YOUR DAILY FOCUS</small><div><strong>03</strong> priorities</div><span>One calm step at a time.</span></section><button id="complete" type="button">Mark a priority complete</button><section aria-label="Daily priorities">${["Morning walk", "Design something useful", "Make time to read", "Plan tomorrow", "Take a proper break", "Call a friend"].map((task, index) => `<div class="row"><div><b>${task}</b><span>${index + 8}:00 · A moment for you</span></div><div class="dot">${index + 1}</div></div>`).join("")}</section><footer>All set for a thoughtful day.</footer></main><script>document.getElementById('complete').addEventListener('click',function(){this.textContent='Priority complete';this.setAttribute('aria-pressed','true')})</script></body></html>`;
  const document = { schemaVersion: 1, kind: "html", prototypeId: "pocket", name: "Pocket Planner", preset: "mobile", purpose: "design", entrypoint: "index.html", defaultViewport: { width: 402, height: 874 }, deviceFrame: "iphone-16-pro", createdAt: "2026-09-15", updatedAt: "2026-09-15", files: [{ path: "index.html", content: mobilePage("Make room for a good day.") }, { path: "today.html", content: mobilePage("Today, at your own pace.") }] };
  const code = `import React,{useReducer,useState} from 'react';import{createRoot}from'react-dom/client';
    import{WorkspaceShell}from'/src/client/WorkspaceShell.tsx';import{initialOperatorState}from'/src/client/operator-state.ts';
    import{createInitialWorkspaceState,workspaceReducer}from'/src/client/workspace-state.ts';import{prototypeFromRevisionResponse,prototypeDocumentForContext}from'/src/client/product-adapter.ts';
    import'/src/client/styles.css';import'/src/client/home.css';
    const original=${JSON.stringify(document)};const document=JSON.parse(sessionStorage.getItem('device-frame-document')||'null')||original;
    const prototype=prototypeFromRevisionResponse({revisionId:'revision-pocket',revisionNumber:1,status:'draft',document});
    const initial=createInitialWorkspaceState({projectName:'Mobile design studio',intent:'Design a calm iOS planner',prototypes:[prototype],conversations:[]});initial.selection={prototypeId:prototype.id,nodeIds:[]};initial.promptScope='prototype';
    const noop=()=>{};window.original=original;
    function Test(){const[state,dispatch]=useReducer(workspaceReducer,initial),[readOnly,setReadOnly]=useState(false);
      window.canonical=prototypeDocumentForContext(state.prototypes[0]);window.currentState=state;
      return React.createElement(React.Fragment,null,React.createElement('nav',{'aria-label':'Test controls',style:{position:'fixed',bottom:4,right:4,zIndex:9999,display:'flex',gap:4}},
        React.createElement('button',{onClick:()=>{sessionStorage.setItem('device-frame-document',JSON.stringify(window.canonical));window.location.reload()}},'Save and reload'),
        React.createElement('button',{'aria-pressed':readOnly,onClick:()=>setReadOnly(value=>!value)},'Read-only access')),
        React.createElement(WorkspaceShell,{state,operator:initialOperatorState,workspaceAccess:{projectId:'project',role:readOnly?'viewer':'owner',actor:{actorId:'owner',email:'owner@example.com',displayName:'Owner'},capabilities:{edit:!readOnly,comment:false,manageMembers:false}},view:'canvas',dispatch,onViewChange:noop,onHome:noop,onPrompt:noop,onOrganizeCanvas:noop,onLoadArtifactHistory:noop,onRestoreArtifactRevision:noop,onGenerateVariants:noop,onKeep:noop,onRevert:noop,onPreviewCandidate:noop,onApplyCandidate:noop,onRetryAgentTask:noop,onCancelAgentTask:noop,onInspectAgentArtifact:noop}));}
    createRoot(window.document.getElementById('root')).render(React.createElement(Test));`;
  const cacheRoot = resolve(root, "node_modules/.cache/canvas-device-frame-tests");
  const { cacheDir, cleanup } = createIsolatedBrowserViteCache(cacheRoot);
  onTestFinished(cleanup);
  const vite = await startWarmBrowserViteServer({ root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
    plugins: [{ name: "device-frame-ui-test", resolveId(id) { if (id === "virtual:device-frame-test") return "\0device-frame-test"; }, load(id) { if (id === "\0device-frame-test") return code; },
      configureServer(server) { server.middlewares.use(async (request, response, next) => {
        if (request.url !== "/test") return next();
        response.setHeader("content-type", "text/html"); response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><title>iPhone frames</title><link rel="icon" href="data:,"></head><body><div id="root"></div><script type="module" src="/@id/virtual:device-frame-test"></script></body></html>'));
      }); } }], server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } }, ["virtual:device-frame-test"]);
  const address = vite.httpServer!.address(); if (!address || typeof address === "string") throw new Error("Test server has no port");
  const executablePath = process.env["BROWSER_EXECUTABLE_PATH"] || undefined;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }).catch(async (error: unknown) => { await vite.close(); throw error; });
  const output = resolve(root, "../../output/playwright/device-frames"); mkdirSync(output, { recursive: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    page.on("console", (message: { type(): string; text(): string; location(): { url?: string } }) => { if (message.type() === "error") errors.push(`${message.text()} ${message.location().url ?? ""}`.trim()); });
    await page.goto(`http://127.0.0.1:${address.port}/test`, { waitUntil: "domcontentloaded" });
    const canvasPicker = page.locator('.prototype-chrome select[aria-label="Device frame"]');
    await canvasPicker.waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS }).catch((error: unknown) => { throw new Error(`${String(error)}\n${errors.join("\n")}`); });
    const expectSavedDevice = async (id: string, width: number, height: number, canvasVisible = true) => {
      await page.waitForFunction(`window.canonical.deviceFrame === '${id}' && window.canonical.defaultViewport.width === ${width} && window.canonical.defaultViewport.height === ${height}`);
      expect(await page.evaluate("window.canonical.files")).toEqual(document.files);
      expect(await page.evaluate("window.canonical.purpose")).toBe("design");
      expect(await page.evaluate("window.canonical.entrypoint")).toBe("index.html");
      if (canvasVisible) {
        await expect.poll(() => canvasPicker.inputValue(), { timeout: 5_000 }).toBe(id);
        expect(await page.locator(`.react-flow .device-frame[data-device-frame="${id}"] .device-frame-screen`).evaluate((element: HTMLElement) => ({ width: element.clientWidth, height: element.clientHeight }))).toEqual({ width, height });
      } else {
        expect(await page.locator(".canvas-workspace:visible, .canvas-tool-dock:visible, .selection-hud:visible").count()).toBe(0);
      }
    };
    await expectSavedDevice("iphone-16-pro", 402, 874);
    await canvasPicker.selectOption("iphone-16-pro-max");
    await expectSavedDevice("iphone-16-pro-max", 440, 956);
    expect(await page.evaluate("window.currentState.pendingSavePrototypeIds")).toEqual(["pocket"]);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expectSavedDevice("iphone-16-pro", 402, 874);
    await page.getByRole("button", { name: "Redo", exact: true }).click();
    await expectSavedDevice("iphone-16-pro-max", 440, 956);
    await page.getByRole("button", { name: "Save and reload", exact: true }).click();
    await canvasPicker.waitFor();
    await expectSavedDevice("iphone-16-pro-max", 440, 956);

    await page.getByRole("button", { name: "Edit App", exact: true }).click();
    const editor = page.getByRole("region", { name: "App editor", exact: true });
    await editor.waitFor();
    expect(await editor.evaluate((element: HTMLElement) => element.closest("main.session-canvas") !== null && !element.matches(":modal"))).toBe(true);
    expect(await page.getByRole("dialog", { name: "App editor", exact: true }).count()).toBe(0);
    await editor.getByRole("button", { name: "Settings", exact: true }).click();
    const editorPicker = editor.getByRole("combobox", { name: "Device frame", exact: true });
    await editorPicker.selectOption("iphone-se-3");
    await expectSavedDevice("iphone-se-3", 375, 667, false);
    expect(await editor.getByRole("spinbutton", { name: "App viewport width", exact: true }).inputValue()).toBe("375");
    expect(await editor.getByRole("spinbutton", { name: "App viewport height", exact: true }).inputValue()).toBe("667");
    await page.setViewportSize({ width: 1440, height: 900 });
    await editor.getByRole("button", { name: "Content", exact: true }).click();
    await editor.locator('.device-preview-fit').waitFor({ state: "visible" });
    const contentHost = editor.locator('iframe[title="Editable App content"]');
    const contentPreview = page.frameLocator('iframe[title="Editable App content"]');
    try {
      // The device container is visible before its opaque child finishes loading.
      // Wait for runtime readiness before deciding whether CDP missed that child.
      await contentPreview.locator('#canvas-html-app[data-canvas-html-ready="true"]').waitFor();
      const contentWrapper = await (await contentHost.elementHandle())!.contentFrame();
      if (contentWrapper?.childFrames().length === 0) await contentHost.evaluate((frame: HTMLIFrameElement) => { const source = frame.srcdoc; frame.srcdoc = source; });
      await contentPreview.frameLocator('#canvas-html-app').getByRole("heading", { name: "Make room for a good day.", exact: true }).waitFor();
    } catch (error: unknown) {
      await page.screenshot({ path: resolve(output, "content-editor-diagnostic.png"), animations: "disabled" }).catch(() => undefined);
      const frames = await Promise.all(page.frames().map(async (frame: { url(): string; childFrames(): unknown[]; evaluate(callback: () => unknown): Promise<unknown> }) => ({
        url: frame.url(), children: frame.childFrames().length,
        state: await frame.evaluate(() => {
          const observedDocument = window.document;
          const app = observedDocument.getElementById("canvas-html-app");
          return { readyState: observedDocument.readyState, ready: observedDocument.documentElement.dataset.canvasHtmlReady, appReady: app?.getAttribute("data-canvas-html-ready"), appError: app?.getAttribute("data-canvas-html-error"), headings: [...observedDocument.querySelectorAll("h1")].map(element => element.textContent) };
        }).catch(() => "unavailable"),
      })));
      throw new Error(`${String(error)}\n${JSON.stringify(frames)}\n${errors.join("\n")}`);
    }
    expect(await editor.evaluate((element: HTMLElement) => getComputedStyle(element).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
    await page.screenshot({ path: resolve(output, "content-editor-iphone-1440x900.png"), animations: "disabled", style: 'nav[aria-label="Test controls"] { visibility:hidden !important; }' });
    await editor.getByRole("button", { name: "Close App editor", exact: true }).click();
    await expectSavedDevice("iphone-se-3", 375, 667);
    await page.getByRole("button", { name: "Read-only access", exact: true }).click();
    await page.getByRole("button", { name: "Edit App", exact: true }).click();
    await editor.getByRole("button", { name: "Settings", exact: true }).click();
    expect(await editorPicker.isDisabled()).toBe(true);
    await editor.getByRole("button", { name: "Close App editor", exact: true }).click();
    expect(await canvasPicker.isDisabled()).toBe(true);
    await page.getByRole("button", { name: "Read-only access", exact: true }).click();
    await page.setViewportSize({ width: 1440, height: 1100 });
    await page.locator('.prototype-chrome select[aria-label="Design page"]').selectOption("today.html");
    const savedBeforePreview = await page.evaluate("JSON.stringify(window.canonical)");
    await page.getByRole("button", { name: "Preview", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Pocket Planner preview", exact: true });
    const previewPicker = dialog.getByRole("combobox", { name: "Preview device", exact: true });
    await previewPicker.waitFor({ timeout: 10_000 }).catch(async (error: unknown) => {
      await page.screenshot({ path: resolve(output, "preview-diagnostic.png"), animations: "disabled" });
      throw new Error(`${String(error)}\n${errors.join("\n")}\n${await page.locator("body").innerText()}`);
    });
    expect(await previewPicker.inputValue()).toBe("iphone-se-3");
    expect(await dialog.getByRole("combobox", { name: "Design page", exact: true }).inputValue()).toBe("today.html");
    const preview = page.frameLocator('.preview-dialog .html-app-frame > iframe').frameLocator('iframe');
    const attachPreviewFrame = async () => {
      await page.locator('.preview-dialog .html-app-frame[data-app-state="ready"]').waitFor();
      const host = page.locator('.preview-dialog .html-app-frame > iframe');
      const outer = await (await host.elementHandle())!.contentFrame();
      // Reattach opaque sandbox children when Chromium omits them from its CDP frame tree.
      if (outer?.childFrames().length === 0) await host.evaluate((frame: HTMLIFrameElement) => { const source = frame.srcdoc; frame.srcdoc = source; });
      await preview.locator("h1").waitFor();
    };
    const expectPreviewDevice = async (id: string, width: number, height: number) => {
      await attachPreviewFrame();
      expect(await dialog.locator(`.device-frame[data-device-frame="${id}"] .device-frame-screen`).evaluate((element: HTMLElement) => ({ width: element.clientWidth, height: element.clientHeight }))).toEqual({ width, height });
      expect(await preview.locator("html").evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))).toEqual({ width, height });
      expect(await page.evaluate("JSON.stringify(window.canonical)")).toBe(savedBeforePreview);
    };
    await expectPreviewDevice("iphone-se-3", 375, 667);
    expect(await preview.locator("h1").innerText()).toBe("Today, at your own pace.");
    await previewPicker.selectOption("iphone-16-pro");
    await expectPreviewDevice("iphone-16-pro", 402, 874);
    await page.screenshot({ path: resolve(output, "iphone-16-pro.png"), animations: "disabled" });
    const previewButton = preview.getByRole("button", { name: "Mark a priority complete", exact: true });
    const buttonBounds = await previewButton.evaluate((element: HTMLElement) => { const rect = element.getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }; });
    const screenBounds = await dialog.locator(".device-frame-screen").boundingBox();
    if (!screenBounds) throw new Error("Preview device has no visible screen");
    // CDP's nested opaque-frame locator clicks ignore the ancestor transform.
    // Send a real pointer click at the visible screen coordinate instead.
    await page.mouse.click(screenBounds.x + buttonBounds.x * screenBounds.width / 402, screenBounds.y + buttonBounds.y * screenBounds.height / 874);
    await preview.getByRole("button", { name: "Priority complete", exact: true }).waitFor();
    expect(await preview.getByRole("button", { name: "Priority complete", exact: true }).getAttribute("aria-pressed")).toBe("true");
    await page.screenshot({ path: resolve(output, "iphone-16-pro.png"), animations: "disabled" });
    await preview.locator("footer").scrollIntoViewIfNeeded();
    expect(await preview.locator("html").evaluate(() => window.scrollY)).toBeGreaterThan(0);
    await dialog.getByRole("combobox", { name: "Design page", exact: true }).selectOption("index.html");
    await attachPreviewFrame();
    expect(await preview.locator("h1").innerText()).toBe("Make room for a good day.");
    await previewPicker.selectOption("iphone-16-pro-max");
    await expectPreviewDevice("iphone-16-pro-max", 440, 956);
    await page.screenshot({ path: resolve(output, "iphone-16-pro-max.png"), animations: "disabled" });
    await previewPicker.selectOption("iphone-se-3");
    await expectPreviewDevice("iphone-se-3", 375, 667);
    await page.screenshot({ path: resolve(output, "iphone-se-3.png"), animations: "disabled" });
    await dialog.getByRole("button", { name: "Close preview", exact: true }).click();
    await expectSavedDevice("iphone-se-3", 375, 667);

    // These devices share logical dimensions; the chosen model must retain its identity.
    await canvasPicker.selectOption("iphone-16");
    await expectSavedDevice("iphone-16", 393, 852);
    await canvasPicker.selectOption("iphone-15");
    await expectSavedDevice("iphone-15", 393, 852);
    await page.getByRole("button", { name: "Save and reload", exact: true }).click();
    await canvasPicker.waitFor();
    await expectSavedDevice("iphone-15", 393, 852);
    await page.screenshot({ path: resolve(output, "canvas-device-picker.png"), animations: "disabled" });

    const workItems = createUiReferencePrototype({ scenario: "work-items", preset: "mobile", prototypeId: "work", now: "2026-09-13T10:00:00.000Z" });
    await page.evaluate((content: string) => sessionStorage.setItem("device-frame-document", content), JSON.stringify(workItems));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Preview", exact: true }).click({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    const savedMobile = await page.evaluate("JSON.stringify(window.canonical)");
    const mobilePreview = page.locator("dialog.preview-dialog");
    const devicePicker = mobilePreview.getByLabel("Preview device", { exact: true });
    const screen = mobilePreview.getByLabel("Preview screen", { exact: true });
    const app = mobilePreview.frameLocator("iframe");
    await devicePicker.selectOption("iphone-se-3");
    const search = app.getByLabel("Search work items", { exact: true });
    await search.fill("accessibility");
    await app.getByRole("button", { name: "Review accessibility checks", exact: true }).press("Enter");
    await app.getByRole("heading", { level: 1, name: "Review accessibility checks" }).waitFor();
    expect(await app.locator("#prototype-page:focus").getAttribute("data-page-id")).toBe("work:accessibility-detail");
    await expect.poll(() => screen.inputValue(), { timeout: 5_000 }).toBe("work:accessibility-detail");
    await screen.press("Home");
    expect(await search.inputValue()).toBe("accessibility");
    await expect.poll(() => screen.inputValue(), { timeout: 5_000 }).toBe("work:queue");
    expect(await screen.evaluate((element: HTMLElement) => element === element.ownerDocument.activeElement)).toBe(true);
    await page.keyboard.press("ArrowDown");
    await app.getByRole("heading", { level: 1, name: "Review launch checklist" }).waitFor();
    await expect.poll(() => screen.inputValue(), { timeout: 5_000 }).toBe("work:detail");
    await mobilePreview.getByRole("button", { name: "Fit", exact: true }).click();
    const review = app.getByLabel("Review screen", { exact: true });
    await review.waitFor();
    expect(await review.inputValue()).toBe("work:detail");
    await review.selectOption("work:handoff-detail");
    await app.getByRole("heading", { level: 1, name: "Resolve support handoff" }).waitFor();
    await devicePicker.selectOption("iphone-16");
    await expect.poll(() => screen.inputValue(), { timeout: 5_000 }).toBe("work:handoff-detail");
    await app.getByRole("heading", { level: 1, name: "Resolve support handoff" }).waitFor();
    await page.screenshot({ path: resolve(output, "mobile-preview-screen.png"), animations: "disabled" });
    expect(await page.evaluate("JSON.stringify(window.canonical)")).toBe(savedMobile);
    expect(errors).toEqual([]);
  } finally { await browser.close(); await vite.close(); }
}, 120_000);
