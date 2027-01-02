import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createIsolatedBrowserViteCache, startWarmBrowserViteServer } from "../test/browser-vite-harness";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");

const fixture = `import React,{useReducer,useState}from'react';import{createRoot}from'react-dom/client';
  import{HomePage}from'/src/client/HomePage.tsx';import{createInitialWorkspaceState,workspaceReducer}from'/src/client/workspace-state.ts';
  import{createMobilePrototype,createWebPrototype,createDiagramPrototype}from'/src/client/model.ts';import'/src/client/styles.css';
  const anchor={x:0,y:0};
  const mobile=id=>createMobilePrototype(id,'A thoughtful daily planner',anchor,0,4);
  const web=id=>createWebPrototype(id,'A useful product website',anchor,0,4);
  const diagram=id=>createDiagramPrototype(id,'Application architecture',anchor);
  const content={active:[mobile('active-mobile')],web:[web('web-page')],diagram:[diagram('diagram-page')],empty:[],mixed:[mobile('mixed-mobile'),web('mixed-web')],notes:[web('notes-page')],'hidden-app':[mobile('travel-mobile')],'hidden-diagram':[diagram('payment-diagram')]};
  content['architecture-mixed']=[diagram('architecture-cover'),diagram('architecture-runtime'),diagram('architecture-sandbox'),diagram('architecture-security'),web('stride-web'),web('studio-web'),mobile('fieldnotes-mobile')];
  // Controlled library metadata fixtures; native editing is exercised separately.
  content.poster=[{id:'poster-artifact',kind:'poster',status:'draft'}];content.scene=[{id:'scene-artifact',kind:'scene',status:'draft'}];
  const snapshot=(sessionId,prototypes)=>({projectId:'workspace-a',boardId:sessionId,projectName:'Personal workspace',intent:'',prototypes,conversations:[]});
  const sessions=[['active','给我创建一个任务 App的设计稿',1],['web','Mobile App 产品网站',1],['diagram','Cloud deployment',1],['empty','还没有生成的想法',0],['mixed','Mixed mobile and website',2],['notes','Team knowledge base',1],['hidden-app','第七个 · 旅行计划',1],['hidden-diagram','第八个 · 支付架构',1],['unavailable','第九个 · 暂时不可用',1]].map(([sessionId,title,prototypeCount])=>({sessionId,title,prototypeCount,updatedAt:'2026-09-15T08:00:00.000Z'}));
  window.previewRequests=[];window.pendingPreviews=[];window.openedSessions=[];window.created=[];window.uploads=[];window.settingsOpened=0;window.deletedSessions=[];window.deleteRequests=[];
  window.releasePreviews=()=>{window.deferHidden=false;window.pendingPreviews.splice(0).forEach(resolve=>resolve())};
  const loadSessionPreview=async sessionId=>{window.previewRequests.push(sessionId);if(window.deferHidden&&['hidden-app','hidden-diagram','unavailable'].includes(sessionId))await new Promise(resolve=>window.pendingPreviews.push(resolve));if(sessionId==='unavailable'&&!window.recoverUnavailable)throw Error('Saved workspace temporarily unavailable');return snapshot(sessionId,sessionId==='unavailable'?[web('recovered-web')]:content[sessionId])};
  const upload=file=>new Promise(resolve=>window.uploads.push({name:file.name,finish:()=>resolve({revisionId:'uploaded:'+file.name})}));
  function Test(){const[state,dispatch]=useReducer(workspaceReducer,createInitialWorkspaceState(snapshot('active',content.active))),[actor,setActor]=useState('actor-a'),[workspace,setWorkspace]=useState('workspace-a'),[libraryScope,setLibraryScope]=useState(undefined),[recent,setRecent]=useState(sessions),[images,setImages]=useState([]),[busy,setBusy]=useState(false),[purpose,setPurpose]=useState('auto');
    window.setIdentity=(nextActor,nextWorkspace)=>{setActor(nextActor);setWorkspace(nextWorkspace)};
    window.setLibraryScope=setLibraryScope;
    window.setRecentSessions=setRecent;
    window.finishActiveInBackground=()=>{content.active=[web('completed-web')];dispatch({type:'returnHome'});dispatch({type:'sessionLoaded',snapshot:snapshot('active',[{...mobile('stale-placeholder'),status:'interrupted'}])});setRecent([{sessionId:'active',title:'Completed while away',prototypeCount:1,updatedAt:'2026-11-02T10:00:00Z'}])};
    window.showArchitectureMixedCanvas=()=>setRecent([{sessionId:'architecture-mixed',title:'Microsoft 365 Copilot · Runtime 与沙箱容器架构',prototypeCount:7,updatedAt:'2026-09-15T08:00:00.000Z'}]);
    return React.createElement(HomePage,{state:{...state,projectId:workspace},dispatch,sessions:recent,activeSessionId:'active',loadSessionPreview,libraryScope,
      authUser:{actorId:actor,email:actor+'@example.com',displayName:'Canvas designer',authMethod:'development'},
      onCreate:event=>{event.preventDefault();window.created.push({intent:state.intent,images:images.map(image=>image.revisionId),purpose})},
      onDeleteSession:async id=>{window.deleteRequests.push(id);if(window.deferDelete)await new Promise(resolve=>window.finishDelete=resolve);if(window.deleteError)throw Error(window.deleteError);window.deletedSessions.push(id);setRecent(items=>items.filter(item=>item.sessionId!==id))},
      onOpenSession:id=>window.openedSessions.push(id),onOpenSettings:()=>window.settingsOpened++,modelConfigured:true,
      images,onImagesChange:setImages,imagesBusy:busy,onImagesBusyChange:setBusy,imageUpload:upload,purpose,onPurposeChange:setPurpose})}
  createRoot(document.getElementById('root')).render(React.createElement(Test));`;

