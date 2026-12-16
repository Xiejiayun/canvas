import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseUiRenderRequest, type HtmlAppInspection, type HtmlAppInspectionProbe, type HtmlAppInspectionRequest, type UiRenderRequest, type UiRenderResponse } from "@societas/browser-protocol";
import { PDFDocument } from "pdf-lib";
import { firefox } from "playwright";

import type { UiRenderer } from "./ui-renderer.js";
import { INSPECTION_FRAME_READY_SCRIPT, inspectHtmlApp, inspectionFillScript, inspectionSelectScript, inspectionProbePreparation, inspectionSource } from "./html-app-inspection.js";
import { NativeDisplay } from "./native-display.js";

export const FIREFOX_UI_RENDERER_VERSION = "canvas-firefox-bidi-renderer@1";
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const OFFLINE_CSP = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'";
const HTML_APP_OFFLINE_CSP = "default-src 'none'; script-src 'unsafe-inline' data: blob:; style-src 'unsafe-inline' data: blob:; img-src data: blob:; font-src data: blob:; media-src data: blob:; connect-src 'none'; object-src 'none'; frame-src data: blob:; worker-src 'none'; base-uri 'none'; form-action 'none'";
const FIXED_DATE = new Date("2000-01-01T00:00:00Z");

interface Rectangle { x: number; y: number; width: number; height: number }
interface RenderBounds { document: Rectangle; pages: Rectangle[] }
interface Evaluation { type: string; result?: { type: string; value?: string } }
interface BidiMessage { id?: number; type?: string; result?: unknown; error?: string; message?: string; method?: string; params?: Record<string, unknown> }

function sha256(bytes: Buffer): string { return `sha256:${createHash("sha256").update(bytes).digest("hex")}`; }

