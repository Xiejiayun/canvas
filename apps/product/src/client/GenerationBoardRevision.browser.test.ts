import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { expect, it, onTestFinished } from "vitest";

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
  mkdirSync(cacheRoot, { recursive: true });
  const cacheDir = mkdtempSync(resolve(cacheRoot, "vite-"));
  onTestFinished(() => {
    if (dirname(cacheDir) !== cacheRoot) throw new Error("Vite test cache escaped its cleanup directory.");
    rmSync(cacheDir, { recursive: true, force: true });
  });
  const vite = await createServer({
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
            response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><title>Generation board revision</title><link rel="icon" href="data:,"></head><body><div id="root"></div><script type="module" src="/@id/virtual:generation-board-revision-test"></script></body></html>'));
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
  const executablePath = [process.env["BROWSER_EXECUTABLE_PATH"], chromium.executablePath(), "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(path => path && existsSync(path));
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }).catch(async (error: unknown) => { await vite.close(); throw error; });
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${address.port}/test?view=canvas`, { waitUntil: "domcontentloaded" });
    const prompt = page.locator('textarea[name="canvas-prompt"]');
    await prompt.waitFor({ timeout: 20_000 });
    await page.getByRole("combobox", { name: "Prompt scope", exact: true }).selectOption("canvas");
    await prompt.fill("Create a second architecture diagram");
    await page.getByRole("button", { name: "Send prompt", exact: true }).click();
    await page.getByText("Created Architecture 2 as an editable Draft.", { exact: true }).waitFor();
    expect(generationRequests).toHaveLength(1);
    expect(await page.locator('.react-flow__node[data-id="diagram-2"]').count()).toBe(1);

    await page.getByRole("combobox", { name: "Prompt scope", exact: true }).selectOption("prototype");
    await prompt.fill("Make this diagram clearer with vertical layers");
    await page.getByRole("button", { name: "Send prompt", exact: true }).click();
    await expect.poll(() => taskRequests.length).toBe(1);
    expect(taskRequests[0]).toMatchObject({
      capability: "prototype-edit", baseBoardRevision: 2, contextRevisionId: "context-1",
      structuredIntent: { scope: "prototype", artifactRevisionId: generated.revisionId },
      selectionProjection: { selectedElementIds: ["element-2"], selectedArtifactRevisionId: generated.revisionId },
    });
    expect(errors).toEqual([]);
  } finally { await browser.close(); await vite.close(); }
}, 60_000);
