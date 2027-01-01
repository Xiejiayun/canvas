import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { BROWSER_TEST_MOUNT_TIMEOUT_MS, createIsolatedBrowserViteCache, startWarmBrowserViteServer } from "../test/browser-vite-harness";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");
const createdAt = "2026-10-30T00:00:00.000Z";
interface Placement { id: string; artifactId: string; artifactRevisionId: string; elementRevision: number; transform: { x: number; y: number }; width: number; height: number }

it("places, pins, forks, removes, drags and reverses real resource-panel requests independently", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  let boardRevision = 1;
  let workspaceRefresh: Promise<void> | undefined;
  let placements: Placement[] = ["A", "B", "C"].map((id, index) => ({ id, artifactId: "X", artifactRevisionId: id === "B" ? "r2" : "r1", elementRevision: 1, transform: { x: index * 370, y: 0 }, width: 320, height: 240 }));
  const artifacts = new Map([["X", { name: "Shared resource", head: "r2" }]]);
  const placementWrites: Array<Record<string, unknown>> = [];
  const transactions: Array<{ id: string; expected: string; before: Placement[]; after: Placement[]; nextAction: "undo" | "redo"; sequence: number; operation: string }> = [];
  const capabilities = { read: true, place: true, fork: true, pin: true };
  const resource = (id: string) => ({ artifactId: id, kind: "blank", name: artifacts.get(id)!.name, headRevisionId: artifacts.get(id)!.head, revisionNumber: Number(artifacts.get(id)!.head.slice(1)), createdAt, updatedAt: createdAt, documentSupport: "editable", capabilities, placements: placements.filter((item) => item.artifactId === id).map((item) => ({ boardId: "board", placementId: item.id, revisionId: item.artifactRevisionId })) });
  const revision = (id: string, pin: string) => ({ artifactId: id, projectId: "project", revisionId: pin, revisionNumber: Number(pin.slice(1)), status: "kept", contentHash: "a".repeat(64), createdBy: "human", createdAt, documentSupport: "editable", capabilities, document: { schemaVersion: 1, kind: "blank", prototypeId: id, name: artifacts.get(id)!.name, createdAt, updatedAt: createdAt } });
  const workspace = () => ({ boardId: "board", board: { boardRevision, contextRevisionId: "context" }, frames: [], prototypes: placements.map((item) => ({ elementId: item.id, elementRevision: item.elementRevision, artifactHeadRevisionId: artifacts.get(item.artifactId)!.head, transform: item.transform, width: item.width, height: item.height, revision: revision(item.artifactId, item.artifactRevisionId) })) });
  const code = `import React,{useReducer,useState}from'react';import{createRoot}from'react-dom/client';import{WorkspaceShell}from'/src/client/WorkspaceShell.tsx';import{initialOperatorState}from'/src/client/operator-state.ts';import{createInitialWorkspaceState,workspaceReducer}from'/src/client/workspace-state.ts';import{createHttpProductAdapter,workspaceSnapshotFromBody}from'/src/client/product-adapter.ts';import{createResourceLibraryApi,resourceReconciliation}from'/src/client/resource-library.ts';import{createBoardHistoryApi}from'/src/client/board-history.ts';import'/src/client/styles.css';import'/src/client/home.css';
    const adapter=createHttpProductAdapter({projectId:'project',boardId:'board'}),library=createResourceLibraryApi('project','board'),history=createBoardHistoryApi('project','board');const initial=createInitialWorkspaceState(workspaceSnapshotFromBody(${JSON.stringify(workspace())},'project'));initial.selection={nodeIds:[]};initial.viewport={x:40,y:100,zoom:.8};const noop=()=>{};
    function Test(){const[state,dispatch]=useReducer(workspaceReducer,initial),[view,setView]=useState('canvas'),[busy,setBusy]=useState(false);window.currentState=state;window.dispatch=dispatch;
    const act=async(action)=>{setBusy(true);try{const receipt=await library.mutate(action,{x:40,y:400});const snapshot=await adapter.loadWorkspace();dispatch(resourceReconciliation(state,snapshot,action,receipt));library.completeMutation(receipt.mutationId);}finally{setBusy(false)}};
    const reverse=async(entry)=>{setBusy(true);try{const id=await history.mutate(entry);dispatch({type:'workspaceReconciled',snapshot:await adapter.loadWorkspace(),basePrototypes:state.prototypes,expectedSessionId:state.sessionId,clearHistory:true});history.completeMutation(id)}finally{setBusy(false)}};
    return React.createElement(WorkspaceShell,{key:state.sessionId,state,operator:initialOperatorState,resourceLibrary:library,onResourceAction:act,resourceMutationPending:busy,boardHistory:history,onBoardHistoryAction:reverse,workspaceAccess:{projectId:'project',role:'owner',actor:{actorId:'owner',email:'owner@example.com',displayName:'Owner'},capabilities:{edit:true,comment:false,manageMembers:false}},view,dispatch,onViewChange:setView,onHome:noop,onPrompt:noop,onOrganizeCanvas:noop,onLoadArtifactHistory:noop,onRestoreArtifactRevision:noop,onGenerateVariants:noop,onKeep:noop,onRevert:noop,onPreviewCandidate:noop,onApplyCandidate:noop,onRetryAgentTask:noop,onCancelAgentTask:noop,onInspectAgentArtifact:noop});}createRoot(document.getElementById('root')).render(React.createElement(Test));`;
  const cacheRoot = resolve(root, "node_modules/.cache/resource-workbench-tests");
  const { cacheDir, cleanup } = createIsolatedBrowserViteCache(cacheRoot);
  onTestFinished(cleanup);
  const vite = await startWarmBrowserViteServer({ root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" }, plugins: [{ name: "resource-workbench-test", resolveId(id) { if (id === "virtual:resource-test") return "\0resource-test"; }, load(id) { if (id === "\0resource-test") return code; }, configureServer(server) { server.middlewares.use(async (request, response, next) => {
    const url = new URL(request.url ?? "/", "http://test");
    if (url.pathname === "/test") { response.setHeader("content-type", "text/html"); response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><title>Resource workbench</title><link rel="icon" href="data:,"></head><body><div id="root"></div><script type="module" src="/@id/virtual:resource-test"></script></body></html>')); return; }
    if (!url.pathname.startsWith("/api/")) return next();
    response.setHeader("content-type", "application/json");
    const reply = (value: unknown) => response.end(JSON.stringify(value));
    if (url.pathname.endsWith("/workspace")) {
      if (workspaceRefresh !== undefined) await workspaceRefresh;
      reply(workspace()); return;
    }
    if (url.pathname.endsWith("/artifact-library")) { reply({ schemaVersion: 1, items: [...artifacts.keys()].map(resource) }); return; }
    const match = /\/artifact-library\/([^/]+)\/revisions(?:\/([^/]+))?$/.exec(url.pathname);
    if (match) { const id = match[1]!; const headNum = Number(artifacts.get(id)!.head.slice(1)); const pins = Array.from({ length: headNum }, (_, i) => `r${headNum - i}`); reply(match[2] ? { schemaVersion: 1, artifact: resource(id), revision: revision(id, match[2]) } : { schemaVersion: 1, artifactId: id, items: pins.map((pin) => revision(id, pin)) }); return; }
    if (url.pathname.endsWith("/board-history")) { reply({ boardId: "board", boardRevision, nextBeforeSequence: null, entries: [...transactions].sort((a, b) => b.sequence - a.sequence).map((item) => ({ originalTransactionId: item.id, expectedTransactionId: item.expected, nextAction: item.nextAction, lastActionSequence: item.sequence, acceptedAt: createdAt, operationTypes: [item.operation], available: true })) }); return; }
    if (request.method !== "POST") { reply({}); return; }
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>;
    if (url.pathname.includes("/board-history/")) {
      const item = transactions.find((candidate) => candidate.id === body["originalTransactionId"])!;
      const action = url.pathname.endsWith("/undo") ? "undo" : "redo";
      expect(body["expectedTransactionId"]).toBe(item.expected);
      placements = structuredClone(action === "undo" ? item.before : item.after); boardRevision++; item.nextAction = action === "undo" ? "redo" : "undo"; item.expected = `reverse-${boardRevision}`; item.sequence = boardRevision;
      reply({ boardId: "board", originalTransactionId: item.id, action, replayed: false, transaction: { transactionId: item.expected } }); return;
    }
    if (!url.pathname.endsWith("/placement-mutations")) { reply({}); return; }
    placementWrites.push(structuredClone(body));
    const before = structuredClone(placements), operation = String(body["operation"]);
    const source = body["source"] as { artifactId: string; revisionId: string } | undefined, target = body["target"] as { placementId: string; artifactId: string; revisionId: string; elementRevision: number } | undefined;
    let placed: Placement | undefined;
    if (source !== undefined) {
      const value = body["placement"] as { placementId: string; x: number; y: number; width: number; height: number };
      const id = operation === "fork" ? `fork-${boardRevision}` : source.artifactId;
      if (operation === "fork") artifacts.set(id, { name: "Independent resource", head: "r1" });
      placed = { id: value.placementId, artifactId: id, artifactRevisionId: source.revisionId, elementRevision: 1, transform: { x: value.x, y: value.y }, width: value.width, height: value.height }; placements.push(placed);
    } else {
      placed = placements.find((item) => item.id === target!.placementId)!;
      expect([placed.artifactId, placed.artifactRevisionId, placed.elementRevision]).toEqual([target!.artifactId, target!.revisionId, target!.elementRevision]);
      if (operation === "remove") placements = placements.filter((item) => item.id !== placed!.id);
      else if (operation === "pin") { placed.artifactRevisionId = String(body["revisionId"]); placed.elementRevision++; }
      else if (operation === "restore") {
        expect(body["expectedHeadRevisionId"]).toBe(artifacts.get(placed.artifactId)!.head);
        const nextHead = `r${Number(artifacts.get(placed.artifactId)!.head.slice(1)) + 1}`;
        artifacts.get(placed.artifactId)!.head = nextHead;
        placed.artifactRevisionId = nextHead;
        placed.elementRevision++;
      }
      else if (operation === "update") { placed.transform = body["patch"] as { x: number; y: number }; placed.elementRevision++; }
    }
    boardRevision++; const transactionId = `transaction-${boardRevision}`;
    transactions.push({ id: transactionId, expected: transactionId, before, after: structuredClone(placements), nextAction: "undo", sequence: boardRevision, operation: operation === "remove" ? "deleteElements" : operation === "pin" || operation === "restore" ? "replaceArtifactRevision" : operation === "update" ? "transformElements" : "createElement" });
    reply({ schemaVersion: 1, operation, mutationId: body["mutationId"], replayed: false, changed: true, transactionId, boardRevision, placement: operation === "remove" ? null : placed, ...(operation === "restore" ? { revision: revision(placed!.artifactId, placed!.artifactRevisionId) } : {}), ...(operation === "fork" ? { forkedFrom: source } : {}) });
  }); } }], server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } }, ["virtual:resource-test"]);
  const address = vite.httpServer!.address();
  if (!address || typeof address === "string") throw new Error("Test server has no port");
  const executablePath = process.env["BROWSER_EXECUTABLE_PATH"] || undefined;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }).catch(async (error: unknown) => { await vite.close(); throw error; });
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${address.port}/test`, { waitUntil: "domcontentloaded", timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    await page.getByRole("button", { name: "Project resources", exact: true }).waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    const output = resolve(root, "../../output/resource-workbench"); mkdirSync(output, { recursive: true });
    const notice = page.locator(".historical-placement-notice");
    const fork = notice.getByRole("button", { name: "Fork to edit", exact: true });
    await page.evaluate("window.dispatch({type:'selectPrototype',prototypeId:'A'})");
    await fork.waitFor();
    for (const viewport of [{ width: 1600, height: 1000 }, { width: 320, height: 568 }]) {
      await page.setViewportSize(viewport);
      await fork.click({ trial: true });
      await page.screenshot({ path: resolve(output, `historical-${viewport.width}.png`) });
      const layout = await notice.evaluate((element: HTMLElement) => {
        const bounds = element.getBoundingClientRect();
        const canvas = document.querySelector(".canvas-workspace")!.getBoundingClientRect();
        const tray = document.querySelector(".canvas-presence-tray")?.getBoundingClientRect();
        return {
          position: getComputedStyle(element).position,
          insideCanvas: bounds.left >= canvas.left && bounds.right <= canvas.right && bounds.top >= canvas.top && bounds.bottom <= canvas.bottom,
          clearOfPresence: !tray || bounds.right <= tray.left || bounds.bottom <= tray.top,
          fits: element.scrollWidth <= element.clientWidth,
        };
      });
      expect(layout).toEqual({ position: "absolute", insideCanvas: true, clearOfPresence: true, fits: true });
    }
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.evaluate("window.dispatch({type:'selectPrototype'})");
    await notice.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "Project resources", exact: true }).click();
    const panel = page.getByRole("complementary", { name: "Project resource library" });
    await panel.getByRole("button", { name: "Place v2", exact: true }).click();
    await expect.poll(() => placements.length).toBe(4);
    await expect.poll(() => page.evaluate("window.currentState.prototypes.length")).toBe(4);
    await panel.getByRole("button", { name: "Remove from canvas", exact: true }).click();
    await expect.poll(() => placements.length).toBe(3);
    expect(artifacts.has("X")).toBe(true);
    await expect.poll(() => panel.getByRole("button", { name: /blank Shared resource v2 · 3 placements/ }).count()).toBe(1);
    expect(await panel.getByRole("button", { name: "Remove from canvas", exact: true }).count()).toBe(0);
    expect(await page.evaluate("window.currentState.selection.prototypeId")).toBeUndefined();
    await page.evaluate("window.dispatch({type:'selectPrototype',prototypeId:'B'})");
    await panel.getByRole("button", { name: /^v1 kept/ }).click();
    await panel.getByRole("button", { name: "Pin selected placement to v1", exact: true }).click();
    await expect.poll(() => placements.find((item) => item.id === "B")?.artifactRevisionId).toBe("r1");
    expect(placements.filter((item) => item.id !== "B").map((item) => [item.id, item.artifactRevisionId])).toEqual([["A", "r1"], ["C", "r1"]]);
    await panel.getByRole("button", { name: "Fork v1", exact: true }).click();
    await expect.poll(() => placements.length).toBe(4);
    expect(artifacts.get("X")?.head).toBe("r2");
    const forkId = placements.at(-1)!.artifactId; expect(forkId).not.toBe("X");
    await expect.poll(() => page.getByRole("button", { name: "Undo", exact: true }).isEnabled()).toBe(true);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(() => placements.length).toBe(3);
    expect(artifacts.has(forkId)).toBe(true);
    await expect.poll(() => page.getByRole("button", { name: "Redo", exact: true }).isEnabled()).toBe(true);
    await page.getByRole("button", { name: "Redo", exact: true }).click();
    await expect.poll(() => placements.length).toBe(4);
    await expect.poll(() => page.evaluate("window.currentState.boardRevision")).toBe(boardRevision);
    await panel.getByRole("button", { name: "Close resource library", exact: true }).click();
    await page.evaluate("window.dispatch({type:'selectPrototype',prototypeId:'B'})");
    const chrome = page.locator('.react-flow__node.draggable [data-prototype="B"].selected .prototype-chrome');
    await chrome.hover();
    const bounds = await chrome.boundingBox(); if (!bounds) throw new Error("Placement is not visible");
    const original = structuredClone(placements.find((item) => item.id === "B")!);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width / 2 + 100, bounds.y + bounds.height / 2 + 60, { steps: 8 });
    await page.mouse.up();
    await expect.poll(() => placementWrites.find((item) => item["operation"] === "update")).toMatchObject({ target: { placementId: "B" } });
    expect(placements.find((item) => item.id === "B")?.transform).not.toEqual(original.transform);
    expect(placements.find((item) => item.id === "A")?.transform).toEqual({ x: 0, y: 0 });
    await page.getByRole("button", { name: "Project resources", exact: true }).click();
    await page.waitForFunction("window.currentState.boardRevision >= 8");
    let releaseRefresh!: () => void;
    workspaceRefresh = new Promise<void>((resolve) => { releaseRefresh = resolve; });
    try {
      await page.locator('.infinite-canvas').evaluate((element: HTMLElement) => { const dataTransfer = new DataTransfer(); dataTransfer.setData("application/x-canvas-artifact-revision", JSON.stringify({ artifactId: "X", revisionId: "r1" })); element.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, clientX: 1200, clientY: 650, dataTransfer })); });
      await expect.poll(() => placements.length).toBe(5);
      expect(placements.at(-1)?.artifactRevisionId).toBe("r1");
      for (const id of ["A", "B"]) {
        await page.locator(`[data-prototype="${id}"] .prototype-chrome`).click();
        await expect.poll(() => page.evaluate("window.currentState.selection.prototypeId")).toBe(id);
      }
    } finally {
      releaseRefresh();
      workspaceRefresh = undefined;
    }
    await expect.poll(() => page.evaluate("window.currentState.boardRevision")).toBe(boardRevision);
    expect(await page.evaluate("window.currentState.selection.prototypeId")).toBe("B");
    await panel.getByRole("button", { name: /Shared resource/ }).click();
    await panel.locator(".resource-version-row").filter({ hasText: "v1" }).getByRole("button", { name: "恢复此版本为最新", exact: true }).click();
    await expect.poll(() => artifacts.get("X")?.head).toBe("r3");
    await expect.poll(() => placements.find((item) => item.id === "B")?.artifactRevisionId).toBe("r3");
    expect(placements.find((item) => item.id === "A")?.artifactRevisionId).toBe("r1");
    expect(placements.at(-1)?.artifactRevisionId).toBe("r1");
    await page.screenshot({ path: resolve(output, "desktop.png"), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: resolve(output, "mobile.png"), fullPage: true });
    const dimensions = await panel.evaluate((element: HTMLElement) => ({ width: element.getBoundingClientRect().width, right: element.getBoundingClientRect().right, scroll: element.scrollHeight, height: element.clientHeight }));
    expect(dimensions.right).toBeLessThanOrEqual(391);
    expect(dimensions.width).toBeGreaterThan(280);
    await expect.poll(() => page.evaluate("window.currentState.boardRevision")).toBe(boardRevision);
    await panel.getByRole("button", { name: "Close resource library", exact: true }).click();
    await page.evaluate("window.dispatch({type:'selectPrototype',prototypeId:'A'})");
    await expect.poll(() => fork.isEnabled()).toBe(true);
    const beforeFork = placementWrites.length;
    await fork.press("Enter");
    await expect.poll(() => placements.length).toBe(6);
    await notice.waitFor({ state: "hidden" });
    expect(placementWrites.slice(beforeFork)).toMatchObject([{ operation: "fork", source: { artifactId: "X", revisionId: "r1" } }]);
    expect(errors).toEqual([]);
  } finally { await browser.close(); await vite.close(); }
}, 90_000);
