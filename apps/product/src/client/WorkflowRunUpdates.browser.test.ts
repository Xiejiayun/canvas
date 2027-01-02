import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { BROWSER_TEST_MOUNT_TIMEOUT_MS, createIsolatedBrowserViteCache, startWarmBrowserViteServer } from "../test/browser-vite-harness";
import { openWorkspacePage } from "../test/workspace-browser";
import { createWorkflowRunEvent, reconstructWorkflowRunSnapshot, type WorkflowGraphDocument, type WorkflowRun, type WorkflowRunEventInput } from "@societas/workflow-graph";
import type { WorkflowBranchComparison } from "./workflow-api";
import { workflowRunStorageKey } from "./workspace-browser-cache";

async function openWorkflowFixture(code: string) {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  // Match the styles supplied by the actual App and WorkspaceShell hosts.
  const fixtureCode = `import '@xyflow/react/dist/style.css';import '/src/client/styles.css';\n${code}`;
  const cacheRoot = resolve(root, "node_modules/.cache/workflow-run-update-tests");
  const { cacheDir, cleanup } = createIsolatedBrowserViteCache(cacheRoot);
  onTestFinished(cleanup);
  const vite = await startWarmBrowserViteServer({
    root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
    server: { host: "127.0.0.1", port: 0 },
    plugins: [{ name: "workflow-run-update-test", configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.url === "/") {
          response.setHeader("Content-Type", "text/html");
          response.end('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;height:100vh"><div id="root" style="height:100%"></div><script type="module" src="/fixture.tsx"></script></body></html>');
        } else if (request.url === "/fixture.tsx") {
          void server.transformRequest("/virtual-workflow-updates.tsx").then(result => {
            response.setHeader("Content-Type", "application/javascript"); response.end(result?.code);
          }, next);
        } else next();
      });
    }, resolveId(id) { return id === "/virtual-workflow-updates.tsx" ? id : undefined; }, load(id) { return id === "/virtual-workflow-updates.tsx" ? fixtureCode : undefined; } }],
  }, ["/virtual-workflow-updates.tsx"]);
  onTestFinished(() => vite.close());
  const address = vite.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Workflow fixture did not start");
  const page = await openWorkspacePage({ width: 1400, height: 1000 });
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on("pageerror", (error: Error) => errors.push(error.message));
  const requests = new Map<string, { startedAt: number; finishedAt?: number; failure?: string }>();
  page.on("request", request => requests.set(request.url(), { startedAt: Date.now() }));
  page.on("requestfinished", request => { const entry = requests.get(request.url()); if (entry) entry.finishedAt = Date.now(); });
  page.on("requestfailed", request => { const entry = requests.get(request.url()), failure = request.failure(); if (entry) { entry.finishedAt = Date.now(); if (failure) entry.failure = failure.errorText; } });
  await page.goto(`http://127.0.0.1:${address.port}`, { waitUntil: "domcontentloaded" }).catch(async (error: unknown) => {
    const failureDirectory = resolve(root, `../../output/personal-workflow-models/live-run-recovery/startup-${Date.now()}`);
    mkdirSync(failureDirectory, { recursive: true });
    writeFileSync(resolve(failureDirectory, "page.html"), await page.content());
    let screenshotError: string | undefined;
    try { await page.screenshot({ path: resolve(failureDirectory, "page.png"), timeout: 3_000 }); }
    catch (reason) { screenshotError = String(reason); }
    writeFileSync(resolve(failureDirectory, "navigation.json"), JSON.stringify({ error: String(error), errors, requests: [...requests], screenshotError }, null, 2));
    throw error;
  });
  return { page, errors };
}

