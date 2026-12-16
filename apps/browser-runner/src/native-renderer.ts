import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, type Browser, type BrowserContext } from 'playwright';
import { parseNativeRenderRequest, parseNativeRenderResponse, type NativeRenderRequest, type NativeRenderResponse } from '@societas/browser-protocol';
import { admitNativeArtifactResources, collectArtifactResourceRefs, validateEditableArtifactDocument } from '@societas/editable-artifact-contracts';
import { canonicalNativeExportJson, selectNativeExportDiagnostics } from '@societas/editable-artifact-contracts/native-exports';
import { createNodePosterFontValidator } from '@societas/poster-core/node';
import type { NativeBrowserResult } from './native-render-entry.js';
import { FirefoxRenderSession } from './firefox-ui-renderer.js';
import { canonicalNativePng } from './native-png.js';

export const NATIVE_RENDERER_VERSION = 'canvas-native-chromium@1';
export const NATIVE_FIREFOX_RENDERER_VERSION = 'canvas-native-firefox-bidi@1';
export type NativeEngine = 'chromium' | 'firefox';
export function nativeEngine(value: string | undefined): NativeEngine {
  if (value === undefined || value === 'chromium') return 'chromium';
  if (value === 'firefox') return 'firefox';
  throw new Error('BROWSER_RUNNER_NATIVE_ENGINE must be chromium or firefox.');
}
export const nativeRendererVersion = (engine: NativeEngine) => engine === 'firefox' ? NATIVE_FIREFOX_RENDERER_VERSION : NATIVE_RENDERER_VERSION;
const ORIGIN = 'https://canvas-native-render.invalid';
// An explicit HTTPS asset path excludes WebSockets from connect-src.
const HTML = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src ${ORIGIN}/assets/; img-src data: blob:; font-src data: blob:; style-src 'unsafe-inline'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'"><link rel="icon" href="data:,"></head><body><script type="module" src="/entry.js"></script></body></html>`;
export class NativeRendererError extends Error {
  constructor(readonly code: string, message: string, readonly details?: unknown) { super(message); this.name = 'NativeRendererError'; }
}
export interface NativeRenderer { render(input: NativeRenderRequest, signal?: AbortSignal): Promise<NativeRenderResponse>; close(): Promise<void> }
export interface NativeRendererOptions { maximumConcurrentRenders: number; executablePath?: string; assetDirectory?: string; timeoutMs?: number }
const hash = (bytes: Uint8Array | string) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const hashJson = (value: unknown) => hash(canonicalNativeExportJson(value));

/** Hashes prove integrity; only the authenticated upstream may choose the saved revision. */
export function verifyNativeRenderInput(raw: NativeRenderRequest): NativeRenderRequest {
  const input = parseNativeRenderRequest(raw);
  validateEditableArtifactDocument(input.document);
  if (input.document.kind !== input.kind) throw new NativeRendererError('native_render_integrity', 'The document kind does not match the render request.');
  const refs = collectArtifactResourceRefs(input.document).sort((a, b) => a.hash.localeCompare(b.hash));
  const supplied = input.resources.map(item => item.reference).sort((a, b) => a.hash.localeCompare(b.hash));
  if (hashJson(refs) !== input.resourceManifestHash || hashJson(refs) !== hashJson(supplied)
    || hashJson(input.document) !== input.sourceContentHash || hashJson({ kind: input.kind, format: input.format, options: input.options }) !== input.optionsHash) {
    throw new NativeRendererError('native_render_integrity', 'The fixed source, resource manifest or options hash does not match.');
  }
  for (const resource of input.resources) {
    const bytes = Buffer.from(resource.base64, 'base64');
    if (bytes.length !== resource.reference.sizeBytes || bytes.toString('base64') !== resource.base64 || hash(bytes) !== resource.reference.hash) throw new NativeRendererError('native_render_integrity', 'Native resource bytes failed integrity validation.');
  }
  return input;
}

