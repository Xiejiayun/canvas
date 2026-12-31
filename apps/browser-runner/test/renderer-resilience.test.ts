import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import test, { type TestContext } from "node:test";
import type { UiRenderRequest } from "@societas/browser-protocol";
import { chromium, type Browser } from "playwright";

import { PlaywrightUiRenderer } from "../src/ui-renderer.js";
import { PlaywrightNativeRenderer } from "../src/native-renderer.js";
import { nativeRequest, sceneDocument } from "../scripts/native-smoke-fixtures.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ONE_BY_ONE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
  "base64",
);

const HTML = Buffer.from("<!doctype html><main class=\"canvas-render-document\"><section class=\"canvas-render-page\"></section><section class=\"canvas-render-page\"></section></main>");

function uiRequest(format: "png" | "pdf"): UiRenderRequest {
  return {
    schemaVersion: 1,
    renderId: `render-${format}`,
    format,
    htmlBase64: HTML.toString("base64"),
    htmlBytes: HTML.length,
    htmlSha256: `sha256:${createHash("sha256").update(HTML).digest("hex")}`,
    pageCount: 2,
    viewportWidth: 600,
    maxOutputBytes: 5_000_000,
  };
}

function createFakeUiBrowser(options: {
  onDocumentScreenshot: () => void;
  onPageScreenshot: () => void;
  holdBeforeScreenshot?: Promise<void>;
  onContextClose?: () => void;
}) {
  const emitter = new EventEmitter();
  const browser = Object.assign(emitter, {
    newContext: async () => {
      const ctx = new EventEmitter();
      return Object.assign(ctx, {
        route: async () => undefined,
        routeWebSocket: async () => undefined,
        close: async () => { options.onContextClose?.(); },
        newPage: async () => {
          const page = new EventEmitter();
          return Object.assign(page, {
            setDefaultTimeout: () => undefined,
            setContent: async () => undefined,
            evaluate: async () => undefined,
            locator: (selector: string) => {
              if (selector === ".canvas-render-document") {
                return {
                  count: async () => 1,
                  evaluate: async () => ({ width: 500, height: 400 }),
                  screenshot: async () => {
                    if (options.holdBeforeScreenshot) await options.holdBeforeScreenshot;
                    options.onDocumentScreenshot();
                    return ONE_BY_ONE_PNG;
                  },
                };
              }
              return {
                count: async () => 2,
                evaluateAll: async () => [{ width: 200, height: 200 }, { width: 200, height: 200 }],
                nth: () => ({
                  screenshot: async () => {
                    if (options.holdBeforeScreenshot) await options.holdBeforeScreenshot;
                    options.onPageScreenshot();
                    return ONE_BY_ONE_PNG;
                  },
                }),
              };
            },
          });
        },
      });
    },
    close: async () => undefined,
  });
  return { browser: browser as unknown as Browser, disconnect: () => { emitter.emit("disconnected"); } };
}

