import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import test from "node:test";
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

  const assetDir = mkdtempSync(join(tmpdir(), "canvas-native-assets-"));
  writeFileSync(join(assetDir, "entry.js"), "window.canvasNativeRender = async () => ({ ok: false, code: 'test', message: 'test' });", "utf8");
  const renderer = new PlaywrightNativeRenderer({ maximumConcurrentRenders: 1, assetDirectory: assetDir });
  const req = nativeRequest(sceneDocument(), { kind: "scene", format: "png", options: { width: 320, height: 240, viewId: "default" } });
  try {
    await assert.rejects(renderer.render(req), /simulated context failure/u);
    assert.equal(launches, 1);

    // Without disconnected, browser instance is reused (launch count stays 1).
    await assert.rejects(renderer.render(req), /simulated context failure/u);
    assert.equal(launches, 1);

    // After disconnected event, #browserPromise is cleared and next render launches a fresh browser.
    disconnect();
    await assert.rejects(renderer.render(req), /simulated context failure/u);
    assert.equal(launches, 2);
  } finally {
    await renderer.close();
    rmSync(assetDir, { recursive: true, force: true });
  }
});
