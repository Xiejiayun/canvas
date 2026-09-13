import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { FirefoxUiRenderer, offlineRenderHtml, validateFirefoxRenderBounds } from "../src/firefox-ui-renderer.js";

test("Firefox printable documents get an enforcing offline CSP before their content", () => {
  const html = offlineRenderHtml('<!doctype html><html><head><style>@font-face{font-family:Embedded;src:url(data:font/ttf;base64,AA==)}</style></head><body><img src="data:image/png;base64,AA==" onerror="fetch(\'https://example.com\')"></body></html>');
  assert.ok(html.indexOf("Content-Security-Policy") < html.indexOf("<html>"));
  for (const directive of ["script-src 'none'", "connect-src 'none'", "img-src data:", "font-src data:", "frame-src 'none'", "base-uri 'none'"]) assert.ok(html.includes(directive));
});

test("Firefox rejects automatic navigation and active embedding before starting a browser", () => {
  for (const active of ['<script>alert(1)</script>', '<iframe src="file:///etc/passwd"></iframe>', '<object data="data:text/html,x"></object>',
    '<link rel="stylesheet" href="https://example.com/style.css">', '<base href="file:///">', '<META HTTP-EQUIV="refresh" content="0;url=https://example.com">']) {
    assert.throws(() => offlineRenderHtml(`<!doctype html><html><body>${active}</body></html>`), /active content/u);
  }
});

test("Firefox preserves per-page and contact-sheet pixel limits", () => {
  const rectangle = { x: 0, y: 0, width: 480, height: 320 };
  assert.equal(validateFirefoxRenderBounds({ document: rectangle, pages: [rectangle] }, 1).pages.length, 1);
  assert.throws(() => validateFirefoxRenderBounds({ document: rectangle, pages: [{ ...rectangle, height: 4097 }] }, 1), /page dimensions/u);
  assert.throws(() => validateFirefoxRenderBounds({ document: { ...rectangle, width: 16000, height: 16000 }, pages: [rectangle] }, 1), /pixel budget/u);
  assert.throws(() => validateFirefoxRenderBounds({ document: rectangle, pages: [rectangle] }, 2), /page dimensions/u);
});

test("Firefox validates digests and cancellation before allocating a render process", async () => {
  const html = Buffer.from('<!doctype html><main class="canvas-render-document"></main>');
  const request = { schemaVersion: 1 as const, renderId: "cancelled", format: "png" as const, htmlBase64: html.toString("base64"), htmlBytes: html.length,
    htmlSha256: `sha256:${createHash("sha256").update(html).digest("hex")}`, viewportWidth: 480, pageCount: 1, maxOutputBytes: 100_000 };
  const renderer = new FirefoxUiRenderer({ maximumConcurrentRenders: 1 });
  await assert.rejects(renderer.render({ ...request, htmlSha256: `sha256:${"a".repeat(64)}` }), /digest/u);
  await assert.rejects(renderer.render(request, AbortSignal.abort()), /abort/u);
  await renderer.close();
  await assert.rejects(renderer.render(request), /abort/u);
});
