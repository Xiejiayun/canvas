/* global AbortSignal, Headers, ReadableStream, Response, TextEncoder, WebSocket, document, fetch, window */
import assert from "node:assert/strict";
import console from "node:console";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, URL } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const require = createRequire(join(repositoryRoot, "apps/browser-runner/package.json"));
const { _electron: electron } = require("playwright");
const packageVersion = JSON.parse(readFileSync(join(repositoryRoot, "apps/desktop/package.json"), "utf8")).version;
const executablePath = resolve(process.argv[2] ?? join(repositoryRoot, "apps/desktop/release/win-unpacked/Canvas.exe"));
const outputDirectory = resolve(process.argv[3] ?? join(repositoryRoot, "output/windows-desktop", packageVersion, "validation"));
const expectedClientId = process.env.CANVAS_GOOGLE_CLIENT_ID?.trim();
const expectedOrigin = process.env.CANVAS_ACCOUNT_ORIGIN?.trim();
if (process.platform !== "win32") throw new Error("Windows packaged smoke must run on Windows.");
if (!expectedClientId || !/^[a-zA-Z0-9._-]+\.apps\.googleusercontent\.com$/u.test(expectedClientId)) throw new Error("Set the public CANVAS_GOOGLE_CLIENT_ID used to build this package.");
if (!expectedOrigin || new URL(expectedOrigin).origin !== expectedOrigin || !expectedOrigin.startsWith("https://")) throw new Error("Set CANVAS_ACCOUNT_ORIGIN to the HTTPS origin embedded in this package.");
mkdirSync(outputDirectory, { recursive: true });
const userData = mkdtempSync(join(tmpdir(), "canvas-windows-smoke-"));
const report = { startedAt: new Date().toISOString(), executablePath, checks: [], errors: [], realGoogleLoginTested: false, realCopilotInferenceTested: false, installerExecuted: false };
let application;
let backendState;

function check(name, details) {
  report.checks.push({ name, passed: true, ...(details === undefined ? {} : { details }) });
  console.log(`PASS ${name}`);
}