async function loadAssets(directory: string): Promise<Map<string, { bytes: Buffer; type: string }>> {
  const files = new Map<string, { bytes: Buffer; type: string }>(); let total = 0;
  const walk = async (path: string, prefix: string) => {
    for (const item of await readdir(path, { withFileTypes: true })) {
      if (item.isSymbolicLink()) throw new Error('Native renderer assets cannot contain symlinks.');
      if (item.isDirectory()) { await walk(join(path, item.name), `${prefix}${item.name}/`); continue; }
      if (!item.isFile()) throw new Error('Unsupported native renderer asset.');
      const bytes = await readFile(join(path, item.name)); total += bytes.length;
      if (files.size >= 128 || total > 32 * 1024 * 1024) throw new Error('Native renderer assets exceed the packaging budget.');
      const type = item.name.endsWith('.js') ? 'text/javascript' : item.name.endsWith('.wasm') ? 'application/wasm' : item.name.endsWith('.css') ? 'text/css' : 'application/octet-stream';
      files.set(`${prefix}${item.name}`, { bytes, type });
    }
  };
  await walk(directory, '/');
  if (!files.has('/entry.js')) throw new Error('Native renderer entry.js is missing; build the renderer assets first.');
  return files;
}

/** Fail closed on Linux if Chromium did not add its content-process sandbox. */
async function verifyLinuxSandbox(browser: Browser): Promise<void> {
  if (process.platform !== 'linux') return;
  const session = await browser.newBrowserCDPSession();
  try {
    const { processInfo } = await session.send('SystemInfo.getProcessInfo');
    const browserProcess = processInfo.find(item => item.type === 'browser');
    const renderers = processInfo.filter(item => item.type === 'renderer');
    if (!browserProcess || !renderers.length) throw new Error('Native Chromium sandbox could not be verified.');
    const args = (await readFile(`/proc/${browserProcess.id}/cmdline`, 'utf8')).split('\0').filter(Boolean);
    if (!args.length) throw new Error('Native Chromium sandbox could not be verified.');
    if (args.some(arg => ['--no-sandbox', '--disable-seccomp-filter-sandbox', '--disable-namespace-sandbox', '--disable-setuid-sandbox'].includes(arg))) throw new Error('Native Chromium sandbox was disabled.');
    const status = async (id: number) => Object.fromEntries((await readFile(`/proc/${id}/status`, 'utf8')).split('\n').flatMap(line => { const at = line.indexOf(':'); return at < 0 ? [] : [[line.slice(0, at), line.slice(at + 1).trim()]]; }));
    const baseline = Number((await status(browserProcess.id))['Seccomp_filters']);
    // Another isolated request may finish between CDP enumeration and /proc read.
    // Ignore only a process proven gone; unreadable/live processes still fail closed.
    const records = (await Promise.all(renderers.map(item => status(item.id).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' || error.code === 'ESRCH') return null; throw error;
    })))).filter(record => record !== null);
    if (!Number.isSafeInteger(baseline) || !records.length || records.some(record => record['NoNewPrivs'] !== '1' || record['Seccomp'] !== '2' || !/^0+$/u.test(record['CapEff'] ?? '') || !Number.isSafeInteger(Number(record['Seccomp_filters'])) || Number(record['Seccomp_filters']) <= baseline)) throw new Error('Native Chromium content-process sandbox was not active.');
  } finally { await session.detach(); }
}

