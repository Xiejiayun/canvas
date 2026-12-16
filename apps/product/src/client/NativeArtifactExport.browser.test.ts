import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { expect, it, onTestFinished } from "vitest";
import { createDeskDocument } from "@societas/scene-core";
import { initialPosterScene } from "@societas/poster-core";
import { parseNativeExportRequest, type NativeArtifactDocument, type NativeExportJob } from "@societas/editable-artifact-contracts";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");
const createdAt = "2026-10-30T00:00:00.000Z";
it("exports the saved pin with retry deduplication, cancellation, protected download and stale-response isolation", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const poster: NativeArtifactDocument = { schemaVersion: 1, kind: "poster", prototypeId: "poster", name: "Poster", createdAt, updatedAt: createdAt, content: { format: "canvas-poster/1", scene: initialPosterScene(), resources: {} } };
  const scene: NativeArtifactDocument = { schemaVersion: 1, kind: "scene", prototypeId: "scene", name: "Scene", createdAt, updatedAt: createdAt, content: createDeskDocument() };
  const code = `import React,{useState}from'react';import{createRoot}from'react-dom/client';import{NativeArtifactExportPanel}from'/src/client/NativeArtifactExportPanel.tsx';
    const docs=${JSON.stringify({ poster, scene })};function Test(){const[source,setSource]=useState({projectId:'project',artifactId:'poster',revisionId:'saved-r1',kind:'poster'});const[actor,setActor]=useState('alice');const[open,setOpen]=useState(true);window.setSource=setSource;window.setActor=setActor;window.setOpen=setOpen;return <main style={{maxWidth:540,padding:16}}>{open&&<NativeArtifactExportPanel actorId={actor} source={source} document={docs[source.kind]} dirty={true}/>}</main>;}createRoot(document.getElementById('root')).render(<React.StrictMode><Test/></React.StrictMode>);`;
  const writes: { path: string; body: Record<string, unknown> }[] = [], jobs = new Map<string, NativeExportJob>(), keys = new Map<string, string>();
  let loseFirstResponse = true, delayCreate = false, releaseCreate: (() => void) | undefined, downloads = 0;
  const cacheRoot = resolve(root, "node_modules/.cache/native-export-tests"); mkdirSync(cacheRoot, { recursive: true }); const cacheDir = mkdtempSync(resolve(cacheRoot, "vite-"));
  onTestFinished(() => { if (dirname(cacheDir) !== cacheRoot) throw new Error("Test cache escaped cleanup directory."); rmSync(cacheDir, { recursive: true, force: true }); });
  const vite = await createServer({ root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" }, server: { host: "127.0.0.1", port: 0, hmr: false, watch: null }, plugins: [{ name: "native-export-test", resolveId(id) { return id === "/virtual-native-export.tsx" ? id : undefined; }, load(id) { return id === "/virtual-native-export.tsx" ? code : undefined; }, configureServer(server) {
    server.middlewares.use(async (request, response, next) => {
      const url = new URL(request.url ?? "/", "http://test");
      if (url.pathname === "/") { response.setHeader("content-type", "text/html"); response.end('<!doctype html><html><body><div id="root"></div><script type="module" src="/virtual-native-export.tsx"></script></body></html>'); return; }
      if (!url.pathname.startsWith("/api/")) return next();
      response.setHeader("content-type", "application/json"); const reply = (value: unknown) => response.end(JSON.stringify(value));
      const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
      if (request.method === "POST") writes.push({ path: url.pathname, body });
      const create = /\/projects\/([^/]+)\/artifacts\/([^/]+)\/revisions\/([^/]+)\/exports$/.exec(url.pathname);
      if (create) {
        const selected = parseNativeExportRequest(body, create[2] === "scene" ? "scene" : "poster");
        let id = keys.get(selected.idempotencyKey);
        if (!id) { id = `job-${jobs.size + 1}`; keys.set(selected.idempotencyKey, id); jobs.set(id, { ...selected, schemaVersion: 1, exportId: id, projectId: create[1]!, artifactId: create[2]!, revisionId: create[3]!, status: "queued", sourceContentHash: `sha256:${"a".repeat(64)}`, resourceManifestHash: `sha256:${"b".repeat(64)}`, optionsHash: `sha256:${"c".repeat(64)}`, createdAt, updatedAt: createdAt }); }
        if (loseFirstResponse) { loseFirstResponse = false; response.statusCode = 503; reply({ rejection: { code: "response_lost", message: "Try the same request" } }); return; }
        if (delayCreate) { delayCreate = false; releaseCreate = () => reply(jobs.get(id)); return; }
        reply(jobs.get(id)); return;
      }
      const match = /\/artifact-exports\/([^/]+)(?:\/(cancel|retry|download))?$/.exec(url.pathname), job = match ? jobs.get(match[1]!) : undefined;
      if (!job) { response.statusCode = 404; reply({ rejection: { code: "artifact_export_not_found", message: "Saved export no longer exists" } }); return; }
      if (match?.[2] === "cancel") { job.status = "cancelled"; reply(job); return; }
      if (match?.[2] === "retry") { job.status = "queued"; delete job.failure; reply(job); return; }
      if (match?.[2] === "download") { downloads++; response.setHeader("content-type", "image/png"); response.setHeader("content-disposition", 'attachment; filename="saved.png"'); response.end(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])); return; }
      reply(job);
    });
  } }] });
  await vite.listen(); onTestFinished(() => vite.close());
  const address = vite.httpServer?.address(); if (!address || typeof address === "string") throw new Error("Fixture has no port");
  const browser = await chromium.launch({ headless: true }); onTestFinished(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 900, height: 900 }, acceptDownloads: true }), errors: string[] = [];
  let page = await context.newPage();
  page.on("pageerror", (error: Error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${address.port}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  let submit = page.getByRole("button", { name: "导出此已保存版本", exact: true });
  await submit.waitFor(); expect(await page.getByText("当前有未保存编辑", { exact: false }).count()).toBe(1);
  await submit.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await page.getByRole("alert").filter({ hasText: "response_lost" }).waitFor();
  expect(writes).toHaveLength(1); expect(jobs.size).toBe(1);
  await page.reload({ waitUntil: "domcontentloaded" }); await page.getByRole("status").filter({ hasText: "排队中" }).waitFor();
  expect(writes.slice(1).every(write => JSON.stringify(write.body) === JSON.stringify(writes[0]?.body))).toBe(true); expect(jobs.size).toBe(1);
  expect(writes[0]?.path).toBe("/api/projects/project/artifacts/poster/revisions/saved-r1/exports");
  expect(writes[0]?.body).not.toHaveProperty("document");
  const cancel = page.getByRole("button", { name: "取消导出", exact: true }); await cancel.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await page.getByRole("status").filter({ hasText: "已取消" }).waitFor(); expect(writes.filter(write => write.path.endsWith("/cancel"))).toHaveLength(1);
  await page.evaluate("window.setOpen(false)"); await expect.poll(() => page.locator('[aria-label="固定版本服务端导出"]').count()).toBe(0);
  await page.evaluate("window.setOpen(true)"); await page.getByRole("status").filter({ hasText: "已取消" }).waitFor();
  expect(jobs.size).toBe(1);
  await page.getByRole("button", { name: "重试此导出" }).click(); await page.getByRole("status").filter({ hasText: "排队中" }).waitFor();
  const first = jobs.get("job-1")!; first.status = "failed"; first.failure = { code: "needs_batches", message: "Reduce the saved page selection" };
  await page.getByRole("alert").filter({ hasText: "needs_batches" }).waitFor();
  await page.close(); page = await context.newPage(); page.on("pageerror", (error: Error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${address.port}`, { waitUntil: "domcontentloaded" });
  submit = page.getByRole("button", { name: "导出此已保存版本", exact: true });
  await page.getByRole("alert").filter({ hasText: "needs_batches" }).waitFor();
  const beforeSwitch = writes.length;
  await page.evaluate("window.setActor('bob')"); await expect.poll(() => page.locator('[data-export-id]').count()).toBe(0);
  expect(await submit.isEnabled()).toBe(true); expect(writes).toHaveLength(beforeSwitch);
  await page.evaluate("window.setActor('alice')"); await page.getByRole("status").filter({ hasText: "导出失败" }).waitFor();
  await page.evaluate("window.setSource({projectId:'project',artifactId:'poster',revisionId:'saved-r2',kind:'poster'})");
  await page.locator('[data-export-revision="saved-r2"]').waitFor(); expect(await page.locator('[data-export-id]').count()).toBe(0);
  await page.evaluate("window.setSource({projectId:'project',artifactId:'poster',revisionId:'saved-r1',kind:'poster'})");
  await page.getByRole("status").filter({ hasText: "导出失败" }).waitFor(); expect(writes).toHaveLength(beforeSwitch);
  await page.getByRole("button", { name: "重试此导出" }).click(); await page.getByRole("status").filter({ hasText: "排队中" }).waitFor();
  first.status = "succeeded"; first.result = { filename: "saved.png", mediaType: "image/png", sizeBytes: 8, contentHash: `sha256:${"d".repeat(64)}`, rendererVersion: "test@1" };
  const download = page.getByRole("link", { name: "下载 saved.png" }); await download.waitFor();
  expect(await page.getByText(`来源校验 sha256:${"a".repeat(64)}`, { exact: true }).isVisible()).toBe(false);
  await page.getByText("导出详情", { exact: true }).click();
  expect(await page.getByText(`来源校验 sha256:${"a".repeat(64)}`, { exact: true }).isVisible()).toBe(true);
  await page.getByText("导出详情", { exact: true }).click();
  const output = resolve(root, "../../output/native-export"); mkdirSync(output, { recursive: true });
  await page.setViewportSize({ width: 390, height: 900 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: resolve(output, "completed-mobile.png"), fullPage: true });
  const downloaded = page.waitForEvent("download"); await download.click(); expect((await downloaded).suggestedFilename()).toBe("saved.png"); expect(downloads).toBe(1);
  await page.getByLabel("服务端导出格式").selectOption("jpeg"); delayCreate = true;
  await submit.click(); await expect.poll(() => releaseCreate !== undefined).toBe(true);
  await page.evaluate("window.setSource({projectId:'other-project',artifactId:'scene',revisionId:'scene-r7',kind:'scene'})");
  await page.locator('[data-export-revision="scene-r7"]').waitFor(); releaseCreate!();
  await page.getByLabel("服务端导出格式").selectOption("glb"); await submit.click();
  await page.getByRole("status").filter({ hasText: "排队中 · GLB" }).waitFor();
  expect(await page.locator('[data-export-id="job-2"]').count()).toBe(0);
  expect(writes.at(-1)?.path).toBe("/api/projects/other-project/artifacts/scene/revisions/scene-r7/exports");
  expect(writes.at(-1)?.body).toMatchObject({ format: "glb", options: {} });
  await page.evaluate("window.setSource({projectId:'quota-project',artifactId:'poster',revisionId:'quota-r1',kind:'poster'})");
  await page.locator('[data-export-revision="quota-r1"]').waitFor();
  await page.evaluate("window.originalSetItem=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key.startsWith('canvas.native-export-recovery.v1:'))throw new DOMException('Denied','QuotaExceededError');return window.originalSetItem.call(this,key,value)}");
  const beforeDeniedStorage = writes.length;
  await submit.click(); await page.getByRole("alert").filter({ hasText: "无法保存本机导出恢复记录" }).waitFor();
  expect(writes).toHaveLength(beforeDeniedStorage);
  await page.evaluate("Storage.prototype.setItem=window.originalSetItem");
  await submit.click(); await page.getByRole("status").filter({ hasText: "排队中" }).waitFor();
  expect(writes).toHaveLength(beforeDeniedStorage + 1);
  const lostRequest = writes.at(-1)!.body, lostId = keys.get(String(lostRequest["idempotencyKey"]))!;
  jobs.delete(lostId); keys.delete(String(lostRequest["idempotencyKey"]));
  await page.evaluate("window.setOpen(false)"); await expect.poll(() => page.locator('[aria-label="固定版本服务端导出"]').count()).toBe(0);
  await page.evaluate("window.setOpen(true)"); await page.getByRole("alert").filter({ hasText: "artifact_export_not_found" }).waitFor();
  expect(writes).toHaveLength(beforeDeniedStorage + 1);
  await page.getByRole("button", { name: "重新提交此固定版本" }).click();
  await page.getByRole("status").filter({ hasText: "排队中" }).waitFor(); expect(writes.at(-1)?.body).toEqual(lostRequest);

  await page.evaluate("window.setSource({projectId:'options-project',artifactId:'poster',revisionId:'options-r1',kind:'poster'})");
  await page.locator('[data-export-revision="options-r1"]').waitFor();
  await page.getByLabel("服务端导出格式").selectOption("png");
  await page.getByLabel("透明背景").check();
  await submit.click();
  await page.getByRole("status").filter({ hasText: "排队中 · PNG" }).waitFor();
  expect(writes.at(-1)?.body).toMatchObject({ format: "png", options: { transparent: true } });

  await page.evaluate("window.setSource({projectId:'options-project',artifactId:'poster',revisionId:'options-r2',kind:'poster'})");
  await page.locator('[data-export-revision="options-r2"]').waitFor();
  await page.getByLabel("服务端导出格式").selectOption("pdf");
  await submit.click();
  await page.getByRole("status").filter({ hasText: "排队中 · PDF" }).waitFor();
  const pdfJobId = keys.get(String(writes.at(-1)!.body["idempotencyKey"]))!;
  const pdfJob = jobs.get(pdfJobId)!;
  pdfJob.status = "failed";
  pdfJob.failure = { code: "needs_confirmation", message: "Poster PDF contains rasterized shadow effects" };
  await page.getByRole("alert").filter({ hasText: "needs_confirmation" }).waitFor();
  await page.getByRole("button", { name: "确认栅格化效果并重新导出", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "排队中 · PDF" }).waitFor();
  expect(writes.at(-1)?.body).toMatchObject({ format: "pdf", options: { confirmIssues: true } });

  expect(errors).toEqual([]);
}, 90_000);
