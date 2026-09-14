import assert from "node:assert/strict";
import test from "node:test";

import type {
  BrowserActionBatchRequest,
  BrowserSessionCreateRequest,
  BrowserSessionSnapshot,
  UiRenderRequest,
  UiRenderResponse,
} from "@societas/browser-protocol";

import { createBrowserRunnerServer } from "../src/server.js";
import type { BrowserSessionManager } from "../src/session-manager.js";
import type { UiRenderer } from "../src/ui-renderer.js";

const snapshot: BrowserSessionSnapshot = {
  sessionId: "session-1",
  status: "ready",
  url: "https://example.com/",
  title: "Example",
  screenshot: { mediaType: "image/jpeg", base64: "/9j/", bytes: 3, sha256: `sha256:${"a".repeat(64)}` },
  totalBytes: 3,
  audit: [],
  visitedUrls: ["https://example.com/"],
};

test("Browser runner authenticates and validates every boundary request", async () => {
  const seen: Array<BrowserSessionCreateRequest | BrowserActionBatchRequest | UiRenderRequest> = [];
  const manager: BrowserSessionManager = {
    create: async (input) => { seen.push(input); return snapshot; },
    execute: async (_sessionId, input) => { seen.push(input); return snapshot; },
    close: async () => true,
    closeAll: async () => undefined,
  };
  let rendererClosed = false;
  const renderer: UiRenderer = {
    render: async (input): Promise<UiRenderResponse> => {
      seen.push(input);
      const bytes = Buffer.from([137, 80, 78, 71]);
      return {
        schemaVersion: 1,
        renderId: input.renderId,
        format: input.format,
        mediaType: "image/png",
        base64: bytes.toString("base64"),
        bytes: bytes.length,
        sha256: `sha256:${"b".repeat(64)}`,
        htmlSha256: input.htmlSha256,
        pageCount: input.pageCount,
        widthPx: 400,
        heightPx: 300,
        rendererVersion: "canvas-playwright-renderer@1",
      };
    },
    close: async () => { rendererClosed = true; },
  };
  const app = createBrowserRunnerServer({ token: "runner-token-with-24-characters", manager, renderer });
  const unauthorized = await app.inject({ method: "POST", url: "/v1/browser-sessions", payload: {} });
  assert.equal(unauthorized.statusCode, 401);
  const headers = { authorization: "Bearer runner-token-with-24-characters" };
  const invalid = await app.inject({ method: "POST", url: "/v1/browser-sessions", headers, payload: {} });
  assert.equal(invalid.statusCode, 400);
  assert.equal((await app.inject({ method: "POST", url: "/v1/html-app-inspections", payload: {} })).statusCode, 401);
  assert.equal((await app.inject({ method: "POST", url: "/v1/html-app-inspections", headers, payload: {} })).statusCode, 400);
  const created = await app.inject({ method: "POST", url: "/v1/browser-sessions", headers, payload: {
    sessionId: "session-1",
    startUrl: "https://example.com/",
    allowedDomains: ["example.com"],
    allowedActions: ["screenshot", "scroll"],
    readOnly: true,
    maxScreenshotBytes: 1_000_000,
    maxTotalBytes: 5_000_000,
    timeoutMs: 60_000,
  } });
  assert.equal(created.statusCode, 200);
  const action = await app.inject({ method: "POST", url: "/v1/browser-sessions/session-1/actions", headers, payload: {
    actions: [{ type: "scroll", x: 10, y: 10, scrollX: 0, scrollY: 400 }],
  } });
  assert.equal(action.statusCode, 200);
  assert.equal(seen.length, 2);
  const deleted = await app.inject({ method: "DELETE", url: "/v1/browser-sessions/session-1", headers });
  assert.equal(deleted.statusCode, 204);
  const html = Buffer.from("<!doctype html><main class=\"canvas-render-document\"></main>");
  const rendered = await app.inject({ method: "POST", url: "/v1/ui-renders", headers, payload: {
    schemaVersion: 1,
    renderId: "render-1",
    format: "png",
    htmlBase64: html.toString("base64"),
    htmlBytes: html.length,
    htmlSha256: `sha256:${"a".repeat(64)}`,
    pageCount: 1,
    viewportWidth: 800,
    maxOutputBytes: 2_000_000,
  } });
  assert.equal(rendered.statusCode, 200);
  assert.equal(rendered.json().rendererVersion, "canvas-playwright-renderer@1");
  assert.equal(seen.length, 3);
  const inspectionPayload = { schemaVersion: 1, inspectionId: "inspect", htmlBase64: html.toString("base64"), htmlBytes: html.length,
    htmlContentHash: `sha256:${"a".repeat(64)}`, viewport: { width: 390, height: 844 }, probes: [], maxOutputBytes: 2_000_000 };
  assert.equal((await app.inject({ method: "POST", url: "/v1/html-app-inspections", headers, payload: inspectionPayload })).statusCode, 503);
  let inspectionSignal: AbortSignal | undefined;
  renderer.inspect = async (input, signal) => { inspectionSignal = signal; return { schemaVersion: 1, inspectionId: input.inspectionId, htmlContentHash: input.htmlContentHash,
    viewport: input.viewport, screenshots: [], interactiveControls: 0, findings: [], probes: [], rendererVersion: "test-inspector@1" }; };
  const inspected = await app.inject({ method: "POST", url: "/v1/html-app-inspections", headers, payload: inspectionPayload });
  assert.equal(inspected.statusCode, 200);
  assert.equal(inspected.json().inspectionId, "inspect");
  assert.ok(inspectionSignal instanceof AbortSignal);
  await app.close();
  assert.equal(rendererClosed, true);
});
