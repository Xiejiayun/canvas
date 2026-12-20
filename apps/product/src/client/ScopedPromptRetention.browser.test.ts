import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { BROWSER_TEST_MOUNT_TIMEOUT_MS, createIsolatedBrowserViteCache, startWarmBrowserViteServer } from "../test/browser-vite-harness";
import { initialPosterScene } from "@societas/poster-core";
import { createDeskDocument } from "@societas/scene-core";
import type { NativeEditRequest } from "./native-edit-request";
import type { PromptSubmission } from "./WorkspaceShell";

interface ScopeFixtureWindow { setScenario(name: string): void; submissions: PromptSubmission[]; nativeEdits: NativeEditRequest[] }
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");

it("retains requirements and images across unavailable targets, then submits only after target recovery", async () => {
  const root = fileURLToPath(new URL("../../../..", import.meta.url));
  const output = resolve(root, "output/scoped-prompt-retention/browser");
  await mkdir(output, { recursive: true });
  const { cacheDir, cleanup } = createIsolatedBrowserViteCache(output);
  const product = resolve(root, "apps/product");
  const sourcePaths = ["WorkspaceShell.tsx", "workspace-state.ts", "assistant-composer.css"];
  const sourceHashes = Object.fromEntries(await Promise.all(sourcePaths.map(async path => [path, createHash("sha256").update(await readFile(resolve(product, "src/client", path))).digest("hex")])));
  const { chromium } = createRequire(resolve(root, "apps/browser-runner/package.json"))("playwright");
  const now = "2026-11-05T00:00:00.000Z";
  const poster = { schemaVersion: 1, kind: "poster", prototypeId: "poster", name: "Poster", createdAt: now, updatedAt: now, content: { format: "canvas-poster/1", scene: initialPosterScene(), resources: {} } };
  const scene = { schemaVersion: 1, kind: "scene", prototypeId: "scene", name: "Scene", createdAt: now, updatedAt: now, content: createDeskDocument() };
  const code = `import React,{useRef,useState}from'react';import{createRoot}from'react-dom/client';
import{CanvasAssistant}from'/src/client/WorkspaceShell.tsx';import{initialOperatorState}from'/src/client/operator-state.ts';
import{createInitialWorkspaceState,workspaceReducer}from'/src/client/workspace-state.ts';
import{createWebPrototype,createMobilePrototype,createDiagramPrototype,createBlankPrototype}from'/src/client/model.ts';
import{prototypeFromRevisionResponse}from'/src/client/product-adapter.ts';import'/src/client/styles.css';
const web=createWebPrototype('web','Dashboard',{x:0,y:0}),mobile=createMobilePrototype('mobile','Mobile',{x:0,y:0}),diagram=createDiagramPrototype('diagram','Architecture',{x:0,y:0}),blank=createBlankPrototype('blank','Blank',{x:0,y:0});
blank.nodes=[{id:'blank-note',kind:'text',label:'Note',text:'Note',x:20,y:20,width:160,height:40,fill:'transparent',color:'#111'}];
const html={...web,id:'html',html:{entrypoint:'index.html',files:[{path:'index.html',content:'<!doctype html><h1>App</h1>'}]}},
poster=prototypeFromRevisionResponse({revisionId:'poster-r1',revisionNumber:1,status:'draft',document:${JSON.stringify(poster)}}),
scene=prototypeFromRevisionResponse({revisionId:'scene-r1',revisionNumber:1,status:'draft',document:${JSON.stringify(scene)}}),
unsupported={...blank,id:'unsupported',kind:'unsupported',document:{status:'unsupported',reason:'Unsupported document in controlled target fixture'}};
const reference={...diagram,id:'reference',title:'Reference',boardElementId:'reference-element',artifactRevisionId:'reference-r1'};
const initial=createInitialWorkspaceState({projectName:'Target recovery',intent:'Target recovery',prototypes:[],conversations:[]});
function stateFor(name){const state=structuredClone(initial);
let selected=name.startsWith('mobile-')?mobile:name.startsWith('diagram-')?diagram:(name==='blank'||name.startsWith('blank-'))?blank:(name==='html'||name.startsWith('html-'))?html:name==='poster'?poster:name==='scene'?scene:name==='unsupported'?unsupported:web;
if(name==='saved-poster'||name==='saved-scene'){
  const native=name==='saved-poster'?poster:scene;
  selected={...native,boardElementId:native.id,artifactHeadRevisionId:native.artifactRevisionId};
}
selected=structuredClone(selected);state.prototypes=[selected,reference];state.selection={prototypeId:selected.id,nodeIds:[]};state.promptScope='prototype';
if(name.startsWith('missing-')){state.selection={nodeIds:[]};state.promptScope=name.slice(8);}
if(name==='unselected-page'){state.selection={nodeIds:[]};state.promptScope='page';}
if(name==='stale-artifact')state.selection.prototypeId='removed';
if(name==='generating')selected.status='generating';if(name==='historical'){selected.artifactRevisionId='old';selected.artifactHeadRevisionId='current';}
if(name.endsWith('-page')||name==='stale-page'){state.promptScope='page';if(name==='stale-page')state.selection.pageId='removed';}
if(name.endsWith('-selection')||name==='stale-selection'||name==='empty-selection'){state.promptScope='selection';state.selection.nodeIds=name==='empty-selection'?[]:name==='stale-selection'?['removed']:selected.pages?[selected.pages[0].nodes[0].id]:selected.nodes.length?[selected.nodes[0].id]:[];}
if(name==='missing-page'){state.prototypes=[{...web,pages:[],activePageId:'removed'},reference];state.selection={prototypeId:web.id,nodeIds:[]};}
if(name==='canvas'||name==='generate-here'){state.promptScope=name;state.selection={nodeIds:[]};}
return state;}
window.submissions=[];window.nativeEdits=[];
function Fixture(){const[state,setState]=useState(()=>stateFor('missing-prototype')),inputRef=useRef(null);window.setScenario=name=>setState(stateFor(name));
return React.createElement('main',{className:'canvas-skill-shell assistant-open',style:{width:'100%',maxWidth:400,height:'100dvh'}},React.createElement(CanvasAssistant,{state,operator:initialOperatorState,
workspaceAccess:{role:'owner',capabilities:{edit:true}},dispatch:action=>setState(current=>workspaceReducer(current,action)),onPrompt:value=>{window.submissions.push(value);return {retained:true};},
onEditNativePrototype:async request=>{window.nativeEdits.push(request);return {retained:true};},
onGenerateVariants:()=>{},onPreviewCandidate:()=>{},onApplyCandidate:()=>{},onRetryAgentTask:()=>{},onCancelAgentTask:()=>{},onInspectAgentArtifact:()=>{},inputRef}));}
createRoot(document.getElementById('root')).render(React.createElement(Fixture));`;
  const vite = await startWarmBrowserViteServer({ root: product, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
    plugins: [{ name: "scoped-prompt-retention", resolveId(id) { if (id === "virtual:scoped-prompt") return "\0scoped-prompt"; }, load(id) { if (id === "\0scoped-prompt") return code; },
      configureServer(server) { server.middlewares.use(async (request, response, next) => {
        if (request.url !== "/test") return next();
        response.setHeader("content-type", "text/html");
        response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"></head><body><div id="root"></div><script type="module" src="/@id/virtual:scoped-prompt"></script></body></html>'));
      }); } }], server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } }, ["virtual:scoped-prompt"]);
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  const cases: Array<Record<string, unknown>> = [], errors: string[] = [];
  try {
    const address = vite.httpServer!.address(); if (!address || typeof address === "string") throw new Error("Test server has no port.");
    const executablePath = process.env["BROWSER_EXECUTABLE_PATH"] || undefined;
    browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
    const page = await browser.newPage({ viewport: { width: 540, height: 900 } });
    page.on("pageerror", (error: Error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${address.port}/test`, { waitUntil: "domcontentloaded", timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    const prompt = page.locator('textarea[name="canvas-prompt"]'), send = page.getByRole("button", { name: "Send prompt", exact: true });
    await prompt.waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    const message = page.locator(".chatbox-target-message"), image = page.getByRole("button", { name: "Remove image reference.png", exact: true });
    const settle = () => page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    await prompt.fill("@Ref"); await page.getByRole("option", { name: /@Reference/ }).click();
    const draft = "@Reference 保留这段修改要求和图片，等我选中作品后再发送。";
    await prompt.fill(draft);
    await page.locator('.generation-image-attachments input[type="file"]').setInputFiles({ name: "reference.png", mimeType: "image/png", buffer: png });
    await image.waitFor(); await page.getByRole("button", { name: "Attach image", exact: true }).waitFor();
    const invalid: Array<[string, string]> = [
      ["missing-prototype", "Select an artifact"], ["unselected-page", "Select an artifact"], ["missing-selection", "Select an artifact"], ["stale-artifact", "Select an artifact"],
      ["missing-page", "Select an existing page"], ["stale-page", "Select an existing page"], ["diagram-page", "Select an existing page"], ["blank-page", "Select an existing page"],
      ["empty-selection", "Select existing objects"], ["stale-selection", "Select existing objects"], ["blank-selection", "Select existing objects"],
      ["blank", "Canvas scope"],
      ["generating", "finish generating"], ["historical", "Fork this historical revision"],
      ["poster", "native editor"], ["scene", "native editor"], ["unsupported", "compatible editor"],
      ["html-page", "whole App scope"], ["html-selection", "whole App scope"],
      ["saved-poster", "text only"], ["saved-scene", "text only"],
    ];
    for (const [name, reason] of invalid) {
      await page.evaluate((name: string) => (window as unknown as ScopeFixtureWindow).setScenario(name), name); await settle();
      expect(await send.isDisabled(), name).toBe(true); expect(await message.innerText(), name).toContain(reason);
      expect(await message.isVisible(), name).toBe(true); expect(await page.locator(".chatbox-options").getAttribute("open")).toBeNull();
      const id = await message.getAttribute("id"); expect(await prompt.getAttribute("aria-describedby")).toBe(id); expect(await send.getAttribute("aria-describedby")).toBe(id);
      // A disabled native button does not dispatch a click. Exercise native form
      // submission as well, since it can bypass button availability.
      await send.evaluate((button: HTMLButtonElement) => button.click()); await prompt.press("Enter");
      await page.locator(".canvas-chatbox").evaluate((form: HTMLFormElement) => form.requestSubmit()); await settle();
      expect(await prompt.inputValue(), name).toBe(draft); expect(await image.isVisible(), name).toBe(true);
      expect(await page.getByLabel("Pinned artifact references").innerText()).toContain("@Reference");
      expect(await page.evaluate(() => (window as unknown as ScopeFixtureWindow).submissions), name).toEqual([]);
      cases.push({ name, status: "passed", reason: await message.innerText(), retainedText: true, retainedImage: true, retainedReference: true });
    }
    expect(await page.evaluate(() => (window as unknown as ScopeFixtureWindow).nativeEdits)).toEqual([]);
    await page.screenshot({ path: resolve(output, "unavailable-target.png") });
    // Selecting an existing target must enable exactly the same draft without
    // changing its scope or converting it to a creation request.
    await page.evaluate(() => (window as unknown as ScopeFixtureWindow).setScenario("web-selection")); await settle();
    expect(await page.locator('select[name="prompt-scope"]').inputValue()).toBe("selection");
    expect(await message.count()).toBe(0); expect(await prompt.getAttribute("aria-describedby")).toBeNull();
    expect(await prompt.inputValue()).toBe(draft); expect(await send.isEnabled()).toBe(true);
    await prompt.press("Enter"); await settle();
    const submissions = await page.evaluate(() => (window as unknown as ScopeFixtureWindow).submissions);
    expect(submissions).toHaveLength(1); expect(submissions[0]).toMatchObject({ prompt: draft, artifactReferences: [{ boardElementId: "reference-element", artifactRevisionId: "reference-r1" }], referenceImages: [{ name: "reference.png", mediaType: "image/png", base64: png.toString("base64") }] });
    expect(await prompt.inputValue()).toBe(""); expect(await image.count()).toBe(0); expect(await page.getByLabel("Pinned artifact references").count()).toBe(0);
    cases.push({ name: "existing-target-recovery", status: "passed" });
    await page.evaluate(() => (window as unknown as ScopeFixtureWindow).setScenario("saved-poster")); await settle();
    expect(await page.locator(".assistant-empty").innerText()).toContain("Describe your changes in text");
    await prompt.fill("@Ref"); await page.getByRole("option", { name: /@Reference/ }).click();
    expect(await send.isDisabled()).toBe(true);
    await page.getByRole("button", { name: "Remove Reference", exact: true }).click();
    await prompt.fill("Change the poster title"); expect(await message.count()).toBe(0);
    await prompt.press("Enter"); await settle();
    expect(await page.evaluate(() => (window as unknown as ScopeFixtureWindow).nativeEdits)).toMatchObject([
      { revisionId: "poster-r1", scope: "document", goal: "Change the poster title" },
    ]);
    expect(await prompt.inputValue()).toBe("");
    cases.push({ name: "text-only-native-edit-after-unpinning", status: "passed" });
    await page.evaluate(() => (window as unknown as ScopeFixtureWindow).setScenario("saved-scene")); await settle();
    await prompt.fill("Create from this image");
    await page.locator('.generation-image-attachments input[type="file"]').setInputFiles({ name: "reference.png", mimeType: "image/png", buffer: png });
    await image.waitFor(); expect(await send.isDisabled()).toBe(true);
    await page.getByLabel("Generation options", { exact: true }).click();
    await page.getByLabel("Prompt scope", { exact: true }).selectOption("canvas");
    expect(await page.locator(".assistant-empty").innerText()).toContain("attach a reference image");
    expect(await message.count()).toBe(0); expect(await send.isEnabled()).toBe(true);
    await send.click(); await settle();
    expect(await page.evaluate(() => (window as unknown as ScopeFixtureWindow).submissions.at(-1))).toMatchObject({ prompt: "Create from this image", referenceImages: [{ name: "reference.png" }] });
    expect(await page.evaluate(() => (window as unknown as ScopeFixtureWindow).nativeEdits)).toHaveLength(1);
    cases.push({ name: "native-edit-image-retained-when-switching-to-canvas", status: "passed" });
    // Cover each supported scope and both other intentional submission paths.
    for (const name of ["web", "web-page", "mobile-page", "mobile-selection", "diagram-selection", "html", "canvas", "generate-here"]) {
      await page.evaluate((name: string) => { const fixture = window as unknown as ScopeFixtureWindow; fixture.setScenario(name); fixture.submissions = []; }, name); await settle();
      await prompt.fill(draft); expect(await send.isEnabled(), name).toBe(true); expect(await message.count(), name).toBe(0);
      if (name === "generate-here") await page.locator(".canvas-chatbox").evaluate((form: HTMLFormElement) => form.requestSubmit()); else await send.click();
      await settle(); expect(await page.evaluate(() => (window as unknown as ScopeFixtureWindow).submissions), name).toMatchObject([{ prompt: draft }]);
      expect(await prompt.inputValue(), name).toBe(""); cases.push({ name, status: "passed" });
    }
    expect(errors).toEqual([]);
    await writeFile(resolve(output, "result.json"), JSON.stringify({ status: "passed", sourceHashes, sourceIntegration: true, scope: "Actual CanvasAssistant and browser events; controlled target state and submission observer, no live model or server execution", cases, errors }, null, 2));
  } catch (error) {
    await writeFile(resolve(output, "result.json"), JSON.stringify({ status: "failed", sourceHashes, cases, errors, failure: String(error) }, null, 2)); throw error;
  } finally {
    await browser?.close(); await vite.close(); cleanup();
  }
}, 180_000);
