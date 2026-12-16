import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { expect, it, onTestFinished } from "vitest";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");

it("shows actual recent canvas content, opens inert thumbnails, and loads only visible saved previews", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const webHtml = `<!doctype html><html><head><style>
    *{box-sizing:border-box}body{margin:0;background:#f3f0e8;color:#183a30;font:22px system-ui}nav{display:flex;justify-content:space-between;padding:35px 64px;border-bottom:1px solid #cfd8cd}nav strong{letter-spacing:.12em}main{padding:70px 64px;display:grid;grid-template-columns:1.2fr 1fr;gap:50px}small{letter-spacing:.16em;font-size:16px}h1{font-size:88px;letter-spacing:-5px;line-height:1;margin:20px 0}p{color:#637469;line-height:1.5}button{padding:19px 32px;background:#204b38;color:white;border:0;border-radius:30px;font:20px system-ui}.plant{display:grid;place-items:center;background:#cfddbc;border-radius:160px 160px 24px 24px;font-size:130px}.plant span{font-size:150px}
    </style></head><body><nav><strong>BLOOM</strong><span>Plants · Our story · Your space</span></nav><main><section><small>GOOD THINGS GROW HERE</small><h1>Bring home a little green.</h1><p>Thoughtfully grown plants for a slower, brighter everyday.</p><button id="shop">Find your plant</button></section><div class="plant"><span>✿</span></div></main><script>document.getElementById('shop').onclick=function(){this.textContent='Thumbnail was clicked'}</script></body></html>`;
  const mobileHtml = (title: string, color: string, index: number) => `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>
    *{box-sizing:border-box}body{margin:0;background:${color};color:#193d31;font:18px system-ui}main{padding:52px 26px}small{font-size:11px;letter-spacing:.16em}h1{font-size:38px;line-height:1.08;letter-spacing:-1.5px;margin:20px 0}p{line-height:1.5;color:#637469}.hero{background:#d4e6ac;border-radius:24px;padding:26px;margin:30px 0}.hero b{font-size:58px;letter-spacing:-3px}.row{padding:21px 0;border-bottom:1px solid #cdd9c6}button{width:100%;padding:18px;border:0;border-radius:18px;background:#234e3b;color:white;font:600 15px system-ui}
    </style></head><body><main><small>POCKET PLANNER · 0${index}</small><h1>${title}</h1><p>One calm step at a time.</p><div class="hero"><small>YOUR DAILY FOCUS</small><div><b>03</b> priorities</div></div><button>Start a thoughtful day</button><div class="row">Morning walk</div><div class="row">Make something useful</div><div class="row">A moment to recharge</div></main></body></html>`;
  const htmlDocument = (id: string, name: string, preset: string, files: Array<{ path: string; content: string }>) => ({
    schemaVersion: 1, kind: "html", prototypeId: id, name, preset, purpose: "design", entrypoint: "index.html",
    defaultViewport: preset === "mobile" ? { width: 390, height: 844 } : { width: 1280, height: 800 },
    createdAt: "2026-09-15T08:00:00.000Z", updatedAt: "2026-09-15T08:00:00.000Z",
    // Read the real sandboxed child DOM without reloading srcdoc to attach CDP.
    files: files.map(file => ({ ...file, content: `${file.content}<script>function report(){if(innerWidth===0||innerHeight===0){requestAnimationFrame(report);return}top.postMessage({type:'thumbnail-fixture-rendered',heading:document.querySelector('h1')?.textContent,width:innerWidth,height:innerHeight},'*')}requestAnimationFrame(report);document.querySelector('button')?.addEventListener('click',()=>top.postMessage({type:'thumbnail-fixture-clicked'},'*'))</script>` })),
  });
  const documents = [
    htmlDocument("bloom", "Bloom plant shop", "web", [{ path: "index.html", content: webHtml }]),
    htmlDocument("planner", "Pocket Planner", "mobile", [
      { path: "index.html", content: mobileHtml("Make room for a good day.", "#f3f5ed", 1) },
      { path: "02-today.html", content: mobileHtml("Today, at your own pace.", "#e9efe2", 2) },
      { path: "03-progress.html", content: mobileHtml("Look how far you have come.", "#f5f0e5", 3) },
      { path: "04-settings.html", content: mobileHtml("Your preferences.", "#f5f0e5", 4) },
    ]),
  ];
  const code = `import React,{useReducer,useState}from'react';import{createRoot}from'react-dom/client';
    import{IntentEntry}from'/src/client/App.tsx';import{createInitialWorkspaceState,workspaceReducer}from'/src/client/workspace-state.ts';
    import{prototypeFromRevisionResponse}from'/src/client/product-adapter.ts';import'/src/client/styles.css';
    const documents=${JSON.stringify(documents)};
    const fromDocument=document=>prototypeFromRevisionResponse({revisionId:'revision-'+document.prototypeId,revisionNumber:1,status:'draft',document});
    const ui={id:'city-guide',title:'City Guide',kind:'mobile',status:'draft',x:0,y:0,version:1,locked:false,activePageId:'explore',defaultViewport:{width:390,height:844},pages:['explore','saved','journeys','settings'].map((id,index)=>({id,name:id,width:390,height:844,background:'#edf1fb',nodes:[
      {id:id+'-title',kind:'text',label:'Page title',x:26,y:58,width:338,height:104,fill:'transparent',color:'#1e2a59',text:['A better way to explore.','Your favorite places.','Every journey matters.','Your travel settings.'][index],fontSize:38},
      {id:id+'-hero',kind:'shape',label:'Destination card',x:26,y:206,width:338,height:248,fill:['#c1c9f0','#d6c6ef','#bdd7e8','#e3d7ed'][index],color:'#283568',borderRadius:24},
      {id:id+'-destination',kind:'text',label:'Destination',x:46,y:372,width:286,height:58,fill:'transparent',color:'#283568',text:['Hidden corners','Weekend favorites','The scenic route','Travel your way'][index],fontSize:25},
      {id:id+'-action',kind:'component',controlType:'button',label:'Explore nearby',x:26,y:500,width:338,height:58,fill:'#344b9a',color:'#ffffff',text:'Explore nearby',fontSize:18},
      {id:id+'-detail',kind:'text',label:'Detail',x:26,y:620,width:320,height:74,fill:'transparent',color:'#697397',text:'Small discoveries. Memorable days.',fontSize:21}
    ]}))};
    const diagram={id:'architecture',title:'Shipping architecture',kind:'diagram',status:'draft',x:0,y:0,version:1,locked:false,width:960,height:620,diagramType:'architecture',nodes:[
      {id:'client',semanticType:'service',label:'Web storefront',x:60,y:94,width:230,height:104,shape:'rounded',fill:'#e5effc',stroke:'#738fc3',color:'#234776'},
      {id:'api',semanticType:'service',label:'Order API',x:360,y:94,width:230,height:104,shape:'rounded',fill:'#e6f5e8',stroke:'#72a782',color:'#2f6242'},
      {id:'database',semanticType:'database',label:'Orders database',x:666,y:94,width:230,height:104,shape:'database',fill:'#fff2d9',stroke:'#c9a060',color:'#755022'},
      {id:'queue',semanticType:'service',label:'Delivery worker',x:360,y:372,width:230,height:104,shape:'rounded',fill:'#f0e8fb',stroke:'#a58ac5',color:'#60437f'}
    ],edges:[{id:'request',sourceId:'client',targetId:'api',kind:'flow',label:'HTTPS'},{id:'query',sourceId:'api',targetId:'database',kind:'dependency',label:'SQL'},{id:'delivery',sourceId:'api',targetId:'queue',kind:'flow',label:'Dispatch'}]};
    const snapshot=(projectId,prototypes)=>({projectId,projectName:projectId,intent:'',prototypes,conversations:[]});
    const saved={web:snapshot('web',[fromDocument(documents[0])]),mobile:snapshot('mobile',[fromDocument(documents[1])]),diagram:snapshot('diagram',[diagram]),broken:snapshot('broken',[fromDocument({...documents[0],prototypeId:'broken',files:[{path:'index.html',content:"<h1>Broken app</h1><script>throw new Error('Thumbnail fixture startup failure')</script>"}]})])};
    const sessions=[['web','Bloom plant shop',1],['mobile','Pocket Planner design',1],['diagram','Shipping architecture',1],['active','City Guide · unsaved work',1],['empty','A new idea',0],['error','Unavailable workspace',1]].map(([sessionId,title,prototypeCount])=>({sessionId,title,prototypeCount,updatedAt:'2026-09-15T08:00:00.000Z'}));
    window.previewRequests=[];window.openedSessions=[];window.renderedDocuments=[];window.thumbnailClicks=0;
    window.addEventListener('message',event=>{if(event.data?.type==='thumbnail-fixture-rendered')window.renderedDocuments.push(event.data);if(event.data?.type==='thumbnail-fixture-clicked')window.thumbnailClicks++});
    const loadSessionPreview=async sessionId=>{window.previewRequests.push(sessionId);if(sessionId==='error')throw Error('Fixture workspace unavailable');if(sessionId==='delayed')return new Promise(resolve=>{window.resolveDelayed=()=>resolve(snapshot('delayed',[fromDocument({...documents[0],files:[{path:'index.html',content:'<h1>Stale response</h1>'}]} )]))});return saved[sessionId]};
    function Test(){const[state,dispatch]=useReducer(workspaceReducer,createInitialWorkspaceState(snapshot('active',[ui]))),[recent,setRecent]=useState(sessions),[active,setActive]=useState('active');
      const [images,setImages]=useState([]),[purpose,setPurpose]=useState('auto');
      window.setRecentSessions=setRecent;window.useCurrentWorkspaceFallback=()=>{setRecent(undefined);setActive(undefined)};
      window.simulateFailedInitialGeneration=()=>{dispatch({type:'newSession'});dispatch({type:'sessionLoaded',snapshot:{...saved.web,projectId:'active',boardId:'web',prototypes:[{...ui,id:'failed-generation',status:'failed'}]}});setRecent([sessions[0]]);setActive('web')};
      return React.createElement(IntentEntry,{state,dispatch,sessions:recent,activeSessionId:active,loadSessionPreview,onCreate:event=>event.preventDefault(),onOpenSession:id=>window.openedSessions.push(id),authUser:{displayName:'Canvas designer',email:'designer@example.com'},images,onImagesChange:setImages,purpose,onPurposeChange:setPurpose})}
    createRoot(window.document.getElementById('root')).render(React.createElement(Test));`;
  const cacheRoot = resolve(root, "node_modules/.cache/canvas-thumbnail-tests");
  mkdirSync(cacheRoot, { recursive: true });
  const cacheDir = mkdtempSync(resolve(cacheRoot, "vite-"));
  onTestFinished(() => {
    if (dirname(cacheDir) !== cacheRoot) throw new Error("Vite test cache escaped its cleanup directory.");
    rmSync(cacheDir, { recursive: true, force: true });
  });
  const vite = await createServer({ root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
    optimizeDeps: { entries: ["src/client/App.tsx"], include: ["react-dom/client"] },
    plugins: [{ name: "canvas-thumbnail-test", resolveId(id) { if (id === "virtual:thumbnail-test") return "\0thumbnail-test"; }, load(id) { if (id === "\0thumbnail-test") return code; },
      configureServer(server) { server.middlewares.use(async (request, response, next) => {
        if (request.url !== "/test") return next();
        response.setHeader("content-type", "text/html"); response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><title>Canvas thumbnails</title></head><body><div id="root"></div><script type="module" src="/@id/virtual:thumbnail-test"></script></body></html>'));
      }); } }], server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } });
  await vite.listen();
  // The virtual entry is absent from index.html. Prepare its static imports
  // before navigation so the browser timeout measures a ready fixture.
  try {
    await vite.transformRequest("virtual:thumbnail-test");
    await vite.waitForRequestsIdle();
    const optimizer = vite.environments["client"]!.depsOptimizer;
    await optimizer?.scanProcessing;
    await Promise.all(optimizer?.metadata.depInfoList.map(dependency => dependency.processing) ?? []);
  } catch (error) { await vite.close(); throw error; }
  const address = vite.httpServer!.address(); if (!address || typeof address === "string") throw new Error("Test server has no port");
  const executablePath = process.env["BROWSER_EXECUTABLE_PATH"] || undefined;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }).catch(async (error: unknown) => { await vite.close(); throw error; });
  const output = resolve(root, "../../output/playwright/canvas-thumbnails"); mkdirSync(output, { recursive: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    page.on("console", (message: { type(): string; text(): string }) => { if (message.type() === "error") errors.push(message.text()); });
    await page.goto(`http://127.0.0.1:${address.port}/test`);
    const cards = page.locator(".home-recent-card");
    await cards.first().waitFor({ timeout: 20_000 }).catch((error: unknown) => { throw new Error(`${String(error)}\n${errors.join("\n")}`); });
    const expectHtmlPreview = async (cardIndex: number, pageIndex: number, heading: string, minimumReports = 1) => {
      const host = cards.nth(cardIndex).locator("iframe").nth(pageIndex);
      await host.waitFor();
      await page.waitForFunction(({ heading, minimumReports }: { heading: string; minimumReports: number }) => {
        const reports = (window as Window & { renderedDocuments?: Array<{ heading: string }> }).renderedDocuments ?? [];
        return reports.filter(report => report.heading === heading).length >= minimumReports;
      }, { heading, minimumReports }, { timeout: 15_000 }).catch(async (error: unknown) => {
        await page.screenshot({ path: resolve(output, "thumbnail-diagnostic.png"), animations: "disabled" });
        throw new Error(`${String(error)}\n${errors.join("\n")}\n${await cards.nth(cardIndex).innerText()}`);
      });
    };
    await expectHtmlPreview(0, 0, "Bring home a little green.");
    await expectHtmlPreview(1, 0, "Make room for a good day.");
    await expectHtmlPreview(1, 1, "Today, at your own pace.");
    await expectHtmlPreview(1, 2, "Look how far you have come.");
    expect(await page.evaluate("window.renderedDocuments.map(({heading,width,height})=>({heading,width,height})).sort((a,b)=>a.heading.localeCompare(b.heading))")).toEqual([
      { heading: "Bring home a little green.", width: 1280, height: 800 },
      { heading: "Look how far you have come.", width: 390, height: 844 },
      { heading: "Make room for a good day.", width: 390, height: 844 },
      { heading: "Today, at your own pace.", width: 390, height: 844 },
    ]);
    expect(await cards.nth(1).locator("iframe").count()).toBe(3);
    const mobileCoverGeometry = await cards.nth(1).locator(".recent-card-preview").evaluate((cover: HTMLElement) => {
      const bounds = cover.getBoundingClientRect();
      const screens = [...cover.querySelectorAll<HTMLElement>(".recent-card-preview-page")].map((screen) => {
        const rect = screen.getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom, left: rect.left, width: rect.width, layer: Number(getComputedStyle(screen).zIndex) };
      });
      return { top: bounds.top, bottom: bounds.bottom, height: bounds.height, screens };
    });
    expect(mobileCoverGeometry.height).toBeGreaterThanOrEqual(200);
    expect(mobileCoverGeometry.screens[0]!.width).toBeGreaterThan(160);
    expect(mobileCoverGeometry.screens[0]!.top).toBeGreaterThan(mobileCoverGeometry.top);
    expect(mobileCoverGeometry.screens[0]!.bottom).toBeGreaterThan(mobileCoverGeometry.bottom);
    expect(mobileCoverGeometry.screens[1]!.left).toBeGreaterThan(mobileCoverGeometry.screens[0]!.left);
    expect(mobileCoverGeometry.screens[0]!.layer).toBeGreaterThan(mobileCoverGeometry.screens[1]!.layer);
    const webCoverGeometry = await cards.nth(0).locator(".recent-card-preview").evaluate((cover: HTMLElement) => {
      const bounds = cover.getBoundingClientRect();
      const screen = cover.querySelector("iframe")!.getBoundingClientRect();
      return { cover: { top: bounds.top, bottom: bounds.bottom, left: bounds.left, right: bounds.right }, screen: { top: screen.top, bottom: screen.bottom, left: screen.left, right: screen.right } };
    });
    expect(webCoverGeometry.screen.top).toBeGreaterThan(webCoverGeometry.cover.top);
    expect(webCoverGeometry.screen.bottom).toBeLessThan(webCoverGeometry.cover.bottom);
    expect(webCoverGeometry.screen.left).toBeGreaterThan(webCoverGeometry.cover.left);
    expect(webCoverGeometry.screen.right).toBeLessThan(webCoverGeometry.cover.right);
    await cards.nth(2).locator("img").waitFor();
    expect(await cards.nth(2).locator("img").evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth > 0)).toBe(true);
    expect(decodeURIComponent(await cards.nth(2).locator("img").getAttribute("src"))).toContain("Orders database");
    await cards.nth(3).frameLocator("iframe").first().getByText("A better way to explore.", { exact: true }).waitFor();
    await cards.nth(3).frameLocator("iframe").nth(1).getByText("Your favorite places.", { exact: true }).waitFor();
    await cards.nth(3).frameLocator("iframe").nth(2).getByText("Every journey matters.", { exact: true }).waitFor();
    expect(await cards.nth(3).locator("iframe").count()).toBe(3);
    expect(await cards.count()).toBe(4);
    expect(await page.evaluate("window.previewRequests.includes('error')")).toBe(false);
    await page.screenshot({ path: resolve(output, "desktop-recent.png"), animations: "disabled" });
    await page.getByRole("button", { name: "查看全部", exact: true }).click();
    await expect.poll(() => cards.count()).toBe(6);
    expect(await cards.nth(4).locator(".recent-card-preview").innerText()).toContain("尚未生成 · 继续创作");
    await cards.nth(5).getByText("预览暂不可用", { exact: true }).waitFor();
    expect((await page.evaluate("window.previewRequests")).sort()).toEqual(["diagram", "error", "mobile", "web"]);
    expect(await cards.locator("iframe").evaluateAll((frames: HTMLIFrameElement[]) => frames.every(frame => frame.tabIndex === -1 && frame.inert && getComputedStyle(frame).pointerEvents === "none" && frame.getAttribute("sandbox")?.includes("allow-forms") === true))).toBe(true);
    await page.screenshot({ path: resolve(output, "desktop-library.png"), animations: "disabled" });
    await page.getByRole("button", { name: "首页", exact: true }).click();

    const requestsBeforeTyping = await page.evaluate("window.previewRequests.slice()");
    const rendersBeforeTyping = await page.evaluate("window.renderedDocuments.length");
    await page.getByRole("textbox", { name: "Creation prompt", exact: true }).fill("A new creative brief");
    expect(await page.evaluate("window.previewRequests")).toEqual(requestsBeforeTyping);
    expect(await page.evaluate("window.renderedDocuments.length")).toBe(rendersBeforeTyping);
    const thumbnailBounds = await cards.first().locator(".recent-card-preview").boundingBox();
    if (!thumbnailBounds) throw new Error("The web thumbnail is not visible");
    await page.mouse.click(thumbnailBounds.x + thumbnailBounds.width / 2, thumbnailBounds.y + thumbnailBounds.height / 2);
    expect(await page.evaluate("window.openedSessions")).toEqual(["web"]);
    expect(await page.evaluate("window.thumbnailClicks")).toBe(0);

    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    mobile.on("pageerror", (error: Error) => errors.push(error.message));
    await mobile.goto(`http://127.0.0.1:${address.port}/test`);
    const mobileCards = mobile.locator(".home-recent-card");
    await mobileCards.first().waitFor();
    expect(await mobile.evaluate("window.previewRequests.includes('error')")).toBe(false);
    await mobileCards.first().scrollIntoViewIfNeeded();
    await mobileCards.first().locator("iframe").waitFor();
    await mobile.waitForFunction("window.renderedDocuments.some(report=>report.heading==='Bring home a little green.')");
    expect(await mobile.evaluate("window.innerWidth")).toBe(390);
    expect(await mobile.locator(".home-main").evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth)).toBe(true);
    const mobileBounds = await mobileCards.first().locator(".recent-card-preview").boundingBox();
    expect(mobileBounds?.width).toBeGreaterThan(250);
    expect((mobileBounds?.x ?? 0) + (mobileBounds?.width ?? 0)).toBeLessThanOrEqual(390);
    await mobile.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await mobile.screenshot({ path: resolve(output, "mobile-recent.png"), animations: "disabled" });
    await mobileCards.nth(1).scrollIntoViewIfNeeded();
    await mobileCards.nth(1).locator("iframe").first().waitFor();
    await mobile.waitForFunction("window.renderedDocuments.some(report=>report.heading==='Make room for a good day.')");
    const phoneCover = await mobileCards.nth(1).locator(".recent-card-preview").boundingBox();
    const phoneScreen = await mobileCards.nth(1).locator("iframe").first().boundingBox();
    expect(phoneScreen?.width).toBeGreaterThan(160);
    expect((phoneScreen?.y ?? 0) + (phoneScreen?.height ?? 0)).toBeGreaterThan((phoneCover?.y ?? 0) + (phoneCover?.height ?? 0));
    await mobile.screenshot({ path: resolve(output, "mobile-phone-cover.png"), animations: "disabled" });
    await mobile.getByRole("button", { name: "查看全部", exact: true }).click();
    await mobileCards.nth(5).scrollIntoViewIfNeeded();
    await mobileCards.nth(5).getByText("预览暂不可用", { exact: true }).waitFor();
    expect(await mobile.evaluate("window.previewRequests.filter(id=>id==='error').length")).toBe(1);
    await mobile.close();

    // Switching recent sessions while a request is pending must not show its old result.
    await page.evaluate("window.setRecentSessions([{sessionId:'delayed',title:'Delayed workspace',prototypeCount:1,updatedAt:'2026-09-15T08:00:00.000Z'}])");
    await page.waitForFunction("typeof window.resolveDelayed === 'function'");
    await page.evaluate("window.setRecentSessions([{sessionId:'web',title:'Bloom plant shop',prototypeCount:1,updatedAt:'2026-09-15T08:00:00.000Z'}])");
    await expectHtmlPreview(0, 0, "Bring home a little green.", 2);
    await page.evaluate("window.resolveDelayed()");
    await expectHtmlPreview(0, 0, "Bring home a little green.", 2);
    expect(await cards.count()).toBe(1);
    expect(await cards.first().locator(".recent-card-copy strong").innerText()).toBe("Bloom plant shop");

    // A locally open workspace remains previewable without saved-session metadata.
    const fallbackRequests = await page.evaluate("window.previewRequests.slice()");
    await page.evaluate("window.useCurrentWorkspaceFallback()");
    await cards.first().frameLocator("iframe").first().getByText("A better way to explore.", { exact: true }).waitFor();
    expect(await page.evaluate("window.previewRequests")).toEqual(fallbackRequests);

    const requestsBeforeFailedGeneration = await page.evaluate("window.previewRequests.slice()");
    await page.evaluate("window.simulateFailedInitialGeneration()");
    await expectHtmlPreview(0, 0, "Bring home a little green.", 3);
    expect(await page.evaluate("window.previewRequests")).toEqual(requestsBeforeFailedGeneration);
    expect(errors).toEqual([]);

    await page.evaluate("window.setRecentSessions([{sessionId:'broken',title:'Broken app',prototypeCount:1,updatedAt:'2026-09-15T08:00:00.000Z'}])");
    await cards.first().getByText("预览暂不可用", { exact: true }).waitFor();
    expect(errors.filter(error => !error.includes("Thumbnail fixture startup failure"))).toEqual([]);
  } finally { await browser.close(); await vite.close(); }
}, 120_000);