async function withTimeout(promise, timeoutMs, label) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} timed out.`)), timeoutMs); })]);
  } finally { clearTimeout(timer); }
}

async function availablePort() {
  const server = createServer();
  await new Promise((done, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", done); });
  const port = server.address().port;
  await new Promise((done) => server.close(done));
  return port;
}

// Executed through the owned process's debugger before its packaged entrypoint.
// No IPC handler is replaced: preload, main services, credential reads and HTTP construction remain real.
function installMainMock(configuration) {
  const mock = globalThis.__canvasWindowsSmoke = {
    requests: [], externalUrls: [], streams: new Map(), streamEvents: [], generationMode: "json", nextGeneration: 0, edits: [],
    connection: configuration.connection ?? {
      version: 1, authorized: true, selected: false, model: "", timeoutMs: 180_000,
      githubUser: { id: "123", login: "windows-smoke" }, updatedAt: new Date().toISOString(),
    },
  };
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? "GET";
    const authenticated = new Headers(init.headers).get("authorization") === "Bearer canvas-windows-smoke-google-token";
    if (url.origin !== configuration.origin || !authenticated) throw new Error("Unexpected or unauthenticated smoke HTTP request.");
    const body = init.body === undefined ? undefined : JSON.parse(String(init.body));
    mock.requests.push({ method, path: url.pathname, authenticated, ...(body === undefined ? {} : { bodyKeys: Object.keys(body) }) });
    if (url.pathname === "/api/account/github-copilot" && method === "GET") return Response.json({ enabled: true, connection: mock.connection });
    if (url.pathname === "/api/account/github-copilot/models" && method === "GET") return Response.json({ models: [{ id: "windows-copilot-smoke", name: "Mock Copilot model" }] });
    if (url.pathname === "/api/account/github-copilot/test" && method === "POST") {
      if (body.connection.model !== "windows-copilot-smoke") throw new Error("Unexpected smoke model.");
      return Response.json({ ok: true, models: ["windows-copilot-smoke"], model: "windows-copilot-smoke", message: "Mock Copilot generation probe verified." });
    }
    if (url.pathname === "/api/account/github-copilot" && method === "PUT") {
      if (body.expectedVersion !== mock.connection.version || body.connection.model !== "windows-copilot-smoke") throw new Error("Unexpected smoke connection save.");
      mock.connection = { ...mock.connection, ...body.connection, selected: true, version: mock.connection.version + 1, verifiedAt: new Date().toISOString() };
      return Response.json({ enabled: true, connection: mock.connection });
    }
    if (url.pathname === "/api/account/model-connection" && method === "GET") return Response.json({ error: "not_found" }, { status: 404 });
    if (url.pathname.startsWith("/api/account/generation-interactions/") && method === "POST") {
      const id = url.pathname.split("/").at(-1);
      const stream = mock.streams.get(id);
      if (stream === undefined) return Response.json({ error: "not_found" }, { status: 404 });
      mock.streams.delete(id);
      if (body.kind === "cancel") stream.finish(499, { error: "cancelled" });
      else if (id.endsWith("question")) {
        if (body.kind !== "answer" || body.answer !== "已确认" || body.wasFreeform !== false) throw new Error("Unexpected packaged question answer.");
        stream.ask({ kind: "permission", toolName: "canvas_bash", description: "Create the Windows proof source file", details: "Write windows-proof.txt inside the isolated generation workspace." }, "permission");
      } else {
        if (body.kind !== "permission" || body.approved !== true) throw new Error("Unexpected packaged permission response.");
        stream.finish(200, stream.result);
      }
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/api/account/model-connection/generate" && method === "POST") {
      if (!mock.connection.selected || body.artifactKind !== "architecture" || typeof body.prototypeId !== "string") throw new Error("Copilot account selection was not used for generation.");
      if (body.artifactEdit !== undefined) {
        const edit = body.artifactEdit;
        if (edit.scope !== "selection" || edit.semanticObjectIds.length !== 1 || edit.document.prototypeId !== body.prototypeId) throw new Error("Packaged edit lost its canonical scope or identity.");
        const document = JSON.parse(JSON.stringify(edit.document));
        const selected = document.nodes[edit.semanticObjectIds[0]];
        if (selected === undefined) throw new Error("The selected diagram node is absent.");
        selected.label = "Desktop edited";
        mock.edits.push({ input: edit.document, output: document, scope: edit.scope, semanticObjectIds: edit.semanticObjectIds });
        return Response.json({ providerId: "github-copilot", document });
      }
      const nodes = Object.fromEntries(["Browser", "Canvas", "Copilot"].map((label, index) => {
        const id = `${body.prototypeId}:node:${index + 1}`;
        return [id, { id, type: "box", label, x: index * 240, y: 40, width: 180, height: 80 }];
      }));
      const at = new Date().toISOString();
      const result = { providerId: "github-copilot", document: {
        schemaVersion: 1, kind: "diagram", diagramType: "architecture", prototypeId: body.prototypeId,
        name: "Mock Copilot architecture", nodeOrder: Object.keys(nodes), nodes, edgeOrder: [], edges: {}, createdAt: at, updatedAt: at,
        sourceFiles: [{ path: "windows-proof.txt", content: "Windows packaged stream: 已确认\n" }],
      } };
      if (mock.generationMode === "json") return Response.json(result);
      const prefix = `windows-${++mock.nextGeneration}`;
      let ended = false;
      const encoder = new TextEncoder();
      const stream = { result };
      const responseBody = new ReadableStream({
        start(controller) {
          const emit = (event) => {
            const bytes = encoder.encode(`${JSON.stringify(event)}\n`);
            // Split every byte, including multibyte Unicode, across NDJSON chunks.
            for (let offset = 0; offset < bytes.length; offset += 7) controller.enqueue(bytes.subarray(offset, offset + 7));
          };
          stream.finish = (statusCode, body) => {
            if (ended) return;
            ended = true;
            mock.streamEvents.push({ id: prefix, event: "result", statusCode });
            for (const [id, pending] of mock.streams) if (pending === stream) mock.streams.delete(id);
            if (statusCode === 200) {
              const progress = { steps: [{ id: prefix, label: `Windows stream ${body.document.prototypeId}`, status: "complete" }], sources: [], tools: [{ id: `${prefix}-tool`, name: "ask_user", label: "Ask user", status: "complete" }] };
              emit({ type: "progress", progress }); body = { ...body, progress };
            }
            emit({ type: "result", statusCode, body }); controller.close();
          };
          stream.ask = (request, suffix) => {
            const id = `${prefix}-${suffix}`;
            mock.streams.set(id, stream);
            mock.streamEvents.push({ id, event: "interaction" });
            emit({ type: "interaction", interaction: { ...request, id, expiresAt: new Date(Date.now() + 60_000).toISOString() } });
          };
          emit({ type: "progress", progress: { steps: [{ id: prefix, label: `Windows stream ${body.prototypeId}`, status: "active" }], sources: [], tools: [{ id: `${prefix}-tool`, name: "ask_user", label: "Ask user", status: "active" }] } });
          stream.ask({ kind: "question", question: "确认 Windows 流式交互？", choices: ["已确认", "取消"], allowFreeform: false }, "question");
          init.signal?.addEventListener("abort", () => { if (!ended) { ended = true; controller.error(new Error("Fixture request aborted.")); } }, { once: true });
        },
        cancel() { ended = true; mock.streamEvents.push({ id: prefix, event: "cancelled" }); for (const [id, pending] of mock.streams) if (pending === stream) mock.streams.delete(id); },
      });
      return new Response(responseBody, { headers: { "content-type": "application/x-ndjson" } });
    }
    throw new Error(`Unexpected smoke endpoint: ${method} ${url.pathname}`);
  };
}

async function installBeforeStartup(port) {
  let endpoint;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(500) });
      endpoint = (await response.json())[0]?.webSocketDebuggerUrl;
      if (endpoint !== undefined) break;
    } catch { /* The owned debugger may still be starting. */ }
    await delay(100);
  }
  if (endpoint === undefined) throw new Error("Packaged Electron did not expose its startup debugger.");
  const socket = new WebSocket(endpoint);
  const pending = new Map();
  let nextId = 0;
  try {
    await withTimeout(new Promise((done, reject) => {
      socket.addEventListener("open", done, { once: true });
      socket.addEventListener("error", reject, { once: true });
    }), 5_000, "Electron startup debugger");
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      const command = pending.get(message.id);
      if (command === undefined) return;
      pending.delete(message.id);
      if (message.error !== undefined) command.reject(new Error("Electron startup debugger rejected the smoke hook."));
      else command.resolve(message.result);
    });
    const send = (method, params = {}) => withTimeout(new Promise((resolveCommand, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve: resolveCommand, reject });
      socket.send(JSON.stringify({ id, method, params }));
    }), 5_000, method);
    const installed = await send("Runtime.evaluate", {
      expression: `(${installMainMock.toString()})(${JSON.stringify({ userData, origin: expectedOrigin, ...(backendState === undefined ? {} : { connection: backendState }) })}); true;`,
      includeCommandLineAPI: true, returnByValue: true,
    });
    if (installed.exceptionDetails !== undefined || installed.result?.value !== true) throw new Error("Packaged Electron smoke hook could not be installed.");
    await send("Runtime.runIfWaitingForDebugger");
  } finally { socket.close(); }
}

async function startApplication() {
  const port = await availablePort();
  const allowedEnvironment = new Set(["PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "COMSPEC", "TEMP", "TMP", "LOCALAPPDATA", "APPDATA", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "HOME"]);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => allowedEnvironment.has(key.toUpperCase())));
  const launching = electron.launch({ executablePath, args: [`--inspect-brk=127.0.0.1:${port}`, `--user-data-dir=${userData}`], env, timeout: 30_000 });
  void launching.catch(() => undefined);
  try { await installBeforeStartup(port); }
  catch (error) {
    application = await launching.catch(() => undefined);
    throw error;
  }
  application = await launching;
  await application.evaluate(({ shell }) => {
    if (globalThis.__canvasWindowsSmoke === undefined) throw new Error("Packaged Electron smoke hook is unavailable.");
    shell.openExternal = async (url) => { globalThis.__canvasWindowsSmoke.externalUrls.push(url); };
  });
  const page = await application.firstWindow({ timeout: 20_000 });
  page.on("pageerror", (error) => report.errors.push(error.message));
  await page.waitForLoadState("domcontentloaded");
  await page.waitForFunction(() => globalThis.canvasDesktop?.platform === "win32");
  await page.getByRole("heading", { name: "Start your Canvas workspace" }).waitFor();
  report.viewport = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight, deviceScaleFactor: window.devicePixelRatio }));
  return page;
}

async function invokeMenu(label) {
  await application.evaluate(({ BrowserWindow, Menu }, itemLabel) => {
    const item = Menu.getApplicationMenu()?.items.find((entry) => entry.label === "File")?.submenu?.items.find((entry) => entry.label === itemLabel);
    if (item?.click === undefined) throw new Error("Windows application menu item is missing.");
    const focused = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    item.click({ triggeredByAccelerator: false }, focused, focused?.webContents);
  }, label);
}

async function closeLastWindow() {
  backendState = await application.evaluate(() => globalThis.__canvasWindowsSmoke.connection);
  const closed = application.waitForEvent("close", { timeout: 15_000 });
  await application.evaluate(({ BrowserWindow }) => { globalThis.setTimeout(() => BrowserWindow.getAllWindows()[0]?.close(), 0); });
  await closed;
  application = undefined;
}

async function seedAccount(subject = "windows-smoke") {
  await application.evaluate(({ app, safeStorage }, expected) => {
    const fs = process.getBuiltinModule("fs"); const path = process.getBuiltinModule("path");
    if (path.resolve(app.getPath("userData")).toLowerCase() !== path.resolve(expected.userData).toLowerCase()) throw new Error("Refusing to seed a non-isolated profile.");
    if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows credential encryption is unavailable.");
    const directory = path.join(expected.userData, "account"); fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, "google-session.bin"), safeStorage.encryptString(JSON.stringify({
      clientId: expected.clientId,
      account: { actorId: `google:${expected.subject}`, subject: expected.subject, email: `${expected.subject}@example.test`, displayName: "Windows smoke account", authMethod: "google" },
      accessToken: "canvas-windows-smoke-google-token", accessTokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    })));
  }, { userData, clientId: expectedClientId, subject });
}

async function waitForSavedSession(page) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const records = await page.evaluate(async () => {
      const summaries = await globalThis.canvasDesktop.sessions.list();
      return Promise.all(summaries.map((summary) => globalThis.canvasDesktop.sessions.read(summary.sessionId)));
    });
    const saved = records.find((record) => JSON.stringify(record?.snapshot).includes("Windows packaged stream: 已确认"));
    if (saved !== undefined) return saved;
    await delay(100);
  }
  throw new Error("Packaged generation was not saved with its source files.");
}

function removeSmokeProfile() {
  if (dirname(resolve(userData)) !== resolve(tmpdir())) throw new Error("Unexpected smoke profile directory.");
  rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

try {
  let page = await startApplication();
  const runtime = await application.evaluate(({ app, BrowserWindow }, expected) => {
    const fs = process.getBuiltinModule("fs");
    const path = process.getBuiltinModule("path");
    const mainCode = fs.readFileSync(path.join(app.getAppPath(), "dist/main/index.js"), "utf8");
    const preferences = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences();
    return {
      packaged: app.isPackaged, version: app.getVersion(), userData: app.getPath("userData"),
      sandbox: preferences.sandbox, contextIsolation: preferences.contextIsolation, nodeIntegration: preferences.nodeIntegration,
      publicClientEmbedded: mainCode.includes(expected.clientId), publicOriginEmbedded: mainCode.includes(expected.origin),
      packagedDevToolsOff: /devTools:\s*!app\.isPackaged/u.test(mainCode), copilotHandlersEmbedded: mainCode.includes("copilot:get-connection"),
    };
  }, { clientId: expectedClientId, origin: expectedOrigin });
  assert.equal(runtime.packaged, true);
  assert.equal(runtime.version, packageVersion);
  assert.equal(resolve(runtime.userData).toLowerCase(), resolve(userData).toLowerCase());
  assert.equal(runtime.sandbox, true); assert.equal(runtime.contextIsolation, true); assert.equal(runtime.nodeIntegration, false);
  assert.equal(runtime.publicClientEmbedded, true); assert.equal(runtime.publicOriginEmbedded, true);
  assert.equal(runtime.packagedDevToolsOff, true); assert.equal(runtime.copilotHandlersEmbedded, true);
  report.runtime = runtime;
  check("packaged runtime, isolation, public build configuration and Copilot IPC", runtime);
  const account = await page.evaluate(() => globalThis.canvasDesktop.accounts.getState());
  assert.equal(account.googleClientId, expectedClientId); assert.equal(account.account, undefined);
  await page.screenshot({ path: join(outputDirectory, "windows-home.png") });
  await invokeMenu("Model Settings");
  let settings = page.getByRole("dialog", { name: "Model connection" });
  await settings.waitFor();
  await settings.getByRole("combobox", { name: /^Provider\b/u }).selectOption("github-copilot");
  await settings.getByText("Sign in to Canvas with Google before connecting GitHub Copilot.").waitFor();
  await page.screenshot({ path: join(outputDirectory, "windows-copilot-signed-out.png") });
  check("native model settings exposes Copilot and requires Google sign-in");
  await page.keyboard.press("Escape");

  await seedAccount();
  await page.evaluate((clientId) => globalThis.canvasDesktop.accounts.saveGoogleClientId(clientId), expectedClientId);
  await page.reload();
  await page.getByRole("heading", { name: "Start your Canvas workspace" }).waitFor();
  await invokeMenu("Model Settings");
  settings = page.getByRole("dialog", { name: "Model connection" });
  await settings.waitFor();
  await settings.getByRole("combobox", { name: /^Provider\b/u }).selectOption("github-copilot");
  await settings.getByRole("combobox", { name: "Copilot model" }).selectOption("windows-copilot-smoke");
  await settings.getByRole("button", { name: "Test connection", exact: true }).click();
  await settings.getByText("Mock Copilot generation probe verified.").waitFor();
  await settings.getByRole("button", { name: "Use Copilot", exact: true }).click();
  await settings.getByText("GitHub Copilot is now selected for Canvas generation.").waitFor();
  await page.screenshot({ path: join(outputDirectory, "windows-copilot-selected.png") });
  check("actual packaged Copilot UI tests and saves through main-process HTTP mock");

  const pageUrl = page.url();
  await settings.getByRole("button", { name: "Reconnect GitHub", exact: true }).click();
  const externalUrls = await application.evaluate(() => globalThis.__canvasWindowsSmoke.externalUrls);
  assert.deepEqual(externalUrls, [`${expectedOrigin}/?copilotSettings=1`]);
  assert.equal(page.url(), pageUrl);
  check("GitHub authorization opens the Canvas browser entry without navigating the packaged renderer");
  await page.keyboard.press("Escape");
  const generation = await page.evaluate(() => globalThis.canvasDesktop.models.generatePrototype({ intent: "Show Browser, Canvas and Copilot", prototypeId: "windows-smoke-prototype", artifactKind: "architecture" }));
  assert.equal(generation.providerId, "github-copilot");
  assert.equal(generation.document.prototypeId, "windows-smoke-prototype");
  assert.equal(generation.document.kind, "diagram"); assert.equal(generation.document.nodeOrder.length, 3);
  report.mockRequests = await application.evaluate(() => globalThis.__canvasWindowsSmoke.requests);
  for (const route of ["GET /api/account/github-copilot", "GET /api/account/github-copilot/models", "POST /api/account/github-copilot/test", "PUT /api/account/github-copilot", "POST /api/account/model-connection/generate"]) {
    assert.ok(report.mockRequests.some((request) => `${request.method} ${request.path}` === route), `Missing IPC-backed HTTP call ${route}`);
  }
  assert.ok(report.mockRequests.every((request) => request.authenticated));
  check("Copilot account selection reaches real packaged generation IPC", { mockNetwork: true, providerId: generation.providerId });

  await application.evaluate(() => { globalThis.__canvasWindowsSmoke.generationMode = "interaction"; });
  await page.getByRole("textbox", { name: "Creation prompt" }).fill("Create an architecture diagram of Browser, Canvas and Copilot");
  await page.getByRole("button", { name: "Create session", exact: true }).click();
  let question = page.getByRole("region", { name: "Question from Canvas" });
  await question.waitFor();
  await question.getByRole("radio", { name: "已确认", exact: true }).check();
  await page.screenshot({ path: join(outputDirectory, "windows-stream-question.png") });
  await question.getByRole("button", { name: "Send answer", exact: true }).click();
  const permission = page.getByRole("region", { name: "Tool permission request" });
  await permission.waitFor();
  await page.screenshot({ path: join(outputDirectory, "windows-stream-permission.png") });
  await permission.getByRole("button", { name: "Approve once", exact: true }).click();
  await page.getByRole("button", { name: "Ask Canvas", exact: true }).click();
  await page.getByRole("button", { name: "Download windows-proof.txt", exact: true }).first().waitFor();
  report.persistedSession = await waitForSavedSession(page);
  await page.screenshot({ path: join(outputDirectory, "windows-stream-generated.png") });
  check("packaged UI answers split NDJSON question, approves tool and persists generated source files", { sessionId: report.persistedSession.sessionId, sourcePath: "windows-proof.txt" });

  const closeChat = page.getByRole("button", { name: "Close Canvas Chat", exact: true });
  if (await closeChat.isVisible()) await closeChat.click();
  await application.evaluate(() => { globalThis.__canvasWindowsSmoke.generationMode = "json"; });
  const frame = page.locator(".prototype-frame");
  assert.equal(await frame.count(), 1);
  const prototypeId = await frame.getAttribute("data-prototype");
  const originalLabel = (await page.locator(".diagram-node").first().textContent())?.trim();
  assert.ok(originalLabel);
  await frame.dblclick();
  await page.locator(".diagram-node").first().click();
  await page.getByRole("button", { name: "Ask Canvas", exact: true }).click();
  await page.getByRole("combobox", { name: "Prompt scope" }).selectOption("selection");
  await page.locator(".canvas-chatbox textarea").fill("Rename only the selected node to Desktop edited");
  await page.locator(".canvas-chatbox button[type=submit]").click();
  await page.locator(".diagram-node").filter({ hasText: "Desktop edited" }).waitFor();
  assert.equal(await frame.count(), 1); assert.equal(await frame.getAttribute("data-prototype"), prototypeId);
  report.edits = await application.evaluate(() => globalThis.__canvasWindowsSmoke.edits);
  assert.equal(report.edits.length, 1);
  assert.deepEqual(report.edits[0].output.sourceFiles, report.edits[0].input.sourceFiles);
  if (await closeChat.isVisible()) await closeChat.click();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await page.locator(".diagram-node").filter({ hasText: originalLabel }).waitFor();
  assert.equal(await page.locator(".diagram-node").filter({ hasText: "Desktop edited" }).count(), 0);
  await page.getByRole("button", { name: "Redo", exact: true }).click();
  await page.locator(".diagram-node").filter({ hasText: "Desktop edited" }).waitFor();
  await page.screenshot({ path: join(outputDirectory, "windows-scoped-edit.png") });
  check("packaged selection edit replaces the original surface, preserves sources and supports undo and redo", { prototypeId });
  await application.evaluate(() => { globalThis.__canvasWindowsSmoke.generationMode = "interaction"; });

  // Concurrent real preload calls must retain their own progress and interaction IDs.
  await page.evaluate(() => {
    globalThis.__windowsPending = {};
    for (const label of ["first", "second"]) {
      const pending = globalThis.__windowsPending[label] = { progress: [], interactions: [] };
      globalThis.canvasDesktop.models.generatePrototype({ intent: `Pending ${label}`, prototypeId: `windows-${label}`, artifactKind: "architecture" }, (progress) => pending.progress.push(progress), (interaction) => pending.interactions.push(interaction)).then((result) => { pending.result = result; }, (error) => { pending.error = String(error); });
    }
  });
  await page.waitForFunction(() => ["first", "second"].every((label) => globalThis.__windowsPending[label].interactions.length === 1));
  const pending = await page.evaluate(() => globalThis.__windowsPending);
  assert.notEqual(pending.first.interactions[0].id, pending.second.interactions[0].id);
  assert.equal(pending.first.progress[0].steps[0].label, "Windows stream windows-first");
  assert.equal(pending.second.progress[0].steps[0].label, "Windows stream windows-second");
  const firstId = pending.first.interactions[0].id;
  const requestsBeforeForeignReply = await application.evaluate(() => globalThis.__canvasWindowsSmoke.requests.length);
  const newWindow = application.waitForEvent("window");
  await application.evaluate(async ({ app, BrowserWindow }) => {
    const path = process.getBuiltinModule("path");
    const other = new BrowserWindow({ show: false, webPreferences: { preload: path.join(app.getAppPath(), "dist/preload/index.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false } });
    await other.loadURL("data:text/html,<html><body>Owned hidden IPC verification</body></html>");
  });
  const otherPage = await newWindow;
  await otherPage.waitForFunction(() => globalThis.canvasDesktop !== undefined);
  const foreignReply = await otherPage.evaluate(async (id) => {
    try { await globalThis.canvasDesktop.models.respondToGenerationInteraction(id, { kind: "cancel" }); return "accepted"; }
    catch (error) { return String(error); }
  }, firstId);
  assert.match(foreignReply, /does not belong to this window/u);
  assert.equal(await application.evaluate(() => globalThis.__canvasWindowsSmoke.requests.length), requestsBeforeForeignReply);
  await otherPage.close();
  check("concurrent preload streams stay separated and another window cannot answer their interactions");
  await page.evaluate(async () => {
    for (const pending of Object.values(globalThis.__windowsPending)) await globalThis.canvasDesktop.models.respondToGenerationInteraction(pending.interactions[0].id, { kind: "cancel" });
  });
  await page.waitForFunction(() => ["first", "second"].every((label) => globalThis.__windowsPending[label].error?.includes("cancelled")));
  const staleReply = await page.evaluate(async (id) => {
    try { await globalThis.canvasDesktop.models.respondToGenerationInteraction(id, { kind: "cancel" }); return "accepted"; }
    catch (error) { return String(error); }
  }, firstId);
  assert.match(staleReply, /does not belong|no longer active/u);
  check("packaged cancellation settles both generations and stale interaction replies are rejected");

  const sandbox = await page.evaluate(() => new Promise((resolveProof) => {
    const iframe = document.createElement("iframe"); iframe.setAttribute("sandbox", "allow-scripts");
    const listener = (event) => { if (event.source === iframe.contentWindow && event.data?.type === "windows-smoke-frame") { window.removeEventListener("message", listener); iframe.remove(); resolveProof(event.data); } };
    window.addEventListener("message", listener);
    iframe.srcdoc = '<script>let parentBridge=false;try{parentBridge=!!parent.canvasDesktop}catch{}parent.postMessage({type:"windows-smoke-frame",ownBridge:!!window.canvasDesktop,parentBridge},"*")</script>';
    document.body.append(iframe);
  }));
  assert.equal(sandbox.ownBridge, false); assert.equal(sandbox.parentBridge, false);
  check("sandboxed artifact iframe cannot access the desktop bridge", sandbox);

  await page.evaluate(() => {
    const pending = globalThis.__windowsActorChange = {};
    globalThis.canvasDesktop.models.generatePrototype({ intent: "Account change proof", prototypeId: "windows-account-change", artifactKind: "architecture" }, undefined, (interaction) => { pending.interaction = interaction; }).then((result) => { pending.result = result; }, (error) => { pending.error = String(error); });
  });
  await page.waitForFunction(() => globalThis.__windowsActorChange.interaction !== undefined);
  const actorInteraction = await page.evaluate(() => globalThis.__windowsActorChange.interaction.id);
  report.accountStreamBeforeChange = await application.evaluate(() => ({ ids: [...globalThis.__canvasWindowsSmoke.streams.keys()], events: globalThis.__canvasWindowsSmoke.streamEvents }));
  await seedAccount("windows-other");
  const beforeAccountReply = await application.evaluate(() => globalThis.__canvasWindowsSmoke.requests.length);
  const changedReply = await page.evaluate(async (id) => {
    try { await globalThis.canvasDesktop.models.respondToGenerationInteraction(id, { kind: "cancel" }); return "accepted"; }
    catch (error) { return String(error); }
  }, actorInteraction);
  assert.match(changedReply, /account changed/u);
  assert.equal(await application.evaluate(() => globalThis.__canvasWindowsSmoke.requests.length), beforeAccountReply);
  report.accountStreamAfterReply = await application.evaluate(() => ({ ids: [...globalThis.__canvasWindowsSmoke.streams.keys()], events: globalThis.__canvasWindowsSmoke.streamEvents }));
  report.accountPendingAfterReply = await page.evaluate(() => globalThis.__windowsActorChange);
  await application.evaluate((_electron, id) => {
    const pending = globalThis.__canvasWindowsSmoke.streams.get(id); pending.finish(200, pending.result);
  }, actorInteraction);
  await page.waitForFunction(() => globalThis.__windowsActorChange.error !== undefined);
  assert.match(await page.evaluate(() => globalThis.__windowsActorChange.error), /account changed/u);
  await seedAccount();
  await page.evaluate((clientId) => globalThis.canvasDesktop.accounts.saveGoogleClientId(clientId), expectedClientId);
  check("account changes reject old interaction replies before HTTP and reject late generation results");
  report.persistedSession = await page.evaluate((id) => globalThis.canvasDesktop.sessions.read(id), report.persistedSession.sessionId);
  report.mockRequests = await application.evaluate(() => globalThis.__canvasWindowsSmoke.requests);
  await closeLastWindow();
  check("closing the final Windows window exits after renderer flush");

  page = await startApplication();
  const restored = await page.evaluate(() => globalThis.canvasDesktop.copilot.getConnection());
  assert.equal(restored.connection.selected, true); assert.equal(restored.connection.model, "windows-copilot-smoke");
  const generatedAgain = await page.evaluate(() => globalThis.canvasDesktop.models.generatePrototype({ intent: "Verify restored account selection", prototypeId: "windows-smoke-reopened", artifactKind: "architecture" }));
  assert.equal(generatedAgain.providerId, "github-copilot");
  check("Copilot provider selection survives packaged-app restart in the isolated profile");
  const restoredSession = await page.evaluate((id) => globalThis.canvasDesktop.sessions.read(id), report.persistedSession.sessionId);
  assert.deepEqual(restoredSession.snapshot, report.persistedSession.snapshot);
  check("generated source files survive the packaged app restart without changing the saved session");
  await closeLastWindow();
  assert.deepEqual(report.errors, []);
  check("no renderer page errors");
  report.passed = true;
} catch (error) {
  report.passed = false;
  report.failure = error instanceof Error ? error.stack : String(error);
  console.error(report.failure);
  const failedPage = application?.windows()[0];
  if (failedPage !== undefined && !failedPage.isClosed()) {
    try {
      await withTimeout(Promise.all([
        failedPage.screenshot({ path: join(outputDirectory, "windows-failure.png") }),
        failedPage.content().then((html) => writeFileSync(join(outputDirectory, "windows-failure.html"), html)),
      ]), 5_000, "Smoke failure diagnostics");
      report.failureDiagnostics = { screenshot: "windows-failure.png", document: "windows-failure.html" };
    } catch { report.failureDiagnosticsUnavailable = true; }
  }
  process.exitCode = 1;
} finally {
  if (application !== undefined) await withTimeout(application.close(), 5_000, "Electron cleanup").catch(() => application.process().kill());
  try { removeSmokeProfile(); }
  catch { report.passed = false; report.cleanupFailed = true; process.exitCode = 1; }
  report.finishedAt = new Date().toISOString();
  writeFileSync(join(outputDirectory, "windows-package-smoke.json"), `${JSON.stringify(report, null, 2)}\n`);
}
