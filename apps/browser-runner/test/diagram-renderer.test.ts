import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { parseDiagramRenderRequest } from "@societas/browser-protocol";

import { LibrsvgDiagramRenderer, validateDiagramSvg } from "../src/diagram-renderer.js";

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180"><defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#475569"/></marker></defs><rect x="0" y="0" width="320" height="180" fill="#ffffff"/><text x="20" y="40" font-family="WenQuanYi Zen Hei,Arial,sans-serif" font-size="16" fill="#172033"><tspan x="20" dy="0">浏览器 &amp; API</tspan></text><path d="M 20 60 H 200" stroke="#475569" marker-end="url(#arrow)"/></svg>';
const bytes = Buffer.from(svg);
const request = { schemaVersion: 1 as const, renderId: "diagram-test", svgBase64: bytes.toString("base64"), svgBytes: bytes.length,
  svgSha256: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, widthPx: 320, heightPx: 180, maxOutputBytes: 100_000 };

test("native Diagram renderer accepts passive labels, paths, and local arrow markers", () => {
  validateDiagramSvg(svg);
  assert.deepEqual(parseDiagramRenderRequest(request), request);
});

test("native Diagram renderer refuses active content and external resource references", () => {
  for (const content of [
    '<script>alert(1)</script>', '<foreignObject width="1" height="1"/>', '<image href="file:///etc/passwd"/>',
    '<use href="https://example.com/a.svg"/>', '<style>@import "https://example.com/a.css";</style>',
    '<rect onclick="alert(1)"/>', '<rect fill="url(https://example.com/image)"/>',
    '<rect fill="url(&quot;file:///etc/passwd&quot;)"/>', '<text>&external;</text>',
    '<svg xmlns="http://www.w3.org/2000/svg"/>', '<text xmlns:xlink="http://www.w3.org/1999/xlink"/>',
    '<?xml-stylesheet href="https://example.com/x.css"?>', '<!DOCTYPE svg [<!ENTITY external SYSTEM "file:///etc/passwd">]>',
  ]) assert.throws(() => validateDiagramSvg(svg.replace('</svg>', `${content}</svg>`)), /Diagram SVG/u, content);
});

test("native Diagram renderer rejects malformed XML, nested root and excessive structure", () => {
  for (const candidate of ["", svg.replace('</svg>', '</g>'), `${svg}${svg}`, svg.replace('width="320"', 'width="320" width="320"'),
    svg.replace('</svg>', `${'<g>'.repeat(32)}${'</g>'.repeat(32)}</svg>`), '<!DOCTYPE svg>' + svg,
    svg.replace('width="320"', 'width="1e999"')]) assert.throws(() => validateDiagramSvg(candidate), /Diagram SVG/u);
});

test("native Diagram protocol rejects unbounded dimensions, content, and extra fields", () => {
  for (const invalid of [{ widthPx: 4_097 }, { heightPx: 0 }, { maxOutputBytes: 25_000_001 }, { svgBytes: bytes.length + 1 }, { htmlBase64: "eA==" }, { svgBase64: "?" }]) {
    assert.throws(() => parseDiagramRenderRequest({ ...request, ...invalid }));
  }
});

test("native Diagram renderer binds the input digest before starting a subprocess", async () => {
  const renderer = new LibrsvgDiagramRenderer();
  await assert.rejects(renderer.render({ ...request, svgSha256: `sha256:${"a".repeat(64)}` }), /digest/u);
  await renderer.close();
  await assert.rejects(renderer.render(request), /closed/u);
});