test("PlaywrightUiRenderer captures only format-required screenshots, recovers after browser disconnected, and honors AbortSignal", async (t) => {
  let launchCount = 0;
  let docShots = 0;
  let pageShots = 0;
  let contextCloses = 0;
  let disconnectBrowser!: () => void;
  let holdPromise: Promise<void> | undefined;

  t.mock.method(chromium, "launch", async () => {
    launchCount += 1;
    const fake = createFakeUiBrowser({
      onDocumentScreenshot: () => { docShots += 1; },
      onPageScreenshot: () => { pageShots += 1; },
      holdBeforeScreenshot: holdPromise,
      onContextClose: () => { contextCloses += 1; },
    });
    disconnectBrowser = fake.disconnect;
    return fake.browser;
  });

  const renderer = new PlaywrightUiRenderer({ maximumConcurrentRenders: 1 });
  try {
    // PNG format captures ONLY the contact sheet, not individual pages.
    const png = await renderer.render(uiRequest("png"));
    assert.equal(png.mediaType, "image/png");
    assert.equal(docShots, 1);
    assert.equal(pageShots, 0);
    assert.equal(launchCount, 1);

    // PDF format captures ONLY the individual pages, not the contact sheet.
    const pdf = await renderer.render(uiRequest("pdf"));
    assert.equal(pdf.mediaType, "application/pdf");
    assert.equal(docShots, 1);
    assert.equal(pageShots, 2);
    assert.equal(launchCount, 1);

    // Browser crash ("disconnected") clears #browserPromise and relaunches cleanly on next request.
    disconnectBrowser();
    await renderer.render(uiRequest("png"));
    assert.equal(launchCount, 2);

    // Pre-aborted AbortSignal rejects immediately without launching a context.
    const alreadyAborted = new AbortController();
    alreadyAborted.abort(new Error("caller gone"));
    const prevCloses = contextCloses;
    await assert.rejects(renderer.render(uiRequest("png"), alreadyAborted.signal), /caller gone/u);
    assert.equal(contextCloses, prevCloses);

    // Mid-flight AbortSignal closes the context and aborts the render.
    let releaseHold!: () => void;
    holdPromise = new Promise<void>((resolve) => { releaseHold = resolve; });
    disconnectBrowser();
    const midFlight = new AbortController();
    const pending = renderer.render(uiRequest("png"), midFlight.signal);
    await new Promise((resolve) => setTimeout(resolve, 15));
    midFlight.abort(new Error("mid-flight disconnect"));
    releaseHold();
    await assert.rejects(pending, /mid-flight disconnect/u);
    assert.ok(contextCloses > prevCloses);
  } finally {
    await renderer.close();
  }
});

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

function holdFirstPage(t: TestContext, attachment: Promise<void>, cleanup?: Promise<void>) {
  const opening = gate(), closing = gate();
  const counts = { contexts: 0, closes: 0, loads: 0 };
  const { browser } = createFakeUiBrowser({ onDocumentScreenshot: () => {}, onPageScreenshot: () => {} });
  const newContext = browser.newContext.bind(browser);
  t.mock.method(chromium, "launch", async () => browser);
  t.mock.method(browser, "newContext", async () => {
    const context = await newContext();
    counts.contexts++;
    const first = counts.contexts === 1;
    const newPage = context.newPage.bind(context);
    t.mock.method(context, "newPage", async () => {
      if (first) {
        opening.release();
        await attachment;
      }
      const page = await newPage();
      t.mock.method(page, "setContent", async () => { counts.loads++; });
      return page;
    });
    t.mock.method(context, "close", async () => {
      counts.closes++;
      if (first) {
        closing.release();
        await cleanup;
      }
    });
    return context;
  });
  return { opening: opening.promise, closing: closing.promise, counts };
}

test("Chromium cancellation lets a pending page attach, then closes it without loading content", async (t) => {
  const attached = gate();
  const { opening, counts } = holdFirstPage(t, attached.promise);
  const renderer = new PlaywrightUiRenderer({ maximumConcurrentRenders: 1 });
  const controller = new AbortController();
  const reason = new Error("caller cancelled during attachment");
  try {
    const pending = renderer.render(uiRequest("png"), controller.signal);
    const cancelled = assert.rejects(pending, error => error === reason);
    await opening;
    controller.abort(reason);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(counts.closes, 0, "closing before attachment can strand the Playwright page");
    attached.release();
    await cancelled;
    assert.equal(counts.closes, 1);
    assert.equal(counts.loads, 0);
    assert.equal((await renderer.render(uiRequest("png"))).mediaType, "image/png");
    assert.equal(counts.closes, 2);
    assert.equal(counts.loads, 1);
  } finally {
    attached.release();
    await renderer.close();
  }
});

