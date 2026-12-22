import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { createIsolatedBrowserViteCache, startWarmBrowserViteServer } from "../test/browser-vite-harness";
import { applyNativeArtifactEditOperations } from "@societas/editable-artifact-contracts";
import { nativeVariantSource } from "../../../../scripts/test-support/native-variant-source";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");

it("renders native Home covers from saved resources with lazy loading, isolated caches and recoverable failures", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const outputRoot = resolve(root, "../../output/native-home-covers/browser"); mkdirSync(outputRoot, { recursive: true });
  const output = mkdtempSync(resolve(outputRoot, "run-"));
  const fixtures = await Promise.all([nativeVariantSource("poster"), nativeVariantSource("scene")]);
  const revisedPoster = applyNativeArtifactEditOperations(fixtures[0]!.document, [{ type: "setBackground", pageId: "page-1", background: "#dbead7" }], { scope: "page", pageId: "page-1", objectIds: [] }, "2026-11-04T00:01:00.000Z");
  const payload = fixtures.map(fixture => ({ document: fixture.document, resources: fixture.resources.map(item => ({ resource: item.resource, bytes: Array.from(item.bytes) })) }));
  const code = `import React,{useCallback,useMemo,useReducer,useState}from'react';import{createRoot}from'react-dom/client';
    import{HomePage}from'/src/client/HomePage.tsx';import{createInitialWorkspaceState,workspaceReducer}from'/src/client/workspace-state.ts';
    import{prototypeFromRevisionResponse}from'/src/client/product-adapter.ts';import{createDiagramPrototype}from'/src/client/model.ts';
    import{createHomeNativeThumbnailResolver}from'/src/client/native-home-preview.ts';import{createNativeThumbnailStore,nativeThumbnailKey}from'/src/client/native-thumbnail-cache.ts';import'/src/client/styles.css';
    const fixtures=${JSON.stringify(payload)},revisedPoster=${JSON.stringify(revisedPoster)},now='2026-11-04T00:00:00.000Z';
    const documents=Object.fromEntries(fixtures.map(item=>[item.document.kind,item.document])),resources=new Map(fixtures.flatMap(item=>item.resources.map(resource=>[resource.resource.hash,resource])));
    const prototype=(kind,revision=1,hidden=false)=>prototypeFromRevisionResponse({revisionId:kind+(hidden?'-hidden':'')+'-r'+revision,revisionNumber:revision,status:'kept',document:{...(kind==='poster'&&revision===2?revisedPoster:documents[kind]),prototypeId:documents[kind].prototypeId+(hidden?'-hidden':'')}});
    const initial=[{sessionId:'poster',title:'Uploaded font and image',prototypeCount:1,updatedAt:now},{sessionId:'scene',title:'Imported mesh',prototypeCount:1,updatedAt:now},{sessionId:'mixed',title:'Diagram and poster',prototypeCount:2,updatedAt:now},...Array.from({length:12},(_,index)=>({sessionId:'empty-'+index,title:'Empty '+index,prototypeCount:0,updatedAt:now})),{sessionId:'hidden',title:'Offscreen mesh',prototypeCount:1,updatedAt:now}];
    window.previewRequests=[];window.resourceReads=[];window.opened=[];window.failedResource=undefined;
    const fetcher=async url=>{const address=new URL(url,location.href),hash=decodeURIComponent(address.pathname.split('/').at(-1)),entry=resources.get(hash);window.resourceReads.push({url:String(url),hash,artifactId:address.searchParams.get('artifactId'),revisionId:address.searchParams.get('revisionId')});if(!entry||hash===window.failedResource)return new Response(JSON.stringify({error:{code:'resource_not_found',message:'Controlled missing saved resource'}}),{status:404});return new Response(new Uint8Array(entry.bytes))};
    function Test(){const[state,dispatch]=useReducer(workspaceReducer,createInitialWorkspaceState({projectId:'home-project',boardId:'other-open-canvas',projectName:'Home previews',intent:'',prototypes:[],conversations:[]})),[identity,setIdentity]=useState({actor:'actor-a',project:'home-project'}),[recent,setRecent]=useState(initial),[versions,setVersions]=useState({poster:1,scene:1});
      const snapshot=useCallback(async sessionId=>{window.previewRequests.push(sessionId);return{projectId:identity.project,boardId:sessionId,projectName:sessionId,intent:'',prototypes:sessionId==='poster'?[prototype('poster',versions.poster)]:sessionId==='scene'?[prototype('scene',versions.scene)]:sessionId==='mixed'?[createDiagramPrototype('diagram','Architecture',{x:0,y:0}),prototype('poster',versions.poster)]:sessionId==='hidden'?[prototype('scene',1,true)]:[],conversations:[]}},[identity.project,versions]);
      const nativeThumbnailSource=useMemo(()=>createHomeNativeThumbnailResolver({mode:'web',actorId:identity.actor,projectId:identity.project,fetcher}),[identity]);
      window.advance=kind=>{setVersions(previous=>({...previous,[kind]:2}));setRecent(previous=>previous.map(item=>item.sessionId===kind?{...item,updatedAt:'2026-11-04T00:01:00Z',generationActivity:{failed:1,interrupted:0,running:0}}:item))};
      window.changeIdentity=(actor,project)=>setIdentity({actor,project});
      window.poisonSceneCache=()=>new Promise((resolve,reject)=>{const request=indexedDB.open('canvas-native-thumbnails',1);request.onerror=()=>reject(request.error);request.onsuccess=()=>{const db=request.result,tx=db.transaction('previews','readwrite');tx.objectStore('previews').put({key:nativeThumbnailKey({actorId:'actor-a',projectId:'home-project'},prototype('scene')),blob:new Blob([new Uint8Array([137,80,78,71,13,10,26,10,0])],{type:'image/png'}),createdAt:Date.now()});tx.oncomplete=()=>{db.close();resolve()};tx.onerror=()=>reject(tx.error)}});
      return React.createElement(HomePage,{state:{...state,projectId:identity.project},dispatch,sessions:recent,loadSessionPreview:snapshot,nativeThumbnailSource,authUser:{actorId:identity.actor,email:'fixture@example.invalid',displayName:'Cover review',authMethod:'development'},onCreate:event=>event.preventDefault(),onOpenSession:id=>window.opened.push(id)})}
    window.disposeOpeningCache=async()=>{const store=createNativeThumbnailStore(),reading=store.read('pending').then(()=>false,()=>true);store.dispose();const rejected=await reading;return{rejected,closedReadRejected:await store.read('closed').then(()=>false,()=>true)}};
    const homeRoot=createRoot(document.getElementById('root'));window.unmountHome=()=>homeRoot.unmount();homeRoot.render(React.createElement(React.StrictMode,null,React.createElement(Test)));`;
  const cacheRoot = resolve(root, "node_modules/.cache/native-home-covers");
  const { cacheDir, cleanup } = createIsolatedBrowserViteCache(cacheRoot);
  const vite = await startWarmBrowserViteServer({ root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
    plugins: [{ name: "native-home-covers", resolveId(id) { if (id === "virtual:native-home-covers") return "\0native-home-covers"; }, load(id) { if (id === "\0native-home-covers") return code; },
      configureServer(server) { server.middlewares.use(async (request, response, next) => {
        if (new URL(request.url ?? "/", "http://127.0.0.1").pathname !== "/test") return next();
        response.setHeader("content-type", "text/html"); response.end(await server.transformIndexHtml("/test", '<!doctype html><html lang="zh"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><title>Native Home covers</title></head><body><div id="root"></div><script type="module" src="/@id/virtual:native-home-covers"></script></body></html>'));
      }); } }], server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } }, ["virtual:native-home-covers"]);
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    const address = vite.httpServer!.address(); if (!address || typeof address === "string") throw new Error("Missing Home test port");
    browser = await chromium.launch({ headless: true, args: ["--use-angle=swiftshader-webgl", "--enable-unsafe-swiftshader"] });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1050 } });
    const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
    const url = `http://127.0.0.1:${address.port}/test`;
    const card = (title: string) => page.locator(`.home-recent-card[title="${title}"]`);
    const poster = card("Uploaded font and image"), scene = card("Imported mesh"), mixed = card("Diagram and poster");
    const rendered = async (target: ReturnType<typeof card>, revisionId: string) => {
      await target.locator(`.recent-card-native-cover img[data-revision-id="${revisionId}"]`).waitFor({ timeout: 60_000 });
      await expect.poll(async () => target.locator(".recent-card-native-cover img").evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 1 && img.naturalHeight > 1)).toBe(true);
    };
    const pixels = async (target: ReturnType<typeof card>) => createHash("sha256").update(await target.locator(".recent-card-native-cover img").screenshot()).digest("hex");
    await page.goto(url); await rendered(poster, "poster-r1"); await rendered(scene, "scene-r1");
    expect(await page.getByText("下次打开将重新生成预览", { exact: true }).count()).toBe(0);
    expect(await mixed.locator(".recent-card-preview-diagram img").count()).toBe(1);
    expect(await page.evaluate("window.previewRequests.includes('hidden')")).toBe(false);
    await page.getByRole("button", { name: /^全部画布/ }).click();
    expect(await card("Offscreen mesh").count()).toBe(1);
    expect(await page.evaluate("window.previewRequests.includes('hidden')")).toBe(false);
    await card("Offscreen mesh").scrollIntoViewIfNeeded(); await rendered(card("Offscreen mesh"), "scene-hidden-r1");
    expect(await page.evaluate("window.resourceReads.some(read=>read.revisionId==='scene-hidden-r1')")).toBe(true);
    await page.getByRole("button", { name: "首页", exact: true }).click(); await rendered(poster, "poster-r1"); await rendered(scene, "scene-r1");
    const reads = await page.evaluate("window.resourceReads");
    expect(reads.some((read: { revisionId: string }) => read.revisionId === "poster-r1")).toBe(true);
    expect(reads.some((read: { revisionId: string }) => read.revisionId === "scene-r1")).toBe(true);
    expect(await page.locator(".home-recent-card canvas, .home-recent-card button").count()).toBe(0);
    await page.screenshot({ path: resolve(output, "01-native-covers.png") });
    const firstPoster = await pixels(poster);
    await poster.focus(); await page.keyboard.press("Enter"); expect(await page.evaluate("window.opened")).toEqual(["poster"]);
    await page.getByRole("button", { name: "筛选作品类型" }).click();
    await page.getByRole("button", { name: "海报", exact: true }).click();
    await rendered(mixed, "poster-r1"); expect(await mixed.locator(".recent-card-preview-diagram").count()).toBe(0);
    await page.getByRole("button", { name: "全部", exact: true }).click();
    await page.evaluate("window.advance('poster')"); await rendered(poster, "poster-r2");
    expect(await pixels(poster)).not.toBe(firstPoster);
    expect(await poster.locator(".recent-card-activity").innerText()).toContain("失败");
    await page.evaluate(`window.failedResource=${JSON.stringify(fixtures[1]!.resources[0]!.resource.hash)};window.advance('scene')`);
    const retry = page.getByRole("button", { name: "重新生成预览 Imported mesh", exact: true });
    await retry.waitFor({ timeout: 60_000 }); expect(await scene.locator(".recent-card-native-cover img").count()).toBe(0);
    await page.evaluate("window.failedResource=undefined"); await retry.focus(); await page.keyboard.press("Enter"); await rendered(scene, "scene-r2");
    expect(await retry.count()).toBe(0); expect(await page.evaluate("window.opened")).toEqual(["poster"]);
    await page.screenshot({ path: resolve(output, "02-updated-and-retried.png") });
    await page.reload(); await rendered(poster, "poster-r1"); await rendered(scene, "scene-r1");
    expect(await page.evaluate("window.resourceReads.length")).toBe(0);
    await page.evaluate("window.poisonSceneCache()"); await page.reload(); await rendered(poster, "poster-r1");
    await retry.waitFor({ timeout: 60_000 }); await retry.click(); await rendered(scene, "scene-r1");
    expect(await page.evaluate("window.resourceReads.some(read=>read.revisionId==='scene-r1')")).toBe(true);
    const deleteCache = () => page.evaluate(`new Promise(resolve=>{const request=indexedDB.deleteDatabase('canvas-native-thumbnails');request.onsuccess=()=>resolve('deleted');request.onblocked=()=>resolve('blocked');request.onerror=()=>resolve(request.error?.name??'error')})`);
    expect(await deleteCache()).toBe("deleted");
    await page.evaluate("window.resourceReads=[];window.changeIdentity('actor-b','project-b')");
    await rendered(poster, "poster-r1"); await rendered(scene, "scene-r1");
    expect(await page.evaluate("window.resourceReads.length>0&&window.resourceReads.every(read=>read.url.startsWith('/api/projects/project-b/'))")).toBe(true);
    await page.setViewportSize({ width: 390, height: 844 }); await poster.scrollIntoViewIfNeeded();
    expect(await page.locator("body").evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.screenshot({ path: resolve(output, "03-native-cover-narrow.png") });
    const noCache = await browser.newPage({ viewport: { width: 1440, height: 1050 } });
    await noCache.addInitScript("Object.defineProperty(window,'indexedDB',{value:undefined})"); await noCache.goto(url);
    await noCache.locator(".recent-card-native-cover img").first().waitFor({ timeout: 60_000 });
    await noCache.getByText("下次打开将重新生成预览", { exact: true }).first().waitFor();
    await noCache.screenshot({ path: resolve(output, "04-cache-unavailable.png") }); await noCache.close();
    await page.evaluate("window.unmountHome()");
    const cacheDeletion = await deleteCache();
    writeFileSync(resolve(output, "cache-lifetime.json"), JSON.stringify({ afterHomeUnmount: cacheDeletion }, null, 2));
    expect(cacheDeletion).toBe("deleted");
    expect(await page.evaluate("window.disposeOpeningCache()")).toEqual({ rejected: true, closedReadRejected: true });
    expect(await deleteCache()).toBe("deleted");
    expect(errors).toEqual([]);
    writeFileSync(resolve(output, "result.json"), JSON.stringify({ passed: true, scope: "Actual native Poster/Scene PNG rendering and IndexedDB with saved document/resource fixtures; no server authorization, desktop IPC or model quality claim", resourceTypes: fixtures.flatMap(fixture => fixture.resources.map(item => item.resource.mediaType)), keyboardOpen: true, keyboardRetry: true, reloadedFromCache: true, corruptCacheRecovered: true, actorProjectIsolation: true, narrowWidth: 390, errors }, null, 2));
  } finally {
    try { await browser?.close(); } finally { await vite.close(); cleanup(); }
  }
}, 180_000);
