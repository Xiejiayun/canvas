import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { expect, it, onTestFinished } from "vitest";
import { createIsolatedBrowserViteCache, startWarmBrowserViteServer } from "../test/browser-vite-harness";
import { createDeskDocument, importNative } from "@societas/scene-core";
import { importNativePoster, initialPosterScene } from "@societas/poster-core";
import { collectArtifactResourceRefs, parseArtifactPlacementMutation, parseNativeExportRequest, type NativeArtifactDocument, type NativeExportJob } from "@societas/editable-artifact-contracts";
import type { ArtifactResourceRef } from "@societas/blob-store-contracts";
import { triangleFixture } from "../../../../packages/scene-core/test/glb-fixtures";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");
const createdAt = "2026-10-30T00:00:00.000Z";

it("mounts one native editor, preserves scoped opaque recovery, and commits only its placement through HTTP", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const actionRoot = resolve(root, "../../output/native-editor-actions/browser"); mkdirSync(actionRoot, { recursive: true });
  const actionOutput = mkdtempSync(resolve(actionRoot, "run-"));
  const sceneContent = createDeskDocument();
  sceneContent.scene.views["aerial"] = { ...sceneContent.scene.views["default"]!, name: "俯视全景" };
  const document: NativeArtifactDocument = { schemaVersion: 1, kind: "scene", prototypeId: "scene", name: "Native scene", createdAt, updatedAt: createdAt, content: sceneContent };
  const poster: NativeArtifactDocument = { schemaVersion: 1, kind: "poster", prototypeId: "poster", name: "Native poster", createdAt, updatedAt: createdAt, content: { format: "canvas-poster/1", scene: initialPosterScene(), resources: {} } };
  const documents = new Map<string, NativeArtifactDocument>([["scene:r1", document], ["poster:r1", poster]]);
  const heads = new Map([["scene", "r1"], ["poster", "r1"]]);
  let boardRevision = 1;
  const placements = [{ id: "A", artifactId: "scene", artifactRevisionId: "r1", elementRevision: 1, transform: { x: 0, y: 0 }, width: 420, height: 300 }, { id: "B", artifactId: "scene", artifactRevisionId: "r1", elementRevision: 1, transform: { x: 500, y: 0 }, width: 420, height: 300 }, { id: "P", artifactId: "poster", artifactRevisionId: "r1", elementRevision: 1, transform: { x: 0, y: 410 }, width: 420, height: 300 }];
  const writes: unknown[] = [];
  const uploaded = new Map<string, { bytes: Buffer; resource: ArtifactResourceRef }>();
  const resourceReads: string[] = [];
  const exportJobs = new Map<string, NativeExportJob>();
  const revision = (artifactId: string, revisionId: string) => ({ artifactId, projectId: "project", revisionId, revisionNumber: Number(revisionId.slice(1)), status: "kept", contentHash: "a".repeat(64), createdBy: "owner", createdAt, document: documents.get(`${artifactId}:${revisionId}`) });
  const workspace = () => ({ boardId: "board", board: { boardRevision, contextRevisionId: "context" }, frames: [], prototypes: placements.map(item => ({ elementId: item.id, elementRevision: item.elementRevision, artifactHeadRevisionId: heads.get(item.artifactId), transform: item.transform, width: item.width, height: item.height, revision: revision(item.artifactId, item.artifactRevisionId) })) });
  const code = `import React,{useReducer,useState}from'react';import{createRoot}from'react-dom/client';import{WorkspaceShell}from'/src/client/WorkspaceShell.tsx';import{initialOperatorState}from'/src/client/operator-state.ts';import{createInitialWorkspaceState,workspaceReducer}from'/src/client/workspace-state.ts';import{createHttpProductAdapter,workspaceSnapshotFromBody}from'/src/client/product-adapter.ts';import{createNativeArtifactHttpPort}from'/src/client/native-artifact-api.ts';import{createBrowserNativeDraftStore}from'/src/client/native-artifact-drafts.ts';import'/src/client/styles.css';import'/src/client/home.css';
    import {createNativeThumbnailStore,nativeThumbnailKey} from '/src/client/native-thumbnail-cache.ts';
    const adapter=createHttpProductAdapter({projectId:'project',boardId:'board'}),port=createNativeArtifactHttpPort('project','board'),store=createBrowserNativeDraftStore();window.nativeStore=store;
    const initial=createInitialWorkspaceState(workspaceSnapshotFromBody(${JSON.stringify(workspace())},'project'));initial.selection={nodeIds:[]};initial.viewport={x:90,y:100,zoom:.9};const noop=()=>{};
    const thumbnails=createNativeThumbnailStore();
    const sceneKey=nativeThumbnailKey({actorId:'owner',projectId:'project'},initial.prototypes.find(item=>item.id==='A'));
    try {await thumbnails.write(sceneKey,new Blob([new Uint8Array([137,80,78,71,13,10,26,10,0])],{type:'image/png'}));} finally {thumbnails.dispose();}
    function Test(){const[state,dispatch]=useReducer(workspaceReducer,initial),[view,setView]=useState('canvas'),[mount,setMount]=useState(0),[readOnlyAccess,setReadOnlyAccess]=useState(false);window.currentState=state;window.dispatch=dispatch;window.remount=()=>setMount(value=>value+1);window.setReadOnlyAccess=setReadOnlyAccess;
    const nativeArtifacts={scope:{actorId:'owner',projectId:'project',boardId:'board'},port,store,create:noop,fromScene:async source=>{window.lastSceneToPosterSource=source;return 'P';},edit:async request=>{if(window.failNativeEdit){window.failNativeEdit=false;throw new Error("Task retention failed");}window.nativeEditRequest=request;if(window.missingNativeAcknowledgement){window.missingNativeAcknowledgement=false;return;}return {retained:true};},saved:async receipt=>{const snapshot=await adapter.loadWorkspace();dispatch({type:'workspaceReconciled',snapshot,basePrototypes:state.prototypes,expectedSessionId:state.sessionId});}};
    return React.createElement(WorkspaceShell,{key:state.sessionId+':'+mount,state,operator:initialOperatorState,nativeArtifacts,workspaceAccess:{projectId:'project',role:readOnlyAccess?'viewer':'owner',actor:{actorId:'owner',email:'owner@example.com',displayName:'Owner'},capabilities:{read:true,edit:!readOnlyAccess,comment:false,manageMembers:false}},view,dispatch,onViewChange:setView,onHome:noop,onPrompt:noop,onOrganizeCanvas:noop,onLoadArtifactHistory:noop,onRestoreArtifactRevision:noop,onGenerateVariants:noop,onKeep:noop,onRevert:noop,onPreviewCandidate:noop,onApplyCandidate:noop,onRetryAgentTask:noop,onCancelAgentTask:noop,onInspectAgentArtifact:noop});}createRoot(document.getElementById('root')).render(React.createElement(Test));`;
  const cacheRoot = resolve(root, "node_modules/.cache/native-host-tests");
  const { cacheDir, cleanup } = createIsolatedBrowserViteCache(cacheRoot);
  onTestFinished(cleanup);
  // Observe the real host's callback so a delayed notification can be replayed
  // after close/reopen without replacing its editor, session or persistence code.
  const observedHost = `import React,{useEffect}from'react';import{NativeArtifactHost as Host}from'/src/client/NativeArtifactHost.tsx';window.nativeDirtyCallbacks=[];export function NativeArtifactHost(props){useEffect(()=>{if(props.onDirtyChange)window.nativeDirtyCallbacks.push(props.onDirtyChange);},[props.onDirtyChange]);return React.createElement(Host,props);}`;
  const vite = await startWarmBrowserViteServer({ root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" }, plugins: [{ name: "native-host-test", enforce: "pre", resolveId(id) { if (id === "./NativeArtifactHost") return "\0observed-native-host"; if (id === "virtual:native-host-test") return "\0native-host-test"; }, load(id) { if (id === "\0observed-native-host") return observedHost; if (id === "\0native-host-test") return code; }, configureServer(server) { server.middlewares.use(async (request, response, next) => {
    const url = new URL(request.url ?? "/", "http://test");
    if (url.pathname === "/test") { response.setHeader("content-type", "text/html"); response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><title>Native host</title><link rel="icon" href="data:,"></head><body><div id="root"></div><script type="module" src="/@id/virtual:native-host-test"></script></body></html>')); return; }
    if (!url.pathname.startsWith("/api/")) return next();
    response.setHeader("content-type", "application/json"); const reply = (value: unknown) => response.end(JSON.stringify(value));
    if (url.pathname.endsWith("/workspace")) { reply(workspace()); return; }
    if (url.pathname.endsWith("/artifact-resource-uploads")) {
      const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString()), bytes = Buffer.from(body.dataBase64, "base64");
      expect(body.resource.hash).toBe(`sha256:${createHash("sha256").update(bytes).digest("hex")}`); expect(body.resource.sizeBytes).toBe(bytes.length);
      uploaded.set(body.uploadId, { bytes, resource: body.resource }); reply({ schemaVersion: 1, uploadId: body.uploadId, resource: body.resource }); return;
    }
    if (url.pathname.includes("/artifact-resources/")) {
      const hash = decodeURIComponent(url.pathname.split("/").at(-1)!), saved = documents.get(`${url.searchParams.get("artifactId")}:${url.searchParams.get("revisionId")}`);
      const upload = [...uploaded.values()].find(item => item.resource.hash === hash);
      if (upload === undefined || saved === undefined || !collectArtifactResourceRefs(saved).some(ref => ref.hash === hash)) { response.statusCode = 404; reply({ error: { code: "missing_resource", message: "Resource is outside the revision" } }); return; }
      resourceReads.push(`${url.searchParams.get("artifactId")}:${url.searchParams.get("revisionId")}`);
      response.setHeader("content-type", upload.resource.mediaType); response.end(upload.bytes); return;
    }
    const exportCreate = /^\/api\/projects\/([^/]+)\/artifacts\/([^/]+)\/revisions\/([^/]+)\/exports$/.exec(url.pathname);
    if (exportCreate && request.method === "POST") {
      const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
      const selected = parseNativeExportRequest(body, exportCreate[2] === "scene" ? "scene" : "poster");
      const confirm = "confirmIssues" in selected.options && selected.options.confirmIssues === true;
      const exportId = `exp-${exportJobs.size + 1}`;
      const job: NativeExportJob = {
        ...selected,
        schemaVersion: 1,
        exportId,
        projectId: exportCreate[1]!,
        artifactId: exportCreate[2]!,
        revisionId: exportCreate[3]!,
        status: selected.format === "pdf" && !confirm ? "failed" : "succeeded",
        ...(selected.format === "pdf" && !confirm
          ? { failure: { code: "needs_confirmation" as const, message: "Poster PDF contains rasterized shadow effects" } }
          : { result: { filename: `saved.${selected.format}`, mediaType: selected.format === "pdf" ? "application/pdf" : "image/png", sizeBytes: 16, contentHash: `sha256:${"e".repeat(64)}`, rendererVersion: "test@1" } }),
        sourceContentHash: `sha256:${"a".repeat(64)}`,
        resourceManifestHash: `sha256:${"b".repeat(64)}`,
        optionsHash: `sha256:${"c".repeat(64)}`,
        createdAt,
        updatedAt: createdAt,
      };
      exportJobs.set(exportId, job);
      reply(job);
      return;
    }
    const exportMatch = /^\/api\/projects\/[^/]+\/artifact-exports\/([^/]+)$/.exec(url.pathname);
    if (exportMatch && exportJobs.has(exportMatch[1]!)) {
      reply(exportJobs.get(exportMatch[1]!));
      return;
    }
    if (!url.pathname.endsWith("/artifact-mutations")) { reply({}); return; }
    try {
      expect(url.searchParams.get("boardId")).toBe("board");
      expect(JSON.parse(String(request.headers["x-canvas-artifact-capabilities"])).documentVersions).toMatchObject({ poster: [1], scene: [1] });
      const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const mutation = parseArtifactPlacementMutation(JSON.parse(Buffer.concat(chunks).toString())); writes.push(mutation);
      if (mutation.operation !== "save") throw new Error("Save expected");
      for (const resource of collectArtifactResourceRefs(mutation.document)) {
        const proof = mutation.resources.find(binding => binding.hash === resource.hash);
        expect(proof?.source.kind === "upload" || proof?.source.kind === "revision").toBe(true);
        if (proof?.source.kind === "upload") expect(uploaded.get(proof.source.uploadId)?.resource).toEqual(resource);
        if (proof?.source.kind === "revision") {
          const source = documents.get(`${proof.source.artifactId}:${proof.source.revisionId}`);
          expect(source === undefined ? [] : collectArtifactResourceRefs(source)).toContainEqual(resource);
        }
      }
      const placed = placements.find(item => item.id === mutation.target.placementId)!;
      expect([placed.artifactId, placed.artifactRevisionId, placed.elementRevision]).toEqual([mutation.target.artifactId, mutation.target.revisionId, mutation.target.elementRevision]);
      expect(heads.get(placed.artifactId)).toBe(mutation.expectedHeadRevisionId);
      expect(mutation.document.kind === "poster" || mutation.document.kind === "scene").toBe(true);
      const revisionId = `r${Number(placed.artifactRevisionId.slice(1)) + 1}`;
      if (mutation.keepPreviousPlacement) placements.push({ id: mutation.keepPreviousPlacement.placementId, artifactId: placed.artifactId, artifactRevisionId: placed.artifactRevisionId, elementRevision: 1, transform: { x: mutation.keepPreviousPlacement.x, y: mutation.keepPreviousPlacement.y }, width: mutation.keepPreviousPlacement.width, height: mutation.keepPreviousPlacement.height });
      placed.artifactRevisionId = revisionId; placed.elementRevision++; boardRevision++; heads.set(placed.artifactId, revisionId); documents.set(`${placed.artifactId}:${revisionId}`, mutation.document as NativeArtifactDocument);
      reply({ schemaVersion: 1, operation: "save", mutationId: mutation.mutationId, replayed: false, changed: true, transactionId: `tx-${boardRevision}`, boardRevision, placement: { ...placed, type: mutation.document.kind === "scene" ? "model3d" : "poster" }, revision: revision(placed.artifactId, revisionId) });
    } catch (error) { response.statusCode = 400; reply({ error: { code: "fixture_rejected", message: error instanceof Error ? error.message : String(error) } }); }
  }); } }], server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } }, ["virtual:native-host-test"]);
  const address = vite.httpServer!.address(); if (!address || typeof address === "string") throw new Error("Missing test port");
  const executablePath = process.env["BROWSER_EXECUTABLE_PATH"] || undefined;
  const browser = await chromium.launch({ headless: true, args: ["--enable-unsafe-swiftshader"], ...(executablePath ? { executablePath } : {}) }).catch(async (error: unknown) => { await vite.close(); throw error; });
  try {
    const unavailable = await browser.newPage({ viewport: { width: 1600, height: 1100 } });
    try {
      await unavailable.route("**/poster-editor/dist/snapshot-entry.js*", (route: import("playwright").Route) => route.fulfill({ status: 503, body: "Unavailable" }));
      await unavailable.goto(`http://127.0.0.1:${address.port}/test`, { waitUntil: "domcontentloaded" });
      const posterCard = unavailable.locator('[data-prototype="P"] .native-artifact-card');
      const retry = posterCard.getByRole("button", { name: "Retry preview", exact: true });
      await retry.waitFor({ timeout: 60000 });
      expect(await posterCard.innerText()).toContain("1 page · 0 layers · v1");
      expect(await retry.getAttribute("title")).toBeNull();
      await retry.press("Enter");
      await expect.poll(() => posterCard.getByRole("status").innerText()).toContain("Save changes before reloading");
      expect(await retry.evaluate((button: Element) => button === button.ownerDocument.activeElement)).toBe(true);
      expect(await posterCard.getByRole("button", { name: "Open Poster" }).isEnabled()).toBe(true);
      expect(await unavailable.getByTestId("poster-editor").count()).toBe(0);
      expect(writes).toHaveLength(0);
    } finally { await unavailable.close(); }
    const page = await browser.newPage({ viewport: { width: 1600, height: 1100 } }); const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${address.port}/test`, { waitUntil: "domcontentloaded" });
    const expectHostTheme = async (kind: "scene" | "poster", accent: string) => {
      const colors = await page.locator(`.native-artifact-host > .canvas-${kind}-editor`).evaluate((element: Element, property: string) => ({
        editor: getComputedStyle(element).getPropertyValue(property).trim(),
        shell: getComputedStyle(element.ownerDocument.documentElement).getPropertyValue("--ui-accent").trim(),
      }), accent);
      expect(colors.shell).not.toBe("");
      expect(colors.editor).toBe(colors.shell);
    };
    const expectCompactViewport = async (selector: string) => {
      const originalSize = page.viewportSize();
      const host = page.locator(".native-artifact-host");
      const viewport = host.locator(selector);
      const toolbar = host.locator(".native-artifact-host__toolbar");
      const close = toolbar.getByRole("button", { name: "关闭", exact: true });
      const navigation = host.getByRole("navigation", { name: "编辑器区域" });
      const centerIsReachable = (element: Element) => {
        const bounds = element.getBoundingClientRect();
        return element.contains(element.ownerDocument.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2));
      };
      for (const size of [{ width: 320, height: 568 }, { width: 568, height: 320 }]) {
        await page.setViewportSize(size);
        if (size.height === 320) {
          await navigation.getByRole("button", { name: "画布底部" }).click();
        } else {
          expect(await navigation.isVisible()).toBe(false);
          await toolbar.hover({ position: { x: 20, y: 20 } });
          await page.mouse.wheel(0, 1_000);
        }
        await expect.poll(() => viewport.evaluate((element: Element) => {
          const bounds = element.getBoundingClientRect();
          const dialog = element.closest('[role="dialog"]')!.getBoundingClientRect();
          return Math.min(bounds.bottom, dialog.bottom) - Math.max(bounds.top, dialog.top);
        })).toBeGreaterThan(80);
        if (selector === ".canvas-viewport" && size.width === 320) {
          await host.getByRole("button", { name: "收起素材面板" }).click();
        }
        await expect.poll(() => viewport.evaluate(centerIsReachable)).toBe(true);
        expect(await host.evaluate((element: Element) => element.scrollWidth - element.clientWidth)).toBe(0);
        if (size.height === 320) {
          const controls = navigation.getByRole("button", { name: "编辑工具" });
          expect(await controls.evaluate(centerIsReachable)).toBe(true);
          await controls.click();
          await expect.poll(() => host.locator(".toolbar").evaluate(centerIsReachable)).toBe(true);
          await navigation.getByRole("button", { name: "顶部操作" }).click();
        } else {
          await host.locator(".canvas-scene-editor, .canvas-poster-editor").focus();
          await close.focus();
        }
        await expect.poll(() => close.evaluate(centerIsReachable)).toBe(true);
      }
      await page.setViewportSize(originalSize);
      expect(await navigation.isVisible()).toBe(false);
    };
    const retryPreview = (id: string) => page.locator(`[data-prototype="${id}"]`).getByRole("button", { name: "Retry preview", exact: true });
    await retryPreview("A").waitFor({ timeout: 60000 });
    await retryPreview("B").waitFor();
    await page.screenshot({ path: resolve(actionOutput, "canvas-damaged-preview.png") });
    await retryPreview("A").click();
    await page.locator('[data-prototype="A"] .native-artifact-card__snapshot').waitFor({ timeout: 60000 });
    await page.locator('[data-prototype="B"] .native-artifact-card__snapshot').waitFor();
    expect(await page.locator('[data-prototype="A"]').getByRole("button", { name: "Open Scene" }).evaluate((button: Element) => button === button.ownerDocument.activeElement)).toBe(true);
    for (const id of ["A", "B"]) {
      const preview = page.locator(`[data-prototype="${id}"] .native-artifact-card__snapshot`);
      expect(await preview.evaluate(async (image: HTMLImageElement) => { await image.decode(); return image.naturalWidth; })).toBeGreaterThan(1);
      expect(await retryPreview(id).count()).toBe(0);
    }
    expect(await page.getByTestId("scene-editor").count()).toBe(0);
    const saveBadge = page.locator(".sync-badge");
    await expect.poll(() => saveBadge.innerText()).toBe("Canvas saved");
    const r1Preview = await page.locator('[data-prototype="B"] .native-artifact-card__snapshot').getAttribute("src");
    expect(await page.locator('[data-prototype="A"] .native-artifact-card__snapshot').getAttribute("src")).toBe(r1Preview);
    await page.locator('[data-prototype="A"]').getByRole("button", { name: "Open Scene" }).click();
    await page.getByTestId("scene-editor").waitFor({ timeout: 60000 });
    await expectHostTheme("scene", "--accent");
    await expectCompactViewport(".viewport-wrapper");
    expect(await page.locator('[data-testid="scene-editor"]').count()).toBe(1);
    expect(await page.getByRole("button", { name: "保存版本", exact: true }).count()).toBe(1);
    expect(await page.locator(".canvas-scene-editor .save-button").count()).toBe(0);
    await page.getByLabel("导入模型文件", { exact: true }).setInputFiles({ name: "triangle.glb", mimeType: "model/gltf-binary", buffer: Buffer.from(triangleFixture().bytes) });
    await page.getByRole("button", { name: "选择 Triangle", exact: true }).waitFor();
    const nodeId = Object.entries(document.content.scene.nodes).find(([, node]) => node.kind === "primitive")![0];
    const originalName = document.content.scene.nodes[nodeId]!.name;
    await page.getByRole("button", { name: `选择 ${originalName}`, exact: true }).click();
    const name = page.getByLabel("对象名称", { exact: true });
    await name.fill("Native host saved name"); await page.getByRole("button", { name: "聚焦选中 F" }).click();
    await page.getByRole("button", { name: "导出当前内容", exact: true }).click();
    const sceneDownload = page.waitForEvent("download");
    await page.getByRole("button", { name: "原生 ZIP · 完整场景", exact: true }).click();
    const scenePath = resolve(actionOutput, "current.scene.zip"); await (await sceneDownload).saveAs(scenePath);
    const exportedScene = await importNative(readFileSync(scenePath));
    expect(exportedScene.document.scene.nodes[nodeId]?.name).toBe("Native host saved name");
    expect(exportedScene.assets.size).toBe(1); expect(writes).toHaveLength(0);
    expect(document.content.scene.nodes[nodeId]?.name).toBe(originalName);
    await page.screenshot({ path: resolve(actionOutput, "01-scene-draft.png") });
    await expect.poll(() => saveBadge.innerText()).toContain("Editor unsaved");
    expect(await saveBadge.innerText()).toContain("Canvas saved");
    for (const [status, label] of [["error", "Canvas save failed"], ["offline", "Canvas offline"], ["saving", "Saving canvas…"], ["local", "Canvas unsaved"]] as const) {
      await page.evaluate((status: string) => (window as unknown as { dispatch(action: unknown): void }).dispatch({ type: "setSyncStatus", status }), status);
      await expect.poll(() => saveBadge.innerText()).toContain(label);
      expect(await saveBadge.innerText()).toContain("Editor unsaved");
      expect(await saveBadge.getAttribute("class")).toContain(status);
      if (status === "offline") await page.screenshot({ path: resolve(actionOutput, "05-offline-with-draft.png") });
    }
    await page.evaluate("window.dispatch({type:'setSyncStatus',status:'saved'})");
    await page.getByRole("button", { name: "导出已保存版本", exact: true }).click();
    await page.locator('[data-export-revision="r1"]').waitFor();
    expect(await page.getByText("当前有未保存编辑；此次仅导出上述已保存版本。", { exact: false }).count()).toBe(1);
    await page.getByRole("button", { name: "导出已保存版本", exact: true }).click();
    await page.getByRole("button", { name: "保存并保留旧版", exact: true }).click();
    await expect.poll(() => placements[0]?.artifactRevisionId).toBe("r2");
    await page.waitForFunction("window.currentState.prototypes[0].artifactRevisionId==='r2'");
    await page.getByRole("button", { name: "导出已保存版本", exact: true }).click();
    await page.locator('[data-export-revision="r2"]').waitFor();
    await page.getByRole("button", { name: "导出已保存版本", exact: true }).click();
    expect(placements[1]?.artifactRevisionId).toBe("r1"); expect(placements.at(-1)?.artifactRevisionId).toBe("r1");
    await expect.poll(() => saveBadge.innerText()).toBe("Canvas saved");
    await name.fill("Recovered local edit"); await page.getByRole("button", { name: "聚焦选中 F" }).click();
    await page.getByRole("button", { name: "关闭", exact: true }).click();
    await page.locator('[data-prototype="A"] .native-artifact-card__snapshot[data-revision-id="r2"]').waitFor();
    await page.evaluate("window.nativeDirtyCallbacks[0](true); new Promise(requestAnimationFrame)");
    await expect.poll(() => saveBadge.innerText()).toBe("Canvas saved");
    expect(await page.locator('[data-prototype="B"] .native-artifact-card__snapshot').getAttribute("src")).toBe(r1Preview);
    await page.locator('[data-prototype="A"]').getByRole("button", { name: "Open Scene" }).click();
    await page.getByTestId("scene-editor").waitFor({ timeout: 60000 });
    await page.getByRole("button", { name: "选择 Recovered local edit", exact: true }).click();
    expect(await name.inputValue()).toBe("Recovered local edit");
    await expect.poll(() => saveBadge.innerText()).toContain("Editor unsaved");
    expect(await page.evaluate("window.nativeDirtyCallbacks.length")).toBe(2);
    await page.evaluate("window.nativeDirtyCallbacks[0](false); new Promise(requestAnimationFrame)");
    expect(await saveBadge.innerText()).toContain("Editor unsaved");
    await page.locator(".canvas-scene-editor").focus(); await page.keyboard.press("Control+z"); expect(await name.inputValue()).toBe("Native host saved name");
    expect(await page.evaluate("window.currentState.past.length")).toBe(0);
    await page.getByRole("button", { name: "关闭", exact: true }).click();
    expect(await page.evaluate("window.currentState.viewport")).toEqual({ x: 90, y: 100, zoom: .9 });
    await page.locator('[data-prototype="B"]').getByRole("button", { name: "Open Scene" }).click(); await page.getByTestId("scene-editor").waitFor({ timeout: 60000 });
    expect(await page.getByRole("button", { name: "保存版本", exact: true }).count()).toBe(0);
    await page.evaluate("window.nativeDirtyCallbacks[1](true); new Promise(requestAnimationFrame)");
    await expect.poll(() => saveBadge.innerText()).toBe("Canvas saved");
    expect(await page.getByRole("button", { name: "保存并生成候选", exact: true }).isDisabled()).toBe(true);
    await page.getByRole("button", { name: `选择 ${originalName}`, exact: true }).click(); expect(await name.isDisabled()).toBe(true);
    await page.getByRole("button", { name: "关闭", exact: true }).click();
    await page.locator('[data-prototype="P"]').getByRole("button", { name: "Open Poster" }).click(); await page.getByTestId("poster-editor").waitFor({ timeout: 60000 });
    await expectHostTheme("poster", "--ud-accent");
    await expectCompactViewport(".canvas-viewport");
    expect(await page.getByRole("button", { name: "保存版本", exact: true }).count()).toBe(1);
    expect(await page.getByRole("button", { name: "导出当前内容", exact: true }).count()).toBe(1);
    await page.getByLabel("页面名称", { exact: true }).fill("Host poster page"); await page.locator(".canvas-poster-editor").focus();
    await page.getByLabel("导出格式", { exact: true }).selectOption("poster");
    const writesBeforeExport = writes.length, posterDownload = page.waitForEvent("download");
    await page.getByRole("button", { name: "导出当前内容", exact: true }).click();
    const posterPath = resolve(actionOutput, "current.poster"); await (await posterDownload).saveAs(posterPath);
    const exportedPoster = await importNativePoster(readFileSync(posterPath));
    expect(exportedPoster.scene.pages["page-1"]?.name).toBe("Host poster page");
    expect(poster.content.scene.pages["page-1"]?.name).not.toBe("Host poster page");
    expect(writes).toHaveLength(writesBeforeExport);
    await expect.poll(() => page.getByRole("button", { name: "导出当前内容", exact: true }).isEnabled()).toBe(true);
    await expect.poll(() => saveBadge.innerText()).toContain("Editor unsaved");
    await page.screenshot({ path: resolve(actionOutput, "02-poster-draft.png") });
    await page.setViewportSize({ width: 768, height: 1024 });
    const badgeBounds = await saveBadge.boundingBox(), navBounds = await page.getByRole("navigation", { name: "Workspace navigation", exact: true }).boundingBox();
    expect(badgeBounds).not.toBeNull(); expect(navBounds).not.toBeNull();
    expect(badgeBounds!.x + badgeBounds!.width).toBeLessThanOrEqual(navBounds!.x);
    await page.screenshot({ path: resolve(actionOutput, "06-draft-768px.png") });
    await page.setViewportSize({ width: 1600, height: 1100 });
    await page.locator(".canvas-poster-editor").focus(); await page.keyboard.press("Control+s");
    await expect.poll(() => placements[2]?.artifactRevisionId).toBe("r2");
    await expect.poll(() => page.getByTestId("poster-editor").getAttribute("data-dirty")).toBe("false");
    await expect.poll(() => page.locator(".native-artifact-host__toolbar > div > span").textContent()).toContain("已保存版本");
    await expect.poll(() => saveBadge.innerText()).toBe("Canvas saved");
    await page.screenshot({ path: resolve(actionOutput, "03-poster-saved.png") });
    await page.setViewportSize({ width: 540, height: 850 });
    for (const label of ["保存版本", "导出已保存版本", "导出当前内容"]) {
      const bounds = await page.getByRole("button", { name: label, exact: true }).boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.x).toBeGreaterThanOrEqual(0); expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(540);
      expect(bounds!.y).toBeGreaterThanOrEqual(0); expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(850);
    }
    await page.screenshot({ path: resolve(actionOutput, "04-poster-compact.png") });
    await page.setViewportSize({ width: 1600, height: 1100 });
    const output = resolve(root, "../../output/native-host"); mkdirSync(output, { recursive: true }); await page.screenshot({ path: resolve(output, "poster-host.png") });
    await page.getByRole("button", { name: "关闭", exact: true }).click();
    await page.evaluate(async () => {
      const store = (window as unknown as { nativeStore: import("./native-artifact-drafts").NativeDraftStore }).nativeStore;
      await (await store.open({ actorId: "owner", projectId: "project", boardId: "board", placementId: "A", artifactId: "scene" })).clear(1);
    });
    await page.locator('[data-prototype="A"]').getByRole("button", { name: "Open Scene" }).click();
    await page.getByTestId("scene-editor").waitFor();
    await expect.poll(() => resourceReads).toContain("scene:r2");
    await page.getByRole("button", { name: "选择 Triangle", exact: true }).waitFor();
    await page.getByRole("button", { name: "关闭", exact: true }).click();
    await page.locator('[data-prototype="P"] .native-artifact-card__snapshot[data-revision-id="r2"]').waitFor();
    const previews = await page.locator(".native-artifact-card__snapshot").evaluateAll(async (images: HTMLImageElement[]) => Promise.all(images.map(async image => ({ revision: image.dataset.revisionId, bytes: [...new Uint8Array(await (await fetch(image.src)).arrayBuffer()).slice(0, 8)] }))));
    expect(previews).toHaveLength(4); expect(previews.every((preview: { bytes: number[] }) => preview.bytes.join(",") === "137,80,78,71,13,10,26,10")).toBe(true);
    await page.screenshot({ path: resolve(output, "canvas-native-versions.png") });
    const readsBeforeCachedReopen = resourceReads.length;
    await page.route("**/artifact-resources/**", (route: { abort(): Promise<void> }) => route.abort());
    await page.evaluate("window.remount()");
    await page.evaluate("window.nativeDirtyCallbacks.forEach(report=>report(true)); new Promise(requestAnimationFrame)");
    await expect.poll(() => saveBadge.innerText()).toBe("Canvas saved");
    for (const id of ["A", "B", "P"]) await page.locator(`[data-prototype="${id}"] .native-artifact-card__snapshot`).waitFor();
    expect(await page.evaluate("window.currentState.prototypes.length")).toBe(4);
    const cachedR1 = await page.locator('[data-prototype="B"] .native-artifact-card__snapshot').getAttribute("src");
    // React Flow culls the offscreen old placement after remount. Reveal it explicitly.
    await page.evaluate((id: string) => (window as unknown as { dispatch(action: unknown): void }).dispatch({ type: "focusPrototype", prototypeId: id }), placements.at(-1)!.id);
    const oldImage = page.locator(`[data-prototype="${placements.at(-1)!.id}"] .native-artifact-card__snapshot`);
    await oldImage.waitFor(); expect(await oldImage.getAttribute("src")).toBe(cachedR1);
    expect(resourceReads).toHaveLength(readsBeforeCachedReopen);
    const fencing = await page.evaluate(async () => {
      const store = (window as unknown as { nativeStore: import("./native-artifact-drafts").NativeDraftStore }).nativeStore;
      const scope = { actorId: "test-actor", projectId: "project", boardId: "board", placementId: "fence", artifactId: "scene" };
      const first = await store.open(scope), second = await store.open(scope);
      const record = { kind: "scene" as const, baseRevisionId: "r1", editSequence: 1, updatedAt: "now", draft: { format: "canvas-scene-editor-draft/1" as const, placementId: "fence", baseRevisionId: "r1", editSequence: 1, bytesBase64: "UEsDBA==" } };
      await second.write(2, record); let staleRejected = false; try { await first.clear(9); } catch { staleRejected = true; }
      await second.clear(1);
      const retained = await store.open(scope), isolated = (await store.open({ ...scope, actorId: "another" })).draft === undefined;
      await new Promise<void>((resolve, reject) => {
        const deletion = indexedDB.deleteDatabase("canvas-native-editor-recovery");
        deletion.onsuccess = () => resolve();
        deletion.onerror = () => reject(deletion.error);
        deletion.onblocked = () => reject(new Error("Draft connection blocked deletion"));
      });
      const reopened = await store.open(scope);
      await reopened.write(1, record);
      const expired = await retained.clear(10).then(() => false, () => true);
      return { staleRejected, retained: retained.draft?.draft.bytesBase64, isolated, expired, empty: reopened.draft === undefined, restored: (await store.open(scope)).draft?.draft.bytesBase64 };
    });
    expect(fencing).toEqual({ staleRejected: true, retained: "UEsDBA==", isolated: true, expired: true, empty: true, restored: "UEsDBA==" });
    expect(errors).toEqual([]); expect(writes).toHaveLength(2); expect(uploaded.size).toBe(1);
    await page.unroute("**/artifact-resources/**");
    await page.evaluate("window.dispatch({type:'focusPrototype',prototypeId:'P'})");
    await page.locator('[data-prototype="P"]').getByRole("button", { name: "Open Poster" }).click();
    await page.getByTestId("poster-editor").waitFor();
    await page.getByLabel("页面名称", { exact: true }).fill("Page saved before AI");
    await page.getByLabel("AI 编辑范围", { exact: true }).selectOption("page");
    await page.getByLabel("AI 编辑要求", { exact: true }).fill("Change the page background");
    await page.evaluate("window.missingNativeAcknowledgement=true");
    await page.getByRole("button", { name: "保存并生成候选", exact: true }).click();
    await page.getByRole("alert").filter({ hasText: "尚未确认原请求已保留" }).waitFor();
    expect(await page.locator(".native-artifact-host").isVisible()).toBe(true);
    expect(await page.getByLabel("AI 编辑要求", { exact: true }).inputValue()).toBe("Change the page background");
    expect(await page.getByLabel("AI 编辑范围", { exact: true }).inputValue()).toBe("page");
    await page.getByRole("button", { name: "保存并生成候选", exact: true }).click();
    await page.waitForFunction("window.nativeEditRequest?.artifactId==='poster'");
    expect(await page.evaluate("window.nativeEditRequest")).toMatchObject({ artifactId: "poster", placementId: "P", revisionId: "r3", scope: "page", pageId: "page-1", objectIds: [], goal: "Change the page background" });
    await page.locator(".native-artifact-host").waitFor({ state: "detached" });
    expect(await page.evaluate("window.nativeStore.open({actorId:'owner',projectId:'project',boardId:'board',placementId:'P',artifactId:'poster'}).then(lease=>lease.draft===undefined)")).toBe(true);
    expect(documents.get("poster:r3")?.kind).toBe("poster");
    await page.evaluate("window.dispatch({type:'focusPrototype',prototypeId:'A'})");
    await page.locator('[data-prototype="A"]').getByRole("button", { name: "Open Scene" }).click();
    await page.getByTestId("scene-editor").waitFor();
    await page.getByRole("button", { name: "选择 Native host saved name", exact: true }).click();
    expect(await page.getByLabel("AI 编辑范围", { exact: true }).inputValue()).toBe("selection");
    await name.fill("Scene saved before AI");
    await page.getByLabel("AI 编辑要求", { exact: true }).fill("Move this selected object");
    await page.route("**/artifact-mutations?*", (route: { abort(code: string): Promise<void> }) => route.abort("failed"), { times: 1 });
    await page.getByRole("button", { name: "保存并生成候选", exact: true }).click();
    await page.getByRole("alert").filter({ hasText: "未能确认保存完成，本次未发送 AI 请求" }).waitFor();
    expect(await page.evaluate("window.nativeEditRequest?.artifactId")).toBe("poster");
    expect(await name.inputValue()).toBe("Scene saved before AI");
    expect(writes).toHaveLength(3);
    await page.screenshot({ path: resolve(output, "scene-ai-save-unconfirmed.png") });
    await page.evaluate("window.failNativeEdit=true");
    await page.getByRole("button", { name: "保存并生成候选", exact: true }).click();
    await page.getByRole("alert").filter({ hasText: "Task retention failed" }).waitFor();
    expect(await page.getByRole("alert").innerText()).toContain("提交前的编辑已保存，本机恢复点仍保留。尚未确认 AI 请求已保留");
    expect(await page.getByLabel("AI 编辑要求", { exact: true }).inputValue()).toBe("Move this selected object");
    await page.screenshot({ path: resolve(output, "scene-ai-task-unconfirmed.png") });
    await page.setViewportSize({ width: 540, height: 900 });
    expect(await page.getByRole("alert").evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.screenshot({ path: resolve(output, "scene-ai-task-unconfirmed-compact.png") });
    await page.setViewportSize({ width: 1600, height: 1100 });
    expect(await page.evaluate(() => new Promise(resolve => {
      const request = indexedDB.open("canvas-native-editor-recovery", 1);
      request.onsuccess = () => {
        const database = request.result, read = database.transaction("drafts", "readonly").objectStore("drafts").get(JSON.stringify(["owner", "project", "board", "A", "scene"]));
        read.onsuccess = () => { resolve(read.result?.draft?.baseRevisionId); database.close(); };
      };
    }))).toBe("r3");
    await page.getByRole("button", { name: "保存并生成候选", exact: true }).click();
    await page.waitForFunction("window.nativeEditRequest?.artifactId==='scene'");
    expect(await page.evaluate("window.nativeEditRequest")).toEqual({ artifactId: "scene", placementId: "A", revisionId: "r3", scope: "selection", objectIds: [nodeId], goal: "Move this selected object" });
    expect(placements[1]?.artifactRevisionId).toBe("r1");
    await page.locator(".native-artifact-host").waitFor({ state: "detached" });
    expect(await page.evaluate("window.nativeStore.open({actorId:'owner',projectId:'project',boardId:'board',placementId:'A',artifactId:'scene'}).then(lease=>lease.draft===undefined)")).toBe(true);

    // Pressing Enter on a selected native card opens NativeArtifactHost, and Scene -> Poster threads saved viewId.
    await page.evaluate("window.dispatch({type:'selectPrototype',prototypeId:'A'})");
    await page.locator(".infinite-canvas").focus();
    await page.keyboard.press("Enter");
    await page.getByTestId("scene-editor").waitFor();
    await page.getByLabel("海报场景视角", { exact: true }).selectOption("aerial");
    await page.getByRole("button", { name: "从已保存版本创建海报", exact: true }).click();
    await page.getByTestId("poster-editor").waitFor();
    expect(await page.evaluate("window.lastSceneToPosterSource")).toEqual({ artifactId: "scene", revisionId: "r3", viewId: "aerial" });
    await page.getByRole("button", { name: "关闭", exact: true }).click();
    await page.locator(".native-artifact-host").waitFor({ state: "detached" });

    // Read-only Web viewers can open 导出已保存版本 inside NativeArtifactHost, and Escape still closes the export panel then the host after transient export buttons unmount!
    await page.evaluate("window.setReadOnlyAccess(true)");
    await page.evaluate("window.dispatch({type:'focusPrototype',prototypeId:'P'})");
    await page.locator('[data-prototype="P"]').getByRole("button", { name: "Open Poster" }).click();
    await page.getByTestId("poster-editor").waitFor();
    expect(await page.getByRole("button", { name: "保存版本", exact: true }).count()).toBe(0);
    await page.getByRole("button", { name: "导出已保存版本", exact: true }).click();
    await page.locator('[data-export-revision="r3"]').waitFor();
    await page.getByLabel("服务端导出格式", { exact: true }).selectOption("pdf");
    await page.getByRole("button", { name: "导出此已保存版本", exact: true }).click();
    const confirmRasterButton = page.getByRole("button", { name: "确认栅格化效果并重新导出", exact: true });
    await confirmRasterButton.waitFor();
    await confirmRasterButton.click();
    await page.getByRole("link", { name: "下载 saved.pdf", exact: true }).waitFor();
    expect(await confirmRasterButton.count()).toBe(0);
    // First Escape closes NativeArtifactExportPanel while keeping NativeArtifactHost open
    await page.keyboard.press("Escape");
    await expect.poll(() => page.locator('[aria-label="固定版本服务端导出"]').count()).toBe(0);
    expect(await page.locator(".native-artifact-host").count()).toBe(1);
    // Second Escape closes NativeArtifactHost cleanly even if focus was dropped to document.body
    await page.evaluate("document.activeElement instanceof HTMLElement && document.activeElement.blur()");
    await page.keyboard.press("Escape");
    await page.locator(".native-artifact-host").waitFor({ state: "detached" });

    expect(writes).toHaveLength(4); expect(errors).toEqual([]);
  } finally { await browser.close(); await vite.close(); }
}, 180000);