describe("home canvas library in the browser", () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const cacheRoot = resolve(root, "node_modules/.cache/home-page-tests");
  let cleanupCache: (() => void) | undefined;
  let vite: ViteDevServer;
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  let url: string;

  beforeAll(async () => {
    const { cacheDir, cleanup } = createIsolatedBrowserViteCache(cacheRoot);
    cleanupCache = cleanup;
    vite = await startWarmBrowserViteServer({
      root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
      plugins: [{
        name: "home-page-behavior-test",
        resolveId(id) { if (id === "virtual:home-page-test") return "\0home-page-test"; },
        load(id) { if (id === "\0home-page-test") return fixture; },
        configureServer(server) {
          server.middlewares.use(async (request, response, next) => {
            if (request.url !== "/test") return next();
            response.setHeader("content-type", "text/html");
            response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><title>Canvas home behavior</title></head><body><div id="root"></div><script type="module" src="/@id/virtual:home-page-test"></script></body></html>'));
          });
        },
      }],
      server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
    }, ["virtual:home-page-test"]);
    const address = vite.httpServer!.address();
    if (!address || typeof address === "string") throw new Error("The home test server has no port.");
    url = `http://127.0.0.1:${address.port}/test`;
    const executablePath = process.env["BROWSER_EXECUTABLE_PATH"] || undefined;
    browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  }, 60_000);

  it("loads completed artifacts when the active workspace still contains a recovery placeholder", async () => {
    const page = await browser.newPage();
    try {
      await page.goto(url);
      await page.locator(".home-recent-card").first().waitFor();
      await page.evaluate("window.finishActiveInBackground()");
      await page.getByRole("button", { name: "筛选作品类型" }).click();
      await page.getByRole("button", { name: "网站", exact: true }).click();
      await expect.poll(() => page.locator(".home-recent-card").textContent()).toContain("Completed while away");
      await expect.poll(() => page.evaluate("window.previewRequests.includes('active')")).toBe(true);
      await page.locator(".home-recent-card").scrollIntoViewIfNeeded();
      await page.locator(".home-recent-card iframe").waitFor();
    } finally { await page.close(); }
  }, 30_000);

  afterAll(async () => {
    await browser?.close();
    await vite?.close();
    cleanupCache?.();
  }, 30_000);

  it.each([{ width: 1440, height: 900 }, { width: 390, height: 844 }])("distinguishes unfinished tasks and filters native artifacts at $width px", async viewport => {
    const page = await browser.newPage({ viewport });
    try {
      await page.goto(url);
      await page.locator(".home-recent-card").first().waitFor();
      await page.evaluate(`window.setRecentSessions([
        {sessionId:'failed',title:'Failed request',prototypeCount:0,generationActivity:{running:0,interrupted:0,failed:1}},
        {sessionId:'poster',title:'Campaign poster',prototypeCount:1},
        {sessionId:'interrupted',title:'Interrupted request',prototypeCount:0,generationActivity:{running:0,interrupted:1,failed:0}},
        {sessionId:'scene',title:'Living room scene',prototypeCount:1,generationActivity:{running:0,interrupted:0,failed:1}},
        {sessionId:'running',title:'Running request',prototypeCount:0,generationActivity:{running:1,interrupted:0,failed:0}}
      ].map(item=>({...item,updatedAt:'2026-11-02T10:00:00Z'})))`);
      await page.getByRole("button", { name: "查看全部", exact: true }).click();
      const card = (title: string) => page.locator(".home-recent-card").filter({ has: page.getByText(title, { exact: true }) });
      await expect.poll(() => card("Failed request").textContent()).toContain("生成失败");
      expect(await card("Failed request").textContent()).not.toContain("尚未生成");
      expect(await card("Interrupted request").textContent()).toContain("已中断");
      expect(await card("Running request").textContent()).toContain("正在生成");
      const geometry = await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>(".home-project"), project => {
        const preview = project.querySelector<HTMLElement>(".recent-card-preview")!.getBoundingClientRect();
        const title = project.querySelector<HTMLElement>(".recent-card-copy strong")!.getBoundingClientRect();
        const meta = project.querySelector<HTMLElement>(".recent-card-meta")!.getBoundingClientRect();
        const actions = project.querySelector<HTMLElement>(".home-project-actions")!.getBoundingClientRect();
        const activity = project.querySelector<HTMLElement>(".recent-card-activity")?.getBoundingClientRect();
        return {
          previewTop: preview.top,
          previewHeight: preview.height,
          titleTop: title.top,
          metaBottom: meta.bottom,
          actionsTop: actions.top,
          actionsBottom: actions.bottom,
          activityInsidePreview: activity === undefined ? true : activity.top >= preview.top && activity.bottom <= preview.bottom && activity.left >= preview.left && activity.right <= preview.right,
        };
      }));
      expect(geometry).toHaveLength(5);
      for (const item of geometry) {
        expect(Math.abs(item.previewHeight - geometry[0]!.previewHeight)).toBeLessThanOrEqual(1);
        expect(item.actionsTop).toBeGreaterThanOrEqual(item.previewTop + item.previewHeight - 1);
        expect(Math.abs(item.actionsTop - item.titleTop)).toBeLessThanOrEqual(8);
        expect(item.activityInsidePreview).toBe(true);
      }
      if (viewport.width >= 941) {
        // Cards in the same row must share identical preview, title, metadata, and action alignment.
        expect(Math.abs(geometry[0]!.titleTop - geometry[1]!.titleTop)).toBeLessThanOrEqual(1);
        expect(Math.abs(geometry[0]!.titleTop - geometry[2]!.titleTop)).toBeLessThanOrEqual(1);
        expect(Math.abs(geometry[0]!.metaBottom - geometry[1]!.metaBottom)).toBeLessThanOrEqual(1);
        expect(Math.abs(geometry[0]!.actionsTop - geometry[1]!.actionsTop)).toBeLessThanOrEqual(1);
        expect(Math.abs(geometry[3]!.titleTop - geometry[4]!.titleTop)).toBeLessThanOrEqual(1);
        expect(Math.abs(geometry[3]!.actionsTop - geometry[4]!.actionsTop)).toBeLessThanOrEqual(1);
      }
      await card("Failed request").click();
      expect(await page.evaluate("window.openedSessions")).toEqual(["failed"]);
      await page.getByRole("button", { name: "海报", exact: true }).click();
      await expect.poll(() => page.locator(".home-recent-card").count()).toBe(1);
      expect(await page.locator(".home-recent-card").textContent()).toContain("Campaign poster");
      await page.getByRole("button", { name: "3D 场景", exact: true }).click();
      await expect.poll(() => page.locator(".home-recent-card").textContent()).toContain("Living room scene");
      expect(await page.locator(".home-recent-card").textContent()).not.toContain("尚未生成");
      expect(await page.evaluate("document.documentElement.scrollWidth <= innerWidth")).toBe(true);
      await page.getByRole("button", { name: "全部", exact: true }).click();
      const screenshots = resolve(root, "../../output/playwright");
      mkdirSync(screenshots, { recursive: true });
      await page.screenshot({ path: resolve(screenshots, `canvas-task-library-${viewport.width}.png`) });
    } finally { await page.close(); }
  }, 60_000);

  it.each([{ width: 1440, height: 900 }, { width: 390, height: 844 }, { width: 667, height: 320 }])("confirms empty canvas deletion, handles failure, and keeps controls usable at $width px", async viewport => {
    const page = await browser.newPage({ viewport, reducedMotion: "reduce", hasTouch: viewport.width < 600 });
    try {
      await page.goto(url);
      const remove = page.getByRole("button", { name: "删除 还没有生成的想法", exact: true });
      await remove.waitFor({ timeout: 20_000 });
      await page.getByRole("button", { name: "收藏 还没有生成的想法", exact: true }).click();
      await remove.click();
      const dialog = page.getByRole("dialog", { name: "删除这个画布？", exact: true });
      await dialog.waitFor();
      expect(await page.evaluate("document.activeElement?.textContent")).toBe("取消");
      expect(await page.evaluate("window.deleteRequests")).toEqual([]);
      await page.keyboard.press("Escape");
      await expect.poll(() => dialog.count()).toBe(0);
      expect(await page.evaluate("window.openedSessions")).toEqual([]);
      await remove.click();
      const confirm = dialog.getByRole("button", { name: "删除画布", exact: true });
      const cancel = dialog.getByRole("button", { name: "取消", exact: true });
      await page.evaluate("window.deleteError='连接暂时不可用，请重试。';window.deferDelete=true");
      await confirm.press("Enter");
      await dialog.locator('[aria-busy="true"]').waitFor();
      await page.evaluate("window.finishDelete()");
      await dialog.getByRole("alert").waitFor();
      await expect.poll(() => cancel.evaluate((button: HTMLElement) => button === document.activeElement)).toBe(true);
      expect(await dialog.evaluate((element: HTMLElement) => {
        const frame = element.getBoundingClientRect();
        return [...element.querySelectorAll("button")].every(button => {
          const bounds = button.getBoundingClientRect();
          return bounds.top >= frame.top + 4 && bounds.bottom <= frame.bottom - 4
            && button.contains(document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2));
        });
      })).toBe(true);
      expect(await page.evaluate("window.deletedSessions")).toEqual([]);
      expect(await remove.count()).toBe(1);
      const cardBounds = await remove.locator("..").locator("..").locator(".recent-card-copy strong").boundingBox();
      const actionsBounds = await remove.locator("..").boundingBox();
      expect(cardBounds!.x + cardBounds!.width).toBeLessThanOrEqual(actionsBounds!.x + 1);
      await page.evaluate("window.deleteError=undefined");
      await confirm.click();
      await expect.poll(() => confirm.getAttribute("aria-busy")).toBe("true");
      expect(await cancel.isEnabled()).toBe(false);
      await expect.poll(() => dialog.evaluate((element: HTMLElement) => element.contains(document.activeElement))).toBe(true);
      await page.keyboard.press("Enter");
      expect(await page.evaluate("window.deleteRequests")).toEqual(["empty", "empty"]);
      const spinner = dialog.locator(".home-spinner");
      expect(await spinner.evaluate((element: Element) => getComputedStyle(element).animationName)).toBe("homeSpin");
      await page.keyboard.press("Escape");
      expect(await dialog.count()).toBe(1);
      const bounds = await dialog.boundingBox();
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width);
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height);
      const screenshots = resolve(root, "../../output/playwright");
      mkdirSync(screenshots, { recursive: true });
      await page.screenshot({ path: resolve(screenshots, `canvas-delete-${viewport.width}.png`) });
      await page.evaluate("window.finishDelete()");
      await expect.poll(() => dialog.count()).toBe(0);
      await expect.poll(() => remove.count()).toBe(0);
      expect(await page.evaluate("window.deletedSessions")).toEqual(["empty"]);
      expect(await page.locator(".home-catalog-count").textContent()).toBe("8");
      expect(await page.evaluate("Object.keys(localStorage).filter(key=>key.includes('favorite')).some(key=>localStorage.getItem(key).includes('empty'))")).toBe(false);
      expect(await page.evaluate("document.documentElement.scrollWidth <= innerWidth")).toBe(true);
      await page.locator(".home-main").evaluate((element: HTMLElement) => element.scrollTo({ top: 0 }));
      await page.screenshot({ path: resolve(screenshots, `canvas-home-${viewport.width}.png`) });
    } finally { await page.close(); }
  }, 60_000);

  it.each([
    { width: 1366, height: 768 },
    { width: 1440, height: 900 },
    { width: 1920, height: 1080 },
    { width: 2048, height: 1176 },
  ])("centers the prompt above one row of four previews in a $width × $height desktop viewport", async viewport => {
    const page = await browser.newPage({ viewport });
    try {
      await page.goto(url);
      const cards = page.locator(".home-recent-card");
      await cards.first().waitFor({ timeout: 20_000 });
      await expect.poll(() => cards.count()).toBe(4);
      await page.evaluate(() => document.fonts.ready);
      await expect.poll(() => page.locator(".home-main").evaluate((element: HTMLElement) => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1);
      const layout = await page.evaluate(() => {
        const bounds = (element: Element) => {
          const { top, right, bottom, left, height } = element.getBoundingClientRect();
          return { top, right, bottom, left, height };
        };
        const cards = document.querySelectorAll(".home-recent-card");
        return {
          containers: [document.documentElement, document.body, document.querySelector<HTMLElement>(".home-main")!].map(element => ({
            verticalOverflow: element.scrollHeight - element.clientHeight,
            horizontalOverflow: element.scrollWidth - element.clientWidth,
            scrollTop: element.scrollTop,
          })),
          controls: [cards[0]!, cards[cards.length - 1]!, document.querySelector(".home-create")!, document.querySelector(".home-example-entry")!, document.querySelector(".home-footer")!].map(bounds),
          centered: [".home-topbar nav", ".home-intro img", ".home-composer", ".prompt-examples"].map(selector => bounds(document.querySelector(selector)!)),
          previews: Array.from(document.querySelectorAll(".recent-card-preview"), bounds),
        };
      });
      for (const container of layout.containers) {
        expect(container.verticalOverflow).toBeLessThanOrEqual(1);
        expect(container.horizontalOverflow).toBeLessThanOrEqual(1);
        expect(container.scrollTop).toBe(0);
      }
      for (const control of layout.controls) {
        expect(control.top).toBeGreaterThanOrEqual(0);
        expect(control.left).toBeGreaterThanOrEqual(0);
        expect(control.bottom).toBeLessThanOrEqual(viewport.height + 1);
        expect(control.right).toBeLessThanOrEqual(viewport.width + 1);
      }
      expect(layout.previews).toHaveLength(4);
      for (const preview of layout.previews) {
        expect(preview.height).toBeGreaterThanOrEqual(134);
        expect(Math.abs(preview.top - layout.previews[0]!.top)).toBeLessThanOrEqual(1);
      }
      for (const element of layout.centered) expect(Math.abs(element.left + element.right - viewport.width)).toBeLessThanOrEqual(1);
      expect(await page.getByRole("group", { name: "作品类型" }).isVisible()).toBe(false);
      expect(await page.getByRole("dialog").isVisible()).toBe(false);
    } finally { await page.close(); }
  }, 60_000);

  it.each([1, 2, 3])("keeps a single row of %i recent canvases compact and fully visible", async count => {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    try {
      await page.goto(url);
      const cards = page.locator(".home-recent-card");
      await cards.first().waitFor({ timeout: 20_000 });
      await page.evaluate((count: number) => {
        (window as unknown as { setRecentSessions(update: (sessions: unknown[]) => unknown[]): void }).setRecentSessions(sessions => sessions.slice(0, count));
      }, count);
      await expect.poll(() => cards.count()).toBe(count);
      const grid = await page.locator(".home-recent-grid").boundingBox();
      expect(grid).not.toBeNull();
      expect(grid!.height).toBeLessThanOrEqual(281);
      expect(grid!.y).toBeGreaterThanOrEqual(0);
      expect(grid!.y + grid!.height).toBeLessThanOrEqual(1081);
      for (let index = 0; index < count; index++) {
        const card = await cards.nth(index).boundingBox();
        expect(card).not.toBeNull();
        expect(card!.height).toBeLessThanOrEqual(281);
        expect(card!.y + card!.height).toBeLessThanOrEqual(1081);
      }
      expect(await page.locator(".home-main").evaluate((element: HTMLElement) => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1);
    } finally { await page.close(); }
  }, 60_000);

  it.each([320, 390, 768, 1024, 1440])("keeps the draft and keyboard focus when opening and dismissing search at %i px", async width => {
    const page = await browser.newPage({ viewport: { width, height: 800 }, isMobile: width < 600, hasTouch: width < 600, reducedMotion: "reduce" });
    try {
      await page.goto(url);
      const prompt = page.getByRole("textbox", { name: "Creation prompt" });
      const search = page.getByRole("searchbox", { name: "Search sessions" });
      await prompt.waitFor({ timeout: 20_000 });
      expect(await page.locator(".home-category-tabs").isVisible()).toBe(false);
      await page.getByRole("button", { name: "设计活动海报" }).click();
      expect(await prompt.evaluate((element: Element) => document.activeElement === element)).toBe(true);
      expect(await prompt.inputValue()).toContain("海报");
      await page.getByRole("button", { name: "搭建 3D 场景" }).click();
      expect(await prompt.evaluate((element: Element) => document.activeElement === element)).toBe(true);
      const draft = await prompt.inputValue();
      expect(draft).toContain("3D");
      await page.keyboard.press("Control+k");
      expect(await search.evaluate((element: Element) => document.activeElement === element)).toBe(true);
      await page.keyboard.type("Cloud");
      await expect.poll(() => page.locator(".home-recent-card strong").allTextContents()).toEqual(["Cloud deployment"]);
      expect(await prompt.isVisible()).toBe(false);
      expect(await page.locator(".home-category-tabs").isVisible()).toBe(true);
      expect(await search.evaluate((input: HTMLInputElement) => {
        const bounds = input.getBoundingClientRect();
        const settings = document.querySelector(".home-settings")!.getBoundingClientRect();
        return bounds.left >= 0 && bounds.width >= 150 && bounds.right <= settings.left && settings.right <= innerWidth;
      })).toBe(true);
      await page.keyboard.press("Escape");
      await expect.poll(() => prompt.evaluate((element: Element) => document.activeElement === element)).toBe(true);
      expect(await prompt.inputValue()).toBe(draft);
      expect(await search.inputValue()).toBe("");
      expect(await page.locator(".home-recent-card").count()).toBe(4);
      await page.locator(".home-menu-toggle").click();
      await page.getByRole("button", { name: "关闭导航菜单" }).waitFor();
      await page.keyboard.press("Control+k");
      expect(await search.evaluate((element: Element) => document.activeElement === element)).toBe(false);
      await page.locator(".session-card").nth(1).click();
      expect(await page.evaluate("window.openedSessions")).toEqual(["web"]);
      expect(await page.locator(".session-sidebar").isVisible()).toBe(false);
    } finally { await page.close(); }
  }, 60_000);

  it("keeps search, categories, and the full library reachable beyond the four home previews at desktop height", async () => {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    try {
      await page.goto(url);
      const cards = page.locator(".home-recent-card");
      await cards.first().waitFor({ timeout: 20_000 });
      await expect.poll(() => cards.count()).toBe(4);
      const search = page.getByRole("searchbox", { name: "Search sessions", exact: true });
      await search.fill("第七个");
      await expect.poll(() => cards.count()).toBe(1);
      await cards.first().click();
      expect(await page.evaluate("window.openedSessions")).toEqual(["hidden-app"]);

      await search.fill("");
      await page.getByRole("button", { name: "筛选作品类型" }).click();
      const types = page.getByRole("group", { name: "作品类型", exact: true });
      await types.getByRole("button", { name: "图表", exact: true }).click();
      await expect.poll(() => cards.locator(".recent-card-copy strong").allTextContents()).toEqual(["Cloud deployment", "第八个 · 支付架构"]);
      await cards.last().click();
      expect(await page.evaluate("window.openedSessions")).toEqual(["hidden-app", "hidden-diagram"]);

      await page.locator(".home-view-all").click();
      await expect.poll(() => cards.count()).toBe(9);
      const main = page.locator(".home-main");
      expect(await main.evaluate((element: HTMLElement) => element.scrollHeight > element.clientHeight)).toBe(true);
      await cards.last().scrollIntoViewIfNeeded();
      await cards.last().click();
      expect(await page.evaluate("window.openedSessions")).toEqual(["hidden-app", "hidden-diagram", "unavailable"]);
      expect(await main.evaluate((element: HTMLElement) => element.scrollTop)).toBeGreaterThan(0);
      expect(await main.evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth)).toBe(true);
    } finally { await page.close(); }
  }, 60_000);

  it("allows natural scrolling on a short screen so attachments, creation, and the final canvas stay usable", async () => {
    const page = await browser.newPage({ viewport: { width: 1366, height: 540 } });
    try {
      await page.goto(url);
      const prompt = page.getByRole("textbox", { name: "Creation prompt", exact: true });
      await prompt.waitFor({ timeout: 20_000 });
      await prompt.fill("根据四张参考图设计一个咖啡品牌网站。");
      await page.locator('input[type="file"]').setInputFiles([1, 2, 3, 4].map(index => ({ name: `reference-${index}.png`, mimeType: "image/png", buffer: png })));
      for (let index = 0; index < 4; index++) {
        await page.waitForFunction((count: number) => (window as unknown as { uploads: unknown[] }).uploads.length === count, index + 1);
        await page.evaluate((index: number) => (window as unknown as { uploads: { finish(): void }[] }).uploads[index]!.finish(), index);
      }
      const attachments = page.locator(".generation-image-list li");
      await expect.poll(() => attachments.count()).toBe(4);
      for (let index = 0; index < 4; index++) {
        await attachments.nth(index).scrollIntoViewIfNeeded();
        const bounds = await attachments.nth(index).boundingBox();
        expect(bounds).not.toBeNull();
        expect(bounds!.height).toBeGreaterThan(0);
        expect(bounds!.y).toBeGreaterThanOrEqual(0);
        expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(541);
      }
      const create = page.getByRole("button", { name: "Create session", exact: true });
      await expect.poll(() => create.isEnabled()).toBe(true);
      await create.scrollIntoViewIfNeeded();
      await create.click();
      expect(await page.evaluate("window.created[0].images")).toEqual(["uploaded:reference-1.png", "uploaded:reference-2.png", "uploaded:reference-3.png", "uploaded:reference-4.png"]);

      const main = page.locator(".home-main");
      expect(await main.evaluate((element: HTMLElement) => element.scrollHeight > element.clientHeight)).toBe(true);
      await main.evaluate((element: HTMLElement) => element.scrollTo({ top: 0 }));
      await page.mouse.move(1100, 430);
      await page.mouse.wheel(0, 5000);
      await expect.poll(() => main.evaluate((element: HTMLElement) => element.scrollTop)).toBeGreaterThan(0);
      await expect.poll(() => page.locator(".home-footer").evaluate((element: HTMLElement) => element.getBoundingClientRect().bottom)).toBeLessThanOrEqual(541);
      const lastCard = page.locator(".home-recent-card").last();
      const bounds = await lastCard.boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.y).toBeGreaterThanOrEqual(0);
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(541);
      await lastCard.click();
      expect(await page.evaluate("window.openedSessions")).toEqual(["empty"]);
      await page.locator(".home-view-all").click();
      await page.locator(".home-recent-card").nth(5).click();
      expect(await page.evaluate("window.openedSessions")).toEqual(["empty", "notes"]);
      expect(await main.evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth)).toBe(true);
    } finally { await page.close(); }
  }, 60_000);

  it("searches every saved canvas and resolves real types only when requested, keeping failures visible", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    try {
      await page.goto(url);
      const cards = page.locator(".home-recent-card");
      await cards.first().waitFor({ timeout: 20_000 });
      await expect.poll(() => cards.count()).toBe(4);
      await page.waitForFunction("window.previewRequests.includes('web')");
      expect(await page.evaluate("window.previewRequests.some(id=>['mixed','notes','hidden-app','hidden-diagram','unavailable'].includes(id))")).toBe(false);
      expect(await cards.first().locator(".recent-card-copy strong").textContent()).toBe("任务 App的设计稿");

      const search = page.getByRole("searchbox", { name: "Search sessions", exact: true });
      await search.fill("第七个");
      await expect.poll(() => cards.count()).toBe(1);
      expect(await cards.first().locator(".recent-card-copy strong").textContent()).toBe("第七个 · 旅行计划");
      await cards.first().click();
      expect(await page.evaluate("window.openedSessions")).toEqual(["hidden-app"]);
      await search.fill("does-not-exist");
      await page.getByRole("heading", { name: "没有找到匹配的画布", exact: true }).waitFor();
      expect(await cards.count()).toBe(0);
      await search.fill("");
      await expect.poll(() => cards.count()).toBe(4);

      await page.evaluate("window.deferHidden=true");
      await page.getByRole("button", { name: "筛选作品类型" }).click();
      const types = page.getByRole("group", { name: "作品类型", exact: true });
      await types.getByRole("button", { name: "App 设计", exact: true }).click();
      await page.getByText("正在读取作品类型…", { exact: true }).waitFor();
      await page.waitForFunction("window.previewRequests.includes('hidden-diagram') && window.previewRequests.includes('unavailable')");
      await page.evaluate("window.releasePreviews()");
      await page.getByText("部分画布暂时无法识别类型，可在“全部”中查看。", { exact: false }).waitFor();
      await expect.poll(() => cards.locator(".recent-card-copy strong").allTextContents()).toEqual(["任务 App的设计稿", "Mixed mobile and website", "第七个 · 旅行计划"]);
      await types.getByRole("button", { name: "网站", exact: true }).click();
      await expect.poll(() => cards.locator(".recent-card-copy strong").allTextContents()).toEqual(["Mobile App 产品网站", "Mixed mobile and website", "Team knowledge base"]);
      await types.getByRole("button", { name: "图表", exact: true }).click();
      await expect.poll(() => cards.locator(".recent-card-copy strong").allTextContents()).toEqual(["Cloud deployment", "第八个 · 支付架构"]);
      expect(await page.evaluate("window.previewRequests.filter(id=>id==='unavailable').length")).toBe(1);

      await page.locator(".home-view-all").click();
      await expect.poll(() => cards.count()).toBe(9);
      await cards.last().scrollIntoViewIfNeeded();
      await cards.last().getByText("预览暂不可用", { exact: true }).waitFor();
      await cards.last().click();
      expect(await page.evaluate("window.openedSessions")).toEqual(["hidden-app", "unavailable"]);

      await types.getByRole("button", { name: "网站", exact: true }).click();
      const healthyRequests = await page.evaluate("window.previewRequests.filter(id=>id!=='unavailable')");
      await page.evaluate("window.recoverUnavailable=true");
      await page.getByRole("button", { name: "重试读取", exact: true }).click();
      await expect.poll(() => cards.locator(".recent-card-copy strong").allTextContents()).toEqual(["Mobile App 产品网站", "Mixed mobile and website", "Team knowledge base", "第九个 · 暂时不可用"]);
      expect(await page.evaluate("window.previewRequests.filter(id=>id==='unavailable').length")).toBe(2);
      expect(await page.evaluate("window.previewRequests.filter(id=>id!=='unavailable')")).toEqual(healthyRequests);
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 60_000);

  it("limits type reads and preview warnings to the current search, favorites and visible Home cards", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
    try {
      await page.goto(url);
      const search = page.getByRole("searchbox", { name: "Search sessions" });
      const navigation = page.getByRole("navigation", { name: "画布库" });
      const categories = page.getByRole("group", { name: "作品类型" });
      const titles = page.locator(".home-recent-card .recent-card-copy strong");
      const warning = page.locator(".home-catalog-warning");
      const extraReads = () => page.evaluate("window.previewRequests.filter(id=>!['web','diagram'].includes(id))");
      await page.waitForFunction("window.previewRequests?.includes('diagram')");
      await page.getByRole("button", { name: "收藏 Cloud deployment", exact: true }).click();
      await search.fill("Cloud");
      await categories.getByRole("button", { name: "图表", exact: true }).click();
      await expect.poll(() => titles.allTextContents()).toEqual(["Cloud deployment"]);
      expect(await extraReads()).toEqual([]);
      expect(await page.getByText("正在读取作品类型…").count()).toBe(0);
      expect(await warning.count()).toBe(0);

      await navigation.getByRole("button", { name: /^已收藏/ }).click();
      await categories.getByRole("button", { name: "图表", exact: true }).click();
      await expect.poll(() => titles.allTextContents()).toEqual(["Cloud deployment"]);
      expect(await extraReads()).toEqual([]);

      await navigation.getByRole("button", { name: "首页", exact: true }).click();
      await search.fill("第九个");
      await categories.getByRole("button", { name: "网站", exact: true }).click();
      await warning.getByRole("button", { name: "重试读取" }).waitFor();
      expect(await extraReads()).toEqual(["unavailable"]);
      await search.fill("no matching title");
      await page.getByRole("heading", { name: "没有找到匹配的画布" }).waitFor();
      expect(await warning.count()).toBe(0);
      await navigation.getByRole("button", { name: "首页", exact: true }).click();
      await expect.poll(() => titles.count()).toBe(4);
      expect(await warning.count()).toBe(0);
      expect(await extraReads()).toEqual(["unavailable"]);
    } finally { await page.close(); }
  }, 60_000);

  it("filters by category with zero workspace fetches when /canvases supplies categoryCounts", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    try {
      await page.goto(url);
      await page.locator(".home-recent-card").first().waitFor({ timeout: 20_000 });
      await page.evaluate(`
        window.setRecentSessions([
          { sessionId: 'web', title: 'Meta web 1', prototypeCount: 1, updatedAt: '2026-11-02T10:00:00Z', categoryCounts: { app: 0, web: 1, diagram: 0, poster: 0, scene: 0 } },
          { sessionId: 'diagram', title: 'Meta diagram 1', prototypeCount: 1, updatedAt: '2026-11-02T10:00:00Z', categoryCounts: { app: 0, web: 0, diagram: 1, poster: 0, scene: 0 } },
          { sessionId: 'notes', title: 'Meta web 2', prototypeCount: 1, updatedAt: '2026-11-02T10:00:00Z', categoryCounts: { app: 0, web: 1, diagram: 0, poster: 0, scene: 0 } },
          { sessionId: 'mixed', title: 'Meta mixed', prototypeCount: 2, updatedAt: '2026-11-02T10:00:00Z', categoryCounts: { app: 1, web: 1, diagram: 0, poster: 0, scene: 0 } },
          { sessionId: 'empty', title: 'Meta empty', prototypeCount: 0, updatedAt: '2026-11-02T10:00:00Z' },
          { sessionId: 'hidden-app', title: 'Meta app 1', prototypeCount: 1, updatedAt: '2026-11-02T10:00:00Z', categoryCounts: { app: 1, web: 0, diagram: 0, poster: 0, scene: 0 } },
          { sessionId: 'hidden-diagram', title: 'Meta offscreen diagram', prototypeCount: 1, updatedAt: '2026-11-02T10:00:00Z', categoryCounts: { app: 0, web: 0, diagram: 1, poster: 0, scene: 0 } },
          { sessionId: 'poster', title: 'Meta offscreen poster', prototypeCount: 1, updatedAt: '2026-11-02T10:00:00Z', categoryCounts: { app: 0, web: 0, diagram: 0, poster: 1, scene: 0 } },
          { sessionId: 'scene', title: 'Meta offscreen scene', prototypeCount: 1, updatedAt: '2026-11-02T10:00:00Z', categoryCounts: { app: 0, web: 0, diagram: 0, poster: 0, scene: 1 } },
        ]);
      `);
      await page.locator(".home-recent-card").filter({ hasText: "Meta web 1" }).waitFor();
      await page.waitForFunction("window.previewRequests.includes('mixed')");
      expect(await page.evaluate("window.previewRequests.includes('hidden-app')")).toBe(false);
      await page.getByRole("button", { name: "筛选作品类型" }).click();
      await page.evaluate("window.previewRequests.length = 0");
      await page.getByRole("button", { name: "海报", exact: true }).click();
      await expect.poll(() => page.locator(".home-recent-card .recent-card-copy strong").allTextContents()).toEqual(["Meta offscreen poster"]);
      // Filtering used categoryCounts directly and did NOT fetch workspace snapshots for offscreen hidden-diagram or scene!
      const fetchedIds = await page.evaluate("window.previewRequests") as string[];
      expect(fetchedIds.filter((id: string) => id !== "poster")).toEqual([]);
      await page.getByRole("button", { name: "3D 场景", exact: true }).click();
      await expect.poll(() => page.locator(".home-recent-card .recent-card-copy strong").allTextContents()).toEqual(["Meta offscreen scene"]);
      const fetchedAfterScene = await page.evaluate("window.previewRequests") as string[];
      expect(fetchedAfterScene.filter((id: string) => id !== "poster" && id !== "scene")).toEqual([]);
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 60_000);

  it.each([{ width: 1440, height: 900 }, { width: 390, height: 844 }])("shows the matching artifact cover and count for a mixed architecture canvas at $width px", async viewport => {
    const page = await browser.newPage({ viewport, reducedMotion: "reduce", hasTouch: viewport.width < 600 });
    const output = resolve(root, "../../output/playwright");
    mkdirSync(output, { recursive: true });
    try {
      await page.goto(url);
      await page.locator(".home-recent-card").first().waitFor({ timeout: 20_000 });
      await page.evaluate("window.showArchitectureMixedCanvas()");
      await page.locator(".home-view-all").click();
      const card = page.locator(".home-recent-card");
      const metadata = card.locator(".recent-card-meta");
      const types = page.getByRole("group", { name: "作品类型", exact: true });
      await expect.poll(() => card.count()).toBe(1);
      await page.evaluate(() => document.fonts.ready);
      const checkLayout = async () => {
        await metadata.scrollIntoViewIfNeeded();
        const layout = await page.evaluate(() => {
          const card = document.querySelector<HTMLElement>(".home-recent-card")!;
          const bounds = card.getBoundingClientRect();
          return {
            overflow: [document.documentElement, document.body, document.querySelector<HTMLElement>(".home-main")!, card].map(element => element.scrollWidth - element.clientWidth),
            metadata: Array.from(document.querySelectorAll<HTMLElement>(".recent-card-meta > span"), element => {
              const rect = element.getBoundingClientRect();
              return { left: rect.left - bounds.left, right: rect.right - bounds.right, bottom: rect.bottom - bounds.bottom, clipped: element.scrollWidth - element.clientWidth };
            }),
          };
        });
        layout.overflow.forEach((overflow: number) => expect(overflow).toBeLessThanOrEqual(1));
        for (const item of layout.metadata) {
          expect(item.left).toBeGreaterThanOrEqual(-1);
          expect(item.right).toBeLessThanOrEqual(1);
          expect(item.bottom).toBeLessThanOrEqual(1);
          expect(item.clipped).toBeLessThanOrEqual(1);
        }
      };
      const capture = (category: string) => page.screenshot({ path: resolve(output, `library-category-${viewport.width}-${category}.png`), fullPage: true });
      await card.locator(".recent-card-preview-diagram img").waitFor();
      await expect.poll(() => metadata.textContent()).toMatch(/混合内容\s*·\s*7 个作品/u);
      await checkLayout();
      await capture("all");

      for (const choice of [
        { label: "网站", kind: "web", count: "含 2 个网站", page: "stride-web" },
        { label: "App 设计", kind: "mobile", count: "含 1 个 App", page: "fieldnotes-mobile" },
        { label: "图表", kind: "diagram", count: "含 4 个图表" },
      ]) {
        await types.getByRole("button", { name: choice.label, exact: true }).click();
        try {
          await expect.poll(() => card.locator(`.recent-card-preview-${choice.kind}`).count()).toBe(1);
          expect((await metadata.textContent())?.replace(/\s+/gu, " ")).toMatch(new RegExp(`${choice.count}\\s*·\\s*共 7 个作品`, "u"));
          if (choice.page === undefined) {
            expect(await card.locator("img").count()).toBe(1);
            expect(await card.locator("iframe").count()).toBe(0);
          } else {
            const frame = card.locator("iframe").first();
            await frame.waitFor();
            expect(await frame.getAttribute("title")).toContain(choice.page);
            await expect.poll(() => frame.contentFrame().locator("body").textContent()).not.toBe("");
            expect(await card.locator("img").count()).toBe(0);
          }
          await checkLayout();
        } finally { await capture(choice.kind); }
      }

      await types.getByRole("button", { name: "全部", exact: true }).click();
      await card.locator(".recent-card-preview-diagram img").waitFor();
      await expect.poll(() => metadata.textContent()).toMatch(/混合内容\s*·\s*7 个作品/u);
      expect(await card.locator("iframe").count()).toBe(0);
      expect(await card.locator(".recent-card-copy strong").textContent()).toBe("Microsoft 365 Copilot · Runtime 与沙箱容器架构");
      await checkLayout();
      await capture("all-restored");
    } finally { await page.close(); }
  }, 60_000);

  it("persists favorites per actor and workspace, calls settings and workflow, and protects composing and uploading", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
    try {
      await page.goto(url);
      await page.getByRole("button", { name: "收藏 任务 App的设计稿", exact: true }).waitFor({ timeout: 20_000 });
      await page.getByRole("button", { name: "收藏 任务 App的设计稿", exact: true }).click();
      await page.getByRole("navigation", { name: "画布库", exact: true }).getByRole("button", { name: /^已收藏/ }).click();
      await expect.poll(() => page.locator(".home-recent-card").count()).toBe(1);
      expect(await page.getByText("收藏保存在此设备上，方便下次继续。", { exact: true }).isVisible()).toBe(true);
      await page.reload();
      await page.getByRole("button", { name: "取消收藏 任务 App的设计稿", exact: true }).waitFor();

      await page.evaluate("window.setIdentity('actor-b','workspace-a')");
      await page.getByRole("button", { name: "收藏 任务 App的设计稿", exact: true }).waitFor();
      await page.evaluate("window.setIdentity('actor-a','workspace-b')");
      await page.getByRole("button", { name: "收藏 任务 App的设计稿", exact: true }).waitFor();
      await page.getByRole("button", { name: "收藏 Mobile App 产品网站", exact: true }).click();
      await page.evaluate("window.setIdentity('actor-a','workspace-a')");
      await page.getByRole("button", { name: "取消收藏 任务 App的设计稿", exact: true }).waitFor();
      expect(await page.getByRole("button", { name: "收藏 Mobile App 产品网站", exact: true }).isVisible()).toBe(true);
      await page.getByRole("button", { name: "模型设置", exact: true }).click();
      expect(await page.getByRole("button", { name: "自动化", exact: true }).count()).toBe(0);
      expect(await page.evaluate("window.settingsOpened")).toBe(1);

      await page.evaluate("window.setLibraryScope('desktop')");
      await page.getByRole("button", { name: "收藏 任务 App的设计稿", exact: true }).waitFor();
      await page.getByRole("button", { name: "收藏 任务 App的设计稿", exact: true }).click();
      await page.evaluate("window.setIdentity('actor-a','workspace-b')");
      await page.getByRole("button", { name: "取消收藏 任务 App的设计稿", exact: true }).waitFor();
      await page.evaluate("window.setIdentity('actor-b','workspace-b')");
      await page.getByRole("button", { name: "收藏 任务 App的设计稿", exact: true }).waitFor();
      await page.evaluate("window.setIdentity('actor-a','workspace-a')");
      await page.getByRole("button", { name: "取消收藏 任务 App的设计稿", exact: true }).waitFor();

      const prompt = page.getByRole("textbox", { name: "Creation prompt", exact: true });
      const create = page.getByRole("button", { name: "Create session", exact: true });
      await prompt.fill("设计一款跑步 App");
      await prompt.press("Enter");
      expect(await prompt.inputValue()).toBe("设计一款跑步 App\n");
      expect(await page.evaluate("window.created.length")).toBe(0);
      await prompt.dispatchEvent("keydown", { key: "Enter", code: "Enter", ctrlKey: true, isComposing: true });
      await prompt.dispatchEvent("keydown", { key: "Enter", code: "Enter", ctrlKey: true, keyCode: 229 });
      expect(await page.evaluate("window.created.length")).toBe(0);
      await page.getByRole("combobox", { name: "Output type", exact: true }).selectOption("design");
      await prompt.press("Control+Enter");
      await expect.poll(() => page.evaluate("window.created.length")).toBe(1);
      expect(await page.evaluate("window.created[0].purpose")).toBe("design");

      await page.locator('input[type="file"]').setInputFiles({ name: "reference.png", mimeType: "image/png", buffer: png });
      await page.waitForFunction("window.uploads.length === 1");
      expect(await create.isDisabled()).toBe(true);
      await prompt.press("Control+Enter");
      expect(await page.evaluate("window.created.length")).toBe(1);
      await page.evaluate("document.querySelector('.home-composer').requestSubmit()");
      expect(await page.evaluate("window.created.length")).toBe(1);
      await page.evaluate("window.uploads[0].finish()");
      await expect.poll(() => create.isEnabled()).toBe(true);
      await page.getByRole("img", { name: "reference.png", exact: true }).waitFor();
      await create.click();
      expect(await page.evaluate("window.created[1].images")).toEqual(["uploaded:reference.png"]);
    } finally { await page.close(); }
  }, 60_000);

  it("returns to the existing prompt from an empty All or Favorites view", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
    try {
      await page.goto(url);
      const prompt = page.getByRole("textbox", { name: "Creation prompt", exact: true });
      await prompt.waitFor({ timeout: 20_000 });
      await prompt.fill("继续完善原来的跑步 App，保留已有设计方向。");
      await page.evaluate("window.setRecentSessions([])");
      await expect.poll(() => page.locator(".home-recent-card").count()).toBe(0);
      const navigation = page.getByRole("navigation", { name: "画布库", exact: true });
      for (const view of ["全部画布", "已收藏"]) {
        await navigation.getByRole("button", { name: new RegExp(`^${view}`) }).click();
        expect(await prompt.count()).toBe(0);
        await page.getByRole("button", { name: "开始一个想法", exact: true }).click();
        await prompt.waitFor();
        await expect.poll(() => prompt.evaluate((element: Element) => document.activeElement === element)).toBe(true);
        expect(await prompt.inputValue()).toBe("继续完善原来的跑步 App，保留已有设计方向。");
        expect(await page.getByRole("heading", { name: "今天，想做点什么？", exact: true }).isVisible()).toBe(true);
      }
      expect(await page.evaluate("window.created.length")).toBe(0);
    } finally { await page.close(); }
  }, 60_000);

  it.each([
    { action: "open", trigger: ".home-menu-toggle", initial: "关闭导航菜单", target: ".home-sign-out" },
    { action: "close", trigger: ".home-sidebar-close", initial: "展开导航菜单", target: ".home-composer textarea" },
    { action: "new canvas", trigger: ".new-session", initial: "Creation prompt", target: ".home-menu-toggle" },
  ])("preserves the next keyboard target after Home menu action $action", async ({ action, trigger, initial, target }) => {
    const page = await browser.newPage();
    try {
      await page.goto(url);
      const menu = page.locator(".home-menu-toggle");
      await menu.waitFor({ timeout: 20_000 });
      if (action !== "open") {
        await menu.click();
        await expect.poll(() => page.evaluate("document.activeElement?.classList.contains('home-sidebar-close')")).toBe(true);
      }
      // Move focus after React commits the menu change but before the next
      // frame. A delayed autofocus would redirect Enter to the wrong action.
      const focus = await page.evaluate(async ({ trigger, target }: { trigger: string; target: string }) => {
        document.querySelector<HTMLButtonElement>(trigger)!.click();
        await Promise.resolve();
        const initial = document.activeElement?.getAttribute("aria-label");
        const next = document.querySelector<HTMLElement>(target)!;
        next.focus();
        const moved = document.activeElement === next;
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        return { initial, moved, retained: document.activeElement === next };
      }, { trigger, target });
      expect(focus).toEqual({ initial, moved: true, retained: true });
    } finally { await page.close(); }
  }, 60_000);

  it("keeps all nine canvases reachable at 390px and provides keyboard-safe mobile navigation", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    try {
      await page.goto(url);
      const menu = page.locator(".home-menu-toggle");
      await menu.waitFor({ timeout: 20_000 });
      await menu.click();
      await expect.poll(() => menu.getAttribute("aria-expanded")).toBe("true");
      expect(await page.locator("main").evaluate((element: HTMLElement) => element.inert)).toBe(true);
      await expect.poll(() => page.evaluate("document.getElementById('home-sidebar').contains(document.activeElement)")).toBe(true);
      await page.keyboard.press("Shift+Tab");
      expect(await page.evaluate("document.activeElement?.getAttribute('aria-label')")).toBe("Sign out");
      await page.keyboard.press("Tab");
      expect(await page.evaluate("document.activeElement?.getAttribute('aria-label')")).toBe("关闭导航菜单");
      await page.keyboard.press("Escape");
      await expect.poll(() => menu.getAttribute("aria-expanded")).toBe("false");
      await expect.poll(() => menu.evaluate((element: Element) => document.activeElement === element)).toBe(true);
      expect(await page.locator("main").evaluate((element: HTMLElement) => element.inert)).toBe(false);

      await menu.click();
      await page.getByRole("navigation", { name: "画布库", exact: true }).getByRole("button", { name: /^全部画布/ }).click();
      await expect.poll(() => menu.getAttribute("aria-expanded")).toBe("false");
      const cards = page.locator(".home-recent-card");
      await expect.poll(() => cards.count()).toBe(9);
      await cards.nth(7).scrollIntoViewIfNeeded();
      await cards.nth(7).click();
      expect(await page.evaluate("window.openedSessions")).toEqual(["hidden-diagram"]);
      await page.getByRole("searchbox", { name: "Search sessions", exact: true }).fill("第九个");
      await expect.poll(() => cards.count()).toBe(1);
      expect(await cards.first().locator(".recent-card-copy strong").textContent()).toBe("第九个 · 暂时不可用");
      expect(await page.locator(".home-main").evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth)).toBe(true);
      expect(await page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")).toBe(true);
    } finally { await page.close(); }
  }, 60_000);
});
