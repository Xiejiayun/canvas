import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { it } from "vitest";
import { BROWSER_TEST_MOUNT_TIMEOUT_MS, createIsolatedBrowserViteCache, startWarmBrowserViteServer } from "../test/browser-vite-harness";

interface ComposerFixtureWindow { setConditions(value: unknown): void; submissions: Array<{ prompt: string; referenceImages?: unknown[]; artifactReferences: unknown[] }>; submitMode: string; resolveSubmission(value: unknown): void; rejectSubmission(reason: Error): void }

it("protects composition and retains the draft while every submit path is unavailable", async () => {
const root = fileURLToPath(new URL("../../../..", import.meta.url)), output = resolve(root, "output/composer-input/browser");
await mkdir(output, { recursive: true });
const { cacheDir, cleanup } = createIsolatedBrowserViteCache(output);
const product = resolve(root, "apps/product");
const sourceHash = createHash("sha256").update(await readFile(resolve(product, "src/client/WorkspaceShell.tsx"))).digest("hex");
const { chromium } = createRequire(resolve(root, "apps/browser-runner/package.json"))("playwright");
const code = `import React,{useRef,useState}from'react';import{createRoot}from'react-dom/client';
import{CanvasAssistant}from'/src/client/WorkspaceShell.tsx';import{initialOperatorState}from'/src/client/operator-state.ts';
import{createInitialWorkspaceState}from'/src/client/workspace-state.ts';import{createDiagramPrototype}from'/src/client/model.ts';import'/src/client/styles.css';
const reference={...createDiagramPrototype('reference','Reference',{x:0,y:0}),title:'Reference',boardElementId:'reference-element',artifactRevisionId:'reference-r1'};
const initial=createInitialWorkspaceState({projectId:'project',projectName:'Input check',intent:'Input check',prototypes:[reference],conversations:[]}),noop=()=>{};
window.submissions=[];window.submitMode='ack';
function Fixture(){const[conditions,setConditions]=useState({}),inputRef=useRef(null);window.setConditions=setConditions;
return React.createElement(React.Activity,{mode:conditions.paused?'hidden':'visible'},React.createElement(CanvasAssistant,{key:conditions.board,state:{...initial,...conditions.state},operator:{...initialOperatorState,...conditions.operator},
workspaceAccess:{projectId:'project',role:'owner',actor:{actorId:'owner',displayName:'Owner'},capabilities:{edit:true,comment:false,manageMembers:false}},
dispatch:noop,onPrompt:value=>{window.submissions.push(value);if(window.submitMode==='hold')return new Promise((resolve,reject)=>{window.resolveSubmission=resolve;window.rejectSubmission=reject});if(window.submitMode==='fail')throw Error('Controlled retention failure');if(window.submitMode==='void')return;return {retained:true};},onGenerateVariants:noop,onPreviewCandidate:noop,onApplyCandidate:noop,onRetryAgentTask:noop,onCancelAgentTask:noop,onInspectAgentArtifact:noop,inputRef}));}
createRoot(document.getElementById('root')).render(React.createElement(Fixture));`;
const vite = await startWarmBrowserViteServer({ root: product, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
  plugins: [{ name: "composer-input-inspection", enforce: "pre", resolveId(id) { if (id === "virtual:composer-input") return "\0composer-input"; },
    load(id) { if (id === "\0composer-input") return code;
    },
    configureServer(server) { server.middlewares.use(async (request, response, next) => {
      if (request.url !== "/test") return next();
      response.setHeader("content-type", "text/html"); response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"></head><body><div id="root"></div><script type="module" src="/@id/virtual:composer-input"></script></body></html>'));
    }); } }], server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } }, ["virtual:composer-input"]);
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const cases: Array<Record<string, unknown>> = [], errors: string[] = [];
try {
  const address = vite.httpServer!.address(); assert.ok(address && typeof address !== "string");
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on("pageerror", (error: Error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${address.port}/test`, { waitUntil: "domcontentloaded", timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
  const prompt = page.locator('textarea[name="canvas-prompt"]'), send = page.getByRole("button", { name: "Send prompt", exact: true });
  await prompt.waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
  const settle = () => page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  const draft = "保留我的中文编辑要求";
  const scenarios: Array<{ name: string; conditions: Record<string, unknown>; expectedDisabled: boolean; event?: Record<string, unknown> }> = [
    { name: "composing-enter", conditions: {}, expectedDisabled: false, event: { key: "Enter", code: "Enter", isComposing: true } },
    { name: "composition-keycode-229", conditions: {}, expectedDisabled: false, event: { key: "Enter", code: "Enter", keyCode: 229 } },
    { name: "generation-running", conditions: { state: { busyGenerationIds: ["fixture-running"] } }, expectedDisabled: true },
    { name: "save-pending", conditions: { state: { pendingSavePrototypeIds: ["fixture-draft"] } }, expectedDisabled: true },
    { name: "save-in-flight", conditions: { state: { saveInFlight: { prototypeId: "fixture-draft" } } }, expectedDisabled: true },
    { name: "context-not-ready", conditions: { state: { contextRevisionId: "fixture-context" } }, expectedDisabled: true },
    { name: "sync-error", conditions: { state: { syncStatus: "error" } }, expectedDisabled: true },
    { name: "operator-busy", conditions: { operator: { busy: "fixture-operation" } }, expectedDisabled: true },
  ];
  for (const scenario of scenarios) {
    await page.evaluate((conditions: unknown) => { (window as unknown as ComposerFixtureWindow).setConditions(conditions); (window as unknown as ComposerFixtureWindow).submissions = []; }, scenario.conditions);
    await settle(); await prompt.fill(draft);
    const disabled = await send.isDisabled();
    if (scenario.event) await prompt.dispatchEvent("keydown", scenario.event); else await prompt.press("Enter");
    await settle();
    const submissions = await page.evaluate("window.submissions"), retained = await prompt.inputValue();
    const passed = disabled === scenario.expectedDisabled && submissions.length === 0 && retained === draft;
    cases.push({ name: scenario.name, disabled, passed, submissions, retained });
    if (!passed) await page.screenshot({ path: resolve(output, `${scenario.name}.png`) });
    if (scenario.expectedDisabled) {
      await prompt.fill(draft); await page.evaluate("window.submissions = []");
      await page.evaluate(() => document.querySelector<HTMLFormElement>(".canvas-chatbox")!.requestSubmit()); await settle();
      const submitted = await page.evaluate("window.submissions");
      cases.push({ name: `${scenario.name}-native-form`, passed: submitted.length === 0 && await prompt.inputValue() === draft, submissions: submitted });
    }
  }
  await page.evaluate(() => { (window as unknown as ComposerFixtureWindow).setConditions({}); (window as unknown as ComposerFixtureWindow).submissions = []; }); await settle(); await prompt.fill(draft);
  await prompt.press("Shift+Enter"); await settle();
  cases.push({ name: "shift-enter-keeps-newline", passed: await prompt.inputValue() === `${draft}\n` && (await page.evaluate("window.submissions")).length === 0 });
  await prompt.fill(draft);
  await prompt.press("Enter"); await settle();
  const submissions = await page.evaluate("window.submissions");
  cases.push({ name: "ordinary-enter-submits-once", passed: submissions.length === 1 && submissions[0].prompt === draft && await prompt.inputValue() === "" });
  const warnsOnUnload = () => page.evaluate(() => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  assert.equal(await warnsOnUnload(), false);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  await prompt.fill("@Ref"); await page.getByRole("option", { name: /@Reference/ }).click();
  await prompt.fill(""); await settle();
  assert.equal(await warnsOnUnload(), true, "A pinned reference alone is an unsent draft");
  await page.getByRole("button", { name: "Remove Reference", exact: true }).click(); await settle();
  assert.equal(await warnsOnUnload(), false);
  await page.locator('.generation-image-attachments input[type="file"]').setInputFiles({ name: "only.png", mimeType: "image/png", buffer: png });
  const onlyImage = page.getByRole("button", { name: "Remove image only.png", exact: true });
  await onlyImage.waitFor(); await settle();
  assert.equal(await warnsOnUnload(), true, "An attached image alone is an unsent draft");
  await onlyImage.click(); await settle();
  assert.equal(await warnsOnUnload(), false);
  await prompt.fill("@Ref"); await page.getByRole("option", { name: /@Reference/ }).click();
  const original = "@Reference 原提交：请保留图片和所选引用。";
  await prompt.fill(original);
  await page.locator('.generation-image-attachments input[type="file"]').setInputFiles({ name: "original.png", mimeType: "image/png", buffer: png });
  const originalImage = page.getByRole("button", { name: "Remove image original.png", exact: true });
  await originalImage.waitFor();
  await page.evaluate(() => { const fixture = window as unknown as ComposerFixtureWindow; fixture.submissions = []; fixture.submitMode = "hold"; });
  await send.click(); await settle();
  assert.equal(await prompt.inputValue(), original); assert.equal(await originalImage.isVisible(), true); assert.equal(await send.isDisabled(), true);
  await prompt.press("Enter"); await page.locator(".canvas-chatbox").evaluate((form: HTMLFormElement) => form.requestSubmit());
  assert.equal((await page.evaluate(() => (window as unknown as ComposerFixtureWindow).submissions)).length, 1);
  const newer = "下一份需求草稿，旧请求确认后不能清掉。";
  await prompt.fill(newer);
  await page.getByRole("button", { name: "Remove Reference", exact: true }).click();
  await originalImage.click();
  await page.locator('.generation-image-attachments input[type="file"]').setInputFiles({ name: "newer.png", mimeType: "image/png", buffer: png });
  const newerImage = page.getByRole("button", { name: "Remove image newer.png", exact: true });
  await newerImage.waitFor();
  await page.evaluate(() => (window as unknown as ComposerFixtureWindow).resolveSubmission({ retained: true })); await settle();
  assert.equal(await prompt.inputValue(), newer); assert.equal(await newerImage.isVisible(), true);
  const captured = (await page.evaluate(() => (window as unknown as ComposerFixtureWindow).submissions))[0];
  assert.equal(captured.prompt, original); assert.equal(captured.referenceImages.length, 1); assert.equal(captured.artifactReferences.length, 1);
  assert.equal(captured.referenceImages[0].name, "original.png");
  cases.push({ name: "durable-acknowledgement-preserves-newer-draft-and-frozen-original", passed: true });
  await page.evaluate(() => { (window as unknown as ComposerFixtureWindow).submitMode = "fail"; });
  await send.click(); await page.getByText("Controlled retention failure", { exact: true }).waitFor();
  assert.equal(await prompt.inputValue(), newer); assert.equal(await newerImage.isVisible(), true);
  await page.evaluate(() => { (window as unknown as ComposerFixtureWindow).submitMode = "void"; });
  await send.click(); await settle();
  assert.equal(await prompt.inputValue(), newer); assert.equal(await newerImage.isVisible(), true);
  cases.push({ name: "failure-or-missing-acknowledgement-keeps-input", passed: true });
  await page.screenshot({ path: resolve(output, "retained-newer-draft.png") });
  await page.evaluate(() => { (window as unknown as ComposerFixtureWindow).submitMode = "hold"; });
  await send.click(); await settle();
  await page.evaluate(() => (window as unknown as ComposerFixtureWindow).resolveSubmission({ retained: true })); await settle();
  assert.equal(await prompt.inputValue(), ""); assert.equal(await newerImage.count(), 0);
  assert.equal(await warnsOnUnload(), false, "A retained submission no longer needs an unload warning");
  cases.push({ name: "acknowledged-unchanged-draft-clears-once", passed: true });
  // A session check can hide the same composer while a local write settles.
  const pause = async (paused: boolean, board?: string) => {
    await page.evaluate((value: unknown) => (window as unknown as ComposerFixtureWindow).setConditions(value), { paused, board });
    await prompt.waitFor({ state: paused ? "hidden" : "visible" });
    await settle();
  };
  await page.evaluate("window.submissions = []");
  await prompt.fill(original); await send.click(); await settle();
  await prompt.fill(newer);
  await pause(true);
  await page.evaluate(() => (window as unknown as ComposerFixtureWindow).rejectSubmission(new Error("Retention interrupted")));
  await pause(false);
  assert.equal(await prompt.inputValue(), newer);
  assert.equal(await send.isEnabled(), true, "A failed write during suspension releases the composer");
  assert.equal(await page.getByRole("alert").innerText(), "Retention interrupted");
  assert.equal(await warnsOnUnload(), true);
  assert.equal(await page.evaluate("window.submissions.length"), 1);
  cases.push({ name: "paused-failure-explains-and-unlocks-without-resubmission", passed: true });

  for (const changed of [true, false]) {
    await prompt.fill(original); await send.click(); await settle();
    if (changed) await prompt.fill(newer);
    await pause(true);
    await page.evaluate(() => (window as unknown as ComposerFixtureWindow).resolveSubmission({ retained: true }));
    await pause(false);
    assert.equal(await prompt.inputValue(), changed ? newer : "");
    assert.equal(await warnsOnUnload(), changed);
    assert.equal(await page.getByRole("alert").count(), 0);
    await prompt.fill(newer);
    assert.equal(await send.isEnabled(), true);
  }
  assert.equal(await page.evaluate("window.submissions.length"), 3);
  cases.push({ name: "paused-acknowledgement-only-clears-unchanged-draft", passed: true });

  await send.click(); await settle(); await pause(true);
  await pause(false, "another-board"); await prompt.fill("Another board");
  await page.evaluate(() => (window as unknown as ComposerFixtureWindow).rejectSubmission(new Error("Previous board failed")));
  await settle();
  assert.equal(await prompt.inputValue(), "Another board");
  assert.equal(await page.getByRole("alert").count(), 0);
  assert.equal(await send.isEnabled(), true);
  assert.equal(await page.evaluate("window.submissions.length"), 4);
  cases.push({ name: "unmounted-composer-cannot-change-new-board", passed: true });
  const passed = errors.length === 0 && cases.every(value => value.passed === true);
  await page.screenshot({ path: resolve(output, "composer.png") });
  await writeFile(resolve(output, "result.json"), JSON.stringify({ status: passed ? "passed" : "failed", sourceHash, sourceIntegration: true, scope: "Actual CanvasAssistant and React/browser events with controlled state and submission observer; synthetic composition events, no OS IME or model/backend execution", cases, errors }, null, 2));
  assert.ok(passed, "Composer input inspection found rejected-input loss or composition submission; inspect result.json");
} finally {
  await browser?.close(); await vite.close();
  cleanup();
}

}, 180_000);