/** Engines share request admission, capacity, cancellation, and output validation. */
abstract class NativeRendererBase implements NativeRenderer {
  protected readonly options: NativeRendererOptions;
  protected abstract readonly version: string;
  readonly #validateFonts = createNodePosterFontValidator();
  readonly #shutdown = new AbortController();
  readonly #operations = new Set<Promise<NativeRenderResponse>>();
  #assets?: ReturnType<typeof loadAssets>;
  #active = 0;
  #closed = false;
  #closing?: Promise<void>;
  constructor(options: NativeRendererOptions) {
    if (!Number.isSafeInteger(options.maximumConcurrentRenders) || options.maximumConcurrentRenders < 1 || options.maximumConcurrentRenders > 4) throw new Error('Native renderer concurrency must be 1 through 4.');
    if (options.timeoutMs !== undefined && (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 1 || options.timeoutMs > 120_000)) throw new Error('Native render timeout is invalid.');
    this.options = { ...options };
  }
  protected abstract renderBrowser(input: NativeRenderRequest, assets: Awaited<ReturnType<typeof loadAssets>>, signal: AbortSignal): Promise<NativeBrowserResult>;
  protected async closeBrowser(): Promise<void> { /* Per-request engines have no shared browser. */ }
  render(raw: NativeRenderRequest, signal?: AbortSignal): Promise<NativeRenderResponse> {
    if (this.#closed) return Promise.reject(new NativeRendererError('native_renderer_closed', 'Native renderer is closed.'));
    if (this.#active >= this.options.maximumConcurrentRenders) return Promise.reject(new NativeRendererError('native_renderer_busy', 'Native renderer is busy; retry the durable export job.'));
    this.#active++;
    const operation = this.#render(raw, signal).finally(() => { this.#active--; this.#operations.delete(operation); });
    this.#operations.add(operation);
    return operation;
  }
  async #render(raw: NativeRenderRequest, signal?: AbortSignal): Promise<NativeRenderResponse> {
    const deadline = AbortSignal.timeout(this.options.timeoutMs ?? 60_000);
    const combined = AbortSignal.any([deadline, this.#shutdown.signal, ...(signal ? [signal] : [])]);
    try {
      combined.throwIfAborted();
      const input = verifyNativeRenderInput(raw), document = input.document;
      validateEditableArtifactDocument(document);
      if (document.kind !== 'poster' && document.kind !== 'scene') throw new Error('Native document required.');
      await admitNativeArtifactResources(document, async reference => {
        combined.throwIfAborted();
        const resource = input.resources.find(item => item.reference.hash === reference.hash);
        if (!resource) throw new Error('Authorized resource is missing.'); return new Uint8Array(Buffer.from(resource.base64, 'base64'));
      }, { validateFontSources: this.#validateFonts });
      const assets = await (this.#assets ??= loadAssets(this.options.assetDirectory ?? fileURLToPath(new URL('./native-renderer/', import.meta.url))));
      combined.throwIfAborted();
      const result = await this.renderBrowser(input, assets, combined);
      combined.throwIfAborted();
      if (!result.ok) throw new NativeRendererError(result.code, result.message, result.details);
      let bytes: Buffer = Buffer.from(result.base64, 'base64');
      if (bytes.length > input.maxOutputBytes || bytes.toString('base64') !== result.base64) throw new NativeRendererError('native_render_integrity', 'Rendered bytes exceed the output budget or are invalid.');
      if (input.format === 'png' && (bytes.length < 24 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || bytes.readUInt32BE(16) !== result.widthPx || bytes.readUInt32BE(20) !== result.heightPx)) throw new NativeRendererError('native_render_integrity', 'Rendered PNG dimensions are invalid.');
      if (input.format === 'png') bytes = canonicalNativePng(bytes);
      if (input.format === 'jpeg' && (bytes[0] !== 255 || bytes[1] !== 216 || bytes.at(-2) !== 255 || bytes.at(-1) !== 217)) throw new NativeRendererError('native_render_integrity', 'Rendered JPEG signature is invalid.');
      if (input.format === 'pdf' && !bytes.subarray(0, 8).toString().startsWith('%PDF-')) throw new NativeRendererError('native_render_integrity', 'Rendered PDF signature is invalid.');
      if (input.format === 'glb' && (bytes.length < 12 || bytes.subarray(0, 4).toString() !== 'glTF' || bytes.readUInt32LE(4) !== 2 || bytes.readUInt32LE(8) !== bytes.length)) throw new NativeRendererError('native_render_integrity', 'Rendered GLB header is invalid.');
      if (input.format === 'stl' && (bytes.length < 84 || bytes.length !== 84 + bytes.readUInt32LE(80) * 50)) throw new NativeRendererError('native_render_integrity', 'Rendered STL header is invalid.');
      const { ok, ...metadata } = result; void ok;
      return parseNativeRenderResponse({ schemaVersion: 1, renderId: input.renderId, kind: input.kind, format: input.format,
        sourceContentHash: input.sourceContentHash, resourceManifestHash: input.resourceManifestHash, optionsHash: input.optionsHash,
        rendererVersion: this.version, ...metadata, base64: bytes.toString('base64'), sha256: hash(bytes), bytes: bytes.length });
    } catch (error) {
      if (combined.aborted) throw new NativeRendererError(this.#closed ? 'native_renderer_closed' : deadline.aborted ? 'native_render_timeout' : 'native_render_cancelled', this.#closed ? 'Native renderer is closed.' : deadline.aborted ? 'Native rendering timed out.' : 'Native rendering was cancelled.');
      throw error;
    }
  }
  close(): Promise<void> {
    this.#closed = true; this.#shutdown.abort();
    return this.#closing ??= (async () => { await Promise.allSettled([...this.#operations]); await this.closeBrowser(); })();
  }
}

/** Native data is passive. Only the reviewed packaged module and its fixed assets execute. */
export class PlaywrightNativeRenderer extends NativeRendererBase {
  protected readonly version = NATIVE_RENDERER_VERSION;
  #browserPromise: Promise<Browser> | undefined;
  async #browser(): Promise<Browser> {
    if (this.#browserPromise === undefined) {
      const launching = chromium.launch({ headless: true, chromiumSandbox: true, env: {},
        args: ['--disable-extensions', '--disable-file-system', '--disable-background-networking', '--use-angle=swiftshader-webgl', '--enable-unsafe-swiftshader'],
        ...(this.options.executablePath ? { executablePath: this.options.executablePath } : {}),
      }).then((browser) => {
        browser.on('disconnected', () => {
          if (this.#browserPromise === launching) {
            this.#browserPromise = undefined;
          }
        });
        return browser;
      }).catch((error: unknown) => {
        if (this.#browserPromise === launching) {
          this.#browserPromise = undefined;
        }
        throw error;
      });
      this.#browserPromise = launching;
    }
    return this.#browserPromise;
  }
  protected async renderBrowser(input: NativeRenderRequest, assets: Awaited<ReturnType<typeof loadAssets>>, signal: AbortSignal): Promise<NativeBrowserResult> {
    const first = await this.#renderAttempt(input, assets, signal);
    if (first.ok || first.code !== 'native_render_failed' || input.kind !== 'scene' || input.format !== 'png') return first;
    const diagnostics = selectNativeExportDiagnostics(first.details, input);
    if (!diagnostics || !['ready', 'camera', 'encode'].includes(diagnostics.stage)
      || diagnostics.widthPx !== input.options.width || diagnostics.heightPx !== input.options.height
      || !diagnostics.viewport?.contextLost || diagnostics.viewport.disposed || !diagnostics.viewport.canvasConnected) return first;
    // The failed context is already closed. Reuse the admitted snapshot, capacity
    // and deadline; an active GL loss may recover, but never gets a third attempt.
    signal.throwIfAborted();
    console.warn(JSON.stringify({ event: 'native_scene_png_context_loss_recovery', renderId: input.renderId,
      failedAttempt: 1, maximumAttempts: 2, diagnostics }));
    return this.#renderAttempt(input, assets, signal);
  }
  async #renderAttempt(input: NativeRenderRequest, assets: Awaited<ReturnType<typeof loadAssets>>, signal: AbortSignal): Promise<NativeBrowserResult> {
    let context: BrowserContext | undefined;
    let closing: Promise<void> | undefined;
    // Playwright's second close() may return before the first one finishes.
    // Abort and finally must await the same cleanup before capacity is released.
    const close = () => context ? closing ??= context.close() : Promise.resolve();
    const abort = () => { void close().catch(() => undefined); };
    try {
      const browser = await this.#browser(); signal.throwIfAborted();
      context = await browser.newContext({ viewport: { width: 2048, height: 2048 }, deviceScaleFactor: 1, colorScheme: 'light', reducedMotion: 'reduce', acceptDownloads: false, serviceWorkers: 'block', permissions: [] });
      signal.addEventListener('abort', abort, { once: true }); signal.throwIfAborted();
      await context.route('**/*', async route => {
        const request = route.request(), url = new URL(request.url());
        if (request.url() !== `${ORIGIN}${url.pathname}` || request.method() !== 'GET') return route.abort('blockedbyclient');
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: HTML });
        const asset = assets.get(url.pathname);
        return asset ? route.fulfill({ contentType: asset.type, body: asset.bytes }) : route.abort('blockedbyclient');
      });
      await context.routeWebSocket('**/*', socket => socket.close({ code: 1008, reason: 'Native rendering is offline.' }));
      const page = await context.newPage(), errors: string[] = [];
      page.setDefaultTimeout(30_000);
      page.on('pageerror', error => { if (errors.length < 20) errors.push(error.message); });
      page.on('dialog', dialog => void dialog.dismiss()); page.on('download', download => void download.cancel());
      context.on('page', popup => { if (popup !== page) void popup.close(); });
      await page.goto(`${ORIGIN}/`, { waitUntil: 'load' });
      await page.waitForFunction('typeof window.canvasNativeRender === "function"');
      await verifyLinuxSandbox(browser);
      const result = await page.evaluate(async request => {
        const api = window as unknown as { canvasNativeRender(value: NativeRenderRequest): Promise<NativeBrowserResult> };
        return api.canvasNativeRender(request);
      }, input);
      signal.throwIfAborted(); await verifyLinuxSandbox(browser);
      if (result.ok && errors.length) throw new NativeRendererError('native_render_failed', errors[0]!);
      return result;
    } finally { signal.removeEventListener('abort', abort); await close(); }
  }
  protected override async closeBrowser(): Promise<void> {
    const browser = await this.#browserPromise?.catch(() => undefined); this.#browserPromise = undefined; await browser?.close();
  }
}

/** Linux-native engine: one sandboxed Firefox process and authenticated display per request. */
export class FirefoxNativeRenderer extends NativeRendererBase {
  protected readonly version = NATIVE_FIREFOX_RENDERER_VERSION;
  protected async renderBrowser(input: NativeRenderRequest, assets: Awaited<ReturnType<typeof loadAssets>>, signal: AbortSignal): Promise<NativeBrowserResult> {
    const session = new FirefoxRenderSession(signal, input.maxOutputBytes);
    const abort = () => { void session.close().catch(() => undefined); };
    signal.addEventListener('abort', abort, { once: true });
    try {
      signal.throwIfAborted();
      const documentAssets = new Map(assets); documentAssets.set('/', { bytes: Buffer.from(HTML), type: 'text/html' });
      await session.start(this.options.executablePath ?? firefox.executablePath(), { url: `${ORIGIN}/`, assets: documentAssets });
      await session.loadTrustedDocument(); await session.verifySandbox();
      const result = await session.evaluate<NativeBrowserResult>(`window.canvasNativeRender(${JSON.stringify(input)})`);
      signal.throwIfAborted(); await session.verifySandbox();
      if (result.ok && session.runtimeErrors.length) throw new NativeRendererError('native_render_failed', session.runtimeErrors[0]!);
      return result;
    } finally { signal.removeEventListener('abort', abort); await session.close(); }
  }
}

export function createNativeRenderer(engine: NativeEngine, options: NativeRendererOptions): NativeRenderer {
  return engine === 'firefox' ? new FirefoxNativeRenderer(options) : new PlaywrightNativeRenderer(options);
}
