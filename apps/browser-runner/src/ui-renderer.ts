import { createHash } from "node:crypto";

import type { HtmlAppInspection, HtmlAppInspectionRequest, UiRenderRequest, UiRenderResponse } from "@societas/browser-protocol";
import { PDFDocument } from "pdf-lib";
import { chromium, type Browser } from "playwright";

import { INSPECTION_FRAME_READY_SCRIPT, inspectHtmlApp, inspectionProbePreparation, inspectionSelectScript, inspectionSource } from "./html-app-inspection.js";

export const UI_RENDERER_VERSION = "canvas-playwright-renderer@1";

export interface UiRenderer {
  render(input: UiRenderRequest, signal?: AbortSignal): Promise<UiRenderResponse>;
  inspect?(input: HtmlAppInspectionRequest, signal?: AbortSignal): Promise<HtmlAppInspection>;
  close(): Promise<void>;
}

export interface PlaywrightUiRendererOptions {
  maximumConcurrentRenders: number;
  executablePath?: string;
}

interface RenderedPages {
  png?: Buffer;
  pages?: Buffer[];
  widthPx: number;
  heightPx: number;
}

const FIXED_PDF_DATE = new Date("2000-01-01T00:00:00.000Z");
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function sha256(bytes: Buffer): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function pngDimensions(bytes: Buffer): { width: number; height: number } {
  if (bytes.length < 24 || !bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    throw new Error("UI renderer produced an invalid PNG signature.");
  }
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (width < 1 || height < 1 || width > 16_384 || height > 65_535) {
    throw new Error("UI renderer produced invalid PNG dimensions.");
  }
  return { width, height };
}

async function pdfFromPages(pages: readonly Buffer[]): Promise<Buffer> {
  const document = await PDFDocument.create({ updateMetadata: false });
  document.setTitle("Canvas UI deliverable", { showInWindowTitleBar: true });
  document.setAuthor("Canvas");
  document.setSubject("Rendered UI Prototype pages");
  document.setKeywords(["Canvas", "UI Prototype", "rendered deliverable"]);
  document.setCreator(UI_RENDERER_VERSION);
  document.setProducer(UI_RENDERER_VERSION);
  document.setCreationDate(FIXED_PDF_DATE);
  document.setModificationDate(FIXED_PDF_DATE);
  for (const bytes of pages) {
    const dimensions = pngDimensions(bytes);
    const image = await document.embedPng(bytes);
    const width = dimensions.width * 0.75;
    const height = dimensions.height * 0.75;
    const page = document.addPage([width, height]);
    page.drawImage(image, { x: 0, y: 0, width, height });
  }
  return Buffer.from(await document.save({
    useObjectStreams: false,
    addDefaultPage: false,
    objectsPerTick: Number.POSITIVE_INFINITY,
    updateFieldAppearances: false,
  }));
}

export class PlaywrightUiRenderer implements UiRenderer {
  readonly #options: PlaywrightUiRendererOptions;
  #browserPromise: Promise<Browser> | undefined;
  #active = 0;
  #waiters: Array<() => void> = [];
  #closed = false;

  constructor(options: PlaywrightUiRendererOptions) {
    if (!Number.isSafeInteger(options.maximumConcurrentRenders) || options.maximumConcurrentRenders < 1) {
      throw new Error("maximumConcurrentRenders must be a positive safe integer.");
    }
    this.#options = options;
  }

