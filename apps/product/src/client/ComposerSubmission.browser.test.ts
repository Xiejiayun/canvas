import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { it } from "vitest";
import { createServer } from "vite";

interface ComposerFixtureWindow { setConditions(value: unknown): void; submissions: Array<{ prompt: string }> }

it("protects composition and retains the draft while every submit path is unavailable", async () => {
const root = fileURLToPath(new URL("../../../..", import.meta.url)), output = resolve(root, "output/composer-input/browser");
await mkdir(output, { recursive: true });
const cacheDir = await mkdtemp(resolve(output, "vite-"));
const product = resolve(root, "apps/product");
const sourceHash = createHash("sha256").update(await readFile(resolve(product, "src/client/WorkspaceShell.tsx"))).digest("hex");
const { chromium } = createRequire(resolve(root, "apps/browser-runner/package.json"))("playwright");
const code = `import React,{useRef,useState}from'react';import{createRoot}from'react-dom/client';
import{CanvasAssistant}from'/src/client/WorkspaceShell.tsx';import{initialOperatorState}from'/src/client/operator-state.ts';
import{createInitialWorkspaceState}from'/src/client/workspace-state.ts';import'/src/client/styles.css';
const initial=createInitialWorkspaceState({projectId:'project',projectName:'Input check',intent:'Input check',prototypes:[],conversations:[]}),noop=()=>{};
window.submissions=[];
function Fixture(){const[conditions,setConditions]=useState({}),inputRef=useRef(null);window.setConditions=setConditions;
return React.createElement(CanvasAssistant,{state:{...initial,...conditions.state},operator:{...initialOperatorState,...conditions.operator},
workspaceAccess:{projectId:'project',role:'owner',actor:{actorId:'owner',displayName:'Owner'},capabilities:{edit:true,comment:false,manageMembers:false}},
dispatch:noop,onPrompt:value=>window.submissions.push(value),onGenerateVariants:noop,onPreviewCandidate:noop,onApplyCandidate:noop,onRetryAgentTask:noop,onCancelAgentTask:noop,onInspectAgentArtifact:noop,inputRef});}
createRoot(document.getElementById('root')).render(React.createElement(Fixture));`;
const vite = await createServer({ root: product, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
  plugins: [{ name: "composer-input-inspection", enforce: "pre", resolveId(id) { if (id === "virtual:composer-input") return "\0composer-input"; },
    load(id) { if (id === "\0composer-input") return code;
    },
    configureServer(server) { server.middlewares.use(async (request, response, next) => {
      if (request.url !== "/test") return next();
      response.setHeader("content-type", "text/html"); response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"></head><body><div id="root"></div><script type="module" src="/@id/virtual:composer-input"></script></body></html>'));
    }); } }], server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } });
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const cases: Array<Record<string, unknown>> = [], errors: string[] = [];
try {
  await vite.listen(); const address = vite.httpServer!.address(); assert.ok(address && typeof address !== "string");
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on("pageerror", (error: Error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${address.port}/test`);
  const prompt = page.locator('textarea[name="canvas-prompt"]'), send = page.getByRole("button", { name: "Send prompt", exact: true });
  await prompt.waitFor();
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
  const passed = errors.length === 0 && cases.every(value => value.passed === true);
  await page.screenshot({ path: resolve(output, "composer.png") });
  await writeFile(resolve(output, "result.json"), JSON.stringify({ status: passed ? "passed" : "failed", sourceHash, sourceIntegration: true, scope: "Actual CanvasAssistant and React/browser events with controlled state and submission observer; synthetic composition events, no OS IME or model/backend execution", cases, errors }, null, 2));
  assert.ok(passed, "Composer input inspection found rejected-input loss or composition submission; inspect result.json");
} finally {
  await browser?.close(); await vite.close();
  assert.equal(dirname(cacheDir), output, "Composer test cache escaped its owned directory");
  await rm(cacheDir, { recursive: true, force: true });
}

}, 180_000);