for (const operation of ["inspect", "render"] as const) {
  test(`Chromium ${operation} cancellation frees the slot after cleanup even if newPage never settles`, async (t) => {
    const finishClose = gate();
    const { opening, closing, counts } = holdFirstPage(t, new Promise<never>(() => {}), finishClose.promise);
    const renderer = new PlaywrightUiRenderer({ maximumConcurrentRenders: 1 });
    const controller = new AbortController();
    const reason = new Error("caller cancelled page creation");
    const input = uiRequest("png");
    try {
      const pending = operation === "render" ? renderer.render(input, controller.signal) : renderer.inspect({
        schemaVersion: 1, inspectionId: "cancel-page", viewport: { width: 600, height: 400 }, probes: [],
        htmlBase64: input.htmlBase64, htmlBytes: input.htmlBytes, htmlContentHash: input.htmlSha256, maxOutputBytes: input.maxOutputBytes,
      }, controller.signal);
      await opening;
      const results = Promise.allSettled([pending, renderer.render(input)]);
      controller.abort(reason);
      await closing;
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(counts.contexts, 1, "the next render must wait for context cleanup");
      finishClose.release();
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(counts.contexts, 2, "the queued render must not wait for the abandoned page");
      const [cancelled, recovered] = await results;
      assert.equal(cancelled.status, "rejected");
      assert.equal(cancelled.reason, reason);
      assert.equal(recovered.status, "fulfilled");
      assert.equal(recovered.value.mediaType, "image/png");
      assert.equal(counts.closes, 2);
    } finally {
      finishClose.release();
      await renderer.close();
    }
  });
}

function nativeFixture(t: TestContext) {
  const assetDir = mkdtempSync(join(tmpdir(), "canvas-native-assets-"));
  writeFileSync(join(assetDir, "entry.js"), "window.canvasNativeRender = async () => ({ ok: false, code: 'test', message: 'test' });", "utf8");
  const renderer = new PlaywrightNativeRenderer({ maximumConcurrentRenders: 1, assetDirectory: assetDir });
  const req = nativeRequest(sceneDocument(), { kind: "scene", format: "png", options: { width: 320, height: 240, viewId: "default" } });
  t.after(async () => {
    await renderer.close();
    rmSync(assetDir, { recursive: true, force: true });
  });
  return { renderer, req };
}

test("Chromium native shutdown waits for cleanup even when page creation stalls", async (t) => {
  const attached = gate(), finishClose = gate();
  const { opening, closing, counts } = holdFirstPage(t, attached.promise, finishClose.promise);
  const { renderer, req } = nativeFixture(t);
  try {
    const pending = renderer.render(req);
    const rejected = assert.rejects(pending, { code: "native_renderer_closed" });
    await opening;
    let stopped = false;
    const shutdown = renderer.close().then(() => { stopped = true; });
    await closing;
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(stopped, false);
    finishClose.release();
    await Promise.all([shutdown, rejected]);
    assert.equal(counts.closes, 1);
  } finally {
    attached.release();
    finishClose.release();
  }
});

test("PlaywrightNativeRenderer clears browser cache on disconnected so crashes auto-recover", async (t) => {
  let launches = 0;
  let disconnect!: () => void;
  t.mock.method(chromium, "launch", async () => {
    launches += 1;
    const emitter = new EventEmitter();
    disconnect = () => { emitter.emit("disconnected"); };
    return Object.assign(emitter, {
      newContext: async () => {
        throw new Error("simulated context failure");
      },
      close: async () => undefined,
    }) as unknown as Browser;
  });

  const { renderer, req } = nativeFixture(t);
  await assert.rejects(renderer.render(req), /simulated context failure/u);
  assert.equal(launches, 1);

  // Without disconnected, browser instance is reused (launch count stays 1).
  await assert.rejects(renderer.render(req), /simulated context failure/u);
  assert.equal(launches, 1);

  // After disconnected event, #browserPromise is cleared and next render launches a fresh browser.
  disconnect();
  await assert.rejects(renderer.render(req), /simulated context failure/u);
  assert.equal(launches, 2);
});
