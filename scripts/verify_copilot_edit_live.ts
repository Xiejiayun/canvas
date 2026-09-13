/** Real Copilot queued edits + real PostgreSQL + real browser Preview/Apply/reload.
 * Google sign-in and selected-account metadata are explicit loopback fixtures.
 * The existing authorized GitHub credential stays in memory; OAuth is not exercised.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { createServer, type ViteDevServer } from "vite";
import { createProductServer, type ApiHandler, type ProductApiHandlers } from "../apps/product/src/server/app.js";
import type { ProductAuthService } from "../apps/product/src/server/google-auth.js";
import { createPostgresRuntimeComposition, parseProductRuntimeConfig, ProductRuntime, type PostgresRuntimeHttpFactory, type ProductRequestIdentity } from "../packages/product-runtime/src/index.js";
import { createPgSqlClient, PostgresPersistenceAdapter, PostgresPrototypeArtifactStore } from "../packages/persistence-postgres/src/index.js";
import { CopilotPrototypeGenerationProvider } from "../packages/product-runtime/src/copilot-prototype-generation-provider.js";
import type { DiagramPrototypeDocument } from "../packages/prototype-artifacts/src/index.js";
import { CdpBrowser } from "./a24-acceptance/cdp.js";
import { createCopilotLiveRenderer } from "./copilot-live-workspace.js";

const root = resolve(process.cwd());
const requireRuntime = createRequire(resolve(root, "packages/product-runtime/package.json"));
const { PostgreSqlContainer } = requireRuntime("@testcontainers/postgresql");
const { Pool } = requireRuntime("pg");
const run = promisify(execFile);
const model = process.env.CANVAS_COPILOT_TEST_MODEL ?? "gpt-5.4-mini";
const output = resolve(process.env.CANVAS_COPILOT_EDIT_OUTPUT ?? "output/playwright/copilot-edit-live");
const owner: ProductRequestIdentity = { actorId: "google:edit-owner", email: "edit-owner@example.invalid", displayName: "Copilot edit acceptance", authMethod: "google" };
const other: ProductRequestIdentity = { actorId: "google:other-owner", email: "other-owner@example.invalid", displayName: "Other project owner", authMethod: "google" };
const access = { projectId: "project-demo", actor: owner, role: "owner", capabilities: { read: true, edit: true, comment: true, manageMembers: true } };

async function main() {
  const token = process.env.CANVAS_COPILOT_TEST_TOKEN?.trim() || (await run("gh", ["auth", "token", "--hostname", "github.com"], { windowsHide: true })).stdout.trim();
  const accountResponse = await fetch("https://api.github.com/user", { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) });
  assert.equal(accountResponse.status, 200);
  const account = await accountResponse.json() as { login: string };
  if (process.env.CANVAS_COPILOT_TEST_LOGIN) assert.equal(account.login, process.env.CANVAS_COPILOT_TEST_LOGIN);
  await mkdir(output, { recursive: true });
  const secrets = await mkdtemp(join(tmpdir(), "canvas-edit-live-"));
  const container = await new PostgreSqlContainer("postgres:16.14-alpine3.24").start();
  const pool = new Pool({ connectionString: container.getConnectionUri() });
  const renderer = await createCopilotLiveRenderer();
  let runtime: ProductRuntime | undefined;
  let app: Awaited<ReturnType<typeof createProductServer>> | undefined;
  let vite: ViteDevServer | undefined;
  let browser: CdpBrowser | undefined;
  let screenshotSession: string | undefined;
  let backend = "";
  let port = 0;
  let captured!: Parameters<PostgresRuntimeHttpFactory["build"]>[0];
  const tasks: Array<{ id: string; requestedByActorId: string }> = [];
  const editResults: Array<{ scope: string; document: unknown; progress: unknown }> = [];
  const report: Record<string, unknown> = { status: "running", account: account.login, model, authentication: "isolated Google identity and selected-account metadata fixtures; OAuth not exercised", database: "real PostgreSQL", initialArtifact: "authored fixture", inference: "real Copilot for selection rename and full artifact node/edge addition" };
  const checkpoint = async (stage: string) => { Object.assign(report, { stage, checkpointAt: new Date().toISOString(), editResults, tasks }); await writeFile(resolve(output, "result.json"), JSON.stringify(report, null, 2)); };
  async function screenshot(name: string) {
    const result = await browser!.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }, screenshotSession);
    await writeFile(resolve(output, name), Buffer.from(result.data as string, "base64"));
  }
  async function waitFor(expression: string, timeoutMs = 20_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) { if (await browser!.evaluate(expression)) return; await new Promise((done) => setTimeout(done, 100)); }
    throw new Error(`Browser condition timed out: ${expression}`);
  }
  const unavailable = async () => { throw new Error("OAuth is outside this loopback acceptance fixture."); };
  const auth: ProductAuthService = { publicConfig: () => ({ googleEnabled: false, developmentAuth: true, accessRestricted: true }), authenticate: async (cookie) => cookie?.includes("edit-user=other") ? other : owner, authenticateApiToken: async () => undefined, authenticateGoogleAccessToken: async () => owner, beginGoogleLogin: unavailable, completeGoogleLogin: unavailable, logout: async () => "", clearStateCookie: () => "" };
  try {
    const tokenFile = join(secrets, "renderer-token");
    await writeFile(tokenFile, renderer.configuration.token);
    const config = parseProductRuntimeConfig({ DATABASE_URL: container.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", WORKSPACE_OWNER_EMAILS: `${owner.email},${other.email}`, WORKER_IDLE_BACKOFF_MS: "50", RELAY_POLL_MS: "50", BROWSER_RUNNER_URL: renderer.configuration.baseUrl, BROWSER_RUNNER_TOKEN_FILE: tokenFile });
    const copilot = new CopilotPrototypeGenerationProvider({ tokenProvider: async () => token, model, timeoutMs: 240_000 });
    const accountModels = {
      async resolveRoute(actorId: string) { return actorId === owner.actorId ? { providerId: "github-copilot", modelOrAgentId: model } : undefined; },
      providerFor(actorId: string) {
        assert.equal(actorId, owner.actorId, "The selected model credential may only be used for its owning account.");
        return { id: "github-copilot", async generate(input: Parameters<typeof copilot.generate>[0]) {
          if (input.artifactEdit !== undefined) {
            console.log(`Real Copilot ${input.artifactEdit.scope} edit started.`);
            await checkpoint(`${input.artifactEdit.scope}-model-started`);
            const result = await copilot.generate(input);
            editResults.push({ scope: input.artifactEdit.scope, document: result.document, progress: result.progress });
            await checkpoint(`${input.artifactEdit.scope}-model-finished`);
            return result;
          }
          const document: DiagramPrototypeDocument = {
            schemaVersion: 1, kind: "diagram", prototypeId: input.prototypeId, name: "Editable system", diagramType: "architecture", createdAt: input.now, updatedAt: input.now,
            nodeOrder: ["browser", "api", "database"], nodes: { browser: { id: "browser", type: "client", label: "Browser", x: 80, y: 160, width: 180, height: 90 }, api: { id: "api", type: "service", label: "API", x: 390, y: 160, width: 180, height: 90 }, database: { id: "database", type: "database", label: "Database", x: 700, y: 160, width: 180, height: 90 } },
            edgeOrder: ["http", "sql"], edges: { http: { id: "http", sourceNodeId: "browser", targetNodeId: "api", kind: "flow", label: "HTTPS" }, sql: { id: "sql", sourceNodeId: "api", targetNodeId: "database", kind: "dependency", label: "SQL" } }, sourceFiles: [{ path: "notes.md", content: "Keep this baseline source exactly.\n" }],
          };
          return { document, providerId: "authored-fixture" };
        } };
      },
    };
    const createRuntime = () => new ProductRuntime(createPostgresRuntimeComposition(config, { async build(input) {
      captured = input;
      const workspace: ApiHandler = async (raw, identity, signal, onProgress, onInteraction) => {
        if (typeof raw === "object" && raw !== null && "path" in raw && raw.path === "/api/account/model-connection") return { statusCode: 200, body: { connection: { version: 1, protocol: "openai-responses", baseUrl: "https://copilot.acceptance.invalid", model, timeoutMs: 240_000, hasApiKey: false, verifiedAt: new Date().toISOString(), updatedAt: new Date().toISOString() } } };
        return input.workspaceHandler(raw, identity, signal, onProgress, onInteraction);
      };
      const lifecycle: ApiHandler = async (raw, identity, ...rest) => {
        const response = await input.handler(raw, identity, ...rest);
        if (typeof raw === "object" && raw !== null && "method" in raw && raw.method === "POST" && "path" in raw && typeof raw.path === "string" && raw.path.endsWith("/agent-tasks") && response.statusCode === 200) tasks.push((response.body as { taskAttempt: { task: { task: { id: string; requestedByActorId: string } } } }).taskAttempt.task.task);
        return response;
      };
      const absent: ApiHandler = async () => ({ statusCode: 404, body: {} });
      const handlers: ProductApiHandlers = { workspace, workflowGraph: input.workflowGraphHandler, workflowRun: input.workflowRunHandler, workflowSchedule: input.workflowScheduleHandler, candidateApply: input.candidateHandler, agentLifecycle: lifecycle, presence: input.presenceHandler, boardCommand: absent, undoRedo: absent };
      app = await createProductServer({ serveStatic: false, auth, apiHandlers: handlers, generationInteractions: input.generationInteractions });
      const owned = app;
      return { async listen() { backend = await owned.listen({ host: "127.0.0.1", port }); port = Number(new URL(backend).port); }, close: () => owned.close() };
    } }, { accountModels }));
    runtime = createRuntime();
    await runtime.start();
    const seeded = await captured.workspaceHandler({ method: "POST", path: `/api/projects/${config.projectId}/generations`, body: { idempotencyKey: "seed", intent: "Editable system", kind: "architecture", scope: "project", anchor: { x: 80, y: 100 } } }, owner);
    assert.equal(seeded.statusCode, 201, JSON.stringify(seeded.body));
    const draft = (seeded.body as { drafts: Array<{ revision: { artifactId: string; revisionId: string; document: DiagramPrototypeDocument }; placement: { elementId: string } }> }).drafts[0]!;
    const artifacts = new PostgresPrototypeArtifactStore(createPgSqlClient(pool));
    const boards = new PostgresPersistenceAdapter(createPgSqlClient(pool));
    const entry = resolve(output, "browser-entry.tsx");
    await writeFile(entry, `import React from "react";import {createRoot} from "react-dom/client";import {App} from "/src/client/App.tsx";import {createHttpProductAdapter} from "/src/client/product-adapter.ts";import "/src/client/styles.css";createRoot(document.getElementById("root")!).render(<App adapter={createHttpProductAdapter()} authUser={${JSON.stringify(owner)}} initialWorkspaceAccess={${JSON.stringify(access)}}/>);`, "utf8");
    vite = await createServer({ configFile: resolve(root, "apps/product/vite.config.ts"), root: resolve(root, "apps/product"), resolve: { dedupe: ["react", "react-dom"] }, server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] }, fs: { allow: [root] }, proxy: { "/api": { target: backend, changeOrigin: true } } }, plugins: [{ name: "copilot-edit-acceptance", configureServer(server) { server.middlewares.use("/copilot-edit", async (_request, response) => { response.setHeader("content-type", "text/html"); response.end(await server.transformIndexHtml("/copilot-edit", `<html><body><div id="root"></div><script type="module" src="/@fs/${entry.replaceAll("\\", "/")}"></script></body></html>`)); }); } }] });
    await vite.listen();
    const address = vite.httpServer!.address(); assert.ok(address !== null && typeof address !== "string");
    browser = new CdpBrowser({ headless: true, viewport: { width: 1600, height: 1080 } });
    await browser.launch();
    const targets = await browser.send("Target.getTargets");
    const page = targets.targetInfos.find((target: { type: string }) => target.type === "page");
    screenshotSession = (await browser.send("Target.attachToTarget", { targetId: page.targetId, flatten: true })).sessionId;
    await browser.send("Page.addScriptToEvaluateOnNewDocument", { source: "window.__acceptanceErrors=[];addEventListener('error',event=>window.__acceptanceErrors.push(String(event.message)));addEventListener('unhandledrejection',event=>window.__acceptanceErrors.push(String(event.reason)));" }, screenshotSession);
    await browser.navigate(`http://127.0.0.1:${address.port}/copilot-edit?view=canvas`);
    await waitFor("document.querySelectorAll('.diagram-node').length === 3");
    await screenshot("initial.png");
    // Continue below through the same prompt controls and Candidate actions used by users.
    let previous = draft.revision;
    let answered = 0;
    const steps: unknown[] = [];
    for (const scope of ["selection", "prototype"] as const) {
      await browser.evaluate("document.querySelector('.prototype-frame').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
      await waitFor("document.querySelector('.prototype-frame.focused') !== null");
      const point = await browser.evaluate<{ x: number; y: number }>("(() => {const b=document.querySelector('.diagram-node[data-render-object=api]').getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()");
      await browser.dispatchMouse("mousePressed", point.x, point.y); await browser.dispatchMouse("mouseReleased", point.x, point.y);
      const prompt = scope === "selection" ? "Rename only the selected API node. First call ask_user with choices 'Verified API' and 'Original API'; use my chosen answer verbatim as its label. Preserve every other field, object ID, connection and source file. No web research is needed." : "Add exactly one cache node labelled Cache and exactly one dependency connection from the existing api node to that cache. Preserve the existing three node IDs, labels, positions and connections, and preserve all source files. Keep the result inside the diagram with clear spacing. No web research is needed.";
      await browser.evaluate(`(() => {const scope=document.querySelector('select[aria-label="Prompt scope"]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(scope,${JSON.stringify(scope)});scope.dispatchEvent(new Event('change',{bubbles:true}));const input=document.querySelector('.canvas-chatbox textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,${JSON.stringify(prompt)});input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
      await waitFor("document.querySelector('.canvas-chatbox button[type=submit]')?.disabled === false");
      const count = tasks.length;
      await browser.evaluate("document.querySelector('.canvas-chatbox').requestSubmit()");
      const deadline = Date.now() + 300_000;
      let ready = false;
      while (Date.now() < deadline) {
        if (await browser.evaluate("document.querySelector('.generation-interaction') !== null")) {
          await screenshot(`${scope}-question.png`);
          await browser.evaluate("[...document.querySelectorAll('.generation-interaction input[type=radio]')].find(input=>input.value==='Verified API').click()");
          await waitFor("document.querySelector('.generation-interaction button[type=submit]')?.disabled === false");
          await browser.evaluate("document.querySelector('.generation-interaction form').requestSubmit()");
          await waitFor("document.querySelector('.generation-interaction') === null"); answered += 1;
        }
        if (await browser.evaluate("document.querySelector('.agent-status.failed,.agent-status.timed_out') !== null")) throw new Error(await browser.evaluate<string>("document.querySelector('.agent-activity').innerText"));
        const requestError = await browser.evaluate<string | undefined>("document.querySelector('.assistant-thread > [role=alert]')?.textContent");
        if (requestError) throw new Error(requestError);
        if (tasks.length > count && await browser.evaluate("[...document.querySelectorAll('.candidate-card button')].some(button=>button.textContent.trim()==='Preview')")) { ready = true; break; }
        await new Promise((done) => setTimeout(done, 200));
      }
      assert.ok(ready, "Queued edit did not produce a reviewable Candidate.");
      const task = tasks.at(-1)!; assert.equal(task.requestedByActorId, owner.actorId);
      const denied = await fetch(`${backend}/api/boards/${config.boardId}/agent-tasks/${task.id}`, { headers: { cookie: "edit-user=other" } }); assert.equal(denied.status, 404);
      await browser.evaluate("[...document.querySelectorAll('.candidate-card button')].find(button=>button.textContent.trim()==='Preview').click()");
      await waitFor("[...document.querySelectorAll('.candidate-card button')].some(button=>button.textContent.trim()==='Apply' && !button.disabled)");
      assert.deepEqual((await artifacts.getRevision(previous.revisionId))!.document, previous.document, "Preview changed the current artifact.");
      await screenshot(`${scope}-preview.png`);
      await browser.evaluate("[...document.querySelectorAll('.candidate-card button')].find(button=>button.textContent.trim()==='Apply').click()");
      await waitFor("document.querySelector('.candidate-applied') !== null");
      const artifact = await artifacts.getArtifact(draft.revision.artifactId); assert.ok(artifact);
      const revision = await artifacts.getRevision(artifact.currentRevisionId); assert.ok(revision && revision.document.kind === "diagram");
      assert.notEqual(revision.revisionId, previous.revisionId);
      assert.equal(revision.document.nodes.api!.label, "Verified API");
      assert.deepEqual(revision.document.sourceFiles, draft.revision.document.sourceFiles);
      if (scope === "selection") {
        assert.deepEqual(revision.document.nodeOrder, draft.revision.document.nodeOrder);
        for (const id of ["browser", "database"]) assert.deepEqual(revision.document.nodes[id], draft.revision.document.nodes[id]);
        assert.deepEqual(revision.document.edges, draft.revision.document.edges);
      } else {
        assert.equal(revision.document.nodeOrder.length, 4);
        assert.equal(revision.document.edgeOrder.length, 3);
        for (const id of previous.document.nodeOrder) assert.deepEqual(revision.document.nodes[id], previous.document.nodes[id]);
        assert.ok(Object.values(revision.document.nodes).some((node) => node.label === "Cache"));
      }
      steps.push({ scope, taskId: task.id, revisionId: revision.revisionId, document: revision.document });
      previous = { ...revision, document: revision.document };
      await screenshot(`${scope}-applied.png`);
      await checkpoint(`${scope}-applied`);
    }
    assert.equal(answered, 1);
    const beforeRestart = await boards.getLatestBoardSnapshot(config.boardId);
    await runtime.stop(); runtime = createRuntime(); await runtime.start();
    await browser.send("Page.reload", {}, screenshotSession);
    await waitFor("document.querySelectorAll('.diagram-node').length === 4 && document.body.innerText.includes('Verified API')");
    assert.deepEqual(await boards.getLatestBoardSnapshot(config.boardId), beforeRestart);
    assert.equal((await artifacts.listArtifactRevisions(draft.revision.artifactId)).length, 3);
    await screenshot("reopened-after-server-restart.png");
    for (const format of ["svg", "png"]) {
      const response = await fetch(`${backend}/api/projects/${config.projectId}/artifacts/${draft.revision.artifactId}/revisions/${previous.revisionId}/export.${format}`);
      assert.equal(response.status, 200);
      const file = await response.json() as { content?: string; dataUrl?: string };
      await writeFile(resolve(output, `edited.${format}`), format === "svg" ? file.content! : Buffer.from(file.dataUrl!.split(",")[1]!, "base64"));
    }
    Object.assign(report, { status: "passed", answeredQuestions: answered, steps, editResults, restarted: true, finalSnapshot: beforeRestart });
    console.log("Real Copilot selection rename, queued ask_user, full artifact addition, private Preview/Apply and PostgreSQL restart passed.");
  } catch (error) {
    report.status = "failed"; report.error = error instanceof Error ? error.message : String(error);
    report.editResults = editResults;
    report.browserState = await browser?.evaluate("({errors:window.__acceptanceErrors,text:document.body?.innerText,resources:performance.getEntriesByType('resource').filter(entry=>entry.responseStatus>=400).map(entry=>({name:entry.name,status:entry.responseStatus}))})").catch(() => undefined);
    if (browser && screenshotSession) await screenshot("failed.png").catch(() => undefined);
    throw error;
  } finally {
    await writeFile(resolve(output, "result.json"), JSON.stringify(report, null, 2));
    await browser?.close(); await vite?.close(); await runtime?.stop(); await renderer.close(); await pool.end(); await container.stop();
    assert.equal(dirname(resolve(secrets)), resolve(tmpdir())); await rm(secrets, { recursive: true, force: true });
  }
}

void main().catch((error: unknown) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
