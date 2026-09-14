/** Opt-in acceptance: real Copilot + PostgreSQL + product browser create/edit/export.
 * Only Google identity/selected-connection metadata are loopback fixtures; no production writes.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { createServer, type ViteDevServer } from "vite";
import type { Browser } from "../apps/browser-runner/node_modules/playwright/index.js";
import { createProductServer, type ApiHandler } from "../apps/product/src/server/app.js";
import type { ProductAuthService } from "../apps/product/src/server/google-auth.js";
import { createPostgresRuntimeComposition, parseProductRuntimeConfig, ProductRuntime, type PostgresRuntimeHttpFactory, type ProductRequestIdentity } from "../packages/product-runtime/src/index.js";
import { createPgSqlClient, PostgresPrototypeArtifactStore } from "../packages/persistence-postgres/src/index.js";
import { CopilotPrototypeGenerationProvider } from "../packages/product-runtime/src/copilot-prototype-generation-provider.js";
import { HttpHtmlAppInspector } from "../packages/product-runtime/src/html-app-inspector.js";
import type { PrototypeGenerationInput } from "../packages/product-runtime/src/prototype-generation-provider.js";
import type { HtmlPrototypeDocument, PrototypeArtifactRevisionRecord } from "../packages/prototype-artifacts/src/index.js";
import { createCopilotLiveRenderer } from "./copilot-live-workspace.js";
import { withBoardScope } from "../apps/product/src/client/canvas-sessions.js";

const root = resolve(process.cwd());
const replaySource = process.env.CANVAS_HTML_TEST_REPLAY_SOURCE;
const output = resolve(root, replaySource ? "output/html-apps/preflight" : "output/html-apps/product");
const runtimeRequire = createRequire(resolve(root, "packages/product-runtime/package.json"));
const { PostgreSqlContainer } = runtimeRequire("@testcontainers/postgresql");
const { Pool } = runtimeRequire("pg");
const { chromium } = createRequire(resolve(root, "apps/browser-runner/package.json"))("playwright") as typeof import("../apps/browser-runner/node_modules/playwright/index.js");
// Keep the browser and runner on the Chromium version supported by this Playwright install.
const chromiumPath = process.env.A26_CHROMIUM_PATH ?? chromium.executablePath();
process.env.A26_CHROMIUM_PATH = chromiumPath;
const run = promisify(execFile);
const model = process.env.CANVAS_HTML_TEST_MODEL ?? "gpt-5.6-sol";
const owner: ProductRequestIdentity = { actorId: "google:html-acceptance", email: "html-acceptance@example.invalid", displayName: "HTML App acceptance", authMethod: "google" };
const prompt = "Create a polished responsive Web App called Atlas Tasks. This is a native HTML/CSS/JavaScript App. Use a warm ivory background, dark forest-green sidebar, editorial typography, refined compact task rows and an orange accent, with responsive CSS Grid/Flex. Include an inline SVG brand mark, navigation, a useful task dashboard, and exactly one main h1 with text Atlas Tasks. Include a button with id add-task and accessible label Add task; clicking it must append a visible task and increment the numeric text in an element with id task-count. Use actual JavaScript and standard browser layout. At desktop width use a sidebar and two-column content; at 390px fit without horizontal overflow and retain compact navigation. Keep it purposeful and visually finished. Use local HTML/CSS/JS/SVG files only, no external network, no npm/build, no questions or research. All requirements are specified. Return the native App files through the Canvas artifact tool.";

async function until(check: () => Promise<boolean>, label: string, timeout = 60_000): Promise<void> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (await check()) return; await new Promise(done => setTimeout(done, 150)); }
  throw new Error(`Timed out: ${label}`);
}
function zipEntries(bytes: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>(); let offset = 0;
  while (bytes.readUInt32LE(offset) === 0x04034b50) {
    assert.equal(bytes.readUInt16LE(offset + 8), 0);
    const size = bytes.readUInt32LE(offset + 18), nameLength = bytes.readUInt16LE(offset + 26), extraLength = bytes.readUInt16LE(offset + 28);
    const name = bytes.subarray(offset + 30, offset + 30 + nameLength).toString("utf8");
    const start = offset + 30 + nameLength + extraLength;
    assert.ok(!entries.has(name)); entries.set(name, bytes.subarray(start, start + size)); offset = start + size;
  }
  assert.equal(bytes.readUInt32LE(offset), 0x02014b50); return entries;
}

async function main() {
  await mkdir(output, { recursive: true });
  console.log(`STAGE starting ${replaySource ? "source replay" : "real model"} acceptance services`);
  const token = replaySource ? "" : process.env.CANVAS_COPILOT_TEST_TOKEN?.trim() || (await run("gh", ["auth", "token", "--hostname", "github.com"], { windowsHide: true })).stdout.trim();
  let account = { login: "source-replay-preflight" };
  if (!replaySource) {
    const accountResponse = await fetch("https://api.github.com/user", { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
    assert.equal(accountResponse.status, 200, "Existing GitHub account must be verified before model use");
    account = await accountResponse.json() as { login: string };
  }
  const secrets = await mkdtemp(join(tmpdir(), "canvas-html-acceptance-"));
  const container = await new PostgreSqlContainer("postgres:16.14-alpine3.24").start();
  const pool = new Pool({ connectionString: container.getConnectionUri() });
  const artifacts = new PostgresPrototypeArtifactStore(createPgSqlClient(pool));
  const renderer = await createCopilotLiveRenderer();
  let runtime: ProductRuntime | undefined, vite: ViteDevServer | undefined, browser: Browser | undefined;
  let captured!: Parameters<PostgresRuntimeHttpFactory["build"]>[0];
  let backend = "", backendPort = 0;
  const observations: Array<{ edit: boolean; document: HtmlPrototypeDocument; progress: unknown }> = [];
  const browserRequests: Array<{ at: string; method: string; path: string; status?: number; failure?: string }> = [];
  const report: Record<string, unknown> = { status: "running", mode: replaySource ? "harness-preflight" : "live-acceptance", model, githubAccount: account.login, authentication: "loopback Google identity and selected-model metadata fixtures; OAuth unchanged", inference: replaySource ? "source replay for harness debugging; not model acceptance" : "real GitHub Copilot", database: "isolated real PostgreSQL", checks: [] };
  const checked = async (name: string, evidence?: unknown) => { (report.checks as unknown[]).push({ name, evidence }); await writeFile(join(output, "result.json"), JSON.stringify(report, null, 2)); console.log(`PASS ${name}`); };
  const checkpoint = async (stage: string) => { Object.assign(report, { stage, updatedAt: new Date().toISOString() }); await writeFile(join(output, "result.json"), JSON.stringify(report, null, 2)); console.log(`STAGE ${stage}`); };
  await checkpoint("isolated PostgreSQL and renderer started");
  const unavailable = async () => { throw new Error("OAuth is outside this local acceptance."); };
  const auth: ProductAuthService = { publicConfig: () => ({ googleEnabled: false, developmentAuth: true, accessRestricted: true }), authenticate: async () => owner, authenticateApiToken: async () => undefined, authenticateGoogleAccessToken: async () => owner, beginGoogleLogin: unavailable, completeGoogleLogin: unavailable, logout: async () => "", clearStateCookie: () => "" };
  const staticServer = createHttpServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
      const filename = resolve(output, `.${pathname}`);
      if (!filename.startsWith(`${output}${sep}`)) { response.writeHead(403).end(); return; }
      const type = filename.endsWith(".html") ? "text/html" : filename.endsWith(".css") ? "text/css" : filename.endsWith(".js") || filename.endsWith(".mjs") ? "text/javascript" : filename.endsWith(".svg") ? "image/svg+xml" : "application/octet-stream";
      const bytes = await readFile(filename);
      response.writeHead(200, { "content-type": `${type}; charset=utf-8` }); response.end(bytes);
    } catch { response.writeHead(404).end(); }
  });
  try {
    const tokenFile = join(secrets, "renderer-token"); await writeFile(tokenFile, renderer.configuration.token);
    const config = parseProductRuntimeConfig({ DATABASE_URL: container.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", WORKSPACE_OWNER_EMAILS: owner.email, WORKER_IDLE_BACKOFF_MS: "50", RELAY_POLL_MS: "50", BROWSER_RUNNER_URL: renderer.configuration.baseUrl, BROWSER_RUNNER_TOKEN_FILE: tokenFile });
    const inspector = new HttpHtmlAppInspector({ baseUrl: renderer.configuration.baseUrl, tokenFile, timeoutMs: 60_000 });
    let inspectionCount = 0;
    const copilot = new CopilotPrototypeGenerationProvider({ tokenProvider: async () => token, model, timeoutMs: 600_000,
      htmlAppInspector: { async inspect(input) {
        const result = await inspector.inspect(input);
        const prefix = `inspection-${String(++inspectionCount).padStart(3, "0")}-${input.viewport.width}`;
        await writeFile(join(output, `${prefix}.json`), JSON.stringify({ ...result, screenshots: result.screenshots.map(({ base64: _base64, ...metadata }) => metadata) }, null, 2));
        for (const [index, image] of result.screenshots.entries()) await writeFile(join(output, `${prefix}-${index}-${image.label}.png`), Buffer.from(image.base64, "base64"));
        console.log(`INSPECT ${prefix} findings=${result.findings.length} probes=${result.probes.length}`);
        return result;
      } },
    });
    const accountModels = {
      async resolveRoute(actorId: string) { return actorId === owner.actorId ? { providerId: "github-copilot", modelOrAgentId: model } : undefined; },
      providerFor(actorId: string) {
        assert.equal(actorId, owner.actorId);
        return { id: "github-copilot", async generate(input: PrototypeGenerationInput) {
          console.log(`${replaySource ? "Harness replay" : "Real Copilot"} ${input.artifactEdit ? "edit" : "creation"} started`);
          const replay = replaySource ? structuredClone(input.artifactEdit?.document ?? JSON.parse(await readFile(resolve(replaySource), "utf8"))) as HtmlPrototypeDocument : undefined;
          if (replay) {
            replay.prototypeId = input.prototypeId; replay.updatedAt = input.now;
            if (input.artifactEdit) replay.files = replay.files.map(file => ({ ...file, content: file.content.replaceAll("Atlas Tasks", "Atlas Workspace").replace("</h1>", "</h1><p>AI edit verified</p>") }));
          }
          const result = replay ? { document: replay, providerId: "github-copilot", progress: undefined } : await copilot.generate({ ...input, onProgress(update) { input.onProgress?.(update); void writeFile(join(output, "progress.json"), JSON.stringify(update, null, 2)); } });
          assert.equal(result.document.kind, "html");
          observations.push({ edit: input.artifactEdit !== undefined, document: result.document, progress: result.progress });
          await writeFile(join(output, input.artifactEdit ? "model-edited.json" : "model-created.json"), JSON.stringify(result.document, null, 2));
          return result;
        } };
      },
    };
    const createRuntime = () => new ProductRuntime(createPostgresRuntimeComposition(config, { async build(input) {
      captured = input;
      const workspace: ApiHandler = async (raw, identity, ...rest) => {
        if (typeof raw === "object" && raw !== null && "path" in raw && raw.path === "/api/account/model-connection") return { statusCode: 200, body: { connection: { version: 1, protocol: "openai-responses", baseUrl: "https://copilot.acceptance.invalid", model, timeoutMs: 600_000, hasApiKey: false, verifiedAt: new Date().toISOString(), updatedAt: new Date().toISOString() } } };
        return input.workspaceHandler(raw, identity, ...rest);
      };
      const absent: ApiHandler = async () => ({ statusCode: 404, body: {} });
      const app = await createProductServer({ serveStatic: false, auth, generationInteractions: input.generationInteractions, apiHandlers: { workspace, workflowGraph: input.workflowGraphHandler, workflowRun: input.workflowRunHandler, workflowSchedule: input.workflowScheduleHandler, candidateApply: input.candidateHandler, agentLifecycle: input.handler, presence: input.presenceHandler, boardCommand: absent, undoRedo: absent } });
      return { async listen() { backend = await app.listen({ host: "127.0.0.1", port: backendPort }); backendPort = Number(new URL(backend).port); }, close: () => app.close() };
    } }, { accountModels }));
    runtime = createRuntime(); await runtime.start();
    await checkpoint("product runtime started");
    const access = { projectId: config.projectId, actor: owner, role: "owner", capabilities: { read: true, edit: true, comment: true, manageMembers: true } };
    const entry = join(output, "browser-entry.tsx");
    await writeFile(entry, `import React from "react";import {createRoot} from "react-dom/client";import {App} from "/src/client/App.tsx";import "@fontsource-variable/inter";import "/src/client/styles.css";createRoot(document.getElementById("root")!).render(<App authUser={${JSON.stringify(owner)}} initialWorkspaceAccess={${JSON.stringify(access)}}/>);`);
    vite = await createServer({ configFile: join(root, "apps/product/vite.config.ts"), cacheDir: join(output, "vite-cache"), root: join(root, "apps/product"), resolve: { dedupe: ["react", "react-dom", "@fontsource-variable/inter"] }, server: { host: "127.0.0.1", port: 0, watch: null, hmr: false, proxy: { "/api": backend }, fs: { allow: [root] } }, plugins: [{ name: "html-acceptance-entry", transformIndexHtml(html) { return html.replace('/src/client/main.tsx', `/@fs/${entry.replaceAll("\\", "/")}`); } }] });
    await vite.listen(); const address = vite.httpServer!.address(); assert.ok(address && typeof address === "object");
    browser = await chromium.launch({ headless: true, executablePath: chromiumPath });
    const page = await browser.newPage({ viewport: { width: 1500, height: 1000 }, reducedMotion: "reduce" });
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    page.on("request", request => { const url = new URL(request.url()); if (url.pathname.startsWith("/api/")) browserRequests.push({ at: new Date().toISOString(), method: request.method(), path: url.pathname + url.search }); });
    page.on("response", response => { const url = new URL(response.url()); if (url.pathname.startsWith("/api/")) browserRequests.push({ at: new Date().toISOString(), method: response.request().method(), path: url.pathname + url.search, status: response.status() }); });
    page.on("requestfailed", request => { const url = new URL(request.url()); if (url.pathname.startsWith("/api/")) browserRequests.push({ at: new Date().toISOString(), method: request.method(), path: url.pathname + url.search, failure: request.failure()?.errorText }); });
    const modelSettingsResponse = page.waitForResponse(response => new URL(response.url()).pathname === "/api/account/model-connection" && response.request().method() === "GET", { timeout: 30_000 });
    const initialWorkspaceResponse = page.waitForResponse(response => new URL(response.url()).pathname === `/api/projects/${config.projectId}/workspace` && response.request().method() === "GET", { timeout: 30_000 });
    await page.goto(`http://127.0.0.1:${address.port}`);
    const settings = await modelSettingsResponse;
    assert.equal(settings.status(), 200, "Selected-model metadata must load before submitting the home composer");
    assert.equal((await settings.json() as { connection: { model: string } }).connection.model, model);
    const initialWorkspace = await initialWorkspaceResponse;
    assert.equal(initialWorkspace.status(), 200, "Initial workspace must load before editing the home composer");
    await initialWorkspace.finished();
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    await checkpoint("home loaded selected-model metadata");
    await page.getByRole("textbox", { name: "Creation prompt" }).fill(prompt);
    await page.getByRole("button", { name: "Create session", exact: true }).click();
    await until(async () => {
      if (await page.getByRole("dialog", { name: "Model connection", exact: true }).count()) throw new Error("Home opened model settings instead of submitting generation after metadata readiness.");
      const failures = await page.locator(".prototype-frame.failed, [role=alert]").allTextContents();
      if (failures.some(message => message.trim())) throw new Error(`Home creation failed: ${failures.join("; ")}`);
      return browserRequests.some(request => request.method === "POST" && new URL(request.path, "http://acceptance.invalid").pathname.endsWith("/generations"));
    }, "home submitted the Canvas generation request", 30_000);
    await checkpoint("home submitted generation through Canvas sessions");
    await until(async () => {
      const failures = await page.locator(".prototype-frame.failed").allTextContents();
      if (failures.some(message => message.trim())) throw new Error(`Generation failed: ${failures.join("; ")}`);
      return observations.length > 0;
    }, "browser-triggered creation", replaySource ? 60_000 : 600_000);
    const canvasId = new URL(page.url()).searchParams.get("canvasId");
    assert.ok(canvasId, "New App must use the actual independent Canvas-session flow");
    const original = observations[0]!.document;
    await until(async () => (await artifacts.getArtifact(original.prototypeId)) !== undefined, "generation committed to PostgreSQL");
    let artifact = await artifacts.getArtifact(original.prototypeId); assert.ok(artifact);
    let revision = await artifacts.getRevision(artifact.currentRevisionId); assert.ok(revision && revision.document.kind === "html");
    const originalRevision = revision;
    const canvasList = await fetch(`${backend}/api/projects/${config.projectId}/canvases`);
    assert.equal(canvasList.status, 200);
    assert.ok((await canvasList.json() as { canvases: Array<{ canvasId: string }> }).canvases.some(canvas => canvas.canvasId === canvasId));
    await checked("browser creation persisted native HTML source in an independent Canvas", { canvasId, artifactId: artifact.artifactId, revisionId: revision.revisionId, files: original.files.map(file => file.path) });
    const canvasApp = page.frameLocator(".html-app-canvas > iframe").frameLocator("#canvas-html-app");
    const observeAppFrame = async (selector: string) => {
      const frameElement = page.locator(selector);
      await page.frameLocator(selector).locator('#canvas-html-app[data-canvas-html-ready="true"]').waitFor();
      const outer = await (await frameElement.elementHandle())?.contentFrame();
      if (outer?.childFrames().length === 0) {
        // Chromium can omit an opaque srcdoc child from DevTools when React sets srcdoc before DOM attachment.
        await frameElement.evaluate(element => { const iframe = element as HTMLIFrameElement; iframe.srcdoc = iframe.srcdoc; });
        await checked("browser observation reloaded unchanged srcdoc after DOM attachment", { selector });
      }
      await page.frameLocator(selector).frameLocator("#canvas-html-app").locator("body").waitFor();
    };
    await observeAppFrame(".html-app-canvas > iframe");
    await canvasApp.getByRole("heading", { level: 1, name: "Atlas Tasks", exact: true }).waitFor();
    const activate = page.getByRole("button", { name: `Interact with ${original.name}`, exact: true });
    if (await activate.count()) await activate.click();
    const canvasCounter = canvasApp.locator("#task-count");
    const initialTaskCount = Number((await canvasCounter.innerText()).trim());
    const canvasButton = canvasApp.locator("#add-task");
    await canvasButton.scrollIntoViewIfNeeded();
    const localButton = await canvasButton.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      element.addEventListener("click", event => { (element as HTMLElement).dataset.acceptanceTrustedClick = String(event.isTrusted); }, { once: true });
      return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
    });
    const viewport = await page.locator(".html-app-canvas > iframe").evaluate(element => {
      const frame = element as HTMLIFrameElement, bounds = frame.getBoundingClientRect();
      return { x: bounds.x, y: bounds.y, scaleX: bounds.width / frame.offsetWidth, scaleY: bounds.height / frame.offsetHeight, left: frame.clientLeft, top: frame.clientTop };
    });
    // Locator.click omits ancestor iframe CSS scale in Chromium; dispatch a real pointer at the measured visible position.
    const pointer = { x: viewport.x + (viewport.left + localButton.x) * viewport.scaleX, y: viewport.y + (viewport.top + localButton.y) * viewport.scaleY };
    await page.mouse.click(pointer.x, pointer.y);
    await until(async () => Number((await canvasCounter.innerText()).trim()) === initialTaskCount + 1, "generated App interaction on Canvas");
    assert.equal(await canvasButton.getAttribute("data-acceptance-trusted-click"), "true", "Canvas App must receive a real trusted pointer click");
    await checked("generated native App runs its interaction on the actual Canvas", { pointer, trustedClick: true, before: initialTaskCount, after: initialTaskCount + 1 });
    await page.getByRole("button", { name: "Edit App", exact: true }).click();
    const appEditor = page.locator('[aria-label="App editor"]');
    await appEditor.getByRole("button", { name: "Source", exact: true }).click();
    await page.getByRole("combobox", { name: "App source file" }).selectOption(original.entrypoint);
    const source = page.getByRole("textbox", { name: `Source for ${original.entrypoint}`, exact: true });
    await source.fill(`${original.files.find(file => file.path === original.entrypoint)!.content}\n<!-- source editor acceptance -->\n`);
    const editedSource = await source.inputValue();
    await page.getByRole("button", { name: "Save source", exact: true }).click();
    await until(async () => { const current = await artifacts.getArtifact(original.prototypeId); if (!current || current.currentRevisionId === originalRevision.revisionId) return false; const value = await artifacts.getRevision(current.currentRevisionId); return value?.document.kind === "html" && value.document.files.some(file => file.path === original.entrypoint && file.content === editedSource); }, "source editor durable save");
    artifact = (await artifacts.getArtifact(original.prototypeId))!; revision = (await artifacts.getRevision(artifact.currentRevisionId))!;
    await checked("source edit saved exact bytes", { revisionId: revision.revisionId });
    await until(async () => await appEditor.locator('[role="status"]').innerText() === "App source saved", "source save reconciled into client state");
    await page.screenshot({ path: join(output, "source-editor.png") });
    await page.getByRole("button", { name: "Close App editor", exact: true }).click();
    await page.locator('summary[aria-label="More canvas actions"]').click();
    await page.getByRole("button", { name: "Keep draft", exact: true }).click();
    await until(async () => { const head = await artifacts.getArtifact(original.prototypeId); return head !== undefined && (await artifacts.getRevision(head.currentRevisionId))?.status === "kept"; }, "HTML App Keep persisted");
    artifact = (await artifacts.getArtifact(original.prototypeId))!; revision = (await artifacts.getRevision(artifact.currentRevisionId))!;
    await page.locator(".prototype-frame.kept").waitFor();
    await checked("HTML App Keep retained edited source", { revisionId: revision.revisionId });
    await page.reload();
    await page.getByRole("button", { name: "Edit App", exact: true }).click();
    await appEditor.getByRole("button", { name: "Source", exact: true }).click();
    await page.getByRole("combobox", { name: "App source file" }).selectOption(original.entrypoint);
    assert.equal(await page.getByRole("textbox", { name: `Source for ${original.entrypoint}`, exact: true }).inputValue(), editedSource);
    await checked("browser reload retained edited source");
    await appEditor.getByRole("button", { name: "Content", exact: true }).click();
    await appEditor.getByRole("combobox", { name: "Content page", exact: true }).selectOption(original.entrypoint);
    const editorApp = page.frameLocator('iframe[title="Editable App content"]').frameLocator("#canvas-html-app");
    const selectHeading = async (name: string) => {
      await observeAppFrame('iframe[title="Editable App content"]');
      const heading = editorApp.getByRole("heading", { level: 1, name, exact: true });
      await heading.scrollIntoViewIfNeeded();
      const bounds = await heading.evaluate(element => {
        const rect = element.getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      });
      const frame = await page.locator('iframe[title="Editable App content"]').evaluate(element => {
        const iframe = element as HTMLIFrameElement, rect = iframe.getBoundingClientRect();
        return { x: rect.x, y: rect.y, scaleX: rect.width / iframe.offsetWidth, scaleY: rect.height / iframe.offsetHeight, left: iframe.clientLeft, top: iframe.clientTop };
      });
      await page.mouse.click(frame.x + (frame.left + bounds.x) * frame.scaleX, frame.y + (frame.top + bounds.y) * frame.scaleY);
      await until(async () => await appEditor.getByRole("textbox", { name: "Text content", exact: true }).inputValue() === name, "visible heading selected in App editor");
    };
    const currentHtmlRevision = async () => {
      const head = await artifacts.getArtifact(original.prototypeId);
      const current = head === undefined ? undefined : await artifacts.getRevision(head.currentRevisionId);
      assert.ok(current?.document.kind === "html");
      return { ...current, document: current.document };
    };
    await selectHeading("Atlas Tasks");
    const headingTarget = await appEditor.getByRole("combobox", { name: "Page content", exact: true }).inputValue();
    await appEditor.getByRole("textbox", { name: "Text content", exact: true }).fill("");
    assert.equal(await appEditor.getByRole("textbox", { name: "Text content", exact: true }).inputValue(), "");
    assert.equal(await appEditor.getByRole("combobox", { name: "Page content", exact: true }).inputValue(), headingTarget, "Clearing text must retain the selected content target");
    await appEditor.getByRole("textbox", { name: "Text content", exact: true }).fill("Atlas Tasks Edited");
    await appEditor.getByRole("heading", { level: 2, name: "Edit Atlas Tasks", exact: true }).click();
    await page.keyboard.press("Escape");
    assert.equal(await appEditor.getByRole("textbox", { name: "Text content", exact: true }).inputValue(), "Atlas Tasks Edited", "Clearing Canvas selection must retain the editor draft");
    await page.getByRole("button", { name: "Workflow builder · server required", exact: true }).click();
    await appEditor.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "Artifact canvas", exact: true }).click();
    assert.equal(await appEditor.getByRole("textbox", { name: "Text content", exact: true }).inputValue(), "Atlas Tasks Edited", "Switching views must retain the editor draft");
    await checked("empty content can be retyped and unsaved edits survive selection and view changes");
    await appEditor.getByRole("textbox", { name: "Text color", exact: true }).fill("#123456");
    await appEditor.getByRole("button", { name: "Save changes", exact: true }).click();
    await until(async () => {
      const current = await currentHtmlRevision();
      const entry = current.document.files.find(file => file.path === original.entrypoint)?.content ?? "";
      return current.revisionId !== revision.revisionId && entry.includes("Atlas Tasks Edited") && entry.includes("#123456");
    }, "visible App text and style edit committed to PostgreSQL");
    const visuallyEdited = await currentHtmlRevision();
    const visuallyEditedSource = visuallyEdited.document.files.find(file => file.path === original.entrypoint)!.content;
    assert.match(visuallyEditedSource, /source editor acceptance/u);
    assert.deepEqual(visuallyEdited.document.files.filter(file => file.path !== original.entrypoint), original.files.filter(file => file.path !== original.entrypoint), "Content editing must preserve companion source files");
    await until(async () => await appEditor.getByRole("button", { name: "Save changes", exact: true }).isDisabled(), "visible edit reconciled into client state");
    await observeAppFrame(".html-app-canvas > iframe");
    await canvasApp.getByRole("heading", { level: 1, name: "Atlas Tasks Edited", exact: true }).waitFor();
    assert.equal(await canvasApp.getByRole("heading", { level: 1, name: "Atlas Tasks Edited", exact: true }).evaluate(element => getComputedStyle(element).color), "rgb(18, 52, 86)");
    await page.screenshot({ path: join(output, "content-editor.png") });
    await checked("visible heading and style edited through App editor and saved", { revisionId: visuallyEdited.revisionId, text: "Atlas Tasks Edited", color: "rgb(18, 52, 86)", companionFilesPreserved: true });
    await page.getByRole("button", { name: "Close App editor", exact: true }).click();
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await observeAppFrame(".html-app-canvas > iframe");
    await canvasApp.getByRole("heading", { level: 1, name: "Atlas Tasks", exact: true }).waitFor();
    await until(async () => (await currentHtmlRevision()).document.files.some(file => file.path === original.entrypoint && file.content === editedSource), "Undo restored exact source in PostgreSQL");
    await checked("visible content edit Undo restored source and Canvas heading");
    await page.getByRole("button", { name: "Redo", exact: true }).click();
    await observeAppFrame(".html-app-canvas > iframe");
    await canvasApp.getByRole("heading", { level: 1, name: "Atlas Tasks Edited", exact: true }).waitFor();
    await until(async () => (await currentHtmlRevision()).document.files.some(file => file.path === original.entrypoint && file.content === visuallyEditedSource), "Redo restored edited source in PostgreSQL");
    await checked("visible content edit Redo restored exact edited source");
    await page.reload();
    await observeAppFrame(".html-app-canvas > iframe");
    await canvasApp.getByRole("heading", { level: 1, name: "Atlas Tasks Edited", exact: true }).waitFor();
    assert.equal(await canvasApp.getByRole("heading", { level: 1, name: "Atlas Tasks Edited", exact: true }).evaluate(element => getComputedStyle(element).color), "rgb(18, 52, 86)");
    await checked("browser reload retained visible content and styling");
    await page.getByRole("button", { name: "Edit App", exact: true }).click();
    await selectHeading("Atlas Tasks Edited");
    await appEditor.getByRole("textbox", { name: "Background color", exact: true }).fill("#f5e9d4");
    assert.equal(await appEditor.getByRole("button", { name: "Save changes", exact: true }).isEnabled(), true, "A style-only change must enable Save without needing blur or a text edit");
    const beforeInvalidStyle = await currentHtmlRevision();
    const colorField = appEditor.getByRole("textbox", { name: "Text color", exact: true });
    await colorField.fill("#12");
    assert.equal(await colorField.inputValue(), "#12", "An incomplete color must remain available for correction");
    assert.equal(await colorField.evaluate(element => (element as HTMLInputElement).checkValidity()), false);
    await appEditor.getByRole("button", { name: "Save changes", exact: true }).click();
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    assert.equal((await currentHtmlRevision()).revisionId, beforeInvalidStyle.revisionId, "Invalid style input must prevent saving the draft");
    await colorField.fill("#123456");
    await appEditor.getByRole("button", { name: "Save changes", exact: true }).click();
    await until(async () => {
      const current = await currentHtmlRevision();
      return current.revisionId !== beforeInvalidStyle.revisionId && current.document.files.some(file => file.path === original.entrypoint && file.content.includes("#f5e9d4"));
    }, "style-only content edit committed to PostgreSQL after invalid color was corrected");
    await until(async () => await appEditor.getByRole("button", { name: "Save changes", exact: true }).isDisabled(), "style-only save reconciled into client state");
    await observeAppFrame(".html-app-canvas > iframe");
    assert.equal(await canvasApp.getByRole("heading", { level: 1, name: "Atlas Tasks Edited", exact: true }).evaluate(element => getComputedStyle(element).backgroundColor), "rgb(245, 233, 212)");
    await checked("style-only editing enables Save and invalid styles block persistence");
    await selectHeading("Atlas Tasks Edited");
    await page.screenshot({ path: join(output, "content-editor-desktop.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Close App editor", exact: true }).click();
    const mobileEditButton = page.getByRole("button", { name: "Edit App", exact: true });
    const mobileEditBounds = await mobileEditButton.boundingBox();
    assert.ok(mobileEditBounds && mobileEditBounds.x >= 0 && mobileEditBounds.y >= 0 && mobileEditBounds.x + mobileEditBounds.width <= 390 && mobileEditBounds.y + mobileEditBounds.height <= 844, `Edit App must be fully visible on mobile: ${JSON.stringify(mobileEditBounds)}`);
    assert.equal(await mobileEditButton.isEnabled(), true);
    await page.screenshot({ path: join(output, "content-editor-mobile-entry.png") });
    await mobileEditButton.click();
    await selectHeading("Atlas Tasks Edited");
    assert.equal(await appEditor.getByRole("textbox", { name: "Text color", exact: true }).inputValue(), "#123456");
    assert.equal(await appEditor.getByRole("textbox", { name: "Background color", exact: true }).inputValue(), "#f5e9d4");
    assert.equal(await appEditor.getByRole("button", { name: "Save changes", exact: true }).isDisabled(), true, "Reopening the saved App must not introduce unsaved changes");
    await checked("mobile Edit App control is fully visible and reopens the saved content", mobileEditBounds);
    await appEditor.getByRole("textbox", { name: "Text content", exact: true }).scrollIntoViewIfNeeded();
    const mobileEditor = await appEditor.evaluate(element => ({ scrollWidth: element.scrollWidth, width: element.clientWidth, viewport: innerWidth, right: element.getBoundingClientRect().right }));
    assert.ok(mobileEditor.scrollWidth <= mobileEditor.width + 1 && mobileEditor.right <= mobileEditor.viewport + 1, `App editor overflows on mobile: ${JSON.stringify(mobileEditor)}`);
    await page.screenshot({ path: join(output, "content-editor-mobile.png") });
    await checked("content editor fits a 390px mobile viewport", mobileEditor);
    await page.setViewportSize({ width: 1500, height: 1000 });
    await appEditor.getByRole("textbox", { name: "Text content", exact: true }).fill("Atlas Tasks");
    await appEditor.getByRole("button", { name: "Save changes", exact: true }).click();
    await until(async () => {
      const entry = (await currentHtmlRevision()).document.files.find(file => file.path === original.entrypoint)?.content ?? "";
      return entry.includes("Atlas Tasks") && !entry.includes("Atlas Tasks Edited") && entry.includes("#123456");
    }, "content editor restored heading before AI edit");
    await until(async () => await appEditor.getByRole("button", { name: "Save changes", exact: true }).isDisabled(), "restored heading reconciled into client state");
    await observeAppFrame(".html-app-canvas > iframe");
    await canvasApp.getByRole("heading", { level: 1, name: "Atlas Tasks", exact: true }).waitFor();
    artifact = (await artifacts.getArtifact(original.prototypeId))!; revision = await currentHtmlRevision();
    await page.getByRole("button", { name: "Close App editor", exact: true }).click();
    await page.getByRole("combobox", { name: "Prompt scope", exact: true }).selectOption("prototype");
    await page.locator(".canvas-chatbox textarea").fill("Edit this existing HTML App. Change its main h1 text to Atlas Workspace and add a visible sentence AI edit verified beneath that heading. Preserve the add-task button behavior, task-count ID, all source filenames, styling and responsive layout. Keep the source editor acceptance comment. No questions or research. Return the edited native HTML source.");
    await page.locator(".canvas-chatbox button[type=submit]").click();
    await until(async () => observations.some(item => item.edit), "queued HTML source edit", 600_000);
    const candidate = page.locator(".candidate-card").last();
    await until(async () => {
      const failed = await pool.query("SELECT attempt_id, task_id, status, terminal_outcome FROM agent_attempt WHERE status IN ('failed', 'timed_out', 'cancelled') ORDER BY queued_at DESC LIMIT 1");
      if (failed.rows.length > 0) throw new Error(`Queued App edit failed: ${JSON.stringify(failed.rows[0])}`);
      return await candidate.count() > 0;
    }, "queued App edit candidate", 120_000);
    await candidate.getByRole("button", { name: "Preview", exact: true }).click();
    await candidate.getByRole("button", { name: "Apply", exact: true }).click({ timeout: 30_000 });
    const beforeAi = revision.revisionId;
    await until(async () => (await artifacts.getArtifact(original.prototypeId))?.currentRevisionId !== beforeAi, "AI candidate apply");
    artifact = (await artifacts.getArtifact(original.prototypeId))!; revision = (await artifacts.getRevision(artifact.currentRevisionId))!;
    assert.equal(revision.document.kind, "html");
    assert.match(JSON.stringify(revision.document.files), /AI edit verified/u);
    assert.match(JSON.stringify(revision.document.files), /source editor acceptance/u);
    await candidate.locator(".candidate-applied").waitFor();
    await observeAppFrame(".html-app-canvas > iframe");
    await canvasApp.getByRole("heading", { level: 1, name: "Atlas Workspace", exact: true }).waitFor();
    await checked(`${replaySource ? "replayed" : "real AI"} source edit previewed and applied`, { revisionId: revision.revisionId });
    await page.screenshot({ path: join(output, "canvas-after-ai.png") });
    const revisionPath = `/api/projects/${config.projectId}/artifacts/${artifact.artifactId}/revisions/${revision.revisionId}`;
    for (const format of ["html", "zip", "png", "pdf"] as const) {
      const response = await fetch(`${backend}${withBoardScope(`${revisionPath}/export.${format}`, canvasId)}`); assert.equal(response.status, 200, await response.clone().text());
      const bytes = Buffer.from(await response.arrayBuffer()); await writeFile(join(output, `export.${format}`), bytes);
      assert.equal(response.headers.get("x-canvas-content-hash"), `sha256:${createHash("sha256").update(bytes).digest("hex")}`);
      if (format === "zip") for (const [path, content] of zipEntries(bytes)) {
        const expected = revision.document.files.find(file => file.path === path); assert.ok(expected); assert.equal(content.toString("utf8"), expected.content);
        const target = resolve(output, "source", path); assert.ok(target.startsWith(`${resolve(output, "source")}${sep}`)); await mkdir(dirname(target), { recursive: true }); await writeFile(target, content);
      }
      await checked(`${format} download`, { bytes: bytes.length, sourceHash: response.headers.get("x-canvas-source-content-hash") });
    }
    await new Promise<void>(done => staticServer.listen(0, "127.0.0.1", done)); const staticAddress = staticServer.address(); assert.ok(staticAddress && typeof staticAddress === "object");
    for (const format of ["html", "zip"] as const) {
      const standalone = await browser.newPage(); await standalone.goto(`http://127.0.0.1:${staticAddress.port}/${format === "html" ? "export.html" : `source/${revision.document.entrypoint}`}`);
      for (const width of [1440, 390]) {
        await standalone.setViewportSize({ width, height: 900 });
        const surface = format === "html" ? standalone.frameLocator("#canvas-html-app") : standalone;
        await surface.getByRole("heading", { level: 1, name: "Atlas Workspace", exact: true }).waitFor();
        const counter = surface.locator("#task-count"); const previous = Number((await counter.innerText()).trim());
        await surface.locator("#add-task").click();
        await until(async () => Number((await counter.innerText()).trim()) === previous + 1, "downloaded App interaction");
        const geometry = await surface.locator("html").evaluate(element => ({ scrollWidth: element.scrollWidth, width: element.clientWidth }));
        assert.ok(geometry.scrollWidth <= width + 1, `${format} overflows at ${width}: ${JSON.stringify(geometry)}`);
        await standalone.screenshot({ path: join(output, `${format}-${width}.png`), fullPage: true });
        await checked(`${format} reopened at ${width}px with working JavaScript`, geometry);
      }
      await standalone.close();
    }
    const beforeRestart = structuredClone(revision.document);
    await runtime.stop(); runtime = createRuntime(); await runtime.start();
    const recovered = await captured.workspaceHandler({ method: "GET", path: withBoardScope(revisionPath, canvasId) }, owner);
    assert.equal(recovered.statusCode, 200); assert.deepEqual((recovered.body as { revision: PrototypeArtifactRevisionRecord }).revision.document, beforeRestart);
    await checked("runtime restart retained exact HTML source");
    const restore = await captured.workspaceHandler({ method: "POST", path: withBoardScope(`/api/projects/${config.projectId}/artifacts/${artifact.artifactId}/revisions/${originalRevision.revisionId}/restore`, canvasId), body: { expectedCurrentRevisionId: revision.revisionId } }, owner);
    assert.equal(restore.statusCode, 200, JSON.stringify(restore.body));
    const restored = await artifacts.getRevision((await artifacts.getArtifact(original.prototypeId))!.currentRevisionId);
    assert.deepEqual(restored?.document, originalRevision.document); await checked("history restore recovered original source");
    assert.deepEqual(errors, [], "Product must have no JavaScript page errors");
    Object.assign(report, { status: "passed", finishedAt: new Date().toISOString() });
    await writeFile(join(output, "result.json"), JSON.stringify(report, null, 2));
  } catch (error) {
    Object.assign(report, { status: "failed", error: error instanceof Error ? error.stack : String(error) });
    const attempts = await pool.query("SELECT attempt_id, task_id, status, terminal_outcome FROM agent_attempt ORDER BY queued_at DESC").then((result: { rows: unknown[] }) => result.rows, () => []);
    await writeFile(join(output, "failed-attempts.json"), JSON.stringify(attempts, null, 2));
    const pages = browser?.contexts().flatMap(context => context.pages()) ?? [];
    await writeFile(join(output, "failed-browser.json"), JSON.stringify(await Promise.all(pages.map(async page => ({ url: page.url(), text: await page.locator("body").innerText().catch(() => ""), frames: page.frames().map(frame => ({ name: frame.name(), url: frame.url() })) }))), null, 2));
    await writeFile(join(output, "result.json"), JSON.stringify(report, null, 2));
    for (const page of pages) await page.screenshot({ path: join(output, "failed.png"), fullPage: true }).catch(() => undefined);
    throw error;
  } finally {
    await writeFile(join(output, "browser-requests.json"), JSON.stringify(browserRequests, null, 2));
    await browser?.close(); await vite?.close(); await runtime?.stop(); await renderer.close(); await pool.end(); await container.stop();
    if (staticServer.listening) await new Promise<void>(done => staticServer.close(() => done()));
    assert.ok(resolve(secrets).startsWith(`${resolve(tmpdir())}${sep}`)); await rm(secrets, { recursive: true, force: true });
  }
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
