import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { expect, it, onTestFinished } from "vitest";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");

it("waits for the complete initial viewport fit before the first object selection and still fits later generations", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const code = `
    import React, { useLayoutEffect, useReducer } from 'react';
    import { createRoot } from 'react-dom/client';
    import { ReactFlowProvider, useStoreApi } from '@xyflow/react';
    import { InfiniteCanvas } from '/src/client/InfiniteCanvas.tsx';
    import { createMobilePrototype, createDiagramPrototype } from '/src/client/model.ts';
    import { createInitialWorkspaceState, workspaceReducer } from '/src/client/workspace-state.ts';
    import '@xyflow/react/dist/style.css';
    import '/src/client/workspace.css';

    const prototype = createMobilePrototype('initial', 'Initial canvas', { x: 0, y: 0 });
    const initial = createInitialWorkspaceState({ projectName: 'Viewport readiness', intent: '', prototypes: [prototype], conversations: [] });
    const noop = () => {};
    // Match WorkspaceShell's explicit collection props across child updates.
    const comments = [], presence = [], agentJobs = [];
    window.fitRequests = [];
    window.unregisteredFitTargets = [];
    window.releaseFits = [];
    window.pointerTargets = [];
    window.addEventListener('pointerdown', event => window.pointerTargets.push(event.target.closest('[data-render-object]')?.getAttribute('data-render-object')), true);

    function ViewportGate() {
      const store = useStoreApi();
      useLayoutEffect(() => {
        window.flowStore = store;
        let instrumented;
        let original;
        const install = () => {
          const flowState = store.getState();
          if (flowState.fitViewQueued) for (const target of flowState.fitViewOptions?.nodes ?? []) {
            if (!flowState.nodeLookup.has(target.id)) window.unregisteredFitTargets.push(target.id);
          }
          const panZoom = flowState.panZoom;
          if (!panZoom || instrumented === panZoom) return;
          instrumented = panZoom;
          original = panZoom.setViewport;
          panZoom.setViewport = async (viewport, options) => {
            const index = window.fitRequests.length;
            window.fitRequests.push({ ...viewport });
            // Execute the real layout change, but explicitly control when each
            // part of the initial fit reports completion to the application.
            const result = original(viewport, options);
            if (index < 2) await new Promise(resolve => { window.releaseFits[index] = resolve; });
            return await result;
          };
        };
        install();
        const unsubscribe = store.subscribe(install);
        return () => { unsubscribe(); if (instrumented) instrumented.setViewport = original; };
      }, [store]);
      return null;
    }
    function Test() {
      const [state, dispatch] = useReducer(workspaceReducer, initial);
      window.currentState = state;
      window.startGeneration = () => dispatch({ type: 'generationStarted', placeholderId: 'generated', anchor: { x: 2200, y: 0 }, label: 'Generating mobile' });
      window.completeGeneration = () => dispatch({ type: 'generationResolved', placeholderId: 'generated',
        prototype: createMobilePrototype('generated', 'Generated canvas', { x: 2200, y: 0 }),
        prompt: { id: 'prompt', role: 'user', text: 'Create a mobile page', createdAt: '2026-10-30T00:00:00Z' },
        response: { id: 'response', role: 'assistant', text: 'Created a mobile page', createdAt: '2026-10-30T00:00:00Z' } });
      window.generateImmediateDiagram = () => {
        // A fast/cached response can replace the placeholder in the same React batch.
        dispatch({ type: 'generationStarted', placeholderId: 'pending-diagram', anchor: { x: 5200, y: 0 }, label: 'Generating diagram' });
        dispatch({ type: 'generationResolved', placeholderId: 'pending-diagram',
          prototype: createDiagramPrototype('new-diagram', 'New architecture', { x: 5200, y: 0 }),
          prompt: { id: 'diagram-prompt', role: 'user', text: 'Create a diagram', createdAt: '2026-10-30T00:00:00Z' },
          response: { id: 'diagram-response', role: 'assistant', text: 'Created a diagram', createdAt: '2026-10-30T00:00:00Z' } });
      };
      return React.createElement(ReactFlowProvider, null, React.createElement(ViewportGate),
        React.createElement(InfiniteCanvas, { state, dispatch, comments, presence, agentJobs, onToggleFrame: noop, onBookmarkFrame: noop, onMoveFrame: noop }));
    }
    createRoot(document.getElementById('root')).render(React.createElement(Test));
  `;
  const cacheRoot = resolve(root, "node_modules/.cache/canvas-initialization-tests");
  mkdirSync(cacheRoot, { recursive: true });
  const cacheDir = mkdtempSync(resolve(cacheRoot, "vite-"));
  onTestFinished(() => {
    if (dirname(cacheDir) !== cacheRoot) throw new Error("Test cache escaped its cleanup directory.");
    rmSync(cacheDir, { recursive: true, force: true });
  });
  const vite = await createServer({
    root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
    plugins: [{
      name: "canvas-initialization-test",
      resolveId(id) { if (id === "virtual:canvas-initialization-test") return "\0canvas-initialization-test"; },
      load(id) { if (id === "\0canvas-initialization-test") return code; },
      configureServer(server) {
        server.middlewares.use(async (request, response, next) => {
          if (request.url !== "/test") return next();
          response.setHeader("content-type", "text/html");
          response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><title>Canvas initialization</title><link rel="icon" href="data:,"><style>html,body,#root{margin:0;width:100%;height:100%}.infinite-canvas{position:absolute;inset:0}</style></head><body><div id="root"></div><script type="module" src="/@id/virtual:canvas-initialization-test"></script></body></html>'));
        });
      },
    }],
    server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
  });
  await vite.listen();
  const address = vite.httpServer!.address();
  if (!address || typeof address === "string") throw new Error("Test server has no port.");
  const executablePath = process.env["BROWSER_EXECUTABLE_PATH"] || undefined;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }).catch(async (error: unknown) => { await vite.close(); throw error; });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 1100 } });
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    page.on("console", (message: { type(): string; text(): string }) => { if (message.type() === "error") errors.push(message.text()); });
    await page.goto(`http://127.0.0.1:${address.port}/test`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction("window.releaseFits?.[0] && [...window.flowStore.getState().nodeLookup.values()].every(node => node.internals.handleBounds && node.measured?.width > 0 && node.measured?.height > 0)").catch(async (error: unknown) => {
      const state = await page.evaluate(`(() => {
        const flow = window.flowStore?.getState();
        const canvas = document.querySelector('.infinite-canvas');
        return {
          readyState: document.readyState,
          fitRequests: window.fitRequests,
          releaseFits: window.releaseFits?.map(release => typeof release),
          initialized: document.querySelector('[data-canvas-initialized]')?.getAttribute('data-canvas-initialized'),
          selectedPrototypeId: window.currentState?.selection.prototypeId,
          flow: flow && {
            panZoom: !!flow.panZoom, width: flow.width, height: flow.height, transform: flow.transform,
            nodes: [...flow.nodeLookup.values()].map(node => ({
              id: node.id, width: node.width, height: node.height, measured: node.measured,
              handleBounds: node.internals.handleBounds, positionAbsolute: node.internals.positionAbsolute,
            })),
          },
          canvasBounds: canvas?.getBoundingClientRect().toJSON(),
          domNodes: [...document.querySelectorAll('.react-flow__node')].map(node => ({
            id: node.getAttribute('data-id'), bounds: node.getBoundingClientRect().toJSON(),
            display: getComputedStyle(node).display, visibility: getComputedStyle(node).visibility,
          })),
          rootHtml: document.getElementById('root')?.innerHTML.slice(0, 2000),
        };
      })()`);
      throw new Error(`Initial viewport gate was not reached: ${JSON.stringify({ errors, state })}`, { cause: error });
    });
    await page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    const initialized = page.locator("[data-canvas-initialized]");
    expect(await initialized.getAttribute("data-canvas-initialized")).toBe("false");
    expect(await page.evaluate("window.fitRequests.length")).toBe(1);
    expect(await page.evaluate("window.fitRequests[0].zoom")).toBeGreaterThan(0.9);

    await page.evaluate("window.releaseFits[0]()");
    await page.waitForFunction("window.releaseFits[1] !== undefined");
    expect(await initialized.getAttribute("data-canvas-initialized")).toBe("false");
    expect(await page.evaluate("window.fitRequests[1].zoom")).toBe(0.9);
    await page.evaluate("window.releaseFits[1]()");
    await page.waitForFunction("document.querySelector('[data-canvas-initialized]')?.getAttribute('data-canvas-initialized') === 'true'");

    // Use native mouse coordinates without locator actionability retries. The
    // first input after initialization must reach the object we just measured.
    const objectId = "initial:page:1:node:2";
    const point = await page.locator(`[data-render-object="${objectId}"]`).evaluate((element: HTMLElement) => {
      const rect = element.getBoundingClientRect();
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      return { x, y, hit: document.elementFromPoint(x, y)?.closest("[data-render-object]") === element };
    });
    expect(point.hit).toBe(true);
    await page.mouse.click(point.x, point.y);
    await page.waitForFunction("window.currentState.selection.nodeIds.includes('initial:page:1:node:2')");
    // The parent reducer renders before React Flow propagates its node data.
    // Wait for that same first click to become visible without repeating input.
    await expect.poll(() => page.locator(`[data-render-object="${objectId}"]`).getAttribute("class"), { timeout: 1_000 }).toContain(" selected");
    expect(await page.evaluate("window.pointerTargets")).toEqual([objectId]);
    expect(await page.evaluate("window.fitRequests.length")).toBe(2);

    await page.evaluate("window.startGeneration()");
    await page.waitForFunction("window.currentState.busyGenerationIds.includes('generated') && window.fitRequests.length > 2");
    const beforeCompletion = await page.evaluate("window.fitRequests.length");
    await page.evaluate("window.completeGeneration()");
    await page.waitForFunction(`window.currentState.busyGenerationIds.length === 0 && window.fitRequests.length > ${beforeCompletion} && window.flowStore.getState().transform[2] === 1`);
    expect(await page.evaluate("window.currentState.selection.prototypeId")).toBe("generated");
    await page.evaluate("window.generateImmediateDiagram()");
    await expect.poll(() => page.locator('.react-flow__node[data-id="new-diagram"]').count(), { timeout: 5_000 }).toBe(1);
    expect(await page.evaluate("window.unregisteredFitTargets")).not.toContain("new-diagram");
    expect(await page.locator('.react-flow__node[data-id="new-diagram"]').evaluate((element: HTMLElement) => {
      const rect = element.getBoundingClientRect(), canvas = document.querySelector('.infinite-canvas')!.getBoundingClientRect();
      return rect.right > canvas.left && rect.left < canvas.right && rect.bottom > canvas.top && rect.top < canvas.bottom;
    })).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await vite.close();
  }
}, 60_000);

