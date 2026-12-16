import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { createIsolatedBrowserViteCache, startWarmBrowserViteServer } from "../test/browser-vite-harness";
import { createDeskDocument, isComponentSource, migrateToSpace } from "@societas/scene-core";
import { initialPosterScene } from "@societas/poster-core";
import { parseNativeUserReviewRequest, validateEditableArtifactDocument, type NativeArtifactDocument, type NativeUserReview, type NativeUserReviewResult } from "@societas/editable-artifact-contracts";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");
it("reviews saved native revisions, fences editor input, retries lost replies and leaves new versions unreviewed", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url)), now = "2026-11-04T00:00:00.000Z";
  const sceneContent = migrateToSpace(createDeskDocument());
  const componentId = randomUUID();
  const componentSource = Object.entries(sceneContent.scene.nodes).find(([, node]) => isComponentSource(node))?.[0];
  if (componentSource === undefined) throw new Error("Review fixture requires a valid component source.");
  sceneContent.scene.components[componentId] = { name: "Review component", nodeIds: [componentSource] };
  const scene: NativeArtifactDocument = { schemaVersion: 1, kind: "scene", prototypeId: "scene", name: "Review scene", createdAt: now, updatedAt: now, content: sceneContent };
  const poster: NativeArtifactDocument = { schemaVersion: 1, kind: "poster", prototypeId: "poster", name: "Review poster", createdAt: now, updatedAt: now, content: { format: "canvas-poster/1", scene: initialPosterScene(), resources: {} } };
  // Reject invalid fixture documents before they become an opaque editor timeout.
  validateEditableArtifactDocument(scene);
  validateEditableArtifactDocument(poster);
  const reviews = new Map<string, NativeUserReview>(), receipts = new Map<string, NativeUserReviewResult>();
  const requests: string[] = [], errors: string[] = [];
  let blockReply: Promise<void> | undefined, unblock: (() => void) | undefined;
  let releaseStaleRead: (() => void) | undefined;
  const code = `import React,{useState}from'react';import{createRoot}from'react-dom/client';import{NativeArtifactHost}from'/src/client/NativeArtifactHost.tsx';import{createNativeArtifactHttpPort}from'/src/client/native-artifact-api.ts';import{createBrowserNativeDraftStore}from'/src/client/native-artifact-drafts.ts';import'/src/client/styles.css';
    const port=createNativeArtifactHttpPort('project','board'),store=createBrowserNativeDraftStore(),documents={scene:${JSON.stringify(scene)},poster:${JSON.stringify(poster)}};
    function Test(){const[state,setState]=useState({kind:'scene',document:documents.scene,revisionId:'r1',elementRevision:1});window.selectKind=kind=>setState({kind,document:documents[kind],revisionId:'r1',elementRevision:1});window.current=state;
      return React.createElement(NativeArtifactHost,{sessionKey:state.kind,scope:{actorId:'owner',projectId:'project',boardId:'board',placementId:state.kind,artifactId:state.kind},document:state.document,target:{placementId:state.kind,artifactId:state.kind,revisionId:state.revisionId,elementRevision:state.elementRevision},expectedHeadRevisionId:state.revisionId,port,store,onClose:()=>{},onSaved:receipt=>setState(previous=>({...previous,document:receipt.revision.document,revisionId:receipt.revision.revisionId,elementRevision:receipt.placement.elementRevision}))});}createRoot(document.getElementById('root')).render(React.createElement(Test));`;
  const cacheRoot = resolve(root, "node_modules/.cache/native-user-review");
  const { cacheDir, cleanup } = createIsolatedBrowserViteCache(cacheRoot);
  const output = resolve(root, "../../output/native-user-review/browser"); mkdirSync(output, { recursive: true });
  const vite = await startWarmBrowserViteServer({ root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
    plugins: [{ name: "review-test", resolveId(id) { if (id === "virtual:review-test") return "\0review-test"; }, load(id) { if (id === "\0review-test") return code; }, configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        const url = new URL(request.url ?? "/", "http://test");
        if (url.pathname === "/test") { response.setHeader("content-type", "text/html"); response.end(await server.transformIndexHtml("/test", '<!doctype html><html lang="zh"><head><link rel="icon" href="data:,"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/@id/virtual:review-test"></script></body></html>')); return; }
        if (!url.pathname.startsWith("/api/")) return next();
        response.setHeader("content-type", "application/json"); const reply = (body: unknown) => response.end(JSON.stringify(body));
        if (request.method === "GET" && url.pathname.endsWith("native-user-reviews")) {
          const artifactId = url.searchParams.get("artifactId")!, revisionId = url.searchParams.get("revisionId")!;
          reply({ schemaVersion: 1, artifactId, revisionId, sourceContentHash: "a".repeat(64), latest: reviews.get(`${artifactId}:${revisionId}`) ?? null }); return;
        }
        const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const raw = JSON.parse(Buffer.concat(chunks).toString());
        if (url.pathname.endsWith("native-user-reviews")) {
          const input = parseNativeUserReviewRequest(raw), key = `${input.artifactId}:${input.revisionId}`; requests.push(input.mutationId);
          let result = receipts.get(input.mutationId);
          if (result) result = { ...result, replayed: true };
          else {
            if ((reviews.get(key)?.reviewId ?? null) !== input.expectedReviewId) { response.statusCode = 409; reply({ rejection: { code: "native_review_conflict", message: "Another window changed your decision" } }); return; }
            const review: NativeUserReview = { schemaVersion: 1, reviewId: randomUUID(), projectId: "project", artifactId: input.artifactId, revisionId: input.revisionId, sourceContentHash: input.sourceContentHash,
              kind: input.artifactId as "poster" | "scene", actorId: "owner", actorDisplayName: "Owner", previousReviewId: input.expectedReviewId, decision: input.decision, note: input.note, createdAt: now };
            result = { schemaVersion: 1, review, replayed: false }; reviews.set(key, review); receipts.set(input.mutationId, result);
          }
          if (blockReply) await blockReply;
          reply(result); return;
        }
        if (url.pathname.endsWith("artifact-mutations")) {
          const revisionId = `r${Number(raw.target.revisionId.slice(1)) + 1}`;
          reply({ schemaVersion: 1, operation: "save", mutationId: raw.mutationId, changed: true, replayed: false, transactionId: randomUUID(), boardRevision: 2,
            placement: { type: raw.document.kind === "scene" ? "model3d" : "poster", id: raw.target.placementId, artifactId: raw.target.artifactId, artifactRevisionId: revisionId, elementRevision: raw.target.elementRevision + 1 },
            revision: { projectId: "project", artifactId: raw.target.artifactId, revisionId, revisionNumber: 2, status: "kept", createdBy: "owner", createdAt: now, contentHash: "a".repeat(64), document: raw.document } }); return;
        }
        response.statusCode = 404; reply({});
      });
    } }], server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } }, ["virtual:review-test"]);
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    const address = vite.httpServer!.address(); if (!address || typeof address === "string") throw new Error("Missing port");
    browser = await chromium.launch({ headless: true, args: ["--use-angle=swiftshader-webgl", "--enable-unsafe-swiftshader"] });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }); page.on("pageerror", (error: Error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${address.port}/test`); await page.getByTestId("scene-editor").waitFor({ timeout: 60000 });
    const panel = page.locator(".native-user-review"), ready = panel.getByRole("button", { name: "标记可用", exact: true });
    await panel.locator("summary").click(); await expect.poll(() => ready.isEnabled()).toBe(true);
    // Scene v10 forms can retain unapplied edits after blur without making the
    // document dirty. Review must respect that pending-input boundary as well.
    await page.getByLabel("组件定义", { exact: true }).selectOption(componentId);
    const componentName = page.getByLabel("组件定义名称", { exact: true });
    await componentName.fill("Unapplied component name"); await panel.locator("summary").focus();
    await ready.click(); await panel.getByRole("alert").waitFor();
    expect(await panel.getByRole("alert").innerText()).toContain("请先完成当前编辑并保存");
    expect(requests).toEqual([]); expect(reviews.size).toBe(0);
    expect(await componentName.inputValue()).toBe("Unapplied component name");
    await page.getByRole("button", { name: "重置定义修改", exact: true }).click();
    expect(await componentName.inputValue()).toBe("Review component");
    await ready.click(); await expect.poll(() => reviews.get("scene:r1")?.decision).toBe("ready");
    await expect.poll(() => panel.locator("summary").innerText()).toContain("可用");
    expect(await panel.getByRole("button", { name: "需要修改", exact: true }).isDisabled()).toBe(true);
    await panel.getByLabel("验收备注", { exact: true }).fill("Move the entrance");
    await page.route("**/native-user-reviews", async (route: { fetch(): Promise<unknown>; abort(): Promise<void> }) => { await route.fetch(); await route.abort(); }, { times: 1 });
    await panel.getByRole("button", { name: "需要修改", exact: true }).click(); await panel.getByRole("alert").waitFor();
    expect(await panel.locator("summary").innerText()).toContain("尚未确认");
    expect(await panel.getByRole("status").innerText()).toContain("上次读取：可用");
    expect(await panel.getByLabel("验收备注", { exact: true }).inputValue()).toBe("Move the entrance");
    await panel.getByRole("button", { name: "需要修改", exact: true }).click();
    await expect.poll(() => panel.locator("summary").innerText()).toContain("需要修改");
    expect(requests[1]).toBe(requests[2]); expect(receipts.size).toBe(2);
    reviews.set("scene:r1", { ...reviews.get("scene:r1")!, reviewId: randomUUID(), decision: "ready", note: "Changed in another window" });
    await panel.getByRole("button", { name: "撤回我的验收", exact: true }).click(); await panel.getByRole("alert").waitFor();
    expect(await panel.locator("summary").innerText()).toContain("尚未确认");
    expect(await panel.getByRole("status").innerText()).toContain("上次读取：需要修改");
    await panel.getByRole("button", { name: "重新读取验收", exact: true }).click();
    await expect.poll(() => panel.locator("summary").innerText()).toContain("可用");
    expect(await panel.getByRole("status").innerText()).toContain("Changed in another window");
    expect(await panel.getByRole("status").innerText()).not.toContain("上次读取：");
    const node = Object.values(scene.content.scene.nodes).find(value => value.kind === "primitive")!;
    await page.getByRole("button", { name: `选择 ${node.name}`, exact: true }).click();
    const name = page.getByLabel("对象名称", { exact: true }); await name.fill("New saved entrance"); await panel.locator("summary").focus();
    await expect.poll(() => ready.isDisabled()).toBe(true);
    await page.locator(".native-artifact-host__toolbar").getByRole("button", { name: "保存版本", exact: true }).click();
    await page.waitForFunction("window.current.revisionId==='r2'"); await expect.poll(() => panel.locator("summary").innerText()).toContain("待验收");
    expect(reviews.get("scene:r1")?.decision).toBe("ready"); expect(reviews.has("scene:r2")).toBe(false);
    await panel.locator("summary").click();
    blockReply = new Promise(resolve => { unblock = resolve; }); await ready.click();
    await expect.poll(() => reviews.get("scene:r2")?.decision).toBe("ready"); await expect.poll(() => name.isDisabled()).toBe(true);
    expect(await componentName.isDisabled()).toBe(true);
    unblock!(); blockReply = undefined; await expect.poll(() => ready.isEnabled()).toBe(true);
    await panel.getByRole("button", { name: "撤回我的验收", exact: true }).click(); await expect.poll(() => panel.locator("summary").innerText()).toContain("已撤回");
    await page.screenshot({ path: resolve(output, "scene-reviewed.png") });
    let readStarted!: () => void, readFinished!: () => void;
    const started = new Promise<void>(resolve => { readStarted = resolve; }), finished = new Promise<void>(resolve => { readFinished = resolve; });
    const heldRead = new Promise<void>(resolve => { releaseStaleRead = resolve; });
    await page.route("**/native-user-reviews?*", async (route: { fetch(): Promise<unknown>; fulfill(options: { response: unknown }): Promise<void> }) => {
      const response = await route.fetch(); readStarted(); await heldRead; await route.fulfill({ response }); readFinished();
    }, { times: 1 });
    await panel.getByRole("button", { name: "重新读取验收", exact: true }).click(); await started;
    await page.evaluate("window.selectKind('poster')"); await page.getByTestId("poster-editor").waitFor({ timeout: 60000 });
    await panel.locator("summary").click(); await expect.poll(() => ready.isEnabled()).toBe(true); await ready.click();
    await expect.poll(() => reviews.get("poster:r1")?.decision).toBe("ready");
    await expect.poll(() => panel.locator("summary").innerText()).toContain("可用");
    releaseStaleRead!(); await finished;
    await page.evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
    expect(await panel.locator("summary").innerText()).toContain("可用");
    expect(await panel.locator("summary").innerText()).not.toContain("已撤回");
    await page.setViewportSize({ width: 540, height: 900 });
    expect(await panel.evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.screenshot({ path: resolve(output, "poster-review-narrow.png") });
    expect(errors).toEqual([]);
    writeFileSync(resolve(output, "result.json"), JSON.stringify({ passed: true, scope: "Actual native editors with controlled HTTP review/save fixtures; server permissions and durability require separate integration coverage", exactRetry: true, uncertainStateVisible: true, staleReadIgnored: true, newRevisionUnreviewed: true, pendingInputFenced: true, sceneContentVersion: 10, unappliedComponentFormRejected: true, errors }, null, 2));
  } catch (error) {
    const page = browser?.contexts()[0]?.pages()[0];
    if (page) { await page.screenshot({ path: resolve(output, "failure.png") }); writeFileSync(resolve(output, "failure.html"), await page.content()); }
    writeFileSync(resolve(output, "failure-state.json"), JSON.stringify({ requests, reviews: [...reviews], errors }, null, 2));
    throw error;
  } finally { unblock?.(); releaseStaleRead?.(); await browser?.close(); await vite.close(); cleanup(); }
}, 180_000);
