import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { expect, it, onTestFinished } from "vitest";
import { initialPosterScene } from "@societas/poster-core";
import { createDeskDocument } from "@societas/scene-core";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");
const now = "2026-11-03T00:00:00.000Z";

it.each(["poster", "scene"] as const)("rechecks the open %s editor after model discovery and allows a fresh attempt after closing", async kind => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const document = { schemaVersion: 1, kind, prototypeId: "source", name: `Saved ${kind}`, createdAt: now, updatedAt: now,
    content: kind === "poster" ? { format: "canvas-poster/1", scene: initialPosterScene(), resources: {} } : createDeskDocument() };
  const identity = { actorId: "variant-owner", email: "variant@example.invalid", displayName: "Variant owner", authMethod: "google" };
  const access = { projectId: "project", role: "owner", actor: identity, capabilities: { read: true, edit: true, comment: false, manageMembers: false } };
  const context = { id: "context", projectId: "project", revisionNumber: 1, projectGoals: [], targetAudiences: [], brandVoice: [], semanticRationale: [],
    accessibilityPolicy: { minimumContrastRatio: 4.5, requireKeyboardNavigation: true, respectReducedMotion: true, minimumTargetSizePx: 44, requireAltText: true }, forbiddenPatterns: [], createdBy: identity.actorId, createdAt: now };
  const workspace = { boardId: "board", board: { boardRevision: 1, contextRevisionId: context.id }, frames: [], prototypes: [{ elementId: "source-placement", elementRevision: 1, artifactHeadRevisionId: "source-r1", transform: { x: 0, y: 0 }, width: 420, height: 300,
    revision: { artifactId: "source", projectId: "project", revisionId: "source-r1", revisionNumber: 1, status: "kept", contentHash: "a".repeat(64), createdBy: identity.actorId, createdAt: now, document } }] };
  const fixture = `import React from'react';import{createRoot}from'react-dom/client';import{App}from'/src/client/App.tsx';import{workspaceSnapshotFromBody}from'/src/client/product-adapter.ts';import'/src/client/styles.css';
    createRoot(window.document.getElementById('root')).render(React.createElement(App,{initialSnapshot:workspaceSnapshotFromBody(${JSON.stringify(workspace)},'project'),authUser:${JSON.stringify(identity)},initialWorkspaceAccess:${JSON.stringify(access)}}));`;
  const generations: Record<string, unknown>[] = [];
  const modelGates: Array<() => void> = [];
  const cacheRoot = resolve(root, "node_modules/.cache/native-variant-admission-tests"); mkdirSync(cacheRoot, { recursive: true });
  const cacheDir = mkdtempSync(resolve(cacheRoot, "vite-"));
  onTestFinished(() => { if (dirname(cacheDir) !== cacheRoot) throw new Error("Test cache escaped cleanup directory."); rmSync(cacheDir, { recursive: true, force: true }); });
  const vite = await createServer({ root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
    plugins: [{ name: "native-variant-admission", resolveId(id) { if (id === "virtual:native-variant-admission") return "\0native-variant-admission"; }, load(id) { if (id === "\0native-variant-admission") return fixture; },
      configureServer(server) { server.middlewares.use(async (request, response, next) => {
        const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
        if (path === "/test") { response.setHeader("content-type", "text/html"); response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><title>Native variant admission</title><link rel="icon" href="data:,"></head><body><div id="root"></div><script type="module" src="/@id/virtual:native-variant-admission"></script></body></html>')); return; }
        if (!path.startsWith("/api/")) return next();
        response.setHeader("content-type", "application/json");
        if (path.endsWith("/context")) { response.end(JSON.stringify({ context })); return; }
        if (path.endsWith("/workspace")) { response.end(JSON.stringify(workspace)); return; }
        if (path.endsWith("/workflow-models")) {
          await new Promise<void>(done => modelGates.push(done));
          response.end(JSON.stringify({ schemaVersion: 2, projectId: "project", models: [1, 2].map(index => ({ providerId: "fixture", modelId: `model-${index}`, displayName: `Model ${index}` })), capabilities: { imageGeneration: { enabled: false } } })); return;
        }
        if (request.method === "POST" && path.endsWith("/generations")) {
          let text = ""; for await (const chunk of request) text += chunk.toString();
          generations.push(JSON.parse(text) as Record<string, unknown>);
          // Admission is this test's boundary. Actual native variant generation,
          // resources and recovery are covered by the real Product E2E harness.
          response.statusCode = 400; response.end(JSON.stringify({ rejection: { code: "fixture_generation_boundary", message: "Reached the controlled generation boundary." } })); return;
        }
        response.statusCode = 404; response.end(JSON.stringify({ rejection: { code: "fixture_endpoint_unused", message: "Outside this browser regression." } }));
      }); },
    }], server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } });
  await vite.listen(); const address = vite.httpServer!.address(); if (!address || typeof address === "string") throw new Error("Missing test port.");
  const executablePath = process.env["BROWSER_EXECUTABLE_PATH"] || undefined;
  const browser = await chromium.launch({ headless: true, args: ["--enable-unsafe-swiftshader"], ...(executablePath ? { executablePath } : {}) }).catch(async (error: unknown) => { await vite.close(); throw error; });
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1100 } });
    const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
    const output = resolve(root, "../../output/native-variant-admission-browser"); mkdirSync(output, { recursive: true });
    await page.goto(`http://127.0.0.1:${address.port}/test?canvasId=board&view=canvas`, { waitUntil: "domcontentloaded" });
    const options = page.getByLabel("Generation options", { exact: true });
    const variants = page.getByRole("button", { name: "2 variants", exact: true });
    await options.click(); await variants.click();
    await expect.poll(() => modelGates.length).toBe(1);
    await options.click();
    await page.locator('[data-prototype="source-placement"]').getByRole("button", { name: kind === "poster" ? "Open Poster" : "Open Scene", exact: true }).click();
    await page.getByTestId(`${kind}-editor`).waitFor({ timeout: 60_000 });
    modelGates.shift()!();
    await expect.poll(async () => ({ requests: generations.length, rejected: await page.getByText("The source or Canvas changed while models were loading. Choose the saved source and try again.", { exact: true }).count() }), { timeout: 10_000 }).toEqual({ requests: 0, rejected: 1 });
    expect(await page.getByTestId(`${kind}-editor`).count()).toBe(1);
    await page.screenshot({ path: resolve(output, `${kind}-pending-admission-blocked.png`) });
    await page.locator(".native-artifact-host__toolbar").getByRole("button", { name: "关闭", exact: true }).click();
    await options.click(); await variants.click();
    await expect.poll(() => modelGates.length).toBe(1); modelGates.shift()!();
    await expect.poll(() => generations.length).toBe(2);
    expect(generations.map(body => [body["kind"], body["variantBaseRevisionId"]])).toEqual([[kind, "source-r1"], [kind, "source-r1"]]);
    expect(errors).toEqual([]);
  } finally { modelGates.splice(0).forEach(release => release()); await browser.close(); await vite.close(); }
}, 90_000);