export function offlineRenderHtml(html: string): string {
  if (!html.startsWith("<!doctype html>")) throw new Error("UI render HTML must be a complete document.");
  // Printable Canvas documents are passive. Reject automatic navigation/active embeddings
  // before parsing; the first CSP additionally blocks handlers, CSS URLs, sockets and files.
  if (/<\s*(?:script|iframe|frame|frameset|object|embed|base|portal|link)\b/iu.test(html)
    || /<meta\b[^>]*http-equiv\s*=\s*(?:["']\s*)?refresh\b/iu.test(html)) throw new Error("UI render HTML must not contain active content or automatic navigation.");
  return html.replace("<!doctype html>", `<!doctype html><meta http-equiv="Content-Security-Policy" content="${OFFLINE_CSP}"><meta name="color-scheme" content="light">`);
}

function injectCommentSafeHead(source: string, injection: string): string {
  // Skip HTML comments so a commented-out <!--<head>--> never swallows the CSP/error guard.
  let offset = 0;
  while (offset < source.length) {
    const commentStart = source.indexOf("<!--", offset);
    const searchSlice = commentStart < 0 ? source.slice(offset) : source.slice(offset, commentStart);
    const match = /<head(?:\s[^>]*)?>/iu.exec(searchSlice);
    if (match !== null) {
      const insertAt = offset + match.index + match[0].length;
      return source.slice(0, insertAt) + injection + source.slice(insertAt);
    }
    if (commentStart < 0) break;
    const commentEnd = source.indexOf("-->", commentStart + 4);
    if (commentEnd < 0) break;
    offset = commentEnd + 3;
  }
  const htmlMatch = /<html(?:\s[^>]*)?>/iu.exec(source);
  if (htmlMatch !== null) {
    const insertAt = htmlMatch.index + htmlMatch[0].length;
    return `${source.slice(0, insertAt)}<head>${injection}</head>${source.slice(insertAt)}`;
  }
  return `<!doctype html><head>${injection}</head>${source}`;
}

/** Native Apps use the shared source wrapper; legacy passive documents retain their stricter gate. */
export function offlineHtmlAppRenderHtml(html: string): string {
  if (!/^<!doctype html>/iu.test(html)) throw new Error("UI render HTML must be a complete document.");
  const frames = html.match(/<iframe\b[^>]*>/giu) ?? [];
  const frame = frames[0] ?? "";
  const sandbox = /\bsandbox\s*=\s*(['"])(.*?)\1/iu.exec(frame)?.[2]?.trim().split(/\s+/u).sort();
  if (frames.length !== 1 || !/\bid\s*=\s*(['"])canvas-html-app\1/u.test(frame)
    || JSON.stringify(sandbox) !== JSON.stringify(["allow-forms", "allow-scripts"])) throw new Error("HTML App rendering requires one opaque sandboxed canvas-html-app frame.");
  return injectCommentSafeHead(html, `<meta http-equiv="Content-Security-Policy" content="${HTML_APP_OFFLINE_CSP}"><meta name="color-scheme" content="light">`);
}

export function injectFirefoxRenderGuard(source: string): string {
  const injection = `<meta http-equiv="Content-Security-Policy" content="${HTML_APP_OFFLINE_CSP}"><style>html{scrollbar-width:none!important}</style><script>window.addEventListener('error',()=>document.documentElement.dataset.canvasRenderError='true');window.addEventListener('unhandledrejection',()=>document.documentElement.dataset.canvasRenderError='true');</script>`;
  return injectCommentSafeHead(source, injection);
}

export function validateFirefoxRenderBounds(value: RenderBounds, pageCount: number, maxPageHeight = 8_000): RenderBounds {
  const valid = (rectangle: Rectangle, width: number, height: number) => [rectangle.x, rectangle.y, rectangle.width, rectangle.height].every(Number.isFinite)
    && rectangle.x >= 0 && rectangle.y >= 0 && rectangle.width >= 1 && rectangle.height >= 1 && rectangle.width <= width && rectangle.height <= height;
  if (!Array.isArray(value.pages) || value.pages.length !== pageCount || value.pages.some((page) => !valid(page, 4096, maxPageHeight))) throw new Error("UI render page dimensions exceeded the supported bounds.");
  if (!valid(value.document, 16_384, 65_535)
    || Math.ceil(value.document.width) * Math.ceil(value.document.height) > 100_000_000
    || value.pages.reduce((total, page) => total + Math.ceil(page.width) * Math.ceil(page.height), 0) > 100_000_000) throw new Error("UI render exceeded the total pixel budget.");
  return value;
}

function timed<T>(promise: Promise<T>, signal: AbortSignal, milliseconds = 30_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const cleanup = () => { clearTimeout(timer); signal.removeEventListener("abort", aborted); };
    const aborted = () => { cleanup(); reject(new Error("UI rendering was cancelled.")); };
    const timer = setTimeout(() => { cleanup(); reject(new Error("UI rendering timed out.")); }, milliseconds);
    signal.addEventListener("abort", aborted, { once: true });
    if (signal.aborted) aborted();
    promise.then((value) => { cleanup(); resolve(value); }, (error: unknown) => { cleanup(); reject(error); });
  });
}

export interface TrustedFirefoxDocument { url: string; assets: ReadonlyMap<string, { bytes: Buffer; type: string }> }

export class FirefoxRenderSession {
  readonly #signal: AbortSignal;
  readonly #maximumMessageBytes: number;
  readonly #pending = new Map<number, { method: string; resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  #sequence = 0;
  #socket?: WebSocket;
  #child?: ChildProcess;
  #exited?: Promise<void>;
  #profile?: string;
  #closing?: Promise<void>;
  #context?: string;
  #appContext?: string;
  #allowAppFrame = false;
  #nativeApp = false;
  #failure?: Error;
  #starting?: Promise<void>;
  #display?: NativeDisplay;
  #trustedDocument: TrustedFirefoxDocument | undefined;
  #initialTrustedNavigation = false;
  readonly runtimeErrors: string[] = [];

  constructor(signal: AbortSignal, maximumOutputBytes: number) {
    this.#signal = signal;
    this.#maximumMessageBytes = Math.ceil(maximumOutputBytes * 4 / 3) + 16_384;
  }

  start(executablePath: string, trustedDocument?: TrustedFirefoxDocument): Promise<void> {
    this.#trustedDocument = trustedDocument;
    return this.#starting = this.#start(executablePath);
  }

  async #start(executablePath: string): Promise<void> {
    if (process.platform !== "linux") throw new Error("The Firefox render engine requires Linux sandbox verification; use the Chromium engine on other platforms.");
    this.#signal.throwIfAborted();
    this.#profile = await mkdtemp(join(tmpdir(), "canvas-firefox-render-"));
    const preferences = {
      "security.sandbox.content.level": 6, "security.sandbox.socket.process.level": 2,
      "browser.startup.page": 0, "browser.newtabpage.enabled": false,
      "app.normandy.enabled": false, "app.update.auto": false,
      "extensions.update.enabled": false, "extensions.systemAddon.update.enabled": false,
      "datareporting.policy.dataSubmissionEnabled": false, "toolkit.telemetry.enabled": false,
      "network.captive-portal-service.enabled": false, "network.connectivity-service.enabled": false,
      "network.dns.disablePrefetch": true, "network.prefetch-next": false, "network.http.speculative-parallel-limit": 0,
      "media.peerconnection.enabled": false,
    };
    await writeFile(join(this.#profile, "user.js"), Object.entries(preferences).map(([name, value]) => `user_pref(${JSON.stringify(name)}, ${JSON.stringify(value)});`).join("\n"));
    let displayEnvironment: Record<string, string> = {};
    if (this.#trustedDocument) {
      this.#display = new NativeDisplay();
      displayEnvironment = await this.#display.start(this.#profile, this.#signal);
    }
    this.#signal.throwIfAborted();
    const child = spawn(executablePath, ["--no-remote", ...(this.#trustedDocument ? [] : ["--headless"]), "--profile", this.#profile, "--remote-debugging-port", "0", "about:blank"], {
      detached: true, stdio: ["ignore", "pipe", "pipe"], env: { HOME: this.#profile, XDG_CACHE_HOME: join(this.#profile, "cache"), LANG: "C.UTF-8", TZ: "UTC", ...displayEnvironment }, windowsHide: true,
    });
    this.#child = child;
    this.#exited = new Promise((resolve) => child.once("close", () => resolve()));
    const endpoint = await timed(new Promise<string>((resolve, reject) => {
      let logs = "";
      const output = (chunk: Buffer) => {
        logs = (logs + chunk.toString()).slice(-8192);
        const match = /WebDriver BiDi listening on (ws:\/\/127\.0\.0\.1:\d+)/u.exec(logs);
        if (match !== null) resolve(match[1]!);
      };
      child.stdout?.on("data", output);
      child.stderr?.on("data", output);
      child.once("error", reject);
      child.once("close", () => reject(new Error("Firefox exited before its loopback renderer became ready.")));
    }), this.#signal, 15_000);
    this.#socket = new WebSocket(`${endpoint}/session`);
    await timed(new Promise<void>((resolve, reject) => {
      this.#socket!.addEventListener("open", () => resolve(), { once: true });
      this.#socket!.addEventListener("error", () => reject(new Error("Firefox renderer connection failed.")), { once: true });
    }), this.#signal);
    this.#socket.addEventListener("message", (event) => this.#message(event.data));
    this.#socket.addEventListener("close", () => this.#fail(new Error("Firefox renderer connection closed.")));
    await this.command("session.new", { capabilities: { alwaysMatch: { acceptInsecureCerts: false } } });
    const tree = await this.command<{ contexts: Array<{ context: string; url: string }> }>("browsingContext.getTree", { maxDepth: 0 });
    if (tree.contexts.length !== 1 || tree.contexts[0]?.url !== "about:blank") throw new Error("Firefox renderer did not start in one isolated blank context.");
    this.#context = tree.contexts[0].context;
    // Native packages never need another browsing context. Intercept globally so
    // an unexpected popup cannot race its contextCreated/close event with egress.
    const networkContexts = this.#trustedDocument ? {} : { contexts: [this.#context] };
    await this.command("session.subscribe", { events: ["network.beforeRequestSent"], ...networkContexts });
    await this.command("session.subscribe", { events: ["browsingContext.contextCreated", "browsingContext.userPromptOpened", "browsingContext.navigationStarted"] });
    await this.command("network.addIntercept", { phases: ["beforeRequestSent"], ...networkContexts });
  }

  #fail(error: Error): void {
    this.#failure ??= error;
    for (const pending of this.#pending.values()) pending.reject(error);
    this.#pending.clear();
  }

  #message(raw: unknown): void {
    if (typeof raw !== "string" || Buffer.byteLength(raw) > this.#maximumMessageBytes) { this.#fail(new Error("Firefox render response exceeded the output limit.")); void this.close().catch(() => undefined); return; }
    let message: BidiMessage;
    try { message = JSON.parse(raw) as BidiMessage; } catch { this.#fail(new Error("Firefox returned an invalid renderer response.")); return; }
    if (message.id !== undefined) {
      const pending = this.#pending.get(message.id);
      if (message.type === "error") pending?.reject(new Error(`Firefox rejected ${pending.method}.`));
      else pending?.resolve(message.result);
      return;
    }
    if (message.method === "network.beforeRequestSent" && message.params?.["isBlocked"] === true) {
      const request = message.params["request"] as { request: string; url: string; method: string };
      if (this.#trustedDocument) {
        const url = new URL(request.url), origin = new URL(this.#trustedDocument.url).origin;
        const asset = request.method === "GET" && request.url === `${origin}${url.pathname}` ? this.#trustedDocument.assets.get(url.pathname) : undefined;
        if (asset) {
          void this.command("network.provideResponse", { request: request.request, statusCode: 200, reasonPhrase: "OK",
            headers: [{ name: "content-type", value: { type: "string", value: asset.type } }, { name: "cache-control", value: { type: "string", value: "no-store" } }],
            body: { type: "base64", value: asset.bytes.toString("base64") },
          }).catch(() => { this.#fail(new Error("Firefox could not load a trusted native asset.")); void this.close().catch(() => undefined); });
          return;
        }
      }
      // Data images/fonts have no network channel in Firefox despite its blocked event.
      if (request.url.startsWith("data:") || request.url === "about:blank"
        || (this.#trustedDocument && request.url.startsWith("blob:"))
        || (this.#nativeApp && (request.url.startsWith("blob:") || request.url === "about:srcdoc"))) return;
      void this.command("network.failRequest", { request: request.request }).catch(() => { this.#fail(new Error("Firefox could not block an external render request.")); void this.close().catch(() => undefined); });
    } else if (message.method === "log.entryAdded" && message.params?.["type"] === "javascript" && message.params?.["level"] === "error") {
      if (this.runtimeErrors.length < 20) this.runtimeErrors.push(String(message.params["text"] ?? "An App script failed.").slice(0, 900));
    } else if (message.method === "browsingContext.contextCreated" && message.params?.["context"] !== this.#context) {
      const created = message.params?.["context"];
      if (this.#allowAppFrame && this.#appContext === undefined && message.params?.["parent"] === this.#context && typeof created === "string") {
        this.#appContext = created;
        return;
      }
      void this.command("browsingContext.close", { context: message.params?.["context"] }).catch(() => { this.#fail(new Error("Firefox could not close an unexpected render context.")); void this.close().catch(() => undefined); });
    } else if (message.method === "browsingContext.userPromptOpened") {
      void this.command("browsingContext.handleUserPrompt", { context: message.params?.["context"], accept: false }).catch(() => { this.#fail(new Error("Firefox could not dismiss a render dialog.")); void this.close().catch(() => undefined); });
    } else if (message.method === "browsingContext.navigationStarted" && message.params?.["context"] === this.#context) {
      if (this.#trustedDocument && this.#initialTrustedNavigation && message.params?.["url"] === this.#trustedDocument.url) { this.#initialTrustedNavigation = false; return; }
      if (this.#trustedDocument || message.params?.["url"] !== "about:blank") {
        this.#fail(new Error("Navigation outside the isolated render document was blocked.")); void this.close().catch(() => undefined);
      }
    }
  }

  async command<T = unknown>(method: string, params: unknown): Promise<T> {
    this.#signal.throwIfAborted();
    if (this.#failure !== undefined) throw this.#failure;
    const sequence = ++this.#sequence;
    const promise = new Promise<unknown>((resolve, reject) => this.#pending.set(sequence, { method, resolve, reject }));
    this.#socket!.send(JSON.stringify({ id: sequence, method, params }));
    try { return await timed(promise, this.#signal, this.#trustedDocument ? 120_000 : 30_000) as T; }
    finally { this.#pending.delete(sequence); }
  }

  async evaluate<T>(expression: string, appFrame = false): Promise<T> {
    if (appFrame && this.#appContext === undefined) throw new Error("HTML App inspection frame is unavailable.");
    const result = await this.command<Evaluation>("script.evaluate", { target: { context: appFrame ? this.#appContext : this.#context }, awaitPromise: true, expression: `(async () => JSON.stringify(await (${expression})))()` });
    if (result.type !== "success" || result.result?.type !== "string" || result.result.value === undefined) throw new Error("Firefox could not evaluate the render document.");
    return JSON.parse(result.result.value) as T;
  }

  async loadTrustedDocument(): Promise<void> {
    if (!this.#trustedDocument) throw new Error("A trusted native package is required.");
    await this.command("session.subscribe", { events: ["log.entryAdded"] });
    await this.command("browsingContext.setViewport", { context: this.#context, viewport: { width: 2048, height: 2048 }, devicePixelRatio: 1 });
    this.#initialTrustedNavigation = true;
    await this.command("browsingContext.navigate", { context: this.#context, url: this.#trustedDocument.url, wait: "complete" });
    await this.evaluate(`(async () => { for (let attempt = 0; typeof window.canvasNativeRender !== 'function'; attempt++) { if (attempt >= 300) throw new Error('Native package did not initialize'); await new Promise(resolve => setTimeout(resolve, 100)); } return true; })()`);
  }

  async load(html: string, viewportWidth: number): Promise<RenderBounds> {
    await this.command("browsingContext.setViewport", { context: this.#context, viewport: { width: viewportWidth, height: 720 }, devicePixelRatio: 1 });
    await this.evaluate(`(() => { document.open(); document.write(${JSON.stringify(html)}); document.close(); return true; })()`);
    return this.evaluate(`(async () => {
      await document.fonts.ready;
      await Promise.all([...document.images].map(image => image.complete ? undefined : new Promise(resolve => { image.onload = resolve; image.onerror = resolve; })));
      for (const animation of document.getAnimations()) { try { animation.finish(); } catch { animation.cancel(); } }
      const roots = document.querySelectorAll('.canvas-render-document');
      if (roots.length !== 1) throw new Error('UI render root count mismatch');
      const bounds = element => { const r = element.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
      return { document: bounds(roots[0]), pages: [...document.querySelectorAll('.canvas-render-page')].map(bounds) };
    })()`);
  }

  async loadHtmlAppSources(html: string, viewportWidth: number, viewportHeight: number, expectedPageCount: number): Promise<string[]> {
    this.#nativeApp = true;
    this.#allowAppFrame = true;
    await this.command("browsingContext.setViewport", { context: this.#context, viewport: { width: viewportWidth, height: viewportHeight }, devicePixelRatio: 1 });
    await this.evaluate(`(() => { document.open(); document.write(${JSON.stringify(html)}); document.close(); return true; })()`);
    const extracted = await this.evaluate<{ paths: Array<string | null>; firstSource: string }>(`(async () => {
      const frames = document.querySelectorAll('iframe');
      const app = document.getElementById('canvas-html-app');
      if (frames.length !== 1 || frames[0] !== app || [...app.sandbox].sort().join(' ') !== 'allow-forms allow-scripts') throw new Error('HTML App sandbox mismatch');
      const waitReady = async (expectedPath) => {
        for (let attempt = 0; ; attempt++) {
          if (app.dataset.canvasHtmlError) throw new Error('HTML App runtime failed: ' + app.dataset.canvasHtmlError.slice(0, 500));
          if (app.dataset.canvasHtmlReady === 'true' && (!expectedPath || app.dataset.canvasHtmlPath === expectedPath)) break;
          if (attempt >= 280) throw new Error('HTML App source did not become ready');
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        if (app.dataset.canvasHtmlError || !app.srcdoc) throw new Error('HTML App source failed');
        return app.srcdoc;
      };
      const planEl = document.getElementById('canvas-html-design-pages');
      let plan = null;
      if (planEl && planEl.textContent) {
        try {
          const parsed = JSON.parse(planEl.textContent);
          if (Array.isArray(parsed) && parsed.every(item => typeof item === 'string')) plan = parsed;
        } catch {}
      }
      const paths = plan ?? [null];
      return { paths, firstSource: await waitReady(paths[0]) };
    })()`);
    const sources = [extracted.firstSource];
    for (let i = 1; i < extracted.paths.length; i++) {
      const path = extracted.paths[i]!;
      const href = "https://canvas-app.invalid/" + path.split("/").map(encodeURIComponent).join("/");
      await this.evaluate(`(() => { const app = document.getElementById('canvas-html-app'); app.dataset.canvasHtmlReady = 'false'; delete app.dataset.canvasHtmlError; return true; })()`);
      await this.evaluate(`(() => { const a = document.createElement('a'); a.setAttribute('data-canvas-app-target', ${JSON.stringify(href)}); document.body.append(a); a.click(); a.remove(); return true; })()`, true);
      const nextSource = await this.evaluate<string>(`(async () => {
        const app = document.getElementById('canvas-html-app');
        for (let attempt = 0; ; attempt++) {
          if (app.dataset.canvasHtmlError) throw new Error('HTML App runtime failed: ' + app.dataset.canvasHtmlError.slice(0, 500));
          if (app.dataset.canvasHtmlReady === 'true' && app.dataset.canvasHtmlPath === ${JSON.stringify(path)}) break;
          if (attempt >= 280) throw new Error('HTML App source did not become ready');
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        if (app.dataset.canvasHtmlError || !app.srcdoc) throw new Error('HTML App source failed');
        return app.srcdoc;
      })()`);
      sources.push(nextSource);
    }
    if (sources.length !== expectedPageCount) {
      throw new Error("HTML App page count did not match the request.");
    }
    this.#allowAppFrame = false;
    return sources;
  }

  async loadPreparedHtmlPage(source: string, viewportWidth: number): Promise<RenderBounds> {
    await this.command("browsingContext.navigate", { context: this.#context, url: "about:blank", wait: "complete" });
    const guardedSource = injectFirefoxRenderGuard(source);
    await this.evaluate(`(() => { document.open(); document.write(${JSON.stringify(guardedSource)}); document.close(); return true; })()`);
    return this.evaluate(`(async () => {
      if (document.readyState !== 'complete') await new Promise(resolve => window.addEventListener('load', resolve, {once:true}));
      await document.fonts.ready;
      await Promise.all([...document.images].map(image => image.decode()));
      for (const animation of document.getAnimations()) { try { animation.finish(); } catch { animation.cancel(); } }
      if (document.documentElement.dataset.canvasRenderError) throw new Error('HTML App runtime failed');
      const bounds = {x:0, y:0, width:${viewportWidth}, height:Math.max(innerHeight, document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0)};
      return { document: bounds, pages: [bounds] };
    })()`);
  }

  async loadHtmlApp(html: string, viewportWidth: number, viewportHeight: number): Promise<RenderBounds> {
    const sources = await this.loadHtmlAppSources(html, viewportWidth, viewportHeight, 1);
    return this.loadPreparedHtmlPage(sources[0]!, viewportWidth);
  }

  async syncAppFrameRuntimeError(): Promise<void> {
    const error = await this.evaluate<string | null>(`(() => document.getElementById('canvas-html-app')?.dataset?.canvasHtmlError ?? null)()`);
    if (
      error
      && !/^An App (?:img|video|audio|source)\b[\s\S]*could not load/u.test(error)
      && !this.runtimeErrors.includes(error)
      && this.runtimeErrors.length < 20
    ) {
      this.runtimeErrors.push(error.slice(0, 900));
    }
  }

  async loadInspection(html: string, viewport: { width: number; height: number }): Promise<void> {
    this.#nativeApp = true;
    this.#allowAppFrame = true;
    await this.command("session.subscribe", { events: ["log.entryAdded"] });
    await this.command("browsingContext.setViewport", { context: this.#context, viewport, devicePixelRatio: 1 });
    await this.evaluate(`(() => { document.open(); document.write(${JSON.stringify(html)}); document.close(); return true; })()`);
    await this.evaluate(`(async () => {
      const app = document.getElementById('canvas-html-app');
      if (document.querySelectorAll('iframe').length !== 1 || !app || [...app.sandbox].sort().join(' ') !== 'allow-forms allow-scripts') throw new Error('HTML App sandbox mismatch');
      for (let attempt = 0; app.dataset.canvasHtmlReady !== 'true' && !app.dataset.canvasHtmlError; attempt++) {
        if (attempt >= 280) throw new Error('HTML App source did not become ready');
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      return true;
    })()`);
    await this.syncAppFrameRuntimeError();
  }

  async inspectionProbe(probe: HtmlAppInspectionProbe): Promise<void> {
    const point = await this.evaluate<{ x: number; y: number }>(inspectionProbePreparation(probe), true);
    if (probe.type === "fill") { await this.evaluate(inspectionFillScript(probe), true); return; }
    if (probe.type === "select") { await this.evaluate(inspectionSelectScript(probe), true); return; }
    const keys = { Enter: "\uE007", Escape: "\uE00C", Tab: "\uE004", Space: " ", ArrowUp: "\uE013", ArrowDown: "\uE015", ArrowLeft: "\uE012", ArrowRight: "\uE014" };
    if (probe.type === "click") {
      // Split pointerDown and pointerUp across a short pause so layout shifts
      // triggered by focus/blur on mousedown flush before mouseup, matching real
      // pointer submissions in Firefox.
      await this.command("input.performActions", { context: this.#context, actions: [{
        type: "pointer", id: "inspection-pointer", parameters: { pointerType: "mouse" },
        actions: [
          { type: "pointerMove", x: Math.round(point.x), y: Math.round(point.y), origin: "viewport" },
          { type: "pointerDown", button: 0 },
          { type: "pause", duration: 50 },
          { type: "pointerUp", button: 0 },
        ],
      }] });
    } else {
      await this.command("input.performActions", { context: this.#context, actions: [{
        type: "key", id: "inspection-keyboard",
        actions: [{ type: "keyDown", value: keys[probe.key] }, { type: "keyUp", value: keys[probe.key] }],
      }] });
    }
    await this.command("input.releaseActions", { context: this.#context });
  }

  async verifySandbox(): Promise<void> {
    const parent = this.#child?.pid;
    if (parent === undefined) throw new Error("Firefox renderer process was unavailable.");
    const records = new Map<number, Record<string, string>>();
    for (const name of await readdir("/proc")) {
      if (!/^\d+$/u.test(name)) continue;
      try {
        const status = await readFile(`/proc/${name}/status`, "utf8");
        records.set(Number(name), Object.fromEntries(status.split("\n").filter((line) => line.includes(":")).map((line) => { const offset = line.indexOf(":"); return [line.slice(0, offset), line.slice(offset + 1).trim()]; })));
      } catch (error) { const code = (error as NodeJS.ErrnoException).code; if (code !== "ENOENT" && code !== "ESRCH") throw error; }
    }
    const descendants = new Set([parent]);
    for (let pass = 0; pass < 8; pass++) for (const [pid, record] of records) if (descendants.has(Number(record["PPid"]))) descendants.add(pid);
    const baseline = Number(records.get(parent)?.["Seccomp_filters"]);
    const content = [...records].filter(([pid, record]) => descendants.has(pid) && (record["Name"] === "Web Content" || record["Name"]?.startsWith("Isolated Web Co")));
    if (!Number.isSafeInteger(baseline) || content.length === 0 || content.some(([, record]) => record["NoNewPrivs"] !== "1" || record["Seccomp"] !== "2"
      || !/^0+$/u.test(record["CapEff"] ?? "") || !Number.isSafeInteger(Number(record["Seccomp_filters"])) || Number(record["Seccomp_filters"]) <= baseline)) throw new Error("Firefox content-process sandbox was not active.");
  }

  async screenshot(bounds: Rectangle): Promise<Buffer> {
    const result = await this.command<{ data: string }>("browsingContext.captureScreenshot", { context: this.#context, origin: "document", format: { type: "image/png" }, clip: { type: "box", ...bounds } });
    return Buffer.from(result.data, "base64");
  }

  async printPage(index: number, bounds: Rectangle): Promise<Buffer> {
    await this.evaluate(`(() => {
      const target = document.querySelectorAll('.canvas-render-page')[${index}];
      document.querySelectorAll('[data-canvas-print-keep],[data-canvas-print-ancestor],[data-canvas-print-page]').forEach(e => { e.removeAttribute('data-canvas-print-keep'); e.removeAttribute('data-canvas-print-ancestor'); e.removeAttribute('data-canvas-print-page'); });
      target.setAttribute('data-canvas-print-page', '');
      for (const element of [target, ...target.querySelectorAll('*')]) element.setAttribute('data-canvas-print-keep', '');
      for (let element = target.parentElement; element && element !== document.body; element = element.parentElement) { element.setAttribute('data-canvas-print-keep', ''); element.setAttribute('data-canvas-print-ancestor', ''); }
      document.getElementById('canvas-native-print-style')?.remove();
      const style = document.createElement('style'); style.id = 'canvas-native-print-style';
      style.textContent = '@media print { html,body{margin:0!important;padding:0!important;background:white!important;width:${bounds.width}px!important;height:${bounds.height}px!important;overflow:hidden!important} body *:not([data-canvas-print-keep]){display:none!important} [data-canvas-print-ancestor]{display:block!important;position:static!important;transform:none!important;margin:0!important;padding:0!important;width:${bounds.width}px!important;max-width:none!important;min-height:0!important;height:auto!important;overflow:visible!important;break-after:auto!important;break-before:auto!important} [data-canvas-print-page]{display:block!important;transform:none!important;margin:0!important;width:${bounds.width}px!important;height:${bounds.height}px!important;min-height:0!important;break-before:auto!important;break-after:auto!important} }';
      document.head.append(style); return true;
    })()`);
    const printed = await this.command<{ data: string }>("browsingContext.print", { context: this.#context, background: true, orientation: "portrait", margin: { top: 0, bottom: 0, left: 0, right: 0 },
      page: { width: bounds.width * 2.54 / 96, height: bounds.height * 2.54 / 96 }, scale: 1, shrinkToFit: false });
    return Buffer.from(printed.data, "base64");
  }

  close(): Promise<void> {
    this.#closing ??= (async () => {
      this.#fail(new Error("Firefox renderer was closed."));
      // Cancellation can arrive while Xvfb or the Firefox profile is starting.
      // Await that aborted startup before releasing every owned process/resource.
      await this.#starting?.catch(() => undefined);
      this.#socket?.close();
      if (this.#child?.pid !== undefined) {
        try { process.kill(-this.#child.pid, "SIGKILL"); } catch { this.#child.kill("SIGKILL"); }
      }
      try { if (this.#exited !== undefined) await timed(this.#exited, new AbortController().signal, 5000); }
      finally {
        try { await this.#display?.close(); }
        finally { if (this.#profile !== undefined) await rm(this.#profile, { recursive: true, force: true }); }
      }
    })();
    return this.#closing;
  }
}

export class FirefoxUiRenderer implements UiRenderer {
  readonly #options: { maximumConcurrentRenders: number; executablePath?: string };
  readonly #shutdown = new AbortController();
  readonly #operations = new Set<Promise<unknown>>();
  readonly #waiters: Array<() => void> = [];
  #active = 0;

  constructor(options: { maximumConcurrentRenders: number; executablePath?: string }) {
    if (!Number.isSafeInteger(options.maximumConcurrentRenders) || options.maximumConcurrentRenders < 1) throw new Error("maximumConcurrentRenders must be a positive safe integer.");
    this.#options = options;
  }

  render(raw: UiRenderRequest, signal?: AbortSignal): Promise<UiRenderResponse> {
    const combined = AbortSignal.any([this.#shutdown.signal, AbortSignal.timeout(60_000), ...(signal === undefined ? [] : [signal])]);
    const task = this.#render(raw, combined).finally(() => this.#operations.delete(task));
    this.#operations.add(task);
    return task;
  }

  inspect(raw: HtmlAppInspectionRequest, signal?: AbortSignal): Promise<HtmlAppInspection> {
    const combined = AbortSignal.any([this.#shutdown.signal, AbortSignal.timeout(60_000), ...(signal === undefined ? [] : [signal])]);
    const task = this.#inspect(raw, combined).finally(() => this.#operations.delete(task));
    this.#operations.add(task);
    return task;
  }

  async #acquire(signal: AbortSignal): Promise<void> {
    while (this.#active >= this.#options.maximumConcurrentRenders) {
      if (this.#waiters.length >= 32) throw new Error("UI renderer queue is full.");
      let wake!: () => void;
      const waiting = new Promise<void>(resolve => { wake = resolve; this.#waiters.push(wake); });
      try { await timed(waiting, signal, 60_000); }
      finally { const index = this.#waiters.indexOf(wake); if (index >= 0) this.#waiters.splice(index, 1); }
    }
    signal.throwIfAborted();
    this.#active += 1;
  }

  async #inspect(raw: HtmlAppInspectionRequest, signal: AbortSignal): Promise<HtmlAppInspection> {
    const { input, html } = inspectionSource(raw);
    const guarded = offlineHtmlAppRenderHtml(html);
    await this.#acquire(signal);
    // A raw viewport PNG must reach the host before the shared inspector can shrink it.
    // Its uncompressed RGBA bound is independent of the smaller final response budget.
    const session = new FirefoxRenderSession(signal, Math.max(input.maxOutputBytes, input.viewport.width * input.viewport.height * 4 + 65_536));
    try {
      await session.start(this.#options.executablePath ?? firefox.executablePath());
      await session.evaluate("true");
      await session.verifySandbox();
      await session.loadInspection(guarded, input.viewport);
      await session.verifySandbox();
      return await inspectHtmlApp(input, FIREFOX_UI_RENDERER_VERSION, {
        evaluate: async <T>(expression: string) => { await session.evaluate(INSPECTION_FRAME_READY_SCRIPT); await session.syncAppFrameRuntimeError(); return session.evaluate<T>(expression, true); },
        probe: async probe => { await session.inspectionProbe(probe); await session.syncAppFrameRuntimeError(); },
        screenshot: async () => { await session.syncAppFrameRuntimeError(); return session.screenshot({ x: 0, y: 0, ...input.viewport }); },
        runtimeErrors: () => session.runtimeErrors,
      });
    } finally {
      try { await session.close(); } finally { this.#active -= 1; this.#waiters.shift()?.(); }
    }
  }

  async #render(raw: UiRenderRequest, signal: AbortSignal): Promise<UiRenderResponse> {
    const input = parseUiRenderRequest(raw);
    const htmlBytes = Buffer.from(input.htmlBase64, "base64");
    if (htmlBytes.length !== input.htmlBytes || htmlBytes.toString("base64") !== input.htmlBase64 || sha256(htmlBytes) !== input.htmlSha256) throw new Error("UI render HTML bytes or digest were invalid.");
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(htmlBytes);
    const html = input.renderMode === "html-app" ? offlineHtmlAppRenderHtml(decoded) : offlineRenderHtml(decoded);
    await this.#acquire(signal);
    const session = new FirefoxRenderSession(signal, input.maxOutputBytes);
    try {
      await session.start(this.#options.executablePath ?? firefox.executablePath());
      await session.evaluate("true");
      await session.verifySandbox();
      if (input.renderMode === "html-app") {
        const sources = await session.loadHtmlAppSources(html, input.viewportWidth, input.viewportHeight ?? 720, input.pageCount);
        await session.verifySandbox();
        const pagePngs: Buffer[] = [];
        const pageRects: Rectangle[] = [];
        let totalPixels = 0;
        let maxWidth = 0;
        let stackedHeight = 0;
        for (const source of sources) {
          const pageBounds = validateFirefoxRenderBounds(await session.loadPreparedHtmlPage(source, input.viewportWidth), 1, 65_535);
          totalPixels += Math.ceil(pageBounds.document.width) * Math.ceil(pageBounds.document.height);
          if (totalPixels > 100_000_000) throw new Error("UI render exceeded the total pixel budget.");
          const png = await session.screenshot(pageBounds.document);
          if (png.length < 24 || !png.subarray(0, 8).equals(PNG_SIGNATURE)
            || png.readUInt32BE(16) !== Math.ceil(pageBounds.document.width) || png.readUInt32BE(20) !== Math.ceil(pageBounds.document.height)) {
            throw new Error(`Firefox produced invalid PNG dimensions or signature (expected ${Math.ceil(pageBounds.document.width)}x${Math.ceil(pageBounds.document.height)}, received ${png.length < 24 ? "invalid" : `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`}).`);
          }
          pagePngs.push(png);
          pageRects.push(pageBounds.document);
          maxWidth = Math.max(maxWidth, Math.ceil(pageBounds.document.width));
          stackedHeight += Math.ceil(pageBounds.document.height) + (pagePngs.length > 1 ? 24 : 0);
        }
        let bytes: Buffer;
        let widthPx = maxWidth;
        let heightPx = Math.min(65_535, stackedHeight);
        if (input.format === "pdf") {
          const pdf = await PDFDocument.create({ updateMetadata: false });
          pdf.setTitle("Canvas HTML App"); pdf.setAuthor("Canvas"); pdf.setCreator(FIREFOX_UI_RENDERER_VERSION); pdf.setProducer(FIREFOX_UI_RENDERER_VERSION);
          pdf.setCreationDate(FIXED_DATE); pdf.setModificationDate(FIXED_DATE);
          for (let i = 0; i < pagePngs.length; i++) {
            const image = await pdf.embedPng(pagePngs[i]!);
            const width = pageRects[i]!.width * .75, height = pageRects[i]!.height * .75;
            pdf.addPage([width, height]).drawImage(image, { x: 0, y: 0, width, height });
          }
          bytes = Buffer.from(await pdf.save({ useObjectStreams: false, addDefaultPage: false, objectsPerTick: Number.POSITIVE_INFINITY, updateFieldAppearances: false }));
        } else if (pagePngs.length === 1) {
          bytes = pagePngs[0]!;
        } else {
          if (stackedHeight > 65_535 || maxWidth * stackedHeight > 100_000_000) throw new Error("UI render exceeded the total pixel budget.");
          const sheetHtml = `<!doctype html><html><head><style>html,body{margin:0;padding:0;background:#eef1f7}.sheet{display:flex;flex-direction:column;gap:24px;width:${maxWidth}px}img{display:block}</style></head><body><main class="sheet">${pagePngs.map(buf => `<img src="data:image/png;base64,${buf.toString("base64")}">`).join("")}</main></body></html>`;
          const sheetBounds = await session.loadPreparedHtmlPage(sheetHtml, maxWidth);
          bytes = await session.screenshot(sheetBounds.document);
          widthPx = Math.ceil(sheetBounds.document.width);
          heightPx = Math.ceil(sheetBounds.document.height);
        }
        signal.throwIfAborted();
        if (bytes.length > input.maxOutputBytes) throw new Error("UI render exceeded maxOutputBytes.");
        return { schemaVersion: 1, renderId: input.renderId, format: input.format, mediaType: input.format === "png" ? "image/png" : "application/pdf", base64: bytes.toString("base64"), bytes: bytes.length,
          sha256: sha256(bytes), htmlSha256: input.htmlSha256, pageCount: input.pageCount, widthPx, heightPx, rendererVersion: FIREFOX_UI_RENDERER_VERSION };
      }
      const bounds = validateFirefoxRenderBounds(await session.load(html, input.viewportWidth), input.pageCount);
      await session.verifySandbox();
      let bytes: Buffer;
      if (input.format === "png") {
        bytes = await session.screenshot(bounds.document);
        if (bytes.length < 24 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)
          || bytes.readUInt32BE(16) !== Math.ceil(bounds.document.width) || bytes.readUInt32BE(20) !== Math.ceil(bounds.document.height)) throw new Error(`Firefox produced invalid PNG dimensions or signature (expected ${Math.ceil(bounds.document.width)}x${Math.ceil(bounds.document.height)}, received ${bytes.length < 24 ? "invalid" : `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`}).`);
      } else {
        const pdf = await PDFDocument.create({ updateMetadata: false });
        pdf.setTitle("Canvas UI deliverable"); pdf.setAuthor("Canvas"); pdf.setCreator(FIREFOX_UI_RENDERER_VERSION); pdf.setProducer(FIREFOX_UI_RENDERER_VERSION);
        pdf.setCreationDate(FIXED_DATE); pdf.setModificationDate(FIXED_DATE);
        let totalBytes = 0;
        for (let index = 0; index < bounds.pages.length; index++) {
          const pageBytes = await session.printPage(index, bounds.pages[index]!);
          totalBytes += pageBytes.length;
          if (totalBytes > input.maxOutputBytes) throw new Error("UI render exceeded maxOutputBytes.");
          const source = await PDFDocument.load(pageBytes, { updateMetadata: false });
          const page = source.getPages()[0];
          const width = bounds.pages[index]!.width * .75;
          const height = bounds.pages[index]!.height * .75;
          if (source.getPageCount() !== 1 || page === undefined || Math.abs(page.getWidth() - Math.ceil(width)) > .01
            || Math.abs(page.getHeight() - Math.ceil(height)) > .01) throw new Error("Firefox printed an unexpected page size or count.");
          const [copied] = await pdf.copyPages(source, [0]);
          // Firefox's PDF surface rounds paper sizes up to whole points. Remove only
          // that padding and preserve the CSS page's top-left origin and vector content.
          copied!.translateContent(0, height - page.getHeight());
          copied!.setMediaBox(0, 0, width, height);
          copied!.setCropBox(0, 0, width, height);
          pdf.addPage(copied!);
        }
        bytes = Buffer.from(await pdf.save({ useObjectStreams: false, addDefaultPage: false, objectsPerTick: Number.POSITIVE_INFINITY, updateFieldAppearances: false }));
      }
      signal.throwIfAborted();
      if (bytes.length > input.maxOutputBytes) throw new Error("UI render exceeded maxOutputBytes.");
      return { schemaVersion: 1, renderId: input.renderId, format: input.format, mediaType: input.format === "png" ? "image/png" : "application/pdf", base64: bytes.toString("base64"), bytes: bytes.length,
        sha256: sha256(bytes), htmlSha256: input.htmlSha256, pageCount: input.pageCount, widthPx: Math.ceil(bounds.document.width), heightPx: Math.ceil(bounds.document.height), rendererVersion: FIREFOX_UI_RENDERER_VERSION };
    } finally {
      try { await session.close(); } finally { this.#active -= 1; this.#waiters.shift()?.(); }
    }
  }

  async close(): Promise<void> { this.#shutdown.abort(); await Promise.allSettled([...this.#operations]); }
}
