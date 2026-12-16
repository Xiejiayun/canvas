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

test("LibrsvgDiagramRenderer queues concurrent renders in FIFO order up to bounded capacity and respects AbortSignal", async () => {
  const { EventEmitter } = await import("node:events");
  const { PassThrough } = await import("node:stream");
  const validPng = Buffer.alloc(24);
  validPng.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  validPng.write("IHDR", 12, "ascii");
  validPng.writeUInt32BE(320, 16);
  validPng.writeUInt32BE(180, 20);
  let active = 0;
  let maxActive = 0;
  const order: string[] = [];
  const renderer = new LibrsvgDiagramRenderer({
    maximumConcurrentRenders: 2,
    maximumQueuedRenders: 2,
    spawnProcess: (() => {
      active++;
      maxActive = Math.max(maxActive, active);
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const stdin = new PassThrough();
      const proc = Object.assign(new EventEmitter(), {
        stdout,
        stderr,
        stdin,
        kill() {
          active--;
          proc.emit("close", 1);
          return true;
        },
      });
      stdin.on("finish", () => {
        setTimeout(() => {
          stdout.end(validPng);
          active--;
          proc.emit("close", 0);
        }, 25);
      });
      return proc;
    }) as never,
  });
  try {
    const r1 = renderer.render({ ...request, renderId: "r1" }).then(res => { order.push(res.renderId); return res; });
    const r2 = renderer.render({ ...request, renderId: "r2" }).then(res => { order.push(res.renderId); return res; });
    const r3 = renderer.render({ ...request, renderId: "r3" }).then(res => { order.push(res.renderId); return res; });
    const abortCtrl = new AbortController();
    const r4 = renderer.render({ ...request, renderId: "r4" }, abortCtrl.signal);
    await assert.rejects(renderer.render({ ...request, renderId: "r5" }), /queue is full/u);
    abortCtrl.abort(new Error("client cancelled"));
    await assert.rejects(r4, /cancelled|abort/iu);
    await Promise.all([r1, r2, r3]);
    assert.equal(maxActive, 2);
    assert.equal(order[2], "r3");
  } finally {
    await renderer.close();
  }
});
