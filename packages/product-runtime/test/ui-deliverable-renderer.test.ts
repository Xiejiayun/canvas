import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { HttpUiDeliverableRenderer, type UiRenderDocument } from "../src/index.js";

const document: UiRenderDocument = {
  html: "<!doctype html><main class=\"canvas-render-document\"></main>",
  htmlContentHash: "",
  filenameBase: "workspace",
  pageCount: 2,
  viewportWidth: 1_504,
};
document.htmlContentHash = `sha256:${createHash("sha256").update(Buffer.from(document.html)).digest("hex")}`;

test("HTTP UI renderer authenticates, binds provenance, and verifies returned bytes", async () => {
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const bytes = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes);
  const response = {
    schemaVersion: 1,
    renderId: "render-1",
    format: "png",
    mediaType: "image/png",
    base64: bytes.toString("base64"),
    bytes: bytes.length,
    sha256: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
    htmlSha256: document.htmlContentHash,
    pageCount: 2,
    widthPx: 1_504,
    heightPx: 2_180,
    rendererVersion: "canvas-playwright-renderer@1",
  };
  const renderer = new HttpUiDeliverableRenderer({
    baseUrl: "http://127.0.0.1:3200",
    tokenFile: "runner.token",
    timeoutMs: 10_000,
    readToken: async () => "runner-token-with-24-characters",
    fetchImpl: (async (url, init) => {
      requests.push({ url: String(url), ...(init === undefined ? {} : { init }) });
      return new Response(JSON.stringify(response), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch,
  });
  const rendered = await renderer.render({ renderId: "render-1", format: "png", document });
  assert.deepEqual(rendered.bytes, bytes);
  assert.equal(rendered.pageCount, 2);
  assert.equal(requests[0]?.url, "http://127.0.0.1:3200/v1/ui-renders");
  assert.equal(new Headers(requests[0]?.init?.headers).get("authorization"), "Bearer runner-token-with-24-characters");
  const request = JSON.parse(String(requests[0]?.init?.body)) as Record<string, unknown>;
  assert.equal(request["htmlSha256"], document.htmlContentHash);
  assert.equal(request["maxOutputBytes"], 20_000_000);
});

test("HTTP UI renderer rejects response drift and invalid file signatures", async () => {
  const renderer = new HttpUiDeliverableRenderer({
    baseUrl: "http://127.0.0.1:3200",
    tokenFile: "runner.token",
    timeoutMs: 10_000,
    readToken: async () => "runner-token-with-24-characters",
    fetchImpl: (async () => {
      const bytes = Buffer.from("not-a-png-but-long-enough");
      return new Response(JSON.stringify({
        schemaVersion: 1,
        renderId: "render-1",
        format: "png",
        mediaType: "image/png",
        base64: bytes.toString("base64"),
        bytes: bytes.length,
        sha256: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
        htmlSha256: document.htmlContentHash,
        pageCount: 2,
        widthPx: 1_504,
        heightPx: 2_180,
        rendererVersion: "canvas-playwright-renderer@1",
      }), { status: 200 });
    }) as typeof fetch,
  });
  await assert.rejects(
    renderer.render({ renderId: "render-1", format: "png", document }),
    /invalid file signature/u,
  );
});

test("Diagram PNG uses the authenticated SVG route and binds bytes, dimensions and provenance", async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"/>';
  const nativeDocument = { svg, svgContentHash: `sha256:${createHash("sha256").update(svg).digest("hex")}`, widthPx: 320, heightPx: 180 };
  const bytes = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes);
  bytes.writeUInt32BE(320, 16);
  bytes.writeUInt32BE(180, 20);
  const response = { schemaVersion: 1, renderId: "diagram-test", mediaType: "image/png", base64: bytes.toString("base64"), bytes: bytes.length,
    sha256: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, svgSha256: nativeDocument.svgContentHash,
    widthPx: 320, heightPx: 180, rendererVersion: "canvas-librsvg-renderer@1" };
  const renderer = new HttpUiDeliverableRenderer({ baseUrl: "http://127.0.0.1:3200", tokenFile: "test", timeoutMs: 10_000,
    readToken: async () => "runner-token-with-24-characters", fetchImpl: (async (url, init) => {
      assert.equal(String(url), "http://127.0.0.1:3200/v1/diagram-renders");
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer runner-token-with-24-characters");
      const sent = JSON.parse(String(init?.body));
      assert.equal(Buffer.from(sent.svgBase64, "base64").toString(), svg);
      assert.equal(sent.svgSha256, nativeDocument.svgContentHash);
      assert.equal(sent.widthPx, 320);
      assert.equal(sent.htmlBase64, undefined);
      return Response.json(response);
    }) as typeof fetch });
  assert.deepEqual((await renderer.renderDiagram({ renderId: "diagram-test", document: nativeDocument })).bytes, bytes);
  response.svgSha256 = `sha256:${"b".repeat(64)}`;
  await assert.rejects(renderer.renderDiagram({ renderId: "diagram-test", document: nativeDocument }), /provenance/u);
  response.svgSha256 = nativeDocument.svgContentHash;
  bytes.writeUInt32BE(321, 16);
  response.base64 = bytes.toString("base64");
  response.sha256 = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  await assert.rejects(renderer.renderDiagram({ renderId: "diagram-test", document: nativeDocument }), /dimensions/u);
});