it("focuses an empty workflow on creation, then exposes the graph, library and inspector without clipping tools", async () => {
  const { page, errors } = await openWorkflowFixture(`import React from'react';import{createRoot}from'react-dom/client';import{WorkflowStudio}from'/src/client/WorkflowStudio.tsx';
    const api={async listGraphs(){return[]},async listModels(){return{models:[],capabilities:{imageGeneration:{enabled:false}}}},async listResearchSources(){return[]},
      async createGraph(projectId,{blocks,edges}){return {projectId,graphId:'fixture-graph',boardId:'fixture-board',blocks,edges,version:1,
        createdBy:'owner',updatedBy:'owner',createdAt:'2026-11-04T00:00:00.000Z',updatedAt:'2026-11-04T00:00:00.000Z'}}};
    createRoot(document.getElementById('root')).render(<WorkflowStudio projectId="project" api={api}/>);`);
  const evidence = fileURLToPath(new URL("../../../../output/playwright/focus-workflows", import.meta.url));
  mkdirSync(evidence, { recursive: true });
  const create = page.getByRole("button", { name: "Create workflow", exact: true });
  await create.waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
  expect(await page.locator(".workflow-palette").isVisible()).toBe(false);
  expect(await page.locator(".workflow-inspector").isVisible()).toBe(false);
  await page.screenshot({ path: resolve(evidence, "empty.png") });
  await page.setViewportSize({ width: 320, height: 620 });
  await create.click();
  await page.locator(".react-flow__node").first().waitFor();
  expect(await page.locator(".react-flow__minimap").isVisible()).toBe(false);
  await expect.poll(() => page.getByRole("button", { name: "Run", exact: true }).isEnabled()).toBe(true);
  await page.getByRole("button", { name: "Close inspector" }).click();
  expect(await page.locator(".workflow-inspector").isVisible()).toBe(false);
  const showRun = page.getByRole("button", { name: "Show run status", exact: true });
  expect(await showRun.isVisible()).toBe(true);
  await showRun.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("region", { name: "Workflow run status" }).waitFor();
  expect(await page.getByText("Select a block", { exact: true }).isVisible()).toBe(false);
  expect(await page.getByRole("button", { name: "Hide run status" }).getAttribute("aria-expanded")).toBe("true");
  await page.keyboard.press("Escape");
  expect(await showRun.evaluate((element: HTMLElement) => element.matches(":focus"))).toBe(true);
  expect(await page.locator(".workflow-inspector").isVisible()).toBe(false);
  for (const width of [320, 390, 660, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: width < 600 ? 720 : 900 });
    expect(await showRun.isVisible()).toBe(width <= 640);
    const toolbar = page.locator(".workflow-toolbar");
    expect(await toolbar.evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(await toolbar.locator("h1").evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(await page.locator(".workflow-palette").isVisible()).toBe(true);
    expect(await page.locator('select[name="workflow-graph"]').inputValue()).toBe("fixture-graph");
    expect(await page.locator(".workflow-canvas").evaluate((element: HTMLElement) => element.clientWidth > 250 && element.clientHeight > 300)).toBe(true);
    if (width === 390 || width === 1440) await page.screenshot({ path: resolve(evidence, `graph-${width}.png`) });
  }
  await page.locator(".workflow-palette button").filter({ hasText: "Source" }).click();
  await page.locator(".react-flow__minimap").waitFor();
  expect(await page.locator(".react-flow__node").count()).toBe(2);
  await page.setViewportSize({ width: 390, height: 720 });
  expect(await page.locator(".react-flow__minimap").isVisible()).toBe(false);
  await page.getByRole("button", { name: "Close inspector" }).click();
  expect(await page.locator(".react-flow__controls").isVisible()).toBe(true);
  expect(errors).toEqual([]);
}, 60_000);

it("retries failed workflow reads without treating them as an empty list or rerunning catalogs", async () => {
  const { page, errors } = await openWorkflowFixture(`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { WorkflowStudio } from '/src/client/WorkflowStudio.tsx';
    const root = createRoot(document.getElementById('root'));
    const now = '2026-11-04T00:00:00.000Z';
    window.mount = projectId => {
      const calls = window.calls = {graphs:0,models:0,sources:0,creates:0};
      const api = {
        async listModels(){calls.models++;throw new Error('Catalog unavailable')},
        async listResearchSources(){calls.sources++;return []},
        async listGraphs(){
          if(++calls.graphs === 1) throw new Error('Read failed: '+projectId);
          if(calls.graphs === 2) await new Promise((resolve,reject)=>window.failRead=reject);
          return projectId === 'empty' ? [] : [{projectId,graphId:'saved',boardId:'board',version:1,edges:[],
            blocks:[{blockId:'brief',kind:'input',label:'Saved brief',position:{x:0,y:0},config:{text:'Old data'}}],
            createdBy:'owner',updatedBy:'owner',createdAt:now,updatedAt:now}];
        },
        async createGraph(){calls.creates++;throw new Error('Create failed')}
      };
      root.render(<WorkflowStudio key={projectId} projectId={projectId} api={api} readOnly={projectId==='reader'}/>);
    };
    window.mount('editor');
  `);
  const create = page.getByRole("button", { name: "Create workflow", exact: true });
  const retry = page.getByRole("button", { name: "Retry loading workflows", exact: true });
  await page.setViewportSize({ width: 320, height: 568 });
  for (const project of ["editor", "reader", "empty"]) {
    if (project !== "editor") await page.evaluate(`window.mount('${project}')`);
    await page.getByText(`Read failed: ${project}`, { exact: true }).waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    expect(await create.isVisible()).toBe(false);
    expect(await page.getByText("No workflow yet").isVisible()).toBe(false);
    expect(await page.getByRole("alert").innerText()).toContain(`Read failed: ${project}`);
    await retry.press("Enter");
    await page.getByText("Loading workflows").waitFor();
    await page.waitForFunction("window.calls.graphs === 2");
    expect(await retry.isVisible()).toBe(false);
    await page.evaluate("window.failRead(new Error('Still offline: ' + 'x'.repeat(200)))");
    await page.getByText("Still offline").waitFor();
    expect(await page.getByRole("alert").evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await retry.click();
    await page.getByText("Catalog unavailable", { exact: true }).waitFor();
    expect(await page.evaluate("window.calls")).toEqual({ graphs: 3, models: 1, sources: 1, creates: 0 });
    expect(await retry.isVisible()).toBe(false);
    if (project !== "empty") {
      expect(await page.locator('select[name="workflow-graph"]').inputValue()).toBe("saved");
      await expect.poll(() => page.getByRole("button", { name: "New", exact: true }).isDisabled()).toBe(project === "reader");
    }
  }
  await create.click();
  await page.getByText("Create failed", { exact: true }).waitFor();
  expect(await create.isEnabled()).toBe(true);
  expect(await retry.isVisible()).toBe(false);
  expect(errors).toEqual([]);
}, 60_000);

it("retains an unsaved workflow across Canvas visits and guards actions that would discard it", async () => {
  const { page, errors } = await openWorkflowFixture(`
    import React, { useReducer, useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { WorkspaceShell } from '/src/client/WorkspaceShell.tsx';
    import { initialOperatorState } from '/src/client/operator-state.ts';
    import { createInitialWorkspaceState, workspaceReducer } from '/src/client/workspace-state.ts';
    const initial = createInitialWorkspaceState({projectId:'project',projectName:'Drafts',intent:'Test',prototypes:[],conversations:[]});
    const actor = {actorId:'owner',email:'owner@example.com',displayName:'Owner'};
    const now = '2026-11-04T00:00:00.000Z';
    let saved = {projectId:'project',graphId:'graph',boardId:'board',version:1,edges:[],
      createdBy:'owner',updatedBy:'owner',createdAt:now,updatedAt:now,
      blocks:[{blockId:'brief',kind:'input',label:'Brief',position:{x:0,y:0},config:{text:'Original'}}]};
    let failSave = true;
    const api = {
      async listGraphs(){return [saved]},
      async listModels(){return {models:[],capabilities:{imageGeneration:{enabled:false}}}},
      async listResearchSources(){return []},
      async saveGraph(projectId, graph){
        if(failSave){failSave=false;throw new Error('Save unavailable')}
        saved = {...graph, version:graph.version+1};
        return saved;
      }
    };
    function Test(){
      const [state,dispatch] = useReducer(workspaceReducer, initial);
      const [view,setView] = useState('workflow');
      const [exit,setExit] = useState('');
      const [paused,setPaused] = useState(false);
      window.setPaused = setPaused;
      return exit ? <p>{exit}</p> : <React.Activity mode={paused ? 'hidden' : 'visible'}><WorkspaceShell state={state} dispatch={dispatch} operator={initialOperatorState}
        workspaceAccess={{projectId:'project',role:'owner',actor,capabilities:{edit:true,comment:false,manageMembers:false}}}
        authUser={actor} view={view} onViewChange={setView} workflowApi={api}
        onHome={()=>setExit('Home reached')} onSignOut={async()=>setExit('Signed out')} /></React.Activity>;
    }
    createRoot(document.getElementById('root')).render(<Test/>);`);
  const input = page.getByRole("textbox", { name: "Input text" });
  const canvas = page.getByRole("button", { name: "Artifact canvas", exact: true });
  const workflow = page.getByRole("button", { name: /Workflow builder/ });
  const home = page.getByRole("button", { name: "Back to sessions" });
  const save = page.getByRole("button", { name: "Save", exact: true });
  const create = page.getByRole("button", { name: "New", exact: true });
  await input.waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
  await input.fill("Keep my draft");
  await input.blur();
  await page.evaluate(() => (window as unknown as { setPaused(value: boolean): void }).setPaused(true));
  await input.waitFor({ state: "hidden" });
  await page.evaluate(() => (window as unknown as { setPaused(value: boolean): void }).setPaused(false));
  await input.waitFor();
  expect(await input.inputValue()).toBe("Keep my draft");
  await canvas.click();
  expect(await input.isVisible()).toBe(false);
  expect(await page.getByText("Workflow unsaved", { exact: true }).count()).toBe(1);
  await page.keyboard.press("Delete");
  await workflow.click();
  expect(await input.inputValue()).toBe("Keep my draft");
  expect(await create.isDisabled()).toBe(true);
  await save.click();
  await page.getByRole("alert").filter({ hasText: "Save unavailable" }).waitFor();
  await canvas.click();
  const confirmations: string[] = [];
  page.on("dialog", async (dialog: import("playwright").Dialog) => {
    confirmations.push(dialog.message());
    await dialog.dismiss();
  });
  await home.click();
  await page.getByRole("button", { name: "Sign out owner@example.com" }).click();
  expect(confirmations).toEqual([expect.stringMatching(/unsaved workflow/i), expect.stringMatching(/unsaved workflow/i)]);
  await workflow.click();
  expect(await input.inputValue()).toBe("Keep my draft");
  await save.click();
  await page.getByText("Saved · v2", { exact: true }).waitFor();
  expect(await create.isEnabled()).toBe(true);
  await canvas.click();
  expect(await page.locator(".workflow-studio").count()).toBe(0);
  await workflow.click();
  expect(await input.inputValue()).toBe("Keep my draft");
  await home.click();
  await page.getByText("Home reached").waitFor();
  expect(confirmations).toHaveLength(2);
  expect(errors).toEqual([]);
}, 60_000);

async function openScheduleFixture(methods: string) {
  const fixture = await openWorkflowFixture(`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { WorkflowStudio } from '/src/client/WorkflowStudio.tsx';
    const now = '2026-11-04T00:00:00.000Z';
    const metadata = {projectId:'project',createdBy:'owner',updatedBy:'owner',createdAt:now,updatedAt:now};
    const graphs = ['A','B'].map(graphId => ({...metadata,graphId,boardId:'board',version:1,edges:[],
      blocks:[{blockId:'brief',kind:'input',label:'Brief '+graphId,position:{x:0,y:0},config:{text:'Source '+graphId}}]}));
    const schedule = graphId => ({...metadata,graphId,scheduleId:'job-'+graphId,name:'Daily '+graphId,
      status:'active',nextRunAt:now,cadence:{kind:'daily',timeOfDay:'14:00',timeZone:'Asia/Shanghai'},
      policy:{maxParallelism:1,maxAttemptsPerBlock:1}});
    window.fixture = {};
    const api = {
      async listGraphs(){return graphs},
      async listModels(){return {models:[],capabilities:{imageGeneration:{enabled:false}}}},
      async listResearchSources(){return []},
      ${methods}
    };
    createRoot(document.getElementById('root')).render(<WorkflowStudio projectId="project" api={api}/>);
  `);
  await fixture.page.clock.install();
  await fixture.page.getByRole("button", { name: "Schedule", exact: true }).click();
  return { ...fixture, panel: fixture.page.getByRole("dialog", { name: "Scheduled Runs" }) };
}

it("keeps the full schedule form and list reachable on short and narrow screens", async () => {
  const { page, panel, errors } = await openScheduleFixture(`
    async listSchedules(){return Array.from({length:6},(_,index)=>({...schedule('A'),scheduleId:'job-'+index}))}
  `);
  const canHit = (element: HTMLElement) => {
    const rect = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
  };
  const lastPause = panel.getByRole("button", { name: "Pause", exact: true }).last();
  const close = panel.getByRole("button", { name: "Close schedules" });
  const create = panel.getByRole("button", { name: "Create schedule" });
  await panel.getByRole("button", { name: "Weekly" }).click();
  await lastPause.waitFor();
  for (const viewport of [{ width: 812, height: 375 }, { width: 320, height: 568 }]) {
    await page.setViewportSize(viewport);
    const rect = await panel.boundingBox();
    if (!rect) throw new Error("Expected a visible schedule panel before scrolling.");
    await page.mouse.move(rect.x + 40, rect.y + 100);
    await page.mouse.wheel(0, 2_000);
    await expect.poll(() => lastPause.evaluate(canHit)).toBe(true);
    expect(await close.evaluate(canHit)).toBe(true);
    expect(await page.locator('select[name="workflow-graph"]').evaluate(canHit)).toBe(true);
    expect(await panel.evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await panel.locator('input[name="schedule-time-zone"]').focus();
    await page.keyboard.press("Tab");
    expect(await create.evaluate((element: HTMLElement) => element.matches(":focus"))).toBe(true);
    await expect.poll(() => create.evaluate(canHit)).toBe(true);
  }
  await close.click();
  expect(await panel.count()).toBe(0);
  expect(errors).toEqual([]);
}, 60_000);

it("isolates schedule controls, history and late operations when switching workflows", async () => {
  const { page, panel, errors } = await openScheduleFixture(`
    async listSchedules(projectId,graphId){
      if(graphId==='B' && !window.fixture.failB) await new Promise((resolve,reject)=>window.fixture.failB=reject);
      return [schedule(graphId)];
    },
    async listScheduleTriggers(){return {schedule:schedule('A'),triggers:[]}},
    async pauseSchedule(projectId,id){
      if(id==='job-A') await new Promise((resolve,reject)=>window.fixture.failPause=reject);
      window.fixture.paused=id;
      return {...schedule('B'),status:'paused'};
    }
  `);
  const graph = page.locator('select[name="workflow-graph"]');
  const name = panel.locator('input[name="schedule-name"]');
  await panel.getByRole("button", { name: "History" }).click();
  await panel.getByText("No occurrences yet.").waitFor();
  await name.fill("Only for A");
  await graph.selectOption("B");
  await page.waitForFunction("!!window.fixture.failB");
  expect(await panel.getByRole("article").count()).toBe(0);
  expect(await name.inputValue()).toBe("Recurring workflow");
  expect(await panel.getByText("Loading schedules…").isVisible()).toBe(true);
  await page.evaluate("window.fixture.failB(new Error('B unavailable'))");
  await panel.getByRole("alert").waitFor();
  expect(await panel.innerText()).not.toMatch(/Daily A|No occurrences|No schedules|0 schedules/);
  await graph.selectOption("A");
  await panel.getByRole("button", { name: "Pause" }).click();
  await page.waitForFunction("!!window.fixture.failPause");
  await graph.selectOption("B");
  await panel.getByText("Daily B").waitFor();
  await page.evaluate("window.fixture.failPause(new Error('A pause failed'))");
  await page.evaluate("new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))");
  expect(await panel.getByRole("alert").count()).toBe(0);
  await panel.getByRole("button", { name: "Pause" }).click();
  await panel.getByRole("button", { name: "Resume" }).waitFor();
  expect(await page.evaluate("window.fixture.paused")).toBe("job-B");
  expect(errors).toEqual([]);
}, 60_000);

it("keeps schedule actions and errors ahead of older polls, then resumes refreshing", async () => {
  const { page, panel, errors } = await openScheduleFixture(`
    async listSchedules(){
      const state = window.fixture;
      state.reads = (state.reads ?? 0) + 1;
      const snapshot = [state.current ?? schedule('A')];
      if(state.created) snapshot.unshift(state.created);
      if(state.reads===1) await new Promise(resolve=>state.firstRead=resolve);
      if(state.holdRead){
        state.holdRead = false;
        await new Promise((resolve,reject)=>{state.pending={resolve,reject}});
      }
      return snapshot;
    },
    async createSchedule(projectId,graphId,input){
      return window.fixture.created = {...schedule(graphId),scheduleId:'new',name:input.name};
    },
    async pauseSchedule(){
      await new Promise(resolve=>window.fixture.finishPause=resolve);
      return window.fixture.current = {...schedule('A'),status:'paused'};
    },
    async resumeSchedule(){throw new Error('Resume could not be confirmed')},
    async listScheduleTriggers(){return {schedule:window.fixture.current,triggers:[]}}
  `);
  const pause = panel.getByRole("button", { name: "Pause", exact: true });
  const resume = panel.getByRole("button", { name: "Resume", exact: true });
  const holdPoll = async () => {
    await page.evaluate("window.fixture.pending=undefined;window.fixture.holdRead=true");
    await page.clock.fastForward(16_000);
    await page.waitForFunction("!!window.fixture.pending");
  };
  const paint = () => page.evaluate("new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))");
  const create = panel.getByRole("button", { name: "Create schedule" });
  await page.waitForFunction("!!window.fixture.firstRead");
  expect(await create.isDisabled()).toBe(true);
  await page.evaluate("window.fixture.firstRead()");
  await pause.waitFor();
  await holdPoll();
  await pause.click();
  await page.waitForFunction("!!window.fixture.finishPause");
  await page.clock.fastForward(16_000);
  expect(await page.evaluate("window.fixture.reads")).toBe(2);
  await page.evaluate("window.fixture.finishPause()");
  await resume.waitFor();
  await page.evaluate("window.fixture.pending.resolve()");
  await paint();
  expect(await resume.isVisible()).toBe(true);
  await holdPoll();
  await resume.click();
  const failure = panel.getByText("Resume could not be confirmed", { exact: true });
  await failure.waitFor();
  await page.evaluate("window.fixture.pending.reject(new Error('obsolete read'))");
  await paint();
  expect(await failure.isVisible()).toBe(true);
  expect(await panel.innerText()).not.toContain("obsolete read");
  await page.evaluate("window.fixture.current={...window.fixture.current,name:'Changed elsewhere'}");
  await page.clock.fastForward(16_000);
  await panel.getByText("Changed elsewhere").waitFor();
  expect(await failure.isVisible()).toBe(true);
  await panel.getByRole("button", { name: "History" }).click();
  await panel.getByText("No occurrences yet.").waitFor();
  expect(await panel.getByRole("alert").count()).toBe(0);
  await holdPoll();
  await panel.locator('input[name="schedule-name"]').fill("Fresh schedule");
  await create.click();
  await panel.getByText("Fresh schedule", { exact: true }).waitFor();
  await page.evaluate("window.fixture.pending.resolve()");
  await paint();
  expect(await panel.getByRole("article").count()).toBe(2);
  expect(await panel.getByText("Changed elsewhere").isVisible()).toBe(true);
  expect(errors).toEqual([]);
}, 60_000);

it("recovers live workflow events after a temporary read failure and catches up after family completion", async () => {
  // The actual WorkflowStudio uses a controlled API here. This checks browser
  // ordering and recovery; the HTTP/PostgreSQL acceptance remains separate.
  const now = "2026-11-04T00:00:00.000Z";
  const graph: WorkflowGraphDocument = { projectId: "project", boardId: "board", graphId: "graph", version: 1,
    blocks: [{ blockId: "input", kind: "input", label: "Brief", position: { x: 0, y: 0 }, config: { text: "Release" } }], edges: [],
    createdBy: "owner", updatedBy: "owner", createdAt: now, updatedAt: now };
  const run: WorkflowRun = { projectId: "project", graphId: "graph", runId: "run", graphVersion: 1,
    policy: { maxParallelism: 1, maxAttemptsPerBlock: 1 }, createdBy: "owner", createdAt: now };
  const inputs: WorkflowRunEventInput[] = [
    { type: "run_started", eventId: "event-1", observedAt: now },
    { type: "block_started", eventId: "event-2", observedAt: now, blockId: "input", attemptNumber: 1 },
    { type: "block_succeeded", eventId: "event-3", observedAt: now, blockId: "input", attemptNumber: 1, outputs: [{ portId: "value", context: { kind: "text", value: "Release" } }] },
    { type: "run_succeeded", eventId: "event-4", observedAt: now },
  ];
  const events = inputs.map((input, index) => createWorkflowRunEvent(run.runId, index + 1, input));
  const snapshots = [1, 2, 4].map(sequence => reconstructWorkflowRunSnapshot(run, graph, events.slice(0, sequence)));
  const code = `import React from'react';import{createRoot}from'react-dom/client';import{WorkflowStudio}from'/src/client/WorkflowStudio.tsx';import{workflowRunStorageKey}from'/src/client/workspace-browser-cache.ts';import'/src/client/workflow.css';
    const graph=${JSON.stringify(graph)},snapshots=${JSON.stringify(snapshots)},allEvents=${JSON.stringify(events)};
    let snapshot=snapshots[0],events=allEvents.slice(0,1);
    const fixture=window.fixture={failEvents:false,failedReads:0,eventReads:0,holdNext:false,held:false,settled:false,release:()=>{},
      advance(){snapshot=snapshots[1];events=allEvents.slice(0,2);},
      finish(){snapshot=snapshots[2];events=allEvents;}};
    const api={async listGraphs(){return[graph,{...graph,graphId:'other-graph'}]},async listModels(){return{models:[],capabilities:{imageGeneration:{enabled:false}}}},async listResearchSources(){return[]},
      async getRun(){return structuredClone(snapshot)},async listBranchRuns(){return[]},
      async listRunEvents(projectId,runId,after=0){fixture.eventReads++;if(fixture.failEvents){fixture.failedReads++;throw new Error('Controlled temporary event read failure');}
        if(fixture.holdNext){fixture.holdNext=false;fixture.held=true;await new Promise(done=>fixture.release=done);fixture.settled=true;}
        return structuredClone(events.filter(item=>item.sequence>after));}};
    localStorage.setItem(workflowRunStorageKey('project','graph'),'run');
    createRoot(document.getElementById('root')).render(<WorkflowStudio projectId="project" api={api}/>);`;
  const { page, errors } = await openWorkflowFixture(code);
  const panel = page.getByRole("region", { name: "Workflow run status" });
  await panel.getByText("run started", { exact: true }).waitFor();

  await page.evaluate("window.fixture.failEvents=true");
  await page.getByText("Controlled temporary event read failure", { exact: true }).waitFor();
  expect(await page.evaluate("window.fixture.failedReads")).toBeGreaterThan(0);
  expect(await panel.getByRole("button", { name: "Cancel run", exact: true }).isEnabled()).toBe(true);
  const readsAtFailure = await page.evaluate<number>("window.fixture.eventReads");
  await page.evaluate("window.fixture.failEvents=false");
  await expect.poll(() => page.evaluate("window.fixture.eventReads"), { timeout: 10_000 }).toBeGreaterThan(readsAtFailure);
  await expect.poll(() => page.getByText("Controlled temporary event read failure", { exact: true }).count()).toBe(0);
  await page.evaluate("window.fixture.advance()");
  await panel.getByText("Brief started", { exact: true }).waitFor();
  await expect.poll(() => page.getByText("Run updates delayed", { exact: true }).count()).toBe(0);
  expect(await panel.getByText("sequence 2", { exact: true }).count()).toBe(1);

  // The event read is held while a separate family read sees a terminal snapshot.
  // Releasing an older response must neither lose the last events nor regress it.
  await page.evaluate("window.fixture.holdNext=true");
  await page.waitForFunction("window.fixture.held");
  await page.evaluate("window.fixture.finish()");
  await expect.poll(() => panel.locator("header strong").innerText()).toBe("succeeded");
  await page.evaluate("window.fixture.release()");
  await page.waitForFunction("window.fixture.settled");
  await panel.getByText("run succeeded", { exact: true }).waitFor();
  expect(await panel.locator("header strong").innerText()).toBe("succeeded");
  expect(await panel.getByText("sequence 4", { exact: true }).count()).toBe(1);
  expect(await panel.locator(".workflow-events li").count()).toBe(4);
  const evidence = fileURLToPath(new URL("../../../../output/personal-workflow-models/live-run-recovery/browser", import.meta.url));
  mkdirSync(evidence, { recursive: true });
  await page.screenshot({ path: resolve(evidence, "01-complete-events.png") });

  // A held response from the previous graph cannot refill the new graph's panel.
  await page.reload({ waitUntil: "domcontentloaded" });
  await panel.getByText("run started", { exact: true }).waitFor();
  await page.evaluate("window.fixture.holdNext=true");
  await page.waitForFunction("window.fixture.held");
  await page.locator('select[name="workflow-graph"]').selectOption("other-graph");
  await panel.getByText("Not started", { exact: true }).waitFor();
  await page.evaluate("window.fixture.release()");
  await page.waitForFunction("window.fixture.settled");
  expect(await panel.locator("header strong").innerText()).toBe("Not started");
  expect(await panel.locator(".workflow-events li").count()).toBe(0);

  // A fresh history read can restore a completed run without starting a poll.
  // A warning from its previous visit must not reappear after that restoration.
  await page.locator('select[name="workflow-graph"]').selectOption("graph");
  await panel.getByText("run started", { exact: true }).waitFor();
  await page.evaluate("window.fixture.failEvents=true");
  await page.getByText("Run updates delayed", { exact: true }).waitFor();
  await page.locator('select[name="workflow-graph"]').selectOption("other-graph");
  await panel.getByText("Not started", { exact: true }).waitFor();
  await page.evaluate("window.fixture.failEvents=false;window.fixture.advance();window.fixture.finish()");
  await page.locator('select[name="workflow-graph"]').selectOption("graph");
  await panel.getByText("run succeeded", { exact: true }).waitFor();
  expect(await panel.locator("header strong").innerText()).toBe("succeeded");
  expect(await panel.getByText("sequence 4", { exact: true }).count()).toBe(1);
  expect(await page.getByText("Run updates delayed", { exact: true }).count()).toBe(0);
  expect(errors).toEqual([]);
}, 60_000);

it("keeps selected branch history isolated from late reads and restores a failed selection on retry", async () => {
  const now = "2026-11-04T00:00:00.000Z";
  const graph: WorkflowGraphDocument = { projectId: "project", boardId: "board", graphId: "graph", version: 1,
    blocks: [{ blockId: "input", kind: "input", label: "Brief", position: { x: 0, y: 0 }, config: { text: "Release" } }], edges: [],
    createdBy: "owner", updatedBy: "owner", createdAt: now, updatedAt: now };
  const runs = ["base", "branch-a", "branch-b"].map((runId) => {
    const failed = runId === "branch-a";
    const branch = runId === "base" ? undefined : { branchId: runId, baseRunId: "base", rootBlockId: "input", rerunMode: "local" as const, reusedBlocks: [],
      modelRoute: { providerId: "controlled", modelId: runId, displayName: failed ? "Branch A" : "Branch B" } };
    const run: WorkflowRun = { projectId: "project", graphId: "graph", runId, graphVersion: 1,
      policy: { maxParallelism: 1, maxAttemptsPerBlock: 1 }, createdBy: "owner", createdAt: now, ...(branch === undefined ? {} : { branch }) };
    const inputs: WorkflowRunEventInput[] = [
      { type: "run_started", eventId: `${runId}-1`, observedAt: now },
      { type: "block_started", eventId: `${runId}-2`, observedAt: now, blockId: "input", attemptNumber: 1 },
      failed
        ? { type: "block_failed", eventId: `${runId}-3`, observedAt: now, blockId: "input", attemptNumber: 1, error: { code: "fixture_failure", message: "Controlled branch failure", retryable: false } }
        : { type: "block_succeeded", eventId: `${runId}-3`, observedAt: now, blockId: "input", attemptNumber: 1, outputs: [{ portId: "value", context: { kind: "text", value: runId } }] },
      failed
        ? { type: "run_failed", eventId: `${runId}-4`, observedAt: now, reason: "Controlled branch failure" }
        : { type: "run_succeeded", eventId: `${runId}-4`, observedAt: now },
    ];
    const events = inputs.map((input, index) => createWorkflowRunEvent(runId, index + 1, input));
    const comparison: WorkflowBranchComparison | undefined = branch === undefined ? undefined : {
      branchId: branch.branchId, branchRunId: runId, baseRunId: "base", rootBlockId: "input", rerunMode: "local", modelRoute: branch.modelRoute,
      blocks: [{ blockId: "input", outcome: failed ? "incomplete" : "changed" }],
    };
    return { snapshot: reconstructWorkflowRunSnapshot(run, graph, events), events, comparison };
  });
  const code = `import React from'react';import{createRoot}from'react-dom/client';import{WorkflowStudio}from'/src/client/WorkflowStudio.tsx';import{workflowRunStorageKey}from'/src/client/workspace-browser-cache.ts';import'/src/client/workflow.css';
    const graph=${JSON.stringify(graph)},runs=${JSON.stringify(runs)};
    const find=runId=>{const value=runs.find(item=>item.snapshot.run.runId===runId);if(!value)throw new Error('Unexpected fixture run');return value;};
    const fixture=window.fixture={holdNext:false,held:false,settled:false,failComparison:false,holdComparison:false,comparisonHeld:false,comparisonSettled:false,release:()=>{},releaseComparison:()=>{}};
    const api={async listGraphs(){return[graph,{...graph,graphId:'other-graph'}]},async listModels(){return{models:[],capabilities:{imageGeneration:{enabled:false}}}},async listResearchSources(){return[]},
      async getRun(projectId,runId){return structuredClone(find(runId).snapshot)},async listBranchRuns(){return structuredClone(runs.slice(1).map(item=>item.snapshot))},
      async listRunEvents(projectId,runId){if(runId==='branch-a'&&fixture.holdNext){fixture.holdNext=false;fixture.held=true;fixture.settled=false;await new Promise(done=>fixture.release=done);fixture.settled=true;}return structuredClone(find(runId).events)},
      async compareRun(projectId,runId){if(fixture.failComparison)throw new Error('Controlled comparison read failure');if(fixture.holdComparison){fixture.holdComparison=false;fixture.comparisonHeld=true;await new Promise(done=>fixture.releaseComparison=done);fixture.comparisonSettled=true;}return structuredClone(find(runId).comparison)}};
    localStorage.setItem(workflowRunStorageKey('project','graph'),'base');
    createRoot(document.getElementById('root')).render(<WorkflowStudio projectId="project" api={api}/>);`;
  const { page, errors } = await openWorkflowFixture(code);
  const panel = page.getByRole("region", { name: "Workflow run status" });
  const branchA = panel.getByRole("button", { name: /^Branch A/ });
  const branchB = panel.getByRole("button", { name: /^Branch B/ });
  await panel.getByText("run succeeded", { exact: true }).waitFor();
  await page.evaluate("window.fixture.holdNext=true");
  await branchA.click();
  await page.waitForFunction("window.fixture.held");
  await branchB.click();
  await panel.locator(".workflow-branch-summary").getByText("Branch B", { exact: true }).waitFor();
  await panel.locator(".workflow-comparison").getByText("changed", { exact: true }).waitFor();
  await page.evaluate("window.fixture.release()");
  await page.waitForFunction("window.fixture.settled");
  await page.evaluate("new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))");
  expect(await panel.getByText("run failed", { exact: true }).count()).toBe(0);
  expect(await panel.getByText("run succeeded", { exact: true }).count()).toBe(1);
  expect(await panel.locator(".workflow-comparison").getByText("changed", { exact: true }).count()).toBe(1);
  expect(await page.evaluate((key: string) => localStorage.getItem(key), workflowRunStorageKey("project", "graph"))).toBe("branch-b");

  // Late branch history must also stay out of an entirely different graph.
  await page.evaluate("window.fixture.holdNext=true;window.fixture.held=false");
  await branchA.click();
  await page.waitForFunction("window.fixture.held");
  expect(await panel.locator(".workflow-events li").count()).toBe(0);
  expect(await panel.locator(".workflow-comparison").count()).toBe(0);
  await page.locator('select[name="workflow-graph"]').selectOption("other-graph");
  await panel.getByText("Not started", { exact: true }).waitFor();
  await page.evaluate("window.fixture.release()");
  await page.waitForFunction("window.fixture.settled");
  await page.evaluate("new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))");
  expect(await panel.locator(".workflow-events li").count()).toBe(0);
  expect(await panel.locator(".workflow-comparison").count()).toBe(0);

  // Failed selection remains remembered and the existing recovery control retries it.
  await page.locator('select[name="workflow-graph"]').selectOption("graph");
  await panel.getByText("run failed", { exact: true }).waitFor();
  await page.evaluate("window.fixture.failComparison=true");
  await branchB.click();
  await page.getByText("Controlled comparison read failure", { exact: true }).waitFor();
  expect(await panel.locator("header strong").innerText()).toBe("Unconfirmed");
  expect(await page.getByRole("button", { name: "Run", exact: true }).isEnabled()).toBe(false);
  await page.evaluate("window.fixture.failComparison=false");
  await page.getByRole("button", { name: "Retry loading run", exact: true }).click();
  await panel.getByText("run succeeded", { exact: true }).waitFor();
  expect(await panel.locator(".workflow-branch-summary").getByText("Branch B", { exact: true }).count()).toBe(1);

  // An admitted action finishes against its selected branch before navigation.
  await page.evaluate("window.fixture.holdComparison=true");
  await panel.getByRole("button", { name: "Compare", exact: true }).click();
  await page.waitForFunction("window.fixture.comparisonHeld");
  expect(await branchA.isDisabled()).toBe(true);
  expect(await page.locator('select[name="workflow-graph"]').isDisabled()).toBe(true);
  await page.evaluate("window.fixture.releaseComparison()");
  await page.waitForFunction("window.fixture.comparisonSettled");
  await expect.poll(() => branchA.isDisabled()).toBe(false);
  expect(errors).toEqual([]);
}, 60_000);

it("does not overlap slow family polls and stops immediately once runs are terminal", async () => {
  const now = "2026-11-04T00:00:00.000Z";
  const graph: WorkflowGraphDocument = { projectId: "project", boardId: "board", graphId: "graph", version: 1,
    blocks: [{ blockId: "input", kind: "input", label: "Brief", position: { x: 0, y: 0 }, config: { text: "Release" } }], edges: [],
    createdBy: "owner", updatedBy: "owner", createdAt: now, updatedAt: now };
  const baseRun: WorkflowRun = { projectId: "project", graphId: "graph", runId: "base", graphVersion: 1,
    policy: { maxParallelism: 1, maxAttemptsPerBlock: 1 }, createdBy: "owner", createdAt: now };
  const branchRun: WorkflowRun = { ...baseRun, runId: "branch-1", branch: { branchId: "branch-1", baseRunId: "base", rootBlockId: "input", rerunMode: "local", reusedBlocks: [] } };
  const runningEvents = [createWorkflowRunEvent("branch-1", 1, { type: "run_started", eventId: "b-1", observedAt: now })];
  const succeededEvents = [
    ...runningEvents,
    createWorkflowRunEvent("branch-1", 2, { type: "block_started", eventId: "b-2", observedAt: now, blockId: "input", attemptNumber: 1 }),
    createWorkflowRunEvent("branch-1", 3, { type: "block_succeeded", eventId: "b-3", observedAt: now, blockId: "input", attemptNumber: 1, outputs: [{ portId: "value", context: { kind: "text", value: "Release" } }] }),
    createWorkflowRunEvent("branch-1", 4, { type: "run_succeeded", eventId: "b-4", observedAt: now }),
  ];
  const baseEvents = [
    createWorkflowRunEvent("base", 1, { type: "run_started", eventId: "a-1", observedAt: now }),
    createWorkflowRunEvent("base", 2, { type: "block_started", eventId: "a-2", observedAt: now, blockId: "input", attemptNumber: 1 }),
    createWorkflowRunEvent("base", 3, { type: "block_succeeded", eventId: "a-3", observedAt: now, blockId: "input", attemptNumber: 1, outputs: [{ portId: "value", context: { kind: "text", value: "Release" } }] }),
    createWorkflowRunEvent("base", 4, { type: "run_succeeded", eventId: "a-4", observedAt: now }),
  ];
  const baseSnapshot = reconstructWorkflowRunSnapshot(baseRun, graph, baseEvents);
  const runningBranch = reconstructWorkflowRunSnapshot(branchRun, graph, runningEvents);
  const terminalBranch = reconstructWorkflowRunSnapshot(branchRun, graph, succeededEvents);

  const code = `import React from 'react';import { createRoot } from 'react-dom/client';import { WorkflowStudio } from '/src/client/WorkflowStudio.tsx';import { workflowRunStorageKey } from '/src/client/workspace-browser-cache.ts';import '/src/client/workflow.css';
    const graph = ${JSON.stringify(graph)};
    const baseSnapshot = ${JSON.stringify(baseSnapshot)};
    const runningBranch = ${JSON.stringify(runningBranch)};
    const terminalBranch = ${JSON.stringify(terminalBranch)};
    const baseEvents = ${JSON.stringify(baseEvents)};
    const fixture = window.fixture = { inFlightBranchReads: 0, maxConcurrentBranchReads: 0, branchReads: 0, baseReads: 0, terminal: false, releaseBranchRead: null };
    const api = {
      async listGraphs() { return [graph]; },
      async listModels() { return { models: [], capabilities: { imageGeneration: { enabled: false } } }; },
      async listResearchSources() { return []; },
      async listBranchRuns() { return [structuredClone(fixture.terminal ? terminalBranch : runningBranch)]; },
      async getRun(_projectId, runId) {
        if (runId === 'base') { fixture.baseReads++; return structuredClone(baseSnapshot); }
        fixture.branchReads++;
        fixture.inFlightBranchReads++;
        fixture.maxConcurrentBranchReads = Math.max(fixture.maxConcurrentBranchReads, fixture.inFlightBranchReads);
        try {
          if (!fixture.terminal) {
            await new Promise((resolve) => { fixture.releaseBranchRead = resolve; });
          }
          return structuredClone(fixture.terminal ? terminalBranch : runningBranch);
        } finally {
          fixture.inFlightBranchReads--;
        }
      },
      async listRunEvents() { return structuredClone(baseEvents); },
    };
    localStorage.setItem(workflowRunStorageKey('project', 'graph'), 'base');
    createRoot(document.getElementById('root')).render(<WorkflowStudio projectId="project" api={api} />);`;
  const { page, errors } = await openWorkflowFixture(code);
  await page.waitForFunction("window.fixture.branchReads >= 1");
  // Wait longer than 2x poll interval while the first family read is still pending.
  await page.waitForTimeout(900);
  expect(await page.evaluate("window.fixture.maxConcurrentBranchReads")).toBe(1);
  // Already-terminal base run is not redundantly re-fetched during family polling.
  expect(await page.evaluate("window.fixture.baseReads")).toBeLessThanOrEqual(2);
  await page.evaluate("window.fixture.terminal = true; window.fixture.releaseBranchRead?.()");
  await page.waitForTimeout(700);
  const readsAfterTerminal = await page.evaluate("window.fixture.branchReads") as number;
  await page.waitForTimeout(700);
  expect(await page.evaluate("window.fixture.branchReads")).toBe(readsAfterTerminal);
  expect(errors).toEqual([]);
}, 60_000);
