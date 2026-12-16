import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import type { UiRenderRequest } from "@societas/browser-protocol";
import { PDFDocument } from "pdf-lib";

import { PlaywrightUiRenderer, UI_RENDERER_VERSION } from "../src/ui-renderer.js";
import { generateDemoHtmlPrototype, renderHtmlPrototypeHtml } from "../../../packages/prototype-artifacts/src/index.js";

const HTML = Buffer.from(`<!doctype html>
<html><head><meta charset="UTF-8"><style>
*{box-sizing:border-box}html,body{margin:0;background:#eef1f7;font-family:Arial,sans-serif}.canvas-render-document{display:grid;width:max-content;gap:24px;padding:24px}.canvas-render-page{position:relative;overflow:hidden;width:480px;height:320px;background:#fff}.card{position:absolute;inset:32px;border-radius:18px;background:#e4e7ff;padding:32px;color:#28324a}h1{margin:0 0 12px;font-size:28px}p{margin:0;font-size:16px}
</style></head><body><main class="canvas-render-document">
<section class="canvas-render-page"><div class="card"><h1>Dashboard</h1><p>Operational overview</p></div></section>
<section class="canvas-render-page"><div class="card"><h1>Projects</h1><p>Durable workstreams</p></div></section>
</main></body></html>`);

function request(format: "png" | "pdf"): UiRenderRequest {
  return {
    schemaVersion: 1,
    renderId: `render-${format}`,
    format,
    htmlBase64: HTML.toString("base64"),
    htmlBytes: HTML.length,
    htmlSha256: `sha256:${createHash("sha256").update(HTML).digest("hex")}`,
    pageCount: 2,
    viewportWidth: 528,
    maxOutputBytes: 5_000_000,
  };
}

test("isolated UI renderer produces reproducible multi-page PNG and PDF bytes", { timeout: 60_000 }, async () => {
  const renderer = new PlaywrightUiRenderer({ maximumConcurrentRenders: 1 });
  try {
    const firstPng = await renderer.render(request("png"));
    const secondPng = await renderer.render(request("png"));
    assert.equal(firstPng.rendererVersion, UI_RENDERER_VERSION);
    assert.equal(firstPng.mediaType, "image/png");
    assert.equal(firstPng.pageCount, 2);
    assert.ok(Buffer.from(firstPng.base64, "base64").subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])));
    assert.deepEqual(firstPng, secondPng);

    const firstPdf = await renderer.render(request("pdf"));
    const secondPdf = await renderer.render(request("pdf"));
    assert.equal(firstPdf.mediaType, "application/pdf");
    assert.match(Buffer.from(firstPdf.base64, "base64").subarray(0, 8).toString("ascii"), /^%PDF-/u);
    assert.deepEqual(firstPdf, secondPdf);
    const parsed = await PDFDocument.load(Buffer.from(firstPdf.base64, "base64"), { updateMetadata: false });
    assert.equal(parsed.getPageCount(), 2);
    assert.equal(parsed.getProducer(), UI_RENDERER_VERSION);
  } finally {
    await renderer.close();
  }
});

test("UI renderer rejects changed HTML bytes before launching a render", async () => {
  const renderer = new PlaywrightUiRenderer({ maximumConcurrentRenders: 1 });
  try {
    await assert.rejects(
      renderer.render({ ...request("png"), htmlSha256: `sha256:${"f".repeat(64)}` }),
      /HTML bytes or digest/u,
    );
  } finally {
    await renderer.close();
  }
});

test("native HTML Apps render their actual sandboxed entry surface to PNG and PDF", { timeout: 60_000 }, async () => {
  const document = generateDemoHtmlPrototype({ kind: "mobile", prototypeId: "native-render", intent: "Task App", now: "2026-09-14T00:00:00.000Z" });
  const html = Buffer.from(renderHtmlPrototypeHtml(document));
  const renderer = new PlaywrightUiRenderer({ maximumConcurrentRenders: 1 });
  try {
    const input: UiRenderRequest = { ...request("png"), renderMode: "html-app", pageCount: 1, viewportWidth: 390, viewportHeight: 844,
      htmlBase64: html.toString("base64"), htmlBytes: html.length, htmlSha256: `sha256:${createHash("sha256").update(html).digest("hex")}` };
    const png = await renderer.render(input);
    assert.equal(png.pageCount, 1);
    assert.equal(png.widthPx, 390);
    assert.ok(png.heightPx >= 844);
    const pdf = await renderer.render({ ...input, format: "pdf" });
    assert.equal((await PDFDocument.load(Buffer.from(pdf.base64, "base64"))).getPageCount(), 1);
    assert.equal(pdf.htmlSha256, png.htmlSha256);

    // Tall HTML App (> 4096px) and multi-page design HTML App rendering
    const designDoc = {
      ...document,
      purpose: "design" as const,
      files: [
        { path: "index.html", content: '<!doctype html><html lang="en"><head><title>Tall Home</title></head><body style="margin:0;height:5200px;background:linear-gradient(#f8fafc,#cbd5e1)"><h1>Home</h1></body></html>' },
        { path: "pricing.html", content: '<!doctype html><html lang="en"><head><title>Pricing</title></head><body style="margin:0;height:900px;background:#fef3c7"><h1>Pricing</h1></body></html>' },
      ],
    };
    const designHtml = Buffer.from(renderHtmlPrototypeHtml(designDoc).replace("</body>", '<script id="canvas-html-design-pages" type="application/json">["index.html","pricing.html"]</script></body>'));
    const multiInput: UiRenderRequest = {
      ...input,
      pageCount: 2,
      htmlBase64: designHtml.toString("base64"),
      htmlBytes: designHtml.length,
      htmlSha256: `sha256:${createHash("sha256").update(designHtml).digest("hex")}`,
    };
    const multiPdf = await renderer.render({ ...multiInput, format: "pdf" });
    assert.equal((await PDFDocument.load(Buffer.from(multiPdf.base64, "base64"))).getPageCount(), 2);
    const multiPng = await renderer.render(multiInput);
    assert.equal(multiPng.pageCount, 2);
    assert.ok(multiPng.heightPx >= 6100);
  } finally { await renderer.close(); }
});

test("UI renderer rejects oversized page geometry before taking a screenshot", { timeout: 60_000 }, async () => {
  const renderer = new PlaywrightUiRenderer({ maximumConcurrentRenders: 1 });
  const html = Buffer.from(`<!doctype html><style>
.canvas-render-document{width:max-content}.canvas-render-page{width:480px;height:70000px}
</style><main class="canvas-render-document"><section class="canvas-render-page">Unsafe</section></main>`);
  try {
    await assert.rejects(
      renderer.render({
        ...request("png"),
        htmlBase64: html.toString("base64"),
        htmlBytes: html.length,
        htmlSha256: `sha256:${createHash("sha256").update(html).digest("hex")}`,
        pageCount: 1,
      }),
      /page dimensions exceeded/u,
    );
  } finally {
    await renderer.close();
  }
});
