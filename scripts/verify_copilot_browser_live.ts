/** Live opt-in acceptance: real App, HTTP streaming, Copilot inference and native search.
 * Canvas authentication and account metadata are isolated loopback fixtures; OAuth is not exercised.
 * Run: pnpm exec tsx scripts/verify_copilot_browser_live.ts
 * Optional CANVAS_COPILOT_TEST_MODEL/TOKEN/LOGIN/OUTPUT_DIR configure the live run.
 */
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";
import { createServer, type ViteDevServer } from "vite";
import { createProductServer, type ApiHandler, type ProductApiHandlers } from "../apps/product/src/server/app.js";
import type { ProductAuthService, ProductRequestIdentity } from "../apps/product/src/server/google-auth.js";
import { CopilotPrototypeGenerationProvider } from "../packages/product-runtime/src/copilot-prototype-generation-provider.js";
import type { PrototypeGenerationProgress, PrototypeGenerationResult } from "../packages/product-runtime/src/prototype-generation-provider.js";
import { CdpBrowser } from "./a24-acceptance/cdp.js";
import { createCopilotLiveWorkspace } from "./copilot-live-workspace.js";

const run = promisify(execFile);
const root = resolve(process.cwd());
const output = resolve(root, process.env.CANVAS_COPILOT_TEST_OUTPUT_DIR ?? "output/copilot-workflow-live/browser-final");
const model = process.env.CANVAS_COPILOT_TEST_MODEL ?? "gpt-5.4-mini";
const prompt = "Use GitHub Copilot native web search to find the current official GitHub documentation for GitHub Actions. Then create an editable architecture diagram showing a developer pushing to a GitHub repository, a workflow trigger, a GitHub-hosted runner executing jobs, and build artifacts. First create a specific TODO plan, execute every TODO in order, and cite the official documentation you found. Use English labels. Keep the diagram to 5 nodes and 4 connections.";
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

async function main() {
try {
  await mkdir(output, { recursive: true });
  const token = process.env.CANVAS_COPILOT_TEST_TOKEN?.trim() || (await run("gh", ["auth", "token", "--hostname", "github.com"], { windowsHide: true })).stdout.trim();
  if (!token) throw new Error("Authenticated GitHub token is unavailable.");
  if (process.env.CANVAS_COPILOT_TEST_LOGIN) {
    const response = await fetch("https://api.github.com/user", { headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(15_000) });
    const account = await response.json() as { login?: string };
    if (!response.ok || account.login?.toLowerCase() !== process.env.CANVAS_COPILOT_TEST_LOGIN.toLowerCase()) throw new Error("GitHub token ownership did not match the requested account.");
  }
  const provider = new CopilotPrototypeGenerationProvider({ tokenProvider: async () => token, model, timeoutMs: 240_000 });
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
  } });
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
  const workspace: ApiHandler = async (raw, _identity, signal, onProgress) => {
    const request = raw as { method: string; path: string };
    if (request.path === "/api/account/model-connection") return { statusCode: 200, body: { connection: { version: 1, protocol: "openai-responses", baseUrl: "https://copilot.live-acceptance.invalid", model, timeoutMs: 240_000, hasApiKey: false, verifiedAt: new Date().toISOString(), updatedAt: new Date().toISOString() } } };
    if (request.path.endsWith("/membership")) return { statusCode: 200, body: access };
    return liveWorkspace.handler(raw, _identity, signal, onProgress);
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
    const state = await browser.evaluate<{ working: boolean; complete: boolean; failed: boolean; text: string; steps: string[]; sources: string[]; nodes: number; edges: number }>(`({ working: !!document.querySelector('.codex-progress.running'), complete: !!document.querySelector('.assistant-message') && document.body.innerText.includes('Completed'), failed: document.body.innerText.includes('Generation stopped'), text: document.body.innerText, steps: Array.from(document.querySelectorAll('.codex-progress ol li')).map(x=>x.textContent), sources: Array.from(document.querySelectorAll('.generation-sources a')).map(x=>x.href), nodes: document.querySelectorAll('.diagram-node').length, edges: document.querySelectorAll('.diagram-edge').length })`);
    if (state.failed) throw new Error(`Live browser generation stopped: ${state.text.slice(-1800)}`);
    if (state.complete && generated?.document.kind !== "diagram") throw new Error("Prompt requested an architecture diagram but generation produced another artifact kind.");
    if (!workingCaptured && state.working && snapshots.some((item) => item.progress.steps.some((step) => step.id.startsWith("task-") && step.status === "active" && state.steps.includes(step.label)))) {
      await screenshot("browser-working.png");
      workingCaptured = true;
      console.log("Live browser: prompt-specific TODOs displayed while Copilot is running.");
    }
    if (state.complete && state.nodes > 0 && state.edges > 0) {
      if (!generated?.progress || generated.progress.steps.some((step) => step.status !== "complete") || generated.progress.sources.length === 0 || state.sources.length === 0) throw new Error("Completed browser run is missing native search evidence or completed TODOs.");
      if (generated.document.kind !== "diagram" || state.nodes !== generated.document.nodeOrder.length || state.edges !== generated.document.edgeOrder.length) throw new Error("Rendered browser diagram differs from the generated editable graph.");
      await screenshot("browser-completed.png");
      const persisted = await liveWorkspace.readBack();
      if (!persisted.revisions.some((revision) => isDeepStrictEqual(revision.document, generated!.document))) throw new Error("Persisted artifact differs from the Copilot-generated editable graph.");
      await writeFile(resolve(output, "browser-live-result.json"), JSON.stringify({ status: "passed", model, prompt, auth: "loopback test identity and in-memory database; OAuth not exercised", transport: "real Fastify project NDJSON route, WorkspaceReadHandler and App adapter", workingCaptured, browser: browser.browserVersion, state, result: generated, persisted, snapshots }, null, 2));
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
  await writeFile(resolve(output, "browser-live-failure.json"), JSON.stringify({ model, error: error instanceof Error ? error.message : String(error), providerFailure, snapshots }, null, 2));
  console.error(error instanceof Error ? error.message : "Live browser acceptance failed.");
  process.exitCode = 1;
} finally {
  await browser?.close();
  await vite?.close();
  await app?.close();
}
}

void main();
