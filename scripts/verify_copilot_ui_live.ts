/** Opt-in live multipage acceptance. Copilot/model and browsers are real;
 * Canvas identity metadata and persistence are explicitly local fixtures.
 * pnpm exec tsx scripts/verify_copilot_ui_live.ts
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { build, createServer, preview, type ViteDevServer, type PreviewServer } from "vite";
import { createProductServer, type ApiHandler, type ProductApiHandlers } from "../apps/product/src/server/app.js";
import type { ProductAuthService, ProductRequestIdentity } from "../apps/product/src/server/google-auth.js";
import { CopilotPrototypeGenerationProvider } from "../packages/product-runtime/src/copilot-prototype-generation-provider.js";
import type { PrototypeGenerationProgress, PrototypeGenerationResult } from "../packages/product-runtime/src/prototype-generation-provider.js";
import { validatePrototypeArtifactDocument } from "../packages/prototype-artifacts/src/index.js";
import { CdpBrowser } from "./a24-acceptance/cdp.js";
import { createCopilotLiveRenderer, createCopilotLiveWorkspace } from "./copilot-live-workspace.js";

const root = resolve(process.cwd());
const output = resolve(root, process.env.CANVAS_COPILOT_UI_OUTPUT_DIR ?? "output/playwright/copilot-ui-live");
const model = process.env.CANVAS_COPILOT_TEST_MODEL ?? "gpt-5.4-mini";
const shortStatus = process.env.CANVAS_COPILOT_UI_SHORT_STATUS === "1";
const statusInstruction = shortStatus ? "Use the exact short status text On track on Overview and Ready on Details." : "Use the exact status text On track for the next review on Overview and Ready for stakeholder review on Details. Size their text boxes to fit those complete labels at 1.3 line height; do not abbreviate or truncate them.";
const prompt = "Create a polished but simple editable Web UI called Harbor Projects. Use exactly two pages, both 960 by 640 pixels, with page names Overview and Details in that order. Overview must show a large heading 'Harbor overview', a readable project summary paragraph, a status panel, and a button labeled 'View details' that navigates to Details. Details must show a large heading 'Project details', a readable description, a status panel, and a button labeled 'Back to overview' that navigates back to Overview. Use a clean light palette with dark navy text and one blue accent. Use the full page purposefully, generous spacing, a large heading, and at least three useful foreground nodes on each page. All text must fit. Do not use external images, research, shell commands, or ask questions: all requirements are specified. Plan the work and submit the complete Canvas artifact using the artifact tool. The deliverable must remain editable, with actual button navigation between the pages. " + statusInstruction;
const identity: ProductRequestIdentity = { actorId: "copilot-ui-live", email: "copilot-ui@example.invalid", displayName: "Copilot UI acceptance", authMethod: "google" };
const access = { projectId: "project-demo", actor: identity, role: "owner", capabilities: { read: true, edit: true, comment: true, manageMembers: true } };
const progress: PrototypeGenerationProgress[] = [];
const exportsEvidence: Record<string, unknown> = {};
let generated: PrototypeGenerationResult | undefined;
let providerFailure: string | undefined;
let app: Awaited<ReturnType<typeof createProductServer>> | undefined;
let vite: ViteDevServer | undefined;
let reactPreview: PreviewServer | undefined;
let browser: CdpBrowser | undefined;
let sessionId: string | undefined;
let liveRenderer: Awaited<ReturnType<typeof createCopilotLiveRenderer>> | undefined;

function digest(bytes: Buffer): string { return `sha256:${createHash("sha256").update(bytes).digest("hex")}`; }

function zipEntries(bytes: Buffer): Map<string, Buffer> {
  const result = new Map<string, Buffer>();
  let offset = 0;
  while (offset + 30 <= bytes.length && bytes.readUInt32LE(offset) === 0x04034b50) {
    assert.equal(bytes.readUInt16LE(offset + 8), 0, "Canvas archives use deterministic stored entries.");
    const size = bytes.readUInt32LE(offset + 18), nameLength = bytes.readUInt16LE(offset + 26), extraLength = bytes.readUInt16LE(offset + 28);
    const dataStart = offset + 30 + nameLength + extraLength;
    assert.ok(dataStart + size <= bytes.length);
    const name = bytes.subarray(offset + 30, offset + 30 + nameLength).toString("utf8");
    assert.ok(!result.has(name), "ZIP entries must be unique.");
    result.set(name, bytes.subarray(dataStart, dataStart + size));
    offset = dataStart + size;
  }
  assert.equal(bytes.readUInt32LE(offset), 0x02014b50);
  assert.equal(bytes.readUInt32LE(bytes.length - 22), 0x06054b50);
  assert.equal(bytes.readUInt16LE(bytes.length - 12), result.size);
  return result;
}

interface FrameContext { id: number; session: string }

async function waitFor(expression: string, contextId?: FrameContext, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await evaluate(expression, contextId)) return;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`Browser condition timed out: ${expression}`);
}

async function evaluate<T = unknown>(expression: string, contextId?: FrameContext): Promise<T> {
  if (contextId === undefined) return browser!.evaluate<T>(expression);
  const result = await browser!.send("Runtime.evaluate", { expression, contextId: contextId.id, returnByValue: true, awaitPromise: true }, contextId.session);
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text ?? "Preview evaluation failed.");
  return result.result.value as T;
}

async function openBrowser(url: string): Promise<void> {
  await browser?.close();
  browser = new CdpBrowser({ headless: true, viewport: { width: 1500, height: 1000 } });
  await browser.launch();
  const targets = await browser.send("Target.getTargets");
  const page = targets.targetInfos.find((target: { type: string }) => target.type === "page");
  sessionId = (await browser.send("Target.attachToTarget", { targetId: page.targetId, flatten: true })).sessionId;
  await browser.navigate(url);
}

async function screenshot(name: string): Promise<void> {
  const result = await browser!.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }, sessionId);
  await writeFile(resolve(output, name), Buffer.from(result.data as string, "base64"));
}

async function verifyNavigation(kind: "preview" | "html" | "react", firstId: string, secondId: string, contextId?: FrameContext): Promise<void> {
  const active = kind === "preview" ? "document.querySelector('.page.active')" : "document.querySelector('.deliverable-page')";
  const first = kind === "preview" ? `${active}?.id === ${JSON.stringify(firstId)}` : `${active}?.getAttribute('aria-label') === 'Overview'`;
  const second = kind === "preview" ? `${active}?.id === ${JSON.stringify(secondId)}` : `${active}?.getAttribute('aria-label') === 'Details'`;
  await waitFor(first, contextId);
  assert.ok(await evaluate(`${active}.innerText.includes('Harbor overview')`, contextId));
  const inspect = async () => {
    const bounds = await evaluate<{ width: number; height: number; overflow: string[] }>(`(() => { const page=${active}; const p=page.getBoundingClientRect(); return { width:p.width,height:p.height,overflow:[...page.querySelectorAll('button,.text')].filter(node=>node.scrollWidth>node.clientWidth+2||node.scrollHeight>node.clientHeight+2).map(node=>node.textContent) }; })()`, contextId);
    assert.deepEqual(bounds.overflow, [], `${kind} text and controls must fit.`);
    return bounds;
  };
  await screenshot(`${kind}-overview.png`);
  const firstBounds = await inspect();
  await evaluate(`[...${active}.querySelectorAll('button')].find(button => button.textContent.trim() === 'View details').click()`, contextId);
  await waitFor(second, contextId);
  assert.ok(await evaluate(`${active}.innerText.includes('Project details')`, contextId));
  await screenshot(`${kind}-details.png`);
  const secondBounds = await inspect();
  await evaluate(`[...${active}.querySelectorAll('button')].find(button => button.textContent.trim() === 'Back to overview').click()`, contextId);
  await waitFor(first, contextId);
  exportsEvidence[`${kind}Navigation`] = { pages: ["Overview", "Details"], buttonRoundtrip: true, bounds: [firstBounds, secondBounds] };
}

async function main(): Promise<void> {
  try {
    await mkdir(output, { recursive: true });
    const token = process.env.CANVAS_COPILOT_TEST_TOKEN?.trim() || (await promisify(execFile)("gh", ["auth", "token", "--hostname", "github.com"], { windowsHide: true })).stdout.trim();
    assert.ok(token, "An authenticated GitHub token is required.");
    const accountResponse = await fetch("https://api.github.com/user", { headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(15_000) });
    const account = await accountResponse.json() as { login?: string };
    assert.ok(accountResponse.ok && account.login, "GitHub token ownership could not be verified.");
    if (process.env.CANVAS_COPILOT_TEST_LOGIN) assert.equal(account.login.toLowerCase(), process.env.CANVAS_COPILOT_TEST_LOGIN.toLowerCase());
    liveRenderer = await createCopilotLiveRenderer();
    const provider = new CopilotPrototypeGenerationProvider({ tokenProvider: async () => token, model, timeoutMs: 240_000 });
    const workspace = await createCopilotLiveWorkspace({ id: provider.id, async generate(input) {
      try {
        generated = await provider.generate({ ...input, onProgress(update) {
          progress.push(structuredClone(update)); input.onProgress?.(update);
        } });
        return generated;
      } catch (error) { providerFailure = error instanceof Error ? error.message : "Copilot generation failed."; throw error; }
    } }, liveRenderer.renderer);
    const unavailable = async () => { throw new Error("OAuth is outside this local acceptance fixture."); };
    const auth: ProductAuthService = { publicConfig: () => ({ googleEnabled: false, developmentAuth: true, accessRestricted: true }), authenticate: async () => identity, authenticateApiToken: async () => undefined, authenticateGoogleAccessToken: async () => identity, beginGoogleLogin: unavailable, completeGoogleLogin: unavailable, logout: async () => "", clearStateCookie: () => "" };
    const handler: ApiHandler = async (raw, actor, signal, onProgress, onInteraction) => {
      const request = raw as { path: string };
      if (request.path === "/api/account/model-connection") return { statusCode: 200, body: { connection: { version: 1, protocol: "openai-responses", baseUrl: "https://copilot.live-acceptance.invalid", model, timeoutMs: 240_000, hasApiKey: false, verifiedAt: new Date().toISOString(), updatedAt: new Date().toISOString() } } };
      if (request.path.endsWith("/membership")) return { statusCode: 200, body: access };
      return workspace.handler(raw, actor, signal, onProgress, onInteraction);
    };
    const absent: ApiHandler = async () => ({ statusCode: 404, body: { error: "Outside acceptance scope" } });
    const handlers: ProductApiHandlers = { workspace: handler, workflowGraph: absent, workflowRun: absent, workflowSchedule: absent, boardCommand: absent, candidateApply: absent, undoRedo: absent, presence: absent, agentLifecycle: absent };
    app = await createProductServer({ serveStatic: false, auth, apiHandlers: handlers });
    const backend = await app.listen({ host: "127.0.0.1", port: 0 });
    const entry = resolve(output, "entry.tsx");
    await writeFile(entry, `import React from 'react'; import {createRoot} from 'react-dom/client'; import {App} from '/src/client/App.tsx'; import {createHttpProductAdapter} from '/src/client/product-adapter.ts'; import '/src/client/styles.css'; createRoot(document.getElementById('root')!).render(<App adapter={createHttpProductAdapter()} authUser={${JSON.stringify(identity)}} initialWorkspaceAccess={${JSON.stringify(access)}} />);`);
    vite = await createServer({ configFile: resolve(root, "apps/product/vite.config.ts"), root: resolve(root, "apps/product"), resolve: { dedupe: ["react", "react-dom"] }, server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] }, fs: { allow: [root] }, proxy: { "/api": { target: backend, changeOrigin: true } } }, plugins: [{ name: "copilot-ui-acceptance", configureServer(server) {
      server.middlewares.use("/copilot-ui", async (_request, response) => { response.setHeader("content-type", "text/html"); response.end(await server.transformIndexHtml("/copilot-ui", `<html><body><div id="root"></div><script type="module" src="/@fs/${entry.replaceAll("\\", "/")}"></script></body></html>`)); });
    } }] });
    await vite.listen();
    const address = vite.httpServer!.address(); assert.ok(address && typeof address !== "string");
    const appUrl = `http://127.0.0.1:${address.port}/copilot-ui`;
    await openBrowser(appUrl);
    assert.ok(browser);
    await waitFor("document.querySelector('.home-composer textarea') !== null");
    await evaluate(`(() => { const input=document.querySelector('.home-composer textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,${JSON.stringify(prompt)}); input.dispatchEvent(new Event('input',{bubbles:true})); })()`);
    await waitFor("document.querySelector('.home-composer button[type=submit]')?.disabled === false");
    await evaluate("document.querySelector('.home-composer').requestSubmit()");
    console.log(`Real Copilot UI generation started with ${model}; owner ${account.login}.`);
    const deadline = Date.now() + 250_000;
    while (!generated && Date.now() < deadline) {
      if (providerFailure) throw new Error(providerFailure);
      if (await evaluate("document.querySelector('.generation-interaction') !== null")) throw new Error("The fully specified UI unexpectedly requested user input; no answer was invented.");
      await new Promise((done) => setTimeout(done, 200));
    }
    assert.ok(generated, "Real Copilot generation did not finish.");
    validatePrototypeArtifactDocument(generated.document);
    assert.equal(generated.document.kind, "ui");
    const document = generated.document;
    assert.equal(document.pageOrder.length, 2);
    assert.deepEqual(document.pageOrder.map((id) => document.pages[id]!.name), ["Overview", "Details"]);
    const firstId = document.pageOrder[0]!, secondId = document.pageOrder[1]!;
    const requiredStatuses = shortStatus ? ["On track", "Ready"] : ["On track for the next review", "Ready for stakeholder review"];
    for (const [index, id] of document.pageOrder.entries()) assert.ok(Object.values(document.pages[id]!.nodes).some((node) => node.type === "text" && node.text === requiredStatuses[index]), "The required status label must be preserved verbatim.");
    assert.ok(Object.values(document.pages[firstId]!.nodes).some((node) => node.type === "button" && node.navigateToPageId === secondId));
    assert.ok(Object.values(document.pages[secondId]!.nodes).some((node) => node.type === "button" && node.navigateToPageId === firstId));
    await waitFor("document.querySelector('.prototype-frame.generating') === null && document.querySelectorAll('.ui-node').length >= 4");
    const saved = await workspace.readBack();
    assert.equal(saved.revisions.length, 1);
    assert.deepEqual(saved.revisions[0]!.document, document);
    await writeFile(resolve(output, "saved-workspace.json"), JSON.stringify(saved, null, 2));
    await writeFile(resolve(output, "generated-ui.json"), JSON.stringify(document, null, 2));
    await screenshot("canvas-generated.png");
    await evaluate("document.querySelector('.prototype-frame').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
    await waitFor("document.querySelector('[aria-label=Preview]')?.disabled === false");
    await evaluate("document.querySelector('[aria-label=Preview]').click()");
    await waitFor("document.querySelector('.preview-modal iframe') !== null");
    let previewContext: FrameContext | undefined;
    const frameDeadline = Date.now() + 10_000;
    while (!previewContext && Date.now() < frameDeadline) {
      const tree = await browser.send("Page.getFrameTree", {}, sessionId);
      const child = tree.frameTree.childFrames?.find((frame: { frame: { url: string } }) => frame.frame.url === "about:srcdoc");
      if (child) {
        const context = await browser.send("Page.createIsolatedWorld", { frameId: child.frame.id, worldName: "canvas-ui-acceptance" }, sessionId);
        previewContext = { id: context.executionContextId, session: sessionId! };
      } else {
        const targets = await browser.send("Target.getTargets");
        const iframe = targets.targetInfos.find((target: { type: string; url: string }) => target.type === "iframe" && target.url === "about:srcdoc");
        if (iframe) {
          const frameSession = (await browser.send("Target.attachToTarget", { targetId: iframe.targetId, flatten: true })).sessionId as string;
          const frameTree = await browser.send("Page.getFrameTree", {}, frameSession);
          const context = await browser.send("Page.createIsolatedWorld", { frameId: frameTree.frameTree.frame.id, worldName: "canvas-ui-acceptance" }, frameSession);
          previewContext = { id: context.executionContextId, session: frameSession };
        }
      }
      if (!previewContext) await new Promise((done) => setTimeout(done, 100));
    }
    assert.ok(previewContext, "Canvas preview iframe must be rendered.");
    await verifyNavigation("preview", firstId, secondId, previewContext);
    await evaluate("document.querySelector('[aria-label=\"Close preview\"]').click()");
    await browser.send("Page.reload", {}, sessionId);
    await waitFor("document.querySelectorAll('.ui-node').length >= 4");
    assert.deepEqual((await workspace.readBack()).revisions, saved.revisions, "Reload must retain exact saved UI content.");
    const revision = saved.revisions[0]!;
    const base = `${backend}/api/projects/project-demo/artifacts/${encodeURIComponent(revision.artifactId)}/revisions/${encodeURIComponent(revision.revisionId)}`;
    let reactEntries: Map<string, Buffer> | undefined;
    for (const format of ["html", "zip", "pptx", "docx", "xlsx", "png", "pdf"] as const) {
      const response = await fetch(`${base}/export.${format}`, { signal: AbortSignal.timeout(65_000) });
      assert.equal(response.status, 200, `${format} export must succeed.`);
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(response.headers.get("x-canvas-content-hash"), digest(bytes));
      assert.equal(response.headers.get("x-canvas-size-bytes"), String(bytes.length));
      await writeFile(resolve(output, `harbor.${format}`), bytes);
      const evidence: Record<string, unknown> = { bytes: bytes.length, sha256: digest(bytes), mediaType: response.headers.get("content-type"), builder: response.headers.get("x-canvas-builder-version") };
      if (["zip", "pptx", "docx", "xlsx"].includes(format)) {
        const entries = zipEntries(bytes);
        evidence.entries = [...entries.keys()];
        const text = [...entries.values()].map((value) => value.toString("utf8")).join("\n");
        assert.ok(text.includes("Harbor overview") && text.includes("Project details"), `${format} must contain real generated page content.`);
        if (format === "zip") { reactEntries = entries; assert.ok(entries.has("src/main.tsx") && entries.has("src/prototype.ts") && entries.has("pnpm-lock.yaml")); }
        if (format === "pptx") { assert.equal([...entries.keys()].filter((name) => /^ppt\/slides\/slide\d+\.xml$/u.test(name)).length, 2); assert.match(text, /hlinkClick/u); }
        if (format === "docx") assert.ok(entries.has("word/document.xml"));
        if (format === "xlsx") { assert.ok(entries.has("xl/workbook.xml")); assert.match(text, /<f>/u); }
      } else if (format === "png") { assert.equal(bytes.subarray(1, 4).toString(), "PNG"); evidence.width = bytes.readUInt32BE(16); evidence.height = bytes.readUInt32BE(20); assert.equal(response.headers.get("x-canvas-page-count"), "2"); }
      else if (format === "pdf") { assert.equal(bytes.subarray(0, 5).toString(), "%PDF-"); assert.equal(response.headers.get("x-canvas-page-count"), "2"); }
      exportsEvidence[format] = evidence;
      console.log(`${format.toUpperCase()} export verified (${bytes.length} bytes).`);
    }
    await openBrowser(`${base}/export.html`);
    await verifyNavigation("html", firstId, secondId);
    const reactRoot = resolve(output, "react-package");
    await mkdir(reactRoot, { recursive: true });
    for (const [name, bytes] of reactEntries!) {
      const path = resolve(reactRoot, name);
      assert.ok(path.startsWith(`${reactRoot}${sep}`), "Extracted paths must remain within the generated package.");
      await mkdir(dirname(path), { recursive: true }); await writeFile(path, bytes);
    }
    await build({ root: reactRoot, configFile: false, resolve: { alias: { "react-dom": resolve(root, "apps/product/node_modules/react-dom"), react: resolve(root, "apps/product/node_modules/react") } }, build: { outDir: "dist", emptyOutDir: true }, logLevel: "warn" });
    reactPreview = await preview({ root: reactRoot, configFile: false, preview: { host: "127.0.0.1", port: 0 }, logLevel: "warn" });
    const reactAddress = reactPreview.httpServer.address(); assert.ok(reactAddress && typeof reactAddress !== "string");
    await openBrowser(`http://127.0.0.1:${reactAddress.port}`);
    await verifyNavigation("react", firstId, secondId);
    await writeFile(resolve(output, "result.json"), JSON.stringify({ status: "passed", acceptanceCase: shortStatus ? "short status export probe" : "original long status regression", prompt, model, gitHubOwner: account.login, inference: "real GitHub Copilot SDK", canvasIdentity: "loopback fixture; OAuth not exercised", persistence: "real workspace/board handlers over isolated in-memory fixture; not PostgreSQL", renderer: "real isolated Chromium behind authenticated HTTP", browser: browser.browserVersion, pageCount: 2, revisionId: revision.revisionId, boardRevision: saved.snapshot?.document.boardRevision, previewNavigation: true, reloadedExactDocument: true, reactBuild: "extracted generated ZIP compiled with installed workspace Vite/React toolchain", exports: exportsEvidence, progress }, null, 2));
    console.log(`Multipage UI acceptance passed. Evidence: ${output}`);
  } catch (error) {
    if (browser && sessionId) await screenshot("failed.png").catch(() => undefined);
    await mkdir(output, { recursive: true });
    const browserState = await browser?.evaluate("({url:location.href,title:document.title,text:document.body.innerText.slice(0,5000),ready:document.readyState})").catch(() => undefined);
    await writeFile(resolve(output, "failure.json"), JSON.stringify({ status: "failed", model, error: error instanceof Error ? error.message : String(error), providerFailure, browserState, generated: generated?.document, exports: exportsEvidence, progress }, null, 2));
    console.error(error instanceof Error ? error.message : "UI acceptance failed.");
    process.exitCode = 1;
  } finally {
    await browser?.close();
    await new Promise<void>((done) => { if (reactPreview) reactPreview.httpServer.close(() => done()); else done(); });
    await vite?.close(); await app?.close(); await liveRenderer?.close();
  }
}

void main();
