/** Warm-cache component benchmark: real production ReactFlow/App/Diagram/native
 * cards, 100 placements, deterministic PNG fixtures and trusted pointer input.
 * It deliberately excludes native rasterization, backend/network and editor cost. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { cpus, platform, release, totalmem } from "node:os";
import { dirname, extname, resolve, sep } from "node:path";
import { build } from "vite";
import type { Browser, Page } from "../apps/browser-runner/node_modules/playwright/index.js";

interface RawMeasurement { label: string; frames: number[]; durationMs: number; longTasks: Array<{ duration: number }> }
interface BenchmarkWindow extends Window {
  webglRequests: number; fixtureReady: boolean; nativeRasterCalls: number; resourceReads: number;
  currentState: { prototypes: Array<{ id: string; x: number; y: number }>; viewport: { x: number; y: number; zoom: number } };
  placementMoves: Array<{ id: string; x: number; y: number }>;
  startMeasure(label: string): void; stopMeasure(): RawMeasurement;
}

const root = resolve(process.cwd()), output = resolve(process.env.CANVAS_PERFORMANCE_OUTPUT ?? "output/performance/resource-canvas");
const { chromium } = createRequire(resolve(root, "apps/browser-runner/package.json"))("playwright") as typeof import("../apps/browser-runner/node_modules/playwright/index.js");
const productRequire = createRequire(resolve(root, "apps/product/package.json"));
const code = String.raw`
import React,{useReducer}from'react';import{createRoot}from'react-dom/client';
import{InfiniteCanvas}from'/src/client/InfiniteCanvas.tsx';
import{createInitialWorkspaceState,workspaceReducer}from'/src/client/workspace-state.ts';
import{prototypeFromRevisionResponse}from'/src/client/product-adapter.ts';
import{createNativeThumbnailStore,nativeThumbnailKey,NativeThumbnailQueue}from'/src/client/native-thumbnail-cache.ts';
import{ThumbnailContext}from'/src/client/native-thumbnail-context.ts';
import{createDeskDocument}from'@societas/scene-core';import{initialPosterScene}from'@societas/poster-core';
import'/src/client/styles.css';import'/src/client/workspace.css';import'/src/client/workspace-theme.css';import'/src/client/native-artifact-host.css';import'@xyflow/react/dist/style.css';
const now='2026-10-30T00:00:00.000Z',scope={actorId:'benchmark',projectId:'benchmark'},prototypes=[];
for(let i=0;i<100;i++){
 const id='perf-'+i,kind=['web','diagram','poster','scene'][i%4],x=(i%10)*470,y=Math.floor(i/10)*390;
 const common={id,artifactId:id,boardElementId:id,artifactRevisionId:'r-'+i,artifactHeadRevisionId:'r-'+i,elementRevision:1,title:kind+' '+i,status:'kept',version:1,locked:false,x,y,width:420,height:300};
 if(kind==='web'){
  const document={schemaVersion:1,kind:'html',prototypeId:id,name:'App '+i,preset:'web',purpose:'prototype',entrypoint:'index.html',defaultViewport:{width:420,height:300},createdAt:now,updatedAt:now,files:[{path:'index.html',content:'<!doctype html><html><body style="font:18px system-ui;padding:20px;background:#eff6ff"><h2>App '+i+'</h2><p>A real sandboxed HTML card.</p><button>Continue</button></body></html>'}]};
  prototypes.push({...prototypeFromRevisionResponse({revisionId:'r-'+i,revisionNumber:1,status:'kept',document}),...common});
 }else if(kind==='diagram'){
  const nodes=Array.from({length:4},(_,j)=>({id:id+'-node-'+j,semanticType:'process',label:'Step '+j,x:25+(j%2)*200,y:40+Math.floor(j/2)*125,width:150,height:65,shape:'rectangle',fill:'#e0f2fe',stroke:'#0284c7'}));
  prototypes.push({...common,kind,diagramType:'flowchart',nodes,edges:[0,1,2].map(j=>({id:id+'-edge-'+j,sourceId:nodes[j].id,targetId:nodes[j+1].id,kind:'flow'}))});
 }else{
  const document={schemaVersion:1,kind,prototypeId:id,name:common.title,createdAt:now,updatedAt:now,content:kind==='scene'?createDeskDocument():{format:'canvas-poster/1',scene:initialPosterScene(),resources:{}}};
  prototypes.push({...common,kind,document});
 }
}
const store=createNativeThumbnailStore();
for(const prototype of prototypes.filter(p=>p.kind==='scene'||p.kind==='poster')){
 const canvas=document.createElement('canvas');canvas.width=640;canvas.height=480;const c=canvas.getContext('2d');
 c.fillStyle=prototype.kind==='scene'?'#dce5ef':'#fce7df';c.fillRect(0,0,640,480);c.fillStyle='#334155';c.font='36px system-ui';c.fillText(prototype.title,40,80);c.fillStyle='#7c9fbb';c.fillRect(100,160,360,180);c.fillStyle='#f8fafc';c.font='24px system-ui';c.fillText('Cached PNG fixture',120,260);
 const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));await store.write(nativeThumbnailKey(scope,prototype),blob);canvas.remove();
}
window.nativeRasterCalls=0;window.resourceReads=0;window.placementMoves=[];
const queue=new NativeThumbnailQueue(scope,{read:async()=>{window.resourceReads++;throw Error('warm-cache benchmark must not read media');}},store,async()=>{window.nativeRasterCalls++;throw Error('warm-cache benchmark must not rasterize');});
window.queue=queue;
const initial=createInitialWorkspaceState({projectId:'benchmark',projectName:'100 mixed cards',intent:'',prototypes,conversations:[]});initial.selection={nodeIds:[]};initial.viewport={x:40,y:80,zoom:.24};
const noop=()=>{},empty=[],move=(prototype,x,y)=>window.placementMoves.push({id:prototype.id,x,y});function Test(){const[state,dispatch]=useReducer(workspaceReducer,initial);window.currentState=state;return <ThumbnailContext.Provider value={queue}><InfiniteCanvas state={state} dispatch={dispatch} comments={empty} presence={empty} agentJobs={empty} onToggleFrame={noop} onBookmarkFrame={noop} onMoveFrame={noop} onMovePrototype={move}/></ThumbnailContext.Provider>}
document.getElementById('root').style.cssText='position:fixed;inset:0';document.getElementById('root').className='canvas-skill-shell';
createRoot(document.getElementById('root')).render(<Test/>);
let active,raf;const frame=now=>{if(active){if(active.last!==undefined)active.frames.push(now-active.last);active.last=now;}raf=requestAnimationFrame(frame);};raf=requestAnimationFrame(frame);
const observer=new PerformanceObserver(list=>{if(active)active.longTasks.push(...list.getEntries().map(e=>({duration:e.duration,start:e.startTime})));});observer.observe({type:'longtask',buffered:false});
window.startMeasure=label=>{active={label,start:performance.now(),frames:[],longTasks:[]};};
window.stopMeasure=()=>{const result={...active,durationMs:performance.now()-active.start};active=undefined;return result;};
window.fixtureReady=true;
`;

async function main() {
  await mkdir(output, { recursive: true });
  const report: Record<string, unknown> = {
    status: "running", startedAt: new Date().toISOString(), scope: "production-built InfiniteCanvas component; 25 real HTML App iframes, 25 SVG Diagrams, 25 Poster and 25 Scene cards",
    fixture: "50 deterministic 640x480 PNGs preloaded through the production IndexedDB thumbnail store; original native documents remain in state",
    placementHost: "A recording host captures onMovePrototype from real pointer input; persistence and server reconciliation are excluded.",
    concurrentLoad: process.env.CANVAS_PERFORMANCE_LOAD ?? "Other agent test workloads may be active on this shared host.",
    excluded: ["cold native rasterization", "backend persistence/network", "full WorkspaceShell", "opened native editors", "physical mobile devices", "comparison baseline"],
    environment: { platform: platform(), release: release(), cpu: cpus()[0]?.model, logicalCpus: cpus().length, memoryGiB: +(totalmem() / 1024 ** 3).toFixed(1), viewport: { width: 1600, height: 1200 }, headless: true },
  };
  const sources = ["scripts/measure_resource_canvas.ts", "apps/product/src/client/InfiniteCanvas.tsx", "apps/product/src/client/NativeArtifactPreview.tsx", "apps/product/src/client/native-thumbnail-cache.ts", "apps/product/src/client/HtmlAppCanvas.tsx", "pnpm-lock.yaml"];
  report["sourceHashes"] = Object.fromEntries(await Promise.all(sources.map(async file => [file, createHash("sha256").update(await readFile(resolve(root, file))).digest("hex")])));
  const save = () => writeFile(resolve(output, "report.json"), JSON.stringify(report, null, 2));
  await save();
  const entry = resolve(output, "entry.tsx"), html = resolve(output, "index.html"), dist = resolve(output, "dist");
  await writeFile(entry, code);
  await writeFile(html, '<!doctype html><html><head><title>100 mixed Canvas cards</title><link rel="icon" href="data:,"><style>html,body,#root,.infinite-canvas{width:100%;height:100%;margin:0}</style></head><body><div id="root"></div><script type="module" src="./entry.tsx"></script></body></html>');
  console.log("Mixed canvas: building production component harness");
  if (process.env.CANVAS_PERFORMANCE_SKIP_BUILD !== "1") await build({ configFile: resolve(root, "apps/product/vite.config.ts"), root: output, base: "/", resolve: { alias: [
    { find: "/src", replacement: resolve(root, "apps/product/src") },
    { find: "react", replacement: dirname(productRequire.resolve("react/package.json")) },
    { find: "react-dom", replacement: dirname(productRequire.resolve("react-dom/package.json")) },
    { find: "@xyflow/react", replacement: dirname(productRequire.resolve("@xyflow/react/package.json")) },
    { find: /^@societas\/scene-core$/, replacement: resolve(root, "packages/scene-core/src/index.ts") },
    { find: /^@societas\/poster-core$/, replacement: resolve(root, "packages/poster-core/src/index.ts") },
  ] }, logLevel: "warn", build: { outDir: dist, emptyOutDir: false, target: "esnext", rollupOptions: { input: html } } });
  const server = createServer(async (request, response) => {
    try {
      const path = decodeURIComponent(new URL(request.url ?? "/", "http://fixture.invalid").pathname), target = resolve(dist, `.${path === "/" ? "/index.html" : path}`);
      if (!target.startsWith(`${dist}${sep}`)) { response.writeHead(403).end(); return; }
      response.writeHead(200, { "content-type": ({ ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" } as Record<string, string>)[extname(target)] ?? "application/octet-stream" }); response.end(await readFile(target));
    } catch { response.writeHead(404).end(); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  let browser: Browser | undefined;
  try {
    const address = server.address(); assert.ok(address && typeof address !== "string");
    const executablePath = process.env.BROWSER_EXECUTABLE_PATH ?? process.env.A26_CHROMIUM_PATH;
    browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
    report["browserVersion"] = browser.version();
    const page = await browser.newPage({ viewport: { width: 1600, height: 1200 } }), errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.getContext;
      (window as BenchmarkWindow).webglRequests = 0;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: unknown[]) { if (/webgl/i.test(String(args[0]))) (window as BenchmarkWindow).webglRequests++; return Reflect.apply(original, this, args) as ReturnType<typeof original>; } as typeof original;
    });
    page.setDefaultTimeout(30_000);
    await page.goto(`http://127.0.0.1:${address.port}`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => (window as BenchmarkWindow).fixtureReady === true);
    await settle(page);
    report["preflight"] = await snapshot(page); report["browserErrors"] = errors; await save();
    await page.screenshot({ path: resolve(output, "preflight.png") });
    assert.deepEqual(errors, [], "The production harness must render without runtime errors");
    await page.locator('.react-flow__node').first().waitFor();
    await page.locator('[data-canvas-initialized="true"]').waitFor({ state: "attached" });
    await page.waitForFunction(() => document.querySelectorAll('.native-artifact-card__snapshot').length === 50 && [...document.querySelectorAll<HTMLImageElement>('.native-artifact-card__snapshot')].every(image => image.complete && image.naturalWidth > 0));
    await settle(page);
    const overview = await snapshot(page); assert.equal(overview.cardCount, 100); assert.equal(overview.fullyVisibleCards, 100); assert.equal(overview.iframeCount, 25); assert.equal(overview.nativeImages, 50); assert.equal(overview.canvasCount, 0); assert.equal(overview.webglRequests, 0);
    report["overview"] = overview;
    await page.screenshot({ path: resolve(output, "100-cards.png") });
    const measurements: unknown[] = [];
    report["measurements"] = measurements;
    const panVisibility: number[] = []; report["panFullyVisibleCards"] = panVisibility;
    for (let trial = 1; trial <= 3; trial++) {
      await page.evaluate(label => (window as BenchmarkWindow).startMeasure(label), `100-visible-pan-${trial}`);
      for (let i = 0; i < 6; i++) {
        await page.mouse.move(1400, 50); await page.mouse.down();
        await page.mouse.move(1500, 75, { steps: 18 });
        const midpoint = await snapshot(page); panVisibility.push(midpoint.fullyVisibleCards); assert.equal(midpoint.fullyVisibleCards, 100);
        await page.mouse.move(1400, 50, { steps: 18 }); await page.mouse.up();
      }
      await settle(page); measurements.push(await finish(page)); await save();
      console.log(`Mixed canvas: overview pointer pan trial ${trial}/3 recorded`);
    }
    console.log("Mixed canvas: overview pointer pan recorded");
    await page.mouse.move(900, 600); await page.mouse.wheel(0, -600); await settle(page);
    const detail = await snapshot(page); assert.ok(detail.cardCount > 0 && detail.cardCount < 100, JSON.stringify(detail)); assert.equal(detail.virtualized, true); assert.equal(detail.webglRequests, 0);
    report["detail"] = detail;
    await page.screenshot({ path: resolve(output, "visible-region.png") });
    const id = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.prototype-frame.poster,.prototype-frame.scene')].find(card => {
      const rect = card.querySelector('.prototype-chrome')?.getBoundingClientRect();
      return rect && rect.left >= 0 && rect.top >= 0 && rect.right + 120 <= innerWidth && rect.bottom + 80 <= innerHeight;
    })?.dataset["prototype"]);
    assert.ok(id, "native pointer drag requires a fully visible header with room for movement");
    const target = page.locator(`[data-prototype="${id}"]`);
    const before = await page.evaluate(id => { const p = (window as BenchmarkWindow).currentState.prototypes.find(p => p.id === id)!; return { x: p.x, y: p.y }; }, id);
    const header = await target.locator('.prototype-chrome').boundingBox(); assert.ok(header);
    await page.evaluate(() => (window as BenchmarkWindow).startMeasure("native-card-pointer-drag"));
    await page.mouse.move(header.x + header.width / 2, header.y + header.height / 2); await page.mouse.down();
    await page.mouse.move(header.x + header.width / 2 + 120, header.y + header.height / 2 + 80, { steps: 45 }); await page.mouse.up();
    await settle(page); measurements.push(await finish(page));
    const after = await page.evaluate(id => (window as BenchmarkWindow).placementMoves.findLast(move => move.id === id), id);
    assert.ok(after && after.x !== before.x && after.y !== before.y, "real pointer drag must send the new placement to its host");
    report["drag"] = { id, before, after };
    assert.deepEqual(errors, []); assert.equal(await page.evaluate(() => (window as BenchmarkWindow).nativeRasterCalls), 0); assert.equal(await page.evaluate(() => (window as BenchmarkWindow).resourceReads), 0);
    Object.assign(report, { status: "measured", measurements, browserErrors: errors, nativeRasterCalls: 0, resourceReads: 0,
      interpretation: "Frame statistics describe this host's warm-cache production component path, not an SLA or native editor/rasterizer benchmark. RAF gaps include browser input scheduling and OS contention; no speedup is claimed without a comparison baseline." });
    await save();
    console.log(`Mixed canvas measured: ${resolve(output, "report.json")}`);
  } catch (error) { Object.assign(report, { status: "failed", error: error instanceof Error ? error.stack : String(error) }); await save(); throw error; }
  finally { await browser?.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
}
async function settle(page: Page) { await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))); }
async function snapshot(page: Page) {
  return page.evaluate(() => ({ cardCount: document.querySelectorAll('[data-prototype]').length, nativeImages: document.querySelectorAll('.native-artifact-card__snapshot').length,
    fullyVisibleCards: [...document.querySelectorAll('[data-prototype]')].filter(card => { const rect = card.getBoundingClientRect(); return rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight; }).length,
    iframeCount: document.querySelectorAll('iframe').length, canvasCount: document.querySelectorAll('canvas').length, webglRequests: (window as BenchmarkWindow).webglRequests,
    virtualized: document.querySelector('[data-canvas-virtualization-enabled]')?.getAttribute('data-canvas-virtualization-enabled') === 'true', viewport: (window as BenchmarkWindow).currentState.viewport }));
}
async function finish(page: Page) {
  const raw = await page.evaluate(() => (window as BenchmarkWindow).stopMeasure());
  const frames = [...raw.frames].sort((a, b) => a - b), percentile = (p: number) => +(frames[Math.min(frames.length - 1, Math.floor(frames.length * p))] ?? 0).toFixed(2);
  return { label: raw.label, durationMs: +raw.durationMs.toFixed(2), frames: frames.length, estimatedFps: +(frames.length * 1000 / raw.durationMs).toFixed(2), medianFrameMs: percentile(.5), p95FrameMs: percentile(.95), p99FrameMs: percentile(.99), maxFrameMs: percentile(1), framesOver33ms: frames.filter(value => value > 33.4).length,
    longTasks: raw.longTasks.length, longTaskTotalMs: +raw.longTasks.reduce((sum, task) => sum + task.duration, 0).toFixed(2), maxLongTaskMs: Math.max(0, ...raw.longTasks.map(task => task.duration)) };
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
