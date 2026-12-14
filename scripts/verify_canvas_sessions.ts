/** Browser acceptance for durable Web canvas history.
 * Run: pnpm exec tsx scripts/verify_canvas_sessions.ts
 * Requires Docker and cached Chromium (or A26_CHROMIUM_PATH).
 * Uses the real App, HTTP Product server, PostgreSQL and Chromium renderer.
 * Google identity and model selection are loopback fixtures; exact sample prompts
 * are routed to built-in references at the isolated server boundary without model credentials.
 */
import { verifyFirstUseExample } from "./test-support/first-use-example.js";
import { startTestPostgres } from "./test-support/postgres.js";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createServer, type ViteDevServer } from "vite";
import { createProductServer, type ApiHandler, type ProductApiHandlers } from "../apps/product/src/server/app.js";
import type { ProductAuthService } from "../apps/product/src/server/google-auth.js";
import { createPostgresRuntimeComposition, parseProductRuntimeConfig, ProductRuntime, type ProductRequestIdentity } from "../packages/product-runtime/src/index.js";
import { createPgSqlClient, PostgresPersistenceAdapter, PostgresPrototypeArtifactStore } from "../packages/persistence-postgres/src/index.js";
import type { UiPrototypeDocument } from "../packages/prototype-artifacts/src/index.js";
import { CdpBrowser } from "./a24-acceptance/cdp.js";
import { createCopilotLiveRenderer } from "./copilot-live-workspace.js";

const root = resolve(process.cwd());
const requireRuntime = createRequire(resolve(root, "packages/product-runtime/package.json"));
const { Pool } = requireRuntime("pg");
const output = resolve(process.env.CANVAS_SESSIONS_OUTPUT ?? "output/playwright/canvas-sessions");
const owner: ProductRequestIdentity = { actorId: "google:canvas-sessions-owner", email: "canvas-sessions@example.invalid", displayName: "Canvas sessions acceptance", authMethod: "google" };
const access = { projectId: "project-demo", actor: owner, role: "owner", capabilities: { read: true, edit: true, comment: true, manageMembers: true } };
const referenceExamples = [
  { intent: "Web service booking reference example", scenario: "booking", preset: "web" },
  { intent: "Web work items reference example", scenario: "work-items", preset: "web" },
  { intent: "Mobile work items reference example", scenario: "work-items", preset: "mobile" },
  { intent: "Mobile service booking reference example", scenario: "booking", preset: "mobile" },
] as const;
const referenceTask = (intent: string) => `Review ${intent}`;
interface CanvasSummary { canvasId: string; title: string; prototypeCount: number; updatedAt: string }
interface WorkspaceRead { boardId: string; prototypes: Array<{ elementId: string; revision: { artifactId: string; revisionId: string; document: UiPrototypeDocument } }> }
interface GenerationGate { entered: boolean; continued: boolean; blocked: Promise<void>; release(): void }
function describeError(error: unknown): string {
  if (error instanceof AggregateError) return `${error.stack}\n${error.errors.map(describeError).join("\n")}`;
  return error instanceof Error ? error.stack ?? error.message : String(error);
}

