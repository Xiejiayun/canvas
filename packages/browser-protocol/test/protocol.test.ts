import assert from "node:assert/strict";
import test from "node:test";

import {
  browserHostnameAllowed,
  parseBrowserActionBatchRequest,
  parseBrowserSessionSnapshot,
  parseBrowserSessionCreateRequest,
  parseUiRenderRequest,
  parseUiRenderResponse,
} from "../src/index.js";

test("browser session policy is closed, bounded, and domain scoped", () => {
  const session = parseBrowserSessionCreateRequest({
    sessionId: "session-1",
    startUrl: "https://docs.example.com/guide?q=browser",
    allowedDomains: ["example.com"],
    allowedActions: ["screenshot", "click", "scroll"],
    readOnly: true,
    maxScreenshotBytes: 1_000_000,
    maxTotalBytes: 8_000_000,
    timeoutMs: 60_000,
  });
  assert.equal(session.startUrl, "https://docs.example.com/guide?q=browser");
  assert.equal(browserHostnameAllowed("sub.example.com", session.allowedDomains), true);
  assert.equal(browserHostnameAllowed("badexample.com", session.allowedDomains), false);
  assert.throws(() => parseBrowserSessionCreateRequest({ ...session, startUrl: "http://example.com" }), /HTTPS/u);
  assert.throws(() => parseBrowserSessionCreateRequest({ ...session, startUrl: "https://evil.test" }), /allowedDomains/u);
  assert.throws(() => parseBrowserSessionCreateRequest({ ...session, extra: true }), /not allowed/u);
});

test("browser snapshots preserve a closed durable audit without trusting encoded byte claims", () => {
  const value = {
    sessionId: "session-1",
    status: "ready",
    url: "https://example.com/",
    title: "Example",
    screenshot: {
      mediaType: "image/jpeg",
      base64: "/9j/",
      bytes: 3,
      sha256: `sha256:${"a".repeat(64)}`,
    },
    totalBytes: 3,
    audit: [{
      sequence: 1,
      at: "2026-08-01T00:00:00.000Z",
      action: "navigation",
      status: "executed",
      url: "https://example.com/",
      detail: "Opened example.com.",
      durationMs: 20,
    }],
    visitedUrls: ["https://example.com/"],
  };
  assert.equal(parseBrowserSessionSnapshot(value).audit[0]?.action, "navigation");
  assert.throws(() => parseBrowserSessionSnapshot({
    ...value,
    screenshot: { ...value.screenshot, bytes: 4 },
  }), /decoded screenshot size/u);
  assert.throws(() => parseBrowserSessionSnapshot({
    ...value,
    status: "confirmation_required",
  }), /pendingAction/u);
});

test("browser action batches accept the complete controlled action surface", () => {
  const batch = parseBrowserActionBatchRequest({ actions: [
    { type: "screenshot" },
    { type: "click", x: 10, y: 20, button: "left" },
    { type: "double_click", x: 11, y: 22, button: "left" },
    { type: "drag", path: [{ x: 1, y: 2 }, { x: 3, y: 4 }] },
    { type: "type", text: "query" },
    { type: "keypress", keys: ["CTRL", "L"] },
    { type: "move", x: 5, y: 6 },
    { type: "scroll", x: 7, y: 8, scrollX: 0, scrollY: 400 },
    { type: "wait", milliseconds: 250 },
  ] });
  assert.equal(batch.actions.length, 9);
  assert.throws(
    () => parseBrowserActionBatchRequest({ actions: [{ type: "shell", command: "whoami" }] }),
    /unsupported/u,
  );
  assert.throws(
    () => parseBrowserActionBatchRequest({ actions: [{ type: "type", text: "" }] }),
    /non-empty/u,
  );
});

test("UI render protocol binds bounded HTML to exact PNG and PDF responses", () => {
  const html = Buffer.from("<!doctype html><main class=\"canvas-render-document\">Ready</main>");
  const request = {
    schemaVersion: 1,
    renderId: "render-1",
    format: "png",
    htmlBase64: html.toString("base64"),
    htmlBytes: html.length,
    htmlSha256: `sha256:${"a".repeat(64)}`,
    pageCount: 3,
    viewportWidth: 1_504,
    maxOutputBytes: 20_000_000,
  };
  assert.equal(parseUiRenderRequest(request).htmlBytes, html.length);
  assert.throws(() => parseUiRenderRequest({ ...request, htmlBytes: html.length + 1 }), /decoded HTML size/u);
  assert.throws(() => parseUiRenderRequest({ ...request, pageCount: 13 }), /1 through 12/u);
  const native = { ...request, pageCount: 1, renderMode: "html-app", viewportWidth: 240, viewportHeight: 844 };
  assert.equal(parseUiRenderRequest(native).viewportWidth, 240);
  assert.equal(parseUiRenderRequest(native).viewportHeight, 844);
  assert.throws(() => parseUiRenderRequest({ ...native, viewportWidth: 239 }), /240 through/u);
  assert.equal(parseUiRenderRequest({ ...native, pageCount: 2 }).pageCount, 2);
  assert.throws(() => parseUiRenderRequest({ ...native, pageCount: 13 }), /1 through 12/u);
  assert.throws(() => parseUiRenderRequest({ ...native, renderMode: "raw" }), /renderMode/u);

  const png = Buffer.from([137, 80, 78, 71]);
  const response = {
    schemaVersion: 1,
    renderId: "render-1",
    format: "png",
    mediaType: "image/png",
    base64: png.toString("base64"),
    bytes: png.length,
    sha256: `sha256:${"b".repeat(64)}`,
    htmlSha256: request.htmlSha256,
    pageCount: 3,
    widthPx: 1_504,
    heightPx: 3_260,
    rendererVersion: "canvas-playwright-renderer@1",
  };
  assert.equal(parseUiRenderResponse(response).mediaType, "image/png");
  assert.throws(() => parseUiRenderResponse({ ...response, format: "pdf" }), /render format/u);
  assert.throws(() => parseUiRenderResponse({ ...response, base64: "!!!!" }), /canonical base64/u);
});
