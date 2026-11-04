/** Live opt-in acceptance: real App, HTTP streaming, Copilot inference and native search.
 * Canvas authentication and account metadata are isolated loopback fixtures; OAuth is not exercised.
 * Run: pnpm exec tsx scripts/verify_copilot_browser_live.ts
 * Optional CANVAS_COPILOT_TEST_MODEL/TOKEN/LOGIN/OUTPUT_DIR configure the live run.
 */
import { execFile } from "node:child_process";
import assert from "node:assert/strict";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";
import { createServer, type ViteDevServer } from "vite";
import { createProductServer, type ApiHandler, type ProductApiHandlers } from "../apps/product/src/server/app.js";
import type { ProductAuthService, ProductRequestIdentity } from "../apps/product/src/server/google-auth.js";
import { CopilotPrototypeGenerationProvider } from "../packages/product-runtime/src/copilot-prototype-generation-provider.js";
import { deterministicPrototypeGenerationProvider, type PrototypeGenerationProgress, type PrototypeGenerationProvider, type PrototypeGenerationResult } from "../packages/product-runtime/src/prototype-generation-provider.js";
import { diagramToSvg } from "../packages/product-runtime/src/diagram-export.js";
import { CdpBrowser } from "./a24-acceptance/cdp.js";
import { createCopilotLiveRenderer, createCopilotLiveWorkspace } from "./copilot-live-workspace.js";

const run = promisify(execFile);
const root = resolve(process.cwd());
const output = resolve(root, process.env.CANVAS_COPILOT_TEST_OUTPUT_DIR ?? "output/copilot-workflow-live/browser-final");
const model = process.env.CANVAS_COPILOT_TEST_MODEL ?? "gpt-5.4-mini";
const fixture = process.env.CANVAS_COPILOT_TEST_FIXTURE === "1";
const expectQuestion = process.env.CANVAS_COPILOT_TEST_EXPECT_QUESTION === "1";
const prompt = `${expectQuestion ? "Before constructing the artifact call ask_user to choose the runner node label, with choices 'Verified runner' and 'Default runner'. Use the user's chosen text verbatim as the runner node label. " : ""}Use GitHub Copilot native web search to find the current official GitHub documentation for GitHub Actions. Then create an editable architecture diagram showing a developer pushing to a GitHub repository, a workflow trigger, a GitHub-hosted runner executing jobs, and build artifacts. First create a specific TODO plan, execute every TODO in order, and cite the official documentation you found. Use English labels. Keep the diagram to 5 nodes and 4 connections.`;
const identity: ProductRequestIdentity = { actorId: "copilot-live-browser", email: "copilot-live@example.invalid", displayName: "Copilot live acceptance", authMethod: "google" };
const access = { projectId: "project-demo", actor: identity, role: "owner", capabilities: { read: true, edit: true, comment: true, manageMembers: true } };
const snapshots: Array<{ at: string; progress: PrototypeGenerationProgress }> = [];
let generated: PrototypeGenerationResult | undefined;
let providerFailure: string | undefined;
let vite: ViteDevServer | undefined;
let app: Awaited<ReturnType<typeof createProductServer>> | undefined;
let browser: CdpBrowser | undefined;
let screenshotSession: string | undefined;
let passed = false;
let liveRenderer: Awaited<ReturnType<typeof createCopilotLiveRenderer>> | undefined;
let answeredQuestions = 0;
const questionAnswers: string[] = [];

async function screenshot(name: string) {
  const result = await browser!.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }, screenshotSession);
  await writeFile(resolve(output, name), Buffer.from(result.data as string, "base64"));
}

async function waitFor(expression: string, timeoutMs = 20_000) {
  const expires = Date.now() + timeoutMs;
  while (Date.now() < expires) {
    if (await browser!.evaluate(expression)) return;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`Browser condition timed out: ${expression}`);
}

