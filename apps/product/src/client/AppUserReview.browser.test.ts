import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { expect, it, onTestFinished } from "vitest";
import { parseAppUserReviewRequest, type AppUserReview, type AppUserReviewResult } from "@societas/editable-artifact-contracts";
import { placementContentHash } from "../../../../packages/persistence-postgres/src/placement-mutation-facade.js";
import type { HtmlPrototypeDocument } from "@societas/prototype-artifacts";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");
type BrowserResponse = { url(): string; request(): { method(): string } };

it("keeps App decisions with the selected saved version and actor through late reads, writes and exact retry", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url)), now = "2026-11-05T00:00:00.000Z";
  const documents: HtmlPrototypeDocument[] = [1, 2].map(version => ({ schemaVersion: 1, kind: "html", prototypeId: "app", name: `Saved App ${version}`, preset: "web", defaultViewport: { width: 900, height: 640 }, entrypoint: "index.html", createdAt: now, updatedAt: now,
    files: [{ path: "index.html", content: `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><h1>Saved version ${version}</h1><button id="demo">Try local demo</button><output id="result"></output><script>document.getElementById('demo').onclick=()=>{document.getElementById('result').textContent='Version ${version} works';};</script></body></html>` }] }));
  const hashes = Object.fromEntries(documents.map((document, index) => [`r${index + 1}`, placementContentHash(document)]));
  const code = `import React,{useState}from'react';import{createRoot}from'react-dom/client';import{ArtifactHistoryDrawer,PreviewModal}from'/src/client/WorkspaceShell.tsx';import{prototypeFromRevisionResponse}from'/src/client/product-adapter.ts';import'/src/client/styles.css';
    const docs=${JSON.stringify(documents)},hashes=${JSON.stringify(hashes)},now=${JSON.stringify(now)},noop=()=>{};
    const history={artifactId:'app',kind:'html',currentRevisionId:'r2',createdBy:'owner',createdAt:now,revisions:docs.map((document,index)=>({revisionId:'r'+(index+1),revisionNumber:index+1,status:'kept',createdBy:'owner',createdAt:now,contentHash:hashes['r'+(index+1)],prototype:prototypeFromRevisionResponse({revisionId:'r'+(index+1),revisionNumber:index+1,status:'kept',document})}))};
    function Harness(){const[actor,setActor]=useState('owner'),[selected,setSelected]=useState('r1'),[preview,setPreview]=useState();window.switchActor=value=>{document.cookie='fixture-actor='+value+';path=/';setActor(value)};
      return React.createElement(React.Fragment,null,React.createElement(ArtifactHistoryDrawer,{projectId:'project',actorId:actor,history,status:'ready',selectedRevisionId:selected,restoreStatus:'idle',onSelect:setSelected,onPreview:r=>setPreview(r.prototype),onRequestRestore:noop,onCancelRestore:noop,onConfirmRestore:noop,onReload:noop,onClose:noop}),preview&&React.createElement(PreviewModal,{prototype:preview,onClose:()=>setPreview(undefined)}));}
    createRoot(document.getElementById('root')).render(React.createElement(Harness));`;
  const cacheRoot = resolve(root, "node_modules/.cache/app-user-review-tests"); mkdirSync(cacheRoot, { recursive: true });
  const cacheDir = mkdtempSync(resolve(cacheRoot, "vite-"));
  onTestFinished(() => { if (dirname(cacheDir) !== cacheRoot) throw new Error("Test cache escaped cleanup directory."); rmSync(cacheDir, { recursive: true, force: true }); });
  const reviews = new Map<string, AppUserReview>(), receipts = new Map<string, AppUserReviewResult>(), requests: string[] = [];
  let releaseRead: (() => void) | undefined, releaseWrite: (() => void) | undefined;
  let heldWrite: Promise<void> | undefined;
  const vite = await createServer({ root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" }, plugins: [{
    name: "app-user-review-test", resolveId(id) { if (id === "virtual:app-user-review-test") return "\0app-user-review-test"; }, load(id) { if (id === "\0app-user-review-test") return code; },
    configureServer(server) { server.middlewares.use(async (request, response, next) => {
      if (request.url === "/test") {
        response.setHeader("content-type", "text/html"); response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><title>Saved App review regression</title></head><body><div id="root"></div><script type="module" src="/@id/virtual:app-user-review-test"></script></body></html>')); return;
      }
      if (!request.url?.startsWith("/api/projects/project/app-user-reviews")) return next();
      response.setHeader("content-type", "application/json");
      const actorId = /(?:^|;\s*)fixture-actor=([^;]+)/u.exec(request.headers.cookie ?? "")?.[1] ?? "owner";
      const url = new URL(request.url, "http://fixture.invalid"), revisionId = url.searchParams.get("revisionId") ?? "";
      if (request.method === "GET") { response.end(JSON.stringify({ schemaVersion: 1, artifactId: "app", revisionId, sourceContentHash: hashes[revisionId], latest: reviews.get(`${actorId}:${revisionId}`) ?? null })); return; }
      let text = ""; for await (const chunk of request) text += String(chunk);
      requests.push(text); const input = parseAppUserReviewRequest(JSON.parse(text));
      const key = `${actorId}:${input.revisionId}`, mutation = `${actorId}:${input.mutationId}`, replay = receipts.get(mutation);
      if (replay) { response.end(JSON.stringify({ ...replay, replayed: true })); return; }
      const latest = reviews.get(key);
      if (input.sourceContentHash !== hashes[input.revisionId] || (latest?.reviewId ?? null) !== input.expectedReviewId) { response.statusCode = 409; response.end(JSON.stringify({ rejection: { code: "app_review_conflict", message: "Reload the selected saved version." } })); return; }
      const review: AppUserReview = { schemaVersion: 1, reviewId: randomUUID(), projectId: "project", actorId, actorDisplayName: actorId, artifactId: "app", revisionId: input.revisionId, sourceContentHash: input.sourceContentHash, kind: "html", previousReviewId: input.expectedReviewId, decision: input.decision, note: input.note, createdAt: now };
      const result: AppUserReviewResult = { schemaVersion: 1, review, replayed: false }; reviews.set(key, review); receipts.set(mutation, result);
      if (heldWrite) await heldWrite;
      response.end(JSON.stringify(result));
    }); },
  }], server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } });
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  const output = resolve(root, "../../output/app-saved-review/browser"); mkdirSync(output, { recursive: true });
  const errors: string[] = [];
  const loadingEvents: unknown[] = [];
  try {
    await vite.listen(); const address = vite.httpServer!.address(); if (!address || typeof address === "string") throw new Error("Missing fixture port");
    browser = await chromium.launch({ headless: true }); const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.on("pageerror", (error: Error) => errors.push(error.message));
    page.on("console", (message: { type(): string; text(): string }) => { if (message.type() === "error") loadingEvents.push({ type: "console", message: message.text() }); });
    page.on("requestfailed", (request: { url(): string; failure(): unknown }) => loadingEvents.push({ type: "requestfailed", url: request.url(), failure: request.failure() }));
    page.on("response", (response: { status(): number; url(): string }) => { if (response.status() >= 400) loadingEvents.push({ type: "response", status: response.status(), url: response.url() }); });
    await page.goto(`http://127.0.0.1:${address.port}/test`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    const drawer = page.getByRole("dialog", { name: "Artifact version history", exact: true });
    const panel = drawer.locator(".native-user-review"), ready = panel.getByRole("button", { name: "标记可用", exact: true });
    const openReview = async () => {
      await panel.locator("summary").waitFor();
      if (!await panel.evaluate((element: HTMLDetailsElement) => element.open)) await panel.locator("summary").click();
      await expect.poll(() => ready.isEnabled()).toBe(true);
    };
    await openReview(); expect(await panel.textContent()).toContain("已保存版本 v1");
    expect(await drawer.getByRole("link", { name: "HTML", exact: true }).getAttribute("href")).toContain("/r1/export.html");
    await drawer.getByRole("button", { name: "Preview", exact: true }).click();
    const preview = page.getByRole("dialog", { name: "Saved App 1 preview", exact: true });
    await preview.frameLocator("iframe").frameLocator("#canvas-html-app").getByRole("button", { name: "Try local demo" }).click();
    expect(await preview.frameLocator("iframe").frameLocator("#canvas-html-app").locator("output").innerText()).toBe("Version 1 works");
    await page.keyboard.press("Escape");
    await preview.waitFor({ state: "detached" });
    await ready.click(); await expect.poll(() => panel.locator("summary").innerText()).toContain("可用");
    await page.screenshot({ path: resolve(output, "01-selected-saved-version.png") });
    await panel.getByLabel("验收备注", { exact: true }).fill("Retry must retain the address");
    await page.route("**/app-user-reviews", async (route: { fetch(): Promise<unknown>; abort(): Promise<void> }) => { await route.fetch(); await route.abort(); }, { times: 1 });
    await panel.getByRole("button", { name: "需要修改", exact: true }).click(); await panel.getByRole("alert").waitFor();
    expect(await panel.locator("summary").innerText()).toContain("尚未确认");
    await panel.getByRole("button", { name: "需要修改", exact: true }).click(); await expect.poll(() => panel.locator("summary").innerText()).toContain("需要修改");
    expect(requests[1]).toBe(requests[2]); expect(receipts.size).toBe(2);
    let readStarted!: () => void, readFinished!: () => void;
    const started = new Promise<void>(resolve => { readStarted = resolve; }), finished = new Promise<void>(resolve => { readFinished = resolve; });
    const heldRead = new Promise<void>(resolve => { releaseRead = resolve; });
    await page.route("**/app-user-reviews?*", async (route: { fetch(): Promise<unknown>; fulfill(options: { response: unknown }): Promise<void> }) => { const response = await route.fetch(); readStarted(); await heldRead; await route.fulfill({ response }); readFinished(); }, { times: 1 });
    await panel.getByRole("button", { name: "重新读取验收", exact: true }).click(); await started;
    await drawer.locator(".artifact-revision-list button").filter({ hasText: "v2" }).click();
    await expect.poll(() => panel.getAttribute("data-review-revision")).toBe("r2");
    await openReview();
    releaseRead!(); await finished; await page.evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
    expect(await panel.locator("summary").innerText()).toContain("待验收"); expect(await panel.getByLabel("验收备注", { exact: true }).inputValue()).toBe("");
    expect(await drawer.getByRole("link", { name: "HTML", exact: true }).getAttribute("href")).toContain("/r2/export.html");
    await page.screenshot({ path: resolve(output, "02-new-version-unreviewed.png") });
    heldWrite = new Promise<void>(resolve => { releaseWrite = resolve; }); await ready.click(); await expect.poll(() => reviews.get("owner:r2")?.decision).toBe("ready");
    // Wait for React to commit the remounted SavedUserReviewPanel for reviewer-b
    // before openReview() checks element.open; otherwise element.open can read
    // the still-open previous actor's <details> and leave the new panel closed.
    await page.evaluate("window.switchActor('reviewer-b')");
    await expect.poll(() => panel.evaluate((element: HTMLDetailsElement) => element.open)).toBe(false);
    await openReview();
    const oldWriteResponse = page.waitForResponse((response: BrowserResponse) => response.url().endsWith("/app-user-reviews") && response.request().method() === "POST");
    const oldWriteRefresh = page.waitForResponse((response: BrowserResponse) => response.url().includes("/app-user-reviews?") && response.request().method() === "GET");
    releaseWrite!(); heldWrite = undefined;
    await (await oldWriteResponse).finished(); await (await oldWriteRefresh).finished();
    await page.evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
    expect(await panel.locator("summary").innerText()).toContain("待验收"); expect(reviews.has("reviewer-b:r2")).toBe(false);
    await page.setViewportSize({ width: 390, height: 900 }); await ready.focus(); await page.keyboard.press("Enter");
    await expect.poll(() => reviews.get("reviewer-b:r2")?.decision).toBe("ready"); await expect.poll(() => panel.locator("summary").innerText()).toContain("可用");
    for (const button of await panel.getByRole("button").all()) { await button.scrollIntoViewIfNeeded(); const bounds = await button.boundingBox(); expect(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390 && bounds.y >= 0 && bounds.y + bounds.height <= 900).toBeTruthy(); }
    await page.screenshot({ path: resolve(output, "03-narrow-account-review.png") });
    expect(errors).toEqual([]);
    writeFileSync(resolve(output, "result.json"), JSON.stringify({ passed: true, scope: "Actual history drawer/preview with controlled HTTP and account identity; no database or live model claim", exactRetry: true, immutablePreviewOperated: true, exportTargetMatchesSelection: true, staleReadIgnored: true, staleWriteIgnored: true, accountAndRevisionIsolation: true, keyboardReviewAt390px: true, errors }, null, 2));
  } catch (error) {
    const page = browser?.contexts()[0]?.pages()[0]; if (page) await page.screenshot({ path: resolve(output, "failure.png") });
    writeFileSync(resolve(output, "failure-state.json"), JSON.stringify({ requests, reviews: [...reviews], errors, loadingEvents, html: await page?.content() }, null, 2)); throw error;
  } finally { releaseRead?.(); releaseWrite?.(); await browser?.close(); await vite.close(); }
}, 180_000);