it("keeps HTML App frames mounted across offscreen pans when selected and opens native editors on poster/scene double-click", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const code = `
    import React, { useReducer } from 'react';
    import { createRoot } from 'react-dom/client';
    import { ReactFlowProvider, useReactFlow } from '@xyflow/react';
    import { initialPosterScene } from '@societas/poster-core';
    import { createDeskDocument } from '@societas/scene-core';
    import { InfiniteCanvas } from '/src/client/InfiniteCanvas.tsx';
    import { createWebPrototype } from '/src/client/model.ts';
    import { prototypeFromRevision } from '/src/shared/artifact-projection.ts';
    import { createInitialWorkspaceState, workspaceReducer } from '/src/client/workspace-state.ts';
    import '@xyflow/react/dist/style.css';
    import '/src/client/workspace.css';

    const now = '2026-11-05T00:00:00.000Z';
    const htmlApp = {
      ...createWebPrototype('html-app', 'Interactive HTML', { x: 0, y: 0 }),
      defaultViewport: { width: 800, height: 600 },
      activePageId: 'index.html',
      pages: [{ id: 'index.html', name: 'Interactive HTML', width: 800, height: 600, background: '#ffffff', nodes: [] }],
      html: { entrypoint: 'index.html', files: [{ path: 'index.html', content: '<!doctype html><html><body><h1 id="app-heading">Running HTML</h1></body></html>' }] },
    };
    const poster = prototypeFromRevision(
      { revisionId: 'p-1', revisionNumber: 1, status: 'draft', document: { schemaVersion: 1, kind: 'poster', prototypeId: 'poster-1', name: 'Launch Poster', createdAt: now, updatedAt: now, content: { format: 'canvas-poster/1', scene: initialPosterScene(), resources: {} } } },
      { elementId: 'poster-1', transform: { x: 1800, y: 0 } },
    );
    const scene = prototypeFromRevision(
      { revisionId: 's-1', revisionNumber: 1, status: 'draft', document: { schemaVersion: 1, kind: 'scene', prototypeId: 'scene-1', name: 'Desk Scene', createdAt: now, updatedAt: now, content: createDeskDocument() } },
      { elementId: 'scene-1', transform: { x: 2800, y: 0 } },
    );
    const initial = createInitialWorkspaceState({ projectName: 'HTML & Native', intent: '', prototypes: [htmlApp, poster, scene], conversations: [] });
    const noop = () => {};
    const comments = [], presence = [], agentJobs = [];
    window.openedEditorIds = [];

    function PanControl() {
      const flow = useReactFlow();
      window.panFarAway = () => flow.setViewport({ x: -50000, y: -50000, zoom: 1 });
      window.fitNode = (id) => flow.fitView({ nodes: [{ id }], padding: 0.2 });
      return null;
    }

    function Test() {
      const [state, dispatch] = useReducer(workspaceReducer, initial);
      window.currentState = state;
      window.selectHtml = () => dispatch({ type: 'selectPrototype', prototypeId: 'html-app' });
      window.clearSelection = () => dispatch({ type: 'selectPrototype' });
      return React.createElement(
        ReactFlowProvider,
        null,
        React.createElement(PanControl),
        React.createElement(InfiniteCanvas, {
          state,
          dispatch,
          comments,
          presence,
          agentJobs,
          onOpenNativeEditor: (id) => window.openedEditorIds.push(id),
          onToggleFrame: noop,
          onBookmarkFrame: noop,
          onMoveFrame: noop,
        }),
      );
    }
    createRoot(document.getElementById('root')).render(React.createElement(Test));
  `;
  const cacheRoot = resolve(root, "node_modules/.cache/canvas-initialization-tests");
  mkdirSync(cacheRoot, { recursive: true });
  const cacheDir = mkdtempSync(resolve(cacheRoot, "vite-html-"));
  onTestFinished(() => {
    if (dirname(cacheDir) !== cacheRoot) throw new Error("Test cache escaped its cleanup directory.");
    rmSync(cacheDir, { recursive: true, force: true });
  });
  const vite = await createServer({
    root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
    plugins: [{
      name: "canvas-html-mount-test",
      resolveId(id) { if (id === "virtual:canvas-html-mount-test") return "\0canvas-html-mount-test"; },
      load(id) { if (id === "\0canvas-html-mount-test") return code; },
      configureServer(server) {
        server.middlewares.use(async (request, response, next) => {
          if (request.url !== "/test") return next();
          response.setHeader("content-type", "text/html");
          response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><title>HTML mount</title><link rel="icon" href="data:,"><style>html,body,#root{margin:0;width:100%;height:100%}.infinite-canvas{position:absolute;inset:0}</style></head><body><div id="root"></div><script type="module" src="/@id/virtual:canvas-html-mount-test"></script></body></html>'));
        });
      },
    }],
    server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
  });
  await vite.listen();
  const address = vite.httpServer!.address();
  if (!address || typeof address === "string") throw new Error("Test server has no port.");
  const executablePath = process.env["BROWSER_EXECUTABLE_PATH"] || undefined;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }).catch(async (error: unknown) => { await vite.close(); throw error; });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${address.port}/test`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction("document.querySelector('[data-canvas-initialized]')?.getAttribute('data-canvas-initialized') === 'true'");

    await page.evaluate("window.selectHtml()");
    await expect.poll(() => page.locator("[data-canvas-virtualization-enabled]").getAttribute("data-canvas-virtualization-enabled")).toBe("false");

    // Pan far offscreen while the HTML App is selected: iframe/card must remain mounted!
    await page.evaluate("window.panFarAway()");
    await page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    expect(await page.locator('[data-prototype="html-app"] iframe').count()).toBe(1);

    // Double-clicking poster and scene cards invokes onOpenNativeEditor(prototype.id)
    await page.evaluate("window.fitNode('poster-1')");
    await page.locator('[data-prototype="poster-1"] .prototype-chrome').dblclick();
    await page.evaluate("window.fitNode('scene-1')");
    await page.locator('[data-prototype="scene-1"] .prototype-chrome').dblclick();
    expect(await page.evaluate("window.openedEditorIds")).toEqual(["poster-1", "scene-1"]);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await vite.close();
  }
}, 60_000);
