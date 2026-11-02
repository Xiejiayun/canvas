import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { expect, it, onTestFinished } from "vitest";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");

it("waits for a loaded Board revision, then fences history actions until Candidate Apply and refresh finish", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const code = `import React,{useState}from'react';import{createRoot}from'react-dom/client';import{WorkspaceShell}from'/src/client/WorkspaceShell.tsx';import{initialOperatorState}from'/src/client/operator-state.ts';import{createInitialWorkspaceState}from'/src/client/workspace-state.ts';import'/src/client/styles.css';import'/src/client/home.css';
    const noop=()=>{};window.historyRequests=[];window.historyActions=[];const history={list:()=>new Promise((resolve,reject)=>window.historyRequests.push({resolve,reject}))};
    const initial=createInitialWorkspaceState();Object.assign(initial,{stage:'workspace',projectId:'project',boardId:'board'});
    function Test(){const[state,setState]=useState(initial),[operator,setOperator]=useState(initialOperatorState);window.loadWorkspace=()=>setState(current=>({...current,boardRevision:1}));window.startApply=()=>setOperator({...initialOperatorState,candidateActions:{candidate:{busy:'apply'}}});window.finishApply=()=>{setState(current=>({...current,boardRevision:2}));setOperator(initialOperatorState);};
      return React.createElement(WorkspaceShell,{state,operator,boardHistory:history,onBoardHistoryAction:async entry=>{window.historyActions.push(entry);},workspaceAccess:{projectId:'project',role:'owner',actor:{actorId:'owner',email:'owner@example.com',displayName:'Owner'},capabilities:{read:true,edit:true,comment:false,manageMembers:false}},view:'canvas',dispatch:noop,onViewChange:noop,onHome:noop,onPrompt:noop,onOrganizeCanvas:noop,onLoadArtifactHistory:noop,onRestoreArtifactRevision:noop,onGenerateVariants:noop,onKeep:noop,onRevert:noop,onPreviewCandidate:noop,onApplyCandidate:noop,onRetryAgentTask:noop,onCancelAgentTask:noop,onInspectAgentArtifact:noop});}
    createRoot(document.getElementById('root')).render(React.createElement(Test));`;
  const cacheRoot = resolve(root, "node_modules/.cache/candidate-history-tests");
  mkdirSync(cacheRoot, { recursive: true });
  const cacheDir = mkdtempSync(resolve(cacheRoot, "vite-"));
  onTestFinished(() => { if (dirname(cacheDir) !== cacheRoot) throw new Error("Test cache escaped cleanup directory."); rmSync(cacheDir, { recursive: true, force: true }); });
  const vite = await createServer({ root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" }, plugins: [{ name: "candidate-history-test", resolveId(id) { if (id === "virtual:candidate-history-test") return "\0candidate-history-test"; }, load(id) { if (id === "\0candidate-history-test") return code; }, configureServer(server) { server.middlewares.use(async (request, response, next) => {
    if (request.url !== "/test") return next();
    response.setHeader("content-type", "text/html"); response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><title>Candidate history race</title><link rel="icon" href="data:,"></head><body><div id="root"></div><script type="module" src="/@id/virtual:candidate-history-test"></script></body></html>'));
  }); } }], server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } });
  await vite.listen();
  const address = vite.httpServer!.address();
  if (!address || typeof address === "string") throw new Error("Test server has no port");
  const executablePath = process.env["BROWSER_EXECUTABLE_PATH"] || undefined;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }).catch(async (error: unknown) => { await vite.close(); throw error; });
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${address.port}/test`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    const redo = page.getByRole("button", { name: "Redo", exact: true });
    await undo.waitFor();
    await page.evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
    expect(await page.evaluate("window.historyRequests.length")).toBe(0);
    expect(await undo.isDisabled()).toBe(true);
    expect(await redo.isDisabled()).toBe(true);
    expect(await page.getByRole("alert").count()).toBe(0);
    await page.keyboard.press("Control+z"); await page.keyboard.press("Control+Shift+z");
    expect(await page.evaluate("window.historyActions")).toEqual([]);
    await page.evaluate("window.loadWorkspace()");
    const entry = (id: string, nextAction: "undo" | "redo", sequence: number) => ({ originalTransactionId: id, expectedTransactionId: id, nextAction, lastActionSequence: sequence, acceptedAt: "2026-10-30T00:00:00.000Z", operationTypes: ["replaceArtifactRevision"], available: true });
    const resolveHistory = async (index: number, boardRevision: number, nextUndo = entry("candidate-transaction", "undo", 2)) => {
      await expect.poll(() => page.evaluate("window.historyRequests.length")).toBe(index + 1);
      await page.evaluate(({ index, boardRevision, nextUndo }: { index: number; boardRevision: number; nextUndo: unknown }) => {
        (window as unknown as { historyRequests: Array<{ resolve(value: unknown): void }> }).historyRequests[index]!.resolve({ boardId: "board", boardRevision, entries: [nextUndo], nextBeforeSequence: null, nextUndo, nextRedo: null });
      }, { index, boardRevision, nextUndo });
    };
    await expect.poll(() => page.evaluate("window.historyRequests.length")).toBe(1);
    await expect.poll(() => undo.isDisabled()).toBe(true);
    await page.evaluate(({ undoEntry, redoEntry }: { undoEntry: unknown; redoEntry: unknown }) => (window as unknown as { historyRequests: Array<{ resolve(value: unknown): void }> }).historyRequests[0]!.resolve({ boardId: "board", boardRevision: 1, entries: [undoEntry, redoEntry], nextBeforeSequence: null, nextUndo: undoEntry, nextRedo: redoEntry }), { undoEntry: entry("old-undo", "undo", 1), redoEntry: entry("old-redo", "redo", 1) });
    await expect.poll(() => undo.isEnabled()).toBe(true);
    await expect.poll(() => redo.isEnabled()).toBe(true);
    await page.evaluate("window.startApply()");
    await expect.poll(() => undo.isDisabled()).toBe(true);
    expect(await redo.isDisabled()).toBe(true);
    await page.keyboard.press("Control+z"); await page.keyboard.press("Control+Shift+z");
    expect(await page.evaluate("window.historyActions")).toEqual([]);
    expect(await page.evaluate("window.historyRequests.length")).toBe(1);
    await page.evaluate("window.finishApply()");
    await expect.poll(() => page.evaluate("window.historyRequests.length")).toBe(2);
    expect(await undo.isDisabled()).toBe(true);
    await page.keyboard.press("Control+z");
    expect(await page.evaluate("window.historyActions")).toEqual([]);
    await resolveHistory(1, 2);
    await expect.poll(() => undo.isEnabled()).toBe(true);
    await undo.click();
    await expect.poll(() => page.evaluate("window.historyActions.map(entry=>entry.expectedTransactionId)")).toEqual(["candidate-transaction"]);
    await expect.poll(() => undo.isDisabled()).toBe(true);
    await resolveHistory(2, 2);
    await page.getByLabel("More workspace tools", { exact: true }).click();
    await page.getByRole("button", { name: "Canvas history", exact: true }).click();
    const drawer = page.getByRole("complementary", { name: "Canvas history", exact: true });
    await drawer.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect.poll(() => page.evaluate("window.historyRequests.length")).toBe(4);
    expect(await drawer.getByRole("button", { name: "Undo", exact: true }).count()).toBe(0);
    expect(await drawer.textContent()).toContain("Loading canvas history");
    await page.keyboard.press("Control+z");
    expect(await page.evaluate("window.historyActions.length")).toBe(1);
    await resolveHistory(3, 3);
    await drawer.getByRole("button", { name: "Close canvas history", exact: true }).click();
    await expect.poll(() => undo.isDisabled()).toBe(true);
    expect(await page.getByRole("alert").textContent()).toContain("Canvas history changed");
    expect(errors).toEqual([]);
  } finally { await browser.close(); await vite.close(); }
}, 120_000);
