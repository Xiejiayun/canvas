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