  async #acquire(signal?: AbortSignal): Promise<() => void> {
    if (this.#closed) throw new Error("UI renderer is closed.");
    while (this.#active >= this.#options.maximumConcurrentRenders) {
      if (this.#waiters.length >= 32) throw new Error("UI renderer queue is full.");
      signal?.throwIfAborted();
      let wake!: () => void;
      const aborted = () => wake();
      try {
        await new Promise<void>(resolve => { wake = resolve; this.#waiters.push(wake); signal?.addEventListener("abort", aborted, { once: true }); });
      } finally {
        signal?.removeEventListener("abort", aborted);
        const index = this.#waiters.indexOf(wake);
        if (index >= 0) this.#waiters.splice(index, 1);
      }
      signal?.throwIfAborted();
      if (this.#closed) throw new Error("UI renderer is closed.");
    }
    if (this.#closed) throw new Error("UI renderer is closed.");
    signal?.throwIfAborted();
    this.#active += 1;
    return () => {
      this.#active -= 1;
      this.#waiters.shift()?.();
    };
  }

  async #browser(): Promise<Browser> {
    if (this.#browserPromise === undefined) {
      const launching = chromium.launch({
        headless: true,
        chromiumSandbox: true,
        env: {},
        args: ["--disable-extensions", "--disable-file-system", "--disable-background-networking"],
        ...(this.#options.executablePath === undefined ? {} : { executablePath: this.#options.executablePath }),
      }).then((browser) => {
        browser.on("disconnected", () => {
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

  async #renderPages(input: UiRenderRequest, html: string, signal?: AbortSignal): Promise<RenderedPages> {
    signal?.throwIfAborted();
    const browser = await this.#browser();
    signal?.throwIfAborted();
    const context = await browser.newContext({
      viewport: { width: input.viewportWidth, height: input.viewportHeight ?? 720 },
      deviceScaleFactor: 1,
      colorScheme: "light",
      reducedMotion: "reduce",
      acceptDownloads: false,
      serviceWorkers: "block",
      permissions: [],
    });
    let closing: Promise<void> | undefined;
    const closeContext = () => closing ??= context.close();
    const onAbort = () => { void closeContext().catch(() => undefined); };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      signal?.throwIfAborted();
      await context.route("**/*", async (route) => route.abort("blockedbyclient"));
      await context.routeWebSocket("**/*", () => undefined);
      const page = await context.newPage();
      page.setDefaultTimeout(30_000);
      page.on("dialog", (dialog) => void dialog.dismiss());
      page.on("download", (download) => void download.cancel());
      context.on("page", (popup) => {
        if (popup !== page) void popup.close();
      });
      await page.setContent(html, { waitUntil: "load" });
      await page.evaluate(async () => document.fonts.ready);
      signal?.throwIfAborted();
      if (input.renderMode === "html-app") {
        if (input.pageCount !== 1) throw new Error("HTML App rendering requires one entry surface.");
        const app = page.locator("#canvas-html-app");
        await app.waitFor({ state: "visible" });
        await page.waitForFunction(() => document.querySelector("#canvas-html-app")?.getAttribute("data-canvas-html-ready") === "true");
        const runtimeError = await app.getAttribute("data-canvas-html-error");
        if (runtimeError) throw new Error(`HTML App runtime failed: ${runtimeError.slice(0, 500)}`);
        const source = await app.evaluate(iframe => (iframe as HTMLIFrameElement).srcdoc);
        if (!source) throw new Error("HTML App prepared source was not available.");
        // Capture the same initial source in the empty, network-blocked renderer context.
        // An oversized cross-process iframe otherwise paints only its visible viewport.
        // Client previews and downloadable HTML retain their opaque-origin iframe.
        await page.goto("about:blank");
        const errors: string[] = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.setContent(source, { waitUntil: "load" });
        const bounds = await page.evaluate(async () => {
          await document.fonts.ready;
          for (const image of Array.from(document.images)) image.loading = "eager";
          await Promise.all(Array.from(document.images).map(image => image.decode()));
          await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
          return { width: Math.max(innerWidth, document.documentElement.scrollWidth), height: Math.max(innerHeight, document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0) };
        });
        if (errors.length > 0) throw new Error(`HTML App runtime failed: ${errors[0]!.slice(0, 500)}`);
        if (!Number.isFinite(bounds.height) || bounds.height < 1 || bounds.height > 4_096 || bounds.width > 4_096 || bounds.height * bounds.width > 100_000_000) throw new Error("HTML App rendered content exceeds the supported image bounds.");
        signal?.throwIfAborted();
        const png = Buffer.from(await page.screenshot({ type: "png", fullPage: true, animations: "disabled", caret: "hide" }));
        const dimensions = pngDimensions(png);
        return input.format === "png"
          ? { png, widthPx: dimensions.width, heightPx: dimensions.height }
          : { pages: [png], widthPx: dimensions.width, heightPx: dimensions.height };
      }
      const documentLocator = page.locator(".canvas-render-document");
      if (await documentLocator.count() !== 1) throw new Error("UI render document root was not found.");
      const pageLocator = page.locator(".canvas-render-page");
      if (await pageLocator.count() !== input.pageCount) throw new Error("UI render page count did not match the request.");
      const pageBounds = await pageLocator.evaluateAll((elements) => elements.map((element) => {
        const bounds = element.getBoundingClientRect();
        return { width: bounds.width, height: bounds.height };
      }));
      let totalPixels = 0;
      for (const bounds of pageBounds) {
        if (
          !Number.isFinite(bounds.width)
          || !Number.isFinite(bounds.height)
          || bounds.width < 1
          || bounds.height < 1
          || bounds.width > 4_096
          || bounds.height > 4_096
        ) throw new Error("UI render page dimensions exceeded the supported bounds.");
        totalPixels += Math.ceil(bounds.width) * Math.ceil(bounds.height);
      }
      const documentBounds = await documentLocator.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        return { width: bounds.width, height: bounds.height };
      });
      if (
        totalPixels > 100_000_000
        || !Number.isFinite(documentBounds.width)
        || !Number.isFinite(documentBounds.height)
        || documentBounds.width < 1
        || documentBounds.height < 1
        || documentBounds.width > 16_384
        || documentBounds.height > 65_535
        || Math.ceil(documentBounds.width) * Math.ceil(documentBounds.height) > 100_000_000
      ) throw new Error("UI render exceeded the total pixel budget.");
      signal?.throwIfAborted();
      if (input.format === "png") {
        const contactSheet = Buffer.from(await documentLocator.screenshot({ type: "png", animations: "disabled", caret: "hide" }));
        const contactDimensions = pngDimensions(contactSheet);
        return {
          png: contactSheet,
          widthPx: contactDimensions.width,
          heightPx: contactDimensions.height,
        };
      }
      const pages: Buffer[] = [];
      for (let index = 0; index < input.pageCount; index += 1) {
        signal?.throwIfAborted();
        const bytes = Buffer.from(await pageLocator.nth(index).screenshot({ type: "png", animations: "disabled", caret: "hide" }));
        pngDimensions(bytes);
        pages.push(bytes);
      }
      return {
        pages,
        widthPx: Math.max(1, Math.round(documentBounds.width)),
        heightPx: Math.max(1, Math.round(documentBounds.height)),
      };
    } finally {
      signal?.removeEventListener("abort", onAbort);
      await closeContext().catch(() => undefined);
    }
  }

  async render(input: UiRenderRequest, signal?: AbortSignal): Promise<UiRenderResponse> {
    signal?.throwIfAborted();
    const release = await this.#acquire(signal);
    try {
      signal?.throwIfAborted();
      const htmlBytes = Buffer.from(input.htmlBase64, "base64");
      if (
        htmlBytes.length !== input.htmlBytes
        || htmlBytes.toString("base64") !== input.htmlBase64
        || sha256(htmlBytes) !== input.htmlSha256
      ) throw new Error("UI render HTML bytes or digest were invalid.");
      const html = new TextDecoder("utf-8", { fatal: true }).decode(htmlBytes);
      if (!html.startsWith("<!doctype html>")) throw new Error("UI render HTML must be a complete document.");
      const rendered = await this.#renderPages(input, html, signal);
      signal?.throwIfAborted();
      const bytes = input.format === "png" ? rendered.png! : await pdfFromPages(rendered.pages!);
      if (bytes.length > input.maxOutputBytes) throw new Error("UI render exceeded maxOutputBytes.");
      return {
        schemaVersion: 1,
        renderId: input.renderId,
        format: input.format,
        mediaType: input.format === "png" ? "image/png" : "application/pdf",
        base64: bytes.toString("base64"),
        bytes: bytes.length,
        sha256: sha256(bytes),
        htmlSha256: input.htmlSha256,
        pageCount: input.pageCount,
        widthPx: rendered.widthPx,
        heightPx: rendered.heightPx,
        rendererVersion: UI_RENDERER_VERSION,
      };
    } finally {
      release();
    }
  }

  async inspect(raw: HtmlAppInspectionRequest, signal?: AbortSignal): Promise<HtmlAppInspection> {
    const { input, html } = inspectionSource(raw);
    const combined = AbortSignal.any([AbortSignal.timeout(60_000), ...(signal === undefined ? [] : [signal])]);
    combined.throwIfAborted();
    const release = await this.#acquire(combined);
    let context: Awaited<ReturnType<Browser["newContext"]>> | undefined;
    const abort = () => { void context?.close().catch(() => undefined); };
    try {
      combined.throwIfAborted();
      context = await (await this.#browser()).newContext({ viewport: input.viewport, deviceScaleFactor: 1, colorScheme: "light", reducedMotion: "reduce", acceptDownloads: false, serviceWorkers: "block", permissions: [] });
      combined.addEventListener("abort", abort, { once: true });
      combined.throwIfAborted();
      await context.route("**/*", route => route.abort("blockedbyclient"));
      await context.routeWebSocket("**/*", () => undefined);
      const page = await context.newPage(), errors: string[] = [];
      page.setDefaultTimeout(5_000);
      page.on("pageerror", error => { if (errors.length < 20) errors.push(error.message); });
      page.on("dialog", dialog => void dialog.dismiss());
      page.on("download", download => void download.cancel());
      context.on("page", popup => { if (popup !== page) void popup.close(); });
      await page.setContent(html, { waitUntil: "load", timeout: 30_000 });
      const app = page.locator("#canvas-html-app");
      if (await page.locator("iframe").count() !== 1 || (await app.getAttribute("sandbox"))?.split(/\s+/u).sort().join(" ") !== "allow-forms allow-scripts") throw new Error("HTML inspection requires the actual opaque App sandbox.");
      await page.waitForFunction(() => document.querySelector("#canvas-html-app")?.getAttribute("data-canvas-html-ready") === "true", undefined, { timeout: 30_000 });
      const frame = await (await app.elementHandle())?.contentFrame();
      if (frame === null || frame === undefined) throw new Error("HTML App inspection frame is unavailable.");
      return await inspectHtmlApp(input, UI_RENDERER_VERSION, {
        evaluate: async <T>(expression: string) => { await page.evaluate(INSPECTION_FRAME_READY_SCRIPT); return frame.evaluate(expression) as Promise<T>; },
        probe: async probe => {
          const target = frame.locator(probe.selector);
          if (probe.type === "click") await target.click();
          else if (probe.type === "fill") await target.fill(probe.value);
          else if (probe.type === "select") { await frame.evaluate(inspectionProbePreparation(probe)); await frame.evaluate(inspectionSelectScript(probe)); }
          else await target.press(probe.key === "Space" ? " " : probe.key);
        },
        screenshot: async () => Buffer.from(await page.screenshot({ type: "png", animations: "disabled", caret: "hide" })),
        runtimeErrors: () => errors,
      });
    } finally {
      combined.removeEventListener("abort", abort);
      try { await context?.close(); } finally { release(); }
    }
  }

  async close(): Promise<void> {
    this.#closed = true;
    for (const waiter of this.#waiters.splice(0)) waiter();
    const browser = await this.#browserPromise?.catch(() => undefined);
    this.#browserPromise = undefined;
    await browser?.close();
  }
}