async function verifySavedDiagram(workspace: Awaited<ReturnType<typeof createCopilotLiveWorkspace>>) {
  assert.equal(generated?.document.kind, "diagram");
  const original = generated.document;
  const nodeId = original.nodeOrder.find((id) => !["boundary", "initial-node", "initial-state", "activity-final", "final-state", "component-port", "composite-port"].includes(original.nodes[id]!.type))!;
  const selector = `.diagram-node[data-render-object=${JSON.stringify(nodeId)}]`;
  const editedLabel = "E2E edited label · 已保存";
  await browser!.evaluate("document.querySelector('.prototype-frame').dispatchEvent(new MouseEvent('dblclick', {bubbles:true}))");
  await waitFor("document.querySelector('.prototype-frame.focused') !== null");
  const point = await browser!.evaluate<{ x: number; y: number }>(`(() => { const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return {x:b.x+b.width/2,y:b.y+b.height/2}; })()`);
  await browser!.dispatchMouse("mousePressed", point.x, point.y);
  await browser!.dispatchMouse("mouseReleased", point.x, point.y);
  await waitFor(`document.querySelector(${JSON.stringify(`${selector} [contenteditable=true]`)}) !== null`);
  await browser!.evaluate(`(() => { const label = document.querySelector(${JSON.stringify(`${selector} [contenteditable=true]`)}); label.focus(); const range = document.createRange(); range.selectNodeContents(label); const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range); })()`);
  await browser!.send("Input.insertText", { text: editedLabel }, screenshotSession);
  await browser!.evaluate("document.activeElement.blur()");
  const deadline = Date.now() + 20_000;
  let edited: Awaited<ReturnType<typeof workspace.readBack>> | undefined;
  while (Date.now() < deadline) {
    const saved = await workspace.readBack();
    if (saved.revisions.some((revision) => revision.document.kind === "diagram" && revision.document.nodes[nodeId]?.label === editedLabel)) { edited = saved; break; }
    await new Promise((done) => setTimeout(done, 100));
  }
  assert.ok(edited, "Editing a visible node must save a new immutable artifact revision.");
  const editedRevision = edited.revisions.at(-1)!;
  assert.equal(editedRevision.revisionNumber, 2);
  await waitFor("document.querySelector('.sync-badge')?.textContent === 'Canvas saved'");
  await screenshot("browser-edited-saved.png");
  await browser!.send("Page.reload", {}, screenshotSession);
  await waitFor(`document.querySelector(${JSON.stringify(`${selector} .diagram-label-object`)})?.textContent === ${JSON.stringify(editedLabel)}`);
  const reopened = await workspace.readBack();
  assert.deepEqual(reopened.snapshot, edited.snapshot, "Refresh must not rewrite the saved board placement.");
  assert.deepEqual(reopened.revisions, edited.revisions, "Refresh must preserve exact saved revision content.");
  await screenshot("browser-reopened.png");
  await browser!.evaluate("document.querySelector('.prototype-frame').dispatchEvent(new MouseEvent('dblclick', {bubbles:true}))");
  await waitFor("document.querySelector('[aria-label=\"Version history · server required\"]')?.disabled === false");
  await browser!.evaluate("document.querySelector('[aria-label=\"Version history · server required\"]').click()");
  await waitFor("document.querySelectorAll('.artifact-revision-list > button').length === 2");

  const downloadDirectory = resolve(output, `downloads-${Date.now()}`);
  await mkdir(downloadDirectory, { recursive: true });
  await browser!.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloadDirectory, eventsEnabled: true });
  const downloads: Record<string, { filename: string; bytes: number }> = {};
  for (const format of ["svg", "png"] as const) {
    await browser!.evaluate(`([...document.querySelectorAll('.history-downloads a')].find(link => link.textContent.trim() === ${JSON.stringify(format.toUpperCase())})).click()`);
    const expires = Date.now() + 60_000;
    let filename: string | undefined;
    while (Date.now() < expires) {
      filename = (await readdir(downloadDirectory)).find((name) => name.endsWith(`.${format}`));
      if (filename !== undefined) break;
      const error = await browser!.evaluate<string | null>("document.querySelector('.history-downloads [role=alert]')?.textContent ?? null");
      if (error) throw new Error(error);
      await new Promise((done) => setTimeout(done, 150));
    }
    assert.ok(filename, `The ${format.toUpperCase()} history control must download a real file.`);
    const bytes = await readFile(resolve(downloadDirectory, filename));
    if (format === "svg") {
      assert.equal(editedRevision.document.kind, "diagram");
      assert.equal(bytes.toString("utf8"), diagramToSvg(editedRevision.document), "Downloaded SVG must match the selected immutable revision exactly.");
      assert.ok(bytes.toString("utf8").includes(editedLabel));
    } else {
      assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
      assert.ok(bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0);
    }
    await writeFile(resolve(output, `history-download.${format}`), bytes);
    downloads[format] = { filename, bytes: bytes.length };
  }
  await browser!.evaluate("[...document.querySelectorAll('.artifact-revision-list > button')].find(button => button.querySelector('span')?.textContent === 'v1').click()");
  await waitFor("document.querySelector('.artifact-revision-detail header strong')?.textContent === 'Version 1'");
  await browser!.evaluate("document.querySelector('.history-actions button').click()");
  await waitFor("document.querySelector('.preview-modal iframe') !== null");
  await screenshot("browser-history-preview.png");
  await browser!.evaluate("document.querySelector('[aria-label=\"Close preview\"]').click()");
  await browser!.evaluate("[...document.querySelectorAll('.history-actions button')].find(button => button.textContent.trim() === 'Restore').click()");
  await waitFor("document.querySelector('.history-restore-confirm') !== null");
  await browser!.evaluate("[...document.querySelectorAll('.history-restore-confirm button')].find(button => button.textContent.trim() === 'Restore as v3').click()");
  await waitFor("document.querySelector('.artifact-revision-detail header strong')?.textContent === 'Version 3'");
  const restored = await workspace.readBack();
  assert.equal(restored.revisions.length, 3);
  assert.deepEqual(restored.revisions[0], edited.revisions[0]);
  assert.deepEqual(restored.revisions[1], edited.revisions[1]);
  assert.deepEqual(restored.revisions[2]!.document, original, "Restore must append the exact historical content without deleting later revisions.");
  await screenshot("browser-restored.png");
  console.log("Live browser: edit, autosave, reload, immutable history, preview, SVG/PNG downloads, and restore passed.");
  return { status: "passed", editedRevisionId: editedRevision.revisionId, restoredRevisionId: restored.revisions[2]!.revisionId, downloads, persisted: restored };
}

