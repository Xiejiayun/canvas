import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { observeHtmlAppFailures } from "./html-app-diagnostics.js";

test("HTML acceptance distinguishes load failures and uncaught errors without reporting private content", async context => {
  const browser = await chromium.launch({ executablePath: process.env.A26_CHROMIUM_PATH ?? process.env.BROWSER_EXECUTABLE_PATH });
  context.after(() => browser.close());
  const page = await browser.newPage();
  const origin = "http://127.0.0.1:3000";
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.pathname === "/" && !url.search) return route.fulfill({ contentType: "text/html", body: `
      <script src="/private/browser-entry.tsx?private"></script>
      <script src="/private/chunk.js"></script>
      <script src="http://127.0.0.1:3001/private.js"></script>
      <iframe src="/private/frame"></iframe><img src="/private.png">
      <script>throw new TypeError("private message")</script>
      <script>throw Object.assign(new Error("private message"), { name: "private type" })</script>` });
    if (url.pathname === "/private/frame") return route.fulfill({ contentType: "text/html", body: '<script src="/private/child.js"></script>' });
    if (url.pathname === "/private/chunk.js") return route.abort("failed");
    const status = url.pathname === "/" ? 502 : url.pathname.endsWith("/browser-entry.tsx") ? 503 : 404;
    return route.fulfill({ status, contentType: "text/plain", body: "private body" });
  });
  const events: Array<Record<string, unknown>> = [];
  const errors = observeHtmlAppFailures(page, origin, (name, { at, ...details }) => {
    assert.ok(Number.isFinite(Date.parse(String(at))));
    events.push({ name, ...details });
  });
  await page.goto(origin);
  await page.goto(`${origin}/?private`);
  assert.deepEqual(errors, ["TypeError", "Error"]);
  assert.equal(events.length, 5);
  assert.deepEqual(new Set(events), new Set([
    { name: "browser page error", type: "TypeError" },
    { name: "browser page error", type: "Error" },
    { name: "product resource load failed", resourceType: "script", entry: true, status: 503 },
    { name: "product resource load failed", resourceType: "script", entry: false, failure: "net::ERR_FAILED" },
    { name: "product resource load failed", resourceType: "document", entry: true, status: 502 },
  ]));
  assert.doesNotMatch(JSON.stringify(events), /private|127\.0\.0\.1/u);
});
