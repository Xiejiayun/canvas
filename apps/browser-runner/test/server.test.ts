import assert from "node:assert/strict";
import test from "node:test";

import type {
  BrowserActionBatchRequest,
  BrowserSessionCreateRequest,
  BrowserSessionSnapshot,
} from "@societas/browser-protocol";

import { createBrowserRunnerServer } from "../src/server.js";
import type { BrowserSessionManager } from "../src/session-manager.js";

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
  const seen: Array<BrowserSessionCreateRequest | BrowserActionBatchRequest> = [];
  const manager: BrowserSessionManager = {
    create: async (input) => { seen.push(input); return snapshot; },
    execute: async (_sessionId, input) => { seen.push(input); return snapshot; },
    close: async () => true,
    closeAll: async () => undefined,
  };
  const app = createBrowserRunnerServer({ token: "runner-token-with-24-characters", manager });
  const unauthorized = await app.inject({ method: "POST", url: "/v1/browser-sessions", payload: {} });
  assert.equal(unauthorized.statusCode, 401);
  const headers = { authorization: "Bearer runner-token-with-24-characters" };
  const invalid = await app.inject({ method: "POST", url: "/v1/browser-sessions", headers, payload: {} });
  assert.equal(invalid.statusCode, 400);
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
  await app.close();
});