async function main() {
  await mkdir(output, { recursive: true });
  const temporary = await mkdtemp(join(tmpdir(), "canvas-sessions-"));
  let runtime: ProductRuntime | undefined;
  let vite: ViteDevServer | undefined;
  let browser: CdpBrowser | undefined;
  let screenshotSession: string | undefined;
  let backend = "";
  let port = 0;
  let generationGate: GenerationGate | undefined;
  let failNextGeneration = false;
  let injectedGenerationFailures = 0;
  const expectedGenerationError = "Acceptance generation failure";
  const workspaceReads = new Map<string, number>();
  const holdNextGeneration = () => {
    let release!: () => void;
    const blocked = new Promise<void>((done) => { release = done; });
    generationGate = { entered: false, continued: false, blocked, release };
    return generationGate;
  };
  const container = await startTestPostgres();
  const pool = new Pool({ connectionString: container.getConnectionUri() });
  const renderer = await createCopilotLiveRenderer();
  const report: Record<string, unknown> = { status: "running", authentication: "Loopback Google identity fixture; OAuth not exercised", persistence: "isolated PostgreSQL 16", generation: "normal homepage prompt submission with model-selection fixture; exact sample prompts route to built-in references at the isolated HTTP handler, then use real PostgreSQL and Chromium rendering" };
  const checkpoint = async (stage: string) => {
    Object.assign(report, { stage, checkpointAt: new Date().toISOString() });
    await writeFile(resolve(output, "result.json"), JSON.stringify(report, null, 2));
    console.log(`Canvas sessions: ${stage}`);
  };
  async function screenshot(name: string) {
    const result = await browser!.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }, screenshotSession);
    await writeFile(resolve(output, name), Buffer.from(result.data as string, "base64"));
  }
  async function waitFor(expression: string, timeoutMs = 30_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await browser!.evaluate(expression)) return;
      await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error(`Browser condition timed out: ${expression}`);
  }
  async function api<T>(path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${backend}/api/projects/project-demo${path}`, body === undefined ? undefined : {
      method: "POST", headers: { "content-type": "application/json", origin: backend }, body: JSON.stringify(body),
    });
    const result = await response.json();
    assert.ok(response.ok, `${path}: ${response.status} ${JSON.stringify(result)}`);
    return result as T;
  }
  const list = async () => (await api<{ canvases: CanvasSummary[] }>("/canvases")).canvases;
  const workspace = (canvasId: string) => api<WorkspaceRead>(`/workspace?boardId=${encodeURIComponent(canvasId)}`);
  async function openMenu() {
    await browser!.evaluate("document.querySelector('.home-menu-toggle').click()");
    await waitFor("document.querySelector('#home-sidebar:not([hidden]) .new-session')?.getClientRects().length > 0");
  }
  async function assertLists(count: number) {
    const limit = Math.min(count, 4);
    await waitFor(`document.querySelectorAll('.home-overview .home-recent-card').length === ${limit}`);
    const expected = (await list()).map(canvas => canvas.title);
    assert.equal(expected.length, count);
    const visibleTitles = (selector: string) => browser!.evaluate<string[]>(`[...document.querySelectorAll(${JSON.stringify(selector)})].filter(button=>button.getClientRects().length).map(button=>button.title)`);
    assert.deepEqual(await visibleTitles('.home-recent-card'), expected.slice(0, limit));
    await openMenu();
    assert.deepEqual(await visibleTitles('.session-list .session-card'), expected.slice(0, limit), "Shortcuts must match the most recent canvases in order.");
    await browser!.evaluate("document.querySelector('.home-sidebar-close').click()");
    await waitFor("document.querySelector('#home-sidebar').hidden");
    if (count > limit) {
      await browser!.evaluate("document.querySelector('.home-view-all').click()");
      await waitFor(`document.querySelectorAll('.home-recent-card').length === ${count}`);
      assert.deepEqual(await visibleTitles('.home-recent-card'), expected);
      await browser!.evaluate("document.querySelector('.brand-lockup').click()");
      await waitFor(`document.querySelectorAll('.home-overview .home-recent-card').length === ${limit}`);
    }
  }
  async function home(count: number) {
    await browser!.evaluate("document.querySelector('[aria-label=\"Back to sessions\"]').click()");
    await assertLists(count);
  }
  async function createFromPrompt(intent: string) {
    await waitFor("window.__acceptanceModelSettingsRead === true");
    await browser!.evaluate(`(() => { const input = document.querySelector('[aria-label="Creation prompt"]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${JSON.stringify(intent)}); input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await waitFor(`document.querySelector('[aria-label="Creation prompt"]')?.defaultValue === ${JSON.stringify(intent)} && document.querySelector('[aria-label="Create session"]')?.disabled === false`);
    await browser!.evaluate("document.querySelector('[aria-label=\"Creation prompt\"]').form.requestSubmit()");
  }
  async function assertConversation(intent: string, requirePrompt = false) {
    const conversation = await browser!.evaluate<{ threadExists: boolean; prompts: string[]; tasks: string[]; text: string }>("({threadExists:document.querySelector('.canvas-assistant .assistant-thread') !== null,prompts:[...document.querySelectorAll('.canvas-assistant .assistant-message.user p')].map(node=>node.textContent),tasks:[...document.querySelectorAll('.canvas-assistant .codex-progress li>span:last-child')].map(node=>node.textContent),text:document.querySelector('.canvas-assistant .assistant-thread')?.textContent ?? ''})");
    assert.ok(conversation.threadExists, "Conversation isolation must be checked against an existing chat panel.");
    if (requirePrompt) assert.deepEqual(conversation.prompts, [intent], "A completed Canvas must show its own user conversation.");
    assert.ok(conversation.prompts.every((prompt) => prompt === intent), "A reopened Canvas must never show another Canvas conversation.");
    for (const example of referenceExamples.filter((example) => example.intent !== intent)) {
      assert.ok(!conversation.text.includes(example.intent), "Another Canvas prompt or review task must not leak into this conversation.");
    }
    return conversation;
  }
  async function open(canvas: CanvasSummary, from: "history" | "recent") {
    if (from === "history") await openMenu();
    const selector = from === "history" ? ".session-card" : ".home-recent-card";
    await browser!.evaluate(`([...document.querySelectorAll(${JSON.stringify(selector)})].find(button=>button.querySelector('strong')?.textContent===${JSON.stringify(canvas.title)})).click()`);
    await waitFor(`document.querySelectorAll('.prototype-frame:not(.generating)').length === 1 && new URL(location.href).searchParams.get('canvasId') === ${JSON.stringify(canvas.canvasId)}`);
    await waitFor("document.querySelector('.sync-badge')?.textContent === 'Canvas saved'");
    const saved = await workspace(canvas.canvasId);
    assert.equal(saved.boardId, canvas.canvasId);
    assert.equal(saved.prototypes.length, 1, "Every canvas must contain only its own generated surface.");
    assert.deepEqual(await browser!.evaluate("[...document.querySelectorAll('.prototype-frame')].map(node=>node.dataset.prototype)"), [saved.prototypes[0]!.elementId]);
    return saved;
  }
  try {
    const tokenFile = join(temporary, "renderer-token");
    await writeFile(tokenFile, renderer.configuration.token);
    const config = parseProductRuntimeConfig({ DATABASE_URL: container.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", WORKSPACE_OWNER_EMAILS: owner.email, WORKER_IDLE_BACKOFF_MS: "50", RELAY_POLL_MS: "50", BROWSER_RUNNER_URL: renderer.configuration.baseUrl, BROWSER_RUNNER_TOKEN_FILE: tokenFile });
    const unavailable = async () => { throw new Error("OAuth is outside this isolated browser acceptance."); };
    const auth: ProductAuthService = { publicConfig: () => ({ googleEnabled: false, developmentAuth: true, accessRestricted: true }), authenticate: async () => owner, authenticateApiToken: async () => undefined, authenticateGoogleAccessToken: async () => owner, beginGoogleLogin: unavailable, completeGoogleLogin: unavailable, logout: async () => "", clearStateCookie: () => "" };
    const createRuntime = () => new ProductRuntime(createPostgresRuntimeComposition(config, { async build(input) {
      const absent: ApiHandler = async () => ({ statusCode: 404, body: {} });
      const workspaceHandler: ApiHandler = async (raw, ...rest) => {
        const request = typeof raw === "object" && raw !== null && "method" in raw && "path" in raw && typeof raw.path === "string" ? { method: raw.method, url: new URL(raw.path, "http://acceptance.invalid") } : undefined;
        if (request?.method === "GET" && request.url.pathname.endsWith("/workspace")) {
          const boardId = request.url.searchParams.get("boardId") ?? config.boardId;
          workspaceReads.set(boardId, (workspaceReads.get(boardId) ?? 0) + 1);
        }
        const generation = request?.method === "POST" && request.url.pathname.endsWith("/generations");
        if (generation && failNextGeneration) {
          failNextGeneration = false;
          injectedGenerationFailures += 1;
          return { statusCode: 500, body: { rejection: { code: "acceptance_generation_failure", message: expectedGenerationError } } };
        }
        if (generation && generationGate !== undefined && !generationGate.entered) {
          const gate = generationGate;
          gate.entered = true;
          // Hold before calling the real handler, so no artifact has been generated or persisted.
          await gate.blocked;
          gate.continued = true;
        }
        if (generation && typeof raw === "object" && raw !== null && "body" in raw && typeof raw.body === "object" && raw.body !== null) {
          const body = raw.body as Record<string, unknown>;
          const example = referenceExamples.find((item) => item.intent === body.intent && item.preset === body.kind && body.scope === "project");
          if (example !== undefined) {
            const result = await input.workspaceHandler({ ...raw, body: { ...body, referenceScenario: example.scenario } }, ...rest);
            // Reference generation has no model TODOs; exercise the real progress stream with a deterministic review task.
            rest[2]?.({ sources: [], steps: [{ id: "reference-review", label: referenceTask(example.intent), status: "complete" }] });
            return result;
          }
        }
        return input.workspaceHandler(raw, ...rest);
      };
      const handlers: ProductApiHandlers = { workspace: workspaceHandler, workflowGraph: input.workflowGraphHandler, workflowRun: input.workflowRunHandler, workflowSchedule: input.workflowScheduleHandler, candidateApply: input.candidateHandler, agentLifecycle: input.handler, presence: input.presenceHandler, boardCommand: absent, undoRedo: absent };
      const app = await createProductServer({ serveStatic: false, auth, apiHandlers: handlers, generationInteractions: input.generationInteractions });
      return { async listen() { backend = await app.listen({ host: "127.0.0.1", port }); port = Number(new URL(backend).port); }, close: () => app.close() };
    } }));
    runtime = createRuntime();
    await runtime.start();
    await checkpoint("real-services-ready");
    const artifacts = new PostgresPrototypeArtifactStore(createPgSqlClient(pool));
    const boards = new PostgresPersistenceAdapter(createPgSqlClient(pool));
    await api("/generations", { idempotencyKey: "legacy-reference-example", intent: "Legacy service booking canvas", kind: "mobile", scope: "project", anchor: { x: 80, y: 100 }, referenceScenario: "booking" });
    const legacyBefore = await workspace(config.boardId);
    assert.equal(legacyBefore.prototypes.length, 1);
    assert.equal((await list()).length, 1, "An existing nonempty legacy Board must be discoverable.");

    const entry = resolve(output, "browser-entry.tsx");
    await writeFile(entry, `import React from "react";import {createRoot} from "react-dom/client";import {App} from "/src/client/App.tsx";import "@fontsource-variable/inter";import "/src/client/styles.css";
const realFetch = window.fetch.bind(window);
window.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input), location.href);
  const method = init?.method ?? (input instanceof Request ? input.method : "GET");
  if (url.origin === location.origin && url.pathname === "/api/account/model-connection" && method === "GET") {
    window.__acceptanceModelSettingsRead = true;
    if (new URLSearchParams(location.search).has("firstUse")) return Promise.resolve(new Response("{}", { status: 404, headers: { "content-type": "application/json" } }));
    return Promise.resolve(new Response(JSON.stringify({ connection: { protocol: "openai-responses", baseUrl: location.origin + "/acceptance-model-not-called", model: "reference-fixture", timeoutMs: 180000, hasApiKey: false, version: 1, verifiedAt: "2026-09-14T00:00:00.000Z", updatedAt: "2026-09-14T00:00:00.000Z" } }), { headers: { "content-type": "application/json" } }));
  }
  return realFetch(input, init);
};
createRoot(document.getElementById("root")!).render(<App authUser={${JSON.stringify(owner)}} initialWorkspaceAccess={${JSON.stringify(access)}}/>);`, "utf8");
    vite = await createServer({ configFile: resolve(root, "apps/product/vite.config.ts"), root: resolve(root, "apps/product"), resolve: { dedupe: ["react", "react-dom", "@fontsource-variable/inter"] }, server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] }, fs: { allow: [root] }, proxy: { "/api": { target: backend, changeOrigin: true } } }, plugins: [{ name: "canvas-sessions-acceptance", configureServer(server) { server.middlewares.use("/canvas-sessions", async (_request, response) => { response.setHeader("content-type", "text/html"); response.end(await server.transformIndexHtml("/canvas-sessions", `<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module" src="/@fs/${entry.replaceAll("\\", "/")}"></script></body></html>`)); }); } }] });
    await vite.listen();
    const address = vite.httpServer!.address(); assert.ok(address !== null && typeof address !== "string");
    const origin = `http://127.0.0.1:${address.port}`;
    const beforeExample = await list();
    report.firstUse = await verifyFirstUseExample(origin, output);
    assert.deepEqual(await list(), beforeExample, "Trying the example must not create or change a saved canvas.");
    assert.deepEqual(await workspace(config.boardId), legacyBefore, "Trying the example must preserve the existing saved artifact.");
    browser = new CdpBrowser({ headless: true, viewport: { width: 1600, height: 1400 } });
    await browser.launch();
    const targets = await browser.send("Target.getTargets");
    const page = targets.targetInfos.find((target: { type: string }) => target.type === "page");
    screenshotSession = (await browser.send("Target.attachToTarget", { targetId: page.targetId, flatten: true })).sessionId;
    await browser.send("Page.enable", {}, screenshotSession);
    await browser.send("Page.addScriptToEvaluateOnNewDocument", { source: "window.__acceptanceErrors=[];addEventListener('error',event=>window.__acceptanceErrors.push(String(event.message)));addEventListener('unhandledrejection',event=>window.__acceptanceErrors.push(String(event.reason)));" }, screenshotSession);
    await browser.navigate(`${origin}/canvas-sessions`);
    await waitFor("document.querySelector('.home-shell') !== null", 120_000);
    await assertLists(1);
    await screenshot("01-legacy-listed.png");
    const createdIds: string[] = [];
    for (const [index, example] of referenceExamples.slice(0, 3).entries()) {
      const gate = index < 2 ? holdNextGeneration() : undefined;
      await createFromPrompt(example.intent);
      if (gate !== undefined) {
        await waitFor("document.querySelectorAll('.prototype-frame.generating').length === 1 && new URL(location.href).searchParams.has('canvasId')");
        const deadline = Date.now() + 20_000;
        while (!gate.entered && Date.now() < deadline) await new Promise((done) => setTimeout(done, 50));
        assert.ok(gate.entered, "The real HTTP generation must arrive at the server-side barrier.");
        assert.equal(gate.continued, false);
        const canvasId = await browser.evaluate<string>("new URL(location.href).searchParams.get('canvasId')");
        const placeholderId = await browser.evaluate<string>("document.querySelector('.prototype-frame.generating').dataset.prototype");
        assert.equal((await workspace(canvasId)).prototypes.length, 0, "The generation must remain blocked before any artifact is written.");
        if (index === 1) {
          const pendingConversation = await browser.evaluate<{ threadExists: boolean; working: number; prompts: string[]; reviews: number; tasks: string[]; text: string }>("({threadExists:document.querySelector('.canvas-assistant .assistant-thread') !== null,working:document.querySelectorAll('.canvas-assistant .assistant-review.working').length,prompts:[...document.querySelectorAll('.canvas-assistant .assistant-message.user p')].map(node=>node.textContent),reviews:document.querySelectorAll('.canvas-assistant .assistant-review:not(.working)').length,tasks:[...document.querySelectorAll('.canvas-assistant .codex-progress li>span:last-child')].map(node=>node.textContent),text:document.querySelector('.canvas-assistant .assistant-thread')?.textContent ?? ''})");
          assert.ok(pendingConversation.threadExists, "B's chat panel must exist while checking isolation.");
          assert.equal(pendingConversation.working, 1, "B's chat panel must show its current generation.");
          assert.deepEqual(pendingConversation.prompts, [], "Creating B directly from Home must clear A's conversation before B finishes.");
          assert.equal(pendingConversation.reviews, 0, "Creating B must not display A's completed review.");
          assert.deepEqual(pendingConversation.tasks, [], "Creating B must not display A's completed TODOs.");
          assert.ok(!pendingConversation.text.includes(referenceExamples[0].intent));
          await screenshot("03-new-canvas-pending-isolated-conversation.png");
          report.conversationIsolation = { previousCanvasId: createdIds[0], pendingCanvasId: canvasId, directHomeSubmission: true, artifactsBeforeRelease: 0, pendingConversation, reviewTaskFixture: "deterministic reference review sent over the real HTTP progress stream" };
          await checkpoint("new-canvas-conversation-isolated-before-generation-completes");
        } else {
          await screenshot("02-pending-before-home.png");
          await home(2);
          const pendingCanvas = (await list()).find((canvas) => canvas.canvasId === canvasId);
          assert.ok(pendingCanvas);
          assert.equal(pendingCanvas.prototypeCount, 0);
          await openMenu();
          await browser.evaluate(`([...document.querySelectorAll('.session-card')].find(button=>button.querySelector('strong')?.textContent===${JSON.stringify(pendingCanvas.title)})).click()`);
          await waitFor(`document.querySelector('.prototype-frame.generating')?.dataset.prototype === ${JSON.stringify(placeholderId)} && new URL(location.href).searchParams.get('canvasId') === ${JSON.stringify(canvasId)}`);
          assert.equal((await workspace(canvasId)).prototypes.length, 0);
          assert.equal(gate.continued, false, "Reopening the pending canvas must not release the generation barrier.");
          await screenshot("02-pending-reopened-same-placeholder.png");
        }
        gate.release();
        await waitFor("document.querySelectorAll('.prototype-frame:not(.generating):not(.failed)').length === 1 && document.querySelector('.sync-badge')?.textContent === 'Canvas saved'", 120_000);
        assert.equal(gate.continued, true);
        const generated = await workspace(canvasId);
        assert.equal(generated.prototypes.length, 1);
        assert.equal(await browser.evaluate("document.querySelector('.prototype-frame').dataset.prototype"), generated.prototypes[0]!.elementId, "The pending creation must finish visibly without a page refresh at its saved placement.");
        assert.deepEqual(await workspace(config.boardId), legacyBefore);
        if (index === 0) {
          report.pendingNavigation = { canvasId, placeholderId, artifactsBeforeRelease: 0, samePlaceholderAfterReopen: true, visibleResultWithoutRefresh: true };
          await checkpoint("pending-generation-survives-home-and-same-card-reopen");
        }
      }
      await waitFor("document.querySelectorAll('.prototype-frame:not(.generating):not(.failed)').length === 1 && document.querySelector('.sync-badge')?.textContent === 'Canvas saved'", 120_000);
      const canvasId = await browser.evaluate<string>("new URL(location.href).searchParams.get('canvasId')");
      assert.ok(canvasId && canvasId !== config.boardId && !createdIds.includes(canvasId), "Each homepage creation needs a distinct durable Canvas id.");
      createdIds.push(canvasId);
      assert.equal((await workspace(canvasId)).prototypes.length, 1);
      assert.deepEqual((await assertConversation(example.intent, true)).tasks, [referenceTask(example.intent)], "Each completed Canvas must have its own review TODO before navigating Home.");
      await screenshot(`0${index + 2}-new-canvas.png`);
      await home(index + 2);
      await checkpoint(`created-${index + 1}-independent-canvas`);
    }
    const canvases = await list();
    assert.equal(canvases.length, 4);
    assert.equal(new Set(canvases.map((canvas) => canvas.canvasId)).size, 4);
    assert.ok(canvases.every((canvas) => canvas.prototypeCount === 1));
    await screenshot("05-four-history-and-recent.png");
    report.canvases = canvases;
    const documentsBefore: Record<string, WorkspaceRead> = {};
    for (const [index, canvas] of canvases.entries()) {
      documentsBefore[canvas.canvasId] = await open(canvas, index % 2 === 0 ? "history" : "recent");
      const exampleIndex = createdIds.indexOf(canvas.canvasId);
      if (exampleIndex !== -1) await assertConversation(referenceExamples[exampleIndex]!.intent);
      if (exampleIndex === 0 || exampleIndex === 1) await screenshot(`05-reopened-canvas-${exampleIndex === 0 ? "a" : "b"}-isolated-conversation.png`);
      await home(4);
    }
    assert.deepEqual(await workspace(config.boardId), legacyBefore, "New canvases must preserve the preexisting legacy board.");
    await checkpoint("all-four-reopened-with-isolated-artifacts-and-conversations");

    const editedCanvas = canvases.find((canvas) => canvas.canvasId === createdIds[0])!;
    const beforeEdit = await open(editedCanvas, "recent");
    await browser.evaluate("document.querySelector('.prototype-frame').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
    await waitFor("document.querySelector('.prototype-frame.focused') !== null");
    const textNode = await browser.evaluate<{ id: string; x: number; y: number }>("(() => {const node=[...document.querySelectorAll('.ui-node.text')].find(node=>{const box=node.getBoundingClientRect();return box.width>0&&box.height>0&&box.x>280&&box.x<1200&&box.y>80&&box.y<900});if(!node)throw Error('No visible editable text node');const box=node.getBoundingClientRect();return {id:node.dataset.renderObject,x:box.x+box.width/2,y:box.y+box.height/2}})()");
    await browser.dispatchMouse("mousePressed", textNode.x, textNode.y);
    await browser.dispatchMouse("mouseReleased", textNode.x, textNode.y);
    const editableSelector = `.ui-node[data-render-object=${JSON.stringify(textNode.id)}] [contenteditable=true]`;
    await waitFor(`document.querySelector(${JSON.stringify(editableSelector)}) !== null`);
    const editedText = "Canvas history saved edit";
    await browser.evaluate(`(() => {const node=document.querySelector(${JSON.stringify(editableSelector)});node.focus();const range=document.createRange();range.selectNodeContents(node);const selection=getSelection();selection.removeAllRanges();selection.addRange(range)})()`);
    await browser.send("Input.insertText", { text: editedText }, screenshotSession);
    await browser.evaluate("document.activeElement.blur()");
    await waitFor("document.querySelector('.sync-badge')?.textContent === 'Canvas saved'");
    const artifactId = beforeEdit.prototypes[0]!.revision.artifactId;
    const deadline = Date.now() + 30_000;
    let savedDocument: UiPrototypeDocument | undefined;
    while (Date.now() < deadline) {
      const artifact = await artifacts.getArtifact(artifactId);
      const revision = artifact === undefined ? undefined : await artifacts.getRevision(artifact.currentRevisionId);
      if (revision?.document.kind === "ui" && Object.values(revision.document.pages).some((page) => page.nodes[textNode.id]?.type === "text" && page.nodes[textNode.id].text === editedText)) { savedDocument = revision.document; break; }
      await new Promise((done) => setTimeout(done, 100));
    }
    assert.ok(savedDocument, "Visible text edit must reach a durable PostgreSQL artifact revision.");
    assert.equal((await artifacts.listArtifactRevisions(artifactId)).length, 2);
    for (const canvas of canvases.filter((canvas) => canvas.canvasId !== editedCanvas.canvasId)) assert.deepEqual(await workspace(canvas.canvasId), documentsBefore[canvas.canvasId], "Editing one canvas must not change another canvas.");
    await screenshot("06-edited-and-saved.png");
    const editedWorkspace = await workspace(editedCanvas.canvasId);
    await browser.reload();
    await waitFor(`document.querySelector('.prototype-frame')?.textContent.includes(${JSON.stringify(editedText)}) === true`);
    assert.deepEqual(await workspace(editedCanvas.canvasId), editedWorkspace);
    await screenshot("07-edit-survived-refresh.png");
    await home(4);
    const snapshots = await Promise.all(canvases.map((canvas) => boards.getLatestBoardSnapshot(canvas.canvasId)));
    await checkpoint("edit-isolated-and-refresh-persisted");
    await runtime.stop();
    runtime = createRuntime();
    await runtime.start();
    await browser.reload();
    await assertLists(4);
    await screenshot("08-history-after-server-restart.png");
    for (const canvas of canvases) {
      const reopened = await open(canvas, "history");
      assert.deepEqual(reopened, canvas.canvasId === editedCanvas.canvasId ? editedWorkspace : documentsBefore[canvas.canvasId]);
      const exampleIndex = createdIds.indexOf(canvas.canvasId);
      if (exampleIndex !== -1) await assertConversation(referenceExamples[exampleIndex]!.intent);
      await home(4);
    }
    assert.deepEqual(await Promise.all(canvases.map((canvas) => boards.getLatestBoardSnapshot(canvas.canvasId))), snapshots, "Restart and reopening must preserve exact saved Board snapshots.");
    await checkpoint("backend-restart-preserved-isolated-canvases");
    failNextGeneration = true;
    await createFromPrompt(referenceExamples[3].intent);
    await waitFor(`document.querySelector('.prototype-frame.failed')?.textContent.includes(${JSON.stringify(expectedGenerationError)}) === true`);
    assert.equal(injectedGenerationFailures, 1);
    const failedCanvasId = await browser.evaluate<string>("new URL(location.href).searchParams.get('canvasId')");
    assert.ok(failedCanvasId && !canvases.some((canvas) => canvas.canvasId === failedCanvasId));
    assert.equal((await workspace(failedCanvasId)).prototypes.length, 0, "Injected failure must happen before the real generation writes an artifact.");
    await screenshot("09-generation-failure.png");
    await home(5);
    const failedCanvas = (await list()).find((canvas) => canvas.canvasId === failedCanvasId);
    assert.ok(failedCanvas);
    assert.equal(failedCanvas.prototypeCount, 0);
    const readsBeforeReopen = workspaceReads.get(failedCanvasId) ?? 0;
    await openMenu();
    await browser.evaluate(`([...document.querySelectorAll('.session-card')].find(button=>button.querySelector('strong')?.textContent===${JSON.stringify(failedCanvas.title)})).click()`);
    await waitFor(`document.querySelector('[aria-label="Back to sessions"]') !== null && document.querySelectorAll('.prototype-frame').length === 0 && document.querySelector('.sync-badge')?.textContent === 'Canvas saved' && new URL(location.href).searchParams.get('canvasId') === ${JSON.stringify(failedCanvasId)}`);
    assert.ok((workspaceReads.get(failedCanvasId) ?? 0) > readsBeforeReopen, "Reopening the failed initial generation must read the saved empty Board through HTTP.");
    await screenshot("10-failed-canvas-reopened-empty.png");
    await home(5);
    await openMenu();
    await browser.evaluate("document.querySelector('.new-session').click()");
    await waitFor("document.querySelector('[aria-label=\"Creation prompt\"]')?.value === '' && !new URL(location.href).searchParams.has('canvasId')");
    assert.equal((await list()).length, 5, "New session must reset the composer without creating another empty Canvas.");
    const previousCanvas = canvases[0]!;
    await browser.evaluate("document.querySelector('.home-view-all').click()");
    await waitFor("document.querySelectorAll('.home-recent-card').length === 5");
    assert.deepEqual(await open(previousCanvas, "recent"), previousCanvas.canvasId === editedCanvas.canvasId ? editedWorkspace : documentsBefore[previousCanvas.canvasId]);
    await home(5);
    await screenshot("11-failure-recovered-home.png");
    assert.deepEqual(await Promise.all(canvases.map((canvas) => boards.getLatestBoardSnapshot(canvas.canvasId))), snapshots, "The failed new generation must not change any existing Canvas.");
    report.failedGenerationRecovery = { canvasId: failedCanvasId, injectedFailures: injectedGenerationFailures, expectedStatusCode: 500, expectedError: expectedGenerationError, artifactsPersisted: 0, fetchedEmptyBoardOnReopen: true, failedPlaceholderRemoved: true, newSessionComposerCleared: true, existingCanvasReopened: true };
    await checkpoint("failed-generation-navigation-recovered");
    const browserErrors = await browser.evaluate<string[]>("window.__acceptanceErrors");
    const expectedBrowserErrors = browserErrors.filter((error) => error === `Error: ${expectedGenerationError}`);
    const unexpectedBrowserErrors = browserErrors.filter((error) => error !== `Error: ${expectedGenerationError}`);
    assert.deepEqual(unexpectedBrowserErrors, []);
    Object.assign(report, { status: "passed", editedCanvasId: editedCanvas.canvasId, editedArtifactId: artifactId, editedNodeId: textNode.id, editedText, browserErrors, expectedBrowserErrors, unexpectedBrowserErrors, checks: ["legacy Board discovered", "pending generation retains its placeholder across Home and same-card reopening and completes without refresh", "direct Home submission clears the previous conversation and completed TODOs before the new generation completes", "created and reopened canvases display only their own conversations, including after backend restart", "three homepage creations have unique Canvas ids", "History and Recent each contain four entries", "both lists reopen only the selected artifact", "URL canvasId selects saved Board", "visible text edit saved to immutable PostgreSQL revision", "other canvases unchanged", "page refresh preserves saved content", "backend restart preserves all four canvases and exact snapshots", "a failed initial generation reopens its durable empty Canvas and permits new-session and existing-canvas navigation"] });
    await checkpoint("passed");
  } catch (error) {
    Object.assign(report, { status: "failed", error: describeError(error) });
    report.browserState = await browser?.evaluate("({url:location.href,readyState:document.readyState,timeOrigin:performance.timeOrigin,backButtonCount:document.querySelectorAll('[aria-label=\"Back to sessions\"]').length,errors:window.__acceptanceErrors,text:document.body?.innerText,resources:performance.getEntriesByType('resource').filter(entry=>entry.responseStatus>=400).map(entry=>({name:entry.name,status:entry.responseStatus}))})").catch(() => undefined);
    if (browser && screenshotSession) await screenshot("failed.png").catch(() => undefined);
    throw error;
  } finally {
    generationGate?.release();
    await writeFile(resolve(output, "result.json"), JSON.stringify(report, null, 2));
    const shutdown = await Promise.allSettled([browser?.close(), vite?.close(), runtime?.stop()]);
    const resources = await Promise.allSettled([renderer.close(), pool.end(), container.stop()]);
    const failures = [...shutdown, ...resources].filter((result) => result.status === "rejected");
    assert.equal(dirname(resolve(temporary)), resolve(tmpdir()));
    await rm(temporary, { recursive: true, force: true });
    if (failures.length > 0) {
      report.cleanupErrors = failures.map((failure) => describeError(failure.reason));
      await writeFile(resolve(output, "result.json"), JSON.stringify(report, null, 2));
      process.exitCode = 1;
    }
  }
}

void main().catch((error: unknown) => { console.error(describeError(error)); process.exitCode = 1; });
