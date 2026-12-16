import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { PDFDocument } from "pdf-lib";
import { renderHtmlPrototypeHtml, type HtmlPrototypeDocument } from "../../../packages/prototype-artifacts/src/index.js";

import { FirefoxUiRenderer, injectFirefoxRenderGuard, offlineHtmlAppRenderHtml, offlineRenderHtml, validateFirefoxRenderBounds } from "../src/firefox-ui-renderer.js";

const nativeDocument: HtmlPrototypeDocument = {
  schemaVersion: 1, kind: "html", prototypeId: "firefox-native", name: "Native export", preset: "mobile", entrypoint: "index.html",
  defaultViewport: { width: 390, height: 844 }, createdAt: "2026-09-14T00:00:00.000Z", updatedAt: "2026-09-14T00:00:00.000Z",
  files: [{ path: "index.html", content: '<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0}body{background:#d1fae5;font:24px system-ui;padding:20px;box-sizing:border-box}h1{margin:0}button{padding:20px}</style></head><body><h1>Native Firefox App</h1><form><button>Confirm</button></form><script>document.body.style.minHeight="1100px";if(parent!==window){let escaped=false;try{parent.document.body;escaped=true}catch{}if(escaped)throw Error("App escaped its sandbox")}</script></body></html>' }],
};

test("Firefox printable documents get an enforcing offline CSP before their content", () => {
  const html = offlineRenderHtml('<!doctype html><html><head><style>@font-face{font-family:Embedded;src:url(data:font/ttf;base64,AA==)}</style></head><body><img src="data:image/png;base64,AA==" onerror="fetch(\'https://example.com\')"></body></html>');
  assert.ok(html.indexOf("Content-Security-Policy") < html.indexOf("<html"));
  for (const directive of ["script-src 'none'", "connect-src 'none'", "img-src data:", "font-src data:", "frame-src 'none'", "base-uri 'none'"]) assert.ok(html.includes(directive));
});

test("Firefox rejects automatic navigation and active embedding before starting a browser", () => {
  for (const active of ['<script>alert(1)</script>', '<iframe src="file:///etc/passwd"></iframe>', '<object data="data:text/html,x"></object>',
    '<link rel="stylesheet" href="https://example.com/style.css">', '<base href="file:///">', '<META HTTP-EQUIV="refresh" content="0;url=https://example.com">']) {
    assert.throws(() => offlineRenderHtml(`<!doctype html><html><body>${active}</body></html>`), /active content/u);
  }
});

test("Firefox native mode accepts the opaque source wrapper with offline enforcement while legacy stays passive", () => {
  const source = renderHtmlPrototypeHtml(nativeDocument);
  const html = offlineHtmlAppRenderHtml(source);
  assert.ok(html.indexOf("Content-Security-Policy") > html.indexOf("<head") && html.indexOf("Content-Security-Policy") < html.indexOf("<body"));
  for (const directive of ["script-src 'unsafe-inline' data: blob:", "connect-src 'none'", "worker-src 'none'", "object-src 'none'", "form-action 'none'"]) assert.ok(html.includes(directive));
  assert.throws(() => offlineRenderHtml(source), /active content/);
  assert.throws(() => offlineHtmlAppRenderHtml(source.replace('sandbox="allow-scripts allow-forms"', 'sandbox="allow-scripts allow-forms allow-same-origin"')), /opaque sandboxed/);
  assert.throws(() => offlineHtmlAppRenderHtml(source.replace('id="canvas-html-app"', 'id="other-frame"')), /opaque sandboxed/);
  assert.throws(() => offlineHtmlAppRenderHtml(source.replace("</body>", '<iframe sandbox="allow-scripts allow-forms"></iframe></body>')), /opaque sandboxed/);
});

test("Firefox render guard skips HTML comments containing <head> before injecting CSP", () => {
  const commented = "<!DOCTYPE html><!-- <head> --><head><title>App</title></head><body><h1>Hi</h1></body>";
  const guarded = injectFirefoxRenderGuard(commented);
  assert.ok(guarded.indexOf("Content-Security-Policy") > guarded.indexOf("-->"), "CSP must be injected into the real <head>, not inside the HTML comment");
  const wrapper = renderHtmlPrototypeHtml(nativeDocument).replace("<!doctype html>", "<!DOCTYPE html><!-- <head> -->");
  const guardedWrapper = offlineHtmlAppRenderHtml(wrapper);
  assert.ok(guardedWrapper.indexOf("Content-Security-Policy") > guardedWrapper.indexOf("-->"), "Wrapper CSP must skip HTML comments and land inside <head>");
});

test("Firefox preserves per-page and contact-sheet pixel limits", () => {
  const rectangle = { x: 0, y: 0, width: 480, height: 320 };
  assert.equal(validateFirefoxRenderBounds({ document: rectangle, pages: [rectangle] }, 1).pages.length, 1);
  assert.equal(validateFirefoxRenderBounds({ document: { ...rectangle, height: 8000 }, pages: [{ ...rectangle, height: 8000 }] }, 1).pages.length, 1);
  assert.throws(() => validateFirefoxRenderBounds({ document: rectangle, pages: [{ ...rectangle, height: 8001 }] }, 1), /page dimensions/u);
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

test("Firefox Linux renders native source with working JavaScript and opaque iframe verification to PNG/PDF", {
  skip: process.platform !== "linux" ? "Firefox content sandbox verification requires Linux /proc." : false,
  timeout: 120_000,
}, async () => {
  const bytes = Buffer.from(renderHtmlPrototypeHtml(nativeDocument));
  const input = { schemaVersion: 1 as const, renderId: "native-firefox", format: "png" as const, renderMode: "html-app" as const,
    htmlBase64: bytes.toString("base64"), htmlBytes: bytes.length, htmlSha256: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
    viewportWidth: 390, viewportHeight: 844, pageCount: 1, maxOutputBytes: 5_000_000 };
  const renderer = new FirefoxUiRenderer({ maximumConcurrentRenders: 1 });
  try {
    const png = await renderer.render(input);
    assert.equal(png.widthPx, 390);
    assert.equal(png.heightPx, 1100, "Authored JavaScript must run before content measurement.");
    assert.equal(png.pageCount, 1);
    assert.ok(Buffer.from(png.base64, "base64").subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])));
    const result = await renderer.render({ ...input, format: "pdf" });
    const pdf = await PDFDocument.load(Buffer.from(result.base64, "base64"));
    assert.equal(pdf.getPageCount(), 1);
    assert.equal(pdf.getPages()[0]!.getWidth(), 390 * .75);
    assert.equal(pdf.getPages()[0]!.getHeight(), 1100 * .75);
    assert.equal(result.htmlSha256, png.htmlSha256);
  } finally { await renderer.close(); }
});