async function main() {
try {
  await mkdir(output, { recursive: true });
  const token = fixture ? "fixture-does-not-use-a-credential" : process.env.CANVAS_COPILOT_TEST_TOKEN?.trim() || (await run("gh", ["auth", "token", "--hostname", "github.com"], { windowsHide: true })).stdout.trim();
  if (!token) throw new Error("Authenticated GitHub token is unavailable.");
  if (!fixture && process.env.CANVAS_COPILOT_TEST_LOGIN) {
    const response = await fetch("https://api.github.com/user", { headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(15_000) });
    const account = await response.json() as { login?: string };
    if (!response.ok || account.login?.toLowerCase() !== process.env.CANVAS_COPILOT_TEST_LOGIN.toLowerCase()) throw new Error("GitHub token ownership did not match the requested account.");
  }
  liveRenderer = await createCopilotLiveRenderer();
  const provider: PrototypeGenerationProvider = fixture ? {
    id: "deterministic-acceptance-fixture",
    async generate(input) {
      let chosenLabel: string | undefined;
      if (expectQuestion) {
        const answer = await input.onInteraction?.({ kind: "question", question: "Which runner label should the diagram use?", choices: ["Verified runner", "Default runner"], allowFreeform: true });
        assert.equal(answer?.kind, "answer");
        chosenLabel = answer.answer;
      }
      const progress: PrototypeGenerationProgress = { steps: [{ id: "task-1", label: "Create editable diagram", status: "active" }], sources: [] };
      input.onProgress?.(progress);
      const result = await deterministicPrototypeGenerationProvider.generate(input);
      if (result.document.kind === "diagram" && chosenLabel !== undefined) {
        const node = Object.values(result.document.nodes).find((candidate) => candidate.type !== "boundary")!;
        node.label = chosenLabel;
      }
      progress.steps[0]!.status = "complete";
      input.onProgress?.(progress);
      return { ...result, providerId: "deterministic-acceptance-fixture", progress };
    },
  } : new CopilotPrototypeGenerationProvider({ tokenProvider: async () => token, model, timeoutMs: 240_000 });
  const liveWorkspace = await createCopilotLiveWorkspace({ id: provider.id, async generate(input) {
    try {
      generated = await provider.generate({ ...input, onProgress(progress) {
        snapshots.push({ at: new Date().toISOString(), progress: structuredClone(progress) });
        input.onProgress?.(progress);
      } });
      return generated;
    } catch (error) {
      providerFailure = error instanceof Error ? error.message : "GitHub Copilot provider failed.";
      throw error;
    }
  } }, liveRenderer.renderer);
  const unavailable = async () => { throw new Error("OAuth is outside this loopback acceptance harness."); };
  const auth: ProductAuthService = {
    publicConfig: () => ({ googleEnabled: false, developmentAuth: true, accessRestricted: true }),
    authenticate: async () => identity,
    authenticateApiToken: async () => undefined,
    authenticateGoogleAccessToken: async () => identity,
    beginGoogleLogin: unavailable,
    completeGoogleLogin: unavailable,
    logout: async () => "",
    clearStateCookie: () => "",
  };
  const workspace: ApiHandler = async (raw, _identity, signal, onProgress, onInteraction) => {
    const request = raw as { method: string; path: string };
    if (request.path === "/api/account/model-connection") return { statusCode: 200, body: { connection: { version: 1, protocol: "openai-responses", baseUrl: "https://copilot.live-acceptance.invalid", model, timeoutMs: 240_000, hasApiKey: false, verifiedAt: new Date().toISOString(), updatedAt: new Date().toISOString() } } };
    if (request.path.endsWith("/membership")) return { statusCode: 200, body: access };
    return liveWorkspace.handler(raw, _identity, signal, onProgress, onInteraction);
  };
  const absent: ApiHandler = async () => ({ statusCode: 404, body: { error: "Outside acceptance scope" } });
  const handlers: ProductApiHandlers = { workspace, workflowGraph: absent, workflowRun: absent, workflowSchedule: absent, boardCommand: absent, candidateApply: absent, undoRedo: absent, presence: absent, agentLifecycle: absent };
  app = await createProductServer({ serveStatic: false, auth, apiHandlers: handlers });
  const backend = await app.listen({ host: "127.0.0.1", port: 0 });
  const entry = resolve(output, "browser-entry.tsx");
  await writeFile(entry, `import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "/src/client/App.tsx";
import { createHttpProductAdapter } from "/src/client/product-adapter.ts";
import "/src/client/styles.css";
const adapter = createHttpProductAdapter();
createRoot(document.getElementById("root")!).render(<App adapter={adapter} authUser={${JSON.stringify(identity)}} initialWorkspaceAccess={${JSON.stringify(access)}} />);
`, "utf8");
  vite = await createServer({
    configFile: resolve(root, "apps/product/vite.config.ts"),
    root: resolve(root, "apps/product"),
    resolve: { dedupe: ["react", "react-dom"] },
    server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] }, fs: { allow: [root] }, proxy: { "/api": { target: backend, changeOrigin: true } } },
    plugins: [{ name: "copilot-live-acceptance-entry", configureServer(server) {
      server.middlewares.use("/copilot-live", async (_request, response) => {
        response.setHeader("content-type", "text/html");
        response.end(await server.transformIndexHtml("/copilot-live", `<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module" src="/@fs/${entry.replaceAll("\\", "/")}"></script></body></html>`));
      });
    } }],
  });
  await vite.listen();
  const address = vite.httpServer!.address();
  if (address === null || typeof address === "string") throw new Error("Vite address is unavailable.");
  const origin = `http://127.0.0.1:${address.port}`;
  browser = new CdpBrowser({ headless: true, viewport: { width: 1600, height: 1080 } });
  await browser.launch();
  const targets = await browser.send("Target.getTargets");
  const page = targets.targetInfos.find((target: { type: string }) => target.type === "page");
  screenshotSession = (await browser.send("Target.attachToTarget", { targetId: page.targetId, flatten: true })).sessionId;
  await browser.navigate(`${origin}/copilot-live`);
  await waitFor("document.querySelector('.home-composer textarea') !== null");
  console.log("Live browser: real App ready; submitting prompt through the project HTTP stream.");
  await browser.evaluate(`(() => { const input = document.querySelector('.home-composer textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${JSON.stringify(prompt)}); input.dispatchEvent(new Event('input', {bubbles:true})); })()`);
  await waitFor("document.querySelector('.home-composer button[type=submit]')?.disabled === false");
  await browser.evaluate("document.querySelector('.home-composer').requestSubmit()");
  const deadline = Date.now() + 250_000;
  let workingCaptured = false;
  while (Date.now() < deadline) {
    if (await browser.evaluate("document.querySelector('.generation-interaction[aria-label=\"Question from Canvas\"]') !== null")) {
      await screenshot("browser-question.png");
      questionAnswers.push(await browser.evaluate<string>("(() => { const card = document.querySelector('.generation-interaction'); const choices = [...card.querySelectorAll('input[type=radio]')]; const choice = choices.find(input => /verified runner/i.test(input.value)) ?? choices[0]; if (choice) { choice.click(); return choice.value; } const answer = card.querySelector('textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(answer, 'Verified runner'); answer.dispatchEvent(new Event('input', {bubbles:true})); return 'Verified runner'; })()"));
      await waitFor("document.querySelector('.generation-interaction button[type=submit]')?.disabled === false");
      await browser.evaluate("document.querySelector('.generation-interaction form').requestSubmit()");
      await waitFor("document.querySelector('.generation-interaction[aria-label=\"Question from Canvas\"]') === null");
      answeredQuestions += 1;
    }
    const state = await browser.evaluate<{ working: boolean; complete: boolean; failed: boolean; text: string; steps: string[]; sources: string[]; nodes: number; edges: number }>(`({ working: !!document.querySelector('.codex-progress.running'), complete: !!document.querySelector('.assistant-message') && document.body.innerText.includes('Completed'), failed: document.body.innerText.includes('Generation stopped'), text: document.body.innerText, steps: Array.from(document.querySelectorAll('.codex-progress ol li')).map(x=>x.textContent), sources: Array.from(document.querySelectorAll('.generation-sources a')).map(x=>x.href), nodes: document.querySelectorAll('.diagram-node').length, edges: document.querySelectorAll('.diagram-edge').length })`);
    if (state.failed) throw new Error(`Live browser generation stopped: ${state.text.slice(-1800)}`);
    if (state.complete && generated?.document.kind !== "diagram") throw new Error("Prompt requested an architecture diagram but generation produced another artifact kind.");
    if (!workingCaptured && state.working && snapshots.some((item) => item.progress.steps.some((step) => step.id.startsWith("task-") && step.status === "active" && state.steps.includes(step.label)))) {
      await screenshot("browser-working.png");
      workingCaptured = true;
      console.log("Live browser: prompt-specific TODOs displayed while Copilot is running.");
    }
    if (state.complete && state.nodes > 0 && state.edges > 0) {
      if (!generated?.progress || generated.progress.steps.some((step) => step.status !== "complete") || (!fixture && (generated.progress.sources.length === 0 || state.sources.length === 0))) throw new Error("Completed browser run is missing native search evidence or completed TODOs.");
      if (expectQuestion && answeredQuestions === 0) throw new Error("The requested user-input round trip did not occur.");
      if (expectQuestion && generated.document.kind === "diagram" && !Object.values(generated.document.nodes).some((node) => node.label.includes(questionAnswers.at(-1)!))) throw new Error("The generated diagram did not use the submitted answer as a node label.");
      if (generated.document.kind !== "diagram" || state.nodes !== generated.document.nodeOrder.length || state.edges !== generated.document.edgeOrder.length) throw new Error("Rendered browser diagram differs from the generated editable graph.");
      await screenshot("browser-completed.png");
      const persisted = await liveWorkspace.readBack();
      if (!persisted.revisions.some((revision) => isDeepStrictEqual(revision.document, generated!.document))) throw new Error("Persisted artifact differs from the Copilot-generated editable graph.");
      const lifecycle = await verifySavedDiagram(liveWorkspace);
      await writeFile(resolve(output, "browser-live-result.json"), JSON.stringify({ status: "passed", inference: fixture ? "deterministic fixture; no Copilot inference or search" : "real Copilot inference and native search", model, prompt, auth: "loopback test identity and in-memory database; OAuth not exercised", transport: "real Fastify project NDJSON route, WorkspaceReadHandler and App adapter", workingCaptured, answeredQuestions, questionAnswers, browser: browser.browserVersion, state, result: generated, persisted, lifecycle, snapshots }, null, 2));
      console.log(`Live browser passed: ${generated.progress.steps.length} TODOs, ${generated.progress.sources.length} verified search sources; screenshots saved.`);
      passed = true;
      break;
    }
    await new Promise((done) => setTimeout(done, 200));
  }
  if (!passed) throw new Error("Live browser acceptance timed out before the completed plan and diagram were displayed.");
} catch (error) {
  if (browser && screenshotSession) await screenshot("browser-failed.png").catch(() => undefined);
  await mkdir(output, { recursive: true });
  const browserState = await browser?.evaluate("({text:document.body.innerText,frames:[...document.querySelectorAll('.prototype-frame')].map(x=>x.className),nodes:[...document.querySelectorAll('.diagram-node')].map(x=>({id:x.getAttribute('data-render-object'),class:x.getAttribute('class'),editable:x.querySelector('[contenteditable]')?.getAttribute('contenteditable')}))})").catch(() => undefined);
  await writeFile(resolve(output, "browser-live-failure.json"), JSON.stringify({ model, error: error instanceof Error ? error.message : String(error), providerFailure, browserState, snapshots }, null, 2));
  console.error(error instanceof Error ? error.message : "Live browser acceptance failed.");
  process.exitCode = 1;
} finally {
  await browser?.close();
  await vite?.close();
  await app?.close();
  await liveRenderer?.close();
}
}

void main();
