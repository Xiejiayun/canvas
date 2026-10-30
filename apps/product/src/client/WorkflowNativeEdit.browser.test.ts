import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { expect, it, onTestFinished } from "vitest";
import type { WorkflowNativeTarget } from "./workflow-native-targets";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");

it("keeps Workflow native bases fixed through version changes and preserves explicit object scope", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const poster: WorkflowNativeTarget = { boardId: "canvas-2", placementId: "poster-placement", artifactId: "poster", revisionId: "poster-r1", title: "Launch poster", kind: "poster", version: 1, editable: true,
    pages: [{ id: "page-1", name: "封面" }], objects: [{ id: "title", name: "标题", locked: false }, { id: "logo", name: "Logo", locked: true }] };
  const scene: WorkflowNativeTarget = { ...poster, placementId: "scene-placement", artifactId: "scene", revisionId: "scene-r1", title: "Product scene", kind: "scene", pages: [], objects: [{ id: "box", name: "产品", locked: false }] };
  const historical = { ...poster, placementId: "history", revisionId: "poster-r0", version: 0, editable: false };
  const code = `import React,{useState}from'react';import{createRoot}from'react-dom/client';import{WorkflowNativeEditFields}from'/src/client/WorkflowNativeEditFields.tsx';import{createWorkflowBlock,workflowRunIssue}from'/src/client/workflow-editor.ts';import'/src/client/workflow.css';
    function Test(){const[block,setBlock]=useState(createWorkflowBlock('native-edit','edit',0)),[targets,setTargets]=useState(${JSON.stringify([poster, scene, historical])}),[disabled,setDisabled]=useState(false);window.currentBlock=block;window.replaceTargets=setTargets;window.setDisabled=setDisabled;
    return <main className="workflow-inspector-section" style={{width:360,padding:20}}><WorkflowNativeEditFields block={block} targets={targets} disabled={disabled} onChange={setBlock}/></main>;}createRoot(document.getElementById('root')).render(<Test/>);`;
  const cacheRoot = resolve(root, "node_modules/.cache/workflow-native-tests");
  mkdirSync(cacheRoot, { recursive: true });
  const cacheDir = mkdtempSync(resolve(cacheRoot, "vite-"));
  onTestFinished(() => { if (dirname(cacheDir) !== cacheRoot) throw new Error("Test cache escaped cleanup directory."); rmSync(cacheDir, { recursive: true, force: true }); });
  const vite = await createServer({ root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" }, server: { host: "127.0.0.1", port: 0 }, plugins: [{ name: "workflow-native-test", configureServer(server) {
    server.middlewares.use((request, response, next) => {
      if (request.url === "/") { response.setHeader("Content-Type", "text/html"); response.end('<!doctype html><html><body><div id="root"></div><script type="module" src="/fixture.tsx"></script></body></html>'); }
      else if (request.url === "/fixture.tsx") { void server.transformRequest("/virtual-workflow-native.tsx").then(result => { response.setHeader("Content-Type", "application/javascript"); response.end(result?.code); }, next); }
      else next();
    });
  }, resolveId(id) { return id === "/virtual-workflow-native.tsx" ? id : undefined; }, load(id) { return id === "/virtual-workflow-native.tsx" ? code : undefined; } }] });
  await vite.listen();
  onTestFinished(() => vite.close());
  const address = vite.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Browser fixture did not start");
  const browser = await chromium.launch({ headless: true });
  onTestFinished(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
  const errors: string[] = [];
  page.on("pageerror", (error: Error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${address.port}`, { waitUntil: "domcontentloaded" });
  const picker = page.getByLabel("Saved Poster or Scene", { exact: true });
  await picker.selectOption(JSON.stringify([poster.boardId, poster.placementId, poster.revisionId]));
  await page.getByLabel("Native edit instructions").fill("把标题改成新品发布");
  await page.getByLabel("Native edit scope").selectOption("selection");
  expect(await page.getByRole("checkbox", { name: "标题", exact: true }).isChecked()).toBe(true);
  expect(await page.getByRole("checkbox", { name: "Logo · locked" }).isDisabled()).toBe(true);
  expect(await page.evaluate("window.currentBlock.config")).toMatchObject({ boardId: "canvas-2", revisionId: "poster-r1", scope: "selection", objectIds: ["title"] });
  const newer = { ...poster, revisionId: "poster-r2", version: 2 };
  await page.evaluate((targets: WorkflowNativeTarget[]) => { (window as unknown as { replaceTargets(targets: WorkflowNativeTarget[]): void }).replaceTargets(targets); }, [newer, scene, historical]);
  await page.getByRole("button", { name: "Use current saved version" }).waitFor();
  expect(await page.evaluate("window.currentBlock.config.revisionId")).toBe("poster-r1");
  await page.getByRole("button", { name: "Use current saved version" }).click();
  expect(await page.evaluate("window.currentBlock.config")).toMatchObject({ revisionId: "poster-r2", scope: "document", objectIds: [] });
  await picker.selectOption(JSON.stringify([scene.boardId, scene.placementId, scene.revisionId]));
  expect(await page.evaluate("window.currentBlock.config.artifactId")).toBe("scene");
  expect(await page.getByRole("option", { name: "One Poster page" }).getAttribute("disabled")).toBe("");
  expect(await page.getByRole("option", { name: "One Poster page" }).evaluate((option: HTMLOptionElement) => option.disabled && option.matches(":disabled"))).toBe(true);
  await page.evaluate("window.setDisabled(true)");
  await expect.poll(() => picker.isDisabled()).toBe(true);
  expect(await page.getByLabel("Native edit instructions").isDisabled()).toBe(true);
  expect(errors).toEqual([]);
}, 60_000);
