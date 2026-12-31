import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { BROWSER_TEST_MOUNT_TIMEOUT_MS, createIsolatedBrowserViteCache, startWarmBrowserViteServer } from "../test/browser-vite-harness";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");
const now = "2026-09-16T08:00:00.000Z";

function diagramRevision(index: number) {
  return {
    revisionId: `revision-diagram-${index}`,
    revisionNumber: 1,
    status: "draft",
    document: {
      schemaVersion: 1, kind: "diagram", prototypeId: `diagram-${index}`, name: `Architecture ${index}`, diagramType: "architecture",
      nodeOrder: ["client", "service"],
      nodes: {
        client: { id: "client", type: "service", label: "Client", x: 40, y: 40, width: 160, height: 80 },
        service: { id: "service", type: "service", label: "Service", x: 260, y: 40, width: 160, height: 80 },
      },
      edgeOrder: ["request"], edges: { request: { id: "request", sourceNodeId: "client", targetNodeId: "service", kind: "dependency" } },
      createdAt: now, updatedAt: now,
    },
  };
}

it("submits an edit against the new board revision immediately after generating a second diagram", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const generated = diagramRevision(2);
  const generationRequests: Record<string, unknown>[] = [];
  const taskRequests: Record<string, unknown>[] = [];
  let releaseFirstGeneration!: () => void;
  const firstGenerationHeld = new Promise<void>(resolve => { releaseFirstGeneration = resolve; });
  const context = {
    id: "context-1", projectId: "project-1", revisionNumber: 1,
    projectGoals: ["Create editable architecture diagrams"], targetAudiences: ["Engineers"], brandVoice: ["Clear"], semanticRationale: [],
    accessibilityPolicy: { minimumContrastRatio: 4.5, requireKeyboardNavigation: true, respectReducedMotion: true, minimumTargetSizePx: 44, requireAltText: true },
    forbiddenPatterns: [], createdBy: "owner-1", createdAt: now,
  };
  const fixture = `import React from'react';import{createRoot}from'react-dom/client';
    import{App}from'/src/client/App.tsx';import{createHttpProductAdapter,prototypeFromRevisionResponse}from'/src/client/product-adapter.ts';
    import'/src/client/styles.css';
    const prototype={...prototypeFromRevisionResponse(${JSON.stringify(diagramRevision(1))}),boardElementId:'element-1'};
    const initialSnapshot={projectId:'project-1',boardId:'board-1',boardRevision:1,contextRevisionId:'context-1',projectName:'Architecture review',intent:'System architecture',prototypes:[prototype],conversations:[]};
    const adapter=createHttpProductAdapter({projectId:'project-1',boardId:'board-1'});
    createRoot(document.getElementById('root')).render(React.createElement(App,{adapter,initialSnapshot}));`;
  const cacheRoot = resolve(root, "node_modules/.cache/generation-board-revision-tests");
  const { cacheDir, cleanup } = createIsolatedBrowserViteCache(cacheRoot);
  onTestFinished(cleanup);
  const vite = await startWarmBrowserViteServer({
    root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
    plugins: [{
      name: "generation-board-revision-test",
      resolveId(id) { if (id === "virtual:generation-board-revision-test") return "\0generation-board-revision-test"; },
      load(id) { if (id === "\0generation-board-revision-test") return fixture; },
      configureServer(server) {
        server.middlewares.use(async (request, response, next) => {
          const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
          if (path === "/test") {
            response.setHeader("content-type", "text/html");
            response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Generation board revision</title><link rel="icon" href="data:,"></head><body><div id="root"></div><script type="module" src="/@id/virtual:generation-board-revision-test"></script></body></html>'));
            return;
          }
          if (!path.startsWith("/api/")) return next();
          response.setHeader("content-type", "application/json");
          if (path === "/api/projects/project-1/context") {
            response.end(JSON.stringify({ context }));
            return;
          }
          if (request.method === "POST" && (path === "/api/projects/project-1/generations" || path === "/api/boards/board-1/agent-tasks")) {
            let source = "";
            for await (const chunk of request) source += chunk.toString();
            const body = JSON.parse(source) as Record<string, unknown>;
            if (path.endsWith("/generations")) {
              generationRequests.push(body);
              if (generationRequests.length === 1) await firstGenerationHeld;
              response.end(JSON.stringify({
                boardId: "board-1", boardRevision: 2, contextRevisionId: "context-1",
                drafts: [{ generationId: "generation-2", revision: generated, placement: { elementId: "element-2", transform: body["anchor"], width: 600, height: 300 } }],
              }));
            } else {
              taskRequests.push(body);
              // Capture the real browser request without executing an Agent task.
              response.statusCode = 409;
              response.end(JSON.stringify({ rejection: { code: "test_request_captured", message: "The browser regression captured this edit request." } }));
            }
            return;
          }
          response.statusCode = 404;
          response.end(JSON.stringify({ rejection: { code: "test_endpoint_unused", message: "This endpoint is outside the browser fixture." } }));
        });
      },
    }],
    server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
  }, ["virtual:generation-board-revision-test"]);
  const address = vite.httpServer!.address();
  if (!address || typeof address === "string") throw new Error("The browser test server has no port.");
  const executablePath = process.env["BROWSER_EXECUTABLE_PATH"] || undefined;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }).catch(async (error: unknown) => { await vite.close(); throw error; });
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${address.port}/test?view=canvas`, { waitUntil: "domcontentloaded" });
    const prompt = page.locator('textarea[name="canvas-prompt"]');
    await prompt.waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    const options = page.getByLabel("Generation options", { exact: true });
    const assistant = page.getByRole("complementary", { name: "Canvas chat", exact: true });
    const composer = page.locator(".canvas-chatbox");
    const output = resolve(root, "../../output/playwright/assistant-composer");
    mkdirSync(output, { recursive: true });
    expect(await page.getByRole("combobox", { name: "Prompt scope", exact: true }).count()).toBe(0);
    expect(await page.getByRole("button", { name: "Attach image", exact: true }).isVisible()).toBe(true);
    expect(await composer.getByText(/paste images into the prompt|0\/4/).count()).toBe(0);
    expect((await composer.boundingBox())?.height).toBeLessThan(180);
    await options.click();
    expect(await page.getByRole("combobox", { name: "Output type", exact: true }).isVisible()).toBe(true);
    await page.getByRole("button", { name: /Context preview/ }).click();
    await page.getByText("Create editable architecture diagrams", { exact: false }).waitFor();
    await page.getByRole("combobox", { name: "Prompt scope", exact: true }).selectOption("canvas");
    const composingDraft = "中文输入法仍在确认这段要求";
    await prompt.fill(composingDraft);
    for (const event of [{ key: "Enter", code: "Enter", isComposing: true }, { key: "Enter", code: "Enter", keyCode: 229 }]) {
      await prompt.dispatchEvent("keydown", event);
      expect(await prompt.inputValue()).toBe(composingDraft);
      expect(generationRequests).toHaveLength(0); expect(taskRequests).toHaveLength(0);
    }
    await prompt.press("Shift+Enter"); expect(await prompt.inputValue()).toBe(`${composingDraft}\n`);
    expect(generationRequests).toHaveLength(0);
    await prompt.fill("Create a second architecture diagram");
    await page.getByRole("button", { name: "Send prompt", exact: true }).click();
    await expect.poll(() => generationRequests.length).toBe(1);
    expect(await page.getByRole("button", { name: "Send prompt", exact: true }).isDisabled()).toBe(true);
    const waitingDraft = "Keep this next request until generation completes";
    await prompt.fill(waitingDraft); await prompt.press("Enter");
    await composer.evaluate((element: HTMLFormElement) => element.requestSubmit());
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    expect(generationRequests).toHaveLength(1); expect(taskRequests).toHaveLength(0);
    expect(await prompt.inputValue()).toBe(waitingDraft);
    await assistant.screenshot({ path: resolve(output, "busy-draft-retained.png") });
    releaseFirstGeneration();
    await page.getByText("Created Architecture 2 as an editable Draft.", { exact: true }).waitFor();
    expect(await prompt.inputValue()).toBe(waitingDraft);
    expect(generationRequests).toHaveLength(1);
    // React Flow reconciles mapped nodes in an effect after the chat message renders.
    await expect.poll(() => page.locator('.react-flow__node[data-id="element-2"]').count(), { timeout: 5_000 }).toBe(1).catch(async (error: unknown) => {
      await page.screenshot({ path: resolve(output, "generation-node-failure.png") });
      throw new Error(`${String(error)}\n${JSON.stringify({ errors, nodes: await page.locator('.react-flow__node').evaluateAll((nodes: HTMLElement[]) => nodes.map(node => ({ id: node.dataset['id'], text: node.innerText }))), body: await page.locator('body').innerText() })}`);
    });
    await assistant.screenshot({ path: resolve(output, "desktop.png") });

    expect(await page.locator(".chatbox-options").getAttribute("open")).toBeNull();
    const focused = await page.locator(".prototype-frame.focused").evaluateAll((elements: HTMLElement[]) => elements.map(element => element.dataset["prototype"]));
    await options.press("Enter");
    expect(await page.locator(".prototype-frame.focused").evaluateAll((elements: HTMLElement[]) => elements.map(element => element.dataset["prototype"]))).toEqual(focused);
    await page.getByRole("combobox", { name: "Prompt scope", exact: true }).selectOption("prototype");
    await page.getByRole("combobox", { name: "App output", exact: true }).selectOption("design");
    expect(await options.innerText()).toBe("Prototype · Design");
    await assistant.screenshot({ path: resolve(output, "options-desktop.png") });
    await options.press("Escape");
    expect(await page.locator(".prototype-frame.focused").evaluateAll((elements: HTMLElement[]) => elements.map(element => element.dataset["prototype"]))).toEqual(focused);
    await options.click();
    await assistant.locator(".assistant-day").click();
    expect(await page.locator(".chatbox-options").getAttribute("open")).toBeNull();
    const diagram = page.locator('.react-flow__node[data-id="element-2"]');
    const titleBar = diagram.locator(".prototype-chrome");
    const offset = () => diagram.evaluate((element: HTMLElement) => {
      const bounds = element.getBoundingClientRect(), canvas = element.closest(".infinite-canvas")!.getBoundingClientRect();
      return Math.abs(bounds.left + bounds.width / 2 - canvas.left - canvas.width / 2);
    });
    await titleBar.dblclick();
    await diagram.locator(".prototype-frame.focused").waitFor();
    await expect.poll(offset).toBeLessThan(1);
    const pane = await page.locator(".react-flow__pane").boundingBox();
    if (!pane) throw new Error("The diagram canvas is not visible.");
    const backgroundHint = () => page.locator(".infinite-canvas .react-flow__background").evaluate((el: Element) => getComputedStyle(el).willChange);
    expect(await backgroundHint()).toBe("auto");
    for (const refocus of [() => page.keyboard.press("Enter"), () => titleBar.dblclick()]) {
      await page.mouse.move(pane.x + 40, pane.y + 115); await page.mouse.down();
      await page.mouse.move(pane.x + 265, pane.y + 115, { steps: 10 });
      await expect.poll(backgroundHint).toBe("transform");
      await page.mouse.up();
      await expect.poll(backgroundHint).toBe("auto");
      await titleBar.click();
      expect(await offset()).toBeGreaterThan(200);
      await refocus();
      await expect.poll(offset).toBeLessThan(1);
    }
    expect(await prompt.inputValue()).toBe(waitingDraft);
    for (const width of [1440, 1200, 1081, 768, 320, 390]) {
      await page.setViewportSize({ width, height: width > 800 ? 900 : 844 });
      const layout = await page.evaluate(() => {
        const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
        const menu = rect(".workspace-more-menu summary");
        const tools = rect(".canvas-tool-dock");
        const actions = rect(".dock-actions summary");
        const selection = rect(".selection-hud");
        return {
          header: menu.right <= rect(".workspace-telemetry").left && rect(".workspace-telemetry").right <= innerWidth,
          dock: tools.left >= 0 && actions.right <= innerWidth && tools.bottom <= innerHeight,
          separate: !selection.width || selection.right <= tools.left || selection.bottom <= tools.top,
        };
      });
      expect(layout, `Workspace at ${width}px`).toEqual({ header: true, dock: true, separate: true });
      if (width === 1440 || width === 390) await page.screenshot({ path: resolve(output, `workspace-${width}.png`), animations: "disabled" });
    }
    await page.getByLabel("More workspace tools", { exact: true }).click();
    expect(await page.locator(".workspace-more-menu > div").evaluate((panel: HTMLElement) => {
      const bounds = panel.getBoundingClientRect();
      return bounds.left >= 0 && bounds.right <= innerWidth && bounds.bottom <= innerHeight;
    })).toBe(true);
    await page.keyboard.press("Escape");
    expect(await page.locator(".workspace-more-menu").getAttribute("open")).toBeNull();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Ask Canvas", exact: true }).click();
    await prompt.waitFor();
    expect(await assistant.evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await assistant.screenshot({ path: resolve(output, "mobile.png") });
    await options.click();
    const panel = page.locator(".chatbox-options-panel");
    expect(await page.getByRole("combobox", { name: "Prompt scope", exact: true }).isVisible()).toBe(true);
    expect(await page.getByRole("combobox", { name: "App output", exact: true }).isVisible()).toBe(true);
    expect(await panel.evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth)).toBe(true);
    const panelBounds = await panel.boundingBox();
    expect(panelBounds?.x).toBeGreaterThanOrEqual(0);
    expect(panelBounds?.y).toBeGreaterThanOrEqual(0);
    await assistant.screenshot({ path: resolve(output, "options-mobile.png") });
    await options.press("Escape");
    expect(await page.locator(".chatbox-options").getAttribute("open")).toBeNull();
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
    await composer.locator('input[type="file"]').setInputFiles([1, 2, 3, 4].map(index => ({ name: `reference-${index}.png`, mimeType: "image/png", buffer: png })));
    await page.getByRole("combobox", { name: "Image purpose: reference-4.png", exact: true }).waitFor();
    expect(await composer.locator(".generation-image-list li").count()).toBe(4);
    expect((await composer.locator(".generation-image-list").boundingBox())?.height).toBeLessThanOrEqual(144);
    await page.getByRole("combobox", { name: "Image purpose: reference-1.png", exact: true }).selectOption("asset");
    for (const height of [844, 620]) {
      await page.setViewportSize({ width: 390, height });
      await options.click();
      const bounds = await panel.boundingBox();
      const assistantBounds = await assistant.boundingBox();
      expect(bounds!.y).toBeGreaterThanOrEqual(assistantBounds!.y);
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(assistantBounds!.y + assistantBounds!.height);
      expect(await panel.evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth)).toBe(true);
      await assistant.screenshot({ path: resolve(output, `options-mobile-four-images-${height}.png`) });
      await options.press("Escape");
    }
    for (const index of [1, 2, 3, 4]) await page.getByRole("button", { name: `Remove image reference-${index}.png`, exact: true }).click();
    await page.setViewportSize({ width: 1600, height: 1000 });
    await prompt.fill("Make this diagram clearer with vertical layers");
    await page.getByRole("button", { name: "Send prompt", exact: true }).click();
    await expect.poll(() => taskRequests.length, { timeout: 5_000 }).toBe(1).catch(async (error: unknown) => {
      await assistant.screenshot({ path: resolve(output, "edit-request-failure.png") });
      throw new Error(`${String(error)}\n${JSON.stringify({ generationRequests, taskRequests, scope: await page.locator('select[name="prompt-scope"]').inputValue(), assistant: await assistant.innerText() })}`);
    });
    expect(taskRequests[0]).toMatchObject({
      capability: "prototype-edit", baseBoardRevision: 2, contextRevisionId: "context-1",
      structuredIntent: { scope: "prototype", purpose: "design", artifactRevisionId: generated.revisionId },
      selectionProjection: { selectedElementIds: ["element-2"], selectedArtifactRevisionId: generated.revisionId },
    });
    expect(await options.innerText()).toBe("Prototype · Design");
    expect(await page.locator(".chatbox-options").getAttribute("open")).toBeNull();
    expect(errors).toEqual([]);
  } finally { releaseFirstGeneration(); await browser.close(); await vite.close(); }
}, 120_000);
