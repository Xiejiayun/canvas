import { mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { createServer } from "vite";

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

it("keeps a rejected App edit intact until the user explicitly switches to creation", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const repository = resolve(root, "../..");
  const output = resolve(repository, "output/scoped-prompt-retention/app");
  mkdirSync(output, { recursive: true });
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
    import{App}from'/src/client/App.tsx';import{createHttpProductAdapter}from'/src/client/product-adapter.ts';
    import'/src/client/styles.css';
    const initialSnapshot={projectId:'project-1',boardId:'board-1',boardRevision:1,contextRevisionId:'context-1',projectName:'Architecture review',intent:'System architecture',prototypes:[],conversations:[]};
    const adapter=createHttpProductAdapter({projectId:'project-1',boardId:'board-1'});
    createRoot(document.getElementById('root')).render(React.createElement(App,{adapter,initialSnapshot}));`;
  const cacheRoot = resolve(root, "node_modules/.cache/scoped-prompt-app-tests");
  mkdirSync(cacheRoot, { recursive: true });
  const cacheDir = mkdtempSync(resolve(cacheRoot, "vite-"));
  const cleanup = () => {
    assert.equal(dirname(cacheDir), cacheRoot);
    rmSync(cacheDir, { recursive: true, force: true });
  };
  const vite = await createServer({
    root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
    plugins: [{
      name: "scoped-prompt-app-test",
      resolveId(id) { if (id === "virtual:scoped-prompt-app-test") return "\0scoped-prompt-app-test"; },
      load(id) { if (id === "\0scoped-prompt-app-test") return fixture; },
      configureServer(server) {
        server.middlewares.use(async (request, response, next) => {
          const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
          if (path === "/test") {
            response.setHeader("content-type", "text/html");
            response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Scoped prompt retention</title><link rel="icon" href="data:,"></head><body><div id="root"></div><script type="module" src="/@id/virtual:scoped-prompt-app-test"></script></body></html>'));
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
  });
  await vite.listen();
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
    await prompt.waitFor({ timeout: 20_000 });
    const sourcePaths = ["App.tsx", "WorkspaceShell.tsx", "workspace-state.ts"];
    const sourceHashes = Object.fromEntries(sourcePaths.map(path => [path, createHash("sha256").update(readFileSync(resolve(root, "src/client", path))).digest("hex")]));
    await page.getByLabel("Generation options", { exact: true }).click();
    await page.getByRole("button", { name: /Context preview/ }).click();
    await page.getByText("Create editable architecture diagrams", { exact: false }).waitFor();
    await page.getByRole("combobox", { name: "Prompt scope", exact: true }).selectOption("prototype");
    const draft = "保留这段修改要求，等我选中作品后再发送。";
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
    await prompt.fill(draft);
    const composer = page.locator(".canvas-chatbox"), options = page.getByLabel("Generation options", { exact: true });
    const image = page.getByRole("button", { name: "Remove image reference.png", exact: true });
    await composer.locator('input[type="file"]').setInputFiles({ name: "reference.png", mimeType: "image/png", buffer: png });
    await image.waitFor(); await page.getByRole("button", { name: "Attach image", exact: true }).waitFor();
    const send = page.getByRole("button", { name: "Send prompt", exact: true });
    const message = composer.getByRole("status");
    expect(await message.innerText()).toBe("Select an artifact to edit, or choose Canvas to create something new.");
    expect(await message.isVisible()).toBe(true); expect(await send.isDisabled()).toBe(true);
    await send.evaluate((button: HTMLButtonElement) => button.click()); await prompt.press("Enter");
    await composer.evaluate((form: HTMLFormElement) => form.requestSubmit());
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    expect(await prompt.inputValue()).toBe(draft); expect(await image.isVisible()).toBe(true);
    expect(generationRequests).toEqual([]); expect(taskRequests).toEqual([]);
    expect(await page.locator(".chatbox-options").getAttribute("open")).toBeNull();
    await page.screenshot({ path: resolve(output, "invalid-target-draft.png") });
    const assistant = page.getByRole("complementary", { name: "Canvas chat", exact: true });
    await page.setViewportSize({ width: 390, height: 620 });
    if (!await prompt.isVisible()) await page.getByRole("button", { name: "Ask Canvas", exact: true }).click();
    const bounds = await message.boundingBox();
    expect(bounds).not.toBeNull(); expect(bounds!.x).toBeGreaterThanOrEqual(0); expect(bounds!.y).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390); expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(620);
    expect(await message.evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await assistant.screenshot({ path: resolve(output, "invalid-target-mobile.png") });
    await page.setViewportSize({ width: 1600, height: 1000 });
    await options.click(); await page.getByRole("combobox", { name: "Prompt scope", exact: true }).selectOption("canvas");
    await options.press("Escape");
    expect(await prompt.inputValue()).toBe(draft); expect(await image.isVisible()).toBe(true);
    expect(await message.count()).toBe(0); expect(await send.isEnabled()).toBe(true);
    expect(generationRequests).toEqual([]); expect(taskRequests).toEqual([]);
    await send.click(); await expect.poll(() => generationRequests.length).toBe(1);
    expect(generationRequests[0]).toMatchObject({ intent: draft, imageReferences: [{ name: "reference.png", role: "reference" }] });
    // This injected adapter has no durable preparation receipt. Keep the draft
    // until its controlled generation result acknowledges retention.
    expect(await prompt.inputValue()).toBe(draft); expect(await image.count()).toBe(1); expect(taskRequests).toEqual([]);
    releaseFirstGeneration();
    await page.getByText("Created Architecture 2 as an editable Draft.", { exact: true }).waitFor();
    expect(await prompt.inputValue()).toBe(""); expect(await image.count()).toBe(0);
    expect(generationRequests).toHaveLength(1); expect(taskRequests).toEqual([]); expect(errors).toEqual([]);
    await page.screenshot({ path: resolve(output, "explicit-creation.png") });
    writeFileSync(resolve(output, "result.json"), JSON.stringify({ status: "passed", sourceHashes, sourceIntegration: true,
      scope: "Actual App, composer and HTTP adapter with controlled context/generation responses; no database or live model execution",
      scenario: "Unavailable edit retains text/image and sends no request; explicit switch to Canvas submits retained draft once", generationRequests, taskRequests, errors }, null, 2));
  } catch (error) {
    writeFileSync(resolve(output, "result.json"), JSON.stringify({ status: "failed", generationRequests, taskRequests, failure: String(error) }, null, 2));
    throw error;
  } finally { releaseFirstGeneration(); await browser.close(); await vite.close(); cleanup(); }
}, 60_000);
