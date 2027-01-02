import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ArtifactPlacementMutation } from "@societas/editable-artifact-contracts/browser";
import { type ViteDevServer } from "vite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BROWSER_TEST_MOUNT_TIMEOUT_MS, createIsolatedBrowserViteCache, startWarmBrowserViteServer } from "../test/browser-vite-harness";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");
const now = "2026-09-16T08:00:00.000Z";
const actor = { actorId: "owner-1", email: "owner@example.com", displayName: "Canvas designer", authMethod: "google" };
const access = { projectId: "project-1", actor, role: "owner", capabilities: { read: true, edit: true, comment: true, manageMembers: true } };
const fixture = `import React from'react';import{createRoot}from'react-dom/client';import{App}from'/src/client/App.tsx';import'/src/client/styles.css';
  const root=createRoot(document.getElementById('root'));
  window.pauseLibrary=hidden=>root.render(React.createElement(React.Activity,{mode:hidden?'hidden':'visible'},
    React.createElement(App,{authUser:${JSON.stringify(actor)},initialWorkspaceAccess:${JSON.stringify(access)}})));
  window.pauseLibrary(false);`;

const firstCanvas = { canvasId: "example-1", projectId: "project-1", title: "Canvas version 1", intent: "Design my service", prototypeCount: 1, createdAt: now, updatedAt: now };
const revisedCanvas = { ...firstCanvas, title: "Canvas version 2", updatedAt: "2026-09-16T08:01:00.000Z" };
function diagramWorkspace(canvas: typeof firstCanvas) {
  const version = canvas.updatedAt === now ? 1 : 2;
  const client = { id: "client", type: "service", label: version === 1 ? "OldPreview" : "FreshPreview", x: 40, y: 40, width: 160, height: 80 };
  const revision = { revisionId: `revision-${version}`, revisionNumber: version, status: "draft", document: {
    schemaVersion: 1, kind: "diagram", prototypeId: "diagram", name: "Services", diagramType: "architecture", nodeOrder: ["client"], nodes: { client }, edgeOrder: [], edges: {}, createdAt: now, updatedAt: canvas.updatedAt,
  } };
  return { boardId: canvas.canvasId, board: { boardRevision: version, contextRevisionId: "context-1" }, canvas,
    prototypes: [{ elementId: "element-A", transform: { x: 42, y: 84 }, width: 600, height: 300, revision }], frames: [], generations: [] };
}

describe("canvas library through App and the HTTP session client", () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const cacheRoot = resolve(root, "node_modules/.cache/canvas-deletion-tests");
  let cleanupCache: (() => void) | undefined;
  let vite: ViteDevServer;
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  let url: string;
  // This HTTP fixture persists across page reloads. PostgreSQL deletion is covered separately.
  const canvases = new Map<string, typeof firstCanvas>();
  const deleted: string[] = [];
  const workspaceReads: Array<string | null> = [];
  let canvasLists = 0;
  let failedGeneration = false;

  beforeEach(() => {
    canvases.clear();
    deleted.length = 0;
    workspaceReads.length = 0;
    canvasLists = 0;
    failedGeneration = false;
    for (const [canvasId, title] of [["default-canvas", "未完成的画布"], ["retained-canvas", "保留的画布"]]) {
      canvases.set(canvasId!, { canvasId: canvasId!, projectId: "project-1", title: title!, intent: "Original canvas prompt", prototypeCount: 0, createdAt: now, updatedAt: now });
    }
  });

  beforeAll(async () => {
    const { cacheDir, cleanup } = createIsolatedBrowserViteCache(cacheRoot);
    cleanupCache = cleanup;
    vite = await startWarmBrowserViteServer({
      root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
      plugins: [{
        name: "canvas-deletion-test",
        resolveId(id) { if (id === "virtual:canvas-deletion-test") return "\0canvas-deletion-test"; },
        load(id) { if (id === "\0canvas-deletion-test") return fixture; },
        configureServer(server) {
          server.middlewares.use(async (request, response, next) => {
            const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1");
            const path = requestUrl.pathname;
            if (path === "/test") {
              response.setHeader("content-type", "text/html");
              response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><title>Canvas deletion integration</title></head><body><div id="root"></div><script type="module" src="/@id/virtual:canvas-deletion-test"></script></body></html>'));
              return;
            }
            if (!path.startsWith("/api/")) return next();
            response.setHeader("content-type", "application/json");
            const json = (value: unknown) => response.end(JSON.stringify(value));
            if (path === "/api/projects/project-1/canvases" && request.method === "GET") { canvasLists += 1; json({ canvases: [...canvases.values()] }); return; }
            if (path.startsWith("/api/projects/project-1/canvases/") && request.method === "DELETE") {
              const canvasId = decodeURIComponent(path.split("/").at(-1)!);
              if (canvases.delete(canvasId)) { deleted.push(canvasId); json({ canvasId, deleted: true }); return; }
            }
            if (path === "/api/projects/project-1/workspace") {
              const requestedBoard = requestUrl.searchParams.get("boardId");
              workspaceReads.push(requestedBoard);
              const boardId = requestedBoard ?? "default-canvas";
              const canvas = canvases.get(boardId);
              if (canvas !== undefined) {
                if (boardId === firstCanvas.canvasId) { json(diagramWorkspace(canvas)); return; }
                json({ boardId, board: { boardRevision: 0, contextRevisionId: "context-1" }, canvas, prototypes: [], frames: [], generations: failedGeneration && boardId === "default-canvas" ? [{ generationId: "failed-generation", prototypeId: "failed-prototype", intent: canvas.intent, createdAt: now, updatedAt: now, kind: "diagram", status: "failed", anchor: { x: 0, y: 0 }, pagePreviews: [], canResume: true, failure: { message: "Generation failed before creating a preview." } }] : [] });
                return;
              }
              response.statusCode = 404;
              json({ rejection: { code: "canvas_not_found", message: "Project workspace was not found." } });
              return;
            }
            if (path === "/api/projects/project-1/membership") { json({ membership: access }); return; }
            if (path === "/api/projects/project-1/presence") {
              // Avoid a tight long-poll loop while the real workspace is mounted.
              setTimeout(() => json({ presence: { revision: 1, selfActorId: actor.actorId, members: [{ ...actor, email: undefined, authMethod: undefined, role: "owner", activity: "active", selection: { nodeIds: [] }, viewport: { x: 0, y: 0, zoom: 1 }, updatedAt: now, sessionCount: 1 }] } }), 100);
              return;
            }
            if (path.includes("/presence/sessions")) { json({}); return; }
            if (path.endsWith("/presence/jobs")) { json({ jobs: [] }); return; }
            if (path === "/api/projects/project-1/context") {
              json({ context: { id: "context-1", projectId: "project-1", revisionNumber: 1, projectGoals: [], targetAudiences: [], brandVoice: [], semanticRationale: [], accessibilityPolicy: { minimumContrastRatio: 4.5, requireKeyboardNavigation: true, respectReducedMotion: true, minimumTargetSizePx: 44, requireAltText: true }, forbiddenPatterns: [], createdBy: actor.actorId, createdAt: now } });
              return;
            }
            response.statusCode = 404;
            json({ rejection: { code: "test_endpoint_unused", message: "This endpoint is outside the browser fixture." } });
          });
        },
      }],
      server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
    }, ["virtual:canvas-deletion-test"]);
    const address = vite.httpServer!.address();
    if (!address || typeof address === "string") throw new Error("The canvas deletion test server has no port.");
    url = `http://127.0.0.1:${address.port}/test`;
    const executablePath = process.env["BROWSER_EXECUTABLE_PATH"] || undefined;
    browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await vite?.close();
    cleanupCache?.();
  }, 30_000);

  it("highlights only the current selection after focusing a card", async () => {
    const canvas = { ...firstCanvas, prototypeCount: 2 };
    canvases.clear();
    canvases.set(canvas.canvasId, canvas);
    const snapshot = diagramWorkspace(canvas);
    const original = snapshot.prototypes[0]!;
    snapshot.prototypes.push({ ...original, elementId: "element-B", transform: { x: 680, y: 84 } });
    const page = await browser.newPage({ viewport: { width: 1800, height: 1024 }, reducedMotion: "reduce" });
    const frame = (id: string) => page.locator(`[data-prototype="${id}"]`);
    const appearance = (id: string) => frame(id).evaluate(async (element: HTMLElement) => {
      await Promise.all(element.getAnimations().map(animation => animation.finished));
      const { borderTopColor, boxShadow } = getComputedStyle(element);
      return { borderTopColor, boxShadow };
    });
    try {
      await page.route("**/api/projects/project-1/workspace*", (route: import("playwright").Route) => route.fulfill({ json: snapshot }));
      await page.goto(`${url}?canvasId=${canvas.canvasId}&view=canvas`);
      await page.locator('.infinite-canvas [data-canvas-initialized="true"]').waitFor({ state: "attached", timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
      await frame("element-A").locator(".prototype-chrome").dblclick();
      await page.locator('[data-prototype="element-A"].focused.selected').waitFor();
      const idle = await appearance("element-B");
      const selected = await appearance("element-A");
      expect(selected).not.toEqual(idle);
      await frame("element-B").locator(".prototype-chrome").click();
      await page.mouse.move(390, 22);
      await expect.poll(() => appearance("element-B")).toEqual(selected);
      await expect.poll(() => appearance("element-A")).toEqual(idle);
      await page.locator(".infinite-canvas .react-flow__pane").click({ position: { x: 70, y: 100 } });
      await expect.poll(() => appearance("element-B")).toEqual(idle);
      expect(await appearance("element-A")).toEqual(idle);
      expect(await page.locator('[data-prototype="element-A"].focused').count()).toBe(1);
    } finally { await page.close(); }
  }, 60_000);

  it.each([
    { kind: "Scene", selection: "reselected", delay: "create" },
    { kind: "Poster", selection: "cleared", delay: "refresh" },
    { kind: "Scene", selection: "unchanged", delay: "refresh" },
  ])("respects a $selection card selection while New $kind waits for $delay", async ({ kind, selection, delay }) => {
    canvases.clear();
    canvases.set(firstCanvas.canvasId, firstCanvas);
    const page = await browser.newPage({ viewport: { width: 1600, height: 1024 }, reducedMotion: "reduce" });
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    let waiting = false;
    let creation: Extract<ArtifactPlacementMutation, { operation: "create" }> | undefined;
    const removals: string[] = [];
    try {
      await page.route("**/api/projects/project-1/*-mutations*", async (route: import("playwright").Route) => {
        const input: ArtifactPlacementMutation = route.request().postDataJSON();
        if (input.operation === "remove") {
          removals.push(input.target.placementId);
          await route.fulfill({ status: 409, json: { rejection: { code: "fixture_stop", message: "Test stopped before deletion." } } });
          return;
        }
        if (input.operation !== "create" || creation !== undefined) throw new Error("Unexpected mutation");
        if (delay === "create") { waiting = true; await pending; }
        creation = input;
        await route.fulfill({ json: { schemaVersion: 1, operation: input.operation, mutationId: input.mutationId, boardRevision: 2, placement: { id: input.placement.placementId } } });
      });
      await page.route("**/api/projects/project-1/workspace*", async (route: import("playwright").Route) => {
        const snapshot = diagramWorkspace(firstCanvas);
        const original = { ...snapshot.prototypes[0]!, elementRevision: 1 };
        if (!creation) return route.fulfill({ json: { ...snapshot, prototypes: [original] } });
        if (delay === "refresh") { waiting = true; await pending; }
        const { placement, document } = creation;
        const added = {
          elementId: placement.placementId, elementRevision: 1, transform: { x: placement.x, y: placement.y }, width: placement.width, height: placement.height,
          revision: { revisionId: "created", revisionNumber: 1, status: "kept", document },
        };
        await route.fulfill({ json: { ...snapshot, board: { ...snapshot.board, boardRevision: 2 }, prototypes: [original, added] } });
      });
      await page.goto(`${url}?canvasId=${firstCanvas.canvasId}&view=canvas`);
      await page.locator('.infinite-canvas [data-canvas-initialized="true"]').waitFor({ state: "attached", timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
      const original = page.locator(".prototype-chrome strong").filter({ hasText: "Services" });
      const hud = page.locator(".selection-hud strong");
      await original.click();
      await page.locator(".workspace-more-menu summary").click();
      const create = page.locator(".workspace-more-menu button").filter({ hasText: `New ${kind}` });
      await create.click();
      await expect.poll(() => waiting, { timeout: 15_000 }).toBe(true);
      if (selection !== "unchanged") {
        await page.locator(".infinite-canvas .react-flow__pane").click({ position: { x: 70, y: 100 } });
        await expect.poll(() => hud.count()).toBe(0);
        if (selection === "reselected") await original.click();
      }
      if (selection !== "cleared") expect(await hud.textContent()).toBe("Services");
      release();
      await expect.poll(() => create.isEnabled(), { timeout: 15_000 }).toBe(true);
      await page.locator(`[data-prototype="${creation!.placement.placementId}"]`).waitFor({ state: "attached" });
      if (selection === "reselected") {
        await page.keyboard.press("Delete");
        await expect.poll(() => removals).toEqual(["element-A"]);
      } else if (selection === "cleared") expect(await hud.count()).toBe(0);
      else expect(await hud.textContent()).toBe(`Untitled ${kind}`);
    } finally { release(); await page.unrouteAll({ behavior: "wait" }); await page.close(); }
  }, 60_000);

  it.each(["early response", "late response", "late failure"])("releases Home on reconnect and ignores an interrupted canvas open (%s)", async order => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const draft = "继续编辑我的首页想法";
    const prompt = page.getByRole("textbox", { name: "Creation prompt", exact: true });
    const first = page.locator('.home-recent-card[title="未完成的画布"]');
    const next = page.locator('.home-recent-card[title="保留的画布"]');
    const back = page.getByRole("button", { name: "Back to sessions", exact: true });
    const pause = (hidden: boolean) => page.evaluate((hidden: boolean) => (window as unknown as { pauseLibrary(hidden: boolean): void }).pauseLibrary(hidden), hidden);
    const path = "**/api/projects/project-1/workspace*boardId=default-canvas";
    let release!: () => void;
    const pending = new Promise<void>(done => { release = done; });
    const finish = async () => {
      const response = page.waitForResponse(path);
      release();
      const result = await response;
      expect(result.status()).toBe(order === "late failure" ? 503 : 200);
      await result.finished();
    };
    try {
      await page.goto(url);
      await first.waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
      await prompt.fill(draft);
      await page.route(path, async (route: import("playwright").Route) => {
        await pending;
        if (order === "late failure") await route.fulfill({ status: 503, json: { rejection: { message: "Stale read failed" } } });
        else await route.continue();
      }, { times: 1 });
      const requested = page.waitForRequest(path);
      await first.click();
      await requested;
      expect(await prompt.isDisabled()).toBe(true);
      expect(await next.isDisabled()).toBe(true);
      await pause(true);
      await prompt.waitFor({ state: "hidden" });
      if (order === "early response") await finish();
      await pause(false);
      await prompt.waitFor();
      await expect.poll(() => prompt.isEditable()).toBe(true);
      expect(await prompt.inputValue()).toBe(draft);
      expect(await page.getByRole("button", { name: "Create session", exact: true }).isEnabled()).toBe(true);
      expect(await page.locator(".home-composer").getAttribute("aria-busy")).toBe("false");
      expect(await first.isEnabled()).toBe(true);
      expect(await next.isEnabled()).toBe(true);
      expect(new URL(page.url()).searchParams.has("canvasId")).toBe(false);
      const retry = order === "early response";
      await (retry ? first : next).press("Enter");
      await back.waitFor();
      if (!retry) await finish();
      expect(await page.locator(".session-meta h1").textContent()).toBe(retry ? "未完成的画布" : "保留的画布");
      expect(new URL(page.url()).searchParams.get("canvasId")).toBe(retry ? "default-canvas" : "retained-canvas");
      await back.click();
      await prompt.waitFor();
      expect(await prompt.inputValue()).toBe(draft);
      expect(await page.getByText("Stale read failed", { exact: true }).count()).toBe(0);
    } finally { release(); await page.close(); }
  }, 60_000);

  it("loads a refreshed canvas cover without waiting for the previous revision", async () => {
    canvases.clear();
    canvases.set(firstCanvas.canvasId, firstCanvas);
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    let releasePrevious!: () => void;
    const previous = new Promise<void>(resolve => { releasePrevious = resolve; });
    let reads = 0;
    try {
      await page.clock.setFixedTime(new Date(now));
      await page.route("**/api/projects/project-1/workspace*", async (route: { fulfill(options: { json: unknown }): Promise<void> }) => {
        const snapshot = diagramWorkspace(canvases.get(firstCanvas.canvasId)!);
        if (++reads === 1) await previous;
        await route.fulfill({ json: snapshot });
      });
      await page.goto(url);
      await expect.poll(() => reads, { timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS }).toBe(1);
      canvases.set(firstCanvas.canvasId, revisedCanvas);
      await page.clock.setFixedTime(new Date(revisedCanvas.updatedAt));
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      const card = page.locator('.home-recent-card[title="Canvas version 2"]');
      await card.waitFor();
      await expect.poll(() => reads, { timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS }).toBe(2);
      const cover = () => card.locator("img").evaluate((image: HTMLImageElement) => decodeURIComponent(image.src));
      expect(await cover()).toContain("FreshPreview");
      const oldResponse = page.waitForResponse("**/api/projects/project-1/workspace*");
      releasePrevious();
      await (await oldResponse).finished();
      expect(await cover()).toContain("FreshPreview");
      expect(reads).toBe(2);
    } finally { releasePrevious(); await page.close(); }
  }, 60_000);

  it("does not offer a previous collaborator or job while rejoining the canvas", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const peer = { actorId: "peer", displayName: "Taylor", role: "editor", activity: "active", cursor: { x: 20, y: 30 }, selection: { nodeIds: [] }, viewport: { x: 60, y: 0, zoom: 2 }, updatedAt: now, sessionCount: 1 };
    const job = { jobId: "job-1", memberId: peer.actorId, type: "Research", status: "running", updatedAt: now };
    let rejoining = false;
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const reads = new Map<string, string | null>();
    try {
      await page.route(/\/api\/(?:projects\/project-1\/presence\?|boards\/[^/]+\/presence\/jobs$)/u, async (route: import("playwright").Route) => {
        const request = new URL(route.request().url());
        const jobs = request.pathname.endsWith("/jobs");
        const after = request.searchParams.get("after");
        if (!rejoining && after !== "29") {
          await route.fulfill({ json: jobs ? { jobs: [job] } : { presence: { revision: 29, selfActorId: actor.actorId, members: [peer] } } });
          return;
        }
        if (rejoining) reads.set(jobs ? "jobs" : "members", after);
        await pending;
        await route.continue();
      });
      await page.goto(`${url}?canvasId=default-canvas&view=canvas`);
      const follow = page.getByTitle("Follow Taylor's viewport");
      await follow.waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
      await page.getByTitle("Research · running").waitFor();
      await page.locator(".react-flow__node-presence").waitFor();
      await page.getByRole("button", { name: "Workflow builder · server required" }).click();
      await follow.waitFor({ state: "detached" });
      rejoining = true;
      await page.getByRole("button", { name: "Artifact canvas" }).click();
      await expect.poll(() => reads.size).toBe(2);
      expect(await page.locator(".workspace-presence-status, .canvas-presence-tray, .react-flow__node-presence").count()).toBe(0);
      expect(reads.get("members")).toBe("0");
      release();
      await expect.poll(() => reads.get("members")).toBe("1");
      expect(await follow.count()).toBe(0);
    } finally { release(); await page.unrouteAll({ behavior: "wait" }); await page.close(); }
  }, 60_000);

  it("does not publish queued movement after leaving the canvas for Workflow", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const writes: string[] = [];
    page.on("request", (request: { url(): string }) => {
      const path = new URL(request.url()).pathname;
      if (path.includes("/presence/sessions")) writes.push(path.endsWith("/leave") ? "leave" : "update");
    });
    try {
      await page.clock.install({ time: new Date(now) });
      await page.goto(`${url}?canvasId=default-canvas&view=canvas`);
      const pane = page.locator(".react-flow__pane");
      await pane.waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
      await expect.poll(() => writes.includes("update")).toBe(true);
      await page.clock.pauseAt(new Date(Date.parse(now) + 120_000));
      await pane.dispatchEvent("pointermove", { clientX: 640, clientY: 320 });
      await page.getByRole("button", { name: "Workflow builder · server required" }).evaluate((button: HTMLButtonElement) => button.click());
      await expect.poll(() => writes.at(-1)).toBe("leave");
      await page.clock.runFor(1_000);
      expect(writes.at(-1)).toBe("leave");
      await page.getByRole("button", { name: "Artifact canvas" }).evaluate((button: HTMLButtonElement) => button.click());
      await pane.waitFor();
      await expect.poll(() => writes.at(-1)).toBe("update");
      await page.clock.runFor(1_000);
      expect(writes.slice(writes.indexOf("leave"))).toEqual(["leave", "update"]);
    } finally { await page.close(); }
  }, 60_000);

  it.each(["directly", "after retry"])("refreshes a retained, saved canvas %s when another window updates it", async mode => {
    canvases.clear();
    canvases.set(firstCanvas.canvasId, firstCanvas);
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      await page.clock.setFixedTime(new Date(now));
      await page.goto(`${url}?canvasId=${firstCanvas.canvasId}&view=canvas`);
      const back = page.getByRole("button", { name: "Back to sessions", exact: true });
      await back.waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
      await back.click();
      const card = page.locator(".home-recent-card");
      const cover = () => card.locator("img").evaluate((image: HTMLImageElement) => decodeURIComponent(image.src));
      expect(await cover()).toContain("OldPreview");
      const refresh = async (time: string) => {
        await page.clock.setFixedTime(new Date(time));
        const listed = page.waitForResponse("**/api/projects/project-1/canvases");
        await page.evaluate(() => window.dispatchEvent(new Event("focus")));
        await (await listed).finished();
      };
      const before = workspaceReads.length;
      await refresh("2026-09-16T08:00:30.000Z");
      expect(await cover()).toContain("OldPreview");
      if (mode === "after retry") {
        await page.route("**/api/projects/project-1/workspace*", (route: { fulfill(options: { status: number; json: unknown }): Promise<void> }) =>
          route.fulfill({ status: 503, json: { rejection: { code: "workspace_unavailable", message: "Controlled refresh failure" } } }), { times: 1 });
      }
      canvases.set(firstCanvas.canvasId, revisedCanvas);
      await refresh(revisedCanvas.updatedAt);
      await expect.poll(() => card.getAttribute("title")).toBe(revisedCanvas.title);
      if (mode === "after retry") {
        const warning = page.locator(".home-catalog-error");
        await warning.getByText("Controlled refresh failure").waitFor();
        expect(await cover()).toContain("OldPreview");
        await warning.getByRole("button", { name: "重试" }).click();
        await warning.waitFor({ state: "hidden" });
      }
      await expect.poll(cover, { timeout: 5000 }).toContain("FreshPreview");
      await card.click();
      await back.waitFor();
      expect(await page.locator(".session-meta h1").textContent()).toBe(revisedCanvas.title);
      await page.locator(".prototype-frame").getByText("FreshPreview", { exact: true }).filter({ visible: true }).first().waitFor();
      expect(workspaceReads).toHaveLength(before + 1);
    } finally { await page.close(); }
  }, 60_000);

  it.each(["empty", "failed"])("removes the current %s canvas and keeps the home clear after reload", async mode => {
    failedGeneration = mode === "failed";
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    try {
      await page.goto(`${url}?canvasId=default-canvas&view=canvas`);
      await page.getByRole("button", { name: "Back to sessions", exact: true }).waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
      expect(await page.locator(".session-meta h1").textContent()).toBe("未完成的画布");
      await page.getByRole("button", { name: "Back to sessions", exact: true }).click();
      const remove = page.getByRole("button", { name: "删除 未完成的画布", exact: true });
      await remove.waitFor();
      await remove.click();
      await page.getByRole("dialog", { name: "删除这个画布？", exact: true }).getByRole("button", { name: "删除画布", exact: true }).click();
      await expect.poll(() => remove.count()).toBe(0);
      expect(deleted).toEqual(["default-canvas"]);
      expect([...canvases.keys()]).toEqual(["retained-canvas"]);
      expect(new URL(page.url()).searchParams.has("canvasId")).toBe(false);
      expect(new URL(page.url()).searchParams.has("view")).toBe(false);
      expect(await page.getByRole("textbox", { name: "Creation prompt", exact: true }).inputValue()).toBe("");

      workspaceReads.length = 0;
      const previousLists = canvasLists;
      await page.reload();
      await page.getByRole("button", { name: "删除 保留的画布", exact: true }).waitFor();
      expect(canvasLists).toBeGreaterThan(previousLists);
      expect(await remove.count()).toBe(0);
      expect(await page.getByText("Project workspace was not found.", { exact: true }).count()).toBe(0);
      expect(workspaceReads).not.toContain(null);
      expect(workspaceReads).not.toContain("default-canvas");
      expect(await page.getByRole("textbox", { name: "Creation prompt", exact: true }).inputValue()).toBe("");

      await page.goto(`${url}?canvasId=default-canvas&view=canvas`);
      await page.getByText("Project workspace was not found.", { exact: true }).waitFor();
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 60_000);
});
